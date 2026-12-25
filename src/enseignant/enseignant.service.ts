import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Acteur } from '../common/acteur';
import { minutes, parseDate, parseEntier, texteRequis } from '../common/saisie';
import { ScolariteService } from '../academique/scolarite.service';
import { CloudinaryService } from '../fichiers/cloudinary.service';
import { PrismaService } from '../prisma/prisma.service';
import { maintenantLocal } from '../common/heure-locale';
import { CAHIER_A_COMPLETER } from '../rh/rh.rules';

type Body = Record<string, unknown>;

// Au-delà de ce délai après le début du cours, un étudiant scanné est en retard.
export const TOLERANCE_RETARD_MINUTES = 15;

// Un appel commencé et pas encore envoyé peut partir jusqu'à deux semaines après.
const JOURS_POUR_ENVOYER = 14;
const UN_JOUR = 24 * 60 * 60 * 1000;

const empreinte = (jeton: string) =>
  createHash('sha256').update(jeton).digest('hex');

const nomClasse = (classe: {
  niveau: string;
  groupe: string;
  filiere: { code: string };
}) =>
  `${classe.filiere.code} ${classe.niveau}${classe.groupe === 'A' ? '' : ` ${classe.groupe}`}`;

// L'application des enseignants : leurs cours du jour et l'appel par scan des
// cartes d'étudiant. Tout passe par la fiche employé liée au compte connecté.
@Injectable()
export class EnseignantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scolarite: ScolariteService,
    private readonly cloudinary: CloudinaryService,
  ) {}

  private async enseignant(acteur: Acteur) {
    const employe = await this.prisma.employe.findUnique({
      where: { utilisateurId: acteur.id },
      select: {
        id: true,
        nom: true,
        prenom: true,
        matricule: true,
        categorie: true,
        statut: true,
      },
    });
    if (!employe || !employe.categorie.startsWith('ENSEIGNANT'))
      throw new ForbiddenException(
        "Votre compte n'est pas encore relié à votre fiche de professeur. Demandez-le à la personne qui s'occupe du personnel.",
      );
    if (employe.statut !== 'ACTIF')
      throw new ForbiddenException(
        "Votre fiche dit que vous avez quitté l'école. Voyez la personne qui s'occupe du personnel.",
      );
    return employe;
  }

  // Les créneaux du jour de l'enseignant ; les cours communs à plusieurs
  // classes (même regroupement) ne font qu'un seul appel.
  private async creneauxDuJour(employeId: string, jour: Date) {
    const fin = new Date(jour.getTime() + UN_JOUR - 1);
    const creneaux = await this.prisma.creneau.findMany({
      where: {
        jour: jour.getUTCDay(),
        cours: {
          enseignantId: employeId,
          classe: {
            anneeAcademique: {
              dateDebut: { lte: fin },
              dateFin: { gte: jour },
            },
          },
        },
      },
      include: {
        salle: { select: { nom: true } },
        cours: {
          include: {
            matiere: { select: { nom: true } },
            classe: { include: { filiere: { select: { code: true } } } },
          },
        },
      },
      orderBy: { heureDebut: 'asc' },
    });
    const groupes = new Map<string, typeof creneaux>();
    for (const creneau of creneaux) {
      const cle = creneau.regroupement ?? creneau.id;
      groupes.set(cle, [...(groupes.get(cle) ?? []), creneau]);
    }
    return [...groupes.values()];
  }

  // La paie de ce mois est faite : un cours pas encore noté n'y entre plus de lui-même.
  private async paieFaite(employeId: string, jour: Date) {
    const bulletins = await this.prisma.bulletinPaie.count({
      where: {
        employeId,
        periode: {
          annee: jour.getUTCFullYear(),
          mois: jour.getUTCMonth() + 1,
          statut: { not: 'OUVERTE' },
        },
      },
    });
    return bulletins > 0;
  }

  async coursDuJour(acteur: Acteur) {
    const employe = await this.enseignant(acteur);
    const { jour, heure } = maintenantLocal();
    const groupes = await this.creneauxDuJour(employe.id, jour);
    const seances = await this.prisma.seanceCours.findMany({
      where: {
        date: jour,
        coursId: { in: groupes.flat().map((creneau) => creneau.coursId) },
      },
      select: {
        coursId: true,
        heureDebut: true,
        contenu: true,
        _count: { select: { absences: true, retards: true } },
      },
    });
    const payes = await this.paieFaite(employe.id, jour);
    return {
      enseignant: employe,
      date: jour,
      heure,
      toleranceRetard: TOLERANCE_RETARD_MINUTES,
      cours: groupes.map((groupe) => {
        const [premier] = groupe;
        const tenues = groupe.map((creneau) =>
          seances.find(
            (seance) =>
              seance.coursId === creneau.coursId &&
              seance.heureDebut === creneau.heureDebut,
          ),
        );
        const somme = (cle: 'absences' | 'retards') =>
          tenues.reduce(
            (total, seance) => total + (seance?._count[cle] ?? 0),
            0,
          );
        return {
          creneauId: premier.id,
          // Un cours commun a un créneau par classe : tous mènent au même appel.
          creneaux: groupe.map((creneau) => creneau.id),
          heureDebut: premier.heureDebut,
          heureFin: premier.heureFin,
          matiere: premier.cours.matiere.nom,
          classe: groupe
            .map((creneau) => nomClasse(creneau.cours.classe))
            .join(' · '),
          salle: premier.salle?.nom ?? null,
          // Appel déjà fait : cahier de textes rempli pour toutes les classes.
          appelFait: tenues.every(
            (seance) => seance && seance.contenu !== CAHIER_A_COMPLETER,
          ),
          absents: somme('absences'),
          retards: somme('retards'),
          // L'administration doit d'abord noter que le professeur est venu.
          presenceAttendue: payes && !tenues.every(Boolean),
        };
      }),
    };
  }

  private async groupeDe(creneauId: string, employeId: string) {
    const creneau = await this.prisma.creneau.findUnique({
      where: { id: creneauId },
      include: { cours: true },
    });
    if (!creneau || creneau.cours.enseignantId !== employeId)
      throw new NotFoundException("Ce cours n'est pas l'un des vôtres");
    const groupe = creneau.regroupement
      ? await this.prisma.creneau.findMany({
          where: { regroupement: creneau.regroupement },
          include: { cours: true },
        })
      : [creneau];
    return { creneau, groupe };
  }

  // Le jour de l'appel : aujourd'hui, ou un jour récent pour un appel commencé
  // sur le téléphone et pas encore envoyé.
  private jourDuCours(date: unknown, jourPrevu: number) {
    const { jour: aujourdhui } = maintenantLocal();
    const jour =
      date === undefined || date === null || date === ''
        ? aujourdhui
        : parseDate(date, 'La date du cours');
    if (jour > aujourdhui)
      throw new BadRequestException("Ce cours n'a pas encore eu lieu");
    if (aujourdhui.getTime() - jour.getTime() > JOURS_POUR_ENVOYER * UN_JOUR)
      throw new BadRequestException(
        "Ce cours date de plus de deux semaines : voyez l'administration de l'école pour le noter",
      );
    if (jour.getUTCDay() !== jourPrevu)
      throw new BadRequestException(
        jour.getTime() === aujourdhui.getTime()
          ? "Ce cours n'a pas lieu aujourd'hui"
          : "Ce cours n'a pas lieu ce jour-là",
      );
    return { jour, passe: jour < aujourdhui };
  }

  // Le cours d'avant, pour que le professeur voie où il s'était arrêté.
  private coursPrecedent(coursIds: string[], jour: Date) {
    return this.prisma.seanceCours.findFirst({
      where: {
        coursId: { in: coursIds },
        date: { lt: jour },
        contenu: { not: CAHIER_A_COMPLETER },
      },
      select: { date: true, contenu: true },
      orderBy: [{ date: 'desc' }, { heureDebut: 'desc' }],
    });
  }

  // La liste d'appel : les étudiants des classes du cours, avec l'empreinte de
  // leur carte en cours (le jeton lui-même ne quitte pas le serveur).
  async liste(creneauId: string, acteur: Acteur, date?: string) {
    const employe = await this.enseignant(acteur);
    const { creneau, groupe } = await this.groupeDe(creneauId, employe.id);
    const { jour } = this.jourDuCours(date, creneau.jour);
    const inscriptions = await this.prisma.inscription.findMany({
      where: {
        classeId: { in: groupe.map((item) => item.cours.classeId) },
        statut: { not: 'ABANDONNEE' },
      },
      include: {
        personne: {
          select: {
            id: true,
            nom: true,
            prenom: true,
            matricule: true,
            photoUrl: true,
          },
        },
        classe: { include: { filiere: { select: { code: true } } } },
        cartes: {
          where: { active: true, valableJusquau: { gte: new Date() } },
          select: { jeton: true },
        },
      },
    });
    const seances = await this.prisma.seanceCours.findMany({
      where: {
        date: jour,
        heureDebut: creneau.heureDebut,
        coursId: { in: groupe.map((item) => item.coursId) },
      },
      include: { absences: true, retards: true },
    });
    const declarees = seances.filter(
      (seance) => seance.contenu !== CAHIER_A_COMPLETER,
    );
    const precedent = await this.coursPrecedent(
      groupe.map((item) => item.coursId),
      jour,
    );
    return {
      creneauId: creneau.id,
      heureDebut: creneau.heureDebut,
      heureFin: creneau.heureFin,
      precedent,
      // Appel déjà envoyé : on le montre tel qu'il a été enregistré.
      envoye: declarees.length
        ? {
            contenu: declarees[0].contenu,
            absents: declarees.flatMap((seance) =>
              seance.absences.map((absence) => absence.inscriptionId),
            ),
            retards: declarees.flatMap((seance) =>
              seance.retards.map((retard) => ({
                inscriptionId: retard.inscriptionId,
                minutes: retard.minutes,
              })),
            ),
          }
        : null,
      etudiants: inscriptions
        .map((inscription) => ({
          inscriptionId: inscription.id,
          personneId: inscription.personne.id,
          nom: inscription.personne.nom,
          prenom: inscription.personne.prenom,
          matricule: inscription.personne.matricule,
          photo: Boolean(inscription.personne.photoUrl),
          classe: inscription.classe ? nomClasse(inscription.classe) : '',
          cartes: inscription.cartes.map((carte) => empreinte(carte.jeton)),
        }))
        .sort(
          (first, second) =>
            first.nom.localeCompare(second.nom, 'fr') ||
            first.prenom.localeCompare(second.prenom, 'fr'),
        ),
    };
  }

  // Photo d'un étudiant, seulement s'il suit l'un des cours de l'enseignant.
  async photo(personneId: string, acteur: Acteur) {
    const employe = await this.enseignant(acteur);
    const personne = await this.prisma.personne.findFirst({
      where: {
        id: personneId,
        inscriptions: {
          some: {
            statut: { not: 'ABANDONNEE' },
            classe: { cours: { some: { enseignantId: employe.id } } },
          },
        },
      },
      select: { photoUrl: true, photoPublicId: true },
    });
    if (!personne?.photoUrl || !personne.photoPublicId)
      throw new NotFoundException('Aucune photo pour cet étudiant');
    const format = /\.(jpe?g|png|webp)$/i.exec(personne.photoUrl)?.[1] ?? 'jpg';
    return this.cloudinary.telechargerImage(
      personne.photoPublicId,
      format.toLowerCase(),
    );
  }

  // Envoi de l'appel : une séance par classe du cours, avec ce qui a été fait ;
  // les étudiants qui ne sont ni présents ni en retard sont absents. Un second
  // envoi est refusé, sauf si le professeur corrige son appel (« correction »).
  async envoyerAppel(body: Body, acteur: Acteur) {
    const employe = await this.enseignant(acteur);
    const { creneau, groupe } = await this.groupeDe(
      texteRequis(body.creneauId, 'Le cours'),
      employe.id,
    );
    const { heure } = maintenantLocal();
    const { jour, passe } = this.jourDuCours(body.date, creneau.jour);
    if (!passe && minutes(heure) < minutes(creneau.heureDebut))
      throw new BadRequestException(
        `Le cours commence à ${creneau.heureDebut} : l'appel s'envoie une fois le cours commencé`,
      );
    const contenu = texteRequis(
      body.contenu,
      'Ce qui a été fait pendant le cours',
      5,
      2000,
    );
    const presents = new Set(
      Array.isArray(body.presents)
        ? body.presents.filter((id): id is string => typeof id === 'string')
        : [],
    );
    const retards = new Map<string, number>();
    if (Array.isArray(body.retards))
      for (const item of body.retards as Body[])
        retards.set(
          texteRequis(item?.inscriptionId, "L'étudiant en retard"),
          parseEntier(item?.minutes, 'Les minutes de retard', 1, 240),
        );
    const dureeMinutes = Math.max(
      30,
      minutes(creneau.heureFin) - minutes(creneau.heureDebut),
    );
    const dejaNotees = await this.prisma.seanceCours.findMany({
      where: {
        date: jour,
        heureDebut: creneau.heureDebut,
        coursId: { in: groupe.map((item) => item.coursId) },
        contenu: { not: CAHIER_A_COMPLETER },
      },
      include: { absences: true },
    });
    if (dejaNotees.length === groupe.length && body.correction !== true)
      throw new ConflictException('Cet appel est déjà envoyé');
    if (await this.paieFaite(employe.id, jour)) {
      const venu = await this.prisma.seanceCours.count({
        where: {
          date: jour,
          heureDebut: creneau.heureDebut,
          coursId: { in: groupe.map((item) => item.coursId) },
        },
      });
      if (venu < groupe.length)
        throw new ConflictException(
          "La paie de ce mois est déjà faite : demandez à l'administration de noter que vous êtes venu, puis envoyez l'appel",
        );
    }
    const resultats: Array<{
      classeId: string;
      absents: number;
      retards: number;
    }> = [];
    for (const item of groupe) {
      const inscrits = await this.prisma.inscription.findMany({
        where: { classeId: item.cours.classeId, statut: { not: 'ABANDONNEE' } },
        select: { id: true },
      });
      const absents = inscrits.filter(
        (inscription) =>
          !presents.has(inscription.id) && !retards.has(inscription.id),
      );
      const enRetard = inscrits.filter((inscription) =>
        retards.has(inscription.id),
      );
      const notee = dejaNotees.find(
        (seance) => seance.coursId === item.coursId,
      );
      const appel = {
        contenu,
        absents: absents.map((inscription) => {
          // Une excuse déjà notée reste attachée à l'étudiant.
          const connue = notee?.absences.find(
            (absence) => absence.inscriptionId === inscription.id,
          );
          return {
            inscriptionId: inscription.id,
            justifiee: connue?.justifiee ?? false,
            motif: connue?.motif ?? null,
          };
        }),
        retards: enRetard.map((inscription) => ({
          inscriptionId: inscription.id,
          minutes: retards.get(inscription.id),
        })),
      };
      if (notee) await this.scolarite.updateSeance(notee.id, appel, acteur);
      else
        await this.scolarite.createSeance(
          {
            ...appel,
            coursId: item.coursId,
            date: jour.toISOString(),
            heureDebut: item.heureDebut,
            dureeMinutes,
          },
          acteur,
        );
      resultats.push({
        classeId: item.cours.classeId,
        absents: absents.length,
        retards: enRetard.length,
      });
    }
    return {
      envoye: true,
      absents: resultats.reduce((total, item) => total + item.absents, 0),
      retards: resultats.reduce((total, item) => total + item.retards, 0),
    };
  }
}
