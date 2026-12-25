import { NOMS_DOCUMENT } from '../impressions/documents';
import { parRessemblance, rechercheSouple } from '../common/recherche';
import { minutes } from '../common/saisie';
import { bornesLocales, jourLocal } from '../rapports/suivi-finances.rules';
import type { Contexte, Etudes, Liste, Reponse } from './assistant.types';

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
// « demande de bourse » → « demandes de bourse » : on accorde les mots jusqu'au
// premier petit mot de liaison.
const LIAISON = /^(de|du|des|à|au|en|par|pour|sans|sur|ou|et)$|^d['’]/;
export const auPluriel = (texte: string) => {
  const mots = texte.split(' ');
  const fin = mots.findIndex((mot) => LIAISON.test(mot));
  return mots
    .map((mot, rang) => {
      if ((fin !== -1 && rang >= fin) || /[sxz]$/.test(mot)) return mot;
      return `${mot}${/(eau|eu)$/.test(mot) ? 'x' : 's'}`;
    })
    .join(' ');
};
export const pluriel = (n: number, un: string, plusieurs = auPluriel(un)) =>
  `${nb(n)} ${n > 1 ? plusieurs : un}`;

// 08:00 et 10 minutes de tolérance → 08:10.
export const heurePlus = (heure: string, ajout: number) => {
  const total = minutes(heure) + ajout;
  const deux = (n: number) => String(n).padStart(2, '0');
  return `${deux(Math.floor(total / 60))}:${deux(total % 60)}`;
};

// Un délai moyen en jours, dit simplement.
export const enJours = (jours: number | null) =>
  jours === null || jours < 1 ? "moins d'un jour" : pluriel(jours, 'jour');

// Le semestre d'un résultat ; 0 porte sur toute l'année.
export const quandResultat = (semestre: number) =>
  semestre === 0 ? 'Année' : `Semestre ${semestre}`;

export const SANS_FICHE =
  "Votre compte n'est pas relié à votre fiche d'employé. Demandez-le à un administrateur.";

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

// Les codes de la base dans les mots des écrans.
export const LIBELLES_STATUT: Record<string, string> = {
  // Personnes intéressées
  A_RELANCER: 'À rappeler',
  RELANCE: 'On attend sa réponse',
  CONVERTI: "S'inscrit",
  ABANDONNE: 'Ne veut plus venir',
  // Demandes de bourse et inscriptions
  EN_ATTENTE: 'En attente',
  ENTRETIEN_PROGRAMME: 'Entretien prévu',
  EN_DELIBERATION: 'Réponse à donner',
  ACCEPTEE: 'Acceptée',
  REFUSEE: 'Refusée',
  EN_COURS: 'En cours',
  COMPLETE: 'Terminée',
  ABANDONNEE: "A quitté l'école",
  PREMIERE_ANNEE: 'Première année',
  DEUXIEME_ANNEE: 'Deuxième année',
  // Paies, écritures, devoirs et examens, années
  BROUILLON: 'À valider',
  OUVERTE: 'En préparation',
  VALIDEE: 'Validée',
  PAYEE: 'Versée',
  CLOTUREE: 'Terminée',
  // Candidatures
  DEPOSE: 'Dossier reçu',
  ENTRETIEN_REALISE: 'Entretien fait',
  RETENU: 'Retenue',
  REFUSE: 'Refusée',
  // Congés et personnel
  DEMANDE: 'Réponse attendue',
  APPROUVE: 'Accordé',
  ANNULE: 'Annulé',
  ACTIF: 'Actif',
  SUSPENDU: 'Bloqué',
  SORTI: 'Parti',
  TERMINE: 'Terminé',
  ENSEIGNANT_PERMANENT: 'Professeur payé au mois',
  ENSEIGNANT_VACATAIRE: "Professeur payé à l'heure",
  ADMINISTRATIF: 'Administration',
  TECHNIQUE: 'Technique',
  VACATION: "À l'heure de cours",
  STAGE: 'Stage',
  // Paiements
  FRAIS_DEPOT: 'Frais de dépôt',
  FRAIS_INSCRIPTION: "Frais d'inscription",
  ECHEANCE_BOURSE: 'Scolarité (bourse)',
  MENSUALITE: 'Mois de scolarité',
  FRAIS_ANNEXE: 'Autre frais',
  REMBOURSEMENT: 'Argent rendu',
  REPORT: 'Argent gardé pour un autre frais',
  ANNULATION: 'Paiement annulé',
  ESPECES: 'Espèces',
  MOBILE_MONEY: 'Mobile money',
  VIREMENT: 'Virement',
  CHEQUE: 'Chèque',
  EN_ATTENTE_REMISE: 'En attente',
  NON_RECU: 'Non reçu',
  // Résultats
  ADMIS: 'Année réussie',
  ADMIS_AVEC_DETTES: 'Réussie, avec rattrapage',
  AJOURNE: 'Année à refaire',
  VALIDE: 'Semestre validé',
  NON_VALIDE: 'Semestre non validé',
  INCOMPLET: 'Notes manquantes',
  ACQUISE: 'Réussie',
  DETTE: 'À rattraper',
  // Écritures : le journal, et ce qui les a fait naître
  CA: 'Caisse',
  BQ: 'Banque',
  MM: 'Mobile money',
  AC: 'Achats à payer',
  PA: 'Paie',
  OD: 'Autres',
  PAIEMENT: 'Paiements des étudiants',
  FACTURE_DEPENSE: 'Factures',
  DECAISSEMENT: 'Dépenses payées',
  PAIE: 'Paie',
  PAIE_PAIEMENT: 'Salaires versés',
  EXTOURNE: 'Annulations',
  MANUELLE: 'À la main',
  // Corbeille et documents imprimés
  PERSONNE: 'Personne',
  INSCRIPTION: 'Inscription',
  DEMANDE_BOURSE: 'Demande de bourse',
  UTILISATEUR: 'Compte',
  ...NOMS_DOCUMENT,
};
export const libelle = (code: string | null | undefined) =>
  code ? (LIBELLES_STATUT[code] ?? minuscules(code)) : '—';
// Un code sans traduction se lit au moins comme un mot : « maladie » → « Maladie ».
const minuscules = (code: string) => {
  const mot = code.replace(/_/g, ' ').toLowerCase();
  return mot.charAt(0).toUpperCase() + mot.slice(1);
};

const ETAPES_DEPENSE: Record<string, string> = {
  BROUILLON: 'Pas envoyée',
  SOUMISE: 'Attend un accord',
  VALIDATION_FINALE: 'Attend un deuxième accord',
  VALIDEE: 'Acceptée',
  RECEPTIONNEE: 'Livrée',
  FACTUREE: 'À payer',
  PAYEE_PARTIELLEMENT: 'Payée en partie',
  PAYEE: 'Payée',
  REJETEE: 'Refusée',
  ANNULEE: 'Annulée',
};
export const etapeDepense = (statut: string) =>
  ETAPES_DEPENSE[statut] ?? libelle(statut);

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

// Les inscriptions du niveau ou de la filière cités ; toutes, sinon.
export const inscritsEn = (etudes: Etudes | null) => ({
  ...(etudes?.niveaux.length ? { niveau: { in: etudes.niveaux } } : {}),
  ...(etudes?.filiereIds.length
    ? { filiereId: { in: etudes.filiereIds } }
    : {}),
});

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

// Quelqu'un par son nom, son prénom ou son matricule, même mal écrits, ou la
// personne qu'on vient de toucher dans la liste.
export async function parNom<
  T extends {
    id: string;
    nom: string;
    prenom: string;
    matricule: string | null;
  },
>(texte: string | null | undefined, tous: () => Promise<T[]>) {
  const saisi = texte?.trim() ?? '';
  if (saisi.length < 2) return null;
  const personnes = await tous();
  const touchee = personnes.find((personne) => personne.id === saisi);
  if (touchee) return [touchee];
  const ids = rechercheSouple(
    personnes.map((personne) => ({
      id: personne.id,
      textes: [`${personne.prenom} ${personne.nom}`, personne.matricule],
    })),
    saisi,
    { max: 6 },
  );
  return parRessemblance(
    personnes.filter((personne) => ids.includes(personne.id)),
    ids,
    ({ id }) => id,
  );
}

export const personnesTrouvees = ({ prisma, parametre }: Contexte) =>
  parNom(parametre, () =>
    prisma.personne.findMany({
      select: { id: true, nom: true, prenom: true, matricule: true },
      orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
    }),
  );

export const reponseSansNom: Reponse = {
  texte: 'Indiquez le nom, le prénom ou le matricule (au moins deux lettres).',
};
export const aucunResultat = (texte: string): Reponse => ({
  texte: `Personne ne porte le nom « ${texte} ». Vérifiez comment il s'écrit, ou donnez le matricule.`,
  choix: [],
});
export const plusieursResultats = (
  personnes: Array<{
    id: string;
    nom: string;
    prenom: string;
    matricule: string | null;
    fonction?: string;
  }>,
): Reponse => ({
  texte:
    personnes.length < 6
      ? 'De qui parlez-vous ?'
      : "De qui parlez-vous ? Si la personne n'est pas ici, écrivez aussi son prénom.",
  choix: personnes.map((personne) => ({
    valeur: personne.id,
    libelle: nom(personne),
    detail:
      personne.fonction ?? personne.matricule ?? 'Pas encore de matricule',
  })),
});

// Les types de paiement qui font entrer de l'argent (les autres corrigent ou rendent).
export const ENCAISSEMENTS = [
  'FRAIS_DEPOT',
  'FRAIS_INSCRIPTION',
  'ECHEANCE_BOURSE',
  'MENSUALITE',
  'FRAIS_ANNEXE',
] as const;
