import type { Prisma } from '../../generated/prisma/client';

// L'argent reçu des étudiants se compte partout de la même façon : un paiement
// annulé se retire le jour où il est annulé, comme dans les comptes. Annulé
// pendant la période regardée, il disparaît ; annulé plus tard, il reste compté
// ici et se retire du mois de son annulation.

/** Ce que l'assistant et les rapports lisent d'un paiement pour l'additionner. */
export const CHAMPS_RECETTE = {
  id: true,
  montant: true,
  typePaiement: true,
  saisiParNom: true,
  annulation: { select: { id: true } },
  annulePaiement: {
    select: { id: true, typePaiement: true, saisiParNom: true },
  },
} satisfies Prisma.PaiementSelect;

type Ligne = {
  id: string;
  montant: unknown;
  typePaiement: string;
  saisiParNom?: string | null;
  annulation?: { id: string } | null;
  annulePaiement?: {
    id: string;
    typePaiement: string;
    saisiParNom: string | null;
  } | null;
};
export type Recette<T extends Ligne = Ligne> = T & { retrait: boolean };

/**
 * Les paiements d'une période, sans ceux annulés entre-temps. Un paiement
 * d'avant annulé pendant la période revient en moins (`retrait`), sous le nom
 * et la sorte du paiement d'origine.
 */
export function recettes<T extends Ligne>(lignes: T[]): Array<Recette<T>> {
  const presents = new Set(lignes.map((ligne) => ligne.id));
  return lignes
    .filter((ligne) => {
      const pendant =
        ligne.typePaiement === 'ANNULATION'
          ? ligne.annulePaiement?.id
          : ligne.annulation?.id;
      return !pendant || !presents.has(pendant);
    })
    .map((ligne) =>
      ligne.typePaiement === 'ANNULATION'
        ? {
            ...ligne,
            typePaiement:
              ligne.annulePaiement?.typePaiement ?? ligne.typePaiement,
            saisiParNom: ligne.annulePaiement?.saisiParNom ?? ligne.saisiParNom,
            retrait: true,
          }
        : { ...ligne, retrait: false },
    );
}

/** Jour par jour ou mois par mois : la règle s'applique dans chaque groupe. */
export function recettesPar<T extends Ligne>(
  lignes: T[],
  cle: (ligne: T) => string,
): Array<Recette<T>> {
  const groupes = new Map<string, T[]>();
  for (const ligne of lignes) {
    const groupe = cle(ligne);
    groupes.set(groupe, [...(groupes.get(groupe) ?? []), ligne]);
  }
  return [...groupes.values()].flatMap((groupe) => recettes(groupe));
}
