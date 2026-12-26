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
  totalPaye: number;
  /** Son année de budget est terminée : ce qui est payé n'y change plus. */
  anneeTerminee?: boolean;
};

export type ReglesFinance = {
  seuilDoubleValidation: number;
  budgetBloquant: boolean;
};

/**
 * Ce qui attend d'être validé, et réserve déjà son budget pour ne pas le
 * promettre deux fois. Valider, c'est payer : une dépense « acceptée mais pas
 * payée » n'existe plus. S'il en revient une d'une ancienne copie de sécurité,
 * elle attend ici comme les autres.
 */
export const STATUTS_A_VALIDER = [
  'SOUMISE',
  'VALIDATION_FINALE',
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
 * La responsable des finances : elle valide pour tout le monde et pour elle.
 * Ce qu'elle note elle-même est déjà payé et n'attend personne, et elle annule
 * une dépense payée par erreur.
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
  if (!estParmi(STATUTS_A_VALIDER, depense.statut))
    return "Cette dépense n'attend pas d'accord";
  // Les siennes sont déjà payées : elles n'attendent l'accord de personne.
  if (estASoi(depense, acteur) && tientLesFinances(acteur)) return null;
  const second = depense.statut === 'VALIDATION_FINALE';
  if (!peut(acteur, droitDAccord(depense)))
    return second
      ? "Vous n'avez pas le droit de donner le deuxième accord"
      : "Vous n'avez pas le droit de valider une dépense";
  if (estASoi(depense, acteur)) return DEMANDEE_PAR_SOI;
  if (second && depense.validation1ParId === acteur.id)
    return 'Vous avez déjà donné votre accord : une autre personne doit donner le deuxième';
  return null;
}

/**
 * Valider, c'est payer : l'argent sort avec l'accord. Une seule exception, le
 * premier de deux accords : c'est la deuxième personne qui valide et qui paie.
 */
export function validerPaie(depense: DepenseCircuit, acteur: Acteur): boolean {
  if (blocageValidation(depense, acteur)) return false;
  const premierDeDeux =
    depense.statut === 'SOUMISE' && depense.niveauxRequis === 2;
  return !premierDeDeux || estASoi(depense, acteur);
}

// Raison pour laquelle l'acteur ne peut pas noter une dépense déjà payée, ou null.
export function blocageDepenseFaite(acteur: Acteur): string | null {
  return tientLesFinances(acteur)
    ? null
    : 'Demandez cette dépense : la personne qui tient les finances donnera son accord';
}

export function blocageAnnulation(
  depense: DepenseCircuit,
  acteur: Acteur,
): string | null {
  if (depense.statut === 'ANNULEE') return 'Cette dépense est déjà annulée';
  // Payée par erreur : la responsable des finances la retire, et l'argent revient.
  if (depense.statut === 'PAYEE' || depense.totalPaye > 0) {
    if (!tientLesFinances(acteur))
      return 'Une dépense déjà payée ne peut être annulée que par la personne qui tient les finances';
    return depense.anneeTerminee
      ? "L'année de budget de cette dépense est terminée : elle ne change plus"
      : null;
  }
  return estASoi(depense, acteur) ||
    peut(acteur, 'edit:expense-approval') ||
    peut(acteur, 'edit:expense-final-approval')
    ? null
    : "Cette dépense ne peut être annulée que par la personne qui l'a demandée ou par un responsable";
}

// Ce que l'acteur peut faire maintenant : l'écran n'affiche que ces actions.
export function actionsPossibles(depense: DepenseCircuit, acteur: Acteur) {
  const estInitiateur = estASoi(depense, acteur);
  const aValider = estParmi(STATUTS_A_VALIDER, depense.statut);
  const blocage = aValider ? blocageValidation(depense, acteur) : null;
  return {
    modifier: estInitiateur && depense.statut === 'BROUILLON',
    soumettre: estInitiateur && depense.statut === 'BROUILLON',
    reprendre: estInitiateur && depense.statut === 'REJETEE',
    valider: aValider && blocage === null,
    // L'argent sort en même temps : l'écran demande quand et comment.
    validerPaie: validerPaie(depense, acteur),
    // La raison ne s'écrit que pour qui a ce rôle : aux autres, l'écran dit
    // seulement qui doit agir.
    blocageValidation: peut(acteur, droitDAccord(depense)) ? blocage : null,
    annuler: blocageAnnulation(depense, acteur) === null,
  };
}
