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
import { ModeleLangage, lirePeriode, reperesDates } from './assistant.modele';
import {
  droitsManquants,
  lireRecherche,
  memeLibelle,
} from './assistant.recherche';

// Questions personnelles : ouvertes à tous, limitées au dossier de la personne connectée.
const PERSONNELLES = [
  'mes-bulletins',
  'mes-conges',
  'mon-contrat',
  'mon-evaluation',
];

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
        expect([...PERSONNELLES, 'que-puis-je-demander']).toContain(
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
    expect([...ids(SANS_DROIT)].sort()).toEqual(
      [...PERSONNELLES, 'que-puis-je-demander'].sort(),
    );
  });

  it('ferme les paiements, la caisse, la comptabilité et la paie au responsable académique', () => {
    const vues = new Set(
      questionsVisibles(ACADEMIQUE, CATALOGUE)
        .filter((question) => !PERSONNELLES.includes(question.id))
        .map((question) => question.domaine),
    );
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
            question.domaine === domaine && !PERSONNELLES.includes(question.id),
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
    comprendre: jest.fn(),
    choisir: jest.fn(),
    formuler: jest.fn(),
  };
  // Les référentiels (classes, filières, niveaux, mois) aident le modèle à
  // comprendre ; toute autre lecture est interdite.
  const referentielsSeulement = () => {
    const vide = {
      findMany: () => Promise.resolve([]),
      findFirst: () => Promise.resolve(null),
      findUnique: () => Promise.resolve(null),
    };
    const permises: Record<string, unknown> = {
      employe: vide,
      anneeAcademique: vide,
      classe: vide,
      filiere: vide,
      niveau: vide,
      moisScolarite: vide,
    };
    return new Proxy(
      {},
      {
        get: (_cible, table: string) =>
          permises[table] ??
          new Proxy(
            {},
            {
              get: () => () => {
                throw new Error(`Lecture interdite : ${table}`);
              },
            },
          ),
      },
    );
  };
  const modeleQuiChoisit = (choix: object) => ({
    disponible: true,
    comprendre: jest.fn(() =>
      Promise.resolve({ domaines: ['Paie'], demande: 'demande comprise' }),
    ),
    choisir: jest.fn(() =>
      Promise.resolve({
        id: null,
        parametre: null,
        recherche: null,
        periode: null,
        ...choix,
      }),
    ),
    formuler: jest.fn(() => Promise.resolve(null)),
  });
  const service = (prisma: unknown, modele: unknown = sansModele) =>
    new AssistantService(
      prisma as never,
      {} as never,
      {} as never,
      modele as never,
      // Sans modèle d'embeddings : la recherche par mots, comme avant.
      { proches: () => Promise.resolve(null) } as never,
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
    const modele = modeleQuiChoisit({ id: 'derniere-paie' });
    const resultat = await service(referentielsSeulement(), modele).demander(
      ENSEIGNANT,
      'combien coûte la paie',
    );
    // Le modèle choisit parmi les questions des domaines compris, permises ou non.
    const [[texte, candidates]] = modele.choisir.mock.calls as unknown as [
      [string, Array<{ domaine: string }>],
    ];
    expect(texte).toBe('demande comprise');
    expect(new Set(candidates.map((question) => question.domaine))).toEqual(
      new Set(['Paie']),
    );
    expect(resultat).toMatchObject({ trouve: false, refus: true });
    expect(resultat).not.toHaveProperty('reponse');
  });

  it('répond quand le modèle choisit une question permise, et renvoie la suite de l’échange', async () => {
    const modele = modeleQuiChoisit({ id: 'que-puis-je-demander' });
    const resultat = await service(referentielsSeulement(), modele).demander(
      ENSEIGNANT,
      'que sais-tu faire',
      JSON.stringify({ demande: 'avant', traitement: 'question « x »' }),
    );
    expect(resultat).toMatchObject({
      trouve: true,
      question: { id: 'que-puis-je-demander' },
      comprise: 'demande comprise',
      suite: { demande: 'demande comprise' },
    });
    const [[, , options]] = modele.comprendre.mock.calls as unknown as [
      [string, unknown, { demande: string }],
    ];
    expect(options).toEqual({ demande: 'avant', traitement: 'question « x »' });
  });

  it('refuse une recherche d’étudiants hors des droits, sans rien lire', async () => {
    const enseignant = await service(
      referentielsSeulement(),
      modeleQuiChoisit({ recherche: { niveaux: ['L1'], afficher: 'noms' } }),
    ).demander(ENSEIGNANT, 'les L1');
    expect(enseignant).toMatchObject({ refus: true });
    const academique = await service(
      referentielsSeulement(),
      modeleQuiChoisit({ recherche: { fraisInscription: 'paye' } }),
    ).demander(ACADEMIQUE, 'les L1 qui ont payé l’inscription');
    expect(academique).toMatchObject({ refus: true });
    expect(String(academique.message)).toContain('Caisse et paiements');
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

  const options = {
    suite: null,
    referentiels: { classes: [], filieres: [], niveaux: [], mois: [] },
    aujourdhui: '2026-12-07',
    recherche: true,
    echeance: Date.now() + 60000,
  };

  it('traduit le numéro choisi en question, et rejette un numéro inconnu', async () => {
    global.fetch = repondPar(
      '{"numero": 2, "parametre": null, "periode": {"du": "2026-03-01", "au": "2026-03-31", "libelle": "en mars 2026"}}',
    ) as never;
    await expect(
      new ModeleLangage().choisir('demande', questions, options),
    ).resolves.toEqual({
      id: questions[1].id,
      parametre: null,
      recherche: null,
      periode: { du: '2026-03-01', au: '2026-03-31', libelle: 'en mars 2026' },
    });
    global.fetch = repondPar('{"numero": 99, "parametre": null}') as never;
    await expect(
      new ModeleLangage().choisir('demande', questions, options),
    ).resolves.toMatchObject({ id: null, recherche: null });
  });

  it('lit des critères de recherche et ne garde que les valeurs permises', async () => {
    global.fetch = repondPar(
      '{"recherche": {"niveaux": ["l1"], "mode": "directe", "fraisInscription": "paye", "sexe": "X", "regrouper": "filiere", "afficher": "noms"}}',
    ) as never;
    await expect(
      new ModeleLangage().choisir('demande', questions, options),
    ).resolves.toMatchObject({
      id: null,
      recherche: {
        niveaux: ['L1'],
        mode: 'directe',
        fraisInscription: 'paye',
        regrouper: 'filiere',
        afficher: 'noms',
      },
    });
  });

  it('ne redemande pas la même chose, et se met en pause après une limite atteinte', async () => {
    const modele = new ModeleLangage();
    const fetch = repondPar('{"numero": 1, "parametre": null}');
    global.fetch = fetch as never;
    await modele.choisir('même demande', questions, options);
    await modele.choisir('même demande', questions, options);
    expect(fetch).toHaveBeenCalledTimes(1);
    const limite = repondPar('', 429);
    global.fetch = limite as never;
    await expect(
      modele.choisir('autre', questions, options),
    ).resolves.toBeNull();
    await expect(
      modele.choisir('encore une', questions, options),
    ).resolves.toBeNull();
    // Le principal puis le rapide atteignent leur limite ; ensuite, les
    // deux restent en pause.
    expect(limite).toHaveBeenCalledTimes(2);
  });

  it('choisit avec le modèle rapide quand le principal est en pause', async () => {
    const modele = new ModeleLangage();
    const fetch = jest.fn((_url: string, requete: { body: string }) => {
      const principal =
        (JSON.parse(requete.body) as { model: string }).model ===
        'openai/gpt-oss-120b';
      return Promise.resolve({
        ok: !principal,
        status: principal ? 429 : 200,
        headers: new Headers({ 'retry-after': '30' }),
        json: () =>
          Promise.resolve({
            choices: [
              { message: { content: '{"numero": 1, "parametre": null}' } },
            ],
          }),
      });
    });
    global.fetch = fetch as never;
    await expect(
      modele.choisir('demande', questions, options),
    ).resolves.toMatchObject({ id: questions[0].id });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('comprend avec le modèle rapide, puis le principal si le rapide est en pause', async () => {
    const modele = new ModeleLangage();
    const domaines = [{ nom: 'Paie', description: 'salaires' }];
    // Le modèle rapide atteint sa limite ; le principal répond.
    const fetch = jest.fn((_url: string, requete: { body: string }) => {
      const rapide =
        (JSON.parse(requete.body) as { model: string }).model ===
        'openai/gpt-oss-20b';
      return Promise.resolve({
        ok: !rapide,
        status: rapide ? 429 : 200,
        headers: new Headers({ 'retry-after': '30' }),
        json: () =>
          Promise.resolve({
            choices: [
              {
                message: {
                  content:
                    '{"domaines": ["Paie", "Inconnu"], "demande": "La paie du mois"}',
                },
              },
            ],
          }),
      });
    });
    global.fetch = fetch as never;
    await expect(
      modele.comprendre('la paye du mois', domaines, null, Date.now() + 60000),
    ).resolves.toEqual({ domaines: ['Paie'], demande: 'La paie du mois' });
    expect(fetch).toHaveBeenCalledTimes(2);
    // Le rapide est maintenant en pause : seul le principal est appelé.
    await modele.comprendre('autre chose', domaines, null, Date.now() + 60000);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('donne au modèle les dates usuelles déjà calculées', () => {
    expect(reperesDates('2026-12-07')).toBe(
      'lundi 2026-12-07. Repères (bornes incluses) : hier 2026-12-06 ; ' +
        'cette semaine du 2026-12-07 au 2026-12-13 ; ' +
        'la semaine dernière du 2026-11-30 au 2026-12-06 ; ' +
        'ce mois du 2026-12-01 au 2026-12-31 ; ' +
        'le mois dernier du 2026-11-01 au 2026-11-30',
    );
    expect(reperesDates('2027-01-03')).toContain(
      'cette semaine du 2026-12-28 au 2027-01-03',
    );
  });

  it('ne fait aucun appel quand le temps est écoulé', async () => {
    const fetch = repondPar('{"numero": 1}');
    global.fetch = fetch as never;
    await expect(
      new ModeleLangage().choisir('demande', questions, {
        ...options,
        echeance: Date.now() + 500,
      }),
    ).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('compréhension des demandes libres', () => {
  it('rapproche les classes et filières écrites librement', () => {
    expect(memeLibelle('IA1', 'IA L1')).toBe(true);
    expect(memeLibelle('licence 1 IA', 'IA L1')).toBe(true);
    expect(memeLibelle('ia première année', 'IA L1')).toBe(true);
    expect(memeLibelle('genie log', 'Génie logiciel')).toBe(true);
    expect(memeLibelle('IA L2', 'IA L1')).toBe(false);
  });

  it('ne garde que des critères et des périodes valides', () => {
    expect(
      lireRecherche({ statuts: ['EN_COURS', 'PIRATE'], nom: '  ' }),
    ).toEqual({
      statuts: ['EN_COURS'],
      afficher: 'nombre',
    });
    expect(lireRecherche('texte')).toBeNull();
    expect(lirePeriode({ du: '2026-03-01', au: '2026-02-01' })).toBeNull();
    expect(lirePeriode({ du: '2026-03-05' })).toEqual({
      du: '2026-03-05',
      au: '2026-03-05',
      libelle: 'le 05/03/2026',
    });
  });

  it('exige les droits de la caisse pour un critère sur les paiements', () => {
    expect(
      droitsManquants({ acteur: CAISSE }, { fraisInscription: 'paye' }),
    ).toBeNull();
    expect(
      droitsManquants({ acteur: ACADEMIQUE }, { niveaux: ['L1'] }),
    ).toBeNull();
    expect(
      droitsManquants({ acteur: ACADEMIQUE }, { scolarite: 'en_retard' }),
    ).toBe('Caisse et paiements');
    expect(droitsManquants({ acteur: ENSEIGNANT }, {})).toBe('Inscriptions');
  });

  it('retrouve une question malgré les fautes de frappe', () => {
    expect(
      rechercher('combien on a encaisé aujourdhui', CATALOGUE)[0]?.question.id,
    ).toBe('encaisse-aujourdhui');
  });

  it('offre plus de 300 questions, dont une partie accepte une période libre', () => {
    expect(CATALOGUE.length).toBeGreaterThan(340);
    expect(
      CATALOGUE.filter((question) => question.periode).length,
    ).toBeGreaterThan(80);
    expect(
      CATALOGUE.filter((question) => question.periode).length,
    ).toBeGreaterThan(60);
  });
});
