import { Acteur, peut } from '../common/acteur';

export type { Acteur } from '../common/acteur';
export { peut } from '../common/acteur';
export {
  estDansLeFutur,
  exiger,
  parseDate,
  parseMontant,
  roundMoney,
  saisie,
  texteOptionnel,
  texteRequis,
} from '../common/saisie';

// Règles du circuit de dépense, sans accès à la base : elles servent à la fois
// à refuser une action côté serveur et à dire à l'écran ce qui est possible.

export type DepenseCircuit = {
  statut: string;
  niveauxRequis: number;
  initiateurId: string;
  validation1ParId: string | null;
  validation2ParId: string | null;
  montant: unknown;
  montantFacture: unknown;
  livraisonRequise: boolean;
  totalPaye: number;
  /** Son année de budget est terminée : ce qui est payé n'y change plus. */
  anneeTerminee?: boolean;
};

export type ReglesFinance = {
  seuilDoubleValidation: number;
  budgetBloquant: boolean;
};

// Une dépense soumise réserve déjà son budget, pour ne pas le promettre deux fois.
export const STATUTS_RESERVES = ['SOUMISE', 'VALIDATION_FINALE'] as const;
export const STATUTS_ENGAGES = [
  'VALIDEE',
  'RECEPTIONNEE',
  'FACTUREE',
  'PAYEE_PARTIELLEMENT',
  'PAYEE',
] as const;
export const STATUTS_A_EXECUTER = [
  'VALIDEE',
  'RECEPTIONNEE',
  'FACTUREE',
  'PAYEE_PARTIELLEMENT',
] as const;

/** Les paiements qui comptent : une dépense annulée n'a jamais coûté d'argent. */
export const PAIEMENTS_COMPTES = {
  depense: { statut: { not: 'ANNULEE' as const } },
};

const estParmi = (statuts: readonly string[], statut: string) =>
  statuts.includes(statut);

// Peut consulter toutes les dépenses, pas seulement celles qu'il a initiées.
export function voitTout(acteur: Acteur): boolean {
  return [
    'view:expense-approval',
    'view:expense-final-approval',
    'view:expense-payment',
    'view:finance-settings',
  ].some((permission) => peut(acteur, permission));
}

/**
 * La responsable des finances : elle donne l'accord et elle paie. Quand elle
 * valide, l'argent est sorti ; ce qu'elle note elle-même est déjà payé et
 * n'attend personne.
 */
export function tientLesFinances(acteur: Acteur): boolean {
  return (
    peut(acteur, 'edit:expense-approval') &&
    peut(acteur, 'edit:expense-payment')
  );
}

export function niveauxRequis(
  montant: number,
  seuilDoubleValidation: number,
  horsBudget: boolean,
): 1 | 2 {
  return horsBudget || montant >= seuilDoubleValidation ? 2 : 1;
}

// Montant qui pèse sur le budget : la facture une fois connue, sinon la demande.
export function montantRetenu(depense: {
  montant: unknown;
  montantFacture: unknown;
}): number {
  return Number(depense.montantFacture ?? depense.montant);
}

const DEMANDEE_PAR_SOI =
  'Vous avez demandé cette dépense : une autre personne doit donner son accord';

const estASoi = (depense: DepenseCircuit, acteur: Acteur) =>
  depense.initiateurId === acteur.id;

// Le droit qu'il faut pour donner l'accord attendu.
const droitDAccord = (depense: DepenseCircuit) =>
  depense.statut === 'VALIDATION_FINALE'
    ? 'edit:expense-final-approval'
    : 'edit:expense-approval';

// Raison pour laquelle l'acteur ne peut pas statuer sur la dépense, ou null.
export function blocageValidation(
  depense: DepenseCircuit,
  acteur: Acteur,
): string | null {
  if (!estParmi(STATUTS_RESERVES, depense.statut))
    return "Cette dépense n'attend pas d'accord";
  // Les siennes sont déjà payées : elles n'attendent l'accord de personne.
  if (estASoi(depense, acteur) && tientLesFinances(acteur)) return null;
  const second = depense.statut === 'VALIDATION_FINALE';
  if (!peut(acteur, droitDAccord(depense)))
    return second
      ? "Vous n'avez pas le droit de donner le deuxième accord"
      : "Vous n'avez pas le droit d'accepter une dépense";
  if (estASoi(depense, acteur)) return DEMANDEE_PAR_SOI;
  if (second && depense.validation1ParId === acteur.id)
    return 'Vous avez déjà donné votre accord : une autre personne doit donner le deuxième';
  return null;
}

/**
 * Valider cette dépense, est-ce aussi la payer ? Oui pour la responsable des
 * finances, sauf quand il faut encore l'accord de quelqu'un d'autre ou que
 * l'accord donné est le deuxième : elle paie alors une fois tout accepté.
 */
export function validerPaie(depense: DepenseCircuit, acteur: Acteur): boolean {
  if (blocageValidation(depense, acteur) || !tientLesFinances(acteur))
    return false;
  return (
    estASoi(depense, acteur) ||
    (depense.statut === 'SOUMISE' && depense.niveauxRequis === 1)
  );
}

// Raison pour laquelle l'acteur ne peut pas noter une dépense déjà payée, ou null.
export function blocageDepenseFaite(acteur: Acteur): string | null {
  return tientLesFinances(acteur)
    ? null
    : 'Demandez cette dépense : la personne qui tient les finances donnera son accord';
}

export function blocageReception(
  depense: DepenseCircuit,
  acteur: Acteur,
): string | null {
  if (!depense.livraisonRequise)
    return "Il n'y a pas de livraison à noter pour cette dépense";
  if (depense.statut !== 'VALIDEE')
    return 'La livraison se note une fois la dépense acceptée';
  if (!estASoi(depense, acteur) && !peut(acteur, 'edit:expense-payment'))
    return 'La livraison est notée par la personne qui a demandé la dépense, ou par celle qui paie';
  return null;
}

export function blocageFacture(
  depense: DepenseCircuit,
  acteur: Acteur,
): string | null {
  if (!peut(acteur, 'edit:expense-payment'))
    return "Vous n'avez pas le droit de payer les dépenses";
  if (depense.livraisonRequise && depense.statut === 'VALIDEE')
    return "Notez d'abord la livraison, puis ajoutez la facture";
  const attendu = depense.livraisonRequise ? 'RECEPTIONNEE' : 'VALIDEE';
  if (depense.statut !== attendu)
    return "Il n'y a pas de facture à ajouter à cette étape";
  return null;
}

export function blocagePaiement(
  depense: DepenseCircuit,
  acteur: Acteur,
): string | null {
  if (!peut(acteur, 'edit:expense-payment'))
    return "Vous n'avez pas le droit de payer les dépenses";
  if (!estParmi(STATUTS_A_EXECUTER, depense.statut))
    return 'Cette dépense ne se paie pas maintenant';
  // La responsable des finances paie dès que la dépense est acceptée ; une
  // personne qui paie seulement attend la facture.
  if (tientLesFinances(acteur)) return null;
  if (!['FACTUREE', 'PAYEE_PARTIELLEMENT'].includes(depense.statut))
    return "Ajoutez d'abord la facture, puis payez";
  if (estASoi(depense, acteur))
    return 'Vous avez demandé cette dépense : une autre personne doit la payer';
  return null;
}

export function blocageAnnulation(
  depense: DepenseCircuit,
  acteur: Acteur,
): string | null {
  // Payée par erreur : la responsable des finances la retire, et l'argent revient.
  if (estParmi(['PAYEE_PARTIELLEMENT', 'PAYEE'], depense.statut)) {
    if (!tientLesFinances(acteur))
      return 'Une dépense déjà payée ne peut être annulée que par la personne qui tient les finances';
    return depense.anneeTerminee
      ? "L'année de budget de cette dépense est terminée : elle ne change plus"
      : null;
  }
  const donneLesAccords =
    peut(acteur, 'edit:expense-approval') ||
    peut(acteur, 'edit:expense-final-approval');
  if (estParmi(['BROUILLON', 'REJETEE', ...STATUTS_RESERVES], depense.statut))
    return estASoi(depense, acteur) || donneLesAccords
      ? null
      : "Cette dépense ne peut être annulée que par la personne qui l'a demandée ou par un responsable";
  // Un bon de commande est émis : l'annulation relève d'un valideur.
  if (estParmi(STATUTS_A_EXECUTER, depense.statut))
    return donneLesAccords
      ? null
      : 'Une dépense acceptée ne peut être annulée que par une personne qui donne les accords';
  return 'Cette dépense ne peut plus être annulée';
}

export type EtapeDepense = 'ACCORD' | 'LIVRAISON' | 'FACTURE' | 'PAIEMENT';

/** Ce qui vient ensuite dans le circuit ; null quand il n'y a plus rien à faire. */
export function etapeSuivante(depense: DepenseCircuit): EtapeDepense | null {
  if (estParmi(STATUTS_RESERVES, depense.statut)) return 'ACCORD';
  if (depense.statut === 'VALIDEE' && depense.livraisonRequise)
    return 'LIVRAISON';
  if (['VALIDEE', 'RECEPTIONNEE'].includes(depense.statut)) return 'FACTURE';
  return estParmi(STATUTS_A_EXECUTER, depense.statut) ? 'PAIEMENT' : null;
}

// Raison pour laquelle l'acteur ne peut pas faire l'étape suivante, ou null.
// Sans étape à faire (demande pas envoyée, refusée, payée, annulée) : undefined.
export function blocageEtape(
  depense: DepenseCircuit,
  acteur: Acteur,
): string | null | undefined {
  const etape = etapeSuivante(depense);
  if (!etape) return undefined;
  if (etape === 'ACCORD') return blocageValidation(depense, acteur);
  // Payer règle tout d'un coup pour celle qui tient les finances.
  const paiement = blocagePaiement(depense, acteur);
  if (paiement === null) return null;
  if (etape === 'LIVRAISON') return blocageReception(depense, acteur);
  if (etape === 'FACTURE') return blocageFacture(depense, acteur);
  return paiement;
}

// Ce que l'acteur peut faire maintenant : l'écran n'affiche que ces actions.
export function actionsPossibles(depense: DepenseCircuit, acteur: Acteur) {
  const estInitiateur = estASoi(depense, acteur);
  const blocageValider = estParmi(STATUTS_RESERVES, depense.statut)
    ? blocageValidation(depense, acteur)
    : null;
  const payer = blocagePaiement(depense, acteur) === null;
  // Les raisons ne s'écrivent que pour qui a ce rôle : aux autres, l'écran dit
  // seulement qui doit agir.
  return {
    modifier: estInitiateur && depense.statut === 'BROUILLON',
    soumettre: estInitiateur && depense.statut === 'BROUILLON',
    reprendre: estInitiateur && depense.statut === 'REJETEE',
    valider:
      estParmi(STATUTS_RESERVES, depense.statut) && blocageValider === null,
    // Valider sort l'argent tout de suite : l'écran demande comment c'est payé.
    validerPaie: validerPaie(depense, acteur),
    blocageValidation: peut(acteur, droitDAccord(depense))
      ? blocageValider
      : null,
    receptionner: blocageReception(depense, acteur) === null,
    facturer: blocageFacture(depense, acteur) === null,
    payer,
    blocagePaiement:
      peut(acteur, 'edit:expense-payment') &&
      ['FACTUREE', 'PAYEE_PARTIELLEMENT'].includes(depense.statut)
        ? blocagePaiement(depense, acteur)
        : null,
    annuler: blocageAnnulation(depense, acteur) === null,
  };
}
