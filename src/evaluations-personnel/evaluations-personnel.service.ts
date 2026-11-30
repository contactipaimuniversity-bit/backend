import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { Acteur } from '../common/acteur';
import { isUniqueConstraintViolation } from '../common/prisma-errors';
import {
  choix,
  parseDate,
  parseEntier,
  texteOptionnel,
} from '../common/saisie';
import { PrismaService } from '../prisma/prisma.service';
import {
  etatCampagne,
  grilleDe,
  lireNotes,
  lireRubriques,
  moyenne,
  Notes,
  questionsDe,
  sansNote,
} from './evaluations.rules';
import { MODELES, Rubrique, type Modele } from './modeles';

type Body = Record<string, unknown>;

const PERIODES = ['MI_ANNEE', 'FIN_ANNEE'] as const;
const FICHES = ['poste', 'objectifs', 'competences'] as const;
// Le personnel évalué ; les vacataires, payés à la séance, n'ont pas de fiche de poste.
const CATEGORIES = ['ADMINISTRATIF', 'TECHNIQUE', 'ENSEIGNANT_PERMANENT'];
const json = (value: unknown) => value as Prisma.InputJsonValue;
const nomComplet = (personne: { nom: string; prenom: string }) =>
  `${personne.prenom} ${personne.nom}`;

const depuisModele = (bruts: Modele['poste']): Rubrique[] =>
  bruts.map(([titre, lignes]) => ({
    id: randomUUID(),
    titre,
    lignes: lignes.map((ligne) => {
      const [texte, detail] = ligne.split(' | ');
      return { id: randomUUID(), texte, detail: detail ?? null };
    }),
  }));

// Date saisie sans heure : le jour choisi, à minuit UTC.
const jour = (value: unknown, libelle: string) =>
  new Date(`${parseDate(value, libelle).toISOString().slice(0, 10)}T00:00:00Z`);

const inclure = {
  campagne: true,
  fiche: { select: { employeId: true } },
} satisfies Prisma.EvaluationPersonnelInclude;
type Evaluation = Prisma.EvaluationPersonnelGetPayload<{
  include: typeof inclure;
}>;
// Le compte de la personne vient de son dossier du personnel.
type Complete = Evaluation & { compteId: string | null };

@Injectable()
export class EvaluationsPersonnelService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- Le personnel, ses fiches et les campagnes ----------

  async tableau() {
    const [employes, fiches, campagnes] = await Promise.all([
      this.prisma.employe.findMany({
        where: { statut: 'ACTIF', categorie: { in: CATEGORIES } },
        select: {
          id: true,
          nom: true,
          prenom: true,
          fonction: true,
          utilisateurId: true,
        },
        orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
      }),
      this.prisma.fichePersonnel.findMany(),
      this.prisma.campagneEvaluation.findMany({
        include: {
          evaluations: {
            include: { fiche: { select: { employeId: true } } },
            orderBy: { titulaire: 'asc' },
          },
        },
        orderBy: { dateDebut: 'desc' },
      }),
    ]);
    return {
      personnel: employes.map(({ utilisateurId, ...employe }) => {
        const fiche = fiches.find((item) => item.employeId === employe.id);
        return {
          employeId: employe.id,
          titulaire: nomComplet(employe),
          fonction: employe.fonction,
          compteLie: utilisateurId !== null,
          superieur: fiche?.superieur ?? null,
          poste: fiche?.poste ?? [],
          objectifs: fiche?.objectifs ?? [],
          competences: fiche?.competences ?? [],
        };
      }),
      campagnes: campagnes.map(({ evaluations, ...campagne }) => ({
        ...campagne,
        etat: etatCampagne(campagne),
        evaluations: evaluations.map((item) => {
          const grille = item.grille as unknown as Rubrique[];
          return {
            id: item.id,
            employeId: item.fiche.employeId,
            titulaire: item.titulaire,
            fonction: item.fonction,
            employeLe: item.employeLe,
            responsableLe: item.responsableLe,
            moyenneEmploye: item.employeLe
              ? moyenne(item.notesEmploye as unknown as Notes, grille)
              : null,
            moyenneResponsable: item.responsableLe
              ? moyenne(item.notesResponsable as unknown as Notes, grille)
              : null,
          };
        }),
      })),
      modeles: MODELES.map(({ cle, fonction }) => ({ cle, fonction })),
    };
  }

  // La fiche appartient à une personne déjà enregistrée dans le personnel.
  async enregistrerFiche(employeId: string, body: Body, acteur: Acteur) {
    const employe = await this.prisma.employe.findUnique({
      where: { id: employeId },
      select: { nom: true, prenom: true, fonction: true },
    });
    if (!employe) throw new NotFoundException('Employé introuvable');
    const contenu: Record<string, Prisma.InputJsonValue> = {};
    for (const cle of FICHES)
      if (body[cle] !== undefined)
        contenu[cle] = json(lireRubriques(body[cle]));
    if (body.modele !== undefined) {
      const modele = MODELES.find((item) => item.cle === body.modele);
      if (!modele) throw new BadRequestException('Modèle inconnu');
      const existante = await this.prisma.fichePersonnel.findUnique({
        where: { employeId },
      });
      // Un modèle ne remplit que ce qui est vide.
      for (const cle of FICHES)
        if (!(existante?.[cle] as Rubrique[] | undefined)?.length)
          contenu[cle] = json(depuisModele(modele[cle]));
    }
    const commun = {
      ...contenu,
      titulaire: nomComplet(employe),
      fonction: employe.fonction,
      modifieParNom: acteur.nom,
      ...(body.superieur !== undefined
        ? { superieur: texteOptionnel(body.superieur, 120) }
        : {}),
    };
    await this.prisma.$transaction(async (transaction) => {
      const fiche = await transaction.fichePersonnel.upsert({
        where: { employeId },
        create: { employeId, ...commun },
        update: commun,
      });
      await this.repercuter(transaction, fiche);
    });
    return this.tableau();
  }

  // Une campagne à venir ou en cours suit la fiche : on n'ajoute une question
  // qu'à un seul endroit. Une évaluation déjà terminée ne change plus.
  private async repercuter(
    client: Prisma.TransactionClient,
    fiche: Prisma.FichePersonnelGetPayload<object>,
  ) {
    const grille = grilleDe(fiche);
    const campagnes = await client.campagneEvaluation.findMany({
      where: { statut: 'OUVERTE' },
      include: { evaluations: { where: { ficheId: fiche.id } } },
    });
    for (const { evaluations, ...campagne } of campagnes) {
      if (!['A_VENIR', 'EN_COURS'].includes(etatCampagne(campagne))) continue;
      const evaluation = evaluations[0];
      if (!evaluation) {
        if (questionsDe(grille).length)
          await this.ajouter(client, campagne.id, fiche, grille);
        continue;
      }
      if (evaluation.responsableLe) continue;
      const notes = lireNotes(evaluation.notesEmploye, grille);
      await client.evaluationPersonnel.update({
        where: { id: evaluation.id },
        data: {
          titulaire: fiche.titulaire,
          fonction: fiche.fonction,
          grille: json(grille),
          notesEmploye: json(notes),
          notesResponsable: json(
            lireNotes(evaluation.notesResponsable, grille),
          ),
          // Une question ajoutée attend sa note : la personne la complète.
          ...(sansNote(notes, grille)
            ? { employeLe: null, employeParNom: null }
            : {}),
        },
      });
    }
  }

  private ajouter(
    client: Prisma.TransactionClient,
    campagneId: string,
    fiche: { id: string; titulaire: string; fonction: string },
    grille: Rubrique[],
  ) {
    return client.evaluationPersonnel.create({
      data: {
        campagneId,
        ficheId: fiche.id,
        titulaire: fiche.titulaire,
        fonction: fiche.fonction,
        grille: json(grille),
      },
    });
  }

  private dates(body: Body) {
    const dateDebut = jour(body.dateDebut, 'La date de début');
    const dateFin = jour(body.dateFin, 'La date de fin');
    if (dateFin < dateDebut)
      throw new BadRequestException('La date de fin doit suivre le début');
    return { dateDebut, dateFin };
  }

  async ouvrir(body: Body, acteur: Acteur) {
    const { dateDebut, dateFin } = this.dates(body);
    const periode = choix(body.periode, PERIODES, 'La période');
    const annee = parseEntier(
      body.annee ?? dateDebut.getUTCFullYear(),
      "L'année",
      2020,
      2100,
    );
    try {
      await this.prisma.$transaction(async (transaction) => {
        const campagne = await transaction.campagneEvaluation.create({
          data: {
            periode,
            annee,
            dateDebut,
            dateFin,
            ouverteParNom: acteur.nom,
          },
        });
        const actifs = await transaction.employe.findMany({
          where: { statut: 'ACTIF', categorie: { in: CATEGORIES } },
          select: { id: true, nom: true, prenom: true, fonction: true },
        });
        const fiches = await transaction.fichePersonnel.findMany({
          where: { employeId: { in: actifs.map((employe) => employe.id) } },
        });
        let nombre = 0;
        for (const fiche of fiches) {
          const grille = grilleDe(fiche);
          const employe = actifs.find((item) => item.id === fiche.employeId);
          // Sans question, il n'y a rien à évaluer.
          if (!employe || !questionsDe(grille).length) continue;
          await this.ajouter(
            transaction,
            campagne.id,
            {
              id: fiche.id,
              titulaire: nomComplet(employe),
              fonction: employe.fonction,
            },
            grille,
          );
          nombre += 1;
        }
        if (!nombre)
          throw new BadRequestException(
            "Remplissez d'abord la fiche d'au moins une personne",
          );
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException(
          "Cette campagne existe déjà : il y en a une en milieu et une en fin d'année",
        );
      throw error;
    }
    return this.tableau();
  }

  private async campagne(id: string) {
    const campagne = await this.prisma.campagneEvaluation.findUnique({
      where: { id },
    });
    if (!campagne) throw new NotFoundException('Campagne introuvable');
    return campagne;
  }

  private exigerOuverte(campagne: { statut: string }) {
    if (campagne.statut === 'CLOTUREE')
      throw new ForbiddenException('Cette campagne est clôturée');
  }

  async modifierDates(id: string, body: Body) {
    this.exigerOuverte(await this.campagne(id));
    await this.prisma.campagneEvaluation.update({
      where: { id },
      data: this.dates(body),
    });
    return this.tableau();
  }

  async cloturer(id: string, acteur: Acteur) {
    this.exigerOuverte(await this.campagne(id));
    await this.prisma.campagneEvaluation.update({
      where: { id },
      data: {
        statut: 'CLOTUREE',
        clotureLe: new Date(),
        clotureParNom: acteur.nom,
      },
    });
    return this.tableau();
  }

  async rouvrir(id: string) {
    await this.campagne(id);
    await this.prisma.campagneEvaluation.update({
      where: { id },
      data: { statut: 'OUVERTE', clotureLe: null, clotureParNom: null },
    });
    return this.tableau();
  }

  // ---------- Évaluations ----------

  private async avecCompte(evaluations: Evaluation[]): Promise<Complete[]> {
    const employes = await this.prisma.employe.findMany({
      where: {
        id: {
          in: evaluations.flatMap((item) => item.fiche.employeId ?? []),
        },
      },
      select: { id: true, utilisateurId: true },
    });
    return evaluations.map((item) => ({
      ...item,
      compteId:
        employes.find((employe) => employe.id === item.fiche.employeId)
          ?.utilisateurId ?? null,
    }));
  }

  private async charger(id: string): Promise<Complete> {
    const evaluation = await this.prisma.evaluationPersonnel.findUnique({
      where: { id },
      include: inclure,
    });
    if (!evaluation) throw new NotFoundException('Évaluation introuvable');
    return (await this.avecCompte([evaluation]))[0];
  }

  // L'auto-évaluation n'est lue par le responsable qu'une fois envoyée.
  private vueResponsable({ fiche, compteId, ...evaluation }: Complete) {
    const lisible = evaluation.employeLe !== null || !compteId;
    return {
      ...evaluation,
      employeId: fiche.employeId,
      campagne: {
        ...evaluation.campagne,
        etat: etatCampagne(evaluation.campagne),
      },
      compteLie: compteId !== null,
      notesEmploye: lisible ? evaluation.notesEmploye : {},
      commentaireEmploye: lisible ? evaluation.commentaireEmploye : null,
    };
  }

  // Un responsable qui est lui-même évalué ne lit pas ici ce que l'on note de lui.
  private refuserLaSienne(evaluation: Complete, acteur: Acteur) {
    if (evaluation.compteId === acteur.id)
      throw new ForbiddenException(
        'Votre propre évaluation est notée par un autre responsable : la vôtre est dans « Mon évaluation »',
      );
  }

  async evaluation(id: string, acteur: Acteur) {
    const evaluation = await this.charger(id);
    this.refuserLaSienne(evaluation, acteur);
    return this.vueResponsable(evaluation);
  }

  // Toutes les évaluations d'une campagne, pour l'impression.
  async evaluationsDe(campagneId: string, acteur: Acteur) {
    await this.campagne(campagneId);
    const evaluations = await this.avecCompte(
      await this.prisma.evaluationPersonnel.findMany({
        where: { campagneId },
        include: inclure,
        orderBy: { titulaire: 'asc' },
      }),
    );
    return evaluations
      .filter(
        (item) => item.compteId !== acteur.id || item.responsableLe !== null,
      )
      .map((item) => this.vueResponsable(item));
  }

  async noterResponsable(id: string, body: Body, acteur: Acteur) {
    const evaluation = await this.charger(id);
    this.exigerOuverte(evaluation.campagne);
    this.refuserLaSienne(evaluation, acteur);
    if (
      !evaluation.employeLe &&
      etatCampagne(evaluation.campagne) !== 'TERMINEE'
    )
      throw new ForbiddenException(
        "La personne doit d'abord envoyer son auto-évaluation",
      );
    const grille = evaluation.grille as unknown as Rubrique[];
    const notes = lireNotes(body.notes, grille);
    const terminer = body.terminer === true;
    const manquantes = sansNote(notes, grille);
    if (terminer && manquantes)
      throw new BadRequestException(
        `${manquantes} question(s) sans note du responsable`,
      );
    await this.prisma.evaluationPersonnel.update({
      where: { id },
      data: {
        notesResponsable: json(notes),
        commentaireResponsable: texteOptionnel(body.commentaire, 2000),
        responsableLe: terminer ? new Date() : null,
        responsableParNom: terminer ? acteur.nom : null,
      },
    });
    return this.evaluation(id, acteur);
  }

  // Une personne sans compte remplit la fiche papier : le responsable la recopie.
  async saisirPourEmploye(id: string, body: Body, acteur: Acteur) {
    const evaluation = await this.charger(id);
    if (evaluation.compteId)
      throw new ForbiddenException(
        'Cette personne a un compte : elle remplit elle-même son auto-évaluation',
      );
    await this.enregistrerAuto(
      evaluation,
      body,
      `${acteur.nom} (d'après la fiche papier)`,
    );
    return this.evaluation(id, acteur);
  }

  private async enregistrerAuto(
    evaluation: Complete,
    body: Body,
    parNom: string,
  ) {
    const etat = etatCampagne(evaluation.campagne);
    if (etat === 'A_VENIR')
      throw new ForbiddenException("La campagne n'a pas encore commencé");
    if (etat !== 'EN_COURS')
      throw new ForbiddenException('La campagne est terminée');
    if (evaluation.employeLe)
      throw new ForbiddenException("L'auto-évaluation est déjà envoyée");
    const grille = evaluation.grille as unknown as Rubrique[];
    const notes = lireNotes(body.notes, grille);
    const envoyer = body.terminer === true;
    const manquantes = sansNote(notes, grille);
    if (envoyer && manquantes)
      throw new BadRequestException(`${manquantes} question(s) sans note`);
    await this.prisma.evaluationPersonnel.update({
      where: { id: evaluation.id },
      data: {
        notesEmploye: json(notes),
        commentaireEmploye: texteOptionnel(body.commentaire, 2000),
        employeLe: envoyer ? new Date() : null,
        employeParNom: envoyer ? parNom : null,
      },
    });
  }

  // ---------- Mon évaluation ----------

  // Chacun ne voit que sa fiche ; la note du responsable, une fois terminée.
  async miennes(acteur: Acteur) {
    const employe = await this.prisma.employe.findFirst({
      where: { utilisateurId: acteur.id },
      select: { id: true, nom: true, prenom: true, fonction: true },
    });
    const fiche =
      employe &&
      (await this.prisma.fichePersonnel.findUnique({
        where: { employeId: employe.id },
      }));
    if (!employe || !fiche) return { fiche: null, evaluations: [] };
    const evaluations = await this.prisma.evaluationPersonnel.findMany({
      where: { ficheId: fiche.id },
      include: { campagne: true },
      orderBy: { campagne: { dateDebut: 'desc' } },
    });
    return {
      fiche: {
        titulaire: nomComplet(employe),
        fonction: employe.fonction,
        superieur: fiche.superieur,
        poste: fiche.poste,
        objectifs: fiche.objectifs,
        competences: fiche.competences,
      },
      evaluations: evaluations.map((evaluation) => {
        const rendue = evaluation.responsableLe !== null;
        return {
          ...evaluation,
          campagne: {
            ...evaluation.campagne,
            etat: etatCampagne(evaluation.campagne),
          },
          compteLie: true,
          notesResponsable: rendue ? evaluation.notesResponsable : {},
          commentaireResponsable: rendue
            ? evaluation.commentaireResponsable
            : null,
        };
      }),
    };
  }

  async mAutoEvaluer(id: string, body: Body, acteur: Acteur) {
    const evaluation = await this.charger(id);
    if (evaluation.compteId !== acteur.id)
      throw new ForbiddenException("Cette évaluation n'est pas la vôtre");
    await this.enregistrerAuto(evaluation, body, acteur.nom);
    return this.miennes(acteur);
  }
}
