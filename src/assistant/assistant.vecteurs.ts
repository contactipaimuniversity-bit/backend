import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { existsSync, readFileSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { gunzipSync } from 'zlib';
import type { InferenceSession } from 'onnxruntime-node';
import { CATALOGUE } from './catalogue';
import {
  encoder,
  lireVocabulaire,
  type Vocabulaire,
} from './assistant.tokenizer';
import type { Question } from './assistant.types';

// Recherche par le sens, sans service payant : un petit modèle d'embeddings
// (multilingual-e5-small, allégé pour le français, voir modeles/assistant)
// tourne sur le serveur. Chaque question du catalogue devient un vecteur au
// démarrage ; une demande est rapprochée des questions au sens le plus proche,
// même mal orthographiée (« en caisser », « payement », « boursié »).
// Environ 110 Mo de mémoire et 15 ms par demande, sur un seul cœur.
// ASSISTANT_VECTEURS=off le désactive (la recherche par mots reste).

export type Proche = { question: Question; score: number };

function dossierModele(): string | null {
  const candidats = [
    join(process.cwd(), 'modeles', 'assistant'),
    join(__dirname, '..', '..', 'modeles', 'assistant'),
    join(__dirname, '..', '..', '..', 'modeles', 'assistant'),
  ];
  return (
    candidats.find((dossier) => existsSync(join(dossier, 'vocab.txt'))) ?? null
  );
}

@Injectable()
export class RechercheVecteurs implements OnApplicationBootstrap {
  private readonly logger = new Logger('Assistant');
  private session: InferenceSession | null = null;
  private ort: typeof import('onnxruntime-node') | null = null;
  private vocabulaire: Vocabulaire | null = null;
  private vecteurs = new Map<string, Float32Array>();
  private chargement: Promise<void> | null = null;

  get pret() {
    return this.vecteurs.size === CATALOGUE.length;
  }

  onApplicationBootstrap() {
    if (process.env.ASSISTANT_VECTEURS === 'off') return;
    if (process.env.NODE_ENV === 'test') return;
    // Après le démarrage, pour ne pas le retarder.
    setTimeout(() => void this.preparer(), 2000).unref();
  }

  preparer(): Promise<void> {
    this.chargement ??= this.charger().catch((erreur: unknown) => {
      this.logger.warn(
        `Recherche par le sens indisponible : ${erreur instanceof Error ? erreur.message : String(erreur)}`,
      );
      this.session = null;
    });
    return this.chargement;
  }

  private async charger() {
    const debut = Date.now();
    const dossier = dossierModele();
    if (!dossier) throw new Error('dossier modeles/assistant introuvable');
    this.vocabulaire = lireVocabulaire(
      readFileSync(join(dossier, 'vocab.txt'), 'utf8'),
    );
    // Le modèle est livré compressé ; décompressé une fois dans le dossier temporaire.
    const archive = join(dossier, 'modele.onnx.gz');
    const fichier = join(
      tmpdir(),
      `ipaim-assistant-${statSync(archive).size}.onnx`,
    );
    if (!existsSync(fichier))
      writeFileSync(fichier, gunzipSync(readFileSync(archive)));
    // Chargé seulement ici : sans modèle (ou désactivé), rien n'est lu.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    this.ort = require('onnxruntime-node') as typeof import('onnxruntime-node');
    this.session = await this.ort.InferenceSession.create(fichier, {
      enableCpuMemArena: false,
      enableMemPattern: false,
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
    });
    for (const question of CATALOGUE) {
      const texte = `${question.question} ${question.motsCles.join(', ')}`;
      this.vecteurs.set(question.id, await this.vecteur(texte));
    }
    this.logger.log(
      `Recherche par le sens prête : ${CATALOGUE.length} questions en ${Math.round((Date.now() - debut) / 1000)} s.`,
    );
  }

  private async vecteur(texte: string): Promise<Float32Array> {
    const ort = this.ort!;
    const ids = encoder(this.vocabulaire!, `query: ${texte}`);
    const n = ids.length;
    const tenseur = (valeurs: number[]) =>
      new ort.Tensor('int64', BigInt64Array.from(valeurs, BigInt), [1, n]);
    const sortie = await this.session!.run({
      input_ids: tenseur(ids),
      attention_mask: tenseur(ids.map(() => 1)),
      token_type_ids: tenseur(ids.map(() => 0)),
    });
    const etats = sortie.last_hidden_state.data as Float32Array;
    // Moyenne des jetons, puis longueur 1 : le produit scalaire est le cosinus.
    const dimension = etats.length / n;
    const moyenne = new Float32Array(dimension);
    for (let i = 0; i < n; i += 1)
      for (let k = 0; k < dimension; k += 1)
        moyenne[k] += etats[i * dimension + k] / n;
    const norme = Math.hypot(...moyenne) || 1;
    return moyenne.map((valeur) => valeur / norme);
  }

  /** Les questions au sens le plus proche, de la meilleure à la moins bonne ; null si pas prêt. */
  async proches(
    texte: string,
    questions: Question[],
    limite = 6,
  ): Promise<Proche[] | null> {
    if (!this.pret || !this.session) return null;
    try {
      const demande = await this.vecteur(texte);
      return questions
        .map((question) => {
          const vecteur = this.vecteurs.get(question.id);
          let score = 0;
          if (vecteur)
            for (let k = 0; k < vecteur.length; k += 1)
              score += vecteur[k] * demande[k];
          return { question, score };
        })
        .sort((premier, second) => second.score - premier.score)
        .slice(0, limite);
    } catch (erreur) {
      this.logger.warn(
        `Recherche par le sens en échec : ${erreur instanceof Error ? erreur.message : String(erreur)}`,
      );
      return null;
    }
  }
}
