export class UpdateInscriptionDto {
  anneeScolaire?: string;
  niveau?: string;
  filiere?: string;
  filiereId?: string;
  viaBourse?: boolean;
  demandeBourseId?: string | null;
  statut?: string;
  confirmerDemandeEnCours?: boolean;
  // Un étudiant déjà en classe rejoint celle qui convient à la correction.
  reclasser?: boolean;
}
