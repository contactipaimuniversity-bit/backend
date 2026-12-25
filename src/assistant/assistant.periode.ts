import type { Periode } from './assistant.modele';
import { normaliser } from './assistant.rules';

// La période citée dans une demande, lue sans modèle de langage :
// « en novembre », « novembre 2026 », « hier », « la semaine dernière »,
// « ce mois-ci », « le mois dernier », « les 10 derniers jours ».

const MOIS = [
  ['janvier', 'janv'],
  ['fevrier', 'fevr', 'fev'],
  ['mars'],
  ['avril', 'avr'],
  ['mai'],
  ['juin'],
  ['juillet', 'juil'],
  ['aout'],
  ['septembre'], // pas « sept » : « les sept derniers jours »
  ['octobre', 'oct'],
  ['novembre', 'nov'],
  ['decembre', 'dec'],
];
const NOMS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];

const jour = (date: Date) =>
  `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
const decaler = (date: Date, jours: number) =>
  new Date(date.getTime() + jours * 86_400_000);
const finDuMois = (annee: number, mois: number) =>
  new Date(Date.UTC(annee, mois + 1, 0));

/** aujourdhui : « AAAA-MM-JJ » (jour local). */
export function lirePeriodeTexte(
  texte: string,
  aujourdhui: string,
): Periode | null {
  const phrase = ` ${normaliser(texte)} `;
  const [a, m, j] = aujourdhui.split('-').map(Number);
  const ce = new Date(Date.UTC(a, m - 1, j));

  if (/ (aujourd ?hui|aujourdui|ce jour) /.test(phrase))
    return { du: aujourdhui, au: aujourdhui, libelle: "aujourd'hui" };
  if (/ hier /.test(phrase)) {
    const hier = jour(decaler(ce, -1));
    return { du: hier, au: hier, libelle: 'hier' };
  }
  const derniers = phrase.match(/ (\d{1,3}) derniers jours /);
  if (derniers) {
    const n = Math.min(Number(derniers[1]), 366);
    return {
      du: jour(decaler(ce, -(n - 1))),
      au: aujourdhui,
      libelle: `les ${n} derniers jours`,
    };
  }
  // Semaine du lundi au dimanche.
  const lundi = decaler(ce, -((ce.getUTCDay() + 6) % 7));
  if (/ semaine (derniere|passee) | derniere semaine /.test(phrase))
    return {
      du: jour(decaler(lundi, -7)),
      au: jour(decaler(lundi, -1)),
      libelle: 'la semaine dernière',
    };
  if (/ (cette|la) semaine /.test(phrase) && !/ prochaine /.test(phrase))
    return { du: jour(lundi), au: aujourdhui, libelle: 'cette semaine' };
  if (/ mois (dernier|passe) | dernier mois /.test(phrase)) {
    const annee = m === 1 ? a - 1 : a;
    const mois = m === 1 ? 11 : m - 2;
    return {
      du: jour(new Date(Date.UTC(annee, mois, 1))),
      au: jour(finDuMois(annee, mois)),
      libelle: `en ${NOMS[mois]} ${annee}`,
    };
  }

  // Un nom de mois, avec ou sans année : sans année, le plus récent passé.
  for (let mois = 0; mois < 12; mois += 1) {
    const motif = new RegExp(` (${MOIS[mois].join('|')})\\.?( (20\\d\\d))? `);
    const trouve = phrase.match(motif);
    if (!trouve) continue;
    // « mai » est aussi un mot courant : seulement précédé de « en », « de », « le mois de »...
    if (mois === 4 && !/ (en|de|d|mois|du|au) mai /.test(phrase)) continue;
    const annee = trouve[3] ? Number(trouve[3]) : mois + 1 > m ? a - 1 : a;
    const fin = finDuMois(annee, mois);
    const au = jour(fin) > aujourdhui ? aujourdhui : jour(fin);
    const du = jour(new Date(Date.UTC(annee, mois, 1)));
    if (du > aujourdhui) return null;
    // « Depuis octobre » va jusqu'à aujourd'hui.
    if (phrase.slice(0, trouve.index).endsWith(' depuis'))
      return {
        du,
        au: aujourdhui,
        libelle: `depuis ${NOMS[mois]} ${annee}`,
      };
    return { du, au, libelle: `en ${NOMS[mois]} ${annee}` };
  }

  if (/ (ce|du|le) mois( ci)? /.test(phrase))
    return {
      du: jour(new Date(Date.UTC(a, m - 1, 1))),
      au: aujourdhui,
      libelle: 'ce mois-ci',
    };
  // « En 2026 » ; « 2026-2027 » est une année scolaire, pas une année civile.
  const an = Number(/ (?:en|annee) (20\d\d) (?!20\d\d )/.exec(phrase)?.[1]);
  if (an && an <= a)
    return {
      du: `${an}-01-01`,
      au: an === a ? aujourdhui : `${an}-12-31`,
      libelle: `en ${an}`,
    };
  return null;
}
