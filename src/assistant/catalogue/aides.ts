import type { AccessPermission } from '../../auth/access-control';
import { voitTout } from '../../depenses/depenses.rules';
import { bornesLocales, jourLocal } from '../../rapports/suivi-finances.rules';
import {
  anneeAcademiqueCourante,
  aujourdhui,
  liste,
  moisEnCours,
  nb,
  pourcent,
  repartition,
  septDerniersJours,
  somme,
} from '../assistant.outils';
import type { Contexte, Liste } from '../assistant.types';

// Outils des questions ajoutées : périodes citées librement, droits, regroupements.

export type Bornes = { gte: Date; lt: Date };
export type PeriodeParDefaut = 'jour' | 'semaine' | 'mois' | 'annee' | 'tout';

// La période de la question : celle que la demande cite (« hier », « en
// mars »…), sinon celle par défaut. « quand » commence par une majuscule.
export async function periodeDe(
  contexte: Contexte,
  defaut: PeriodeParDefaut,
): Promise<{ bornes: Bornes | null; quand: string }> {
  if (contexte.periode)
    return {
      bornes: { gte: contexte.periode.gte, lt: contexte.periode.lt },
      quand: majuscule(contexte.periode.libelle),
    };
  const { maintenant } = contexte;
  switch (defaut) {
    case 'jour':
      return { bornes: aujourdhui(maintenant), quand: "Aujourd'hui" };
    case 'semaine':
      return {
        bornes: septDerniersJours(maintenant),
        quand: 'Ces 7 derniers jours',
      };
    case 'mois':
      return { bornes: moisEnCours(maintenant), quand: 'Ce mois-ci' };
    case 'annee': {
      const annee = await anneeAcademiqueCourante(contexte);
      if (!annee) return { bornes: null, quand: 'Depuis le début' };
      return {
        bornes: bornesLocales(
          jourLocal(annee.dateDebut),
          jourLocal(maintenant),
        ),
        quand: `Depuis la rentrée ${annee.libelle}`,
      };
    }
    default:
      return { bornes: null, quand: 'Depuis le début' };
  }
}

export const majuscule = (texte: string) =>
  texte ? texte[0].toUpperCase() + texte.slice(1) : texte;

const JOUR_MS = 24 * 60 * 60 * 1000;
export const dansJours = (maintenant: Date, jours: number) =>
  new Date(maintenant.getTime() + jours * JOUR_MS);
export const ilYA = (maintenant: Date, jours: number) =>
  new Date(maintenant.getTime() - jours * JOUR_MS);
export const joursEntre = (debut: Date, fin: Date) =>
  Math.max(0, Math.round((fin.getTime() - debut.getTime()) / JOUR_MS));
export const age = (naissance: Date, maintenant: Date) =>
  Math.floor((maintenant.getTime() - naissance.getTime()) / (365.25 * JOUR_MS));
export const moyenne = (valeurs: number[]) =>
  valeurs.length
    ? Math.round(
        (valeurs.reduce((total, valeur) => total + valeur, 0) /
          valeurs.length) *
          100,
      ) / 100
    : null;
export const heuresDe = (minutes: number) =>
  `${nb(Math.round((minutes / 60) * 10) / 10)} h`;
// « 08:30 » en minutes depuis minuit.
export const minutesDe = (heure: string | null | undefined) => {
  const lu = /^(\d{1,2}):(\d{2})/.exec(heure ?? '');
  return lu ? Number(lu[1]) * 60 + Number(lu[2]) : null;
};

// Somme d'un montant par libellé, de la plus grande à la plus petite.
export function totauxPar<T>(
  elements: T[],
  cle: (element: T) => string | null | undefined,
  valeur: (element: T) => unknown,
  vide = 'Non renseigné',
): Array<[string, number, number]> {
  const totaux = new Map<string, { total: number; nombre: number }>();
  for (const element of elements) {
    const libelle = cle(element)?.trim() || vide;
    const actuel = totaux.get(libelle) ?? { total: 0, nombre: 0 };
    actuel.total = somme([actuel.total, valeur(element)]);
    actuel.nombre += 1;
    totaux.set(libelle, actuel);
  }
  return [...totaux.entries()]
    .map(([libelle, { total, nombre }]): [string, number, number] => [
      libelle,
      total,
      nombre,
    ])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// Un tableau « libellé, nombre, part ».
export function tableauRepartition(
  colonne: string,
  valeurs: Array<string | null | undefined>,
  vide?: string,
): Liste {
  return liste(
    [colonne, 'Nombre', 'Part'],
    repartition(valeurs, vide).map(([libelle, n]) => [
      libelle,
      nb(n),
      pourcent(n, valeurs.length),
    ]),
  );
}

// Droits des domaines, repris des écrans correspondants.
export const D = {
  prospects: ['view:prospects', 'view:people'],
  bourses: ['view:scholarships'],
  inscriptions: ['view:enrollments', 'view:people'],
  paiements: ['view:payments'],
  remises: ['view:payment-validation', 'view:payments'],
  scolarite: ['view:payments', 'view:tuition-settings', 'view:reports'],
  rapports: ['view:reports'],
  depenses: [
    'view:expenses',
    'view:expense-approval',
    'view:expense-final-approval',
    'view:expense-payment',
    'view:finance-settings',
  ],
  controleDepenses: [
    'view:expense-approval',
    'view:expense-final-approval',
    'view:expense-payment',
    'view:finance-settings',
  ],
  comptabilite: ['view:accounting'],
  academique: ['view:academics', 'view:teaching'],
  structure: ['view:academics'],
  notes: ['view:grades', 'view:deliberations'],
  jury: ['view:deliberations', 'view:academics'],
  stats: ['view:academic-stats', 'view:deliberations', 'view:academics'],
  assiduite: ['view:academics', 'view:teaching'],
  rh: ['view:hr'],
  paie: ['view:payroll', 'view:payroll-approval'],
  cartes: ['view:card-scan', 'view:enrollments'],
} satisfies Record<string, AccessPermission[]>;

// Sans rôle de contrôle, on ne voit que ses propres dépenses (comme l'écran).
export const porteeDepenses = ({ acteur }: Contexte) =>
  voitTout(acteur) ? {} : { initiateurId: acteur.id };
export const voitToutesDepenses = ({ acteur }: Contexte) => voitTout(acteur);

// Un enseignant sans rôle de scolarité ne voit que ses propres cours.
export const sesCours = ({ enseignantId }: Contexte) =>
  enseignantId ? { enseignantId } : {};
export const sesClasses = ({ enseignantId }: Contexte) =>
  enseignantId ? { cours: { some: { enseignantId } } } : {};

export const sansRestriction = { statut: { not: 'ABANDONNEE' as const } };
