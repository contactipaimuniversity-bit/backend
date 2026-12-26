import type { AccessPermission } from '../../auth/access-control';
import type { Recette } from '../../common/recettes';
import { peut } from '../../common/acteur';
import { voitTout } from '../../depenses/depenses.rules';
import { bornesLocales, jourLocal } from '../../rapports/suivi-finances.rules';
import {
  anneeAcademiqueCourante,
  aujourdhui,
  liste,
  MOIS,
  moisEnCours,
  nb,
  pourcent,
  repartition,
  septDerniersJours,
  somme,
  montant,
  pluriel,
} from '../assistant.outils';
import type { Contexte, Liste, Reponse } from '../assistant.types';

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

export const estPaiement = (ligne: { retrait: boolean }) => !ligne.retrait;

/** Les paiements d'avant annulés pendant la période, dits à part : ils baissent le total. */
export function phraseRetraits(lignes: Recette[]) {
  const retraits = lignes.filter((ligne) => ligne.retrait);
  if (!retraits.length) return '';
  const qui =
    retraits.length > 1
      ? `${nb(retraits.length)} paiements d'avant ont été annulés`
      : "Un paiement d'avant a été annulé";
  return ` ${qui} : ${montant(Math.abs(somme(retraits.map((ligne) => ligne.montant))))} en moins.`;
}

/** « En novembre 2026, 1 490 000 F encaissés en 52 paiements. » */
export function phraseEncaisse(quand: string, lignes: Recette[]) {
  const nombre = lignes.filter(estPaiement).length;
  const total = somme(lignes.map((ligne) => ligne.montant));
  return `${quand}, ${nombre ? `${montant(total)} encaissés en ${pluriel(nombre, 'paiement')}` : "rien n'a été encaissé"}.${phraseRetraits(lignes)}`;
}

// Somme d'un montant par libellé, de la plus grande à la plus petite.
export function totauxPar<T>(
  elements: T[],
  cle: (element: NoInfer<T>) => string | null | undefined,
  valeur: (element: NoInfer<T>) => unknown,
  // Ce qui compte dans le nombre : tout, sauf les paiements d'avant annulés depuis.
  compte: (element: NoInfer<T>) => boolean = () => true,
): Array<[string, number, number]> {
  const totaux = new Map<string, { total: number; nombre: number }>();
  for (const element of elements) {
    const libelle = cle(element)?.trim() || 'Non renseigné';
    const actuel = totaux.get(libelle) ?? { total: 0, nombre: 0 };
    actuel.total = somme([actuel.total, valeur(element)]);
    if (compte(element)) actuel.nombre += 1;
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

// Ce que l'école a gagné et dépensé, d'après les écritures validées.
export async function recettesEtDepenses(
  contexte: Contexte,
  defaut: PeriodeParDefaut,
): Promise<Reponse> {
  const { bornes, quand } = await periodeDe(contexte, defaut);
  const lignes = await contexte.prisma.ligneEcriture.findMany({
    where: {
      ecriture: { statut: 'VALIDEE', ...(bornes ? { date: bornes } : {}) },
      compte: { classe: { in: [6, 7] } },
    },
    select: {
      debit: true,
      credit: true,
      compte: { select: { classe: true } },
    },
  });
  const total = (classe: number) =>
    somme(
      lignes
        .filter((ligne) => ligne.compte.classe === classe)
        .map((ligne) =>
          classe === 6
            ? Number(ligne.debit) - Number(ligne.credit)
            : Number(ligne.credit) - Number(ligne.debit),
        ),
    );
  const depenses = total(6);
  const recettes = total(7);
  const verbe = recettes >= depenses ? 'gagné' : 'perdu';
  const ecart = montant(Math.abs(recettes - depenses));
  return {
    texte: `${quand}, ${montant(recettes)} de recettes et ${montant(depenses)} de dépenses : l'école a ${verbe} ${ecart}.`,
    chiffres: [
      { libelle: 'Recettes', valeur: montant(recettes) },
      { libelle: 'Dépenses', valeur: montant(depenses) },
      { libelle: majuscule(verbe), valeur: ecart },
    ],
  };
}

// La dernière paie, ou celle du mois cité.
export async function paieDuMois(contexte: Contexte) {
  const local = contexte.periode
    ? new Date(contexte.periode.gte.getTime() + 60 * 60 * 1000)
    : null;
  return contexte.prisma.periodePaie.findFirst({
    where: local
      ? { annee: local.getUTCFullYear(), mois: local.getUTCMonth() + 1 }
      : {},
    orderBy: [{ annee: 'desc' }, { mois: 'desc' }],
    include: {
      bulletins: {
        include: {
          employe: { select: { nom: true, prenom: true, modePaiement: true } },
        },
      },
    },
  });
}
export const libellePaie = (periode: { mois: number; annee: number }) =>
  `${MOIS[periode.mois]} ${periode.annee}`;
export const aucunePaie = ({ periode }: Contexte) =>
  periode
    ? `${majuscule(periode.libelle)}, aucune paie n'a été préparée.`
    : "Aucune paie n'a encore été préparée.";

// Les salaires ne passent pas par les demandes de dépense : ils se disent à part.
export async function phraseSalaires(
  contexte: Contexte,
  bornes: Bornes | null,
) {
  if (!D.paie.some((droit) => peut(contexte.acteur, droit)))
    return ' Les salaires ne sont pas comptés ici.';
  const bulletins = await contexte.prisma.bulletinPaie.findMany({
    where: {
      periode: { statut: 'PAYEE', ...(bornes ? { datePaiement: bornes } : {}) },
    },
    select: { net: true },
  });
  const verses = somme(bulletins.map((bulletin) => bulletin.net));
  return verses ? ` En plus, ${montant(verses)} de salaires versés.` : '';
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

// Une dépense compte le jour où elle est payée, comme dans le livre des comptes ;
// acceptée mais pas encore payée, elle compte le jour où elle est demandée.
export const depensesDe = (bornes: Bornes | null) =>
  bornes
    ? {
        OR: [
          { decaissements: { some: { datePaiement: bornes } } },
          { decaissements: { none: {} }, dateCreation: bornes },
        ],
      }
    : {};
export const jourDepense = (depense: {
  dateCreation: Date;
  decaissements: Array<{ datePaiement: Date }>;
}) => depense.decaissements[0]?.datePaiement ?? depense.dateCreation;

// Un enseignant sans rôle de scolarité ne voit que ses propres cours.
export const sesCours = ({ enseignantId }: Contexte) =>
  enseignantId ? { enseignantId } : {};
export const sesClasses = ({ enseignantId }: Contexte) =>
  enseignantId ? { cours: { some: { enseignantId } } } : {};

export const sansRestriction = { statut: { not: 'ABANDONNEE' as const } };
