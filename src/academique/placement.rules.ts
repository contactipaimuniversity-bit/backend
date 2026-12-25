// Choix de la classe d'un étudiant inscrit : le système la trouve lui-même,
// pour que personne n'ait à connaître la structure de l'école.

export type ClasseAChoisir = {
  id: string;
  nom: string;
  troncCommun: boolean;
  effectif: number;
  capacite: number | null;
  /** Matières enseignées : une classe sans matière n'a pas de cours. */
  cours: number;
};

export const estComplete = (
  classe: Pick<ClasseAChoisir, 'effectif' | 'capacite'>,
) => classe.capacite !== null && classe.effectif >= classe.capacite;

// Les classes possibles, la plus indiquée en premier. Une première année se fait
// souvent en tronc commun alors que les classes de filière existent déjà, vides :
// on suit donc l'école telle qu'elle vit. D'abord la famille de classes (tronc
// commun ou filière) où les cours ont lieu, puis celle où sont les étudiants ;
// dans la famille, le groupe le moins rempli. Une classe complète passe après.
export function classerClasses<T extends ClasseAChoisir>(classes: T[]): T[] {
  const famille = (troncCommun: boolean) => {
    const siennes = classes.filter(
      (classe) => classe.troncCommun === troncCommun,
    );
    return {
      enseigne: siennes.some((classe) => classe.cours > 0),
      effectif: siennes.reduce((total, classe) => total + classe.effectif, 0),
    };
  };
  const familles = { commun: famille(true), filiere: famille(false) };
  const de = (classe: T) =>
    classe.troncCommun ? familles.commun : familles.filiere;
  return [...classes].sort(
    (first, second) =>
      Number(estComplete(first)) - Number(estComplete(second)) ||
      Number(de(second).enseigne) - Number(de(first).enseigne) ||
      de(second).effectif - de(first).effectif ||
      Number(second.troncCommun) - Number(first.troncCommun) ||
      Number(second.cours > 0) - Number(first.cours > 0) ||
      first.effectif - second.effectif ||
      first.nom.localeCompare(second.nom, 'fr'),
  );
}

/** La classe conseillée : la première qui a encore de la place. */
export function classeConseillee<T extends ClasseAChoisir>(
  classes: T[],
): T | null {
  return classerClasses(classes).find((classe) => !estComplete(classe)) ?? null;
}
