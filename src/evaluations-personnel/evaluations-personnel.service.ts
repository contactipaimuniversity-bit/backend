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
  texteRequis,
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
import { MODELES, Rubrique, TITULAIRES, type Modele } from './modeles';

type Body = Record<string, unknown>;

const PERIODES = ['MI_ANNEE', 'FIN_ANNEE'] as const;
// Les premières fiches ne se préparent qu'une fois, même en cliquant deux fois.
const VERROU_FICHES = 4711002;
const json = (value: unknown) => value as Prisma.InputJsonValue;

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
  fiche: { select: { utilisateurId: true } },
} satisfies Prisma.EvaluationPersonnelInclude;
type Complete = Prisma.EvaluationPersonnelGetPayload<{
  include: typeof inclure;
}>;

@Injectable()
export class EvaluationsPersonnelService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- Fiches ----------

  async fiches() {
    const [fiches, employes, utilisateurs] = await Promise.all([
      this.prisma.fichePersonnel.findMany({
        where: { actif: true },
        orderBy: { titulaire: 'asc' },
      }),
      this.prisma.employe.findMany({
        where: { statut: 'ACTIF' },
        select: { id: true, nom: true, prenom: true, fonction: true },
        orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
      }),
      this.prisma.utilisateur.findMany({
        select: { id: true, nom: true, prenom: true, email: true },
        orderBy: { nom: 'asc' },
      }),
    ]);
    return {
      fiches,
      employes,
      utilisateurs,
      modeles: MODELES.map(({ cle, fonction }) => ({ cle, fonction })),
    };
  }

  private async fiche(id: string) {
    const fiche = await this.prisma.fichePersonnel.findUnique({
      where: { id },
    });
    if (!fiche) throw new NotFoundException('Fiche introuvable');
    return fiche;
  }

  // Les premières fiches, une seule fois : ce qui existe déjà n'est pas touché.
  async initialiser(acteur: Acteur) {
    await this.prisma.$transaction(async (transaction) => {
      await transaction.$executeRaw`SELECT pg_advisory_xact_lock(${VERROU_FICHES})`;
      if (await transaction.fichePersonnel.count())
        throw new ConflictException('Des fiches existent déjà');
      for (const { titulaire, nom, modele: cle } of TITULAIRES) {
        const modele = MODELES.find((item) => item.cle === cle);
        if (!modele) continue;
        const contient = { contains: nom, mode: 'insensitive' as const };
        const employes = await transaction.employe.findMany({
          where: { nom: contient, statut: 'ACTIF' },
          select: { id: true, utilisateurId: true },
        });
        const comptes = await transaction.utilisateur.findMany({
          where: { nom: contient },
          select: { id: true },
        });
        // Deux personnes du même nom : on ne devine pas, le lien se fait à la main.
        const employe = employes.length === 1 ? employes[0] : null;
        const compte = comptes.length === 1 ? comptes[0].id : null;
        await transaction.fichePersonnel.create({
          data: {
            titulaire,
            fonction: modele.fonction,
            superieur: modele.superieur,
            employeId: employe?.id ?? null,
            utilisateurId: employe?.utilisateurId ?? compte,
            poste: json(depuisModele(modele.poste)),
            objectifs: json(depuisModele(modele.objectifs)),
            competences: json(depuisModele(modele.competences)),
            modifieParNom: acteur.nom,
          },
        });
      }
    });
    return this.fiches();
  }

  // Le dossier du personnel et le compte rattachés à la fiche, s'ils sont envoyés.
  private async liens(body: Body) {
    const liens: { employeId?: string | null; utilisateurId?: string | null } =
      {};
    if (body.employeId !== undefined) {
      const id = texteOptionnel(body.employeId);
      if (id && !(await this.prisma.employe.findUnique({ where: { id } })))
        throw new BadRequestException('Employé introuvable');
      liens.employeId = id;
    }
    if (body.utilisateurId !== undefined) {
      const id = texteOptionnel(body.utilisateurId);
      if (id && !(await this.prisma.utilisateur.findUnique({ where: { id } })))
        throw new BadRequestException('Compte introuvable');
      liens.utilisateurId = id;
    }
    return liens;
  }

  private async enregistrer(travail: () => Promise<unknown>) {
    try {
      await travail();
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException(
          'Cet employé ou ce compte a déjà une fiche',
        );
      throw error;
    }
  }

  async creerFiche(body: Body, acteur: Acteur) {
    const modele = MODELES.find((item) => item.cle === body.modele);
    const liens = await this.liens(body);
    await this.enregistrer(() =>
      this.prisma.fichePersonnel.create({
        data: {
          ...liens,
          titulaire: texteRequis(body.titulaire, 'Le nom', 2, 120),
          fonction: texteRequis(
            body.fonction || modele?.fonction,
            'La fonction',
            2,
            120,
          ),
          superieur:
            texteOptionnel(body.superieur, 120) ?? modele?.superieur ?? null,
          poste: json(modele ? depuisModele(modele.poste) : []),
          objectifs: json(modele ? depuisModele(modele.objectifs) : []),
          competences: json(modele ? depuisModele(modele.competences) : []),
          modifieParNom: acteur.nom,
        },
      }),
    );
    return this.fiches();
  }

  async modifierFiche(id: string, body: Body, acteur: Acteur) {
    await this.fiche(id);
    const data: Prisma.FichePersonnelUncheckedUpdateInput = {
      ...(await this.liens(body)),
      modifieParNom: acteur.nom,
    };
    if (body.titulaire !== undefined)
      data.titulaire = texteRequis(body.titulaire, 'Le nom', 2, 120);
    if (body.fonction !== undefined)
      data.fonction = texteRequis(body.fonction, 'La fonction', 2, 120);
    if (body.superieur !== undefined)
      data.superieur = texteOptionnel(body.superieur, 120);
    for (const cle of ['poste', 'objectifs', 'competences'] as const)
      if (body[cle] !== undefined) data[cle] = json(lireRubriques(body[cle]));
    await this.enregistrer(() =>
      this.prisma.fichePersonnel.update({ where: { id }, data }),
    );
    return this.fiches();
  }

  // Une fiche déjà évaluée est archivée : ses évaluations passées restent lisibles.
  async supprimerFiche(id: string, acteur: Acteur) {
    await this.fiche(id);
    const evaluee = await this.prisma.evaluationPersonnel.count({
      where: { ficheId: id },
    });
    if (evaluee)
      await this.prisma.fichePersonnel.update({
        where: { id },
        data: {
          actif: false,
          employeId: null,
          utilisateurId: null,
          modifieParNom: acteur.nom,
        },
      });
    else await this.prisma.fichePersonnel.delete({ where: { id } });
    return this.fiches();
  }

  // ---------- Campagnes ----------

  async campagnes() {
    const campagnes = await this.prisma.campagneEvaluation.findMany({
      include: {
        evaluations: {
          include: { fiche: { select: { utilisateurId: true } } },
          orderBy: { titulaire: 'asc' },
        },
      },
      orderBy: { dateDebut: 'desc' },
    });
    return campagnes.map(({ evaluations, ...campagne }) => ({
      ...campagne,
      etat: etatCampagne(campagne),
      evaluations: evaluations.map((item) => {
        const grille = item.grille as unknown as Rubrique[];
        return {
          id: item.id,
          ficheId: item.ficheId,
          titulaire: item.titulaire,
          fonction: item.fonction,
          questions: questionsDe(grille).length,
          compteLie: item.fiche.utilisateurId !== null,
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
    }));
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
        if (!(await this.ajouterFiches(transaction, campagne.id)))
          throw new BadRequestException(
            "Préparez d'abord les fiches du personnel",
          );
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException(
          "Cette campagne existe déjà : il y en a une en milieu et une en fin d'année",
        );
      throw error;
    }
    return this.campagnes();
  }

  // Chaque fiche active rejoint la campagne avec une copie de sa grille.
  private async ajouterFiches(
    client: Prisma.TransactionClient,
    campagneId: string,
  ) {
    const fiches = await client.fichePersonnel.findMany({
      where: { actif: true },
    });
    const { count } = await client.evaluationPersonnel.createMany({
      data: fiches.map((fiche) => ({
        campagneId,
        ficheId: fiche.id,
        titulaire: fiche.titulaire,
        fonction: fiche.fonction,
        grille: json(grilleDe(fiche)),
      })),
      skipDuplicates: true,
    });
    return count;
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
    return this.campagnes();
  }

  // Une personne arrivée après l'ouverture rejoint la campagne.
  async completer(id: string) {
    this.exigerOuverte(await this.campagne(id));
    await this.ajouterFiches(this.prisma, id);
    return this.campagnes();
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
    return this.campagnes();
  }

  async rouvrir(id: string) {
    await this.campagne(id);
    await this.prisma.campagneEvaluation.update({
      where: { id },
      data: { statut: 'OUVERTE', clotureLe: null, clotureParNom: null },
    });
    return this.campagnes();
  }

  // ---------- Évaluations ----------

  private async charger(id: string): Promise<Complete> {
    const evaluation = await this.prisma.evaluationPersonnel.findUnique({
      where: { id },
      include: inclure,
    });
    if (!evaluation) throw new NotFoundException('Évaluation introuvable');
    return evaluation;
  }

  // L'auto-évaluation n'est lue par le responsable qu'une fois envoyée.
  private vueResponsable({ fiche, ...evaluation }: Complete) {
    const lisible = evaluation.employeLe !== null || !fiche.utilisateurId;
    return {
      ...evaluation,
      campagne: {
        ...evaluation.campagne,
        etat: etatCampagne(evaluation.campagne),
      },
      compteLie: fiche.utilisateurId !== null,
      notesEmploye: lisible ? evaluation.notesEmploye : {},
      commentaireEmploye: lisible ? evaluation.commentaireEmploye : null,
    };
  }

  // Un responsable qui est lui-même évalué ne lit pas ici ce que l'on note de lui.
  private refuserLaSienne(evaluation: Complete, acteur: Acteur) {
    if (evaluation.fiche.utilisateurId === acteur.id)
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
    const evaluations = await this.prisma.evaluationPersonnel.findMany({
      where: { campagneId },
      include: inclure,
      orderBy: { titulaire: 'asc' },
    });
    return evaluations
      .filter(
        (item) =>
          item.fiche.utilisateurId !== acteur.id || item.responsableLe !== null,
      )
      .map((item) => this.vueResponsable(item));
  }

  // Rubriques et questions propres à cette personne, ajoutées pendant la campagne.
  async modifierGrille(id: string, body: Body, acteur: Acteur) {
    const evaluation = await this.charger(id);
    this.exigerOuverte(evaluation.campagne);
    this.refuserLaSienne(evaluation, acteur);
    const grille = lireRubriques(body.grille);
    // On relit les notes sur la nouvelle grille : celles des questions retirées tombent.
    const employe = lireNotes(evaluation.notesEmploye, grille);
    const responsable = lireNotes(evaluation.notesResponsable, grille);
    await this.prisma.evaluationPersonnel.update({
      where: { id },
      data: {
        grille: json(grille),
        notesEmploye: json(employe),
        notesResponsable: json(responsable),
        // Une question ajoutée attend ses notes : l'évaluation est à compléter.
        ...(sansNote(employe, grille)
          ? { employeLe: null, employeParNom: null }
          : {}),
        ...(sansNote(responsable, grille)
          ? { responsableLe: null, responsableParNom: null }
          : {}),
      },
    });
    return this.evaluation(id, acteur);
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
    if (evaluation.fiche.utilisateurId)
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
    const fiche = await this.prisma.fichePersonnel.findFirst({
      where: { utilisateurId: acteur.id, actif: true },
      select: {
        id: true,
        titulaire: true,
        fonction: true,
        superieur: true,
        poste: true,
        objectifs: true,
        competences: true,
      },
    });
    if (!fiche) return { fiche: null, evaluations: [] };
    const evaluations = await this.prisma.evaluationPersonnel.findMany({
      where: { ficheId: fiche.id },
      include: { campagne: true },
      orderBy: { campagne: { dateDebut: 'desc' } },
    });
    return {
      fiche,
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
    if (evaluation.fiche.utilisateurId !== acteur.id)
      throw new ForbiddenException("Cette évaluation n'est pas la vôtre");
    await this.enregistrerAuto(evaluation, body, acteur.nom);
    return this.miennes(acteur);
  }
}
