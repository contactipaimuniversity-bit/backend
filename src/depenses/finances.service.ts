import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Acteur, peut } from '../common/acteur';
import { nomsDeCeuxQui } from '../common/comptes';
import { isUniqueConstraintViolation } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { ComptabiliteService } from '../comptabilite/comptabilite.service';
import { compteDeCharge } from '../comptabilite/plan-comptable';
import {
  montantRetenu,
  parseDate,
  ReglesFinance,
  roundMoney,
  saisie,
  STATUTS_A_EXECUTER,
  STATUTS_ENGAGES,
  STATUTS_RESERVES,
  texteOptionnel,
  texteRequis,
  tientLesFinances,
} from './depenses.rules';

const PARAMETRES_ID = 'finance';
/** Les dépenses qui attendent encore un accord ou un paiement. */
const PAS_FINIES = {
  statut: { in: [...STATUTS_RESERVES, ...STATUTS_A_EXECUTER] },
};

// Catégories proposées à la première utilisation ; l'établissement les adapte.
const CATEGORIES_INITIALES: Array<[string, boolean]> = [
  ['Fournitures de bureau', true],
  ['Matériel et équipement', true],
  ['Matériel pédagogique', true],
  ['Entretien et réparations', true],
  ['Prestations de service', true],
  ['Loyer et charges locatives', false],
  ['Eau, électricité et internet', false],
  ['Salaires et honoraires', false],
  ['Transport et missions', false],
  ['Communication et publicité', false],
  ['Impôts et taxes', false],
];

type Transaction = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];
type Client = PrismaService | Transaction;

@Injectable()
export class FinancesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly comptabilite: ComptabiliteService,
  ) {}

  private money(value: number): string {
    return roundMoney(value).toFixed(2);
  }

  // À qui s'adresser : les noms des comptes qui ont un droit.
  nomsDeCeuxQui(garder: (compte: Acteur) => boolean): Promise<string[]> {
    return nomsDeCeuxQui(this.prisma, garder);
  }

  // ---------- Règles ----------

  async parametres() {
    const existing = await this.prisma.parametresFinance.findUnique({
      where: { id: PARAMETRES_ID },
    });
    if (existing) return existing;
    try {
      return await this.prisma.$transaction(async (transaction) => {
        const created = await transaction.parametresFinance.create({
          data: { id: PARAMETRES_ID },
        });
        if ((await transaction.categorieDepense.count()) === 0)
          await transaction.categorieDepense.createMany({
            data: CATEGORIES_INITIALES.map(([nom, livraisonRequise]) => ({
              nom,
              livraisonRequise,
            })),
          });
        return created;
      });
    } catch (error) {
      // Deux premières lectures simultanées : l'autre a créé la ligne.
      if (!isUniqueConstraintViolation(error)) throw error;
      return this.prisma.parametresFinance.findUniqueOrThrow({
        where: { id: PARAMETRES_ID },
      });
    }
  }

  // Les règles, avec les personnes qu'elles concernent : qui tient les
  // finances, qui donne son accord, qui paie.
  async parametresEtPersonnes() {
    const [parametres, finances, accord, deuxiemeAccord, paiement] =
      await Promise.all([
        this.parametres(),
        this.nomsDeCeuxQui(tientLesFinances),
        this.nomsDeCeuxQui((compte) => peut(compte, 'edit:expense-approval')),
        this.nomsDeCeuxQui((compte) =>
          peut(compte, 'edit:expense-final-approval'),
        ),
        this.nomsDeCeuxQui((compte) => peut(compte, 'edit:expense-payment')),
      ]);
    return {
      ...parametres,
      qui: { finances, accord, deuxiemeAccord, paiement },
    };
  }

  async regles(): Promise<ReglesFinance> {
    const parametres = await this.parametres();
    return {
      seuilDoubleValidation: Number(parametres.seuilDoubleValidation),
      budgetBloquant: parametres.budgetBloquant,
    };
  }

  async updateParametres(body: {
    seuilDoubleValidation?: unknown;
    budgetBloquant?: unknown;
  }) {
    await this.parametres();
    const data: {
      seuilDoubleValidation?: string;
      budgetBloquant?: boolean;
    } = {};
    if (body.seuilDoubleValidation !== undefined) {
      const seuil = Number(
        saisie(body.seuilDoubleValidation).replace(/\s/g, '').replace(',', '.'),
      );
      if (
        !saisie(body.seuilDoubleValidation).trim() ||
        !Number.isFinite(seuil) ||
        seuil < 0 ||
        seuil > 9_999_999_999
      )
        throw new BadRequestException(
          'Mettez un montant, 0 ou plus, à partir duquel il faut deux accords',
        );
      data.seuilDoubleValidation = this.money(seuil);
    }
    if (body.budgetBloquant !== undefined)
      data.budgetBloquant = body.budgetBloquant === true;
    return this.prisma.parametresFinance.update({
      where: { id: PARAMETRES_ID },
      data,
    });
  }

  // ---------- Catégories ----------

  // Chaque catégorie avec le compte de charge réellement utilisé en comptabilité :
  // celui choisi, ou à défaut celui déduit de son nom (affiché pour être vérifié).
  async categories() {
    await this.parametres();
    const [categories, comptes] = await Promise.all([
      this.prisma.categorieDepense.findMany({ orderBy: { nom: 'asc' } }),
      // Le plan comptable de départ est créé s'il ne l'est pas encore.
      this.comptabilite.comptes(),
    ]);
    const libelles = new Map(
      comptes.map((compte) => [compte.numero, compte.libelle]),
    );
    return categories.map((categorie) => {
      const compteApplique = compteDeCharge(categorie);
      return {
        ...categorie,
        compteApplique,
        compteAppliqueLibelle: libelles.get(compteApplique) ?? null,
      };
    });
  }

  // Un compte de charge doit exister au plan comptable, en classe 6 (charges)
  // ou 2 (immobilisations, pour un équipement durable).
  private async compteDeChargeValide(valeur: unknown) {
    const numero = texteOptionnel(valeur, 12);
    if (!numero) return null;
    const compte = (await this.comptabilite.comptes()).find(
      (item) => item.numero === numero,
    );
    if (!compte || !compte.actif)
      throw new BadRequestException(
        `Le compte ${numero} n'est pas dans la liste des comptes de l'école`,
      );
    if (compte.classe !== 6 && compte.classe !== 2)
      throw new BadRequestException(
        `Le compte ${numero} n'est pas un compte de dépense : il doit commencer par 6 ou par 2`,
      );
    return numero;
  }

  async createCategorie(body: { nom?: unknown; livraisonRequise?: unknown }) {
    try {
      return await this.prisma.categorieDepense.create({
        data: {
          nom: texteRequis(body.nom, 'Le nom de la catégorie', 2, 120),
          livraisonRequise: body.livraisonRequise !== false,
        },
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException('Cette catégorie existe déjà');
      throw error;
    }
  }

  async updateCategorie(
    id: string,
    body: {
      nom?: unknown;
      livraisonRequise?: unknown;
      actif?: unknown;
      compteNumero?: unknown;
    },
  ) {
    const categorie = await this.prisma.categorieDepense.findUnique({
      where: { id },
    });
    if (!categorie)
      throw new NotFoundException("Cette catégorie n'existe plus");
    try {
      return await this.prisma.categorieDepense.update({
        where: { id },
        data: {
          ...(body.nom !== undefined
            ? { nom: texteRequis(body.nom, 'Le nom de la catégorie', 2, 120) }
            : {}),
          ...(body.livraisonRequise !== undefined
            ? { livraisonRequise: body.livraisonRequise === true }
            : {}),
          ...(body.compteNumero !== undefined
            ? {
                compteNumero: await this.compteDeChargeValide(
                  body.compteNumero,
                ),
              }
            : {}),
          ...(body.actif !== undefined ? { actif: body.actif === true } : {}),
        },
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException('Cette catégorie existe déjà');
      throw error;
    }
  }

  // ---------- Fournisseurs ----------

  fournisseurs() {
    return this.prisma.fournisseur.findMany({ orderBy: { nom: 'asc' } });
  }

  private fournisseurData(body: Record<string, unknown>) {
    return {
      nom: texteRequis(body.nom, 'Le nom du fournisseur', 2, 160),
      telephone: texteOptionnel(body.telephone, 40),
      email: texteOptionnel(body.email, 160),
      adresse: texteOptionnel(body.adresse, 300),
      identifiantFiscal: texteOptionnel(body.identifiantFiscal, 80),
    };
  }

  async createFournisseur(body: Record<string, unknown>) {
    try {
      return await this.prisma.fournisseur.create({
        data: this.fournisseurData(body),
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException('Ce fournisseur existe déjà');
      throw error;
    }
  }

  async updateFournisseur(id: string, body: Record<string, unknown>) {
    const fournisseur = await this.prisma.fournisseur.findUnique({
      where: { id },
    });
    if (!fournisseur)
      throw new NotFoundException("Ce fournisseur n'existe plus");
    try {
      return await this.prisma.fournisseur.update({
        where: { id },
        data: {
          ...(body.nom !== undefined ? this.fournisseurData(body) : {}),
          ...(body.actif !== undefined ? { actif: body.actif === true } : {}),
        },
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException('Ce fournisseur existe déjà');
      throw error;
    }
  }

  // ---------- Exercices ----------

  async exercices() {
    const exercices = await this.prisma.exerciceBudgetaire.findMany({
      orderBy: { dateDebut: 'desc' },
      include: {
        _count: { select: { depenses: { where: PAS_FINIES } } },
      },
    });
    // Ce qu'il reste à payer ou à annuler avant de pouvoir terminer l'année.
    return exercices.map(({ _count, ...exercice }) => ({
      ...exercice,
      depensesEnCours: _count.depenses,
    }));
  }

  // Exercice ouvert qui couvre la date : c'est lui qui porte la dépense.
  exerciceOuvert(date: Date, client: Client = this.prisma) {
    return client.exerciceBudgetaire.findFirst({
      where: {
        cloture: false,
        dateDebut: { lte: date },
        dateFin: { gte: date },
      },
    });
  }

  // L'année de budget d'un jour donné, même terminée.
  exerciceDu(date: Date) {
    return this.prisma.exerciceBudgetaire.findFirst({
      where: { dateDebut: { lte: date }, dateFin: { gte: date } },
    });
  }

  // « reprendre » : l'année s'ouvre avec les montants prévus l'année d'avant.
  async createExercice(body: {
    libelle?: unknown;
    dateDebut?: unknown;
    dateFin?: unknown;
    reprendre?: unknown;
  }) {
    const libelle = texteRequis(body.libelle, "Le nom de l'année", 2, 60);
    const dateDebut = parseDate(body.dateDebut, 'La date de début');
    const dateFin = parseDate(body.dateFin, 'La date de fin');
    // L'écran envoie les bornes du jour à l'heure locale de l'établissement ;
    // une date seule (sans heure) couvre la journée entière en UTC.
    if (!String(body.dateFin).includes('T'))
      dateFin.setUTCHours(23, 59, 59, 999);
    if (dateFin <= dateDebut)
      throw new BadRequestException(
        "La fin de l'année doit venir après son début",
      );
    const chevauchement = await this.prisma.exerciceBudgetaire.findFirst({
      where: { dateDebut: { lte: dateFin }, dateFin: { gte: dateDebut } },
    });
    if (chevauchement)
      throw new ConflictException(
        `Ces dates sont déjà prises par l'année « ${chevauchement.libelle} »`,
      );
    const precedent =
      body.reprendre === true
        ? await this.prisma.exerciceBudgetaire.findFirst({
            where: { dateFin: { lt: dateDebut } },
            orderBy: { dateFin: 'desc' },
            include: {
              budgets: {
                where: { categorie: { actif: true } },
                select: { categorieId: true, montant: true },
              },
            },
          })
        : null;
    try {
      return await this.prisma.exerciceBudgetaire.create({
        data: {
          libelle,
          dateDebut,
          dateFin,
          ...(precedent?.budgets.length
            ? { budgets: { create: precedent.budgets } }
            : {}),
        },
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException('Une année porte déjà ce nom');
      throw error;
    }
  }

  async updateExercice(id: string, body: { cloture?: unknown }) {
    const exercice = await this.prisma.exerciceBudgetaire.findUnique({
      where: { id },
    });
    if (!exercice) throw new NotFoundException("Cette année n'existe plus");
    const cloture = body.cloture === true;
    if (cloture) {
      // On ne ferme pas un exercice qui porte encore des dépenses en cours.
      const enCours = await this.prisma.depense.count({
        where: { exerciceId: id, ...PAS_FINIES },
      });
      if (enCours > 0)
        throw new ConflictException(
          `${enCours > 1 ? `${enCours} dépenses de cette année ne sont pas finies` : "Une dépense de cette année n'est pas finie"} : il faut les payer ou les annuler avant de terminer l'année`,
        );
      // Les opérations pas encore passées en comptabilité y entrent avant la fermeture.
      await this.comptabilite.synchroniser();
    }
    return this.prisma.exerciceBudgetaire.update({
      where: { id },
      data: { cloture },
    });
  }

  // ---------- Budget ----------

  // Consommation d'une catégorie sur un exercice, hors dépense en cours de calcul.
  async consommation(
    exerciceId: string,
    categorieId: string,
    client: Client = this.prisma,
    sansDepenseId?: string,
  ) {
    const depenses = await client.depense.findMany({
      where: {
        exerciceId,
        categorieId,
        statut: { in: [...STATUTS_RESERVES, ...STATUTS_ENGAGES] },
        ...(sansDepenseId ? { id: { not: sansDepenseId } } : {}),
      },
      select: {
        statut: true,
        montant: true,
        montantFacture: true,
        decaissements: { select: { montant: true } },
      },
    });
    let reserve = 0;
    let engage = 0;
    let paye = 0;
    for (const depense of depenses) {
      const retenu = montantRetenu(depense);
      const decaisse = depense.decaissements.reduce(
        (total, item) => total + Number(item.montant),
        0,
      );
      if ((STATUTS_RESERVES as readonly string[]).includes(depense.statut))
        reserve += retenu;
      else {
        paye += decaisse;
        engage += Math.max(0, retenu - decaisse);
      }
    }
    // La paie validée pèse sur la catégorie budgétaire qui lui est rattachée.
    const parametresRH = await client.parametresRH.findUnique({
      where: { id: 'rh' },
    });
    if (parametresRH?.categoriePaieId === categorieId) {
      const exercice = await client.exerciceBudgetaire.findUnique({
        where: { id: exerciceId },
      });
      const periodes = exercice
        ? await client.periodePaie.findMany({
            where: { statut: { in: ['VALIDEE', 'PAYEE'] } },
            include: {
              bulletins: { select: { brut: true, chargesPatronales: true } },
            },
          })
        : [];
      for (const periode of periodes) {
        const finDuMois = new Date(
          Date.UTC(periode.annee, periode.mois, 0, 12),
        );
        if (finDuMois < exercice!.dateDebut || finDuMois > exercice!.dateFin)
          continue;
        const cout = periode.bulletins.reduce(
          (total, bulletin) =>
            total + Number(bulletin.brut) + Number(bulletin.chargesPatronales),
          0,
        );
        if (periode.statut === 'PAYEE') paye += cout;
        else engage += cout;
      }
    }
    return {
      reserve: roundMoney(reserve),
      engage: roundMoney(engage),
      paye: roundMoney(paye),
      total: roundMoney(reserve + engage + paye),
    };
  }

  async disponible(
    exerciceId: string,
    categorieId: string,
    client: Client = this.prisma,
    sansDepenseId?: string,
  ) {
    const ligne = await client.ligneBudget.findUnique({
      where: { exerciceId_categorieId: { exerciceId, categorieId } },
    });
    const budget = Number(ligne?.montant ?? 0);
    const consommation = await this.consommation(
      exerciceId,
      categorieId,
      client,
      sansDepenseId,
    );
    return {
      budget,
      disponible: roundMoney(budget - consommation.total),
    };
  }

  async budget(exerciceId?: string) {
    // « bloquant » : une demande qui dépasse le budget ne peut pas être envoyée.
    // « gestionnaires » : les personnes à qui demander de changer un montant.
    const [{ budgetBloquant: bloquant }, gestionnaires] = await Promise.all([
      this.regles(),
      this.nomsDeCeuxQui((compte) => peut(compte, 'edit:finance-settings')),
    ]);
    const exercices = await this.exercices();
    const exercice =
      exercices.find((item) => item.id === exerciceId) ??
      (await this.exerciceOuvert(new Date())) ??
      exercices[0] ??
      null;
    if (!exercice)
      return {
        exercice: null,
        exercices,
        bloquant,
        gestionnaires,
        lignes: [],
        totaux: null,
      };

    const [categories, lignesBudget, recettes] = await Promise.all([
      this.prisma.categorieDepense.findMany({ orderBy: { nom: 'asc' } }),
      this.prisma.ligneBudget.findMany({ where: { exerciceId: exercice.id } }),
      this.prisma.paiement.aggregate({
        where: {
          datePaiement: { gte: exercice.dateDebut, lte: exercice.dateFin },
        },
        _sum: { montant: true },
      }),
    ]);
    const lignes = (
      await Promise.all(
        categories.map(async (categorie) => {
          const budget = Number(
            lignesBudget.find((ligne) => ligne.categorieId === categorie.id)
              ?.montant ?? 0,
          );
          const consommation = await this.consommation(
            exercice.id,
            categorie.id,
          );
          return {
            categorieId: categorie.id,
            categorie: categorie.nom,
            actif: categorie.actif,
            budget: this.money(budget),
            reserve: this.money(consommation.reserve),
            engage: this.money(consommation.engage),
            paye: this.money(consommation.paye),
            disponible: this.money(budget - consommation.total),
            taux:
              budget > 0
                ? Math.round((consommation.total / budget) * 100)
                : null,
          };
        }),
      )
    )
      // Une catégorie désactivée ne reste visible que si elle porte des montants.
      .filter(
        (ligne) =>
          ligne.actif ||
          Number(ligne.budget) > 0 ||
          Number(ligne.budget) - Number(ligne.disponible) > 0,
      );
    const somme = (
      key: 'budget' | 'reserve' | 'engage' | 'paye' | 'disponible',
    ) => lignes.reduce((total, ligne) => total + Number(ligne[key]), 0);
    const totalRecettes = Number(recettes._sum.montant ?? 0);
    return {
      exercice,
      exercices,
      bloquant,
      gestionnaires,
      lignes,
      totaux: {
        budget: this.money(somme('budget')),
        reserve: this.money(somme('reserve')),
        engage: this.money(somme('engage')),
        paye: this.money(somme('paye')),
        disponible: this.money(somme('disponible')),
        recettes: this.money(totalRecettes),
        // Trésorerie de l'exercice : encaissements moins décaissements.
        solde: this.money(totalRecettes - somme('paye')),
      },
    };
  }

  async setBudget(body: {
    exerciceId?: unknown;
    categorieId?: unknown;
    montant?: unknown;
  }) {
    const exerciceId = texteRequis(body.exerciceId, "L'année");
    const categorieId = texteRequis(body.categorieId, 'La catégorie');
    const montant = Number(
      saisie(body.montant).replace(/\s/g, '').replace(',', '.'),
    );
    if (
      !saisie(body.montant).trim() ||
      !Number.isFinite(montant) ||
      montant < 0 ||
      montant > 9_999_999_999
    )
      throw new BadRequestException('Mettez un montant, 0 ou plus');
    const [exercice, categorie] = await Promise.all([
      this.prisma.exerciceBudgetaire.findUnique({ where: { id: exerciceId } }),
      this.prisma.categorieDepense.findUnique({ where: { id: categorieId } }),
    ]);
    if (!exercice) throw new NotFoundException("Cette année n'existe plus");
    if (!categorie)
      throw new NotFoundException("Cette catégorie n'existe plus");
    if (exercice.cloture)
      throw new ConflictException(
        'Cette année est terminée : son budget ne change plus',
      );
    const consommation = await this.consommation(exerciceId, categorieId);
    if (montant < consommation.total)
      throw new ConflictException(
        `Il y a déjà ${consommation.total.toLocaleString('fr-FR')} F de dépenses dans cette catégorie : mettez au moins ce montant`,
      );
    return this.prisma.ligneBudget.upsert({
      where: { exerciceId_categorieId: { exerciceId, categorieId } },
      create: { exerciceId, categorieId, montant: this.money(montant) },
      update: { montant: this.money(montant) },
    });
  }
}
