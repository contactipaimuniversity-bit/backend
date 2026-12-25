import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Acteur, peut } from '../common/acteur';
import { maintenantLocal } from '../common/heure-locale';
import {
  estDansLeFutur,
  minutes,
  parseDate,
  parseEntier,
  parseHeure,
  texteOptionnel,
  texteRequis,
} from '../common/saisie';
import { seancesUniques } from '../common/seances-uniques';
import { PrismaService } from '../prisma/prisma.service';
import { bornesDuMois, CAHIER_A_COMPLETER, heuresAPayer } from './rh.rules';
import { RhService } from './rh.service';

type Body = Record<string, unknown>;

const JOUR_MS = 24 * 60 * 60 * 1000;
// Le personnel qui pointe son arrivée et son départ ; les enseignants émargent par créneau.
const CATEGORIES_POINTEES = ['ADMINISTRATIF', 'TECHNIQUE'];

const nomClasse = (classe: {
  niveau: string;
  groupe: string;
  filiere: { code: string };
}) =>
  `${classe.filiere.code} ${classe.niveau}${classe.groupe === 'A' ? '' : ` ${classe.groupe}`}`;

// Présences du personnel : arrivée et départ des administratifs, émargement
// des enseignants sur les créneaux de l'emploi du temps.
@Injectable()
export class PointageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rh: RhService,
  ) {}

  // Jour pointé, ramené à minuit ; on ne pointe pas un jour à venir.
  private jour(value: unknown) {
    const saisie = parseDate(value, 'La date');
    const debut = new Date(
      Date.UTC(
        saisie.getUTCFullYear(),
        saisie.getUTCMonth(),
        saisie.getUTCDate(),
      ),
    );
    if (estDansLeFutur(debut))
      throw new BadRequestException("Ce jour n'est pas encore arrivé");
    return { debut, fin: new Date(debut.getTime() + JOUR_MS - 1) };
  }

  // ---------- Personnel administratif et technique ----------

  private ecarts(
    pointage: { heureArrivee: string | null; heureDepart: string | null },
    horaires: {
      heureArrivee: string;
      heureDepart: string;
      toleranceRetard: number;
    },
  ) {
    const retard = pointage.heureArrivee
      ? minutes(pointage.heureArrivee) - minutes(horaires.heureArrivee)
      : 0;
    const avance = pointage.heureDepart
      ? minutes(horaires.heureDepart) - minutes(pointage.heureDepart)
      : 0;
    return {
      // En deçà de la tolérance, l'arrivée n'est pas comptée comme un retard.
      retardMinutes: retard > horaires.toleranceRetard ? retard : 0,
      departAnticipeMinutes: avance > 0 ? avance : 0,
      minutesTravaillees:
        pointage.heureArrivee && pointage.heureDepart
          ? minutes(pointage.heureDepart) - minutes(pointage.heureArrivee)
          : 0,
    };
  }

  async personnel(rawDate: unknown) {
    const { debut, fin } = this.jour(rawDate);
    const [payes, horaires, employes] = await Promise.all([
      this.payesDuMois(debut.getUTCFullYear(), debut.getUTCMonth() + 1),
      this.rh.parametres(),
      this.prisma.employe.findMany({
        where: {
          categorie: { in: CATEGORIES_POINTEES },
          dateEmbauche: { lte: fin },
          OR: [{ dateSortie: null }, { dateSortie: { gte: debut } }],
        },
        select: {
          id: true,
          matricule: true,
          nom: true,
          prenom: true,
          fonction: true,
          service: true,
          pointages: { where: { date: { gte: debut, lte: fin } } },
          absences: { where: { date: { gte: debut, lte: fin } } },
          conges: {
            where: {
              statut: 'APPROUVE',
              dateDebut: { lte: fin },
              dateFin: { gte: debut },
            },
            select: { id: true, type: true, dateFin: true },
          },
        },
        orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
      }),
    ]);
    const lignes = employes.map(
      ({ pointages, absences, conges, ...employe }) => {
        const pointage = pointages[0] ?? null;
        const absence = absences[0] ?? null;
        const conge = conges[0] ?? null;
        return {
          employe,
          etat: absence
            ? 'ABSENT'
            : conge
              ? 'CONGE'
              : pointage?.heureArrivee
                ? 'PRESENT'
                : 'A_POINTER',
          pointage,
          absence,
          conge,
          // Sa paie de ce mois est faite : une absence ne s'ajoute ni ne s'efface plus.
          paieFaite: payes.has(employe.id),
          ...(pointage
            ? this.ecarts(pointage, horaires)
            : {
                retardMinutes: 0,
                departAnticipeMinutes: 0,
                minutesTravaillees: 0,
              }),
        };
      },
    );
    const compter = (etat: string) =>
      lignes.filter((ligne) => ligne.etat === etat).length;
    return {
      date: debut,
      horaires: {
        heureArrivee: horaires.heureArrivee,
        heureDepart: horaires.heureDepart,
        toleranceRetard: horaires.toleranceRetard,
      },
      synthese: {
        effectif: lignes.length,
        presents: compter('PRESENT'),
        absents: compter('ABSENT'),
        enConge: compter('CONGE'),
        aPointer: compter('A_POINTER'),
        retards: lignes.filter((ligne) => ligne.retardMinutes > 0).length,
      },
      lignes,
    };
  }

  private async employePointe(id: string) {
    const employe = await this.prisma.employe.findUnique({ where: { id } });
    if (!employe)
      throw new NotFoundException(
        "Cette personne n'est plus dans la liste du personnel",
      );
    if (!CATEGORIES_POINTEES.includes(employe.categorie))
      throw new BadRequestException(
        'Un professeur se note cours par cours, pas à la journée',
      );
    return employe;
  }

  async pointer(employeId: string, body: Body, acteur: Acteur) {
    await this.employePointe(employeId);
    const { debut, fin } = this.jour(body.date);
    const heure = (value: unknown, libelle: string) =>
      typeof value === 'string' && value.trim()
        ? parseHeure(value, libelle)
        : null;
    const heureArrivee = heure(body.heureArrivee, "L'heure d'arrivée");
    const heureDepart = heure(body.heureDepart, "L'heure de départ");
    if (heureDepart && !heureArrivee)
      throw new BadRequestException("Mettez aussi l'heure d'arrivée");
    if (
      heureArrivee &&
      heureDepart &&
      minutes(heureDepart) <= minutes(heureArrivee)
    )
      throw new BadRequestException(
        "L'heure de départ doit être après l'heure d'arrivée",
      );
    // La personne est venue : l'absence notée ce jour-là était une erreur. Elle
    // s'enlève par le dossier, qui refuse si la paie du mois est déjà validée.
    if (heureArrivee)
      for (const absence of await this.prisma.absencePersonnel.findMany({
        where: { employeId, date: { gte: debut, lte: fin } },
        select: { id: true },
      }))
        await this.rh.removeAbsence(absence.id);
    const observation = texteOptionnel(body.observation, 200);
    if (!heureArrivee && !observation)
      await this.prisma.pointagePersonnel.deleteMany({
        where: { employeId, date: debut },
      });
    else
      await this.prisma.pointagePersonnel.upsert({
        where: { employeId_date: { employeId, date: debut } },
        create: {
          employeId,
          date: debut,
          heureArrivee,
          heureDepart,
          observation,
          saisieParNom: acteur.nom,
        },
        update: {
          heureArrivee,
          heureDepart,
          observation,
          saisieParNom: acteur.nom,
        },
      });
    return this.personnel(debut.toISOString());
  }

  // Absence d'une journée : elle rejoint les absences du dossier et, non
  // justifiée, sera retenue sur le salaire du mois.
  async noterAbsent(employeId: string, body: Body, acteur: Acteur) {
    await this.employePointe(employeId);
    const { debut, fin } = this.jour(body.date);
    const existante = await this.prisma.absencePersonnel.findFirst({
      where: { employeId, date: { gte: debut, lte: fin } },
    });
    if (existante)
      throw new ConflictException('Cette absence est déjà enregistrée');
    await this.rh.createAbsence(
      employeId,
      {
        date: debut.toISOString(),
        jours: 1,
        justifiee: body.justifiee === true,
        motif: body.motif,
      },
      acteur,
    );
    await this.prisma.pointagePersonnel.deleteMany({
      where: { employeId, date: debut },
    });
    return this.personnel(debut.toISOString());
  }

  // Remet la journée d'un employé à « à pointer ».
  async effacer(employeId: string, rawDate: unknown) {
    const { debut, fin } = this.jour(rawDate);
    const absences = await this.prisma.absencePersonnel.findMany({
      where: { employeId, date: { gte: debut, lte: fin } },
    });
    // Passe par le dossier : une absence déjà retenue par une paie validée ne s'efface pas.
    for (const absence of absences) await this.rh.removeAbsence(absence.id);
    await this.prisma.pointagePersonnel.deleteMany({
      where: { employeId, date: debut },
    });
    return this.personnel(debut.toISOString());
  }

  // Récapitulatif du mois : jours pointés, retards, départs anticipés, absences.
  async recapPersonnel(query: { annee?: string; mois?: string }) {
    const maintenant = new Date();
    const annee = parseEntier(
      query.annee ?? maintenant.getUTCFullYear(),
      "L'année",
      2020,
      2100,
    );
    const moisNumero = parseEntier(
      query.mois ?? maintenant.getUTCMonth() + 1,
      'Le mois',
      1,
      12,
    );
    const mois = bornesDuMois(annee, moisNumero);
    const [horaires, employes] = await Promise.all([
      this.rh.parametres(),
      this.prisma.employe.findMany({
        where: {
          categorie: { in: CATEGORIES_POINTEES },
          dateEmbauche: { lte: mois.fin },
          OR: [{ dateSortie: null }, { dateSortie: { gte: mois.debut } }],
        },
        select: {
          id: true,
          matricule: true,
          nom: true,
          prenom: true,
          fonction: true,
          pointages: { where: { date: { gte: mois.debut, lte: mois.fin } } },
          absences: { where: { date: { gte: mois.debut, lte: mois.fin } } },
        },
        orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
      }),
    ]);
    return {
      annee,
      mois: moisNumero,
      lignes: employes.map(({ pointages, absences, ...employe }) => {
        const ecarts = pointages.map((pointage) =>
          this.ecarts(pointage, horaires),
        );
        const somme = (cle: keyof (typeof ecarts)[number]) =>
          ecarts.reduce((total, ecart) => total + ecart[cle], 0);
        return {
          employe,
          joursPointes: pointages.filter((pointage) => pointage.heureArrivee)
            .length,
          retards: ecarts.filter((ecart) => ecart.retardMinutes > 0).length,
          minutesRetard: somme('retardMinutes'),
          departsAnticipes: ecarts.filter(
            (ecart) => ecart.departAnticipeMinutes > 0,
          ).length,
          minutesDepartAnticipe: somme('departAnticipeMinutes'),
          heuresTravaillees:
            Math.round((somme('minutesTravaillees') / 60) * 10) / 10,
          joursAbsence: absences.reduce(
            (total, absence) => total + Number(absence.jours),
            0,
          ),
          joursAbsenceInjustifiee: absences
            .filter((absence) => !absence.justifiee)
            .reduce((total, absence) => total + Number(absence.jours), 0),
        };
      }),
    };
  }

  // ---------- Enseignants : émargement par créneau ----------

  /** Ce que la paie a déjà compté : les paies validées, et les professeurs de celle de ce mois. */
  // Ceux dont la paie de ce mois est validée.
  private async payesDuMois(annee: number, mois: number) {
    const bulletins = await this.prisma.bulletinPaie.findMany({
      where: { periode: { annee, mois, statut: { not: 'OUVERTE' } } },
      select: { employeId: true },
    });
    return new Set(bulletins.map((bulletin) => bulletin.employeId));
  }

  private async paiesFaites(annee: number, mois: number) {
    const [validees, professeurs] = await Promise.all([
      this.prisma.periodePaie.findMany({
        where: { statut: { not: 'OUVERTE' } },
        select: { id: true },
      }),
      this.payesDuMois(annee, mois),
    ]);
    const paies = new Set(validees.map((paie) => paie.id));
    // Un cours payé, ou d'un mois payé. Venu noté après la paie, sans appel : ses heures attendent la prochaine.
    return (
      enseignantId?: string | null,
      seance?: { contenu: string; periodePaieId: string | null },
    ) =>
      Boolean(
        (seance?.periodePaieId && paies.has(seance.periodePaieId)) ||
        (enseignantId &&
          professeurs.has(enseignantId) &&
          seance?.contenu !== CAHIER_A_COMPLETER),
      );
  }

  async enseignants(
    rawDate: unknown,
    paies?: ReturnType<PointageService['paiesFaites']>,
  ) {
    const { debut, fin } = this.jour(rawDate);
    const creneaux = await this.prisma.creneau.findMany({
      where: {
        jour: debut.getUTCDay(),
        cours: {
          classe: {
            anneeAcademique: {
              dateDebut: { lte: fin },
              dateFin: { gte: debut },
            },
          },
        },
      },
      include: {
        salle: { select: { nom: true } },
        cours: {
          include: {
            matiere: { select: { nom: true, code: true } },
            enseignant: {
              select: { id: true, nom: true, prenom: true, matricule: true },
            },
            classe: { include: { filiere: true } },
          },
        },
      },
      orderBy: [{ heureDebut: 'asc' }],
    });
    const jourDit = { date: { gte: debut, lte: fin } };
    const [heuresFigees, seances, absences] = await Promise.all([
      paies ??
        this.paiesFaites(debut.getUTCFullYear(), debut.getUTCMonth() + 1),
      this.prisma.seanceCours.findMany({
        where: jourDit,
        include: {
          enseignant: { select: { id: true, nom: true, prenom: true } },
          cours: {
            include: {
              matiere: { select: { nom: true } },
              classe: { include: { filiere: true } },
            },
          },
          _count: { select: { absences: true } },
        },
        orderBy: { heureDebut: 'asc' },
      }),
      this.prisma.absenceEnseignant.findMany({ where: jourDit }),
    ]);
    const cle = (coursId: string, heureDebut: string) =>
      `${coursId}@${heureDebut}`;
    const prevus = new Set(
      creneaux.map((creneau) => cle(creneau.coursId, creneau.heureDebut)),
    );
    const vus = new Set<string>();
    const lignes = creneaux.flatMap((creneau) => {
      if (creneau.regroupement) {
        if (vus.has(creneau.regroupement)) return [];
        vus.add(creneau.regroupement);
      }
      // Une ligne par classe qui suit ce cours : chacune a son appel.
      const parClasse = (
        creneau.regroupement
          ? creneaux.filter(
              (item) => item.regroupement === creneau.regroupement,
            )
          : [creneau]
      )
        .map((item) => {
          const tenue = seances.find(
            (seance) =>
              seance.coursId === item.coursId &&
              seance.heureDebut === item.heureDebut,
          );
          return {
            coursId: item.coursId,
            classeId: item.cours.classeId,
            classe: nomClasse(item.cours.classe),
            seanceId: tenue?.id ?? null,
            appelFait: tenue ? tenue.contenu !== CAHIER_A_COMPLETER : false,
            absents: tenue?._count.absences ?? 0,
          };
        })
        .sort((first, second) =>
          first.classe.localeCompare(second.classe, 'fr'),
        );
      const classes = parClasse.map((item) => item.classe);
      const seance = seances.find(
        (item) =>
          item.coursId === creneau.coursId &&
          item.heureDebut === creneau.heureDebut,
      );
      const absence = absences.find(
        (item) =>
          item.coursId === creneau.coursId &&
          item.heureDebut === creneau.heureDebut,
      );
      return [
        {
          creneauId: creneau.id,
          heureDebut: creneau.heureDebut,
          heureFin: creneau.heureFin,
          classe: classes.join(' · '),
          commun: classes.length > 1,
          parClasse,
          matiere: creneau.cours.matiere.nom,
          salle: creneau.salle?.nom ?? null,
          enseignant: seance?.enseignant ?? creneau.cours.enseignant,
          etat: seance ? 'PRESENT' : absence ? 'ABSENT' : 'A_POINTER',
          heuresFigees: heuresFigees(
            (seance?.enseignant ?? creneau.cours.enseignant)?.id,
            seance,
          ),
          seance: seance
            ? {
                id: seance.id,
                dureeMinutes: seance.dureeMinutes,
                cahierRempli: seance.contenu !== CAHIER_A_COMPLETER,
                heureArrivee: seance.heureArrivee,
                heureDepart: seance.heureDepart,
                retardMinutes: seance.heureArrivee
                  ? Math.max(
                      0,
                      minutes(seance.heureArrivee) -
                        minutes(creneau.heureDebut),
                    )
                  : 0,
                departAnticipeMinutes: seance.heureDepart
                  ? Math.max(
                      0,
                      minutes(creneau.heureFin) - minutes(seance.heureDepart),
                    )
                  : 0,
              }
            : null,
          absence: absence
            ? {
                id: absence.id,
                justifiee: absence.justifiee,
                motif: absence.motif,
              }
            : null,
        },
      ];
    });
    const compter = (etat: string) =>
      lignes.filter((ligne) => ligne.etat === etat).length;
    return {
      date: debut,
      synthese: {
        creneaux: lignes.length,
        presents: compter('PRESENT'),
        absents: compter('ABSENT'),
        aPointer: compter('A_POINTER'),
      },
      lignes,
      // Séances tenues ce jour en dehors de l'emploi du temps (rattrapages).
      exceptionnelles: seances
        .filter((seance) => !prevus.has(cle(seance.coursId, seance.heureDebut)))
        .map((seance) => ({
          id: seance.id,
          coursId: seance.coursId,
          classeId: seance.cours.classeId,
          heureDebut: seance.heureDebut,
          dureeMinutes: seance.dureeMinutes,
          appelFait: seance.contenu !== CAHIER_A_COMPLETER,
          absents: seance._count.absences,
          classe: nomClasse(seance.cours.classe),
          matiere: seance.cours.matiere.nom,
          enseignant: seance.enseignant,
          heuresFigees: heuresFigees(seance.enseignantId, seance),
        })),
    };
  }

  // Le compte d'un enseignant sans autre fonction : il n'a affaire qu'à ses
  // propres cours. Vide pour la scolarité, la RH et l'administration.
  private async enseignantSeul(acteur: Acteur): Promise<string | null> {
    if (
      ['hr', 'academics', 'deliberations'].some((zone) =>
        peut(acteur, `view:${zone}`),
      )
    )
      return null;
    const employe = await this.prisma.employe.findUnique({
      where: { utilisateurId: acteur.id },
      select: { id: true, categorie: true },
    });
    return employe?.categorie.startsWith('ENSEIGNANT') ? employe.id : null;
  }

  // Les cours d'un jour, tels que cette personne peut les voir.
  async enseignantsPour(rawDate: unknown, acteur: Acteur) {
    const [jour, seul] = await Promise.all([
      this.enseignants(rawDate),
      this.enseignantSeul(acteur),
    ]);
    if (!seul) return { ...jour, seulementLesSiens: false };
    const lignes = jour.lignes.filter((ligne) => ligne.enseignant?.id === seul);
    const compter = (etat: string) =>
      lignes.filter((ligne) => ligne.etat === etat).length;
    return {
      ...jour,
      seulementLesSiens: true,
      synthese: {
        creneaux: lignes.length,
        presents: compter('PRESENT'),
        absents: compter('ABSENT'),
        aPointer: compter('A_POINTER'),
      },
      lignes,
      exceptionnelles: jour.exceptionnelles.filter(
        (seance) => seance.enseignant?.id === seul,
      ),
    };
  }

  // Le créneau, à condition qu'il tombe bien le jour pointé.
  private async creneauDuJour(creneauId: unknown, debut: Date, acteur: Acteur) {
    const creneau = await this.prisma.creneau.findUnique({
      where: { id: texteRequis(creneauId, 'Le cours') },
      include: {
        cours: { include: { classe: { include: { anneeAcademique: true } } } },
      },
    });
    if (!creneau)
      throw new NotFoundException("Ce cours n'est plus dans l'emploi du temps");
    const seul = await this.enseignantSeul(acteur);
    if (seul && creneau.cours.enseignantId !== seul)
      throw new NotFoundException("Ce cours n'est pas l'un des vôtres");
    if (creneau.jour !== debut.getUTCDay())
      throw new BadRequestException("Ce cours n'a pas lieu ce jour-là");
    const annee = creneau.cours.classe.anneeAcademique;
    if (annee.statut === 'CLOTUREE')
      throw new ConflictException(
        'Cette année est terminée : plus rien ne peut y être changé',
      );
    if (debut < annee.dateDebut || debut > annee.dateFin)
      throw new BadRequestException(
        `La date est en dehors de l'année ${annee.libelle}`,
      );
    return creneau;
  }

  private async creneauxLies(creneau: {
    id: string;
    coursId: string;
    heureDebut: string;
    heureFin: string;
    regroupement: string | null;
    cours: { enseignantId: string | null };
  }) {
    if (!creneau.regroupement) return [creneau];
    return this.prisma.creneau.findMany({
      where: { regroupement: creneau.regroupement },
      include: { cours: true },
    });
  }

  async marquerPresent(body: Body, acteur: Acteur) {
    const { debut } = this.jour(body.date);
    const premier = await this.creneauDuJour(body.creneauId, debut, acteur);
    const heures = {
      arrivee:
        body.heureArrivee === undefined || body.heureArrivee === ''
          ? premier.heureDebut
          : parseHeure(body.heureArrivee, "L'heure d'arrivée"),
      depart:
        body.heureDepart === undefined || body.heureDepart === ''
          ? premier.heureFin
          : parseHeure(body.heureDepart, "L'heure de départ"),
    };
    for (const creneau of await this.creneauxLies(premier))
      await this.presentSurCreneau(creneau, debut, acteur, heures);
    return this.enseignants(debut.toISOString());
  }

  // Temps réellement passé dans le créneau : c'est lui qui est payé, jamais plus
  // que le créneau (arrivé en avance ou parti après, on s'arrête au créneau).
  private tempsPasse(
    creneau: { heureDebut: string; heureFin: string },
    heures: { arrivee: string; depart: string },
  ) {
    if (minutes(heures.depart) <= minutes(heures.arrivee))
      throw new BadRequestException(
        "L'heure de départ doit être après l'heure d'arrivée",
      );
    const duree =
      Math.min(minutes(heures.depart), minutes(creneau.heureFin)) -
      Math.max(minutes(heures.arrivee), minutes(creneau.heureDebut));
    if (duree <= 0)
      throw new BadRequestException(
        `Ces heures sont en dehors du cours (${creneau.heureDebut} à ${creneau.heureFin}) : rien ne serait payé. Notez plutôt le professeur absent.`,
      );
    return duree;
  }

  private async presentSurCreneau(
    creneau: {
      coursId: string;
      heureDebut: string;
      heureFin: string;
      cours: { enseignantId: string | null };
    },
    debut: Date,
    acteur: Acteur,
    heures: { arrivee: string; depart: string },
  ) {
    const dureeMinutes = this.tempsPasse(creneau, heures);
    const enseignantId = creneau.cours.enseignantId;
    if (!enseignantId)
      throw new BadRequestException(
        "Cette matière n'a pas encore de professeur : choisissez-le, puis notez le cours",
      );
    const existante = await this.prisma.seanceCours.findFirst({
      where: {
        coursId: creneau.coursId,
        date: debut,
        heureDebut: creneau.heureDebut,
      },
    });
    // Déjà émargée : on corrige ses heures, tant qu'elle n'est pas payée.
    if (existante) {
      if (existante.periodePaieId) {
        const paie = await this.prisma.periodePaie.findUnique({
          where: { id: existante.periodePaieId },
        });
        if (paie && paie.statut !== 'OUVERTE')
          throw new ConflictException(
            'Ce cours a déjà été payé au professeur : ses heures ne changent plus',
          );
      }
      await this.prisma.seanceCours.update({
        where: { id: existante.id },
        data: {
          heureArrivee: heures.arrivee,
          heureDepart: heures.depart,
          dureeMinutes,
        },
      });
      return;
    }
    await this.prisma.$transaction([
      this.prisma.absenceEnseignant.deleteMany({
        where: {
          coursId: creneau.coursId,
          date: debut,
          heureDebut: creneau.heureDebut,
        },
      }),
      this.prisma.seanceCours.create({
        data: {
          coursId: creneau.coursId,
          date: debut,
          heureDebut: creneau.heureDebut,
          heureArrivee: heures.arrivee,
          heureDepart: heures.depart,
          dureeMinutes,
          contenu: CAHIER_A_COMPLETER,
          enseignantId,
          saisieParId: acteur.id,
          saisieParNom: acteur.nom,
        },
      }),
    ]);
  }

  async marquerAbsent(body: Body, acteur: Acteur) {
    const { debut } = this.jour(body.date);
    const premier = await this.creneauDuJour(body.creneauId, debut, acteur);
    for (const creneau of await this.creneauxLies(premier))
      await this.absentSurCreneau(creneau, debut, body, acteur);
    return this.enseignants(debut.toISOString());
  }

  private async absentSurCreneau(
    creneau: {
      coursId: string;
      heureDebut: string;
      heureFin: string;
      cours: { enseignantId: string | null };
    },
    debut: Date,
    body: Body,
    acteur: Acteur,
  ) {
    const enseignantId = creneau.cours.enseignantId;
    if (!enseignantId)
      throw new BadRequestException(
        "Cette matière n'a pas encore de professeur : choisissez-le, puis notez le cours",
      );
    const seance = await this.prisma.seanceCours.findFirst({
      where: {
        coursId: creneau.coursId,
        date: debut,
        heureDebut: creneau.heureDebut,
      },
    });
    if (seance)
      throw new ConflictException(
        'Ce cours est noté comme fait : effacez-le, puis notez l’absence',
      );
    const justifiee = body.justifiee === true;
    const donnees = {
      enseignantId,
      dureeMinutes: minutes(creneau.heureFin) - minutes(creneau.heureDebut),
      justifiee,
      motif: justifiee
        ? texteRequis(body.motif, 'La raison', 3, 300)
        : texteOptionnel(body.motif, 300),
      saisieParNom: acteur.nom,
    };
    await this.prisma.absenceEnseignant.upsert({
      where: {
        coursId_date_heureDebut: {
          coursId: creneau.coursId,
          date: debut,
          heureDebut: creneau.heureDebut,
        },
      },
      create: {
        ...donnees,
        coursId: creneau.coursId,
        date: debut,
        heureDebut: creneau.heureDebut,
      },
      update: donnees,
    });
  }

  // Remet un créneau (et ceux du même cours commun) à « à pointer ».
  async annulerEmargement(creneauId: string, rawDate: unknown, acteur: Acteur) {
    const { debut } = this.jour(rawDate);
    const premier = await this.creneauDuJour(creneauId, debut, acteur);
    for (const creneau of await this.creneauxLies(premier))
      await this.annulerSurCreneau(creneau, debut);
    return this.enseignants(debut.toISOString());
  }

  private async annulerSurCreneau(
    creneau: { coursId: string; heureDebut: string },
    debut: Date,
  ) {
    const ou = {
      coursId: creneau.coursId,
      date: debut,
      heureDebut: creneau.heureDebut,
    };
    const seance = await this.prisma.seanceCours.findFirst({
      where: ou,
      include: { _count: { select: { absences: true } } },
    });
    if (seance) {
      // Un cahier de textes rempli ou un appel fait ne s'efface pas d'ici.
      if (seance.contenu !== CAHIER_A_COMPLETER || seance._count.absences)
        throw new ConflictException(
          "L'appel de ce cours est déjà fait : ouvrez le cours, puis « Effacer ce cours »",
        );
      if (seance.periodePaieId) {
        const paie = await this.prisma.periodePaie.findUnique({
          where: { id: seance.periodePaieId },
        });
        if (paie && paie.statut !== 'OUVERTE')
          throw new ConflictException(
            'Ce cours a déjà été payé au professeur : il ne change plus',
          );
      }
      await this.prisma.seanceCours.delete({ where: { id: seance.id } });
    }
    await this.prisma.absenceEnseignant.deleteMany({ where: ou });
  }

  private moisDemande(query: { annee?: string; mois?: string }) {
    const maintenant = new Date();
    const annee = parseEntier(
      query.annee ?? maintenant.getUTCFullYear(),
      "L'année",
      2020,
      2100,
    );
    const moisNumero = parseEntier(
      query.mois ?? maintenant.getUTCMonth() + 1,
      'Le mois',
      1,
      12,
    );
    return { annee, moisNumero, mois: bornesDuMois(annee, moisNumero) };
  }

  // La feuille de pointage d'un enseignant : chacun de ses créneaux du mois,
  // jusqu'à aujourd'hui, avec ce qui a déjà été saisi.
  async ficheEnseignant(
    query: { employeId?: string; annee?: string; mois?: string },
    acteur: Acteur,
  ) {
    const employeId =
      (await this.enseignantSeul(acteur)) ??
      texteRequis(query.employeId, 'Le professeur');
    const enseignant = await this.prisma.employe.findUnique({
      where: { id: employeId },
      select: { id: true, nom: true, prenom: true, matricule: true },
    });
    if (!enseignant)
      throw new NotFoundException(
        "Ce professeur n'est plus dans la liste du personnel",
      );
    const { annee, moisNumero, mois } = this.moisDemande(query);
    const [creneaux, seances] = await Promise.all([
      this.prisma.creneau.findMany({
        where: { cours: { enseignantId: employeId } },
        select: { jour: true },
        distinct: ['jour'],
      }),
      this.prisma.seanceCours.findMany({
        where: {
          enseignantId: employeId,
          date: { gte: mois.debut, lte: mois.fin },
        },
        select: { date: true },
      }),
    ]);
    const joursDeCours = new Set(creneaux.map((creneau) => creneau.jour));
    const joursTenus = new Set(
      seances.map((seance) => seance.date.toISOString().slice(0, 10)),
    );
    const dates: string[] = [];
    const aujourdhui = maintenantLocal().jour;
    for (
      let jour = mois.debut;
      jour <= mois.fin && jour <= aujourdhui;
      jour = new Date(jour.getTime() + JOUR_MS)
    ) {
      const date = jour.toISOString().slice(0, 10);
      if (joursDeCours.has(jour.getUTCDay()) || joursTenus.has(date))
        dates.push(date);
    }
    const jours: Array<{
      date: string;
      jour: Awaited<ReturnType<PointageService['enseignants']>>;
    }> = [];
    const paies = this.paiesFaites(annee, moisNumero);
    // Par paquets, pour ne pas prendre toutes les connexions à la base.
    for (let index = 0; index < dates.length; index += 5)
      jours.push(
        ...(await Promise.all(
          dates.slice(index, index + 5).map(async (date) => ({
            date,
            jour: await this.enseignants(date, paies),
          })),
        )),
      );
    const lignes = jours.flatMap(({ date, jour }) =>
      jour.lignes
        .filter((ligne) => ligne.enseignant?.id === employeId)
        .map((ligne) => ({ date, ...ligne })),
    );
    const exceptionnelles = jours.flatMap(({ date, jour }) =>
      jour.exceptionnelles
        .filter((seance) => seance.enseignant?.id === employeId)
        .map((seance) => ({ date, ...seance })),
    );
    // Un rattrapage commun à plusieurs classes ne compte qu'une fois.
    const rattrapages = seancesUniques(
      exceptionnelles.map((seance) => ({
        ...seance,
        date: new Date(seance.date),
      })),
    );
    const total =
      lignes.reduce(
        (somme, ligne) => somme + (ligne.seance?.dureeMinutes ?? 0),
        0,
      ) + rattrapages.reduce((somme, seance) => somme + seance.dureeMinutes, 0);
    return {
      annee,
      mois: moisNumero,
      enseignant,
      lignes,
      exceptionnelles,
      heures: Math.round((total / 60) * 100) / 100,
      aPointer: lignes.filter((ligne) => ligne.etat === 'A_POINTER').length,
    };
  }

  // Récapitulatif du mois par enseignant : séances tenues, heures, absences, et
  // ce qu'on lui doit pour les heures qui ne lui ont pas encore été versées.
  async recapEnseignants(
    query: { annee?: string; mois?: string },
    acteur: Acteur,
  ) {
    const { annee, moisNumero, mois } = this.moisDemande(query);
    const voitMontants = ['hr', 'payroll', 'payroll-approval'].some((zone) =>
      peut(acteur, `view:${zone}`),
    );
    const versees = (
      await this.prisma.periodePaie.findMany({
        where: { statut: 'PAYEE' },
        select: { id: true },
      })
    ).map((periode) => periode.id);
    const nonVersees = {
      date: { lte: mois.fin },
      OR: [{ periodePaieId: null }, { periodePaieId: { notIn: versees } }],
    };
    const duMois = { date: { gte: mois.debut, lte: mois.fin } };
    const seul = await this.enseignantSeul(acteur);
    const enseignants = await this.prisma.employe.findMany({
      where: {
        ...(seul ? { id: seul } : {}),
        OR: [
          { seances: { some: duMois } },
          { absencesCours: { some: duMois } },
          { seances: { some: nonVersees } },
        ],
      },
      select: {
        id: true,
        matricule: true,
        nom: true,
        prenom: true,
        contrats: { orderBy: { dateDebut: 'desc' } },
        seances: {
          where: { date: { lte: mois.fin } },
          select: {
            id: true,
            date: true,
            heureDebut: true,
            heureArrivee: true,
            dureeMinutes: true,
            periodePaieId: true,
          },
          orderBy: { date: 'asc' },
        },
        absencesCours: {
          where: duMois,
          select: {
            date: true,
            heureDebut: true,
            dureeMinutes: true,
            justifiee: true,
          },
        },
      },
      orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
    });
    const heures = (liste: Array<{ dureeMinutes: number }>) =>
      Math.round(
        (liste.reduce((total, item) => total + item.dureeMinutes, 0) / 60) * 10,
      ) / 10;
    return {
      annee,
      mois: moisNumero,
      lignes: enseignants.map(
        ({
          seances: toutes,
          absencesCours: manquees,
          contrats,
          ...employe
        }) => {
          const seances = seancesUniques(
            toutes.filter((seance) => seance.date >= mois.debut),
          );
          const impayees = toutes.filter(
            (seance) =>
              !seance.periodePaieId || !versees.includes(seance.periodePaieId),
          );
          const contrat = contrats.find((item) => Number(item.tauxHoraire) > 0);
          const duMoisPaye = contrat
            ? heuresAPayer(seances, contrats, contrat)
            : null;
          const du = contrat ? heuresAPayer(impayees, contrats, contrat) : null;
          // Les cours des mois d'avant que la paie n'a pas encore pris.
          const avant = contrat
            ? heuresAPayer(
                impayees.filter((seance) => seance.date < mois.debut),
                contrats,
                contrat,
              )
            : null;
          const absencesCours = seancesUniques(manquees);
          return {
            employe,
            seances: seances.length,
            heuresFaites: heures(seances),
            // Vide sans tarif à la séance (salaire fixe ou contrat à saisir).
            paie: voitMontants
              ? {
                  tarif: contrat
                    ? {
                        montant: Number(contrat.tarifMontant),
                        minutes: contrat.tarifMinutes,
                        horaire: Number(contrat.tauxHoraire),
                        rythme: contrat.periodicitePaie,
                      }
                    : null,
                  salaireFixe: contrats.some(
                    (item) => Number(item.salaireBase) > 0,
                  ),
                  montantMois: duMoisPaye?.montant ?? null,
                  heuresDues: du?.heures ?? null,
                  montantDu: du?.montant ?? null,
                  montantAvant: avant?.montant ?? null,
                }
              : null,
            absences: absencesCours.length,
            absencesInjustifiees: absencesCours.filter(
              (item) => !item.justifiee,
            ).length,
            heuresManquees: heures(absencesCours),
            // Arrivées après le début du créneau : nombre et minutes cumulées.
            retards: seances.filter(
              (seance) =>
                seance.heureArrivee &&
                minutes(seance.heureArrivee) > minutes(seance.heureDebut),
            ).length,
            minutesRetard: seances.reduce(
              (total, seance) =>
                total +
                (seance.heureArrivee
                  ? Math.max(
                      0,
                      minutes(seance.heureArrivee) - minutes(seance.heureDebut),
                    )
                  : 0),
              0,
            ),
          };
        },
      ),
    };
  }
}
