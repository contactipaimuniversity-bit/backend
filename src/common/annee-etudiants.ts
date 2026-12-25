import type { PrismaService } from '../prisma/prisma.service';

type AnneeOuverte = { statut: string; dateDebut: Date; dateFin: Date };

/** L'année proposée d'abord, la même sur tous les écrans : celle d'aujourd'hui, sinon la dernière ouverte. */
export const anneeDuJour = <T extends AnneeOuverte>(
  annees: readonly T[],
  jour = new Date(),
): T | undefined =>
  annees.find(
    ({ statut, dateDebut, dateFin }) =>
      statut !== 'CLOTUREE' && dateDebut <= jour && jour <= dateFin,
  ) ??
  annees.find(({ statut }) => statut === 'EN_COURS') ??
  annees[0];

/**
 * L'année scolaire que montre la liste des étudiants : celle d'aujourd'hui, ou
 * la dernière où quelqu'un s'est inscrit.
 */
export async function anneeDesEtudiants(
  prisma: Pick<PrismaService, 'anneeAcademique' | 'inscription'>,
): Promise<string | null> {
  const maintenant = new Date();
  const [enCours, inscrites] = await Promise.all([
    prisma.anneeAcademique.findMany({
      where: {
        statut: { not: 'CLOTUREE' },
        dateDebut: { lte: maintenant },
        dateFin: { gte: maintenant },
      },
      select: { libelle: true },
      orderBy: { dateDebut: 'desc' },
    }),
    prisma.inscription.findMany({
      distinct: ['anneeScolaire'],
      select: { anneeScolaire: true },
      orderBy: { anneeScolaire: 'desc' },
    }),
  ]);
  const annees = inscrites.map((item) => item.anneeScolaire);
  return (
    enCours.find(({ libelle }) => annees.includes(libelle))?.libelle ??
    annees[0] ??
    null
  );
}
