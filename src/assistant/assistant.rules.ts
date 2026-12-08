import type { Acteur } from '../common/acteur';
import type { Question, Reponse } from './assistant.types';

// Règles de l'assistant, sans base de données : qui peut poser quelle
// question, et quelle question correspond à un texte libre.

// Une question s'ouvre avec un seul de ses droits ; l'administrateur les a tous.
export function peutPoser(
  acteur: Pick<Acteur, 'role' | 'permissions'>,
  question: Pick<Question, 'droits' | 'adminSeulement'>,
): boolean {
  if (acteur.role === 'admin') return true;
  if (question.adminSeulement) return false;
  return (
    question.droits.length === 0 ||
    question.droits.some((droit) => acteur.permissions.includes(droit))
  );
}

export function questionsVisibles<
  T extends Pick<Question, 'droits' | 'adminSeulement'>,
>(acteur: Pick<Acteur, 'role' | 'permissions'>, catalogue: T[]): T[] {
  return catalogue.filter((question) => peutPoser(acteur, question));
}

// Minuscules, sans accents ni ponctuation : « Échéance » et « echeance » se valent.
export function normaliser(texte: string): string {
  return texte
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’']/g, ' ')
    .replace(/[^a-z0-9%\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const MOTS_VIDES = new Set(
  'les des une un le la de du et ou a au aux en dans par pour sur avec sans que qui quoi quel quelle quels quelles est sont ont combien comment ce cet cette ces il elle ils elles on nous vous je j me mon ma mes son sa ses leur leurs y t faut faire fait encore deja pas ne plus tres tout tous toute toutes l d n s c qu'.split(
    ' ',
  ),
);

const mots = (texte: string) =>
  normaliser(texte)
    .split(' ')
    .filter((mot) => mot.length > 1 && !MOTS_VIDES.has(mot));

// Racine grossière : « inscrits », « inscription » et « inscrire » se rejoignent.
const racine = (mot: string) =>
  mot.slice(0, Math.max(4, Math.min(6, mot.length - 1)));

// Mots proches à une ou deux lettres près : « incriptions », « payement ».
export function ecart(a: string, b: string, maximum: number): number {
  if (Math.abs(a.length - b.length) > maximum) return maximum + 1;
  let precedente = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const courante = [i];
    let minimum = i;
    for (let j = 1; j <= b.length; j += 1) {
      const valeur = Math.min(
        precedente[j] + 1,
        courante[j - 1] + 1,
        precedente[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      courante.push(valeur);
      minimum = Math.min(minimum, valeur);
    }
    if (minimum > maximum) return maximum + 1;
    precedente = courante;
  }
  return precedente[b.length];
}
const tolerance = (mot: string) =>
  mot.length >= 8 ? 2 : mot.length >= 5 ? 1 : 0;

export type Trouvaille<T> = { question: T; score: number };

// Les questions les plus proches d'un texte libre, de la meilleure à la moins bonne.
export function rechercher<T extends Pick<Question, 'question' | 'motsCles'>>(
  texte: string,
  catalogue: T[],
  limite = 6,
): Array<Trouvaille<T>> {
  const demande = mots(texte);
  if (!demande.length) return [];
  const phrase = ` ${normaliser(texte)} `;
  return catalogue
    .map((question) => {
      const cles = question.motsCles.map(normaliser);
      const vocabulaire = new Set([
        ...mots(question.question),
        ...cles.flatMap((cle) => cle.split(' ')),
      ]);
      const racines = new Set([...vocabulaire].map(racine));
      let score = 0;
      for (const mot of demande) {
        if (vocabulaire.has(mot)) score += 2;
        else if (mot.length >= 4 && racines.has(racine(mot))) score += 1;
        else if (
          tolerance(mot) &&
          [...vocabulaire].some(
            (connu) => ecart(mot, connu, tolerance(mot)) <= tolerance(mot),
          )
        )
          score += 1;
      }
      // Une expression entière (« date limite », « mobile money ») compte davantage.
      for (const cle of cles)
        if (cle.includes(' ') && phrase.includes(` ${cle} `)) score += 3;
      return { question, score };
    })
    .filter((trouvaille) => trouvaille.score >= 2)
    .sort((premier, second) => second.score - premier.score)
    .slice(0, limite);
}

// Les nombres d'une réponse, tels qu'ils sont écrits (« 1 250 000 », « 12,5 »).
export function nombres(texte: string): string[] {
  const trouves: string[] = texte.match(/\d[\d\s]*(?:[.,]\d+)?/g) ?? [];
  return trouves
    .map((nombre) => nombre.replace(/\s/g, '').replace('.', ','))
    .filter(Boolean);
}

// Une reformulation n'est gardée que si elle reprend tous les chiffres de la
// réponse calculée par le serveur, sans en ajouter d'autres.
export function reformulationFidele(
  reponse: Reponse,
  reformulation: string,
): boolean {
  const attendus = nombres(
    [
      reponse.texte,
      ...(reponse.chiffres ?? []).map((chiffre) => chiffre.valeur),
    ].join(' '),
  );
  const ecrits = nombres(reformulation);
  const permis = new Set(attendus);
  return (
    nombres(reponse.texte).every((nombre) => ecrits.includes(nombre)) &&
    ecrits.every((nombre) => permis.has(nombre))
  );
}
