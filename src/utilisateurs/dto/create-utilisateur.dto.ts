export class CreateUtilisateurDto {
  nom!: string;
  prenom?: string | null;
  email!: string;
  motDePasse!: string;
  role?: string;
  posteId?: string | null;
  /** La fiche du personnel à relier au compte, quand la personne en a une. */
  employeId?: string | null;
  permissions?: string[];
}
