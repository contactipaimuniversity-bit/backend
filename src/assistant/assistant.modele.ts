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

export type Choix = { id: string | null; parametre: string | null };

@Injectable()
export class ModeleLangage {
  private readonly logger = new Logger('Assistant');

  get disponible(): boolean {
    return Boolean(process.env.GROQ_API_KEY?.trim());
  }

  private async appeler(
    messages: Array<{ role: string; content: string }>,
    json: boolean,
  ) {
    const cle = process.env.GROQ_API_KEY?.trim();
    if (!cle) return null;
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
          max_tokens: raisonne ? 1500 : 300,
          ...(raisonne ? { reasoning_effort: 'low' } : {}),
          messages,
          ...(json ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: AbortSignal.timeout(DELAI_MS),
      });
      if (!reponse.ok) {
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
    const catalogue = questions
      .map(
        (question) =>
          `${question.id} | ${question.question}${question.parametre ? ` | paramètre : ${question.parametre.libelle}` : ''}`,
      )
      .join('\n');
    const contenu = await this.appeler(
      [
        {
          role: 'system',
          content:
            "Tu aides le personnel d'un établissement d'enseignement supérieur à retrouver une question dans un catalogue. " +
            'Réponds uniquement en JSON : {"id": "<identifiant>", "parametre": "<valeur ou null>"}. ' +
            "Choisis l'identifiant de la question du catalogue qui correspond le mieux à la demande. " +
            'Si aucune question ne correspond vraiment, renvoie {"id": null, "parametre": null}. ' +
            "Le paramètre est le nom d'un étudiant ou d'un employé, une classe ou un mois cité dans la demande, recopié tel quel ; sinon null. " +
            "N'invente jamais d'identifiant.",
        },
        {
          role: 'user',
          content: `Catalogue :\n${catalogue}\n\nDemande : ${texte.slice(0, 300)}`,
        },
      ],
      true,
    );
    if (!contenu) return null;
    try {
      const lu = JSON.parse(contenu) as { id?: unknown; parametre?: unknown };
      const id =
        typeof lu.id === 'string' &&
        questions.some((question) => question.id === lu.id)
          ? lu.id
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
    return this.appeler(
      [
        {
          role: 'system',
          content:
            'Tu reformules en français clair, en une à trois phrases, la réponse calculée par le logiciel de gestion. ' +
            "Reprends exactement les nombres et les montants donnés, écrits de la même façon, et n'en ajoute aucun. " +
            "N'ajoute aucune information, aucun conseil, aucune supposition. Pas de titre, pas de liste.",
        },
        {
          role: 'user',
          content: `Question : ${question.question}\nRéponse : ${reponse.texte}${chiffres ? `\nChiffres :\n${chiffres}` : ''}`,
        },
      ],
      false,
    );
  }
}
