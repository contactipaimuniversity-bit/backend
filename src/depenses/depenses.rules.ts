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
};

export type ReglesFinance = {
  seuilDoubleValidation: number;
  budgetBloquant: boolean;
  separationPaiement: boolean;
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

// Peut consulter toutes les dépenses, pas seulement celles qu'il a initiées.
export function voitTout(acteur: Acteur): boolean {
  return [
    'view:expense-approval',
    'view:expense-final-approval',
    'view:expense-payment',
    'view:finance-settings',
  ].some((permission) => peut(acteur, permission));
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

// Raison pour laquelle l'acteur ne peut pas statuer sur la dépense, ou null.
export function blocageValidation(
  depense: DepenseCircuit,
  acteur: Acteur,
): string | null {
  if (depense.statut === 'SOUMISE') {
    if (!peut(acteur, 'edit:expense-approval'))
      return "Vous n'avez pas le droit d'accepter une dépense";
    if (depense.initiateurId === acteur.id) return DEMANDEE_PAR_SOI;
    return null;
  }
  if (depense.statut === 'VALIDATION_FINALE') {
    if (!peut(acteur, 'edit:expense-final-approval'))
      return "Vous n'avez pas le droit de donner le deuxième accord";
    if (depense.initiateurId === acteur.id) return DEMANDEE_PAR_SOI;
    if (depense.validation1ParId === acteur.id)
      return 'Vous avez déjà donné votre accord : une autre personne doit donner le deuxième';
    return null;
  }
  return "Cette dépense n'attend pas d'accord";
}

export function blocageReception(
  depense: DepenseCircuit,
  acteur: Acteur,
): string | null {
  if (!depense.livraisonRequise)
    return "Il n'y a pas de livraison à noter pour cette dépense";
  if (depense.statut !== 'VALIDEE')
    return 'La livraison se note une fois la dépense acceptée';
  if (
    depense.initiateurId !== acteur.id &&
    !peut(acteur, 'edit:expense-payment')
  )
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
  regles: Pick<ReglesFinance, 'separationPaiement'>,
): string | null {
  if (!peut(acteur, 'edit:expense-payment'))
    return "Vous n'avez pas le droit de payer les dépenses";
  if (!['FACTUREE', 'PAYEE_PARTIELLEMENT'].includes(depense.statut))
    return "Ajoutez d'abord la facture, puis payez";
  if (depense.initiateurId === acteur.id)
    return 'Vous avez demandé cette dépense : une autre personne doit la payer';
  if (
    regles.separationPaiement &&
    [depense.validation1ParId, depense.validation2ParId].includes(acteur.id)
  )
    return 'Vous avez donné votre accord pour cette dépense : une autre personne doit la payer';
  return null;
}

export function blocageAnnulation(
  depense: DepenseCircuit,
  acteur: Acteur,
): string | null {
  if (depense.totalPaye > 0)
    return 'Une dépense déjà payée, même en partie, ne peut plus être annulée';
  if (
    ['BROUILLON', 'SOUMISE', 'VALIDATION_FINALE', 'REJETEE'].includes(
      depense.statut,
    )
  ) {
    return depense.initiateurId === acteur.id ||
      peut(acteur, 'edit:expense-approval') ||
      peut(acteur, 'edit:expense-final-approval')
      ? null
      : "Cette dépense ne peut être annulée que par la personne qui l'a demandée ou par un responsable";
  }
  if (['VALIDEE', 'RECEPTIONNEE', 'FACTUREE'].includes(depense.statut)) {
    // Un bon de commande est émis : l'annulation relève d'un valideur.
    return peut(acteur, 'edit:expense-approval') ||
      peut(acteur, 'edit:expense-final-approval')
      ? null
      : 'Une dépense acceptée ne peut être annulée que par une personne qui donne les accords';
  }
  return 'Cette dépense ne peut plus être annulée';
}

// Raison pour laquelle l'acteur ne peut pas faire l'étape suivante, ou null.
// Sans étape à faire (demande pas envoyée, refusée, payée, annulée) : undefined.
export function blocageEtape(
  depense: DepenseCircuit,
  acteur: Acteur,
  regles: Pick<ReglesFinance, 'separationPaiement'>,
): string | null | undefined {
  switch (depense.statut) {
    case 'SOUMISE':
    case 'VALIDATION_FINALE':
      return blocageValidation(depense, acteur);
    case 'VALIDEE':
      return depense.livraisonRequise
        ? blocageReception(depense, acteur)
        : blocageFacture(depense, acteur);
    case 'RECEPTIONNEE':
      return blocageFacture(depense, acteur);
    case 'FACTUREE':
    case 'PAYEE_PARTIELLEMENT':
      return blocagePaiement(depense, acteur, regles);
    default:
      return undefined;
  }
}

// Ce que l'acteur peut faire maintenant : l'écran n'affiche que ces actions.
export function actionsPossibles(
  depense: DepenseCircuit,
  acteur: Acteur,
  regles: Pick<ReglesFinance, 'separationPaiement'>,
) {
  const estInitiateur = depense.initiateurId === acteur.id;
  const enValidation = ['SOUMISE', 'VALIDATION_FINALE'].includes(
    depense.statut,
  );
  const blocageValider = enValidation
    ? blocageValidation(depense, acteur)
    : null;
  return {
    modifier: estInitiateur && depense.statut === 'BROUILLON',
    soumettre: estInitiateur && depense.statut === 'BROUILLON',
    reprendre: estInitiateur && depense.statut === 'REJETEE',
    valider: enValidation && blocageValider === null,
    blocageValidation: blocageValider,
    receptionner: blocageReception(depense, acteur) === null,
    facturer: blocageFacture(depense, acteur) === null,
    payer: blocagePaiement(depense, acteur, regles) === null,
    blocagePaiement: ['FACTUREE', 'PAYEE_PARTIELLEMENT'].includes(
      depense.statut,
    )
      ? blocagePaiement(depense, acteur, regles)
      : null,
    annuler: blocageAnnulation(depense, acteur) === null,
  };
}
