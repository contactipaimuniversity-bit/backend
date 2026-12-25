export class SearchAuditDto {
  q?: string;
  utilisateurId?: string;
  ressource?: string;
  // Un sujet du menu : « Paiements », « Cours et notes »…
  rubrique?: string;
  // Laisse de côté les simples connexions.
  sansConnexions?: string;
  methode?: string;
  entiteId?: string;
  resultat?: string;
  dateDebut?: string;
  dateFin?: string;
  page?: string;
  limit?: string;
  // Flux : types voulus (action, echec, navigation, clic), curseur et écran.
  types?: string;
  avant?: string;
  page_?: string;
}
