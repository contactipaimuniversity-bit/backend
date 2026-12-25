import type { Prisma } from '../../generated/prisma/client';
import {
  meilleureRecherche,
  personnesNotees,
  rechercheNotee,
} from '../common/recherche';
import type { PrismaService } from '../prisma/prisma.service';

// Les paiements dont le reçu ou la personne correspond à la saisie, même mal
// écrite. Un numéro de reçu ne ramène pas en plus des noms qui lui ressemblent.
export async function paiementsCorrespondants(
  prisma: PrismaService,
  requete: string,
): Promise<Prisma.PaiementWhereInput> {
  const recus = /\d/.test(requete)
    ? rechercheNotee(
        (
          await prisma.paiement.findMany({
            where: { numeroRecu: { not: null } },
            select: { id: true, numeroRecu: true },
            orderBy: { datePaiement: 'desc' },
          })
        ).map(({ id, numeroRecu }) => ({ id, textes: [numeroRecu] })),
        requete,
      )
    : { niveau: 0, ids: [] };
  const [numeros, personnes] = meilleureRecherche(
    recus,
    await personnesNotees(prisma, requete),
  );
  return {
    OR: [
      { id: { in: numeros } },
      { demandeBourse: { personneId: { in: personnes } } },
      { inscription: { personneId: { in: personnes } } },
    ],
  };
}
