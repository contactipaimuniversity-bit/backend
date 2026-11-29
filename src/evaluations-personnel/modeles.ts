// Premières versions des fiches, à relire et compléter par la direction.
// Un objectif s'écrit « texte | indicateur de réussite ».

export type Ligne = { id: string; texte: string; detail: string | null };
export type Rubrique = {
  id: string;
  titre: string;
  lignes: Ligne[];
  // Fiche d'où vient la rubrique, dans la grille d'une évaluation.
  source?: string;
};

type Brut = Array<[titre: string, lignes: string[]]>;
export type Modele = {
  cle: string;
  fonction: string;
  superieur: string | null;
  poste: Brut;
  objectifs: Brut;
  competences: Brut;
};

// Compétences attendues de tous, quel que soit le poste.
const COMMUNES: Brut = [
  [
    'Comportement professionnel',
    [
      'Ponctualité et assiduité',
      'Respect de la hiérarchie, des procédures et de la confidentialité',
      "Esprit d'équipe et communication avec les collègues",
    ],
  ],
  [
    'Performance',
    [
      'Qualité et fiabilité du travail rendu',
      'Respect des délais',
      'Initiative et capacité à résoudre les problèmes',
    ],
  ],
];

export const MODELES: Modele[] = [
  {
    cle: 'direction-generale',
    fonction: 'Directrice générale',
    superieur: null,
    poste: [
      [
        "Pilotage de l'université",
        [
          "Définir la stratégie de l'université et veiller à son application",
          'Fixer les objectifs de chaque responsable et suivre leurs résultats',
          'Statuer sur les demandes de bourse et les décisions importantes',
        ],
      ],
      [
        'Finances et moyens',
        [
          'Valider le budget et les dépenses importantes',
          'Suivre chaque mois les entrées, les sorties et le recouvrement',
        ],
      ],
      [
        'Représentation et partenariats',
        [
          "Représenter l'université auprès des institutions, des familles et des entreprises",
          'Développer les partenariats académiques et professionnels',
          'Veiller au respect des obligations légales et des agréments',
        ],
      ],
    ],
    objectifs: [
      [
        "Objectifs de l'année",
        [
          "Atteindre l'effectif d'étudiants prévu | Nombre d'inscrits comparé à l'objectif fixé",
          "Assurer l'équilibre financier | Entrées supérieures aux sorties sur l'année",
          'Conclure de nouveaux partenariats | Nombre de conventions signées',
          'Tenir une réunion de direction régulière | Comptes rendus rédigés et décisions suivies',
        ],
      ],
    ],
    competences: [
      [
        'Compétences du poste',
        [
          'Vision stratégique et prise de décision',
          'Capacité à diriger et à motiver les équipes',
          'Gestion financière et maîtrise des risques',
          'Négociation et représentation',
        ],
      ],
      ...COMMUNES,
    ],
  },
  {
    cle: 'responsable-academique',
    fonction: 'Responsable académique',
    superieur: 'Directrice générale',
    poste: [
      [
        'Organisation des enseignements',
        [
          'Établir les emplois du temps et les tenir à jour',
          "Affecter les enseignants aux cours et suivre l'avancement des programmes",
          "Vérifier l'émargement et les heures faites par chaque enseignant",
        ],
      ],
      [
        'Évaluations et résultats',
        [
          'Organiser les devoirs, les examens et les délibérations',
          'Contrôler la saisie des notes et la remise des bulletins',
        ],
      ],
      [
        'Suivi pédagogique',
        [
          "Suivre l'assiduité et la progression des étudiants",
          'Coordonner et accompagner le corps enseignant',
          'Traiter les réclamations pédagogiques des étudiants',
        ],
      ],
    ],
    objectifs: [
      [
        "Objectifs de l'année",
        [
          'Faire tenir toutes les heures de cours prévues | Heures faites comparées aux heures prévues',
          'Enregistrer chaque séance dans le système | Séances saisies au plus tard en fin de journée',
          'Publier les résultats à temps | Notes saisies et délibérations closes aux dates fixées',
          "Réduire l'absentéisme des étudiants | Taux d'absence en baisse d'un semestre à l'autre",
        ],
      ],
    ],
    competences: [
      [
        'Compétences du poste',
        [
          'Organisation et planification des enseignements',
          'Encadrement et animation du corps enseignant',
          'Connaissance du système LMD et des règles de délibération',
          'Maîtrise du logiciel de gestion',
        ],
      ],
      ...COMMUNES,
    ],
  },
  {
    cle: 'responsable-administratif',
    fonction: 'Responsable administratif',
    superieur: 'Directrice générale',
    poste: [
      [
        'Administration générale',
        [
          "Organiser le fonctionnement quotidien de l'établissement",
          "Superviser l'accueil et l'orientation des usagers",
          "Gérer le courrier, les documents officiels et l'archivage",
        ],
      ],
      [
        'Dossiers et inscriptions',
        [
          "Contrôler les dossiers de bourse et d'inscription",
          'Suivre les pièces manquantes et relancer les familles',
        ],
      ],
      [
        'Moyens et logistique',
        [
          'Suivre les locaux, le matériel et les fournitures',
          'Préparer les états de besoin et suivre leur exécution',
          'Faire respecter le règlement intérieur',
        ],
      ],
    ],
    objectifs: [
      [
        "Objectifs de l'année",
        [
          "Avoir des dossiers d'étudiants complets | Part des dossiers complets",
          'Traiter rapidement les demandes des usagers | Délai moyen de réponse',
          "Tenir l'archivage à jour | Documents classés et retrouvables",
          'Assurer la disponibilité du matériel | Aucune rupture de fournitures essentielles',
        ],
      ],
    ],
    competences: [
      [
        'Compétences du poste',
        [
          'Organisation administrative et rigueur',
          "Qualité de l'accueil et de la relation avec les usagers",
          'Rédaction et tenue des documents officiels',
          'Coordination des équipes et des prestataires',
        ],
      ],
      ...COMMUNES,
    ],
  },
  {
    cle: 'secretaire-comptable',
    fonction: 'Secrétaire comptable',
    superieur: 'Directrice générale',
    poste: [
      [
        'Caisse et encaissements',
        [
          'Encaisser les frais des étudiants et délivrer les reçus',
          'Enregistrer chaque opération dans le système le jour même',
          'Arrêter la caisse chaque jour et remettre les fonds',
        ],
      ],
      [
        'Suivi comptable',
        [
          'Tenir le journal des entrées et des sorties',
          'Classer les pièces justificatives',
          "Suivre les étudiants qui n'ont pas payé et les relancer avant le 5",
        ],
      ],
      [
        'Secrétariat',
        [
          "Saisir le pointage des enseignants d'après les feuilles papier",
          'Accueillir les familles et les renseigner sur les frais',
        ],
      ],
    ],
    objectifs: [
      [
        "Objectifs de l'année",
        [
          'Tenir une caisse sans écart | Écart de caisse nul à chaque arrêté',
          'Améliorer le recouvrement mensuel | Part des étudiants à jour au 5 du mois',
          'Saisir les opérations le jour même | Aucune opération en attente en fin de journée',
          'Saisir le pointage chaque jour | Feuilles de pointage reportées en fin de journée',
        ],
      ],
    ],
    competences: [
      [
        'Compétences du poste',
        [
          'Tenue de caisse et rigueur des comptes',
          'Classement et suivi des pièces justificatives',
          'Accueil et relance des familles',
          'Maîtrise du logiciel de gestion',
        ],
      ],
      ...COMMUNES,
    ],
  },
  {
    cle: 'ressources-humaines',
    fonction: 'Gestion du personnel (fonction à préciser)',
    superieur: 'Directrice générale',
    poste: [
      [
        'Dossiers et contrats',
        [
          'Établir les contrats et suivre leurs échéances',
          'Tenir à jour les dossiers du personnel',
          "Suivre les recrutements et l'accueil des nouveaux agents",
        ],
      ],
      [
        'Paie et présences',
        [
          'Préparer les éléments de paie et les bulletins',
          'Suivre le pointage, les absences et les congés',
        ],
      ],
      [
        'Évaluation du personnel',
        [
          "Préparer les campagnes d'évaluation et en suivre l'avancement",
          "Mettre à jour les fiches de poste et d'objectifs",
        ],
      ],
    ],
    objectifs: [
      [
        "Objectifs de l'année",
        [
          'Avoir un contrat signé pour chaque agent | Part des agents sous contrat',
          'Remettre les bulletins de paie à temps | Bulletins remis à la date fixée',
          'Tenir les dossiers complets | Part des dossiers complets',
          "Mener les deux campagnes d'évaluation | Évaluations terminées avant la date de fin",
        ],
      ],
    ],
    competences: [
      [
        'Compétences du poste',
        [
          'Connaissance des règles du travail et des contrats',
          'Préparation de la paie et exactitude des calculs',
          'Discrétion et écoute',
          'Tenue et suivi des dossiers',
        ],
      ],
      ...COMMUNES,
    ],
  },
  {
    cle: 'responsable-informatique',
    fonction: 'Responsable informatique',
    superieur: 'Directrice générale',
    poste: [
      [
        'Systèmes et applications',
        [
          "Développer et maintenir la plateforme de gestion et l'application étudiante",
          "Gérer les comptes, les droits d'accès et les sauvegardes",
          'Assurer la sécurité des données',
        ],
      ],
      [
        'Support et réseau',
        [
          'Assister et former les utilisateurs',
          'Entretenir le réseau et le matériel informatique',
        ],
      ],
      [
        'Communication numérique',
        ["Tenir à jour le site et les supports numériques de l'université"],
      ],
    ],
    objectifs: [
      [
        "Objectifs de l'année",
        [
          'Garantir la disponibilité de la plateforme | Nombre et durée des interruptions',
          'Livrer les évolutions demandées | Demandes livrées dans les délais',
          'Sécuriser les données | Sauvegardes régulières et restauration testée',
          "Former les utilisateurs | Nombre d'agents formés",
        ],
      ],
    ],
    competences: [
      [
        'Compétences du poste',
        [
          'Maîtrise technique et qualité des développements',
          'Sécurité et sauvegarde des données',
          'Assistance et pédagogie avec les utilisateurs',
          'Veille et amélioration des outils',
        ],
      ],
      ...COMMUNES,
    ],
  },
];

// Les personnes pour qui une première fiche est préparée. Le dossier du
// personnel et le compte sont retrouvés par le nom, quand ils existent.
export const TITULAIRES: Array<{
  titulaire: string;
  nom: string;
  modele: string;
}> = [
  { titulaire: "Pascale M'VOULA", nom: 'VOULA', modele: 'direction-generale' },
  { titulaire: 'Louange MICK', nom: 'MICK', modele: 'secretaire-comptable' },
  {
    titulaire: 'Axel Mauriel YINDOULA',
    nom: 'YINDOULA',
    modele: 'responsable-academique',
  },
  {
    titulaire: 'Dylanh MISSIANDOT',
    nom: 'MISSIANDOT',
    modele: 'responsable-administratif',
  },
  { titulaire: 'Mme KETHIA', nom: 'KETHIA', modele: 'ressources-humaines' },
  { titulaire: 'Juvena POHO', nom: 'POHO', modele: 'responsable-informatique' },
];
