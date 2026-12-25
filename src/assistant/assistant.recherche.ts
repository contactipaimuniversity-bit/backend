import { PIECE_MANQUANTE } from '../common/pieces';
import type { Prisma } from '../../generated/prisma/client';
import { peut } from '../common/acteur';
import { personnesCorrespondantes, rechercheSouple } from '../common/recherche';
import { bornesLocales, jourLocal } from '../rapports/suivi-finances.rules';
import {
  anneeScolaireCourante,
  date,
  LIBELLES_STATUT,
  nb,
  nom,
  nomClasse,
  pluriel,
  repartition,
} from './assistant.outils';
import { normaliser } from './assistant.rules';
import type { Contexte, Liste, Reponse } from './assistant.types';

// Recherche libre d'étudiants : le modèle traduit la demande en critères, le
// serveur vérifie chaque critère (valeurs permises, droits du poste) puis lit
// la base. Le modèle ne voit jamais les données, seulement les critères.

export const REGROUPEMENTS = [
  'filiere',
  'niveau',
  'classe',
  'mode',
  'sexe',
  'statut',
] as const;
type Regroupement = (typeof REGROUPEMENTS)[number];

export type Recherche = {
  annee?: string;
  niveaux?: string[];
  filieres?: string[];
  classes?: string[];
  mode?: 'bourse' | 'directe';
  statuts?: Array<'EN_COURS' | 'COMPLETE' | 'ABANDONNEE'>;
  sexe?: 'M' | 'F';
  fraisInscription?: 'paye' | 'non_paye';
  scolarite?: 'a_jour' | 'en_retard';
  dossier?: 'complet' | 'incomplet';
  matricule?: 'avec' | 'sans';
  inscritDu?: string;
  inscritAu?: string;
  nom?: string;
  regrouper?: Regroupement;
  afficher?: 'nombre' | 'noms';
};

// Lire une liste lisible pour l'utilisateur, en refusant les droits manquants.
export const DROITS_RECHERCHE = [
  'view:enrollments',
  'view:people',
  'view:academics',
  'view:scholarships',
] as const;
const DROITS_ARGENT = ['view:payments', 'view:reports'] as const;

// Les règles que le modèle doit suivre, envoyées avec la demande.
export const MODE_EMPLOI_RECHERCHE =
  'Recherche d’étudiants (pour lister, compter ou répartir les étudiants inscrits selon des critères combinés) : ' +
  '{"recherche": {"annee": "courante" | "toutes" | "<libellé, ex. 2026-2027>", "niveaux": ["L1"…], "filieres": ["<code ou nom>"…], "classes": ["<nom de classe>"…], ' +
  '"mode": "bourse" | "directe", "statuts": ["EN_COURS" | "COMPLETE" | "ABANDONNEE"], "sexe": "M" | "F", ' +
  '"fraisInscription": "paye" | "non_paye", "scolarite": "a_jour" | "en_retard", "dossier": "complet" | "incomplet", "matricule": "avec" | "sans", ' +
  '"inscritDu": "AAAA-MM-JJ", "inscritAu": "AAAA-MM-JJ", "nom": "<partie du nom>", ' +
  '"regrouper": "filiere" | "niveau" | "classe" | "mode" | "sexe" | "statut", "afficher": "nombre" | "noms"}}. ' +
  'Ne mets que les critères demandés, mais tous : n’en oublie aucun (un paiement cité, comme « ont payé l’inscription », est un critère). « Première année » = L1, « deuxième année » = L2, etc. « Inscrit en direct » ou « sans bourse » = mode directe ; « boursier » = mode bourse. « mode » est la voie d’inscription (bourse ou directe), jamais le mode de paiement : une demande sur les espèces, le mobile money, un chèque ou un virement n’est pas une recherche d’étudiants, c’est la question des versements d’une période. ' +
  '« Qui ont payé l’inscription » = fraisInscription paye. « En retard de scolarité », « qui doivent des mois » = scolarite en_retard. ' +
  'Si la demande veut les noms, la liste, « qui », « cite », « affiche » : afficher = noms ; sinon afficher = nombre.';

const tableau = (valeur: unknown) =>
  (Array.isArray(valeur) ? valeur : typeof valeur === 'string' ? [valeur] : [])
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().slice(0, 60))
    .filter(Boolean)
    .slice(0, 12);
const parmi = <T extends string>(valeur: unknown, permis: readonly T[]) =>
  typeof valeur === 'string' && (permis as readonly string[]).includes(valeur)
    ? (valeur as T)
    : undefined;
const jourValide = (valeur: unknown) =>
  typeof valeur === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valeur)
    ? valeur
    : undefined;

// Les critères renvoyés par le modèle, gardés seulement s'ils sont permis.
export function lireRecherche(brut: unknown): Recherche | null {
  if (!brut || typeof brut !== 'object') return null;
  const lu = brut as Record<string, unknown>;
  const statuts = tableau(lu.statuts).filter(
    (statut): statut is 'EN_COURS' | 'COMPLETE' | 'ABANDONNEE' =>
      ['EN_COURS', 'COMPLETE', 'ABANDONNEE'].includes(statut),
  );
  const recherche: Recherche = {
    annee:
      typeof lu.annee === 'string' && lu.annee.trim()
        ? lu.annee.trim().slice(0, 20)
        : undefined,
    niveaux: tableau(lu.niveaux).map((niveau) => niveau.toUpperCase()),
    filieres: tableau(lu.filieres),
    classes: tableau(lu.classes),
    mode: parmi(lu.mode, ['bourse', 'directe'] as const),
    statuts,
    sexe: parmi(lu.sexe, ['M', 'F'] as const),
    fraisInscription: parmi(lu.fraisInscription, ['paye', 'non_paye'] as const),
    scolarite: parmi(lu.scolarite, ['a_jour', 'en_retard'] as const),
    dossier: parmi(lu.dossier, ['complet', 'incomplet'] as const),
    matricule: parmi(lu.matricule, ['avec', 'sans'] as const),
    inscritDu: jourValide(lu.inscritDu),
    inscritAu: jourValide(lu.inscritAu),
    nom:
      typeof lu.nom === 'string' && lu.nom.trim()
        ? lu.nom.trim().slice(0, 60)
        : undefined,
    regrouper: parmi(lu.regrouper, REGROUPEMENTS),
    afficher: parmi(lu.afficher, ['nombre', 'noms'] as const) ?? 'nombre',
  };
  for (const cle of Object.keys(recherche) as Array<keyof Recherche>) {
    const valeur = recherche[cle];
    if (valeur === undefined || (Array.isArray(valeur) && !valeur.length))
      delete recherche[cle];
  }
  return recherche;
}

// Les droits qu'il faut pour cette recherche : la liste des étudiants, et
// l'argent quand un critère porte sur les paiements.
export function droitsManquants(
  contexte: Pick<Contexte, 'acteur'>,
  recherche: Recherche,
): string | null {
  const { acteur } = contexte;
  if (acteur.role === 'admin') return null;
  if (!DROITS_RECHERCHE.some((droit) => peut(acteur, droit)))
    return 'Étudiants';
  if (
    (recherche.fraisInscription || recherche.scolarite) &&
    !DROITS_ARGENT.some((droit) => peut(acteur, droit))
  )
    return 'Paiements';
  return null;
}

// Un libellé saisi librement (« IA1 », « licence 1 IA », « génie log »)
// rapproché d'un libellé connu.
const LICENCE = /\b(?:licence|license|lic)\s*(\d)\b/g;
const ANNEE = /\b(\d)\s*(?:e|eme|ere|er|ieme)?\s*annee\b/g;
const ORDINAUX: Record<string, string> = {
  premiere: '1',
  deuxieme: '2',
  troisieme: '3',
  quatrieme: '4',
  cinquieme: '5',
};
export function compact(texte: string) {
  let simple = normaliser(texte);
  for (const [mot, chiffre] of Object.entries(ORDINAUX))
    simple = simple.replace(new RegExp(`\\b${mot}\\b`, 'g'), chiffre);
  return simple
    .replace(LICENCE, 'l$1')
    .replace(ANNEE, 'l$1')
    .replace(/\bmaster\s*(\d)\b/g, 'm$1');
}
const jetons = (texte: string) =>
  compact(texte)
    .split(/[\s-]+/)
    .filter(Boolean)
    .flatMap((jeton) => {
      // « ia1 » : une filière collée à son rang.
      const colle = /^([a-z]{2,})(\d)$/.exec(jeton);
      return colle ? [colle[1], `l${colle[2]}`] : [jeton];
    })
    .sort();
export function memeLibelle(saisi: string, connu: string): boolean {
  const a = jetons(saisi).join(' ');
  const b = jetons(connu).join(' ');
  if (!a || !b) return false;
  if (
    a === b ||
    compact(saisi).replace(/\s/g, '') === compact(connu).replace(/\s/g, '')
  )
    return true;
  // Tous les mots saisis se retrouvent dans le libellé connu (« genie log »).
  const connus = jetons(connu);
  return jetons(saisi).every((jeton) =>
    connus.some(
      (mot) => mot === jeton || (jeton.length >= 3 && mot.startsWith(jeton)),
    ),
  );
}

const MOTS_CRITERES: Record<string, (valeur: string) => string> = {
  mode: (valeur) => (valeur === 'bourse' ? 'avec une bourse' : 'sans bourse'),
  sexe: (valeur) => (valeur === 'F' ? 'femmes' : 'hommes'),
  fraisInscription: (valeur) =>
    valeur === 'paye'
      ? "ayant payé les frais d'inscription"
      : "n'ayant pas payé les frais d'inscription",
  scolarite: (valeur) =>
    valeur === 'a_jour' ? 'qui ont payé leurs mois' : 'en retard de paiement',
  dossier: (valeur) =>
    valeur === 'complet'
      ? 'avec toutes leurs pièces'
      : 'avec des pièces manquantes',
  matricule: (valeur) =>
    valeur === 'avec' ? 'ayant un matricule' : 'sans matricule',
};

// Les critères en clair, pour que l'utilisateur voie ce qui a été compris.
export function criteresEnClair(recherche: Recherche, annee: string | null) {
  const morceaux: string[] = [];
  if (recherche.niveaux?.length) morceaux.push(recherche.niveaux.join(', '));
  if (recherche.classes?.length)
    morceaux.push(`classe ${recherche.classes.join(', ')}`);
  if (recherche.filieres?.length)
    morceaux.push(`filière ${recherche.filieres.join(', ')}`);
  for (const [cle, mots] of Object.entries(MOTS_CRITERES)) {
    const valeur = recherche[cle as keyof Recherche];
    if (typeof valeur === 'string') morceaux.push(mots(valeur));
  }
  if (recherche.statuts?.length)
    morceaux.push(
      `statut ${recherche.statuts
        .map((statut) => LIBELLES_STATUT[statut] ?? statut)
        .join(', ')
        .toLowerCase()}`,
    );
  if (recherche.inscritDu || recherche.inscritAu)
    morceaux.push(
      `inscrits ${recherche.inscritDu ? `depuis le ${date(new Date(`${recherche.inscritDu}T12:00:00Z`))}` : ''}${recherche.inscritDu && recherche.inscritAu ? ' ' : ''}${recherche.inscritAu ? `jusqu'au ${date(new Date(`${recherche.inscritAu}T12:00:00Z`))}` : ''}`,
    );
  if (recherche.nom) morceaux.push(`nom contenant « ${recherche.nom} »`);
  if (annee) morceaux.push(`année ${annee}`);
  return morceaux.join(', ');
}

// Au-delà, la liste nominative est coupée : l'écran Inscriptions donne le reste.
const LIMITE_NOMS = 150;

type Ligne = {
  id: string;
  nom: string;
  matricule: string;
  niveau: string;
  filiere: string;
  classe: string;
  mode: string;
  sexe: string;
  statut: string;
};

export async function chercherEtudiants(
  contexte: Contexte,
  recherche: Recherche,
): Promise<Reponse> {
  const { prisma } = contexte;
  const demandee = recherche.annee?.toLowerCase();
  const annee =
    !demandee || demandee === 'courante'
      ? await anneeScolaireCourante(contexte)
      : demandee === 'toutes'
        ? null
        : recherche.annee!;

  // Filières et classes : rapprochées des libellés du référentiel.
  let filiereIds: string[] | undefined;
  if (recherche.filieres?.length) {
    const filieres = await prisma.filiere.findMany({
      select: { id: true, code: true, nom: true },
    });
    filiereIds = filieres
      .filter((filiere) =>
        recherche.filieres!.some(
          (saisie) =>
            memeLibelle(saisie, filiere.code) ||
            memeLibelle(saisie, filiere.nom),
        ),
      )
      .map((filiere) => filiere.id);
    // Mal écrite : la plus ressemblante.
    if (!filiereIds.length)
      filiereIds = recherche.filieres.flatMap((saisie) =>
        rechercheSouple(
          filieres.map(({ id, code, nom }) => ({ id, textes: [nom, code] })),
          saisie,
        ),
      );
    if (!filiereIds.length)
      return {
        texte: `Aucune filière ne correspond à « ${recherche.filieres.join(', ')} ».`,
      };
  }
  let classeIds: string[] | undefined;
  if (recherche.classes?.length) {
    const classes = await prisma.classe.findMany({
      where: annee ? { anneeAcademique: { libelle: annee } } : {},
      include: { filiere: { select: { code: true } } },
    });
    classeIds = classes
      .filter((classe) =>
        recherche.classes!.some((saisie) =>
          memeLibelle(saisie, nomClasse(classe)),
        ),
      )
      .map((classe) => classe.id);
    if (!classeIds.length)
      return {
        texte: `Aucune classe ne correspond à « ${recherche.classes.join(', ')} »${annee ? ` en ${annee}` : ''}.`,
      };
  }

  const et: Prisma.InscriptionWhereInput[] = [];
  if (annee) et.push({ anneeScolaire: annee });
  if (recherche.niveaux?.length) et.push({ niveau: { in: recherche.niveaux } });
  if (filiereIds) et.push({ filiereId: { in: filiereIds } });
  if (classeIds) et.push({ classeId: { in: classeIds } });
  if (recherche.mode) et.push({ viaBourse: recherche.mode === 'bourse' });
  if (recherche.statuts?.length) et.push({ statut: { in: recherche.statuts } });
  if (recherche.sexe) et.push({ personne: { sexe: recherche.sexe } });
  if (recherche.matricule)
    et.push({
      personne: {
        matricule: recherche.matricule === 'avec' ? { not: null } : null,
      },
    });
  if (recherche.nom)
    et.push({
      personneId: {
        in: await personnesCorrespondantes(prisma, recherche.nom),
      },
    });
  if (recherche.inscritDu || recherche.inscritAu) {
    const bornes = bornesLocales(
      recherche.inscritDu ?? '2000-01-01',
      recherche.inscritAu ?? jourLocal(contexte.maintenant),
    );
    et.push({ dateInscription: bornes });
  }
  // Frais d'inscription payés : un versement non annulé, rattaché à l'inscription.
  const fraisPayes: Prisma.InscriptionWhereInput = {
    paiements: {
      some: {
        typePaiement: 'FRAIS_INSCRIPTION',
        montant: { gt: 0 },
        annulation: { is: null },
      },
    },
  };
  if (recherche.fraisInscription === 'paye') et.push(fraisPayes);
  if (recherche.fraisInscription === 'non_paye') et.push({ NOT: fraisPayes });
  const pieceAttendue: Prisma.InscriptionWhereInput = {
    elementsDossier: { some: PIECE_MANQUANTE },
  };
  if (recherche.dossier === 'incomplet') et.push(pieceAttendue);
  if (recherche.dossier === 'complet') et.push({ NOT: pieceAttendue });

  const inscriptions = await prisma.inscription.findMany({
    where: { AND: et },
    include: {
      personne: {
        select: { nom: true, prenom: true, matricule: true, sexe: true },
      },
      filiereRef: { select: { nom: true } },
      classe: { include: { filiere: { select: { code: true } } } },
    },
    orderBy: [{ personne: { nom: 'asc' } }, { personne: { prenom: 'asc' } }],
  });

  let retenues = inscriptions;
  if (recherche.scolarite) {
    // En retard : un mois ou un frais dont la date limite est passée, non soldé.
    const maintenant = contexte.maintenant.getTime();
    const situations = await contexte.situations();
    const enRetard = new Set(
      situations
        .filter((situation) =>
          situation.lignes.some(
            (ligne) =>
              ligne.reste > 0 &&
              ligne.dateLimite &&
              new Date(ligne.dateLimite).getTime() < maintenant,
          ),
        )
        .map((situation) => situation.inscriptionId),
    );
    retenues = inscriptions.filter((inscription) =>
      recherche.scolarite === 'en_retard'
        ? enRetard.has(inscription.id)
        : !enRetard.has(inscription.id),
    );
  }

  const lignes: Ligne[] = retenues.map((inscription) => ({
    id: inscription.id,
    nom: nom(inscription.personne),
    matricule: inscription.personne.matricule ?? '—',
    niveau: inscription.niveau,
    filiere: inscription.filiereRef?.nom ?? inscription.filiere,
    classe: inscription.classe ? nomClasse(inscription.classe) : 'Sans classe',
    mode: inscription.viaBourse ? 'Avec une bourse' : 'Sans bourse',
    sexe:
      inscription.personne.sexe === 'F'
        ? 'Femme'
        : inscription.personne.sexe === 'M'
          ? 'Homme'
          : 'Non renseigné',
    statut: LIBELLES_STATUT[inscription.statut] ?? inscription.statut,
  }));

  const criteres = criteresEnClair(recherche, annee);
  const entete = `${pluriel(lignes.length, 'étudiant')}${criteres ? ` (${criteres})` : ''}`;
  if (!lignes.length)
    return {
      texte: `Aucun étudiant ne correspond${criteres ? ` : ${criteres}` : ''}.`,
    };

  const regroupement = recherche.regrouper;
  const groupes = regroupement
    ? repartition(lignes.map((ligne) => ligne[regroupement]))
    : [];
  const chiffres = groupes.map(([libelle, n]) => ({
    libelle,
    valeur: nb(n),
  }));

  if (recherche.afficher !== 'noms') {
    return {
      texte: `${entete}.`,
      ...(chiffres.length ? { chiffres } : {}),
    };
  }

  // Liste nominative, rangée par groupe quand un regroupement est demandé.
  const colonnes = [
    ...(regroupement ? [ETIQUETTES[regroupement]] : []),
    'Nom',
    'Matricule',
    ...(regroupement !== 'classe' ? ['Classe'] : []),
    ...(regroupement !== 'mode' && !recherche.mode ? ['Mode'] : []),
  ];
  const ordre = new Map(groupes.map(([libelle], index) => [libelle, index]));
  const triees = regroupement
    ? [...lignes].sort(
        (a, b) =>
          (ordre.get(a[regroupement]) ?? 0) -
            (ordre.get(b[regroupement]) ?? 0) || a.nom.localeCompare(b.nom),
      )
    : lignes;
  const liste: Liste = {
    colonnes,
    lignes: triees
      .slice(0, LIMITE_NOMS)
      .map((ligne) => [
        ...(regroupement ? [ligne[regroupement]] : []),
        ligne.nom,
        ligne.matricule,
        ...(regroupement !== 'classe' ? [ligne.classe] : []),
        ...(regroupement !== 'mode' && !recherche.mode ? [ligne.mode] : []),
      ]),
    ...(triees.length > LIMITE_NOMS
      ? { autres: triees.length - LIMITE_NOMS }
      : {}),
  };
  return {
    texte: `${entete}.`,
    ...(chiffres.length ? { chiffres } : {}),
    liste,
  };
}

const ETIQUETTES: Record<Regroupement, string> = {
  filiere: 'Filière',
  niveau: 'Niveau',
  classe: 'Classe',
  mode: 'Mode',
  sexe: 'Sexe',
  statut: 'Statut',
};
