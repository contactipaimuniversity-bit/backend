// Recherche tolérante, la même que côté interface (front/lib/search-match.ts) :
// une correction faite ici se fait aussi là-bas.
// On retrouve ce qu'on cherche sans l'écrire exactement : accents et majuscules
// ignorés, mots dans n'importe quel ordre, collés ou coupés, début de mot
// suffisant, écriture « comme ça se prononce », lettres oubliées, en trop,
// changées ou inversées, mot de trop. Le plus ressemblant vient en premier.
import type { PrismaService } from '../prisma/prisma.service';

type Textes = Array<
  string | { ferme: string | null | undefined } | null | undefined
>;
type Mot = {
  texte: string;
  son: string;
  lettres: number;
  entendu: number;
  vuPar: number;
  note: number;
};
type Texte = {
  simple: string;
  colle: string;
  ferme: boolean;
  mots: Mot[] | null;
  colles: Mot[] | null;
};
type Terme = Mot & { id: number; chiffres: boolean; nu: Mot | null };
type Demande = { voulus: Terme[]; enPlus: Terme[]; entier: Terme | null };

export const normaliser = (valeur: string) =>
  valeur
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Le mot tel qu'on l'entend : Philippe et Filipe, Moukoko et Mukoko, Batsimba et Batsinba, Ngoma et Goma, inscription et inscripsion. */
function sonDe(mot: string) {
  const entendu = mot
    .replace(/^[mn](?=[bcdfgjkpstvz])/, '')
    .replace(/(^|[^s])tion/g, '$1sion')
    .replace(/ch(?=[rl])/g, 'k')
    .replace(/t?s?ch|sh/g, 'C')
    .replace(/ph/g, 'f')
    .replace(/gn/g, 'n')
    .replace(/dj/g, 'j')
    .replace(/gu(?=[eiy])/g, 'G')
    .replace(/g(?=[eiy])/g, 'j')
    .replace(/G/g, 'g')
    .replace(/qu?|ck/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/(?:er|ez|et)$/, 'e')
    .replace(/[sx]$/, '')
    .replace(/x/g, 'ks')
    .replace(/z/g, 's')
    .replace(/w|ou|oo/g, 'u')
    .replace(/y/g, 'i')
    .replace(/eau|au/g, 'o')
    .replace(/ai|ei/g, 'e')
    .replace(/h/g, '')
    .replace(/m(?=[bp])/g, 'n')
    .replace(/en(?=[bcdfgjklpqrstv])/g, 'an')
    .replace(/(.)\1+/g, '$1');
  // Les lettres muettes de la fin : Arnaud et Arnaut, Bernadette et Bernadet.
  const coupe =
    entendu.length > 3 && entendu.endsWith('e')
      ? entendu.slice(0, -1)
      : entendu;
  return coupe.length > 3 && /[tdp]$/.test(coupe) ? coupe.slice(0, -1) : coupe;
}

// Une case par lettre présente : on écarte d'un coup d'œil les mots qui n'ont rien à voir.
function lettresDe(texte: string) {
  let cases = 0;
  for (let i = 0; i < texte.length; i += 1)
    cases |= 1 << (texte.charCodeAt(i) & 31);
  return cases;
}
function absentes(tape: number, mot: number) {
  let reste = tape & ~mot;
  let compte = 0;
  for (; reste; reste &= reste - 1) compte += 1;
  return compte;
}

// Les mêmes mots et les mêmes textes reviennent à chaque lettre tapée : on ne
// les prépare qu'une fois, et seulement quand il le faut.
const motsConnus = new Map<string, Mot>();
const textesConnus = new Map<string, Texte>();
function motDe(texte: string): Mot {
  let mot = motsConnus.get(texte);
  if (!mot) {
    const son = sonDe(texte);
    mot = {
      texte,
      son,
      lettres: lettresDe(texte),
      entendu: lettresDe(son),
      vuPar: 0,
      note: 0,
    };
    if (motsConnus.size > 30000) motsConnus.clear();
    motsConnus.set(texte, mot);
  }
  return mot;
}
function texteDe(valeur: string, ferme = false): Texte {
  const cle = ferme ? `=${valeur}` : valeur;
  let texte = textesConnus.get(cle);
  if (!texte) {
    const simple = normaliser(valeur);
    texte = {
      simple: ` ${simple} `,
      colle: /\d/.test(simple) ? simple.replace(/ /g, '') : '',
      ferme,
      mots: null,
      colles: null,
    };
    if (textesConnus.size > 20000) textesConnus.clear();
    textesConnus.set(cle, texte);
  }
  return texte;
}
const textesDe = (valeurs: Textes) =>
  valeurs.flatMap((valeur) => {
    const ferme = typeof valeur === 'object' && valeur !== null;
    const simple = ferme ? valeur.ferme : valeur;
    return simple ? [texteDe(simple, ferme)] : [];
  });
const morceauxDe = (texte: Texte) => texte.simple.split(' ').filter(Boolean);
const motsDe = (texte: Texte) =>
  (texte.mots ??= morceauxDe(texte)
    .filter((morceau) => !/\d/.test(morceau))
    .map(motDe));
/** Deux mots collés : « jeanpierre » pour Jean Pierre, dans un sens ou dans l'autre pour un nom. */
function collesDe(texte: Texte) {
  if (!texte.colles) {
    const morceaux = morceauxDe(texte);
    texte.colles = morceaux.flatMap((premier, i) =>
      morceaux.flatMap((suivant, j) =>
        i !== j &&
        (j === i + 1 || morceaux.length < 5) &&
        !/\d/.test(premier + suivant)
          ? [motDe(premier + suivant)]
          : [],
      ),
    );
  }
  return texte.colles;
}

/** Lettres à ajouter, enlever, changer ou inverser pour passer d'un mot à l'autre (au plus « max » + 1). */
function distance(a: string, b: string, max: number) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let avant: number[] = [];
  let derniere = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const ligne = [i];
    let moins = i;
    for (let j = 1; j <= b.length; j += 1) {
      ligne[j] = Math.min(
        derniere[j] + 1,
        ligne[j - 1] + 1,
        derniere[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        ligne[j] = Math.min(ligne[j], avant[j - 2] + 1);
      moins = Math.min(moins, ligne[j]);
    }
    if (moins > max) return max + 1;
    avant = derniere;
    derniere = ligne;
  }
  return derniere[b.length];
}

/** Ressemblance malgré les fautes, avec le mot entier ou avec son début (on est peut-être en train de l'écrire). */
function faute(
  tape: string,
  mot: string,
  lettresTapees: number,
  lettresMot: number,
) {
  const taille = tape.length;
  const max = Math.min(4, Math.floor(taille * 0.4));
  if (
    taille < 3 ||
    mot.length < taille - max ||
    absentes(lettresTapees, lettresMot) > max
  )
    return 0;
  const complet = distance(tape, mot, max);
  let ecart = complet;
  if (taille > 3 && mot.length > taille)
    for (const length of [taille - 1, taille, taille + 1])
      ecart = Math.min(ecart, distance(tape, mot.slice(0, length), max));
  if (ecart > max) return 0;
  const memeDebut = tape[0] === mot[0];
  // Un mot court ne ressemble vraiment qu'à un mot entier.
  if (
    taille > 3 &&
    (taille > 4 ? ecart : complet) <= (taille > 7 ? 2 : 1) &&
    (memeDebut || taille > 5)
  )
    return 0.7 - ecart * 0.04;
  return memeDebut || ecart <= Math.floor(taille * 0.3)
    ? 0.5 - ecart * 0.05
    : 0;
}

/** Écrit ainsi : le mot entier, son début ou un bout ; un numéro, avec ou sans espaces et indicatif. */
function ecrit(terme: Terme, texte: Texte) {
  if (texte.simple.includes(` ${terme.texte}`))
    return texte.simple.includes(` ${terme.texte} `) ? 1 : 0.96;
  // Un bout de mot très court se retrouve partout : il passe après les débuts de mots.
  if (terme.texte.length > 1 && texte.simple.includes(terme.texte))
    return terme.chiffres || terme.texte.length > 3 ? 0.9 : 0.79;
  if (!terme.chiffres || !texte.colle) return 0;
  if (texte.colle.startsWith(terme.texte))
    return texte.colle.length === terme.texte.length ? 1 : 0.96;
  return texte.colle.includes(terme.texte) ||
    (texte.colle.length > 7 && terme.texte.endsWith(texte.colle))
    ? 0.9
    : 0;
}

const sansZeros = (texte: string) => texte.replace(/(^|\D)0+(?=\d)/g, '$1');

/** Écrit autrement : même son, une ou plusieurs fautes, deux mots collés ; un numéro sans ses zéros ou avec un chiffre faux. */
function approchant(terme: Terme, texte: Texte) {
  if (terme.chiffres) {
    if (!texte.colle || terme.texte.length < 3) return 0;
    // « RC126 » pour RC-2026-000126 : l'année du milieu ne se dit pas toujours.
    const morceaux = morceauxDe(texte);
    const numeros = [
      texte.colle,
      ...morceaux,
      morceaux.filter((morceau) => !/^20\d\d$/.test(morceau)).join(''),
    ];
    if (numeros.some((numero) => sansZeros(numero) === sansZeros(terme.texte)))
      return 0.85;
    // Un numéro de téléphone supporte deux chiffres faux ; un matricule, un seul : ils se suivent.
    const faux = /^\d{8,}$/.test(terme.texte) ? 2 : 1;
    return terme.texte.length > 5 &&
      numeros.some((numero) => distance(terme.texte, numero, faux) <= faux)
      ? 0.65
      : 0;
  }
  if (terme.texte.length < 3) return 0;
  if (texte.ferme)
    return motsDe(texte).some((mot) => mot.son === terme.son) ? 0.84 : 0;
  let haut = 0;
  const comparer = (mot: Mot) => {
    if (mot.vuPar !== terme.id) {
      mot.vuPar = terme.id;
      mot.note =
        mot.son === terme.son
          ? 0.84
          : (terme.son.length > 2 && mot.son.startsWith(terme.son)) ||
              (terme.nu && mot.son === terme.nu.son)
            ? 0.8
            : Math.max(
                faute(terme.texte, mot.texte, terme.lettres, mot.lettres),
                terme.texte.length > 3
                  ? faute(terme.son, mot.son, terme.entendu, mot.entendu)
                  : 0,
              );
    }
    haut = Math.max(haut, mot.note);
  };
  motsDe(texte).forEach(comparer);
  if (terme.texte.length > 4 && haut < 0.8) collesDe(texte).forEach(comparer);
  return haut;
}

// Petits mots qui n'empêchent jamais de trouver : « comment ajouter un étudiant », « madame Bemba ».
const PETITS_MOTS = new Set(
  'a ai au aux avec ce ces cette comment d dans de des du elle en est et faire fait faut il j je l la le les leur m ma madame mademoiselle me mes mlle mme mon monsieur mr n ne nous on ou par pas peut peux pour qu quand que quel quelle qui quoi s sa se ses son sur t un une veut veux vouloir y'.split(
    ' ',
  ),
);

let termes = 0;
function termeDe(texte: string): Terme {
  termes += 1;
  const chiffres = /\d/.test(texte);
  // « lappel », « dacces » : l'apostrophe oubliée.
  const nu =
    !chiffres && texte.length > 4 && /^[dl][aeiouyh]/.test(texte)
      ? motDe(texte.slice(1))
      : null;
  return { ...motDe(texte), id: termes, chiffres, nu };
}
function demander(requete: string): Demande {
  const tape = normaliser(requete).split(' ').filter(Boolean);
  // « 06 512 34 56 » est un seul numéro.
  const morceaux: string[] = [];
  tape.forEach((morceau, index) => {
    if (index && /^\d{1,3}$/.test(morceau) && /^\d{1,3}$/.test(tape[index - 1]))
      morceaux[morceaux.length - 1] += morceau;
    else morceaux.push(morceau);
  });
  const pleins = morceaux.filter((morceau) => !PETITS_MOTS.has(morceau));
  const voulus = pleins.length ? pleins : morceaux;
  const entier =
    voulus.length > 1 && voulus.every((morceau) => !/\d/.test(morceau))
      ? voulus.join('')
      : '';
  return {
    voulus: voulus.map(termeDe),
    enPlus: pleins.length
      ? morceaux.filter((morceau) => PETITS_MOTS.has(morceau)).map(termeDe)
      : [],
    entier: entier.length > 3 && entier.length < 25 ? termeDe(entier) : null,
  };
}

/** La meilleure note d'un mot tapé parmi les textes d'un élément ; à égalité, le premier texte (le nom) l'emporte. */
function meilleure(
  terme: Terme,
  textes: Texte[],
  comparer: (terme: Terme, texte: Texte) => number,
) {
  let haut = 0;
  for (let rang = 0; rang < textes.length; rang += 1)
    haut = Math.max(
      haut,
      comparer(terme, textes[rang]) - Math.min(rang, 10) * 0.002,
    );
  return haut;
}

const niveauDe = (note: number) =>
  note > 0.87 ? 4 : note > 0.74 ? 3 : note > 0.57 ? 2 : note > 0 ? 1 : 0;
const moyenne = (notes: number[]) =>
  notes.reduce((total, note) => total + note, 0) / notes.length;

/** 4 : c'est écrit ainsi ; 3 : ça se prononce pareil ; 2 : presque ; 1 : de loin ; 0,5 : une partie seulement ; 0 : rien. */
function peser(demande: Demande, textes: Texte[], ecritSeulement: boolean) {
  const plus =
    demande.enPlus.filter((terme) => meilleure(terme, textes, ecrit) > 0.94)
      .length * 0.004;
  const exactes = demande.voulus.map((terme) =>
    meilleure(terme, textes, ecrit),
  );
  const ensemble = demande.entier
    ? meilleure(demande.entier, textes, ecrit) - 0.02
    : 0;
  if (Math.min(...exactes) > 0.87)
    return { niveau: 4, points: moyenne(exactes) + plus };
  if (ensemble > 0.87) return { niveau: 4, points: ensemble + plus };
  if (ecritSeulement) return { niveau: 0, points: 0 };
  const notes = exactes.map((note, index) =>
    note > 0.87
      ? note
      : Math.max(note, meilleure(demande.voulus[index], textes, approchant)),
  );
  const niveau = niveauDe(Math.min(...notes));
  const proche = demande.entier
    ? meilleure(demande.entier, textes, approchant) - 0.02
    : 0;
  if (proche > 0.57 && niveauDe(proche) > niveau)
    return { niveau: niveauDe(proche), points: proche + plus };
  const surs = notes.filter((note) => note > 0.57).length;
  return {
    niveau:
      !niveau && notes.length > 1 && surs * 2 >= notes.length ? 0.5 : niveau,
    points: moyenne(notes) + plus,
  };
}

const VOISINS = 4;
const LOINTAINS = 12;

/** Ce qui correspond, le plus ressemblant d'abord, avec quelques noms voisins après les bons si on le veut. */
function trouver(requete: string, fiches: Textes[], large: boolean) {
  const demande = demander(requete);
  if (!demande.voulus.length) return null;
  const textes = fiches.map(textesDe);
  const seul =
    demande.voulus.length === 1 && !demande.voulus[0].chiffres
      ? demande.voulus[0].texte
      : '';
  const aussi = large && seul.length > 3;
  const mesurer = (ecritSeulement: boolean) =>
    textes
      .map((fiche, index) => ({
        index,
        ...peser(demande, fiche, ecritSeulement),
      }))
      .filter((ligne) => ligne.niveau > 0)
      .sort(
        (a, b) =>
          b.niveau - a.niveau || b.points - a.points || a.index - b.index,
      );
  // D'abord ce qui est écrit ainsi ; le reste seulement si on en a besoin.
  let trouvees = aussi ? [] : mesurer(true);
  if (!trouvees.length) trouvees = mesurer(false);
  if (!trouvees.length) return { niveau: 0, lignes: [] };
  const haut = trouvees[0].niveau;
  const niveau = (valeur: number) =>
    trouvees.filter((ligne) => ligne.niveau === valeur);
  const gardees =
    haut < 2
      ? niveau(haut).slice(0, LOINTAINS)
      : !large || !seul
        ? niveau(haut)
        : haut === 2
          ? [...niveau(2), ...niveau(1).slice(0, VOISINS)]
          : [
              ...trouvees.filter((ligne) => ligne.niveau > 2),
              ...niveau(2).slice(0, VOISINS),
            ];
  return { niveau: haut, lignes: gardees.map((ligne) => ligne.index) };
}

export type Fiche = { id: string; textes: Textes };

type Options = { max?: number; voisins?: boolean };

// Les fiches qui correspondent, la plus ressemblante d'abord, et à quel point :
// 4 écrit ainsi, 3 même son, 2 presque, 1 de loin, 0,5 en partie, 0 rien.
export function rechercheNotee(
  fiches: Fiche[],
  requete: string,
  { max = 500, voisins = false }: Options = {},
) {
  const trouvees = trouver(
    requete,
    fiches.map((fiche) => fiche.textes),
    voisins,
  );
  return {
    niveau: trouvees?.niveau ?? 0,
    ids: (trouvees?.lignes ?? [])
      .slice(0, max)
      .map((index) => fiches[index].id),
  };
}

// Par défaut, les meilleures seulement ; « voisins » ajoute quelques noms
// proches, pour les listes où l'on choisit une personne.
export const rechercheSouple = (
  fiches: Fiche[],
  requete: string,
  options: Options = {},
) => rechercheNotee(fiches, requete, options).ids;

// À quel point la demande ressemble à ces textes : 4 et plus quand c'est écrit
// ainsi, 0 quand rien n'y ressemble.
export function ressemblance(requete: string, ...textes: Textes) {
  const demande = demander(requete);
  if (!demande.voulus.length) return 0;
  const { niveau, points } = peser(demande, textesDe(textes), false);
  return niveau ? niveau + points / 10 : 0;
}

// Vrai quand la demande ressemble à l'un de ces textes, fautes comprises.
export const ressemble = (requete: string, ...textes: Textes) =>
  ressemblance(requete, ...textes) >= 2;

// Le mot tel qu'on l'entend : « valider » et « validé » se confondent.
export const sonorite = (mot: string) => motDe(mot).son;

// Quand on compte ou qu'on additionne, un nom seulement voisin ne se mélange pas
// aux bons : on garde, de deux recherches, celle qui ressemble le plus.
export const meilleureRecherche = <T extends { niveau: number; ids: string[] }>(
  ...recherches: T[]
) => {
  const haut = Math.max(...recherches.map((item) => item.niveau));
  return recherches.map((item) => (item.niveau === haut ? item.ids : []));
};

// Parmi des mots connus, celui qui ressemble le plus à un mot tapé.
export function plusProche(tape: string, connus: Iterable<string>) {
  const terme = termeDe(tape);
  let choisi = { mot: '', note: 0 };
  for (const connu of connus) {
    // À ressemblance égale, le mot qui s'écrit presque pareil : « note » est « notes » avant « notées ».
    const note =
      (motDe(connu).son === terme.son
        ? 0.85
        : approchant(terme, texteDe(connu))) -
      0.005 * distance(tape, connu, 9);
    if (note > 0.57 && note > choisi.note) choisi = { mot: connu, note };
  }
  return choisi.mot ? choisi : null;
}

// Le même nom à l'oreille, dans un sens ou dans l'autre : « Filipe Mabyala »
// et « MABIALA Philippe ».
export function memeNom(premier: string, second: string) {
  const entendu = (nom: string) =>
    normaliser(nom)
      .split(' ')
      .map((mot) => motDe(mot).son)
      .sort()
      .join(' ');
  return entendu(premier) === entendu(second);
}

// Range des lignes dans l'ordre trouvé par la recherche.
export function parRessemblance<T>(
  lignes: T[],
  ids: string[],
  cle: (ligne: T) => string,
) {
  const rang = new Map(ids.map((id, index) => [id, index]));
  const place = (ligne: T) => rang.get(cle(ligne)) ?? ids.length;
  return [...lignes].sort((a, b) => place(a) - place(b));
}

// Les lignes d'une page de résultats, dans l'ordre de ressemblance.
export const pageRangee = <T extends { id: string }>(
  lignes: T[],
  trouves: string[],
  skip: number,
  take: number,
) =>
  parRessemblance(lignes, trouves, (ligne) => ligne.id)
    .slice(skip, skip + take)
    .map((ligne) => ligne.id);

// Ce qu'on connaît d'une personne et qu'on peut taper pour la retrouver.
export const PERSONNE_CHERCHEE = {
  nom: true,
  prenom: true,
  telephone: true,
  matricule: true,
  quartier: true,
  ville: true,
} as const;
export const textesPersonne = (
  personne: Record<keyof typeof PERSONNE_CHERCHEE, string | null>,
): Textes => [
  `${personne.prenom} ${personne.nom}`,
  personne.matricule,
  personne.telephone,
  { ferme: personne.quartier },
  { ferme: personne.ville },
];

// Personnes (étudiants, candidats, personnes intéressées) qui correspondent à
// la saisie, la plus ressemblante d'abord.
export async function personnesNotees(
  prisma: PrismaService,
  requete: string,
  options: Options = {},
) {
  if (!normaliser(requete)) return { niveau: 0, ids: [] };
  const personnes = await prisma.personne.findMany({
    select: { id: true, ...PERSONNE_CHERCHEE },
    orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
  });
  return rechercheNotee(
    personnes.map((item) => ({ id: item.id, textes: textesPersonne(item) })),
    requete,
    options,
  );
}
export const personnesCorrespondantes = async (
  prisma: PrismaService,
  requete: string,
  options: Options = {},
) => (await personnesNotees(prisma, requete, options)).ids;
