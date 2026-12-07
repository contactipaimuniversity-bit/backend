import { bornesLocales, jourLocal } from '../rapports/suivi-finances.rules';
import type { Contexte, Liste, Reponse } from './assistant.types';

// Outils communs aux réponses : montants, dates, périodes et listes.

const JOUR_MS = 24 * 60 * 60 * 1000;
export const LIMITE_LISTE = 30;

const nombreFr = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });

export const nb = (valeur: number) => nombreFr.format(valeur);
export const montant = (valeur: unknown) =>
  `${nombreFr.format(Math.round(Number(valeur ?? 0)))} F`;
export const pourcent = (part: number, total: number) =>
  total > 0
    ? `${nombreFr.format(Math.round((part / total) * 1000) / 10)} %`
    : '—';
export const pluriel = (n: number, un: string, plusieurs = `${un}s`) =>
  `${nb(n)} ${n > 1 ? plusieurs : un}`;

export const date = (valeur: Date | null | undefined) =>
  valeur
    ? valeur.toLocaleDateString('fr-FR', { timeZone: 'Africa/Brazzaville' })
    : '—';
export const dateHeure = (valeur: Date | null | undefined) =>
  valeur
    ? valeur.toLocaleString('fr-FR', {
        timeZone: 'Africa/Brazzaville',
        dateStyle: 'short',
        timeStyle: 'short',
      })
    : '—';

export const nom = (
  personne?: { nom: string; prenom: string | null } | null,
) =>
  personne ? [personne.nom, personne.prenom].filter(Boolean).join(' ') : '—';

// Périodes à l'heure de Brazzaville, comme le journal des entrées et dépenses.
export const aujourdhui = (maintenant: Date) =>
  bornesLocales(jourLocal(maintenant));
export const septDerniersJours = (maintenant: Date) =>
  bornesLocales(
    jourLocal(new Date(maintenant.getTime() - 6 * JOUR_MS)),
    jourLocal(maintenant),
  );
export const moisEnCours = (maintenant: Date) => {
  const jour = jourLocal(maintenant);
  return bornesLocales(`${jour.slice(0, 7)}-01`, jour);
};
export const septProchainsJours = (maintenant: Date) =>
  bornesLocales(
    jourLocal(maintenant),
    jourLocal(new Date(maintenant.getTime() + 7 * JOUR_MS)),
  );
// 1 = lundi … 7 = dimanche, comme les créneaux de l'emploi du temps.
export const jourDeLaSemaine = (maintenant: Date) => {
  const jour = new Date(`${jourLocal(maintenant)}T12:00:00Z`).getUTCDay();
  return jour === 0 ? 7 : jour;
};
export const JOURS = [
  '',
  'Lundi',
  'Mardi',
  'Mercredi',
  'Jeudi',
  'Vendredi',
  'Samedi',
  'Dimanche',
];
export const MOIS = [
  '',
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

export function liste(colonnes: string[], lignes: string[][]): Liste {
  return {
    colonnes,
    lignes: lignes.slice(0, LIMITE_LISTE),
    ...(lignes.length > LIMITE_LISTE
      ? { autres: lignes.length - LIMITE_LISTE }
      : {}),
  };
}

// Répartition « libellé → nombre », de la plus grande à la plus petite.
export function repartition(
  valeurs: Array<string | null | undefined>,
  vide = 'Non renseigné',
): Array<[string, number]> {
  const compte = new Map<string, number>();
  for (const valeur of valeurs) {
    const cle = valeur?.trim() || vide;
    compte.set(cle, (compte.get(cle) ?? 0) + 1);
  }
  return [...compte.entries()].sort(
    (premier, second) =>
      second[1] - premier[1] || premier[0].localeCompare(second[0]),
  );
}

// Une répartition présentée en liste, avec la part de chaque ligne.
export function reponseRepartition(
  texte: string,
  colonne: string,
  valeurs: Array<string | null | undefined>,
  vide?: string,
): Reponse {
  const lignes = repartition(valeurs, vide);
  return {
    texte,
    liste: liste(
      [colonne, 'Nombre', 'Part'],
      lignes.map(([libelle, n]) => [
        libelle,
        nb(n),
        pourcent(n, valeurs.length),
      ]),
    ),
  };
}

export const somme = (valeurs: Array<unknown>) =>
  Math.round(
    valeurs.reduce<number>((total, valeur) => total + Number(valeur ?? 0), 0) *
      100,
  ) / 100;

export const nomClasse = (classe: {
  niveau: string;
  groupe: string;
  filiere: { code: string };
}) =>
  `${classe.filiere.code} ${classe.niveau}${classe.groupe === 'A' ? '' : ` ${classe.groupe}`}`;

export const LIBELLES_STATUT: Record<string, string> = {
  A_RELANCER: 'À relancer',
  RELANCE: 'Relancé',
  CONVERTI: 'Converti',
  ABANDONNE: 'Abandonné',
  EN_ATTENTE: 'En attente',
  ENTRETIEN_PROGRAMME: 'Entretien programmé',
  EN_DELIBERATION: 'En délibération',
  ACCEPTEE: 'Acceptée',
  REFUSEE: 'Refusée',
  EN_COURS: 'En cours',
  COMPLETE: 'Complète',
  ABANDONNEE: 'Abandonnée',
  PREMIERE_ANNEE: 'Première année',
  DEUXIEME_ANNEE: 'Deuxième année',
  BROUILLON: 'Brouillon',
  SOUMISE: 'Soumise',
  VALIDATION_FINALE: 'En validation finale',
  VALIDEE: 'Validée',
  RECEPTIONNEE: 'Réceptionnée',
  FACTUREE: 'Facturée',
  PAYEE_PARTIELLEMENT: 'Payée en partie',
  PAYEE: 'Payée',
  REJETEE: 'Rejetée',
  ANNULEE: 'Annulée',
  OUVERTE: 'Ouverte',
  CLOTUREE: 'Clôturée',
  DEPOSE: 'Déposée',
  ENTRETIEN_REALISE: 'Entretien réalisé',
  RETENU: 'Retenue',
  REFUSE: 'Refusée',
  DEMANDE: 'Demandée',
  APPROUVE: 'Approuvé',
  ANNULE: 'Annulé',
  ACTIF: 'Actif',
  SUSPENDU: 'Suspendu',
  SORTI: 'Sorti',
  TERMINE: 'Terminé',
  ENSEIGNANT_PERMANENT: 'Enseignant permanent',
  ENSEIGNANT_VACATAIRE: 'Enseignant vacataire',
  ADMINISTRATIF: 'Administratif',
  TECHNIQUE: 'Technique',
  FRAIS_DEPOT: 'Frais de dépôt',
  FRAIS_INSCRIPTION: "Frais d'inscription",
  ECHEANCE_BOURSE: 'Échéance de bourse',
  REMBOURSEMENT: 'Remboursement',
  REPORT: 'Report',
  ANNULATION: 'Annulation',
  MENSUALITE: 'Mensualité',
  FRAIS_ANNEXE: 'Frais annexe',
  ESPECES: 'Espèces',
  MOBILE_MONEY: 'Mobile money',
  VIREMENT: 'Virement',
  CHEQUE: 'Chèque',
  EN_ATTENTE_REMISE: 'En attente',
  NON_RECU: 'Non reçu',
  ADMIS: 'Admis',
  ADMIS_AVEC_DETTES: 'Admis avec dettes',
  AJOURNE: 'Ajourné',
  VALIDE: 'Validé',
  NON_VALIDE: 'Non validé',
  INCOMPLET: 'Incomplet',
  ACQUISE: 'Acquise',
  DETTE: 'Dette',
};
export const libelle = (code: string | null | undefined) =>
  code ? (LIBELLES_STATUT[code] ?? code.replace(/_/g, ' ').toLowerCase()) : '—';

// L'année scolaire suivie : celle de l'année académique en cours, sinon la plus
// récente des inscriptions (les deux portent le même libellé, ex. 2026-2027).
export async function anneeScolaireCourante(contexte: Contexte) {
  const annee = await anneeAcademiqueCourante(contexte);
  if (annee) return annee.libelle;
  const derniere = await contexte.prisma.inscription.findFirst({
    orderBy: { anneeScolaire: 'desc' },
    select: { anneeScolaire: true },
  });
  return derniere?.anneeScolaire ?? null;
}

// Même choix que le service académique, sans rien écrire.
export async function anneeAcademiqueCourante({
  prisma,
  maintenant,
}: Contexte) {
  return (
    (await prisma.anneeAcademique.findFirst({
      where: {
        statut: { not: 'CLOTUREE' },
        dateDebut: { lte: maintenant },
        dateFin: { gte: maintenant },
      },
      orderBy: { dateDebut: 'desc' },
    })) ??
    (await prisma.anneeAcademique.findFirst({
      where: { statut: 'EN_COURS' },
      orderBy: { dateDebut: 'desc' },
    })) ??
    (await prisma.anneeAcademique.findFirst({ orderBy: { dateDebut: 'desc' } }))
  );
}

// Recherche d'un étudiant par nom, prénom ou matricule.
export async function personnesTrouvees(contexte: Contexte) {
  const texte = contexte.parametre?.trim() ?? '';
  if (texte.length < 2) return null;
  const mots = texte.split(/\s+/).filter(Boolean).slice(0, 4);
  return contexte.prisma.personne.findMany({
    where: {
      AND: mots.map((mot) => ({
        OR: [
          { nom: { contains: mot, mode: 'insensitive' as const } },
          { prenom: { contains: mot, mode: 'insensitive' as const } },
          { matricule: { contains: mot, mode: 'insensitive' as const } },
        ],
      })),
    },
    select: { id: true, nom: true, prenom: true, matricule: true },
    take: 6,
    orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
  });
}

export const reponseSansNom: Reponse = {
  texte: 'Indiquez le nom, le prénom ou le matricule (au moins deux lettres).',
};
export const aucunResultat = (texte: string): Reponse => ({
  texte: `Aucune personne ne correspond à « ${texte} ».`,
});
export const plusieursResultats = (
  personnes: Array<{ nom: string; prenom: string; matricule: string | null }>,
): Reponse => ({
  texte: `${pluriel(personnes.length, 'personne correspond', 'personnes correspondent')} : précisez le nom complet ou le matricule.`,
  liste: liste(
    ['Nom', 'Matricule'],
    personnes.map((personne) => [nom(personne), personne.matricule ?? '—']),
  ),
});

// Les types de paiement qui font entrer de l'argent (les autres corrigent ou rendent).
export const ENCAISSEMENTS = [
  'FRAIS_DEPOT',
  'FRAIS_INSCRIPTION',
  'ECHEANCE_BOURSE',
  'MENSUALITE',
  'FRAIS_ANNEXE',
] as const;
