import { Injectable, Logger } from '@nestjs/common';
import type { Question, Reponse } from './assistant.types';

// Le modèle de langage (Groq) ne fait que deux choses : reconnaître, parmi les
// intitulés du catalogue, la question qui correspond au texte (le serveur
// vérifie ensuite les droits) ; puis reformuler la réponse calculée par le
// serveur. Il ne lit jamais la base et ne reçoit jamais les listes nominatives.

const URL_GROQ = 'https://api.groq.com/openai/v1/chat/completions';
// Modèle actif chez Groq en décembre 2026 ; GROQ_MODELE permet d'en changer.
const MODELE_PAR_DEFAUT = 'openai/gpt-oss-120b';
const DELAI_MS = 8000;
// Le compte gratuit de Groq compte environ 8 000 tokens par minute : réponses
// courtes, résultats gardés en mémoire, et pause quand la limite est atteinte.
const TOKENS_REPONSE = 400;
const MEMOIRE_MAX = 300;

export type Choix = { id: string | null; parametre: string | null };

@Injectable()
export class ModeleLangage {
  private readonly logger = new Logger('Assistant');
  private pauseJusqua = 0;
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

  private async appeler(
    messages: Array<{ role: string; content: string }>,
    json: boolean,
  ) {
    const cle = process.env.GROQ_API_KEY?.trim();
    if (!cle || Date.now() < this.pauseJusqua) return null;
    const modele = process.env.GROQ_MODELE?.trim() || MODELE_PAR_DEFAUT;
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
        signal: AbortSignal.timeout(DELAI_MS),
      });
      if (!reponse.ok) {
        if (reponse.status === 429) {
          // Limite atteinte : on attend le délai indiqué (une minute au plus).
          const attente = Number(reponse.headers.get('retry-after')) || 20;
          this.pauseJusqua = Date.now() + Math.min(attente, 60) * 1000;
        }
        this.logger.warn(`Groq a répondu ${reponse.status}`);
        return null;
      }
      const corps = (await reponse.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return corps.choices?.[0]?.message?.content?.trim() || null;
    } catch (erreur) {
      this.logger.warn(
        `Groq injoignable : ${erreur instanceof Error ? erreur.message : String(erreur)}`,
      );
      return null;
    }
  }

  // La question du catalogue (parmi celles permises) qui correspond au texte.
  async choisir(texte: string, questions: Question[]): Promise<Choix | null> {
    // Numéroté plutôt qu'identifié : le catalogue envoyé en est plus court.
    const catalogue = questions
      .map(
        (question, index) =>
          `${index + 1}. ${question.question}${question.parametre ? ` (${question.parametre.libelle.toLowerCase()})` : ''}`,
      )
      .join('\n');
    const demande = texte.slice(0, 300);
    const contenu = await this.memorise(
      `choix|${questions.length}|${demande.toLowerCase()}`,
      () =>
        this.appeler(
          [
            {
              role: 'system',
              content:
                "Tu aides le personnel d'un établissement d'enseignement supérieur à retrouver une question dans un catalogue. " +
                'Réponds uniquement en JSON : {"numero": <numéro>, "parametre": "<valeur ou null>"}. ' +
                'Choisis le numéro de la question du catalogue qui correspond le mieux à la demande. ' +
                'Si la demande porte sur le même sujet qu’une question sans lui correspondre mot pour mot (par exemple « les notes d’une classe » et « les résultats d’une classe »), choisis la plus proche de ce sujet. ' +
                'Si aucune question ne porte sur ce sujet, renvoie {"numero": null, "parametre": null}. ' +
                "Le paramètre est le nom d'un étudiant ou d'un employé, une classe ou un mois cité dans la demande, recopié tel quel ; sinon null. " +
                "N'invente jamais de numéro.",
            },
            {
              role: 'user',
              content: `Catalogue :\n${catalogue}\n\nDemande : ${demande}`,
            },
          ],
          true,
        ),
    );
    if (!contenu) return null;
    try {
      const lu = JSON.parse(contenu) as {
        numero?: unknown;
        parametre?: unknown;
      };
      const numero = Number(lu.numero);
      const id =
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
      return { id, parametre };
    } catch {
      return null;
    }
  }

  // Une phrase plus naturelle, à partir du texte et des chiffres seulement.
  async formuler(question: Question, reponse: Reponse): Promise<string | null> {
    const chiffres = (reponse.chiffres ?? [])
      .map((chiffre) => `- ${chiffre.libelle} : ${chiffre.valeur}`)
      .join('\n');
    const contenu = `Question : ${question.question}\nRéponse : ${reponse.texte}${chiffres ? `\nChiffres :\n${chiffres}` : ''}`;
    return this.memorise(`phrase|${contenu}`, () =>
      this.appeler(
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
      ),
    );
  }
}
