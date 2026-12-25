import type { Prisma } from '../../generated/prisma/client';

/** Une pièce ou une fourniture pas encore apportée ; les frais se suivent à part. */
export const PIECE_MANQUANTE = {
  statut: { in: ['ATTENDU', 'MANQUANT'] },
  elementRequis: { categorie: { not: 'FRAIS' } },
} satisfies Prisma.ElementDossierWhereInput;

/** Une demande encore suivie : ni refusée, ni déjà devenue une inscription. */
export const DEMANDE_INCOMPLETE = {
  statut: { not: 'REFUSEE' },
  inscriptions: { none: {} },
  elementsDossier: { some: PIECE_MANQUANTE },
} satisfies Prisma.DemandeBourseWhereInput;

/** Un étudiant de cette année, encore à l'école, à qui il manque une pièce. */
export const inscriptionIncomplete = (annee: string | null) =>
  ({
    statut: { not: 'ABANDONNEE' },
    ...(annee ? { anneeScolaire: annee } : {}),
    elementsDossier: { some: PIECE_MANQUANTE },
  }) satisfies Prisma.InscriptionWhereInput;
