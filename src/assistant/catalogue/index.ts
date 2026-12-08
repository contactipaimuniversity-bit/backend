import { DOMAINES, type Question } from '../assistant.types';
import { liste, nb } from '../assistant.outils';
import { questionsVisibles } from '../assistant.rules';
import { QUESTIONS_ACADEMIQUES } from './academique';
import { QUESTIONS_ADMISSIONS } from './admissions';
import { QUESTIONS_FINANCES } from './finances';
import { QUESTIONS_PILOTAGE } from './pilotage';
import { QUESTIONS_PLUS_ACADEMIQUES } from './plus-academique';
import { QUESTIONS_PLUS_ADMISSIONS } from './plus-admissions';
import { QUESTIONS_PLUS_CAISSE } from './plus-caisse';
import { QUESTIONS_PLUS_COMPLEMENTS } from './plus-complements';
import { QUESTIONS_PLUS_GESTION } from './plus-gestion';
import { QUESTIONS_PLUS_RH } from './plus-rh';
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
  ...QUESTIONS_PLUS_ADMISSIONS,
  ...QUESTIONS_PLUS_CAISSE,
  ...QUESTIONS_PLUS_GESTION,
  ...QUESTIONS_PLUS_ACADEMIQUES,
  ...QUESTIONS_PLUS_RH,
  ...QUESTIONS_PLUS_COMPLEMENTS,
].sort(
  (premier, second) =>
    DOMAINES.indexOf(premier.domaine) - DOMAINES.indexOf(second.domaine),
);
