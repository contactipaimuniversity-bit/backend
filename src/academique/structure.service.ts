import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Acteur, peut } from '../common/acteur';
import { isUniqueConstraintViolation } from '../common/prisma-errors';
import {
  choix,
  minutes,
  parseDate,
  parseEntier,
  parseHeure,
  parseNombre,
  texteRequis,
} from '../common/saisie';
import { attribuerMatricules } from '../inscriptions/matricules';
import { PrismaService } from '../prisma/prisma.service';
import { STRUCTURE_TYPE } from './structure-type';
import {
  chevauche,
  filiereProche,
  normaliser,
  ReglesNotes,
} from './academique.rules';
import { niveauSuivant, niveauxConnus } from './niveaux';

const PARAMETRES_ID = 'academique';
const STATUTS_ANNEE = ['PREPARATION', 'EN_COURS', 'CLOTUREE'] as const;
/** Un cours déjà commencé : des leçons ou des notes. Sa matière ne se supprime plus. */
const COURS_COMMENCE = {
  OR: [{ seances: { some: {} } }, { evaluations: { some: {} } }],
};
/** Les classes dont on attend encore les résultats de l'année : des étudiants, des matières, rien de validé. */
const RESULTATS_ATTENDUS = {
  inscriptions: { some: { statut: { not: 'ABANDONNEE' as const } } },
  cours: { some: {} },
  deliberations: { none: { semestre: 0, statut: 'CLOTUREE' as const } },
};
const JOURS = ['', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

type Body = Record<string, unknown>;
type Transaction = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];

type MatiereMaquette = {
  code: string;
  nom: string;
  coefficient: number;
  volumeHoraire: number;
  actif?: boolean;
};
type UniteMaquette = {
  semestre: number;
  code: string;
  nom: string;
  credits: number;
  ordre?: number;
  matieres: MatiereMaquette[];
};
type CibleMaquette = {
  anneeId: string | null;
  filiereId: string;
  niveau: string;
};

@Injectable()
export class StructureService {
  constructor(private readonly prisma: PrismaService) {}

  private async unique<T>(action: () => Promise<T>, message: string) {
    try {
      return await action();
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException(message);
      throw error;
    }
  }

  // ---------- Règles ----------

  async parametres() {
    return this.prisma.parametresAcademiques.upsert({
      where: { id: PARAMETRES_ID },
      create: { id: PARAMETRES_ID },
      update: {},
    });
  }

  async regles(): Promise<
    ReglesNotes & {
      seuilAbsences: number;
      blocageImpayes: boolean;
      anonymatObligatoire: boolean;
    }
  > {
    const parametres = await this.parametres();
    return {
      poidsControleContinu: Number(parametres.poidsControleContinu),
      moyenneValidation: Number(parametres.moyenneValidation),
      noteEliminatoire:
        parametres.noteEliminatoire === null
          ? null
          : Number(parametres.noteEliminatoire),
      compensationSemestre: parametres.compensationSemestre,
      compensationAnnuelle: parametres.compensationAnnuelle,
      creditsPassage: parametres.creditsPassage,
      seuilAbsences: Number(parametres.seuilAbsences),
      blocageImpayes: parametres.blocageImpayes,
      anonymatObligatoire: parametres.anonymatObligatoire,
    };
  }

  async updateParametres(body: Body) {
    await this.parametres();
    const data: Record<string, unknown> = {};
    if (body.poidsControleContinu !== undefined)
      data.poidsControleContinu = parseNombre(
        body.poidsControleContinu,
        'La part du contrôle continu',
        0,
        100,
      );
    if (body.moyenneValidation !== undefined)
      data.moyenneValidation = parseNombre(
        body.moyenneValidation,
        'La moyenne pour réussir',
        1,
        20,
      );
    if (body.noteEliminatoire !== undefined)
      data.noteEliminatoire =
        body.noteEliminatoire === null || body.noteEliminatoire === ''
          ? null
          : parseNombre(body.noteEliminatoire, 'La note éliminatoire', 0, 20);
    if (body.creditsPassage !== undefined)
      data.creditsPassage = parseEntier(
        body.creditsPassage,
        'Les crédits de passage',
        0,
        60,
      );
    if (body.seuilAbsences !== undefined)
      data.seuilAbsences = parseNombre(
        body.seuilAbsences,
        "Le seuil d'absences",
        0,
        100,
      );
    for (const key of [
      'compensationSemestre',
      'compensationAnnuelle',
      'blocageImpayes',
      'anonymatObligatoire',
    ])
      if (body[key] !== undefined) data[key] = body[key] === true;
    return this.prisma.parametresAcademiques.update({
      where: { id: PARAMETRES_ID },
      data,
    });
  }

  // ---------- Années ----------

  async annees() {
    const annees = await this.prisma.anneeAcademique.findMany({
      orderBy: { dateDebut: 'desc' },
      include: {
        _count: { select: { classes: true } },
        classes: { where: RESULTATS_ATTENDUS, select: { id: true } },
      },
    });
    // Ce qu'il reste à valider avant de pouvoir terminer l'année.
    return annees.map(({ classes, ...annee }) => ({
      ...annee,
      resultatsAttendus: classes.length,
    }));
  }

  async createAnnee(body: Body) {
    const libelle = texteRequis(body.libelle, "Le libellé de l'année");
    const [debut, fin] = libelle.split('-').map(Number);
    if (!/^\d{4}-\d{4}$/.test(libelle) || fin !== debut + 1)
      throw new BadRequestException("Écrivez l'année comme ceci : 2026-2027");
    const dateDebut = parseDate(body.dateDebut, 'La date de rentrée');
    const dateFin = parseDate(body.dateFin, "La date de fin d'année");
    if (dateFin <= dateDebut)
      throw new BadRequestException('La fin doit être après la rentrée');
    const finSemestre1 = this.finSemestre1(body, dateDebut, dateFin);
    const annee = await this.unique(
      () =>
        this.prisma.anneeAcademique.create({
          data: { libelle, dateDebut, dateFin, finSemestre1 },
        }),
      'Cette année existe déjà',
    );
    // Les maquettes posées avant toute année la rejoignent ; sinon l'année
    // repart des maquettes de l'année la plus proche, modifiables sans effet
    // sur celle-ci.
    const adoptees = await this.prisma.uniteEnseignement.updateMany({
      where: { anneeAcademiqueId: null },
      data: { anneeAcademiqueId: annee.id },
    });
    let reconduites = 0;
    if (!adoptees.count) {
      const avecMaquettes = { id: { not: annee.id }, unites: { some: {} } };
      const source =
        (await this.prisma.anneeAcademique.findFirst({
          where: { ...avecMaquettes, dateDebut: { lt: dateDebut } },
          orderBy: { dateDebut: 'desc' },
        })) ??
        (await this.prisma.anneeAcademique.findFirst({
          where: avecMaquettes,
          orderBy: { dateDebut: 'asc' },
        }));
      if (source)
        reconduites = (await this.reconduire(source.id, annee.id)).unites;
    }
    return { ...annee, maquettesReprises: adoptees.count + reconduites };
  }

  // Fin du premier semestre : facultative, mais toujours à l'intérieur de l'année.
  private finSemestre1(body: Body, dateDebut: Date, dateFin: Date) {
    if (typeof body.finSemestre1 !== 'string' || !body.finSemestre1.trim())
      return null;
    const date = parseDate(body.finSemestre1, 'La fin du premier semestre');
    if (date <= dateDebut || date >= dateFin)
      throw new BadRequestException(
        "La fin du premier semestre doit être entre la rentrée et la fin de l'année",
      );
    return date;
  }

  // Année de travail par défaut : celle qui couvre la date du jour, sinon la plus récente.
  async anneeCourante() {
    return (
      (await this.prisma.anneeAcademique.findFirst({
        where: {
          statut: { not: 'CLOTUREE' },
          dateDebut: { lte: new Date() },
          dateFin: { gte: new Date() },
        },
        orderBy: { dateDebut: 'desc' },
      })) ??
      (await this.prisma.anneeAcademique.findFirst({
        where: { statut: 'EN_COURS' },
        orderBy: { dateDebut: 'desc' },
      })) ??
      (await this.prisma.anneeAcademique.findFirst({
        orderBy: { dateDebut: 'desc' },
      }))
    );
  }

  async updateAnnee(id: string, body: Body) {
    const annee = await this.prisma.anneeAcademique.findUnique({
      where: { id },
    });
    if (!annee) throw new NotFoundException("Cette année n'existe plus");
    const data: Record<string, unknown> = {};
    if (body.dateDebut !== undefined)
      data.dateDebut = parseDate(body.dateDebut, 'La date de rentrée');
    if (body.dateFin !== undefined)
      data.dateFin = parseDate(body.dateFin, "La date de fin d'année");
    if (body.finSemestre1 !== undefined)
      data.finSemestre1 = this.finSemestre1(
        body,
        (data.dateDebut as Date | undefined) ?? annee.dateDebut,
        (data.dateFin as Date | undefined) ?? annee.dateFin,
      );
    if (body.statut !== undefined) {
      const statut = choix(body.statut, STATUTS_ANNEE, 'Le statut');
      if (statut === 'CLOTUREE' && annee.statut !== 'CLOTUREE') {
        // On ne ferme pas une année dont une classe attend encore ses résultats.
        const enAttente = await this.prisma.classe.findMany({
          where: { anneeAcademiqueId: id, ...RESULTATS_ATTENDUS },
          include: { filiere: true },
        });
        if (enAttente.length)
          throw new ConflictException(
            `Les résultats de l'année ne sont pas encore validés pour : ${enAttente
              .map((classe) => this.nomClasse(classe))
              .join(', ')}`,
          );
      }
      data.statut = statut;
    }
    return this.prisma.anneeAcademique.update({ where: { id }, data });
  }

  // ---------- Niveaux ----------
  // L1, L2, L3, M1… : on en ajoute autant que les cursus en demandent. Le
  // passage va d'un rang au suivant dans le même cycle.

  niveaux() {
    return niveauxConnus(this.prisma);
  }

  // Les niveaux à l'écran, avec le nombre de classes qui s'en servent cette
  // année : un niveau utilisé ne se ferme pas, et cela se dit d'avance.
  async listeNiveaux() {
    const [niveaux, classes] = await Promise.all([
      this.niveaux(),
      this.prisma.classe.groupBy({
        by: ['niveau'],
        where: { anneeAcademique: { statut: { not: 'CLOTUREE' } } },
        _count: { _all: true },
      }),
    ]);
    return niveaux.map((niveau) => ({
      ...niveau,
      classes:
        classes.find((ligne) => ligne.niveau === niveau.code)?._count._all ?? 0,
    }));
  }

  async exigerNiveau(value: unknown): Promise<string> {
    const code = texteRequis(value, 'Le niveau', 1, 12);
    const niveau = (await this.niveaux()).find((item) => item.code === code);
    if (!niveau?.actif)
      throw new BadRequestException(
        `Le niveau ${code} n'existe pas, ou il est fermé`,
      );
    return niveau.code;
  }

  private niveauData(body: Body) {
    return {
      ...(body.libelle !== undefined
        ? { libelle: texteRequis(body.libelle, 'Le nom', 2, 80) }
        : {}),
      ...(body.cycle !== undefined
        ? { cycle: texteRequis(body.cycle, 'Le diplôme préparé', 2, 40) }
        : {}),
      ...(body.rang !== undefined
        ? { rang: parseEntier(body.rang, "L'année du diplôme", 1, 12) }
        : {}),
      ...(body.diplome !== undefined
        ? {
            diplome:
              typeof body.diplome === 'string' && body.diplome.trim()
                ? body.diplome.trim().slice(0, 160)
                : null,
          }
        : {}),
      ...(body.actif !== undefined ? { actif: body.actif === true } : {}),
    };
  }

  async createNiveau(body: Body) {
    await this.niveaux();
    const code = texteRequis(body.code, 'Le nom court', 1, 12)
      .toUpperCase()
      .replace(/\s+/g, '');
    texteRequis(body.libelle, 'Le nom', 2, 80);
    parseEntier(body.rang, "L'année du diplôme", 1, 12);
    return this.unique(
      () =>
        this.prisma.niveau.create({
          data: { code, ...this.niveauData(body) } as {
            code: string;
            libelle: string;
            rang: number;
          },
        }),
      'Ce nom court existe déjà, ou un autre niveau est déjà cette année du diplôme',
    );
  }

  async updateNiveau(id: string, body: Body) {
    const niveau = await this.prisma.niveau.findUnique({ where: { id } });
    if (!niveau) throw new NotFoundException("Ce niveau n'existe plus");
    if (body.actif === false) {
      // Un niveau qui porte des classes ouvertes ne se désactive pas.
      const classes = await this.prisma.classe.count({
        where: {
          niveau: niveau.code,
          anneeAcademique: { statut: { not: 'CLOTUREE' } },
        },
      });
      if (classes)
        throw new ConflictException(
          `${classes > 1 ? `${classes} classes de cette année sont` : 'Une classe de cette année est'} en ${niveau.code}`,
        );
    }
    return this.unique(
      () =>
        this.prisma.niveau.update({
          where: { id },
          data: this.niveauData(body),
        }),
      'Un autre niveau est déjà cette année du diplôme',
    );
  }

  // Dernier niveau du parcours : plus de passage, tous les crédits sont exigés.
  async finDeCycle(classe: {
    niveau: string;
    filiere: { niveauFinal: string | null };
  }): Promise<boolean> {
    return (
      niveauSuivant(
        await this.niveaux(),
        classe.niveau,
        classe.filiere.niveauFinal,
      ) === null
    );
  }

  // ---------- Pôles ----------
  // Un pôle regroupe des filières. Rien n'est figé : on en ajoute, on les
  // renomme, on déplace une filière d'un pôle à l'autre.

  poles() {
    return this.prisma.pole.findMany({
      orderBy: [{ ordre: 'asc' }, { nom: 'asc' }],
      include: { filieres: { orderBy: { nom: 'asc' } } },
    });
  }

  private poleData(body: Body) {
    return {
      ...(body.nom !== undefined
        ? { nom: texteRequis(body.nom, 'Le nom du pôle', 2, 80) }
        : {}),
      ...(body.description !== undefined
        ? {
            description:
              typeof body.description === 'string' && body.description.trim()
                ? body.description.trim().slice(0, 600)
                : null,
          }
        : {}),
      ...(body.ordre !== undefined
        ? { ordre: parseEntier(body.ordre, "L'ordre", 0, 999) }
        : {}),
      ...(body.actif !== undefined ? { actif: body.actif === true } : {}),
    };
  }

  // « pôle santé » et « Pôle Santé » sont le même pôle.
  private async refuserDoublonPole(nom: unknown, saufId?: string) {
    if (nom === undefined) return;
    const existant = await this.prisma.pole.findFirst({
      where: {
        nom: {
          equals: texteRequis(nom, 'Le nom du pôle', 2, 80),
          mode: 'insensitive',
        },
        ...(saufId ? { id: { not: saufId } } : {}),
      },
    });
    if (existant) throw new ConflictException('Un pôle porte déjà ce nom');
  }

  async createPole(body: Body) {
    await this.refuserDoublonPole(body.nom);
    const dernier = await this.prisma.pole.aggregate({ _max: { ordre: true } });
    return this.unique(
      () =>
        this.prisma.pole.create({
          data: {
            ordre: (dernier._max.ordre ?? 0) + 1,
            ...this.poleData(body),
          } as { nom: string },
          include: { filieres: true },
        }),
      'Un pôle porte déjà ce nom',
    );
  }

  async updatePole(id: string, body: Body) {
    await this.refuserDoublonPole(body.nom, id);
    return this.unique(
      () =>
        this.prisma.pole.update({
          where: { id },
          data: this.poleData(body),
          include: { filieres: { orderBy: { nom: 'asc' } } },
        }),
      'Un pôle porte déjà ce nom',
    );
  }

  // Charge l'organisation de départ sans rien écraser : un pôle ou une filière
  // déjà présents sont gardés tels quels, une filière sans pôle est rattachée.
  async chargerStructureType() {
    return this.prisma.$transaction(async (transaction) => {
      const bilan = { poles: 0, filieres: 0, rattachees: 0 };
      for (const [index, modele] of STRUCTURE_TYPE.entries()) {
        let pole = await transaction.pole.findFirst({
          where: { nom: { equals: modele.nom, mode: 'insensitive' } },
        });
        if (!pole) {
          pole = await transaction.pole.create({
            data: {
              nom: modele.nom,
              description: modele.description,
              ordre: index + 1,
            },
          });
          bilan.poles += 1;
        }
        for (const [code, nom] of modele.filieres) {
          const existante = await transaction.filiere.findFirst({
            where: { nom: { equals: nom, mode: 'insensitive' } },
          });
          if (existante) {
            if (!existante.poleId) {
              await transaction.filiere.update({
                where: { id: existante.id },
                data: { poleId: pole.id },
              });
              bilan.rattachees += 1;
            }
            continue;
          }
          // Un code déjà pris par une autre filière reçoit un suffixe.
          let libre = code;
          for (
            let suffixe = 2;
            await transaction.filiere.findUnique({ where: { code: libre } });
            suffixe += 1
          )
            libre = `${code}${suffixe}`;
          await transaction.filiere.create({
            data: { code: libre, nom, poleId: pole.id },
          });
          bilan.filieres += 1;
        }
      }
      return bilan;
    });
  }

  // ---------- Filières et salles ----------

  filieres() {
    return this.prisma.filiere.findMany({
      orderBy: { nom: 'asc' },
      include: { pole: { select: { id: true, nom: true } } },
    });
  }

  // Dernier niveau d'une filière : absent, on n'y touche pas ; vide, la filière
  // va jusqu'au bout du cycle.
  private async niveauFinalDe(body: Body) {
    if (body.niveauFinal === undefined) return {};
    if (body.niveauFinal === null || body.niveauFinal === '')
      return { niveauFinal: null };
    return { niveauFinal: await this.exigerNiveau(body.niveauFinal) };
  }

  // Inscriptions dont la filière n'est qu'un texte saisi à la main, regroupées
  // par texte, avec la filière du référentiel qui lui ressemble le plus.
  async filieresARapprocher() {
    const [groupes, filieres] = await Promise.all([
      this.prisma.inscription.groupBy({
        by: ['filiere'],
        where: { filiereId: null },
        _count: { _all: true },
      }),
      this.prisma.filiere.findMany({ orderBy: { nom: 'asc' } }),
    ]);
    return groupes
      .map((groupe) => {
        const proche = filiereProche(groupe.filiere, filieres);
        return {
          texte: groupe.filiere,
          inscriptions: groupe._count._all,
          suggestion: proche ? { id: proche.id, nom: proche.nom } : null,
        };
      })
      .sort((a, b) => b.inscriptions - a.inscriptions);
  }

  // Rattache à une filière toutes les inscriptions qui portent ce texte.
  async rapprocher(body: Body) {
    const texte = typeof body.texte === 'string' ? body.texte : '';
    const filiere = await this.prisma.filiere.findUnique({
      where: { id: texteRequis(body.filiereId, 'La filière', 1, 60) },
    });
    if (!filiere) throw new NotFoundException("Cette filière n'existe plus");
    const concernees = await this.prisma.inscription.findMany({
      where: { filiere: texte, filiereId: null },
      select: { id: true },
    });
    const ids = concernees.map((item) => item.id);
    const resultat = await this.prisma.inscription.updateMany({
      where: { id: { in: ids }, filiereId: null },
      data: { filiereId: filiere.id, filiere: filiere.nom },
    });
    // Le code de la filière entre dans le matricule : ceux qui ont déjà payé
    // leurs frais d'inscription le reçoivent maintenant.
    await attribuerMatricules(this.prisma, ids);
    return { rapprochees: resultat.count, filiere: filiere.nom };
  }

  // Pôle d'une filière : absent, on n'y touche pas ; vide, on la détache.
  private async poleDe(body: Body) {
    if (body.poleId === undefined) return {};
    if (body.poleId === null || body.poleId === '') return { poleId: null };
    const pole = await this.prisma.pole.findUnique({
      where: { id: texteRequis(body.poleId, 'Le pôle', 1, 60) },
    });
    if (!pole) throw new NotFoundException("Ce pôle n'existe plus");
    return { poleId: pole.id };
  }

  // Un tronc commun réunit les filières d'un pôle : il en faut un.
  private troncCommunDe(body: Body, poleId: string | null | undefined) {
    if (body.troncCommun === undefined) return {};
    const troncCommun = body.troncCommun === true;
    if (troncCommun && !poleId)
      throw new BadRequestException(
        'Un tronc commun appartient à un pôle : choisissez-le',
      );
    return { troncCommun };
  }

  async createFiliere(body: Body) {
    const pole = await this.poleDe(body);
    const niveauFinal = await this.niveauFinalDe(body);
    const troncCommun = this.troncCommunDe(body, pole.poleId);
    return this.unique(
      () =>
        this.prisma.filiere.create({
          data: {
            code: texteRequis(body.code, 'Le code', 2, 12).toUpperCase(),
            nom: texteRequis(body.nom, 'Le nom de la filière', 2, 120),
            ...pole,
            ...niveauFinal,
            ...troncCommun,
          },
          include: { pole: { select: { id: true, nom: true } } },
        }),
      'Une filière porte déjà ce code ou ce nom',
    );
  }

  async updateFiliere(id: string, body: Body) {
    const pole = await this.poleDe(body);
    const niveauFinal = await this.niveauFinalDe(body);
    const actuelle = await this.prisma.filiere.findUnique({
      where: { id },
      select: { poleId: true },
    });
    const troncCommun = this.troncCommunDe(
      body,
      pole.poleId === undefined ? actuelle?.poleId : pole.poleId,
    );
    return this.unique(
      () =>
        this.prisma.filiere.update({
          where: { id },
          include: { pole: { select: { id: true, nom: true } } },
          data: {
            ...pole,
            ...niveauFinal,
            ...troncCommun,
            ...(body.code !== undefined
              ? { code: texteRequis(body.code, 'Le code', 2, 12).toUpperCase() }
              : {}),
            ...(body.nom !== undefined
              ? { nom: texteRequis(body.nom, 'Le nom de la filière', 2, 120) }
              : {}),
            ...(body.actif !== undefined ? { actif: body.actif === true } : {}),
          },
        }),
      'Une filière porte déjà ce code ou ce nom',
    );
  }

  salles() {
    return this.prisma.salle.findMany({ orderBy: { nom: 'asc' } });
  }

  private salleData(body: Body) {
    return {
      ...(body.nom !== undefined
        ? { nom: texteRequis(body.nom, 'Le nom de la salle', 1, 60) }
        : {}),
      ...(body.capacite !== undefined
        ? {
            capacite:
              body.capacite === null || body.capacite === ''
                ? null
                : parseEntier(body.capacite, 'Le nombre de places', 1, 5000),
          }
        : {}),
      ...(body.actif !== undefined ? { actif: body.actif === true } : {}),
    };
  }

  createSalle(body: Body) {
    texteRequis(body.nom, 'Le nom de la salle', 1, 60);
    return this.unique(
      () =>
        this.prisma.salle.create({
          data: this.salleData(body) as { nom: string },
        }),
      'Cette salle existe déjà',
    );
  }

  updateSalle(id: string, body: Body) {
    return this.unique(
      () =>
        this.prisma.salle.update({ where: { id }, data: this.salleData(body) }),
      'Cette salle existe déjà',
    );
  }

  // Reprend les années et les filières déjà saisies à la main dans les inscriptions.
  async importerDepuisInscriptions() {
    const inscriptions = await this.prisma.inscription.findMany({
      select: { anneeScolaire: true, filiere: true },
    });
    const [annees, filieres] = await Promise.all([
      this.prisma.anneeAcademique.findMany(),
      this.prisma.filiere.findMany(),
    ]);
    const anneesConnues = new Set(annees.map((annee) => annee.libelle));
    const filieresConnues = new Set(
      filieres.flatMap((filiere) => [
        normaliser(filiere.nom),
        normaliser(filiere.code),
      ]),
    );
    const codes = new Set(filieres.map((filiere) => filiere.code));
    let anneesCreees = 0;
    let filieresCreees = 0;
    for (const { anneeScolaire, filiere } of inscriptions) {
      const libelle = anneeScolaire.trim();
      if (/^\d{4}-\d{4}$/.test(libelle) && !anneesConnues.has(libelle)) {
        const debut = Number(libelle.slice(0, 4));
        anneesConnues.add(libelle);
        // Dates de rentrée proposées, à ajuster ensuite.
        await this.prisma.anneeAcademique.create({
          data: {
            libelle,
            dateDebut: new Date(Date.UTC(debut, 8, 1)),
            dateFin: new Date(Date.UTC(debut + 1, 7, 31, 23, 59, 59)),
          },
        });
        anneesCreees += 1;
      }
      const nom = filiere.trim().replace(/\s+/g, ' ');
      if (nom.length >= 2 && !filieresConnues.has(normaliser(nom))) {
        filieresConnues.add(normaliser(nom));
        const initiales =
          nom
            .split(/[^A-Za-zÀ-ÿ0-9]+/)
            .filter((mot) => mot.length > 2 || /\d/.test(mot))
            .map((mot) => mot[0])
            .join('')
            .toUpperCase()
            .normalize('NFD')
            .replace(/[̀-ͯ]/g, '')
            .slice(0, 6) || nom.slice(0, 3).toUpperCase();
        let code = initiales.length >= 2 ? initiales : `${initiales}X`;
        for (let suffixe = 2; codes.has(code); suffixe += 1)
          code = `${initiales}${suffixe}`;
        codes.add(code);
        await this.prisma.filiere.create({ data: { code, nom } });
        filieresCreees += 1;
      }
    }
    return { anneesCreees, filieresCreees };
  }

  // ---------- Classes ----------

  nomClasse(classe: {
    niveau: string;
    groupe: string;
    filiere: { code: string };
  }) {
    return `${classe.filiere.code} ${classe.niveau}${classe.groupe === 'A' ? '' : ` ${classe.groupe}`}`;
  }

  async classes(anneeId?: string, poleId?: string) {
    const annee = anneeId
      ? await this.prisma.anneeAcademique.findUnique({ where: { id: anneeId } })
      : await this.anneeCourante();
    const classes = await this.prisma.classe.findMany({
      // Sans année connue, la liste est simplement vide.
      where: {
        anneeAcademiqueId: annee?.id ?? '',
        ...(poleId
          ? { filiere: { poleId: poleId === 'aucun' ? null : poleId } }
          : {}),
      },
      include: {
        // Le pôle et ses filières : l'emploi du temps d'un tronc commun les cite.
        filiere: {
          include: {
            pole: {
              select: {
                id: true,
                nom: true,
                filieres: {
                  where: { actif: true },
                  select: { nom: true, troncCommun: true },
                  orderBy: { nom: 'asc' },
                },
              },
            },
          },
        },
        _count: { select: { inscriptions: true, cours: true } },
        deliberations: { select: { semestre: true, statut: true } },
      },
      orderBy: [
        { filiere: { nom: 'asc' } },
        { niveau: 'asc' },
        { groupe: 'asc' },
      ],
    });
    return {
      annee,
      classes: classes.map((classe) => ({
        ...classe,
        nom: this.nomClasse(classe),
        effectif: classe._count.inscriptions,
      })),
    };
  }

  async createClasse(body: Body) {
    const anneeAcademiqueId = texteRequis(body.anneeAcademiqueId, "L'année");
    const filiereId = texteRequis(body.filiereId, 'La filière');
    const niveau = await this.exigerNiveau(body.niveau);
    const groupe = (
      typeof body.groupe === 'string' && body.groupe.trim()
        ? body.groupe.trim()
        : 'A'
    )
      .toUpperCase()
      .slice(0, 8);
    const [annee, filiere] = await Promise.all([
      this.prisma.anneeAcademique.findUnique({
        where: { id: anneeAcademiqueId },
      }),
      this.prisma.filiere.findUnique({ where: { id: filiereId } }),
    ]);
    if (!annee) throw new NotFoundException("Cette année n'existe plus");
    if (annee.statut === 'CLOTUREE')
      throw new ConflictException(
        'Cette année est terminée : plus rien ne peut y être changé',
      );
    if (!filiere?.actif)
      throw new BadRequestException(
        "Cette filière n'est plus utilisée : choisissez-en une autre",
      );
    const classe = await this.unique(
      () =>
        this.prisma.classe.create({
          data: {
            anneeAcademiqueId,
            filiereId,
            niveau,
            groupe,
            capacite:
              body.capacite === undefined ||
              body.capacite === null ||
              body.capacite === ''
                ? null
                : parseEntier(body.capacite, 'Le nombre de places', 1, 5000),
          },
        }),
      'Cette classe existe déjà pour cette année',
    );
    await this.synchroniserCours(classe.id);
    return classe;
  }

  // Classe et son année ; refuse toute écriture sur une année clôturée.
  async classeOuverte(
    classeId: string,
    client: PrismaService | Transaction = this.prisma,
  ) {
    const classe = await client.classe.findUnique({
      where: { id: classeId },
      include: { anneeAcademique: true, filiere: true },
    });
    if (!classe) throw new NotFoundException("Cette classe n'existe plus");
    if (classe.anneeAcademique.statut === 'CLOTUREE')
      throw new ConflictException(
        `L'année ${classe.anneeAcademique.libelle} est terminée : plus rien ne peut y être changé`,
      );
    return classe;
  }

  // Une classe enseigne toutes les matières actives de la maquette de sa filière,
  // de son niveau et de son année.
  async synchroniserCours(classeId: string) {
    const classe = await this.prisma.classe.findUnique({
      where: { id: classeId },
      include: { cours: { select: { matiereId: true } } },
    });
    if (!classe) return;
    const matieres = await this.prisma.matiere.findMany({
      where: {
        actif: true,
        ue: {
          anneeAcademiqueId: classe.anneeAcademiqueId,
          filiereId: classe.filiereId,
          niveau: classe.niveau,
        },
      },
      select: { id: true },
    });
    const existants = new Set(classe.cours.map((cours) => cours.matiereId));
    const manquants = matieres.filter((matiere) => !existants.has(matiere.id));
    if (manquants.length)
      await this.prisma.cours.createMany({
        data: manquants.map((matiere) => ({ classeId, matiereId: matiere.id })),
        skipDuplicates: true,
      });
  }

  async classe(id: string) {
    await this.synchroniserCours(id);
    const classe = await this.prisma.classe.findUnique({
      where: { id },
      include: {
        anneeAcademique: true,
        filiere: true,
        inscriptions: {
          include: { personne: true },
          orderBy: [
            { personne: { nom: 'asc' } },
            { personne: { prenom: 'asc' } },
          ],
        },
        deliberations: { select: { semestre: true, statut: true } },
      },
    });
    if (!classe) throw new NotFoundException("Cette classe n'existe plus");
    return { ...classe, nom: this.nomClasse(classe) };
  }

  // Inscriptions de la même année et du même niveau qui n'ont pas encore de classe.
  async candidats(classeId: string) {
    const classe = await this.classeOuverte(classeId);
    const inscriptions = await this.prisma.inscription.findMany({
      where: {
        classeId: null,
        anneeScolaire: classe.anneeAcademique.libelle,
        niveau: classe.niveau,
        statut: { not: 'ABANDONNEE' },
      },
      include: {
        personne: true,
        filiereRef: { select: { nom: true, poleId: true } },
      },
      orderBy: [{ personne: { nom: 'asc' } }, { personne: { prenom: 'asc' } }],
    });
    const cibles = [
      normaliser(classe.filiere.nom),
      normaliser(classe.filiere.code),
    ];
    return inscriptions.map((inscription) => ({
      id: inscription.id,
      filiere: inscription.filiereRef?.nom ?? inscription.filiere,
      statut: inscription.statut,
      personne: inscription.personne,
      // Tronc commun : toutes les filières de son pôle lui correspondent.
      // Sinon le lien vers le référentiel fait foi ; sans lien, on compare le texte saisi.
      correspond: classe.filiere.troncCommun
        ? Boolean(classe.filiere.poleId) &&
          inscription.filiereRef?.poleId === classe.filiere.poleId
        : inscription.filiereId
          ? inscription.filiereId === classe.filiereId
          : cibles.includes(normaliser(inscription.filiere)),
    }));
  }

  async affecter(classeId: string, body: Body) {
    const ids = Array.isArray(body.inscriptionIds)
      ? [
          ...new Set(
            body.inscriptionIds.filter(
              (id): id is string => typeof id === 'string',
            ),
          ),
        ]
      : [];
    if (!ids.length)
      throw new BadRequestException('Choisissez au moins un étudiant');
    const resultat = await this.prisma.$transaction(async (transaction) => {
      const classe = await this.classeOuverte(classeId, transaction);
      const inscriptions = await transaction.inscription.findMany({
        where: { id: { in: ids } },
        include: { personne: true },
      });
      if (inscriptions.length !== ids.length)
        throw new NotFoundException("Cette inscription n'existe plus");
      for (const inscription of inscriptions) {
        const nom = `${inscription.personne.prenom} ${inscription.personne.nom}`;
        if (inscription.classeId)
          throw new ConflictException(`${nom} est déjà dans une classe`);
        if (inscription.statut === 'ABANDONNEE')
          throw new ConflictException(`${nom} a quitté l'école`);
        if (
          inscription.anneeScolaire !== classe.anneeAcademique.libelle ||
          inscription.niveau !== classe.niveau
        )
          throw new ConflictException(
            `${nom} est inscrit en ${inscription.niveau} pour ${inscription.anneeScolaire}, pas dans l'année et le niveau de cette classe`,
          );
      }
      if (classe.capacite !== null) {
        const effectif = await transaction.inscription.count({
          where: { classeId },
        });
        if (effectif + ids.length > classe.capacite)
          throw new ConflictException(
            `Il n'y a pas assez de places : ${classe.capacite} places, ${effectif} déjà prises`,
          );
      }
      // L'affectation fixe la filière de l'inscription : celle de la classe.
      // Un tronc commun réunit plusieurs filières : chacun garde la sienne.
      await transaction.inscription.updateMany({
        where: { id: { in: ids }, classeId: null },
        data: classe.filiere.troncCommun
          ? { classeId }
          : {
              classeId,
              filiereId: classe.filiereId,
              filiere: classe.filiere.nom,
            },
      });
      // Début de son passage dans la classe, pour le parcours.
      await transaction.historiqueClasse.createMany({
        data: ids.map((inscriptionId) => ({ inscriptionId, classeId })),
      });
      return { affectes: ids.length };
    });
    // La classe fixe la filière : un étudiant qui a déjà payé reçoit son matricule.
    await attribuerMatricules(this.prisma, ids);
    return resultat;
  }

  async retirer(classeId: string, inscriptionId: string) {
    await this.classeOuverte(classeId);
    const inscription = await this.prisma.inscription.findFirst({
      where: { id: inscriptionId, classeId },
      include: {
        _count: {
          select: {
            notes: true,
            absences: true,
            retards: true,
            resultats: true,
          },
        },
      },
    });
    if (!inscription)
      throw new NotFoundException("Cet étudiant n'est pas dans la classe");
    if (
      inscription._count.notes +
        inscription._count.absences +
        inscription._count.retards +
        inscription._count.resultats >
      0
    )
      throw new ConflictException(
        "Il y a déjà des notes ou des absences dans cette classe : on ne peut plus l'en retirer. Pour un départ, choisissez « Départ de l'école » dans sa fiche.",
      );
    // Un retrait corrige une erreur d'affectation : ce passage n'a pas eu lieu.
    await this.prisma.$transaction([
      this.prisma.historiqueClasse.deleteMany({
        where: { inscriptionId, classeId, au: null },
      }),
      this.prisma.inscription.update({
        where: { id: inscriptionId },
        data: { classeId: null },
      }),
    ]);
    return { retire: true };
  }

  // ---------- Changement de classe ----------
  // L'étudiant change de classe, jamais de filière : seules les classes de sa
  // filière, ou le tronc commun de son pôle, de la même année et du même niveau,
  // lui sont proposées. Ses notes et absences le suivent (elles tiennent à son
  // inscription) ; le changement reste dans l'historique de son parcours.

  private async etudiantAChanger(inscriptionId: string) {
    const inscription = await this.prisma.inscription.findUnique({
      where: { id: inscriptionId },
      include: {
        personne: true,
        filiereRef: true,
        classe: { include: { filiere: true, anneeAcademique: true } },
      },
    });
    if (!inscription)
      throw new NotFoundException("Cette inscription n'existe plus");
    if (inscription.statut === 'ABANDONNEE')
      throw new ConflictException(
        "Cette personne a quitté l'école : notez d'abord son retour dans sa fiche",
      );
    return inscription;
  }

  // Les classes où l'étudiant peut aller, la plus naturelle en premier.
  async classesPossibles(inscriptionId: string) {
    const inscription = await this.etudiantAChanger(inscriptionId);
    const classes = await this.prisma.classe.findMany({
      where: {
        id: inscription.classeId ? { not: inscription.classeId } : undefined,
        niveau: inscription.niveau,
        anneeAcademique: {
          libelle: inscription.anneeScolaire,
          statut: { not: 'CLOTUREE' },
        },
        OR: [
          ...(inscription.filiereId
            ? [{ filiereId: inscription.filiereId }]
            : []),
          ...(inscription.filiereRef?.poleId
            ? [
                {
                  filiere: {
                    troncCommun: true,
                    poleId: inscription.filiereRef.poleId,
                  },
                },
              ]
            : []),
        ],
      },
      include: {
        filiere: true,
        _count: { select: { inscriptions: true } },
      },
    });
    return {
      etudiant: {
        inscriptionId: inscription.id,
        nom: inscription.personne.nom,
        prenom: inscription.personne.prenom,
        filiere: inscription.filiereRef?.nom ?? inscription.filiere,
        classe: inscription.classe
          ? {
              id: inscription.classe.id,
              nom: this.nomClasse(inscription.classe),
            }
          : null,
      },
      classes: classes
        .map((classe) => ({
          id: classe.id,
          nom: this.nomClasse(classe),
          troncCommun: classe.filiere.troncCommun,
          effectif: classe._count.inscriptions,
          capacite: classe.capacite,
        }))
        .sort(
          (first, second) =>
            Number(first.troncCommun) - Number(second.troncCommun) ||
            first.nom.localeCompare(second.nom, 'fr'),
        ),
    };
  }

  // Un semestre noté dans l'ancienne classe doit y être délibéré avant le départ :
  // ses résultats y sont alors figés et comptent dans la nouvelle classe.
  private async semestresNonDeliberes(inscriptionId: string, classeId: string) {
    const notes = await this.prisma.note.findMany({
      where: {
        inscriptionId,
        evaluation: { cours: { classeId } },
      },
      select: {
        evaluation: {
          select: {
            cours: {
              select: {
                matiere: { select: { ue: { select: { semestre: true } } } },
              },
            },
          },
        },
      },
    });
    const semestres = [
      ...new Set(
        notes.map((note) => note.evaluation.cours.matiere.ue.semestre),
      ),
    ];
    if (!semestres.length) return [];
    const closes = await this.prisma.deliberation.findMany({
      where: { classeId, semestre: { in: semestres }, statut: 'CLOTUREE' },
      select: { semestre: true },
    });
    return semestres
      .filter((semestre) => !closes.some((item) => item.semestre === semestre))
      .sort();
  }

  async changerClasse(inscriptionId: string, body: Body, acteur: Acteur) {
    const inscription = await this.etudiantAChanger(inscriptionId);
    const classeId = texteRequis(body.classeId, 'La nouvelle classe');
    if (classeId === inscription.classeId)
      throw new BadRequestException("L'étudiant est déjà dans cette classe");
    const possibles = await this.classesPossibles(inscriptionId);
    const cible = possibles.classes.find((item) => item.id === classeId);
    if (!cible)
      throw new BadRequestException(
        "Cette classe n'est ni de sa filière ni le tronc commun de son pôle, pour son année et son niveau",
      );
    if (cible.capacite !== null && cible.effectif >= cible.capacite)
      throw new ConflictException(
        `${cible.nom} est complète (${cible.capacite} places)`,
      );
    if (inscription.classe) {
      if (inscription.classe.anneeAcademique.statut === 'CLOTUREE')
        throw new ConflictException(
          'Cette année est terminée : plus rien ne peut y être changé',
        );
      const manquants = await this.semestresNonDeliberes(
        inscriptionId,
        inscription.classe.id,
      );
      if (manquants.length)
        throw new ConflictException(
          `${inscription.personne.prenom} ${inscription.personne.nom} a déjà des notes en ${this.nomClasse(inscription.classe)} : validez d'abord les résultats du semestre ${manquants.join(' et ')} de cette classe, ils seront gardés`,
        );
    }
    const motif =
      typeof body.motif === 'string' && body.motif.trim()
        ? body.motif.trim().slice(0, 300)
        : null;
    const maintenant = new Date();
    await this.prisma.$transaction(async (transaction) => {
      await transaction.historiqueClasse.updateMany({
        where: { inscriptionId, au: null },
        data: { au: maintenant },
      });
      await transaction.historiqueClasse.create({
        data: {
          inscriptionId,
          classeId,
          du: maintenant,
          motif,
          parNom: acteur.nom,
        },
      });
      // Seule la classe change : la filière, le tarif et le matricule restent.
      await transaction.inscription.update({
        where: { id: inscriptionId },
        data: { classeId },
      });
    });
    return { inscriptionId, classe: cible.nom };
  }

  // ---------- Répartition d'un tronc commun ----------
  // Chaque étudiant du tronc commun part dans la classe de sa propre filière
  // (créée si besoin, groupe A), même année, même niveau.

  private async classeTroncCommun(classeId: string) {
    const classe = await this.classeOuverte(classeId);
    if (!classe.filiere.troncCommun)
      throw new BadRequestException("Cette classe n'est pas un tronc commun");
    return classe;
  }

  async repartition(classeId: string) {
    const classe = await this.classeTroncCommun(classeId);
    const [etudiants, classes] = await Promise.all([
      this.prisma.inscription.findMany({
        where: { classeId, statut: { not: 'ABANDONNEE' } },
        include: { personne: true, filiereRef: true },
        orderBy: [
          { personne: { nom: 'asc' } },
          { personne: { prenom: 'asc' } },
        ],
      }),
      this.prisma.classe.findMany({
        where: {
          anneeAcademiqueId: classe.anneeAcademiqueId,
          niveau: classe.niveau,
          filiere: { troncCommun: false },
        },
        include: { filiere: true },
        orderBy: { groupe: 'asc' },
      }),
    ]);
    return {
      classe: { id: classe.id, nom: this.nomClasse(classe) },
      etudiants: await Promise.all(
        etudiants.map(async (inscription) => {
          const existante = classes.find(
            (item) => item.filiereId === inscription.filiereId,
          );
          const manquants = await this.semestresNonDeliberes(
            inscription.id,
            classeId,
          );
          return {
            inscriptionId: inscription.id,
            personne: {
              nom: inscription.personne.nom,
              prenom: inscription.personne.prenom,
              matricule: inscription.personne.matricule,
            },
            filiere: inscription.filiereRef?.nom ?? inscription.filiere,
            destination: !inscription.filiereRef
              ? null
              : existante
                ? {
                    id: existante.id,
                    nom: this.nomClasse(existante),
                    creee: false,
                  }
                : {
                    id: null,
                    nom: `${inscription.filiereRef.code} ${classe.niveau}`,
                    creee: true,
                  },
            bloque: !inscription.filiereRef
              ? "Sa filière n'est pas connue : corrigez-la dans sa fiche"
              : manquants.length
                ? `Les résultats du semestre ${manquants.join(' et ')} de ${this.nomClasse(classe)} sont à valider d'abord`
                : null,
          };
        }),
      ),
    };
  }

  async repartir(classeId: string, body: Body, acteur: Acteur) {
    const { etudiants } = await this.repartition(classeId);
    const choisis = new Set(
      Array.isArray(body.inscriptionIds)
        ? body.inscriptionIds.filter(
            (id): id is string => typeof id === 'string',
          )
        : [],
    );
    if (!choisis.size)
      throw new BadRequestException('Choisissez au moins un étudiant');
    const classe = await this.classeTroncCommun(classeId);
    const motif =
      typeof body.motif === 'string' && body.motif.trim()
        ? body.motif.trim()
        : `Fin du tronc commun ${this.nomClasse(classe)}`;
    const deplaces: string[] = [];
    const ignores: Array<{ nom: string; raison: string }> = [];
    for (const etudiant of etudiants) {
      if (!choisis.has(etudiant.inscriptionId)) continue;
      const nom = `${etudiant.personne.prenom} ${etudiant.personne.nom}`;
      if (etudiant.bloque || !etudiant.destination) {
        ignores.push({ nom, raison: etudiant.bloque ?? 'Sans destination' });
        continue;
      }
      // La classe de sa filière, créée au premier étudiant qui y va.
      let destinationId = etudiant.destination.id;
      if (!destinationId) {
        const inscription = await this.prisma.inscription.findUniqueOrThrow({
          where: { id: etudiant.inscriptionId },
          select: { filiereId: true },
        });
        const deja = await this.prisma.classe.findFirst({
          where: {
            anneeAcademiqueId: classe.anneeAcademiqueId,
            filiereId: inscription.filiereId!,
            niveau: classe.niveau,
          },
          orderBy: { groupe: 'asc' },
        });
        destinationId =
          deja?.id ??
          (
            await this.createClasse({
              anneeAcademiqueId: classe.anneeAcademiqueId,
              filiereId: inscription.filiereId,
              niveau: classe.niveau,
              groupe: 'A',
            })
          ).id;
      }
      try {
        await this.changerClasse(
          etudiant.inscriptionId,
          { classeId: destinationId, motif },
          acteur,
        );
        deplaces.push(nom);
      } catch (error) {
        ignores.push({
          nom,
          raison: error instanceof Error ? error.message : 'Changement refusé',
        });
      }
    }
    return { deplaces: deplaces.length, ignores };
  }

  // ---------- Maquette ----------
  // Une maquette vaut pour une filière, un niveau et une année. Celle d'une
  // année clôturée ne se modifie plus.

  private async anneeMaquette(anneeId?: string | null) {
    if (!anneeId) return this.anneeCourante();
    const annee = await this.prisma.anneeAcademique.findUnique({
      where: { id: anneeId },
    });
    if (!annee) throw new NotFoundException("Cette année n'existe plus");
    return annee;
  }

  private refuserAnneeCloturee(
    annee: { libelle: string; statut: string } | null,
  ) {
    if (annee?.statut === 'CLOTUREE')
      throw new ConflictException(
        `L'année ${annee.libelle} est terminée : ses matières ne changent plus`,
      );
  }

  async maquette(filiereId: string, niveau: string, anneeId?: string) {
    const annee = await this.anneeMaquette(anneeId);
    const unites = await this.prisma.uniteEnseignement.findMany({
      where: { filiereId, niveau, anneeAcademiqueId: annee?.id ?? null },
      include: {
        matieres: {
          orderBy: { code: 'asc' },
          include: {
            _count: { select: { cours: { where: COURS_COMMENCE } } },
          },
        },
      },
      orderBy: [{ semestre: 'asc' }, { ordre: 'asc' }, { code: 'asc' }],
    });
    return {
      annee,
      unites: unites.map((unite) => ({
        ...unite,
        matieres: unite.matieres.map(({ _count, ...matiere }) => ({
          ...matiere,
          commencee: _count.cours > 0,
        })),
      })),
      // Un semestre compte normalement 30 crédits.
      credits: [1, 2].map((semestre) => ({
        semestre,
        total: unites
          .filter((unite) => unite.semestre === semestre)
          .reduce((total, unite) => total + unite.credits, 0),
      })),
    };
  }

  // Maquettes déjà posées pour une année : filière, niveau, unités et crédits.
  async maquettes(anneeId?: string) {
    const annee = await this.anneeMaquette(anneeId);
    const groupes = await this.prisma.uniteEnseignement.groupBy({
      by: ['filiereId', 'niveau'],
      where: { anneeAcademiqueId: annee?.id ?? null },
      _count: { _all: true },
      _sum: { credits: true },
    });
    return {
      annee,
      maquettes: groupes.map((groupe) => ({
        filiereId: groupe.filiereId,
        niveau: groupe.niveau,
        unites: groupe._count._all,
        credits: groupe._sum.credits ?? 0,
      })),
    };
  }

  private async classesDeLaMaquette(
    filiereId: string,
    niveau: string,
    anneeId: string | null,
  ) {
    if (!anneeId) return;
    const classes = await this.prisma.classe.findMany({
      where: { filiereId, niveau, anneeAcademiqueId: anneeId },
      select: { id: true },
    });
    for (const classe of classes) await this.synchroniserCours(classe.id);
  }

  async createUnite(body: Body) {
    const filiereId = texteRequis(body.filiereId, 'La filière');
    const niveau = await this.exigerNiveau(body.niveau);
    const annee = await this.anneeMaquette(
      typeof body.anneeAcademiqueId === 'string'
        ? body.anneeAcademiqueId
        : null,
    );
    this.refuserAnneeCloturee(annee);
    const code = texteRequis(body.code, 'Le code', 1, 20).toUpperCase();
    // Sans année, la base ne garantit pas l'unicité : on la vérifie ici.
    const existante = await this.prisma.uniteEnseignement.findFirst({
      where: { anneeAcademiqueId: annee?.id ?? null, filiereId, niveau, code },
    });
    if (existante) throw new ConflictException('Une unité a déjà ce code');
    return this.unique(
      () =>
        this.prisma.uniteEnseignement.create({
          data: {
            anneeAcademiqueId: annee?.id ?? null,
            filiereId,
            niveau,
            semestre: parseEntier(body.semestre, 'Le semestre', 1, 2),
            code,
            nom: texteRequis(body.nom, "Le nom de l'unité", 2, 160),
            credits: parseEntier(body.credits, 'Les crédits', 1, 60),
            ordre:
              body.ordre === undefined
                ? 0
                : parseEntier(body.ordre, "L'ordre", 0, 999),
          },
        }),
      'Une unité a déjà ce code',
    );
  }

  private async uniteModifiable(id: string) {
    const unite = await this.prisma.uniteEnseignement.findUnique({
      where: { id },
      include: {
        anneeAcademique: true,
        _count: { select: { matieres: true } },
      },
    });
    if (!unite) throw new NotFoundException("Cette unité n'existe plus");
    this.refuserAnneeCloturee(unite.anneeAcademique);
    return unite;
  }

  async updateUnite(id: string, body: Body) {
    await this.uniteModifiable(id);
    return this.unique(
      () =>
        this.prisma.uniteEnseignement.update({
          where: { id },
          data: {
            ...(body.code !== undefined
              ? { code: texteRequis(body.code, 'Le code', 1, 20).toUpperCase() }
              : {}),
            ...(body.nom !== undefined
              ? { nom: texteRequis(body.nom, "Le nom de l'unité", 2, 160) }
              : {}),
            ...(body.credits !== undefined
              ? { credits: parseEntier(body.credits, 'Les crédits', 1, 60) }
              : {}),
            ...(body.semestre !== undefined
              ? { semestre: parseEntier(body.semestre, 'Le semestre', 1, 2) }
              : {}),
          },
        }),
      'Une unité a déjà ce code',
    );
  }

  async removeUnite(id: string) {
    const unite = await this.uniteModifiable(id);
    if (unite._count.matieres > 0)
      throw new ConflictException(
        "Retirez d'abord les matières de cette unité",
      );
    await this.prisma.uniteEnseignement.delete({ where: { id } });
    return { supprime: true };
  }

  // ---------- Copie et import de maquettes ----------

  // Ajoute des unités et leurs matières à une maquette sans rien écraser : une
  // unité déjà présente (même code) est gardée, seules ses matières manquantes
  // sont ajoutées.
  private async ajouterUnites(
    transaction: Transaction,
    cible: CibleMaquette,
    unites: UniteMaquette[],
  ) {
    const bilan = { unites: 0, matieres: 0, dejaPresentes: 0 };
    const existantes = await transaction.uniteEnseignement.findMany({
      where: {
        anneeAcademiqueId: cible.anneeId,
        filiereId: cible.filiereId,
        niveau: cible.niveau,
      },
      include: { matieres: { select: { code: true } } },
    });
    for (const unite of unites) {
      let presente = existantes.find((item) => item.code === unite.code);
      if (presente) bilan.dejaPresentes += 1;
      else {
        presente = {
          ...(await transaction.uniteEnseignement.create({
            data: {
              anneeAcademiqueId: cible.anneeId,
              filiereId: cible.filiereId,
              niveau: cible.niveau,
              semestre: unite.semestre,
              code: unite.code,
              nom: unite.nom,
              credits: unite.credits,
              ordre: unite.ordre ?? 0,
            },
          })),
          matieres: [],
        };
        existantes.push(presente);
        bilan.unites += 1;
      }
      const codes = new Set(presente.matieres.map((matiere) => matiere.code));
      const nouvelles = unite.matieres.filter(
        (matiere) => !codes.has(matiere.code),
      );
      if (!nouvelles.length) continue;
      await transaction.matiere.createMany({
        data: nouvelles.map((matiere) => ({
          ueId: presente.id,
          code: matiere.code,
          nom: matiere.nom,
          coefficient: matiere.coefficient,
          volumeHoraire: matiere.volumeHoraire,
          actif: matiere.actif ?? true,
        })),
      });
      presente.matieres.push(...nouvelles.map(({ code }) => ({ code })));
      bilan.matieres += nouvelles.length;
    }
    return bilan;
  }

  private async unitesDe(source: CibleMaquette): Promise<UniteMaquette[]> {
    const unites = await this.prisma.uniteEnseignement.findMany({
      where: {
        anneeAcademiqueId: source.anneeId,
        filiereId: source.filiereId,
        niveau: source.niveau,
      },
      include: { matieres: true },
      orderBy: [{ semestre: 'asc' }, { ordre: 'asc' }, { code: 'asc' }],
    });
    return unites.map((unite) => ({
      semestre: unite.semestre,
      code: unite.code,
      nom: unite.nom,
      credits: unite.credits,
      ordre: unite.ordre,
      matieres: unite.matieres.map((matiere) => ({
        code: matiere.code,
        nom: matiere.nom,
        coefficient: Number(matiere.coefficient),
        volumeHoraire: matiere.volumeHoraire,
        actif: matiere.actif,
      })),
    }));
  }

  // Copie une maquette (ou seulement certaines de ses unités : un tronc commun)
  // vers d'autres filières, d'autres niveaux ou une autre année.
  async copierMaquette(body: Body) {
    const source = (body.source ?? {}) as Body;
    const anneeSource = await this.anneeMaquette(
      typeof source.anneeId === 'string' ? source.anneeId : null,
    );
    const anneeCible = await this.anneeMaquette(
      typeof body.anneeCibleId === 'string'
        ? body.anneeCibleId
        : (anneeSource?.id ?? null),
    );
    this.refuserAnneeCloturee(anneeCible);
    const origine = {
      anneeId: anneeSource?.id ?? null,
      filiereId: texteRequis(source.filiereId, 'La filière à copier'),
      niveau: texteRequis(source.niveau, 'Le niveau à copier', 1, 12),
    };
    const choisies = Array.isArray(body.unites)
      ? new Set(body.unites.filter((code) => typeof code === 'string'))
      : null;
    const unites = (await this.unitesDe(origine)).filter(
      (unite) => !choisies || choisies.has(unite.code),
    );
    if (!unites.length)
      throw new BadRequestException("Il n'y a aucune matière à copier");
    const cibles: CibleMaquette[] = [];
    for (const item of Array.isArray(body.cibles)
      ? (body.cibles as Body[])
      : []) {
      const filiere = await this.prisma.filiere.findUnique({
        where: {
          id: texteRequis(item?.filiereId, 'La filière de destination'),
        },
      });
      if (!filiere) throw new NotFoundException("Cette filière n'existe plus");
      const cible = {
        anneeId: anneeCible?.id ?? null,
        filiereId: filiere.id,
        niveau: await this.exigerNiveau(item?.niveau),
      };
      if (
        cible.anneeId !== origine.anneeId ||
        cible.filiereId !== origine.filiereId ||
        cible.niveau !== origine.niveau
      )
        cibles.push(cible);
    }
    if (!cibles.length)
      throw new BadRequestException(
        'Choisissez au moins une autre filière ou un autre niveau',
      );
    const bilan = await this.prisma.$transaction(async (transaction) => {
      const total = { maquettes: 0, unites: 0, matieres: 0, dejaPresentes: 0 };
      for (const cible of cibles) {
        const partiel = await this.ajouterUnites(transaction, cible, unites);
        total.maquettes += 1;
        total.unites += partiel.unites;
        total.matieres += partiel.matieres;
        total.dejaPresentes += partiel.dejaPresentes;
      }
      return total;
    });
    for (const cible of cibles)
      await this.classesDeLaMaquette(
        cible.filiereId,
        cible.niveau,
        cible.anneeId,
      );
    return bilan;
  }

  // Reprend dans une année toutes les maquettes d'une autre, sans toucher à
  // celles qui y existent déjà.
  async reconduire(sourceAnneeId: string, cibleAnneeId: string) {
    const [source, cible] = await Promise.all([
      this.anneeMaquette(sourceAnneeId),
      this.anneeMaquette(cibleAnneeId),
    ]);
    if (!source || !cible || source.id === cible.id)
      throw new BadRequestException('Choisissez deux années différentes');
    this.refuserAnneeCloturee(cible);
    const groupes = await this.prisma.uniteEnseignement.groupBy({
      by: ['filiereId', 'niveau'],
      where: { anneeAcademiqueId: source.id },
    });
    const total = { maquettes: 0, unites: 0, matieres: 0, dejaPresentes: 0 };
    for (const groupe of groupes) {
      const unites = await this.unitesDe({ anneeId: source.id, ...groupe });
      const partiel = await this.prisma.$transaction((transaction) =>
        this.ajouterUnites(
          transaction,
          { anneeId: cible.id, ...groupe },
          unites,
        ),
      );
      total.maquettes += partiel.unites || partiel.matieres ? 1 : 0;
      total.unites += partiel.unites;
      total.matieres += partiel.matieres;
      total.dejaPresentes += partiel.dejaPresentes;
      await this.classesDeLaMaquette(groupe.filiereId, groupe.niveau, cible.id);
    }
    return total;
  }

  reconduireMaquettes(body: Body) {
    return this.reconduire(
      texteRequis(body.sourceAnneeId, "L'année à reprendre"),
      texteRequis(body.cibleAnneeId, "L'année de destination"),
    );
  }

  // Import d'un fichier : une ligne par matière (ou par unité sans matière).
  // Tout le fichier est contrôlé avant la première écriture.
  async importerMaquette(body: Body) {
    const annee = await this.anneeMaquette(
      typeof body.anneeAcademiqueId === 'string'
        ? body.anneeAcademiqueId
        : null,
    );
    this.refuserAnneeCloturee(annee);
    const filiere = await this.prisma.filiere.findUnique({
      where: { id: texteRequis(body.filiereId, 'La filière') },
    });
    if (!filiere) throw new NotFoundException("Cette filière n'existe plus");
    const niveau = await this.exigerNiveau(body.niveau);
    const lignes = Array.isArray(body.lignes) ? (body.lignes as Body[]) : [];
    if (!lignes.length) throw new BadRequestException('Le fichier est vide');
    if (lignes.length > 1000)
      throw new BadRequestException(
        'Le fichier est trop long : 1 000 lignes au plus',
      );
    const unites = new Map<string, UniteMaquette>();
    lignes.forEach((ligne, index) => {
      // Le numéro de la ligne dans la feuille Excel, quand il est donné.
      const numero = Number(ligne?.numero);
      const ou = `Ligne ${Number.isInteger(numero) && numero > 0 ? numero : index + 1}`;
      try {
        const code = texteRequis(
          ligne?.codeUnite,
          "Le code de l'unité",
          1,
          20,
        ).toUpperCase();
        let unite = unites.get(code);
        if (!unite) {
          unite = {
            semestre: parseEntier(ligne.semestre, 'Le semestre', 1, 2),
            code,
            nom: texteRequis(ligne.nomUnite, "Le nom de l'unité", 2, 160),
            credits: parseEntier(ligne.credits, 'Les crédits', 1, 60),
            ordre: unites.size + 1,
            matieres: [],
          };
          unites.set(code, unite);
        }
        const vide = (value: unknown) =>
          value === undefined || value === null || value === '';
        if (vide(ligne.codeMatiere) && vide(ligne.nomMatiere)) return;
        const matiere = {
          code: texteRequis(
            ligne.codeMatiere,
            'Le code de la matière',
            1,
            20,
          ).toUpperCase(),
          nom: texteRequis(ligne.nomMatiere, 'Le nom de la matière', 2, 160),
          coefficient: parseNombre(
            vide(ligne.coefficient) ? 1 : ligne.coefficient,
            'Le coefficient',
            0.25,
            20,
          ),
          volumeHoraire: parseEntier(
            vide(ligne.volumeHoraire) ? 0 : ligne.volumeHoraire,
            "Le nombre d'heures",
            0,
            1000,
          ),
        };
        if (unite.matieres.some((item) => item.code === matiere.code))
          throw new BadRequestException(
            `la matière « ${matiere.nom} » est écrite deux fois dans « ${unite.nom} »`,
          );
        unite.matieres.push(matiere);
      } catch (error) {
        const raison =
          error instanceof Error
            ? error.message
            : "cette ligne n'est pas lisible";
        throw new BadRequestException(
          `${ou}. ${raison.charAt(0).toUpperCase()}${raison.slice(1)}`,
        );
      }
    });
    const cible = { anneeId: annee?.id ?? null, filiereId: filiere.id, niveau };
    const bilan = await this.prisma.$transaction((transaction) =>
      this.ajouterUnites(transaction, cible, [...unites.values()]),
    );
    await this.classesDeLaMaquette(cible.filiereId, niveau, cible.anneeId);
    return bilan;
  }

  // ---------- Unités déjà acquises ----------

  // Unités qu'un étudiant de la classe a validées lors d'une année précédente
  // dans la même filière et le même niveau : un redoublant ne les repasse pas.
  async unitesAcquises(classe: {
    id: string;
    filiereId: string;
    niveau: string;
  }) {
    const credits = await this.prisma.creditUE.findMany({
      where: {
        statut: 'ACQUISE',
        filiereId: classe.filiereId,
        niveau: classe.niveau,
        personne: { inscriptions: { some: { classeId: classe.id } } },
        NOT: { inscription: { classeId: classe.id } },
      },
      select: { personneId: true, code: true, moyenne: true, annee: true },
    });
    const parPersonne = new Map<
      string,
      Map<string, { moyenne: number | null; annee: string }>
    >();
    for (const credit of credits) {
      const unites =
        parPersonne.get(credit.personneId) ??
        new Map<string, { moyenne: number | null; annee: string }>();
      unites.set(credit.code, {
        moyenne: credit.moyenne === null ? null : Number(credit.moyenne),
        annee: credit.annee,
      });
      parPersonne.set(credit.personneId, unites);
    }
    return parPersonne;
  }

  async createMatiere(body: Body) {
    const ueId = texteRequis(body.ueId, "L'unité d'enseignement");
    const unite = await this.uniteModifiable(ueId);
    const matiere = await this.unique(
      () =>
        this.prisma.matiere.create({
          data: {
            ueId,
            code: texteRequis(body.code, 'Le code', 1, 20).toUpperCase(),
            nom: texteRequis(body.nom, 'Le nom de la matière', 2, 160),
            coefficient: parseNombre(
              body.coefficient ?? 1,
              'Le coefficient',
              0.25,
              20,
            ),
            volumeHoraire: parseEntier(
              body.volumeHoraire ?? 0,
              "Le nombre d'heures",
              0,
              1000,
            ),
          },
        }),
      'Une matière porte déjà ce code dans cette unité',
    );
    await this.classesDeLaMaquette(
      unite.filiereId,
      unite.niveau,
      unite.anneeAcademiqueId,
    );
    return matiere;
  }

  private async matiereModifiable(id: string) {
    const matiere = await this.prisma.matiere.findUnique({
      where: { id },
      include: { ue: { include: { anneeAcademique: true } } },
    });
    if (!matiere) throw new NotFoundException("Cette matière n'existe plus");
    this.refuserAnneeCloturee(matiere.ue.anneeAcademique);
    return matiere;
  }

  async updateMatiere(id: string, body: Body) {
    await this.matiereModifiable(id);
    const matiere = await this.unique(
      () =>
        this.prisma.matiere.update({
          where: { id },
          data: {
            ...(body.code !== undefined
              ? { code: texteRequis(body.code, 'Le code', 1, 20).toUpperCase() }
              : {}),
            ...(body.nom !== undefined
              ? { nom: texteRequis(body.nom, 'Le nom de la matière', 2, 160) }
              : {}),
            ...(body.coefficient !== undefined
              ? {
                  coefficient: parseNombre(
                    body.coefficient,
                    'Le coefficient',
                    0.25,
                    20,
                  ),
                }
              : {}),
            ...(body.volumeHoraire !== undefined
              ? {
                  volumeHoraire: parseEntier(
                    body.volumeHoraire,
                    "Le nombre d'heures",
                    0,
                    1000,
                  ),
                }
              : {}),
            ...(body.actif !== undefined ? { actif: body.actif === true } : {}),
          },
          include: { ue: true },
        }),
      'Une matière porte déjà ce code dans cette unité',
    );
    if (matiere.actif)
      await this.classesDeLaMaquette(
        matiere.ue.filiereId,
        matiere.ue.niveau,
        matiere.ue.anneeAcademiqueId,
      );
    return matiere;
  }

  // Une matière déjà enseignée ou notée ne disparaît pas : elle se désactive.
  async removeMatiere(id: string) {
    await this.matiereModifiable(id);
    const utilises = await this.prisma.cours.count({
      where: { matiereId: id, ...COURS_COMMENCE },
    });
    if (utilises > 0)
      throw new ConflictException(
        'Cette matière a déjà des cours ou des notes : elle ne peut plus être supprimée, seulement arrêtée',
      );
    await this.prisma.$transaction([
      this.prisma.cours.deleteMany({ where: { matiereId: id } }),
      this.prisma.matiere.delete({ where: { id } }),
    ]);
    return { supprime: true };
  }

  // ---------- Cours et emploi du temps ----------

  // Un enseignant sans rôle de scolarité ne voit et ne renseigne que ses propres cours.
  async enseignantRestreint(acteur: Acteur): Promise<string | null> {
    if (peut(acteur, 'view:academics') || peut(acteur, 'view:deliberations'))
      return null;
    const employe = await this.prisma.employe.findUnique({
      where: { utilisateurId: acteur.id },
      select: { id: true, categorie: true },
    });
    return employe?.categorie.startsWith('ENSEIGNANT') ? employe.id : null;
  }

  async exigerCours(coursId: string, acteur: Acteur) {
    const cours = await this.prisma.cours.findUnique({
      where: { id: coursId },
      include: {
        matiere: { include: { ue: true } },
        classe: { include: { anneeAcademique: true, filiere: true } },
        enseignant: true,
      },
    });
    if (!cours)
      throw new NotFoundException(
        "Cette matière n'existe plus dans cette classe",
      );
    const restreint = await this.enseignantRestreint(acteur);
    if (restreint && cours.enseignantId !== restreint)
      throw new ForbiddenException(
        "Cette matière est donnée par un autre professeur : vous ne pouvez pas l'ouvrir",
      );
    return cours;
  }

  async cours(
    query: { classeId?: string; enseignantId?: string },
    acteur: Acteur,
  ) {
    if (query.classeId) await this.synchroniserCours(query.classeId);
    const restreint = await this.enseignantRestreint(acteur);
    const cours = await this.prisma.cours.findMany({
      where: {
        ...(query.classeId ? { classeId: query.classeId } : {}),
        ...(restreint
          ? { enseignantId: restreint }
          : query.enseignantId
            ? { enseignantId: query.enseignantId }
            : {}),
        // Sans classe précisée, on reste sur les années en cours.
        ...(query.classeId
          ? {}
          : { classe: { anneeAcademique: { statut: { not: 'CLOTUREE' } } } }),
        matiere: { actif: true },
      },
      include: {
        matiere: { include: { ue: true } },
        classe: { include: { filiere: true, anneeAcademique: true } },
        enseignant: { select: { id: true, nom: true, prenom: true } },
        seances: { select: { dureeMinutes: true } },
        _count: { select: { evaluations: true } },
      },
      orderBy: [
        { matiere: { ue: { semestre: 'asc' } } },
        { matiere: { code: 'asc' } },
      ],
    });
    const valides = await this.prisma.deliberation.findMany({
      where: {
        classeId: { in: [...new Set(cours.map((item) => item.classeId))] },
        statut: 'CLOTUREE',
      },
      select: { classeId: true, semestre: true },
    });
    const semestres = new Set(
      valides.map((item) => `${item.classeId}|${item.semestre}`),
    );
    return cours.map(({ seances, ...item }) => ({
      ...item,
      classeNom: this.nomClasse(item.classe),
      // Semestre validé ou année terminée : ses notes ne changent plus.
      termine:
        item.classe.anneeAcademique.statut === 'CLOTUREE' ||
        semestres.has(`${item.classeId}|${item.matiere.ue.semestre}`),
      // Avancement du programme : heures tenues face au volume prévu.
      heuresFaites:
        Math.round(
          (seances.reduce((total, seance) => total + seance.dureeMinutes, 0) /
            60) *
            10,
        ) / 10,
    }));
  }

  // Les cours de la même matière (même nom) dans les autres classes de l'année :
  // ce sont eux qu'un cours commun peut réunir à la même heure.
  async coursCommuns(id: string) {
    const cours = await this.prisma.cours.findUnique({
      where: { id },
      include: { matiere: true, classe: true },
    });
    if (!cours)
      throw new NotFoundException(
        "Cette matière n'existe plus dans cette classe",
      );
    const autres = await this.prisma.cours.findMany({
      where: {
        id: { not: id },
        classeId: { not: cours.classeId },
        classe: { anneeAcademiqueId: cours.classe.anneeAcademiqueId },
        matiere: { nom: { equals: cours.matiere.nom, mode: 'insensitive' } },
      },
      include: {
        classe: { include: { filiere: true } },
        enseignant: { select: { id: true, nom: true, prenom: true } },
      },
    });
    return autres
      .map((item) => ({
        id: item.id,
        classeId: item.classeId,
        classeNom: this.nomClasse(item.classe),
        enseignant: item.enseignant,
      }))
      .sort((first, second) =>
        first.classeNom.localeCompare(second.classeNom, 'fr'),
      );
  }

  async updateCours(id: string, body: Body) {
    const cours = await this.prisma.cours.findUnique({ where: { id } });
    if (!cours)
      throw new NotFoundException(
        "Cette matière n'existe plus dans cette classe",
      );
    await this.classeOuverte(cours.classeId);
    const enseignantId =
      typeof body.enseignantId === 'string' && body.enseignantId
        ? body.enseignantId
        : null;
    if (enseignantId) {
      const enseignant = await this.prisma.employe.findUnique({
        where: { id: enseignantId },
      });
      if (
        !enseignant ||
        enseignant.statut !== 'ACTIF' ||
        !enseignant.categorie.startsWith('ENSEIGNANT')
      )
        throw new BadRequestException(
          "Choisissez un professeur qui travaille encore à l'école",
        );
      // Les créneaux déjà posés ne doivent pas mettre cet enseignant à deux endroits.
      const creneaux = await this.prisma.creneau.findMany({
        where: { coursId: id },
      });
      for (const creneau of creneaux)
        await this.verifierConflits(
          { ...creneau, coursId: id },
          cours.classeId,
          enseignantId,
          creneau.id,
          true,
          creneau.regroupement,
        );
    }
    // Un cours commun garde un seul enseignant pour toutes ses classes.
    const regroupements = (
      await this.prisma.creneau.findMany({
        where: { coursId: id, regroupement: { not: null } },
        select: { regroupement: true },
      })
    ).flatMap((item) => (item.regroupement ? [item.regroupement] : []));
    const lies = regroupements.length
      ? (
          await this.prisma.creneau.findMany({
            where: { regroupement: { in: regroupements } },
            select: { coursId: true },
          })
        ).map((item) => item.coursId)
      : [];
    if (lies.length)
      await this.prisma.cours.updateMany({
        where: { id: { in: lies.filter((coursId) => coursId !== id) } },
        data: { enseignantId },
      });
    return this.prisma.cours.update({ where: { id }, data: { enseignantId } });
  }

  async emploiDuTemps(
    query: { classeId?: string; enseignantId?: string; salleId?: string },
    acteur: Acteur,
  ) {
    const restreint = await this.enseignantRestreint(acteur);
    const enseignantId = restreint ?? query.enseignantId;
    if (!query.classeId && !enseignantId && !query.salleId) return [];
    const creneaux = await this.prisma.creneau.findMany({
      where: {
        ...(query.salleId ? { salleId: query.salleId } : {}),
        cours: {
          ...(query.classeId ? { classeId: query.classeId } : {}),
          ...(enseignantId ? { enseignantId } : {}),
          classe: { anneeAcademique: { statut: { not: 'CLOTUREE' } } },
        },
      },
      include: {
        salle: true,
        cours: {
          include: {
            matiere: true,
            classe: { include: { filiere: true } },
            enseignant: { select: { id: true, nom: true, prenom: true } },
          },
        },
      },
      orderBy: [{ jour: 'asc' }, { heureDebut: 'asc' }],
    });
    const cles = [
      ...new Set(
        creneaux.flatMap((creneau) =>
          creneau.regroupement ? [creneau.regroupement] : [],
        ),
      ),
    ];
    const lies = cles.length
      ? await this.prisma.creneau.findMany({
          where: { regroupement: { in: cles } },
          select: {
            id: true,
            regroupement: true,
            cours: {
              select: {
                classe: {
                  select: {
                    niveau: true,
                    groupe: true,
                    filiere: { select: { code: true } },
                  },
                },
              },
            },
          },
        })
      : [];
    return creneaux.map((creneau) => ({
      ...creneau,
      classeNom: this.nomClasse(creneau.cours.classe),
      // Les autres classes qui suivent ce même cours, à la même heure.
      communAvec: lies
        .filter(
          (item) =>
            creneau.regroupement &&
            item.regroupement === creneau.regroupement &&
            item.id !== creneau.id,
        )
        .map((item) => this.nomClasse(item.cours.classe))
        .sort((first, second) => first.localeCompare(second, 'fr')),
    }));
  }

  // Une classe, un enseignant et une salle ne peuvent être qu'à un endroit à la fois.
  private async verifierConflits(
    creneau: {
      coursId: string;
      jour: number;
      heureDebut: string;
      heureFin: string;
      salleId: string | null;
    },
    classeId: string,
    enseignantId: string | null,
    sansCreneauId?: string,
    enseignantSeulement = false,
    regroupement: string | null = null,
  ) {
    const classe = await this.prisma.classe.findUniqueOrThrow({
      where: { id: classeId },
    });
    const autres = await this.prisma.creneau.findMany({
      where: {
        jour: creneau.jour,
        ...(sansCreneauId ? { id: { not: sansCreneauId } } : {}),
        cours: { classe: { anneeAcademiqueId: classe.anneeAcademiqueId } },
      },
      include: {
        salle: true,
        cours: {
          include: {
            matiere: true,
            classe: { include: { filiere: true } },
            enseignant: true,
          },
        },
      },
    });
    const plage = {
      debut: minutes(creneau.heureDebut),
      fin: minutes(creneau.heureFin),
    };
    for (const autre of autres) {
      if (regroupement && autre.regroupement === regroupement) continue;
      if (
        !chevauche(plage, {
          debut: minutes(autre.heureDebut),
          fin: minutes(autre.heureFin),
        })
      )
        continue;
      const quand = `le ${JOURS[autre.jour]} de ${autre.heureDebut} à ${autre.heureFin}`;
      const quoi = `${autre.cours.matiere.nom} (${this.nomClasse(autre.cours.classe)})`;
      if (enseignantId && autre.cours.enseignantId === enseignantId)
        throw new ConflictException(`Le professeur a déjà ${quoi} ${quand}`);
      if (enseignantSeulement) continue;
      if (autre.cours.classeId === classeId)
        throw new ConflictException(`La classe a déjà ${quoi} ${quand}`);
      if (creneau.salleId && autre.salleId === creneau.salleId)
        throw new ConflictException(
          `La salle ${autre.salle?.nom ?? ''} est occupée par ${quoi} ${quand}`,
        );
    }
  }

  // Toute la semaine de l'école, en court : l'écran montre ce qui est déjà pris
  // et propose une heure libre, plutôt que de refuser après coup.
  async semaineOccupee(classeId?: string) {
    const classe = await this.prisma.classe.findUnique({
      where: { id: classeId ?? '' },
      select: { anneeAcademiqueId: true },
    });
    if (!classe) throw new NotFoundException("Cette classe n'existe plus");
    const creneaux = await this.prisma.creneau.findMany({
      where: { cours: { classe: classe } },
      include: {
        cours: {
          include: {
            matiere: { select: { nom: true } },
            classe: { include: { filiere: true } },
          },
        },
      },
      orderBy: [{ jour: 'asc' }, { heureDebut: 'asc' }],
    });
    return creneaux.map((creneau) => ({
      id: creneau.id,
      regroupement: creneau.regroupement,
      jour: creneau.jour,
      heureDebut: creneau.heureDebut,
      heureFin: creneau.heureFin,
      salleId: creneau.salleId,
      enseignantId: creneau.cours.enseignantId,
      classeId: creneau.cours.classeId,
      classe: this.nomClasse(creneau.cours.classe),
      matiere: creneau.cours.matiere.nom,
    }));
  }

  // Le jour, les heures et la salle d'un cours de la semaine.
  private async placeDansLaSemaine(body: Body) {
    const place = {
      jour: parseEntier(body.jour, 'Le jour', 1, 6),
      heureDebut: parseHeure(body.heureDebut, "L'heure de début"),
      heureFin: parseHeure(body.heureFin, "L'heure de fin"),
      salleId:
        typeof body.salleId === 'string' && body.salleId ? body.salleId : null,
    };
    if (minutes(place.heureFin) <= minutes(place.heureDebut))
      throw new BadRequestException(
        "L'heure de fin doit être après l'heure de début",
      );
    if (place.salleId) {
      const salle = await this.prisma.salle.findUnique({
        where: { id: place.salleId },
      });
      if (!salle?.actif)
        throw new BadRequestException(
          "Cette salle n'est plus utilisée : choisissez-en une autre",
        );
    }
    return place;
  }

  async createCreneau(body: Body) {
    const coursId = texteRequis(body.coursId, 'Le cours');
    const cours = await this.prisma.cours.findUnique({
      where: { id: coursId },
    });
    if (!cours)
      throw new NotFoundException(
        "Cette matière n'existe plus dans cette classe",
      );
    await this.classeOuverte(cours.classeId);
    const creneau = { coursId, ...(await this.placeDansLaSemaine(body)) };
    // Cours commun : le même créneau pour d'autres classes de l'année, chacune
    // avec son propre cours de cette matière.
    const liesIds = Array.isArray(body.coursLies)
      ? [
          ...new Set(
            body.coursLies.filter(
              (id): id is string => typeof id === 'string' && id !== coursId,
            ),
          ),
        ]
      : [];
    const lies = liesIds.length
      ? await this.prisma.cours.findMany({
          where: { id: { in: liesIds } },
          include: { classe: { include: { anneeAcademique: true } } },
        })
      : [];
    if (lies.length !== liesIds.length)
      throw new NotFoundException(
        "Cette matière n'existe plus dans cette classe",
      );
    const classe = await this.prisma.classe.findUniqueOrThrow({
      where: { id: cours.classeId },
    });
    const classes = new Set([cours.classeId]);
    for (const lie of lies) {
      if (lie.classe.anneeAcademiqueId !== classe.anneeAcademiqueId)
        throw new BadRequestException(
          'Choisissez des classes de la même année',
        );
      if (classes.has(lie.classeId))
        throw new BadRequestException('La même classe est choisie deux fois');
      classes.add(lie.classeId);
    }
    // Un cours commun n'a qu'un enseignant.
    const enseignants = new Set(
      [cours, ...lies].flatMap((item) =>
        item.enseignantId ? [item.enseignantId] : [],
      ),
    );
    if (enseignants.size > 1)
      throw new BadRequestException(
        "Un cours commun n'a qu'un professeur : ces classes en ont un différent pour cette matière",
      );
    const enseignantId = [...enseignants][0] ?? null;
    const regroupement = lies.length ? randomUUID() : null;
    for (const item of [cours, ...lies])
      await this.verifierConflits(
        { ...creneau, coursId: item.id },
        item.classeId,
        enseignantId,
        undefined,
        false,
        regroupement,
      );
    return this.prisma.$transaction(async (transaction) => {
      if (enseignantId)
        await transaction.cours.updateMany({
          where: { id: { in: liesIds }, enseignantId: null },
          data: { enseignantId },
        });
      const crees: Array<{ id: string }> = [];
      for (const item of [cours, ...lies])
        crees.push(
          await transaction.creneau.create({
            data: { ...creneau, coursId: item.id, regroupement },
          }),
        );
      return crees[0];
    });
  }

  // Déplacer un cours : autre jour, autres heures ou autre salle. Un cours
  // commun se déplace d'un seul coup pour toutes ses classes.
  async updateCreneau(id: string, body: Body) {
    const creneau = await this.prisma.creneau.findUnique({
      where: { id },
      include: { cours: true },
    });
    if (!creneau)
      throw new NotFoundException("Ce cours n'est plus dans l'emploi du temps");
    await this.classeOuverte(creneau.cours.classeId);
    const place = await this.placeDansLaSemaine({
      jour: body.jour ?? creneau.jour,
      heureDebut: body.heureDebut ?? creneau.heureDebut,
      heureFin: body.heureFin ?? creneau.heureFin,
      salleId: body.salleId === undefined ? creneau.salleId : body.salleId,
    });
    const lies = creneau.regroupement
      ? await this.prisma.creneau.findMany({
          where: { regroupement: creneau.regroupement },
          include: { cours: true },
        })
      : [creneau];
    for (const lie of lies)
      await this.verifierConflits(
        { ...place, coursId: lie.coursId },
        lie.cours.classeId,
        lie.cours.enseignantId,
        lie.id,
        false,
        lie.regroupement,
      );
    await this.prisma.creneau.updateMany({
      where: { id: { in: lies.map((lie) => lie.id) } },
      data: place,
    });
    return { id, ...place };
  }

  async removeCreneau(id: string) {
    const creneau = await this.prisma.creneau.findUnique({
      where: { id },
      include: { cours: true },
    });
    if (!creneau)
      throw new NotFoundException("Ce cours n'est plus dans l'emploi du temps");
    await this.classeOuverte(creneau.cours.classeId);
    if (creneau.regroupement)
      await this.prisma.creneau.deleteMany({
        where: { regroupement: creneau.regroupement },
      });
    else await this.prisma.creneau.delete({ where: { id } });
    return { supprime: true };
  }
}
