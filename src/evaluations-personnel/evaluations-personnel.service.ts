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
  metierProche,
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

const modeleDe = (cle: unknown): Modele => {
  const modele = MODELES.find((item) => item.cle === cle);
  if (!modele) throw new BadRequestException('Ce métier est inconnu');
  return modele;
};
const depuisModele = (bruts: Modele['poste']): Rubrique[] =>
  bruts.map(([titre, lignes]) => ({
    id: randomUUID(),
    titre,
    lignes: lignes.map((ligne) => {
      const [texte, detail] = ligne.split(' | ');
      return { id: randomUUID(), texte, detail: detail ?? null };
    }),
  }));

type Fiche = { poste: unknown; objectifs: unknown; competences: unknown };
// Un modèle ne remplit que ce qui est vide, sauf si l'on change de métier.
const contenuDuModele = (
  modele: Modele,
  existante: Fiche | null | undefined,
  remplacer = false,
) =>
  Object.fromEntries(
    FICHES.map((cle) => {
      const deja = (existante?.[cle] as Rubrique[] | undefined) ?? [];
      return [
        cle,
        json(!remplacer && deja.length ? deja : depuisModele(modele[cle])),
      ];
    }),
  ) as Record<(typeof FICHES)[number], Prisma.InputJsonValue>;
const aDesQuestions = (fiche: Fiche | null | undefined) =>
  Boolean(fiche && questionsDe(grilleDe(fiche)).length);
const reste = (nombre: number) =>
  `Il reste ${nombre} ${nombre > 1 ? 'questions' : 'question'} sans note`;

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

  async tableau(acteur: Acteur) {
    const [employes, fiches, campagnes] = await Promise.all([
      this.prisma.employe.findMany({
        where: { statut: 'ACTIF', categorie: { in: CATEGORIES } },
        select: {
          id: true,
          nom: true,
          prenom: true,
          categorie: true,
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
          // Dans les listes, le nom d'abord : comme la liste des employés.
          nomListe: `${employe.nom} ${employe.prenom}`,
          categorie: employe.categorie,
          fonction: employe.fonction,
          compteLie: utilisateurId !== null,
          // Nul ne se note lui-même ici : la personne connectée se reconnaît.
          moi: utilisateurId === acteur.id,
          // Le métier dont les questions lui sont proposées.
          metier: metierProche(employe),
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

  // Combien de personnes attendent la note du responsable.
  async compteur(acteur: Acteur) {
    const employes = await this.prisma.employe.findMany({
      where: {
        statut: 'ACTIF',
        categorie: { in: CATEGORIES },
        OR: [{ utilisateurId: null }, { utilisateurId: { not: acteur.id } }],
      },
      select: { id: true },
    });
    const evaluations = await this.prisma.evaluationPersonnel.findMany({
      where: {
        responsableLe: null,
        campagne: { statut: 'OUVERTE' },
        fiche: { employeId: { in: employes.map((employe) => employe.id) } },
      },
      select: { employeLe: true, campagne: true },
    });
    return {
      aNoter: evaluations.filter(
        (item) => item.employeLe || etatCampagne(item.campagne) === 'TERMINEE',
      ).length,
    };
  }

  // La fiche appartient à une personne déjà enregistrée dans le personnel.
  async enregistrerFiche(employeId: string, body: Body, acteur: Acteur) {
    const employe = await this.prisma.employe.findUnique({
      where: { id: employeId },
      select: { nom: true, prenom: true, fonction: true },
    });
    if (!employe)
      throw new NotFoundException(
        "Cette personne n'est plus dans la liste du personnel",
      );
    const contenu: Record<string, Prisma.InputJsonValue> = {};
    for (const cle of FICHES)
      if (body[cle] !== undefined)
        contenu[cle] = json(lireRubriques(body[cle]));
    if (body.modele !== undefined)
      Object.assign(
        contenu,
        contenuDuModele(
          modeleDe(body.modele),
          await this.prisma.fichePersonnel.findUnique({ where: { employeId } }),
          body.remplacer === true,
        ),
      );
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
    return this.tableau(acteur);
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
      throw new BadRequestException(
        'La date de fin doit être après la date de début',
      );
    return { dateDebut, dateFin };
  }

  // Les questions choisies pour ceux qui n'en ont pas : { idEmploye: métier }.
  private metiers(value: unknown) {
    const choisis = value && typeof value === 'object' ? value : {};
    return new Map(
      Object.entries(choisis).map(([employeId, cle]) => [
        employeId,
        modeleDe(cle),
      ]),
    );
  }

  async ouvrir(body: Body, acteur: Acteur) {
    const { dateDebut, dateFin } = this.dates(body);
    const metiers = this.metiers(body.modeles);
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
        const nouvelles: Prisma.FichePersonnelCreateManyInput[] = [];
        const evaluations: Prisma.EvaluationPersonnelCreateManyInput[] = [];
        for (const employe of actifs) {
          const existante = fiches.find(
            (item) => item.employeId === employe.id,
          );
          const metier = metiers.get(employe.id);
          const commun = {
            titulaire: nomComplet(employe),
            fonction: employe.fonction,
          };
          let ficheId = existante?.id ?? randomUUID();
          let fiche: Fiche | undefined = existante;
          if (metier && !aDesQuestions(existante)) {
            const contenu = contenuDuModele(metier, existante);
            const complete = {
              ...commun,
              ...contenu,
              modifieParNom: acteur.nom,
            };
            if (existante)
              ficheId = (
                await transaction.fichePersonnel.update({
                  where: { id: existante.id },
                  data: complete,
                })
              ).id;
            else
              nouvelles.push({
                id: ficheId,
                employeId: employe.id,
                ...complete,
              });
            fiche = contenu;
          }
          // Sans question, il n'y a rien à évaluer.
          if (!fiche || !aDesQuestions(fiche)) continue;
          evaluations.push({
            campagneId: campagne.id,
            ficheId,
            ...commun,
            grille: json(grilleDe(fiche)),
          });
        }
        if (!evaluations.length)
          throw new BadRequestException(
            "Personne n'a encore de questions : choisissez un métier pour au moins une personne",
          );
        await transaction.fichePersonnel.createMany({ data: nouvelles });
        await transaction.evaluationPersonnel.createMany({ data: evaluations });
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException(
          "Cette évaluation existe déjà : il y en a une en milieu et une en fin d'année",
        );
      throw error;
    }
    return this.tableau(acteur);
  }

  private async campagne(id: string) {
    const campagne = await this.prisma.campagneEvaluation.findUnique({
      where: { id },
    });
    if (!campagne)
      throw new NotFoundException("Cette évaluation n'existe plus");
    return campagne;
  }

  private exigerOuverte(campagne: { statut: string }) {
    if (campagne.statut === 'CLOTUREE')
      throw new ForbiddenException(
        'Cette évaluation est terminée : ses notes ne changent plus',
      );
  }

  async modifierDates(id: string, body: Body, acteur: Acteur) {
    this.exigerOuverte(await this.campagne(id));
    await this.prisma.campagneEvaluation.update({
      where: { id },
      data: this.dates(body),
    });
    return this.tableau(acteur);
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
    return this.tableau(acteur);
  }

  async rouvrir(id: string, acteur: Acteur) {
    await this.campagne(id);
    await this.prisma.campagneEvaluation.update({
      where: { id },
      data: { statut: 'OUVERTE', clotureLe: null, clotureParNom: null },
    });
    return this.tableau(acteur);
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
    if (!evaluation)
      throw new NotFoundException("Cette évaluation n'existe plus");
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
        "Cette personne doit d'abord envoyer ses propres notes",
      );
    const grille = evaluation.grille as unknown as Rubrique[];
    const notes = lireNotes(body.notes, grille);
    const terminer = body.terminer === true;
    const manquantes = sansNote(notes, grille);
    if (terminer && manquantes)
      throw new BadRequestException(reste(manquantes));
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
        'Cette personne a un compte : elle donne elle-même ses notes',
      );
    await this.enregistrerAuto(
      evaluation,
      body,
      `${acteur.nom} (d'après sa feuille)`,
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
      throw new ForbiddenException("Cette évaluation n'a pas encore commencé");
    if (etat !== 'EN_COURS')
      throw new ForbiddenException(
        'La date est passée : on ne peut plus se donner de notes',
      );
    if (evaluation.employeLe)
      throw new ForbiddenException('Ces notes sont déjà envoyées');
    const grille = evaluation.grille as unknown as Rubrique[];
    const notes = lireNotes(body.notes, grille);
    const envoyer = body.terminer === true;
    const manquantes = sansNote(notes, grille);
    if (envoyer && manquantes) throw new BadRequestException(reste(manquantes));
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
    // Sans fiche d'employé reliée au compte, l'écran dit quoi faire.
    const relie = employe !== null;
    if (!employe || !fiche) return { relie, fiche: null, evaluations: [] };
    const evaluations = await this.prisma.evaluationPersonnel.findMany({
      where: { ficheId: fiche.id },
      include: { campagne: true },
      orderBy: { campagne: { dateDebut: 'desc' } },
    });
    return {
      relie,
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
