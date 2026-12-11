// Découpage d'un texte en morceaux de mots (SentencePiece, modèle Unigram) pour
// le modèle d'embeddings de l'assistant. Même résultat que le tokenizer
// d'origine de multilingual-e5-small sur du français, pour une fraction de sa
// mémoire : le vocabulaire tient dans une simple table « morceau → id, score ».

const DEBUT = 0; // <s>
const FIN = 2; // </s>
const INCONNU = 3; // <unk>
const ESPACE = '▁';

export type Vocabulaire = {
  morceaux: Map<string, { id: number; score: number }>;
  longueurMax: number;
  scoreInconnu: number;
};

// vocab.txt : une ligne par id, « score<TAB>morceau ».
export function lireVocabulaire(contenu: string): Vocabulaire {
  const morceaux = new Map<string, { id: number; score: number }>();
  let longueurMax = 0;
  let scoreMin = 0;
  contenu.split(/\r?\n/).forEach((ligne, id) => {
    const tab = ligne.indexOf('\t');
    if (tab < 0) return;
    const score = Number(ligne.slice(0, tab));
    const morceau = ligne.slice(tab + 1);
    // Les jetons spéciaux (<s>, <pad>, </s>, <unk>) ne se lisent jamais dans un texte.
    if (id > INCONNU && !morceaux.has(morceau))
      morceaux.set(morceau, { id, score });
    longueurMax = Math.max(longueurMax, morceau.length);
    scoreMin = Math.min(scoreMin, score);
  });
  return { morceaux, longueurMax, scoreInconnu: scoreMin - 10 };
}

// Le meilleur découpage d'un mot (algorithme de Viterbi sur les scores).
function decouperMot(vocabulaire: Vocabulaire, mot: string): number[] {
  const n = mot.length;
  const meilleur = new Float64Array(n + 1).fill(-Infinity);
  const depuis = new Int32Array(n + 1);
  const quel = new Int32Array(n + 1);
  meilleur[0] = 0;
  for (let i = 0; i < n; i += 1) {
    if (meilleur[i] === -Infinity) continue;
    let unCaractere = false;
    for (let l = 1; l <= vocabulaire.longueurMax && i + l <= n; l += 1) {
      const morceau = vocabulaire.morceaux.get(mot.slice(i, i + l));
      if (!morceau) continue;
      if (l === 1) unCaractere = true;
      const score = meilleur[i] + morceau.score;
      if (score > meilleur[i + l]) {
        meilleur[i + l] = score;
        depuis[i + l] = i;
        quel[i + l] = morceau.id;
      }
    }
    // Caractère absent du vocabulaire : un jeton « inconnu ».
    if (!unCaractere) {
      const score = meilleur[i] + vocabulaire.scoreInconnu;
      if (score > meilleur[i + 1]) {
        meilleur[i + 1] = score;
        depuis[i + 1] = i;
        quel[i + 1] = INCONNU;
      }
    }
  }
  const ids: number[] = [];
  for (let k = n; k > 0; k = depuis[k]) ids.push(quel[k]);
  return ids.reverse();
}

export function encoder(
  vocabulaire: Vocabulaire,
  texte: string,
  maximum = 128,
): number[] {
  const normalise = texte.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const ids = [DEBUT];
  for (const mot of normalise.split(' ')) {
    if (!mot) continue;
    for (const id of decouperMot(vocabulaire, ESPACE + mot))
      // Plusieurs inconnus à la suite n'en font qu'un.
      if (!(id === INCONNU && ids[ids.length - 1] === INCONNU)) ids.push(id);
  }
  return [...ids.slice(0, maximum - 1), FIN];
}
