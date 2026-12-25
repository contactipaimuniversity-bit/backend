// Chaque document qui s'imprime, avec le nom que l'écran « Documents imprimés » lui donne.
export const NOMS_DOCUMENT = {
  RECU_PAIEMENT: 'Reçu de paiement',
  RECU_REMBOURSEMENT: "Reçu d'argent rendu",
  CERTIFICAT_BOURSE: 'Certificat de bourse',
  CERTIFICAT_INSCRIPTION: "Certificat d'inscription",
  CERTIFICAT_SCOLARITE: 'Certificat de scolarité',
  ATTESTATION_REUSSITE: 'Attestation de réussite',
  DIPLOME: 'Diplôme',
  BULLETIN_NOTES: 'Bulletin de notes',
  RELEVE_NOTES: 'Relevé de notes',
  PV_DELIBERATION: 'Décisions du jury',
  FICHE_ANONYMAT: "Codes d'un examen sans nom",
  CARTE_ETUDIANT: "Carte d'étudiant",
  CARTE_EMPLOYE: "Carte d'employé",
  ACCES_ETUDIANT: "Code d'accès d'un étudiant",
  LISTE_INSCRITS: "Liste d'étudiants",
  LISTE_BOURSIERS: 'Liste des boursiers',
  LISTE_DEMANDES_BOURSE: 'Liste des demandes de bourse',
  BULLETIN_PAIE: 'Bulletin de paie',
  BON_COMMANDE: 'Bon de commande',
  RAPPORT_ACTIVITE: 'Rapport',
};
export type TypeDocument = keyof typeof NOMS_DOCUMENT;
export const TYPES_DOCUMENT = Object.keys(NOMS_DOCUMENT) as TypeDocument[];
