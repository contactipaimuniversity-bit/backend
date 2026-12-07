import { DOMAINES, type Question } from '../assistant.types';
import { liste, nb } from '../assistant.outils';
import { questionsVisibles } from '../assistant.rules';
import { QUESTIONS_ACADEMIQUES } from './academique';
import { QUESTIONS_ADMISSIONS } from './admissions';
import { QUESTIONS_FINANCES } from './finances';
import { QUESTIONS_PILOTAGE } from './pilotage';
import { QUESTIONS_RH } from './rh';

const AIDE: Question = {
  id: 'que-puis-je-demander',
  domaine: 'Pilotage',
  question: "Que puis-je demander à l'assistant ?",
  motsCles: [
    'aide',
    'assistant',
    'demander',
    'questions',
    'possible',
    'droits',
  ],
  droits: [],
  repondre({ acteur }) {
    const visibles = questionsVisibles(acteur, CATALOGUE);
    return Promise.resolve({
      texte: `Vous pouvez poser ${nb(visibles.length)} des ${nb(CATALOGUE.length)} questions du catalogue, selon les fonctionnalités attribuées à votre poste.`,
      liste: liste(
        ['Domaine', 'Questions'],
        DOMAINES.map((domaine) => [
          domaine,
          nb(
            visibles.filter((question) => question.domaine === domaine).length,
          ),
        ]).filter((ligne) => ligne[1] !== '0'),
      ),
    });
  },
};

// Le catalogue complet, dans l'ordre des domaines.
export const CATALOGUE: Question[] = [
  AIDE,
  ...QUESTIONS_PILOTAGE,
  ...QUESTIONS_ADMISSIONS,
  ...QUESTIONS_FINANCES,
  ...QUESTIONS_ACADEMIQUES,
  ...QUESTIONS_RH,
].sort(
  (premier, second) =>
    DOMAINES.indexOf(premier.domaine) - DOMAINES.indexOf(second.domaine),
);
