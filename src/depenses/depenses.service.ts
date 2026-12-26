import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { parRessemblance, rechercheSouple } from '../common/recherche';
import {
  CloudinaryService,
  FichierHeberge,
  FichierRecu,
} from '../fichiers/cloudinary.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  Acteur,
  actionsPossibles,
  blocageAnnulation,
  blocageDepenseFaite,
  blocageValidation,
  DepenseCircuit,
  estDansLeFutur,
  exiger,
  montantRetenu,
  niveauxRequis,
  parseDate,
  parseMontant,
  peut,
  ReglesFinance,
  roundMoney,
  STATUTS_A_VALIDER,
  texteOptionnel,
  texteRequis,
  validerPaie,
  voitTout,
} from './depenses.rules';
import { FinancesService } from './finances.service';

type Transaction = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];

type StatutDepense =
  | 'BROUILLON'
  | 'SOUMISE'
  | 'VALIDATION_FINALE'
  | 'VALIDEE'
  | 'RECEPTIONNEE'
  | 'FACTUREE'
  | 'PAYEE_PARTIELLEMENT'
  | 'PAYEE'
  | 'REJETEE'
  | 'ANNULEE';

type TypePiece =
  | 'LETTRE_DEMANDE'
  | 'DEVIS'
  | 'BON_LIVRAISON'
  | 'FACTURE'
  | 'PREUVE_PAIEMENT'
  | 'AUTRE';

const STATUTS: StatutDepense[] = [
  'BROUILLON',
  'SOUMISE',
  'VALIDATION_FINALE',
  'VALIDEE',
  'RECEPTIONNEE',
  'FACTUREE',
  'PAYEE_PARTIELLEMENT',
  'PAYEE',
  'REJETEE',
  'ANNULEE',
];
const PIECES_DEMANDE: TypePiece[] = ['LETTRE_DEMANDE', 'DEVIS', 'AUTRE'];
const MODES = ['ESPECES', 'MOBILE_MONEY', 'VIREMENT', 'CHEQUE'] as const;
/** Comment et quand l'argent est sorti. */
type Paiement = {
  mode: (typeof MODES)[number];
  reference: string | null;
  datePaiement: Date;
};
const CATEGORIE_ARRETEE =
  "Cette catégorie n'est plus utilisée : choisissez-en une autre";

const DETAIL = {
  categorie: true,
  fournisseur: true,
  exercice: true,
  lignes: { orderBy: { ordre: 'asc' as const } },
  pieces: { orderBy: { date: 'asc' as const } },
  decaissements: { orderBy: { dateSaisie: 'asc' as const } },
  historique: { orderBy: { date: 'asc' as const } },
};

const RESUME = {
  categorie: true,
  fournisseur: true,
  exercice: { select: { cloture: true } },
  decaissements: {
    select: { montant: true, datePaiement: true },
    orderBy: { datePaiement: 'asc' as const },
  },
};

type DepenseResume = {
  statut: string;
  niveauxRequis: number;
  initiateurId: string;
  validation1ParId: string | null;
  montant: unknown;
  montantFacture: unknown;
  exercice?: { cloture: boolean } | null;
  decaissements: Array<{ montant: unknown }>;
};

// Ce qui empêche encore d'envoyer une demande : l'écran le dit avant, avec de
// quoi le régler sur place.
export type ManqueDepense = {
  quoi: 'FOURNISSEUR' | 'CATEGORIE' | 'DEVIS' | 'LETTRE' | 'ANNEE' | 'BUDGET';
  texte: string;
  budget?: { exerciceId: string; exercice: string; disponible: string };
};

export type DepenseBody = {
  objet?: unknown;
  justification?: unknown;
  categorieId?: unknown;
  fournisseurId?: unknown;
  lignes?: unknown;
};

@Injectable()
export class DepensesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly finances: FinancesService,
    private readonly cloudinary: CloudinaryService,
  ) {}

  // ---------- Lecture ----------

  private circuit(depense: DepenseResume): DepenseCircuit {
    return {
      statut: depense.statut,
      niveauxRequis: depense.niveauxRequis,
      initiateurId: depense.initiateurId,
      validation1ParId: depense.validation1ParId,
      totalPaye: roundMoney(
        depense.decaissements.reduce(
          (total, item) => total + Number(item.montant),
          0,
        ),
      ),
      anneeTerminee: depense.exercice?.cloture ?? false,
    };
  }

  private presenter<T extends DepenseResume>(depense: T, acteur: Acteur) {
    const circuit = this.circuit(depense);
    return {
      ...depense,
      totalPaye: circuit.totalPaye.toFixed(2),
      resteAPayer: Math.max(0, this.reste(depense, circuit)).toFixed(2),
      actions: actionsPossibles(circuit, acteur),
    };
  }

  /** Ce qui sort en validant : tout, ou ce qui n'était pas encore payé. */
  private reste(depense: DepenseResume, { totalPaye }: DepenseCircuit) {
    return roundMoney(montantRetenu(depense) - totalPaye);
  }

  async findAll(
    acteur: Acteur,
    query: {
      vue?: string;
      statut?: string;
      q?: string;
      page?: string;
      limit?: string;
    },
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    // Un ou plusieurs états, séparés par des virgules.
    const demandes = (query.statut ?? '').split(',').map((item) => item.trim());
    const statuts = STATUTS.filter((item) => demandes.includes(item));
    const q = query.q?.trim();
    const visibles = {
      // Sans rôle de contrôle, on ne voit que ses propres demandes.
      ...(query.vue === 'mes' || !voitTout(acteur)
        ? { initiateurId: acteur.id }
        : {}),
      ...(statuts.length ? { statut: { in: statuts } } : {}),
    };
    // Ce qu'on achète, son numéro, le demandeur ou le fournisseur, même mal écrits.
    const trouvees = q
      ? rechercheSouple(
          (
            await this.prisma.depense.findMany({
              where: visibles,
              select: {
                id: true,
                numero: true,
                objet: true,
                initiateurNom: true,
                fournisseur: { select: { nom: true } },
              },
              orderBy: { dateCreation: 'desc' },
            })
          ).map((depense) => ({
            id: depense.id,
            textes: [
              depense.objet,
              depense.numero,
              depense.initiateurNom,
              depense.fournisseur?.nom,
            ],
          })),
          q,
        )
      : null;
    const where = trouvees ? { id: { in: trouvees } } : visibles;
    const choisies = trouvees?.slice((page - 1) * limit, page * limit);
    const [total, lignes] = await Promise.all([
      this.prisma.depense.count({ where }),
      this.prisma.depense.findMany({
        where: choisies ? { id: { in: choisies } } : where,
        include: RESUME,
        orderBy: [{ dateCreation: 'desc' }, { numero: 'desc' }],
        ...(choisies ? {} : { skip: (page - 1) * limit, take: limit }),
      }),
    ]);
    const depenses = choisies
      ? parRessemblance(lignes, choisies, ({ id }) => id)
      : lignes;
    return {
      data: depenses.map((depense) => this.presenter(depense, acteur)),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  // File d'attente du valideur : uniquement les niveaux qui lui sont attribués.
  async aValider(acteur: Acteur) {
    const statuts = STATUTS_A_VALIDER.filter((statut) =>
      peut(
        acteur,
        statut === 'VALIDATION_FINALE'
          ? 'view:expense-final-approval'
          : 'view:expense-approval',
      ),
    );
    const depenses = await this.prisma.depense.findMany({
      where: { statut: { in: statuts } },
      include: RESUME,
      orderBy: { dateSoumission: 'asc' },
    });
    return depenses.map((depense) => this.presenter(depense, acteur));
  }

  async compteurs(acteur: Acteur) {
    const siennes = (statut: StatutDepense) =>
      this.prisma.depense.count({
        where: { statut, initiateurId: acteur.id },
      });
    const [brouillons, rejetees, enAttente] = await Promise.all([
      siennes('BROUILLON'),
      siennes('REJETEE'),
      this.aValider(acteur),
    ]);
    return {
      brouillons,
      rejetees,
      // Seulement ce qu'il peut décider lui-même : le même nombre qu'à l'écran.
      aValider: enAttente.filter((depense) => depense.actions.valider).length,
    };
  }

  private async charger(id: string, acteur: Acteur) {
    const depense = await this.prisma.depense.findUnique({
      where: { id },
      include: DETAIL,
    });
    if (!depense) throw new NotFoundException("Cette dépense n'existe plus");
    if (depense.initiateurId !== acteur.id && !voitTout(acteur))
      throw new ForbiddenException(
        'Cette dépense ne fait pas partie de vos demandes',
      );
    return depense;
  }

  async findOne(id: string, acteur: Acteur) {
    const [depense, regles] = await Promise.all([
      this.charger(id, acteur),
      this.finances.regles(),
    ]);
    const budget = depense.exerciceId
      ? await this.finances.disponible(
          depense.exerciceId,
          depense.categorieId,
          this.prisma,
          depense.id,
        )
      : null;
    const aEnvoyer =
      depense.statut === 'BROUILLON' && depense.initiateurId === acteur.id;
    const circuit = this.circuit(depense);
    return {
      ...this.presenter(depense, acteur),
      manques: aEnvoyer ? (await this.avantEnvoi(depense, regles)).manques : [],
      // Ceux qui peuvent la valider maintenant, pour savoir à qui parler.
      attend: STATUTS_A_VALIDER.some((statut) => statut === depense.statut)
        ? await this.finances.nomsDeCeuxQui(
            (compte) => blocageValidation(circuit, compte) === null,
          )
        : [],
      // Budget restant de la catégorie avant cette dépense : aide à la décision.
      budget: budget
        ? {
            budget: budget.budget.toFixed(2),
            disponibleAvant: budget.disponible.toFixed(2),
          }
        : null,
    };
  }

  private async avantEnvoi(
    depense: {
      id: string;
      montant: unknown;
      fournisseurId: string | null;
      categorieId: string;
      categorie: { nom: string; actif: boolean };
      pieces: Array<{ type: string }>;
    },
    regles: ReglesFinance,
    client: PrismaService | Transaction = this.prisma,
  ) {
    const manques: ManqueDepense[] = [];
    const aPiece = (type: TypePiece) =>
      depense.pieces.some((piece) => piece.type === type);
    if (!depense.fournisseurId)
      manques.push({
        quoi: 'FOURNISSEUR',
        texte: 'Il manque le fournisseur ou la personne à payer',
      });
    if (!depense.categorie.actif)
      manques.push({ quoi: 'CATEGORIE', texte: CATEGORIE_ARRETEE });
    if (!aPiece('DEVIS'))
      manques.push({ quoi: 'DEVIS', texte: 'Il manque le devis' });
    if (!aPiece('LETTRE_DEMANDE'))
      manques.push({ quoi: 'LETTRE', texte: 'Il manque la lettre de demande' });

    const exercice = await this.finances.exerciceOuvert(new Date(), client);
    if (!exercice) {
      manques.push({
        quoi: 'ANNEE',
        texte: "Aucune année de budget n'est ouverte aujourd'hui",
      });
      return { manques, exercice: null, horsBudget: false };
    }
    const montant = Number(depense.montant);
    const { budget, disponible } = await this.finances.disponible(
      exercice.id,
      depense.categorieId,
      client,
      depense.id,
    );
    const horsBudget = montant > disponible;
    if (horsBudget && regles.budgetBloquant)
      manques.push({
        quoi: 'BUDGET',
        texte:
          budget === 0
            ? `Aucun argent n'est prévu pour « ${depense.categorie.nom} » dans le budget ${exercice.libelle}`
            : `Il ne reste que ${Math.max(0, disponible).toLocaleString('fr-FR')} F pour « ${depense.categorie.nom} », et la demande est de ${montant.toLocaleString('fr-FR')} F`,
        budget: {
          exerciceId: exercice.id,
          exercice: exercice.libelle,
          disponible: disponible.toFixed(2),
        },
      });
    return { manques, exercice, horsBudget };
  }

  // ---------- Outils ----------

  private async numero(
    transaction: Transaction,
    prefixe: 'DA' | 'DEC',
  ): Promise<string> {
    const cle = `${prefixe}-${new Date().getFullYear()}`;
    const sequence = await transaction.sequenceNumero.upsert({
      where: { cle },
      create: { cle, valeur: 1 },
      update: { valeur: { increment: 1 } },
    });
    return `${cle}-${String(sequence.valeur).padStart(4, '0')}`;
  }

  private tracer(
    transaction: Transaction,
    depenseId: string,
    action: string,
    statut: StatutDepense,
    acteur: Acteur,
    commentaire?: string | null,
  ) {
    return transaction.depenseHistorique.create({
      data: {
        depenseId,
        action,
        statut,
        utilisateurId: acteur.id,
        utilisateurNom: acteur.nom,
        commentaire: commentaire || null,
      },
    });
  }

  // Change l'état seulement si la dépense est toujours à l'étape attendue :
  // deux personnes ne peuvent pas statuer en même temps.
  private async transition(
    transaction: Transaction,
    id: string,
    depuis: StatutDepense[],
    data: Record<string, unknown>,
  ) {
    const result = await transaction.depense.updateMany({
      where: { id, statut: { in: depuis } },
      data,
    });
    if (result.count !== 1)
      throw new ConflictException(
        "Quelqu'un d'autre vient de traiter cette dépense : rouvrez-la pour voir où elle en est",
      );
  }

  // Comment et quand l'argent est sorti.
  private lirePaiement(body: Record<string, unknown>): Paiement {
    const mode = MODES.find((item) => item === body.mode);
    if (!mode)
      throw new BadRequestException(
        'Dites comment la dépense est payée : espèces, mobile money, virement ou chèque',
      );
    const reference =
      mode === 'ESPECES'
        ? texteOptionnel(body.reference, 120)
        : texteRequis(
            body.reference,
            'Le numéro de la transaction, du virement ou du chèque',
            2,
            120,
          );
    const datePaiement = parseDate(body.datePaiement, 'La date du paiement');
    if (estDansLeFutur(datePaiement))
      throw new BadRequestException(
        "La date du paiement n'est pas encore passée",
      );
    return { mode, reference, datePaiement };
  }

  // La preuve (reçu, bordereau) est facultative mais conservée si fournie.
  private async garderPreuve(
    fichier: FichierRecu | undefined,
    dossier: string,
  ): Promise<FichierHeberge | null> {
    return fichier?.buffer?.length
      ? this.cloudinary.envoyer(
          this.cloudinary.verifier(fichier, 'Preuve de paiement'),
          `ipaim/depenses/${dossier}`,
        )
      : null;
  }

  // L'argent sort : un paiement numéroté, avec son reçu s'il existe.
  private async sortirArgent(
    transaction: Transaction,
    depenseId: string,
    montant: number,
    paiement: Paiement,
    preuve: FichierHeberge | null,
    acteur: Acteur,
  ): Promise<string> {
    const numero = await this.numero(transaction, 'DEC');
    await transaction.decaissement.create({
      data: {
        ...paiement,
        numero,
        depenseId,
        montant: montant.toFixed(2),
        payeParId: acteur.id,
        payeParNom: acteur.nom,
      },
    });
    if (preuve)
      await transaction.depensePiece.create({
        data: {
          depenseId,
          type: 'PREUVE_PAIEMENT',
          ...preuve,
          ajouteParId: acteur.id,
          ajouteParNom: acteur.nom,
        },
      });
    return numero;
  }

  // Dans quelle catégorie la ranger, et à qui elle est payée.
  private async rangement(body: DepenseBody) {
    const categorieId = texteRequis(body.categorieId, 'La catégorie');
    const fournisseurId =
      typeof body.fournisseurId === 'string' && body.fournisseurId.trim()
        ? body.fournisseurId.trim()
        : null;
    const [categorie, fournisseur] = await Promise.all([
      this.prisma.categorieDepense.findUnique({ where: { id: categorieId } }),
      fournisseurId
        ? this.prisma.fournisseur.findUnique({ where: { id: fournisseurId } })
        : null,
    ]);
    if (!categorie?.actif) throw new BadRequestException(CATEGORIE_ARRETEE);
    if (fournisseurId && !fournisseur?.actif)
      throw new BadRequestException(
        "Ce fournisseur n'est plus utilisé : choisissez-en un autre",
      );
    return { categorieId, fournisseurId };
  }

  private async contenu(body: DepenseBody) {
    const objet = texteRequis(body.objet, "L'objet de la dépense", 3, 200);
    const justification = texteRequis(
      body.justification,
      'La raison de la dépense',
      10,
      1000,
    );
    const { categorieId, fournisseurId } = await this.rangement(body);

    if (!Array.isArray(body.lignes) || body.lignes.length === 0)
      throw new BadRequestException("Dites ce qu'il faut acheter ou payer");
    if (body.lignes.length > 50)
      throw new BadRequestException('Une demande est limitée à 50 lignes');
    const lignes = (body.lignes as Array<Record<string, unknown>>).map(
      (ligne, index) => ({
        designation: texteRequis(
          ligne?.designation,
          `Ligne ${index + 1} : ce qu'il faut acheter`,
          2,
          200,
        ),
        quantite: parseMontant(
          ligne?.quantite,
          `Ligne ${index + 1} : la quantité`,
        ),
        prixUnitaire: parseMontant(
          ligne?.prixUnitaire,
          `Ligne ${index + 1} : le prix`,
        ),
        ordre: index + 1,
      }),
    );
    const montant = roundMoney(
      lignes.reduce(
        (total, ligne) => total + ligne.quantite * ligne.prixUnitaire,
        0,
      ),
    );
    if (montant > 9_999_999_999.99)
      throw new BadRequestException(
        'Ce montant est trop grand : vérifiez les zéros',
      );
    return {
      objet,
      justification,
      categorieId,
      fournisseurId,
      montant: montant.toFixed(2),
      lignes: lignes.map((ligne) => ({
        ...ligne,
        quantite: ligne.quantite.toFixed(2),
        prixUnitaire: ligne.prixUnitaire.toFixed(2),
      })),
    };
  }

  // ---------- Demande ----------

  async create(body: DepenseBody, acteur: Acteur) {
    const { lignes, ...contenu } = await this.contenu(body);
    const id = await this.prisma.$transaction(async (transaction) => {
      const depense = await transaction.depense.create({
        data: {
          ...contenu,
          numero: await this.numero(transaction, 'DA'),
          initiateurId: acteur.id,
          initiateurNom: acteur.nom,
          lignes: { create: lignes },
        },
      });
      await this.tracer(
        transaction,
        depense.id,
        'Création de la demande',
        'BROUILLON',
        acteur,
      );
      return depense.id;
    });
    return this.findOne(id, acteur);
  }

  // Une dépense déjà faite (loyer, professeurs…), notée par la responsable des
  // finances : elle n'attend l'accord de personne et compte tout de suite.
  async noterDepensePayee(
    body: DepenseBody & Record<string, unknown>,
    fichier: FichierRecu | undefined,
    acteur: Acteur,
  ) {
    exiger(blocageDepenseFaite(acteur));
    const objet = texteRequis(body.objet, "L'objet de la dépense", 3, 200);
    const montant = parseMontant(body.montant, 'Le montant');
    const paiement = this.lirePaiement(body);
    const { categorieId, fournisseurId } = await this.rangement(body);
    // Le budget la compte, mais ne la bloque pas : l'argent est déjà sorti.
    const exercice = await this.finances.exerciceDu(paiement.datePaiement);
    if (exercice?.cloture)
      throw new ConflictException(
        `L'année de budget ${exercice.libelle} est terminée : on ne peut plus y ajouter de dépense. Choisissez une autre date`,
      );
    const prevu = exercice
      ? await this.finances.disponible(exercice.id, categorieId)
      : null;
    const preuve = await this.garderPreuve(fichier, 'deja-payees');
    const id = await this.prisma.$transaction(async (transaction) => {
      const depense = await transaction.depense.create({
        data: {
          numero: await this.numero(transaction, 'DA'),
          objet,
          justification: texteOptionnel(body.justification, 1000) ?? '',
          categorieId,
          fournisseurId,
          exerciceId: exercice?.id ?? null,
          montant: montant.toFixed(2),
          statut: 'PAYEE',
          horsBudget:
            prevu !== null && prevu.budget > 0 && montant > prevu.disponible,
          initiateurId: acteur.id,
          initiateurNom: acteur.nom,
          lignes: {
            create: [
              {
                designation: objet,
                quantite: '1.00',
                prixUnitaire: montant.toFixed(2),
                ordre: 1,
              },
            ],
          },
        },
      });
      const numero = await this.sortirArgent(
        transaction,
        depense.id,
        montant,
        paiement,
        preuve,
        acteur,
      );
      await this.tracer(
        transaction,
        depense.id,
        `Notée, déjà payée : ${montant.toLocaleString('fr-FR')} F (${numero})`,
        'PAYEE',
        acteur,
        paiement.reference,
      );
      return depense.id;
    });
    return this.findOne(id, acteur);
  }

  private async brouillonDe(id: string, acteur: Acteur) {
    const depense = await this.charger(id, acteur);
    if (depense.initiateurId !== acteur.id)
      throw new ForbiddenException(
        'Seule la personne qui a fait la demande peut la changer',
      );
    if (depense.statut !== 'BROUILLON')
      throw new ConflictException(
        'Cette demande est déjà envoyée : elle ne change plus',
      );
    return depense;
  }

  async update(id: string, body: DepenseBody, acteur: Acteur) {
    await this.brouillonDe(id, acteur);
    const { lignes, ...contenu } = await this.contenu(body);
    await this.prisma.$transaction(async (transaction) => {
      await this.transition(transaction, id, ['BROUILLON'], contenu);
      await transaction.depenseLigne.deleteMany({ where: { depenseId: id } });
      await transaction.depenseLigne.createMany({
        data: lignes.map((ligne) => ({ ...ligne, depenseId: id })),
      });
    });
    return this.findOne(id, acteur);
  }

  async addPiece(
    id: string,
    type: unknown,
    fichier: FichierRecu | undefined,
    acteur: Acteur,
  ) {
    const depense = await this.brouillonDe(id, acteur);
    const typePiece = PIECES_DEMANDE.find((item) => item === type);
    if (!typePiece)
      throw new BadRequestException(
        'Pièce inconnue : lettre de demande, devis ou autre',
      );
    const verifie = this.cloudinary.verifier(fichier, 'Pièce jointe');
    const heberge = await this.cloudinary.envoyer(
      verifie,
      `ipaim/depenses/${depense.numero}`,
    );
    // Une seule lettre et un seul devis : le nouveau fichier remplace l'ancien.
    const remplacees =
      typePiece === 'AUTRE'
        ? []
        : depense.pieces.filter((piece) => piece.type === typePiece);
    await this.prisma.$transaction(async (transaction) => {
      await transaction.depensePiece.deleteMany({
        where: { id: { in: remplacees.map((piece) => piece.id) } },
      });
      await transaction.depensePiece.create({
        data: {
          depenseId: id,
          type: typePiece,
          ...heberge,
          ajouteParId: acteur.id,
          ajouteParNom: acteur.nom,
        },
      });
    });
    for (const piece of remplacees)
      void this.cloudinary.supprimer(piece.publicId, piece.typeRessource);
    return this.findOne(id, acteur);
  }

  async removePiece(id: string, pieceId: string, acteur: Acteur) {
    const depense = await this.brouillonDe(id, acteur);
    const piece = depense.pieces.find((item) => item.id === pieceId);
    if (!piece) throw new NotFoundException("Ce fichier n'existe plus");
    await this.prisma.depensePiece.delete({ where: { id: pieceId } });
    void this.cloudinary.supprimer(piece.publicId, piece.typeRessource);
    return this.findOne(id, acteur);
  }

  async soumettre(id: string, acteur: Acteur) {
    const depense = await this.brouillonDe(id, acteur);
    const regles = await this.finances.regles();
    await this.prisma.$transaction(async (transaction) => {
      const { manques, exercice, horsBudget } = await this.avantEnvoi(
        depense,
        regles,
        transaction,
      );
      if (manques.length || !exercice)
        throw new BadRequestException(
          manques.map((manque) => manque.texte).join('. '),
        );
      const niveaux = niveauxRequis(
        Number(depense.montant),
        regles.seuilDoubleValidation,
        horsBudget,
      );
      await this.transition(transaction, id, ['BROUILLON'], {
        statut: 'SOUMISE',
        exerciceId: exercice.id,
        horsBudget,
        niveauxRequis: niveaux,
        dateSoumission: new Date(),
        motifRejet: null,
      });
      await this.tracer(
        transaction,
        id,
        'Demande envoyée',
        'SOUMISE',
        acteur,
        [
          niveaux === 2 ? 'Il faut deux accords' : null,
          horsBudget ? 'Dépasse le budget prévu' : null,
        ]
          .filter(Boolean)
          .join('. '),
      );
    });
    return this.findOne(id, acteur);
  }

  // ---------- Validation ----------

  // Valider, c'est payer : on dit quand et comment, et l'argent est sorti. Seul
  // le premier de deux accords ne paie rien : le deuxième validera et paiera.
  async valider(
    id: string,
    body: Record<string, unknown>,
    fichier: FichierRecu | undefined,
    acteur: Acteur,
  ) {
    const depense = await this.charger(id, acteur);
    const circuit = this.circuit(depense);
    exiger(blocageValidation(circuit, acteur));
    if (depense.exercice?.cloture)
      throw new ConflictException(
        "L'année de budget de cette dépense est terminée : annulez-la, puis refaites la demande",
      );
    const paie = validerPaie(circuit, acteur);
    if (body.mode && !paie)
      throw new ConflictException(
        "Il faut encore l'accord d'une deuxième personne : c'est elle qui dira comment la dépense est payée",
      );
    const paiement = paie ? this.lirePaiement(body) : null;
    const note = texteOptionnel(body.commentaire);
    const preuve = paiement
      ? await this.garderPreuve(fichier, depense.numero)
      : null;
    const montant = this.reste(depense, circuit);
    const maintenant = new Date();
    const accord =
      depense.statut === 'SOUMISE'
        ? {
            validation1ParId: acteur.id,
            validation1ParNom: acteur.nom,
            dateValidation1: maintenant,
          }
        : depense.statut === 'VALIDATION_FINALE'
          ? {
              validation2ParId: acteur.id,
              validation2ParNom: acteur.nom,
              dateValidation2: maintenant,
            }
          : {};
    await this.prisma.$transaction(async (transaction) => {
      const statut: StatutDepense = paiement ? 'PAYEE' : 'VALIDATION_FINALE';
      await this.transition(transaction, id, [depense.statut], {
        statut,
        ...accord,
      });
      const numero =
        paiement &&
        (await this.sortirArgent(
          transaction,
          id,
          montant,
          paiement,
          preuve,
          acteur,
        ));
      await this.tracer(
        transaction,
        id,
        numero
          ? `Validée et payée : ${montant.toLocaleString('fr-FR')} F (${numero})`
          : 'Premier accord donné',
        statut,
        acteur,
        note ?? paiement?.reference,
      );
    });
    return this.findOne(id, acteur);
  }

  async rejeter(id: string, motif: unknown, acteur: Acteur) {
    const depense = await this.charger(id, acteur);
    const circuit = this.circuit(depense);
    exiger(blocageValidation(circuit, acteur));
    // Une dépense d'avant, payée en partie : l'argent déjà sorti se retire en l'annulant.
    if (circuit.totalPaye > 0)
      throw new ConflictException(
        'Une partie de cette dépense est déjà payée : annulez-la au lieu de la refuser',
      );
    const motifRejet = texteRequis(motif, 'La raison du refus', 10, 500);
    await this.prisma.$transaction(async (transaction) => {
      await this.transition(transaction, id, [depense.statut], {
        statut: 'REJETEE',
        motifRejet,
      });
      await this.tracer(
        transaction,
        id,
        'Refusée',
        'REJETEE',
        acteur,
        motifRejet,
      );
    });
    return this.findOne(id, acteur);
  }

  // Une demande rejetée repart en brouillon : elle sera corrigée puis revalidée
  // depuis le début, les validations précédentes ne valent plus.
  async reprendre(id: string, acteur: Acteur) {
    const depense = await this.charger(id, acteur);
    if (depense.initiateurId !== acteur.id)
      throw new ForbiddenException(
        'Seule la personne qui a fait la demande peut la reprendre',
      );
    await this.prisma.$transaction(async (transaction) => {
      await this.transition(transaction, id, ['REJETEE'], {
        statut: 'BROUILLON',
        exerciceId: null,
        horsBudget: false,
        niveauxRequis: 1,
        dateSoumission: null,
        validation1ParId: null,
        validation1ParNom: null,
        dateValidation1: null,
        validation2ParId: null,
        validation2ParNom: null,
        dateValidation2: null,
      });
      await this.tracer(
        transaction,
        id,
        'Reprise pour être corrigée',
        'BROUILLON',
        acteur,
      );
    });
    return this.findOne(id, acteur);
  }

  async annuler(id: string, motif: unknown, acteur: Acteur) {
    const depense = await this.charger(id, acteur);
    exiger(blocageAnnulation(this.circuit(depense), acteur));
    const motifAnnulation = texteRequis(
      motif,
      "La raison de l'annulation",
      10,
      500,
    );
    await this.prisma.$transaction(async (transaction) => {
      await this.transition(transaction, id, [depense.statut], {
        statut: 'ANNULEE',
        motifAnnulation,
      });
      // Déjà payée, elle quitte aussi le livre des comptes ; sa fiche garde tout.
      await this.tracer(
        transaction,
        id,
        depense.decaissements.length ? 'Annulée après paiement' : 'Annulée',
        'ANNULEE',
        acteur,
        motifAnnulation,
      );
    });
    return this.findOne(id, acteur);
  }
}
