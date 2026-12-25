export class MotifSuppressionDto {
  motif!: string;
  // Une inscription faite par erreur quitte sa classe avant d'être supprimée.
  sortirDeClasse?: boolean;
}
