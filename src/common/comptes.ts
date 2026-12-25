import { PrismaService } from '../prisma/prisma.service';
import { Acteur } from './acteur';

// Les noms des comptes qui ont un droit, pour dire à qui s'adresser : d'abord
// ceux dont c'est le rôle, les administrateurs ensuite.
export async function nomsDeCeuxQui(
  prisma: PrismaService,
  garder: (compte: Acteur) => boolean,
): Promise<string[]> {
  const comptes = await prisma.utilisateur.findMany({
    select: {
      id: true,
      nom: true,
      prenom: true,
      role: true,
      permissions: true,
    },
    orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
  });
  return comptes
    .filter(garder)
    .sort((a, b) => Number(a.role === 'admin') - Number(b.role === 'admin'))
    .map((compte) => [compte.prenom, compte.nom].filter(Boolean).join(' '));
}
