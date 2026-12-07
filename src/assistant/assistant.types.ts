import type { AccessPermission } from '../auth/access-control';
import type { Acteur } from '../common/acteur';
import type { FinancesService } from '../depenses/finances.service';
import type { lireSituationsScolarite } from '../frais-scolarite/frais-scolarite.situation';
import type { PrismaService } from '../prisma/prisma.service';
import type { SuiviFinancesService } from '../rapports/suivi-finances.service';

// Les domaines du catalogue, dans l'ordre où l'écran les présente.
export const DOMAINES = [
  'Pilotage',
  'Admissions',
  'Bourses',
  'Inscriptions',
  'Caisse et paiements',
  'Scolarité',
  'Dépenses et budget',
  'Comptabilité',
  'Académique',
  'Notes et délibérations',
  'Assiduité et emploi du temps',
  'Ressources humaines',
  'Paie',
] as const;
export type Domaine = (typeof DOMAINES)[number];

// Ce que l'utilisateur précise quand la question le demande : une classe, un
// mois de scolarité, ou un nom (étudiant, employé) à chercher.
export type TypeParametre = 'classe' | 'mois' | 'filiere' | 'nom';

export type Chiffre = { libelle: string; valeur: string };
export type Liste = {
  colonnes: string[];
  lignes: string[][];
  // Lignes non affichées, au-delà de la limite.
  autres?: number;
};
export type Reponse = { texte: string; chiffres?: Chiffre[]; liste?: Liste };

export type Contexte = {
  prisma: PrismaService;
  acteur: Acteur;
  maintenant: Date;
  // Valeur choisie pour le paramètre de la question (identifiant ou texte).
  parametre: string | null;
  // Enseignant sans rôle de scolarité : il ne voit que ses propres cours.
  enseignantId: string | null;
  // Dossier du personnel relié au compte connecté, s'il y en a un.
  employeId: string | null;
  situations: () => ReturnType<typeof lireSituationsScolarite>;
  suivi: SuiviFinancesService;
  finances: FinancesService;
};

export type Question = {
  id: string;
  domaine: Domaine;
  question: string;
  // Mots qui aident la recherche à trouver la question.
  motsCles: string[];
  // Un seul de ces droits suffit. Vide : ouverte à tout utilisateur connecté.
  droits: AccessPermission[];
  // Réservée aux administrateurs (corbeille, sauvegardes...).
  adminSeulement?: boolean;
  parametre?: { type: TypeParametre; libelle: string; facultatif?: boolean };
  // L'écran où retrouver le détail, avec les droits qui l'ouvrent.
  ecran?: { libelle: string; chemin: string };
  repondre: (contexte: Contexte) => Promise<Reponse>;
};
