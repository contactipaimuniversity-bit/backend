import { Injectable, Logger } from '@nestjs/common';
import {
  lireRecherche,
  MODE_EMPLOI_RECHERCHE,
  type Recherche,
} from './assistant.recherche';
import type { Question, Reponse } from './assistant.types';

// Le modèle de langage (Groq) comprend la demande écrite librement (fautes,
// abréviations, langage parlé) et la traduit : une question du catalogue, ou
// des critères de recherche. Le serveur vérifie ensuite les droits et calcule.
// Le modèle ne lit jamais la base et ne reçoit jamais les listes nominatives.

const URL_GROQ = 'https://api.groq.com/openai/v1/chat/completions';
// Modèles actifs chez Groq en décembre 2026 ; GROQ_MODELE et GROQ_MODELE_RAPIDE
// permettent d'en changer.
const MODELE_PAR_DEFAUT = 'openai/gpt-oss-120b';
const MODELE_RAPIDE_PAR_DEFAUT = 'openai/gpt-oss-20b';
const DELAI_MS = 9000;
// Le compte gratuit de Groq compte environ 8 000 tokens par minute et par
// modèle : réponses courtes, résultats gardés en mémoire, et pause quand la
// limite est atteinte.
const TOKENS_REPONSE = 500;
const MEMOIRE_MAX = 300;

export type Periode = { du: string; au: string; libelle: string };
export type Choix = {
  id: string | null;
  parametre: string | null;
  recherche: Recherche | null;
  periode: Periode | null;
};
export type Comprehension = { domaines: string[]; demande: string };
// Ce qui a été compris juste avant : sert à comprendre « et en L2 ? ».
export type Suite = { demande: string; traitement: string };
// Les référentiels réels, pour que le modèle recopie un libellé existant.
export type Referentiels = {
  classes: string[];
  filieres: string[];
  niveaux: string[];
  mois: string[];
};

const jourValide = (valeur: unknown) =>
  typeof valeur === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valeur)
    ? valeur
    : null;

export function lirePeriode(brut: unknown): Periode | null {
  if (!brut || typeof brut !== 'object') return null;
  const lu = brut as Record<string, unknown>;
  const du = jourValide(lu.du);
  const au = jourValide(lu.au) ?? du;
  if (!du || !au || du > au) return null;
  const libelle =
    typeof lu.libelle === 'string' && lu.libelle.trim()
      ? lu.libelle.trim().slice(0, 60)
      : du === au
        ? `le ${du.split('-').reverse().join('/')}`
        : `du ${du.split('-').reverse().join('/')} au ${au.split('-').reverse().join('/')}`;
  return { du, au, libelle };
}

const PRESENTATION =
  "Tu es l'assistant du logiciel de gestion d'un établissement d'enseignement supérieur (admissions, bourses, inscriptions, caisse, scolarité, dépenses, comptabilité, cours, notes, assiduité, personnel, paie). " +
  'Le personnel écrit comme il parle : fautes de frappe, accents oubliés, abréviations (insc, L1, IA, compta, scola), phrases incomplètes, plusieurs demandes à la fois. ' +
  "Comprends l'intention, pas les mots exacts.";

@Injectable()
export class ModeleLangage {
  private readonly logger = new Logger('Assistant');
  // Chaque modèle a sa propre limite chez Groq : chacun sa pause.
  private readonly pauses = new Map<string, number>();
  private readonly memoire = new Map<string, string>();

  // Un résultat déjà obtenu pour la même demande n'est pas redemandé.
  private async memorise(cle: string, calcul: () => Promise<string | null>) {
    const connu = this.memoire.get(cle);
    if (connu !== undefined) return connu;
    const valeur = await calcul();
    if (valeur === null) return null;
    if (this.memoire.size >= MEMOIRE_MAX)
      this.memoire.delete(this.memoire.keys().next().value as string);
    this.memoire.set(cle, valeur);
    return valeur;
  }

  get disponible(): boolean {
    return Boolean(process.env.GROQ_API_KEY?.trim());
  }

  private get principal() {
    return process.env.GROQ_MODELE?.trim() || MODELE_PAR_DEFAUT;
  }
  private get rapide() {
    return process.env.GROQ_MODELE_RAPIDE?.trim() || MODELE_RAPIDE_PAR_DEFAUT;
  }

  // Un appel, dans le temps qui reste (limite : l'échéance donnée).
  private async appeler(
    modele: string,
    messages: Array<{ role: string; content: string }>,
    json: boolean,
    echeance: number,
  ) {
    const cle = process.env.GROQ_API_KEY?.trim();
    const delai = Math.min(DELAI_MS, echeance - Date.now());
    if (!cle || delai < 1500 || Date.now() < (this.pauses.get(modele) ?? 0))
      return null;
    // Les modèles qui raisonnent avant de répondre : un raisonnement court
    // suffit et tient dans le délai.
    const raisonne = modele.startsWith('openai/gpt-oss');
    try {
      const reponse = await fetch(URL_GROQ, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cle}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: modele,
          temperature: 0,
          max_tokens: TOKENS_REPONSE,
          ...(raisonne ? { reasoning_effort: 'low' } : {}),
          messages,
          ...(json ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: AbortSignal.timeout(delai),
      });
      if (!reponse.ok) {
        if (reponse.status === 429) {
          // Limite atteinte : on attend le délai indiqué (une minute au plus).
          const attente = Number(reponse.headers.get('retry-after')) || 20;
          this.pauses.set(modele, Date.now() + Math.min(attente, 60) * 1000);
        }
        // Le début du message d'erreur de Groq (sans la clé) aide à comprendre.
        const detail = (
          await Promise.resolve()
            .then(() => reponse.text())
            .catch(() => '')
        ).slice(0, 200);
        this.logger.warn(
          `Groq (${modele}) a répondu ${reponse.status} ${detail}`.trim(),
        );
        return null;
      }
      const corps = (await reponse.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return corps.choices?.[0]?.message?.content?.trim() || null;
    } catch (erreur) {
      this.logger.warn(
        `Groq (${modele}) injoignable : ${erreur instanceof Error ? erreur.message : String(erreur)}`,
      );
      return null;
    }
  }

  // Le modèle principal, puis le rapide s'il est en pause (limite gratuite
  // atteinte) ou ne répond pas : mieux vaut un choix un peu moins fin
  // qu'un retour à la simple recherche par mots.
  private async appelerPrincipal(
    messages: Array<{ role: string; content: string }>,
    echeance: number,
  ) {
    return (
      (await this.appeler(this.principal, messages, true, echeance)) ??
      (await this.appeler(this.rapide, messages, true, echeance))
    );
  }

  // Le modèle rapide, puis le principal s'il est en pause ou ne répond pas.
  private async appelerRapide(
    messages: Array<{ role: string; content: string }>,
    echeance: number,
  ) {
    return (
      (await this.appeler(this.rapide, messages, true, echeance)) ??
      (await this.appeler(this.principal, messages, true, echeance))
    );
  }

  private static suiteEnClair(suite: Suite | null) {
    return suite
      ? `\n\nÉchange précédent — demande : « ${suite.demande} » ; compris comme : ${suite.traitement}. ` +
          'Si la nouvelle demande le prolonge (« et en L2 ? », « affiche leurs noms », « et le mois dernier ? », « pareil pour les boursiers »), complète-le avec elle ; sinon ignore-le.'
      : '';
  }

  // Premier temps : les domaines concernés et la demande remise au propre.
  async comprendre(
    texte: string,
    domaines: Array<{ nom: string; description: string }>,
    suite: Suite | null,
    echeance: number,
  ): Promise<Comprehension | null> {
    const demande = texte.slice(0, 400);
    const liste = domaines
      .map((domaine) => `- ${domaine.nom} : ${domaine.description}`)
      .join('\n');
    const contenu = await this.memorise(
      `comprendre|${demande.toLowerCase()}|${suite?.demande ?? ''}|${suite?.traitement ?? ''}`,
      () =>
        this.appelerRapide(
          [
            {
              role: 'system',
              content:
                `${PRESENTATION} ` +
                'Réponds uniquement en JSON : {"domaines": ["<nom exact>", …], "demande": "<la demande réécrite>"}. ' +
                'Domaines : de 1 à 3 noms exacts de la liste, du plus probable au moins probable ; tous ceux qui peuvent contenir la réponse. ' +
                'Demande réécrite : en français correct, complète (en tenant compte de l’échange précédent), sans rien ajouter qui n’y soit pas ; garde tels qu’écrits les noms de classes, de filières, de personnes, les matricules et les numéros (« IA L1 » reste « IA L1 »). ' +
                'Si la demande ne concerne pas l’établissement, renvoie {"domaines": [], "demande": "…"}.',
            },
            {
              role: 'user',
              content: `Domaines :\n${liste}${ModeleLangage.suiteEnClair(suite)}\n\nDemande : ${demande}`,
            },
          ],
          echeance,
        ),
    );
    if (!contenu) return null;
    try {
      const lu = JSON.parse(contenu) as {
        domaines?: unknown;
        demande?: unknown;
      };
      const noms = new Set(domaines.map((domaine) => domaine.nom));
      return {
        domaines: (Array.isArray(lu.domaines) ? lu.domaines : [])
          .filter(
            (nom): nom is string => typeof nom === 'string' && noms.has(nom),
          )
          .slice(0, 3),
        demande:
          typeof lu.demande === 'string' && lu.demande.trim()
            ? lu.demande.trim().slice(0, 400)
            : demande,
      };
    } catch {
      return null;
    }
  }

  // Second temps : la question du catalogue, ou des critères de recherche.
  async choisir(
    texte: string,
    questions: Question[],
    contexte: {
      suite: Suite | null;
      referentiels: Referentiels;
      aujourdhui: string;
      recherche: boolean;
      echeance: number;
    },
  ): Promise<Choix | null> {
    // Numéroté plutôt qu'identifié : le catalogue envoyé en est plus court.
    const catalogue = questions
      .map(
        (question, index) =>
          `${index + 1}. ${question.question}${question.parametre ? ` [${question.parametre.libelle.toLowerCase()}]` : ''}${question.periode ? ' [période]' : ''}`,
      )
      .join('\n');
    const { referentiels } = contexte;
    const references = [
      referentiels.classes.length &&
        `Classes : ${referentiels.classes.join(', ')}`,
      referentiels.filieres.length &&
        `Filières : ${referentiels.filieres.join(', ')}`,
      referentiels.niveaux.length &&
        `Niveaux : ${referentiels.niveaux.join(', ')}`,
      referentiels.mois.length &&
        `Mois de scolarité : ${referentiels.mois.join(', ')}`,
    ]
      .filter(Boolean)
      .join('\n');
    const demande = texte.slice(0, 400);
    const contenu = await this.memorise(
      `choix|${contexte.aujourdhui}|${questions.map((question) => question.id).join(',')}|${contexte.recherche}|${demande.toLowerCase()}|${contexte.suite?.traitement ?? ''}`,
      () =>
        this.appelerPrincipal(
          [
            {
              role: 'system',
              content:
                `${PRESENTATION} Nous sommes le ${reperesDates(contexte.aujourdhui)} (heure de Brazzaville). ` +
                'Traduis la demande en une seule réponse JSON, de l’une de ces formes :\n' +
                '1) Question du catalogue : {"numero": <numéro>, "parametre": "<valeur ou null>", "periode": {"du": "AAAA-MM-JJ", "au": "AAAA-MM-JJ", "libelle": "<ex. en mars 2026>"} ou null}. ' +
                'Choisis la question dont le sens correspond, même si les mots diffèrent (« notes » et « résultats », « payé » et « encaissé », « profs » et « enseignants »). ' +
                'Le paramètre (entre crochets) est recopié depuis les référentiels quand c’est une classe, une filière ou un mois ; pour un nom de personne, recopie le nom tel qu’écrit. ' +
                'Un nom qui figure parmi les classes ou les filières des référentiels n’est jamais un nom de personne : prends alors une question [classe] ou [filière]. ' +
                'Quand aucune question ne fait exactement le tri demandé mais qu’une question donne la liste qui contient la réponse (avec la colonne utile, par exemple le mode de paiement), choisis-la plutôt que rien. ' +
                'La période ne sert qu’aux questions marquées [période], quand la demande en cite une (hier, la semaine dernière, en mars, depuis la rentrée…).\n' +
                (contexte.recherche
                  ? `2) ${MODE_EMPLOI_RECHERCHE} Préfère la recherche quand la demande combine plusieurs critères sur les étudiants ou veut leurs noms et qu’aucune question ne fait exactement cela.\n`
                  : '') +
                `${contexte.recherche ? '3' : '2'}) Rien ne convient : {"numero": null}.\n` +
                'N’invente jamais de numéro ni de valeur absente des référentiels.',
            },
            {
              role: 'user',
              content: `Catalogue :\n${catalogue}\n\nRéférentiels :\n${references || '(aucun)'}${ModeleLangage.suiteEnClair(contexte.suite)}\n\nDemande : ${demande}`,
            },
          ],
          contexte.echeance,
        ),
    );
    if (!contenu) return null;
    try {
      const lu = JSON.parse(contenu) as {
        numero?: unknown;
        parametre?: unknown;
        periode?: unknown;
        recherche?: unknown;
      };
      const recherche = contexte.recherche ? lireRecherche(lu.recherche) : null;
      const numero = Number(lu.numero);
      const id =
        !recherche &&
        lu.numero !== null &&
        Number.isInteger(numero) &&
        numero >= 1 &&
        numero <= questions.length
          ? questions[numero - 1].id
          : null;
      const parametre =
        typeof lu.parametre === 'string' &&
        lu.parametre.trim() &&
        lu.parametre !== 'null'
          ? lu.parametre.trim().slice(0, 80)
          : null;
      return { id, parametre, recherche, periode: lirePeriode(lu.periode) };
    } catch {
      return null;
    }
  }

  // Une phrase plus naturelle, à partir du texte et des chiffres seulement.
  async formuler(
    question: Pick<Question, 'question'>,
    reponse: Reponse,
    echeance = Date.now() + DELAI_MS,
  ): Promise<string | null> {
    const chiffres = (reponse.chiffres ?? [])
      .map((chiffre) => `- ${chiffre.libelle} : ${chiffre.valeur}`)
      .join('\n');
    const contenu = `Question : ${question.question}\nRéponse : ${reponse.texte}${chiffres ? `\nChiffres :\n${chiffres}` : ''}`;
    return this.memorise(`phrase|${contenu}`, () =>
      this.appeler(
        this.rapide,
        [
          {
            role: 'system',
            content:
              'Tu reformules en français clair, en une à trois phrases, la réponse calculée par le logiciel de gestion. ' +
              "Reprends exactement les nombres et les montants donnés, écrits de la même façon, et n'en ajoute aucun. " +
              'Recopie tels quels les noms de classes, de filières, de matières et de personnes, sans article devant. ' +
              "N'ajoute aucune information, aucun conseil, aucune supposition. Pas de titre, pas de liste.",
          },
          {
            role: 'user',
            content: contenu,
          },
        ],
        false,
        echeance,
      ),
    );
  }
}

// Les dates usuelles calculées ici : le modèle les recopie au lieu de compter
// les jours lui-même (il place mal « cette semaine » ou « le mois dernier »).
// Les bornes sont incluses ; une semaine va du lundi au dimanche.
export function reperesDates(jour: string) {
  const JOUR = 86_400_000;
  const t = Date.parse(`${jour}T00:00:00Z`);
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const nomJour = new Date(t).toLocaleDateString('fr-FR', {
    weekday: 'long',
    timeZone: 'UTC',
  });
  const lundi = t - ((new Date(t).getUTCDay() + 6) % 7) * JOUR;
  const d = new Date(t);
  const debutMois = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const debutMoisPrecedent = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth() - 1,
    1,
  );
  return (
    `${nomJour} ${jour}. Repères (bornes incluses) : hier ${iso(t - JOUR)} ; ` +
    `cette semaine du ${iso(lundi)} au ${iso(lundi + 6 * JOUR)} ; ` +
    `la semaine dernière du ${iso(lundi - 7 * JOUR)} au ${iso(lundi - JOUR)} ; ` +
    `ce mois du ${iso(debutMois)} au ${iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - JOUR)} ; ` +
    `le mois dernier du ${iso(debutMoisPrecedent)} au ${iso(debutMois - JOUR)}`
  );
}
