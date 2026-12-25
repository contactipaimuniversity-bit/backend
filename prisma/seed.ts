import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaPg } from '@prisma/adapter-pg';
import { $Enums, PrismaClient } from '../generated/prisma/client';

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('DATABASE_URL est obligatoire pour le seed');
}

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

async function main() {
  const email = (process.env.ADMIN_EMAIL || 'admin@ipaim.local').toLowerCase();
  const password = process.env.ADMIN_PASSWORD || 'Admin123!';

  await prisma.utilisateur.upsert({
    where: { email },
    update: { role: 'admin' },
    create: {
      nom: 'Administrateur',
      email,
      motDePasse: await bcrypt.hash(password, 12),
      role: 'admin',
    },
  });

  const catalog = [
    {
      nom: 'Frais de dépôt de dossier',
      categorie: $Enums.CategorieElement.FRAIS,
      contexte: $Enums.ContexteElement.BOURSE,
      niveauApplicable: $Enums.NiveauApplicable.TOUS,
      montantAttendu: '10000.00',
    },
    {
      nom: "Copie de l'acte de naissance",
      categorie: $Enums.CategorieElement.DOCUMENT,
      contexte: $Enums.ContexteElement.BOURSE,
      niveauApplicable: $Enums.NiveauApplicable.TOUS,
      montantAttendu: null,
    },
    {
      nom: "Copie de la pièce d'identité",
      categorie: $Enums.CategorieElement.DOCUMENT,
      contexte: $Enums.ContexteElement.BOURSE,
      niveauApplicable: $Enums.NiveauApplicable.TOUS,
      montantAttendu: null,
    },
    {
      nom: 'Dernier relevé de notes',
      categorie: $Enums.CategorieElement.DOCUMENT,
      contexte: $Enums.ContexteElement.BOURSE,
      niveauApplicable: $Enums.NiveauApplicable.TOUS,
      montantAttendu: null,
    },
    {
      nom: "Photo d'identité",
      categorie: $Enums.CategorieElement.DOCUMENT,
      contexte: $Enums.ContexteElement.BOURSE,
      niveauApplicable: $Enums.NiveauApplicable.TOUS,
      montantAttendu: null,
    },
    {
      nom: "Frais d'inscription L1",
      categorie: $Enums.CategorieElement.FRAIS,
      contexte: $Enums.ContexteElement.INSCRIPTION_DIRECTE,
      niveauApplicable: $Enums.NiveauApplicable.PREMIERE_ANNEE,
      montantAttendu: '30000.00',
    },
    {
      nom: "Frais d'inscription L2",
      categorie: $Enums.CategorieElement.FRAIS,
      contexte: $Enums.ContexteElement.INSCRIPTION_DIRECTE,
      niveauApplicable: $Enums.NiveauApplicable.DEUXIEME_ANNEE,
      montantAttendu: '35000.00',
    },
    {
      nom: 'Paquet de feuilles rames',
      categorie: $Enums.CategorieElement.FOURNITURE,
      contexte: $Enums.ContexteElement.INSCRIPTION_DIRECTE,
      niveauApplicable: $Enums.NiveauApplicable.TOUS,
      montantAttendu: null,
    },
    {
      nom: 'Paquet de marqueurs',
      categorie: $Enums.CategorieElement.FOURNITURE,
      contexte: $Enums.ContexteElement.INSCRIPTION_DIRECTE,
      niveauApplicable: $Enums.NiveauApplicable.TOUS,
      montantAttendu: null,
    },
    {
      nom: 'Chemise cartonnée',
      categorie: $Enums.CategorieElement.FOURNITURE,
      contexte: $Enums.ContexteElement.INSCRIPTION_DIRECTE,
      niveauApplicable: $Enums.NiveauApplicable.TOUS,
      montantAttendu: null,
    },
    {
      nom: 'Enveloppe kaki',
      categorie: $Enums.CategorieElement.FOURNITURE,
      contexte: $Enums.ContexteElement.INSCRIPTION_DIRECTE,
      niveauApplicable: $Enums.NiveauApplicable.TOUS,
      montantAttendu: null,
    },
  ];

  // Les premières installations ont reçu ces noms sans leurs accents.
  const sansAccents = (nom: string) =>
    nom.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  for (const item of catalog) {
    const isLevelRegistrationFee =
      item.categorie === $Enums.CategorieElement.FRAIS &&
      item.contexte === $Enums.ContexteElement.INSCRIPTION_DIRECTE &&
      (item.niveauApplicable === $Enums.NiveauApplicable.PREMIERE_ANNEE ||
        item.niveauApplicable === $Enums.NiveauApplicable.DEUXIEME_ANNEE);
    const existing = await prisma.elementRequis.findFirst({
      where: isLevelRegistrationFee
        ? {
            categorie: item.categorie,
            contexte: item.contexte,
            niveauApplicable: item.niveauApplicable,
          }
        : {
            nom: { in: [item.nom, sansAccents(item.nom)] },
            contexte: item.contexte,
          },
      select: { id: true },
    });
    if (!existing) {
      await prisma.elementRequis.create({ data: item });
    } else if (!isLevelRegistrationFee) {
      await prisma.elementRequis.update({
        where: { id: existing.id },
        data: item,
      });
    }
  }

  console.log(`Administrateur initialise: ${email}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
