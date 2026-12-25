import { BadRequestException } from '@nestjs/common';

// Dates du journal et du suivi mensuel : sans base de données, donc testables seules.

// Brazzaville est à UTC+1 toute l'année.
const DECALAGE_MS = 60 * 60 * 1000;
const JOUR_MS = 24 * DECALAGE_MS;

export const jourLocal = (date: Date) =>
  new Date(date.getTime() + DECALAGE_MS).toISOString().slice(0, 10);

function debutDuJour(value: string | undefined, libelle: string) {
  const date = new Date(`${value ?? ''}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    throw new BadRequestException(
      `${libelle} n'est pas bonne : choisissez-la de nouveau`,
    );
  return date.getTime() - DECALAGE_MS;
}

// Du début du premier jour à la fin du dernier, heure de Brazzaville.
export function bornesLocales(debut?: string, fin?: string) {
  const premier = debut ?? jourLocal(new Date());
  const gte = debutDuJour(premier, 'La date de début');
  const lt = debutDuJour(fin ?? premier, 'La date de fin') + JOUR_MS;
  if (lt <= gte)
    throw new BadRequestException(
      'La date de fin doit être après la date de début',
    );
  return { gte: new Date(gte), lt: new Date(lt) };
}

const moisSuivant = (mois: string) => {
  const [annee, numero] = mois.split('-').map(Number);
  return numero === 12
    ? `${annee + 1}-01`
    : `${annee}-${String(numero + 1).padStart(2, '0')}`;
};

/** Les douze mois qui finissent avec le jour donné : « 2026-01 » … « 2026-12 ». */
export function douzeMois(fin: string) {
  const [annee, mois] = fin.split('-').map(Number);
  const cle = (recul: number) =>
    new Date(Date.UTC(annee, mois - 1 - recul, 1)).toISOString().slice(0, 7);
  return {
    liste: Array.from({ length: 12 }, (_, rang) => cle(11 - rang)),
    debut: new Date(debutDuJour(`${cle(11)}-01`, 'La date de début')),
    fin: new Date(debutDuJour(`${cle(-1)}-01`, 'La date de fin')),
  };
}

// Le mois de scolarité à suivre aujourd'hui : celui dont la date limite tombe ce
// mois-ci, ou le mois prochain à partir du 25 ; à défaut, la prochaine date limite.
const JOUR_ALERTE = 25;
export function moisASuivre<T extends { dateLimite: Date }>(
  calendrier: T[],
  maintenant: Date,
): T | undefined {
  const jour = jourLocal(maintenant);
  const courant = jour.slice(0, 7);
  const vise =
    Number(jour.slice(8)) >= JOUR_ALERTE ? moisSuivant(courant) : courant;
  return (
    calendrier.find((item) => jourLocal(item.dateLimite).startsWith(vise)) ??
    calendrier.find((item) => item.dateLimite > maintenant) ??
    calendrier.at(-1)
  );
}

export function statutMensualite(attendu: number, reste: number) {
  if (attendu <= 0) return 'RIEN_A_PAYER';
  if (reste <= 0) return 'PAYE';
  return reste < attendu ? 'PARTIEL' : 'NON_PAYE';
}
