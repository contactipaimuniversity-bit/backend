import type { Acteur } from '../common/acteur';
import { plusProche, ressemblance, sonorite } from '../common/recherche';
import type { Etudes, Question, Reponse } from './assistant.types';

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
    .replace(/\baujourd.?hui\b/g, 'aujourdhui')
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

type Interrogeable = Pick<Question, 'question' | 'motsCles'>;
type Lue = {
  titre: Set<string>;
  mots: Set<string>;
  racines: Set<string>;
  sons: Set<string>;
  cles: string[];
};

const auSingulier = (texte: string) => texte.replace(/(?<=\w{3})s\b/g, '');

// Ce qu'une question contient, préparé une fois.
const lues = new WeakMap<Interrogeable, Lue>();
function lire(question: Interrogeable): Lue {
  let lue = lues.get(question);
  if (!lue) {
    const cles = question.motsCles.map((cle) => auSingulier(normaliser(cle)));
    const titre = new Set(mots(question.question));
    const tous = new Set([
      ...titre,
      ...question.motsCles.flatMap((cle) => normaliser(cle).split(' ')),
    ]);
    lue = {
      titre,
      mots: tous,
      racines: new Set([...tous].map(racine)),
      sons: new Set([...tous].map(sonorite)),
      cles,
    };
    lues.set(question, lue);
  }
  return lue;
}

// « part » : ce que la question reprend de la demande, de 0 à 1.
export type Trouvaille<T> = { question: T; score: number; part: number };

// Les questions les plus proches d'un texte libre, de la meilleure à la moins
// bonne. Un mot rare (« congé », « caisse ») dit mieux de quoi l'on parle qu'un
// mot courant (« étudiant », « mois ») : il compte jusqu'à trois fois plus.
export function rechercher<T extends Interrogeable>(
  texte: string,
  catalogue: T[],
  limite = 6,
): Array<Trouvaille<T>> {
  const phrase = ` ${auSingulier(normaliser(texte))} `;
  const fiches = catalogue.map((question) => ({
    question,
    lue: lire(question),
  }));
  const demande = [...new Set(mots(texte))].map((mot) => {
    const fois = fiches.filter(
      ({ lue }) => lue.mots.has(mot) || lue.racines.has(racine(mot)),
    ).length;
    const rare = 1 - Math.log(fois || 1) / Math.log(fiches.length + 1);
    // La période est lue à part : elle ne dit pas de quoi l'on parle.
    return { mot, poids: !fois ? 0 : TEMPS.has(mot) ? 0.4 : 1 + 2 * rare };
  });
  const total = demande.reduce((somme, { poids }) => somme + poids, 0);
  return fiches
    .map(({ question, lue }) => {
      let score = 0;
      for (const { mot, poids } of demande)
        if (lue.mots.has(mot)) score += poids;
        else if (lue.sons.has(sonorite(mot))) score += poids * 0.9;
        else if (mot.length >= 4 && lue.racines.has(racine(mot)))
          score += poids * 0.6;
      const part = total ? score / total : 0;
      // Une expression entière (« date limite », « mobile money ») compte davantage.
      for (const cle of lue.cles)
        if (cle.includes(' ') && phrase.includes(` ${cle} `)) score += 2;
      // À égalité, la question la plus simple : celle qui dit le moins autre chose.
      if (score)
        score +=
          demande.filter(({ mot }) => lue.titre.has(mot)).length /
          (lue.titre.size + 1);
      return { question, score, part };
    })
    .filter((trouvaille) => trouvaille.score >= 1.2)
    .sort((premier, second) => second.score - premier.score)
    .slice(0, limite);
}

// La première question est la bonne quand elle reprend l'essentiel de la
// demande et se détache des autres. Sinon on propose, on ne devine pas.
export const seDetache = ([premiere, seconde]: Array<Trouvaille<unknown>>) =>
  Boolean(premiere) &&
  premiere.part >= 0.65 &&
  premiere.score - (seconde?.score ?? 0) >= 0.25;

const NOMS_MOIS =
  'janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre';
const contient = (phrase: string, mots: string) =>
  new RegExp(` (${mots}) `).test(phrase);

// Un détail de l'argent (par caisse, par classe…), ou celui qu'on attend encore :
// ces demandes ont leur propre question.
const DETAIL_ARGENT =
  'qui|par|chaque|chacune?|caissiere?s?|agents?|especes|liquide|mobile|momo|airtel|cheques?|virements?|classes?|filieres?|niveaux?|l1|l2|l3|dossiers?|candidats?|bours(?:e|es|ier|iers|iere|ieres)|frais|polos?|badges?|inscriptions?|inscrits?|jours?|doit|doivent|devait|devaient|devrait|reste|restent|attendus?|prevus?|fournisseurs?|depenses?|salaires?|paie|employes?|personnel|professeurs?|profs?';

const DETAIL_DEPENSE =
  'qui|par|chaque|categories?|fournisseurs?|demandes?|demandees?|demandent|accords?|attente|attend|attendent|refusees?|annulees?|acceptees?|validees?|prevues?|budgets?|especes|virements?|cheques?|recettes?|gagnee?s?|perdue?s?|temps|jours?|reste|restent|manquent?|plus|grosses?';

const DETAIL_PAIE =
  'qui|par|chaque|chacun|employes?|professeurs?|profs?|valider|verser|attente|reste|restent|retards?|augmentee?s?|primes?|retenues?|charges|cotisations?|brut|heures?|quand';

// « Novembre nous a fait encaisser combien ? », « combien a-t-on reçu cette
// année ? », « combien d'argent a été rendu ? » : la question sur l'argent.
function argentCite(texte: string): string | null {
  // « Doit-on », « a-t-on » : des mots séparés.
  const phrase = texte.replace(/-/g, ' ');
  const annee =
    contient(phrase, 'annees?|rentree') ||
    contient(phrase, `depuis (?:${NOMS_MOIS})`);
  const periode = contient(
    phrase,
    `${NOMS_MOIS}|hier|aujourd ?hui|semaine|mois|en 20\\d\\d`,
  );
  if (
    contient(
      phrase,
      'rendus?|rendues?|rembourser?|rembourses|remboursee?s?|remboursements?',
    ) &&
    contient(
      phrase,
      'argent|combien|sommes?|paiements?|etudiants?|eleves?|remboursements?',
    ) &&
    !contient(
      phrase,
      'comptes?|devoirs?|copies?|cartes?|livres?|fournisseurs?|personnel|professeurs?|profs?|employes?',
    )
  )
    return (periode && !contient(phrase, 'ce mois')) || annee
      ? 'remboursements-periode'
      : 'remboursements-mois';
  // « Combien on a payé de salaires en novembre ? » : la paie de ce mois-là.
  if (
    contient(phrase, 'salaires?|(?:la|de|des|les|derniere) paies?') &&
    contient(phrase, 'combien|total|totale|montant|somme') &&
    !contient(phrase, DETAIL_PAIE)
  )
    return annee ? 'masse-salariale-annee' : 'derniere-paie';
  // « Combien a-t-on dépensé en novembre ? » : l'argent sorti pour les dépenses.
  if (
    contient(phrase, 'depenser?|depenses|depensees?') &&
    contient(phrase, 'combien|total|totale|montant|somme') &&
    !contient(phrase, DETAIL_DEPENSE)
  )
    return 'decaissements-liste';
  const encaisse =
    contient(phrase, 'encaisser?|encaisses|encaissees?|encaissements?') ||
    (contient(phrase, 'combien') &&
      contient(
        phrase,
        '(?:a|ont|avons|avez|on) recu|(?:est|sont) (?:r?entree?s?)',
      ));
  if (
    !encaisse ||
    contient(phrase, DETAIL_ARGENT) ||
    contient(phrase, 'sortie?s?|annee (?:derniere|passee|precedente)')
  )
    return null;
  if (annee) return 'encaisse-mois-par-mois';
  if (periode) return 'encaisse-par-type-periode';
  return contient(phrase, 'tout|total|totale|debut')
    ? 'encaisse-depuis-le-debut'
    : null;
}

// Ce que la caisse demande tous les jours, compris sans hésiter : une question
// recopiée telle quelle, « qui n'a pas payé ? », « qui n'a pas payé novembre ? ».
export function questionDirecte<T extends Pick<Question, 'id' | 'question'>>(
  texte: string,
  catalogue: T[],
): T | null {
  const phrase = ` ${normaliser(texte)} `;
  const recopiee = catalogue.find(
    ({ question }) => ` ${normaliser(question)} ` === phrase,
  );
  if (recopiee) return recopiee;
  const argent = argentCite(phrase);
  if (argent) return catalogue.find(({ id }) => id === argent) ?? null;
  // Un autre argent que les mois des étudiants, ou un tableau par classe.
  if (
    contient(
      phrase,
      'dossiers?|candidats?|depenses?|fournisseurs?|factures?|salaires?|paie|employes?|personnel|professeurs?|profs?|heures?|frais|polos?|badges?|inscriptions?|inscrits?|bours(?:e|es|ier|iers|iere|ieres)|encaisses?|encaissements?|recus?|annees?|chaque|par',
    )
  )
    return null;
  const pasPaye =
    (contient(phrase, 'pas|jamais|rien|non|sans') &&
      contient(phrase, 'payer?|payes|payee?s?|regler?|regles')) ||
    contient(phrase, 'retards? de paiements?|impayes?');
  const paye =
    pasPaye ||
    (contient(phrase, 'payer?|payes|paient|doit|doivent|doive|regler?') &&
      !contient(phrase, 'combien'));
  // « Payé novembre » : le mois à payer ; « payé en novembre » : l'argent reçu ce mois-là.
  const duMois =
    contient(phrase, NOMS_MOIS) &&
    (pasPaye || !contient(phrase, `en (?:${NOMS_MOIS})`));
  // « Qui a payé hier, en novembre, cette semaine ? » : les paiements reçus.
  const recus =
    contient(phrase, 'paye|payes|payee?s?') &&
    / (qui|quels etudiants|quelles personnes|liste) /.test(phrase) &&
    contient(
      phrase,
      `hier|aujourdhui|semaine|ce mois|mois dernier|en (?:${NOMS_MOIS})`,
    );
  const id =
    paye && duMois
      ? 'mois-a-jour'
      : pasPaye
        ? 'retards-scolarite'
        : recus
          ? 'versements-periode'
          : null;
  return catalogue.find((question) => question.id === id) ?? null;
}

// Le mois à payer que cite une demande : celui de l'année écrite, sinon le plus proche d'aujourd'hui.
export function moisCite<T extends { libelle: string; dateLimite: Date }>(
  texte: string,
  calendrier: T[],
  maintenant: Date,
): T | null {
  const phrase = ` ${normaliser(texte)} `;
  const annee = / (20\d\d) /.exec(phrase)?.[1];
  const ecart = ({ dateLimite }: T) =>
    Math.abs(dateLimite.getTime() - maintenant.getTime());
  return (
    calendrier
      .filter(
        ({ libelle, dateLimite }) =>
          contient(phrase, normaliser(libelle).split(' ')[0]) &&
          (!annee || dateLimite.getUTCFullYear() === Number(annee)),
      )
      .sort((premier, second) => ecart(premier) - ecart(second))[0] ?? null
  );
}

// « En L1 », « en GL L2 », « en génie logiciel » : les études citées dans une demande.
export function etudesCitees(
  texte: string,
  niveaux: Array<{ code: string; libelle: string }>,
  filieres: Array<{ id: string; code: string; nom: string }>,
): Etudes | null {
  const phrase = ` ${normaliser(texte)} `;
  // Un code qui est aussi un petit mot (« ET ») ne compte qu'écrit en majuscules.
  const code = (valeur: string) => {
    const simple = normaliser(valeur);
    return (
      contient(phrase, simple) &&
      (!MOTS_VIDES.has(simple) || texte.includes(valeur.toUpperCase()))
    );
  };
  const sesNiveaux = niveaux.filter(
    (niveau) =>
      code(niveau.code) || contient(phrase, normaliser(niveau.libelle)),
  );
  // Le nom entier, même mal écrit ; un seul mot doit au moins sonner pareil.
  const sesFilieres = filieres.filter(
    (filiere) =>
      code(filiere.code) ||
      ressemblance(filiere.nom, texte) >=
        (mots(filiere.nom).length > 1 ? 2 : 3),
  );
  if (!sesNiveaux.length && !sesFilieres.length) return null;
  return {
    libelle: [
      sesFilieres.map((filiere) => filiere.nom).join(', '),
      sesNiveaux.map((niveau) => niveau.code).join(', '),
    ]
      .filter(Boolean)
      .join(' '),
    niveaux: sesNiveaux.map((niveau) => niveau.code),
    filiereIds: sesFilieres.map((filiere) => filiere.id),
  };
}

export type Nomme = { nom: string; prenom: string; employe?: boolean };
export type Lecture = { phrase: string; nom: string | null; employe: boolean };

// Relit une demande écrite trop vite : « conbien on a encaisé en novenbre »
// devient « combien on a encaissé en novembre », « conbien doi benba » devient
// « combien doit Bemba », et l'on sait que Bemba est le nom de quelqu'un.
export function relire(
  texte: string,
  catalogue: Interrogeable[],
  personnes: Nomme[],
): Lecture {
  const connus = vocabulaire(catalogue);
  const noms = new Map<string, string>();
  for (const { nom, prenom } of personnes)
    for (const mot of `${prenom} ${nom}`.split(/[\s'’-]+/))
      if (mot.length > 2) noms.set(normaliser(mot), mot);
  const nommes = new Set<string>();
  const phrase = texte
    .split(/(\s+|[’',.?!;:()«»"-]+)/)
    .map((bout) => {
      const mot = normaliser(bout);
      if (mot.length < 2 || /\d/.test(mot)) return bout;
      if (noms.has(mot)) {
        nommes.add(mot);
        return bout;
      }
      if (connus.has(mot)) return bout;
      // « detudiant », « largent » : l'apostrophe oubliée.
      const suite = /^[dlnsjmtc]./.test(mot) ? mot.slice(1) : '';
      const colle = suite.length > 3 && (connus.get(suite) ?? null);
      if (colle) return `${mot[0]}'${colle}`;
      const courant = plusProche(mot, connus.keys());
      const propre = mot.length > 3 ? plusProche(mot, noms.keys()) : null;
      if (propre && propre.note > (courant?.note ?? 0)) {
        nommes.add(propre.mot);
        return noms.get(propre.mot)!;
      }
      return courant ? connus.get(courant.mot)! : bout;
    })
    .join('');
  // La personne qui reprend le plus de mots de la demande ; seuls ses mots servent.
  let meilleurs: string[] = [];
  let employe = false;
  for (const personne of nommes.size ? personnes : []) {
    const siens = normaliser(`${personne.prenom} ${personne.nom}`).split(
      /[ -]/,
    );
    const repris = [...nommes].filter((mot) => siens.includes(mot));
    if (repris.length > meilleurs.length) {
      meilleurs = repris;
      employe = Boolean(personne.employe);
    }
  }
  return { phrase, nom: meilleurs.join(' ') || null, employe };
}

// Un mot que l'assistant ne connaît pas : une faute, ou le nom de quelqu'un.
export const aUnMotInconnu = (texte: string, catalogue: Interrogeable[]) =>
  normaliser(texte)
    .split(/[ -]/)
    .some(
      (mot) =>
        mot.length > 2 && !/\d/.test(mot) && !vocabulaire(catalogue).has(mot),
    );

// Les mots que l'assistant connaît, écrits comme il faut : les petits mots et
// les dates d'abord, puis ceux des questions.
const DATES =
  "aujourd'hui hier demain semaine semaines mois année années jour jours dernier dernière derniers dernières passé passée prochain prochaine prochains janvier février mars avril mai juin juillet août septembre octobre novembre décembre";
const TEMPS = new Set(DATES.split(' ').map(normaliser));
const ORDRES = 'liste cite montre donne affiche lesquels lesquelles';
let connu: { catalogue: Interrogeable[]; mots: Map<string, string> } | null =
  null;
function vocabulaire(catalogue: Interrogeable[]) {
  if (connu?.catalogue === catalogue) return connu.mots;
  const mots = new Map<string, string>();
  const ajouter = (textes: Iterable<string>) => {
    for (const texte of textes)
      for (const mot of texte
        .replace(/aujourd[’']hui/g, 'aujourdhui')
        .split(/[\s’',.?!;:()«»"…/-]+/)) {
        const simple = normaliser(mot);
        if (simple.length > 1 && !/\d/.test(simple) && !mots.has(simple))
          mots.set(simple, mot.toLowerCase());
      }
  };
  ajouter(MOTS_VIDES);
  ajouter([DATES, ORDRES]);
  ajouter(catalogue.map((question) => question.question));
  ajouter(catalogue.flatMap((question) => question.motsCles));
  connu = { catalogue, mots };
  return mots;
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
