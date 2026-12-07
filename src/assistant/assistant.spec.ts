import { ForbiddenException } from '@nestjs/common';
import { isAccessPermission } from '../auth/access-control';
import type { Acteur } from '../common/acteur';
import {
  peutPoser,
  questionsVisibles,
  rechercher,
  reformulationFidele,
} from './assistant.rules';
import { DOMAINES } from './assistant.types';
import { CATALOGUE } from './catalogue';
import { AssistantService } from './assistant.service';
import { ModeleLangage } from './assistant.modele';

// Le service s'appuie sur des services qui chargent le client Prisma : on les
// remplace, les tests ne touchent à aucune base de données.
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../depenses/finances.service', () => ({
  FinancesService: class {},
}));
jest.mock('../rapports/suivi-finances.service', () => ({
  SuiviFinancesService: class {},
}));
jest.mock('../frais-scolarite/frais-scolarite.situation', () => ({
  lireSituationsScolarite: jest.fn(() => Promise.resolve([])),
}));

const acteur = (permissions: string[], role = 'employe'): Acteur => ({
  id: 'compte-1',
  nom: 'Compte de test',
  role,
  permissions,
});

// Droits représentatifs des postes de l'établissement.
const CAISSE = acteur([
  'view:payments',
  'edit:payments',
  'view:enrollments',
  'view:scholarships',
  'view:reports',
  'view:tuition-adjustments',
  'view:tuition-settings',
  'view:dashboard-collected',
  'view:dashboard-receivables',
  'view:expenses',
]);
const ACADEMIQUE = acteur([
  'view:academics',
  'edit:academics',
  'view:teaching',
  'view:grades',
  'view:deliberations',
  'view:academic-stats',
  'view:enrollments',
  'view:scholarships',
  'view:people',
  'view:hr',
  'view:expenses',
]);
const ENSEIGNANT = acteur(['view:teaching', 'view:grades']);
const SANS_DROIT = acteur([]);
const ADMIN = acteur([], 'admin');

const ids = (personne: Acteur) =>
  new Set(
    questionsVisibles(personne, CATALOGUE).map((question) => question.id),
  );
const domaines = (personne: Acteur) =>
  new Set(
    questionsVisibles(personne, CATALOGUE).map((question) => question.domaine),
  );

describe('catalogue de l’assistant', () => {
  it('compte plus de 100 questions, toutes distinctes', () => {
    expect(CATALOGUE.length).toBeGreaterThanOrEqual(100);
    expect(new Set(CATALOGUE.map((question) => question.id)).size).toBe(
      CATALOGUE.length,
    );
    expect(new Set(CATALOGUE.map((question) => question.question)).size).toBe(
      CATALOGUE.length,
    );
  });

  it('ne lie chaque question qu’à des droits et des écrans qui existent', () => {
    for (const question of CATALOGUE) {
      expect(DOMAINES).toContain(question.domaine);
      for (const droit of question.droits)
        expect(isAccessPermission(droit)).toBe(true);
      // Une question sans droit est ouverte à tous : elle doit le rester volontairement.
      if (!question.droits.length && !question.adminSeulement)
        expect(['que-puis-je-demander', 'mon-evaluation']).toContain(
          question.id,
        );
      if (question.ecran)
        expect(question.ecran.chemin.startsWith('/')).toBe(true);
    }
  });
});

describe('filtrage des questions par habilitation', () => {
  it('donne tout à l’administrateur, y compris ce qui lui est réservé', () => {
    expect(ids(ADMIN).size).toBe(CATALOGUE.length);
    expect(ids(ADMIN).has('derniere-sauvegarde')).toBe(true);
  });

  it('réserve aux administrateurs ce qui ne se délègue pas, même avec tous les droits', () => {
    const tousLesDroits = acteur([
      ...new Set(CATALOGUE.flatMap((question) => question.droits)),
    ]);
    for (const id of [
      'derniere-sauvegarde',
      'corbeille',
      'acces-refuses',
      'utilisateurs-par-poste',
    ])
      expect(ids(tousLesDroits).has(id)).toBe(false);
  });

  it('n’ouvre à un compte sans droit que les questions ouvertes à tous', () => {
    expect([...ids(SANS_DROIT)].sort()).toEqual([
      'mon-evaluation',
      'que-puis-je-demander',
    ]);
  });

  it('ferme les paiements, la caisse, la comptabilité et la paie au responsable académique', () => {
    const vues = domaines(ACADEMIQUE);
    for (const domaine of [
      'Caisse et paiements',
      'Comptabilité',
      'Paie',
    ] as const)
      expect(vues.has(domaine)).toBe(false);
    for (const id of [
      'reste-a-recouvrer',
      'situation-etudiant',
      'retards-scolarite',
      'mois-a-jour',
    ])
      expect(ids(ACADEMIQUE).has(id)).toBe(false);
    for (const id of [
      'resultats-classe',
      'alerte-absences',
      'notes-manquantes',
      'retenue-bulletins',
    ])
      expect(ids(ACADEMIQUE).has(id)).toBe(true);
  });

  it('donne la caisse à la caisse, sans la paie, le jury ni la validation des remises', () => {
    for (const id of [
      'encaisse-aujourdhui',
      'paiements-etudiant',
      'reste-a-recouvrer',
      'mois-a-jour',
    ])
      expect(ids(CAISSE).has(id)).toBe(true);
    for (const id of [
      'derniere-paie',
      'resultats-classe',
      'remises-en-attente',
      'journal-aujourdhui',
      'effectif-personnel',
    ])
      expect(ids(CAISSE).has(id)).toBe(false);
  });

  it('limite l’enseignant à ses cours, ses heures et ses évaluations', () => {
    for (const id of [
      'mes-cours',
      'mes-heures-du-mois',
      'cours-aujourdhui',
      'notes-manquantes',
    ])
      expect(ids(ENSEIGNANT).has(id)).toBe(true);
    for (const domaine of [
      'Caisse et paiements',
      'Scolarité',
      'Paie',
      'Ressources humaines',
      'Comptabilité',
    ] as const)
      expect(
        questionsVisibles(ENSEIGNANT, CATALOGUE).filter(
          (question) =>
            question.domaine === domaine && question.id !== 'mon-evaluation',
        ),
      ).toEqual([]);
    expect(ids(ENSEIGNANT).has('charge-enseignants')).toBe(false);
  });

  it('suffit d’un seul des droits d’une question', () => {
    expect(
      peutPoser(acteur(['view:dashboard-collected']), {
        droits: ['view:payments', 'view:dashboard-collected'],
      }),
    ).toBe(true);
    expect(
      peutPoser(acteur(['edit:payments']), { droits: ['view:payments'] }),
    ).toBe(false);
  });
});

describe('service de l’assistant', () => {
  // Une base factice qui échoue dès qu'on la lit : une question refusée ne doit rien lire.
  const baseInterdite = new Proxy(
    {},
    {
      get: () =>
        new Proxy(
          {},
          {
            get: () => () => {
              throw new Error('Lecture de la base interdite dans ce test');
            },
          },
        ),
    },
  );
  const sansModele = {
    disponible: false,
    choisir: jest.fn(),
    formuler: jest.fn(),
  };
  const service = (prisma: unknown, modele: unknown = sansModele) =>
    new AssistantService(
      prisma as never,
      {} as never,
      {} as never,
      modele as never,
    );

  it('refuse poliment, côté serveur, une question hors des droits sans rien lire', async () => {
    await expect(
      service(baseInterdite).repondre(ACADEMIQUE, 'encaisse-aujourdhui'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service(baseInterdite).repondre(CAISSE, 'derniere-paie'),
    ).rejects.toThrow(
      'ne fait pas partie des fonctionnalités attribuées à votre poste',
    );
    await expect(
      service(baseInterdite).options(ENSEIGNANT, 'mois-a-jour'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('ne renvoie au catalogue que les questions permises, sans leur calcul', () => {
    const { questions, total } = service(baseInterdite).catalogue(CAISSE);
    expect(total).toBe(CATALOGUE.length);
    expect(questions.map((question) => question.id)).toEqual([...ids(CAISSE)]);
    expect(questions[0]).not.toHaveProperty('repondre');
    expect(questions[0]).not.toHaveProperty('droits');
  });

  it('dit poliment qu’une demande libre relève d’un domaine fermé', async () => {
    const resultat = await service(baseInterdite).demander(
      ACADEMIQUE,
      "Combien a-t-on encaissé aujourd'hui à la caisse ?",
    );
    expect(resultat).toMatchObject({ trouve: false, refus: true });
    expect(resultat).not.toHaveProperty('reponse');
  });

  it('refuse, sans rien lire, un choix du modèle hors des droits', async () => {
    const modele = {
      disponible: true,
      choisir: jest.fn(() =>
        Promise.resolve({ id: 'derniere-paie', parametre: null }),
      ),
      formuler: jest.fn(),
    };
    const resultat = await service(baseInterdite, modele).demander(
      ENSEIGNANT,
      'combien coûte la paie',
    );
    expect(modele.choisir).toHaveBeenCalledWith(
      'combien coûte la paie',
      CATALOGUE,
    );
    expect(resultat).toMatchObject({ trouve: false, refus: true });
    expect(resultat).not.toHaveProperty('reponse');
  });

  it('répond quand le modèle choisit une question permise', async () => {
    const modele = {
      disponible: true,
      choisir: jest.fn(() =>
        Promise.resolve({ id: 'que-puis-je-demander', parametre: null }),
      ),
      formuler: jest.fn(() => Promise.resolve(null)),
    };
    const prisma = {
      employe: { findUnique: jest.fn(() => Promise.resolve(null)) },
    };
    const resultat = await service(prisma, modele).demander(
      ENSEIGNANT,
      'que sais-tu faire',
    );
    expect(resultat).toMatchObject({
      trouve: true,
      question: { id: 'que-puis-je-demander' },
    });
  });

  it('ne montre à un enseignant que ses propres cours', async () => {
    const findMany = jest.fn(() => Promise.resolve([]));
    const prisma = {
      employe: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            id: 'employe-7',
            categorie: 'ENSEIGNANT_VACATAIRE',
          }),
        ),
      },
      anneeAcademique: {
        findFirst: jest.fn(() =>
          Promise.resolve({ id: 'annee-1', libelle: '2026-2027' }),
        ),
      },
      creneau: { findMany },
    };
    await service(prisma).repondre(ENSEIGNANT, 'cours-aujourdhui');
    const [[restreint]] = findMany.mock.calls as unknown as [
      [{ where: { cours: { enseignantId?: string } } }],
    ];
    expect(restreint.where.cours.enseignantId).toBe('employe-7');
  });

  it('ne restreint pas la scolarité, qui voit tous les cours', async () => {
    const findMany = jest.fn(() => Promise.resolve([]));
    const prisma = {
      employe: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            id: 'employe-7',
            categorie: 'ENSEIGNANT_PERMANENT',
          }),
        ),
      },
      anneeAcademique: {
        findFirst: jest.fn(() =>
          Promise.resolve({ id: 'annee-1', libelle: '2026-2027' }),
        ),
      },
      creneau: { findMany },
    };
    await service(prisma).repondre(ACADEMIQUE, 'cours-aujourdhui');
    const [[appel]] = findMany.mock.calls as unknown as [
      [{ where: { cours: object } }],
    ];
    expect(appel.where.cours).not.toHaveProperty('enseignantId');
  });

  it("n'envoie jamais au modèle une réponse sur une personne nommée", async () => {
    const modele = {
      disponible: true,
      choisir: jest.fn(),
      formuler: jest.fn(() => Promise.resolve('texte')),
    };
    const prisma = {
      employe: { findUnique: jest.fn(() => Promise.resolve(null)) },
      personne: { findMany: jest.fn(() => Promise.resolve([])) },
    };
    await service(prisma, modele).repondre(
      CAISSE,
      'paiements-etudiant',
      'Nom inconnu',
    );
    expect(modele.formuler).not.toHaveBeenCalled();
  });
});

describe('recherche et reformulation', () => {
  it('retrouve une question à partir de mots courants', () => {
    expect(
      rechercher("combien a-t-on encaissé aujourd'hui", CATALOGUE)[0]?.question
        .id,
    ).toBe('encaisse-aujourdhui');
    expect(
      rechercher('quels contrats arrivent à échéance', CATALOGUE)[0]?.question
        .id,
    ).toBe('contrats-a-echeance');
  });

  it('ne garde une reformulation que si elle reprend les mêmes chiffres', () => {
    const reponse = {
      texte: '12 étudiants sont inscrits, pour 1 250 000 F encaissés.',
      chiffres: [{ libelle: 'Reste', valeur: '300 F' }],
    };
    expect(
      reformulationFidele(
        reponse,
        'On compte 12 inscrits et 1 250 000 F encaissés ; il reste 300 F.',
      ),
    ).toBe(true);
    expect(
      reformulationFidele(
        reponse,
        'On compte 13 inscrits et 1 250 000 F encaissés.',
      ),
    ).toBe(false);
    expect(reformulationFidele(reponse, 'On compte 12 inscrits.')).toBe(false);
  });
});

describe('modèle de langage', () => {
  const questions = CATALOGUE.slice(0, 3);
  const repondPar = (contenu: string, status = 200) =>
    jest.fn(() =>
      Promise.resolve({
        ok: status === 200,
        status,
        headers: new Headers({ 'retry-after': '30' }),
        json: () =>
          Promise.resolve({ choices: [{ message: { content: contenu } }] }),
      }),
    );
  const fetchOrigine = global.fetch;
  beforeEach(() => {
    process.env.GROQ_API_KEY = 'cle-de-test';
  });
  afterEach(() => {
    global.fetch = fetchOrigine;
    delete process.env.GROQ_API_KEY;
  });

  it('traduit le numéro choisi en question, et rejette un numéro inconnu', async () => {
    global.fetch = repondPar('{"numero": 2, "parametre": null}') as never;
    await expect(
      new ModeleLangage().choisir('demande', questions),
    ).resolves.toEqual({ id: questions[1].id, parametre: null });
    global.fetch = repondPar('{"numero": 99, "parametre": null}') as never;
    await expect(
      new ModeleLangage().choisir('demande', questions),
    ).resolves.toEqual({ id: null, parametre: null });
  });

  it('ne redemande pas la même chose, et se met en pause après une limite atteinte', async () => {
    const modele = new ModeleLangage();
    const fetch = repondPar('{"numero": 1, "parametre": null}');
    global.fetch = fetch as never;
    await modele.choisir('même demande', questions);
    await modele.choisir('même demande', questions);
    expect(fetch).toHaveBeenCalledTimes(1);
    const limite = repondPar('', 429);
    global.fetch = limite as never;
    await expect(modele.choisir('autre', questions)).resolves.toBeNull();
    await expect(modele.choisir('encore une', questions)).resolves.toBeNull();
    expect(limite).toHaveBeenCalledTimes(1);
  });
});
