import type { AccessPermission } from '../auth/access-control';
import type { Acteur } from '../common/acteur';
import type { FinancesService } from '../depenses/finances.service';
import type { lireSituationsScolarite } from '../frais-scolarite/frais-scolarite.situation';
import type { PrismaService } from '../prisma/prisma.service';
import type { SuiviFinancesService } from '../rapports/suivi-finances.service';
import type { Ecran } from './ecrans';

// Les domaines du catalogue, dans l'ordre où l'écran les présente.
export const DOMAINES = [
  "L'école en bref",
  'Candidats',
  'Bourses',
  'Étudiants',
  'Paiements',
  'Mois à payer',
  'Dépenses',
  'Comptabilité',
  'Classes et cours',
  'Notes et résultats',
  'Emploi du temps et présences',
  'Personnel',
  'Paie',
] as const;
export type Domaine = (typeof DOMAINES)[number];

// Ce que couvre chaque domaine, pour que le modèle sache où chercher.
export const DESCRIPTIONS_DOMAINES: Record<Domaine, string> = {
  "L'école en bref":
    "vue d'ensemble : tableau de bord, chiffres clés du jour ou du mois, activité des utilisateurs, alertes",
  Candidats:
    'prospects (personnes intéressées), relances, sources de connaissance, dossiers déposés, futurs étudiants',
  Bourses:
    'demandes de bourse, entretiens, décisions, types de bourse, frais de dépôt, échéances des boursiers',
  Étudiants:
    "étudiants inscrits : effectifs par niveau, filière, classe, mode (bourse ou direct), sexe, dossiers et pièces, matricules, cartes d'étudiant",
  Paiements:
    "encaissements, reçus, frais d'inscription payés, modes de paiement, remises d'argent à valider, annulations, remboursements, paiements d'un étudiant",
  'Mois à payer':
    'mensualités de scolarité, mois payés ou en retard, reste à payer, tarifs, frais annexes (polo, badge), exceptions et réductions',
  Dépenses:
    'dépenses, demandes et validations de dépense, décaissements, fournisseurs, catégories, budget et lignes budgétaires',
  Comptabilité:
    'écritures comptables, journal, comptes, trésorerie, caisse et banque, soldes, exercice',
  'Classes et cours':
    'années académiques, classes, filières, pôles, niveaux, matières, unités d’enseignement, cours et enseignants affectés, salles',
  'Notes et résultats':
    'évaluations, notes, moyennes, délibérations, résultats, admis et ajournés, crédits validés',
  'Emploi du temps et présences':
    'emploi du temps, créneaux, séances de cours, absences et retards des étudiants, absences des enseignants',
  Personnel:
    'personnel, employés, contrats, congés, absences et pointage du personnel, candidatures, évaluations du personnel',
  Paie: 'périodes de paie, bulletins, salaires, rubriques, masse salariale, retenues',
};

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
// Une personne à toucher quand plusieurs portent le même nom.
export type Choisir = { valeur: string; libelle: string; detail: string };
export type Reponse = {
  texte: string;
  chiffres?: Chiffre[];
  liste?: Liste;
  // Une liste vide : personne ne porte ce nom, il faut le redemander.
  choix?: Choisir[];
};

export type Etudes = {
  libelle: string;
  niveaux: string[];
  filiereIds: string[];
};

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
  // Période citée dans la demande (« hier », « en mars »…), à l'heure de
  // Brazzaville ; null : la question prend sa période par défaut.
  periode: { gte: Date; lt: Date; libelle: string } | null;
  // Niveau ou filière cités dans la demande (« en GL L1 ») ; null : toute l'école.
  etudes: Etudes | null;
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
  // « Mes congés », « mes cours » : proposée seulement à qui elle peut répondre.
  pour?: 'employe' | 'professeur';
  parametre?: { type: TypeParametre; libelle: string; facultatif?: boolean };
  // La question accepte une période citée dans la demande.
  periode?: boolean;
  // Elle peut répondre pour un niveau ou une filière seulement.
  etudes?: boolean;
  // Les questions qui citent les noms derrière ce chiffre : « cite-les » y mène.
  details?: string[];
  // L'écran où retrouver le détail.
  ecran?: Ecran;
  repondre: (contexte: Contexte) => Promise<Reponse>;
};
