// Le détail de la Vue d'ensemble : chaque poste reçoit les cartes et blocs choisis.
const DASHBOARD_FIGURE_AREAS = [
  'dashboard-trend',
  'dashboard-prospects',
  'dashboard-applications',
  'dashboard-applications-open',
  'dashboard-people',
  'dashboard-enrollments',
  'dashboard-collected',
  'dashboard-receivables',
  'dashboard-scholarship-types',
  'dashboard-recent-applications',
  'dashboard-recent-enrollments',
] as const;
const DASHBOARD_WORKLIST_AREAS = [
  'dashboard-followups',
  'dashboard-interviews',
  'dashboard-incomplete',
  'dashboard-unpaid',
] as const;

export const ACCESS_AREAS = [
  ...DASHBOARD_FIGURE_AREAS,
  ...DASHBOARD_WORKLIST_AREAS,
  'dashboard-my-work',
  'dashboard-incomplete-note',
  'daily-summary',
  'scholarships',
  'enrollments',
  'certificates',
  'payments',
  'payment-cancellation',
  'prospects',
  'people',
  'recruiting',
  'references',
  'sync',
  'reports',
  'expenses',
  'expense-approval',
  'expense-final-approval',
  'expense-payment',
  'finance-settings',
  'academics',
  'teaching',
  'grades',
  'deliberations',
  'academic-stats',
  'hr',
  'payroll',
  'payroll-approval',
  'accounting',
  'card-scan',
  'payment-validation',
  'tuition-settings',
  'tuition-adjustments',
  'announcements',
  'website',
  'evaluations',
] as const;

// Tous les acteurs du circuit de dépense lisent les mêmes données ; le service
// restreint ensuite un simple demandeur à ses propres demandes.
const EXPENSE_READERS: AccessPermission[] = [
  'view:expenses',
  'view:expense-approval',
  'view:expense-final-approval',
  'view:expense-payment',
  'view:finance-settings',
];

export type AccessArea = (typeof ACCESS_AREAS)[number];
export type AccessPermission = `view:${AccessArea}` | `edit:${AccessArea}`;

export function isAccessPermission(value: string): value is AccessPermission {
  return ACCESS_AREAS.some(
    (area) => value === `view:${area}` || value === `edit:${area}`,
  );
}

export function requiredPermissionForRequest(
  path: string,
  method: string,
): AccessPermission[] | null {
  const normalizedPath = path.split('?')[0].replace(/\/$/, '') || '/';
  const isRead = method.toUpperCase() === 'GET';
  // Le service ne renvoie ensuite que les cartes attribuées à l'utilisateur.
  if (normalizedPath === '/rapports/synthese')
    return DASHBOARD_FIGURE_AREAS.map((area) => `view:${area}` as const);
  if (normalizedPath === '/rapports/a-faire')
    return DASHBOARD_WORKLIST_AREAS.map((area) => `view:${area}` as const);
  if (normalizedPath === '/rapports/activite-journee')
    return ['view:daily-summary'];
  if (isRead && normalizedPath === '/rapports/paiements-en-retard')
    return ['view:reports', 'view:payments'];
  // Journal unique des entrées et des sorties : la comptabilité et les finances.
  if (normalizedPath === '/rapports/journal-operations/solde-depart')
    return [isRead ? 'view:accounting' : 'edit:accounting'];
  if (isRead && normalizedPath === '/rapports/journal-operations')
    return ['view:accounting', 'view:payment-validation'];
  if (isRead && normalizedPath === '/rapports/mensualites')
    return [
      'view:payments',
      'view:reports',
      'view:payment-validation',
      'view:accounting',
    ];
  if (isRead && normalizedPath === '/rapports/recouvrement')
    return ['view:accounting', 'view:reports', 'view:payments'];
  // La liste des personnes sert à choisir le candidat d'un nouveau dossier ;
  // la fiche d'une personne réunit ses dossiers et ce qu'elle a payé, au guichet.
  if (
    isRead &&
    (normalizedPath === '/personnes' ||
      /^\/personnes\/[^/]+(\/historique)?$/.test(normalizedPath)) &&
    normalizedPath !== '/personnes/doublons'
  )
    return [
      'view:people',
      'view:scholarships',
      'view:enrollments',
      'view:payments',
    ];
  // Avant de créer une personne, tout formulaire vérifie qu'elle n'existe pas déjà.
  if (isRead && normalizedPath === '/personnes/doublons')
    return [
      'view:people',
      'view:scholarships',
      'view:enrollments',
      'view:prospects',
    ];
  // La photo se joint et se consulte depuis le formulaire ou la fiche d'un dossier.
  if (/^\/personnes\/[^/]+\/photo$/.test(normalizedPath)) {
    if (isRead)
      return [
        'view:people',
        'view:scholarships',
        'view:enrollments',
        'view:payments',
        'view:certificates',
        // La scolarité imprime les cartes, photo comprise.
        'view:academics',
        'view:deliberations',
        // L'agent d'accueil compare la photo au porteur de la carte.
        'view:card-scan',
      ];
    return ['edit:people', 'edit:scholarships', 'edit:enrollments'];
  }
  // La liste des étudiants : le guichet, la caisse et la scolarité y cherchent
  // chacun un étudiant ; le service n'y met l'argent que pour ceux qui le voient.
  if (isRead && normalizedPath === '/etudiants')
    return [
      'view:enrollments',
      'view:people',
      'view:payments',
      'view:certificates',
      'view:academics',
      'view:deliberations',
    ];
  // La fiche d'une personne, étudiante ou encore candidate à une bourse.
  if (isRead && /^\/etudiants\/[^/]+$/.test(normalizedPath))
    return [
      'view:enrollments',
      'view:people',
      'view:payments',
      'view:certificates',
      'view:academics',
      'view:deliberations',
      'view:scholarships',
    ];
  // Mettre les inscrits dans leur classe : à l'inscription comme à la scolarité.
  if (!isRead && normalizedPath === '/inscriptions/mise-en-classe')
    return ['edit:enrollments', 'edit:academics'];
  if (
    isRead &&
    /^\/(demandes-bourse|inscriptions)\/[^/]+\/paiements$/.test(normalizedPath)
  )
    return ['view:payments'];
  // Valider la remise des encaissements : rôle de la chargée des finances.
  if (
    normalizedPath === '/paiements/remises' ||
    normalizedPath === '/paiements/remises/compteur'
  )
    return isRead ? ['view:payment-validation'] : ['edit:payment-validation'];
  // Annuler un encaissement est un droit à part : encaisser ne suffit pas.
  if (!isRead && /^\/paiements\/[^/]+\/annulation$/.test(normalizedPath))
    return ['edit:payment-cancellation'];
  if (
    isRead &&
    /^\/(demandes-bourse|inscriptions)\/[^/]+\/(finance|elements)$/.test(
      normalizedPath,
    )
  ) {
    const area = normalizedPath.startsWith('/demandes-bourse/')
      ? 'scholarships'
      : 'enrollments';
    return [`view:${area}`, 'view:certificates', 'view:payments'];
  }
  // Rendre gratuits les frais d'un candidat est une faveur, comme les réductions d'un étudiant.
  if (/^\/demandes-bourse\/[^/]+\/exceptions(\/[^/]+)?$/.test(normalizedPath))
    return ['edit:tuition-adjustments'];
  if (
    isRead &&
    ['/types-bourse', '/elements-requis'].some(
      (prefix) =>
        normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`),
    )
  )
    return [
      'view:references',
      'view:enrollments',
      'view:scholarships',
      'view:payments',
    ];
  // Les bourses se règlent avec les prix : le même droit les ajoute et les retire.
  if (
    normalizedPath === '/types-bourse' ||
    normalizedPath.startsWith('/types-bourse/')
  )
    return ['edit:references', 'edit:tuition-settings'];

  if (
    normalizedPath === '/depenses' ||
    normalizedPath.startsWith('/depenses/')
  ) {
    if (isRead) return EXPENSE_READERS;
    // Chaque étape du circuit appartient à un rôle distinct ; le service
    // vérifie en plus le niveau de validation et la séparation des tâches.
    if (/\/(valider|rejeter)$/.test(normalizedPath))
      return ['edit:expense-approval', 'edit:expense-final-approval'];
    // Une dépense déjà payée se note par la personne qui tient les finances :
    // le service vérifie qu'elle donne aussi les accords.
    if (normalizedPath === '/depenses/deja-payee')
      return ['edit:expense-payment'];
    if (/\/annuler$/.test(normalizedPath))
      return [
        'edit:expenses',
        'edit:expense-approval',
        'edit:expense-final-approval',
      ];
    return ['edit:expenses'];
  }
  // Cartes d'étudiant : la scolarité les édite ; elle et les agents d'accueil les scannent.
  if (normalizedPath === '/cartes/scan')
    return isRead
      ? ['view:card-scan', 'view:enrollments', 'view:academics']
      : ['edit:academics'];
  if (normalizedPath === '/cartes' || normalizedPath.startsWith('/cartes/'))
    return isRead
      ? ['view:enrollments', 'view:academics']
      : ['edit:enrollments', 'edit:academics'];
  const sous = (prefix: string) =>
    normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`);
  // Frais de scolarité : le paramétrage général, l'échéancier de chaque étudiant
  // (caisse et dossiers le lisent) et, à part, les faveurs individuelles.
  if (sous('/frais-scolarite')) {
    if (
      /^\/frais-scolarite\/inscriptions\/[^/]+$/.test(normalizedPath) &&
      isRead
    )
      return [
        'view:payments',
        'view:enrollments',
        'view:certificates',
        'view:tuition-adjustments',
        'view:tuition-settings',
      ];
    if (/\/inscriptions\/[^/]+\/annexes$/.test(normalizedPath))
      return ['edit:payments', 'edit:tuition-adjustments'];
    if (sous('/frais-scolarite/inscriptions'))
      return ['edit:tuition-adjustments'];
    return [isRead ? 'view:tuition-settings' : 'edit:tuition-settings'];
  }
  // Académique : la structure se règle par la scolarité, les séances et les
  // notes par les enseignants, la validation et les délibérations par le jury.
  // Années, filières et niveaux servent aussi aux formulaires d'inscription et de bourse.
  if (
    isRead &&
    [
      '/academique/filieres',
      '/academique/niveaux',
      '/academique/annees',
    ].includes(normalizedPath)
  )
    return [
      'view:academics',
      'view:tuition-settings',
      'view:teaching',
      'view:grades',
      'view:deliberations',
      'view:academic-stats',
      'view:enrollments',
      'view:scholarships',
    ];
  if (sous('/academique'))
    return isRead
      ? [
          'view:academics',
          'view:teaching',
          'view:grades',
          'view:deliberations',
          'view:academic-stats',
        ]
      : ['edit:academics'];
  if (sous('/scolarite'))
    return isRead
      ? ['view:teaching', 'view:academics', 'view:deliberations']
      : ['edit:teaching'];
  if (sous('/notes')) {
    if (isRead) return ['view:grades', 'view:deliberations', 'view:academics'];
    return /\/(valider|rouvrir|anonymat|absents)$/.test(normalizedPath)
      ? ['edit:deliberations']
      : ['edit:grades'];
  }
  if (normalizedPath === '/deliberations/statistiques')
    return ['view:academic-stats', 'view:deliberations', 'view:academics'];
  if (sous('/deliberations'))
    return isRead
      ? ['view:deliberations', 'view:academics']
      : ['edit:deliberations'];
  // Pointage par scan d'une carte professionnelle : accueil, RH ou scolarité.
  if (normalizedPath === '/rh/pointage/scan')
    return ['edit:hr', 'edit:teaching'];
  // L'émargement des enseignants se tient à la scolarité comme à la RH.
  if (sous('/rh/pointage/enseignants'))
    return isRead
      ? ['view:hr', 'view:teaching', 'view:academics']
      : ['edit:hr', 'edit:teaching'];
  // Évaluation du personnel ; « /mon-evaluation » reste ouvert à chacun.
  if (sous('/evaluations-personnel'))
    return [isRead ? 'view:evaluations' : 'edit:evaluations'];
  // Personnel et paie : préparer et valider la paie sont deux rôles distincts.
  if (sous('/rh')) {
    if (!isRead) return ['edit:hr'];
    // La liste du personnel sert aussi à affecter les enseignants aux cours.
    return normalizedPath === '/rh/employes'
      ? ['view:hr', 'view:payroll', 'view:academics', 'view:teaching']
      : ['view:hr', 'view:payroll', 'view:payroll-approval'];
  }
  if (sous('/paie')) {
    if (isRead) return ['view:payroll', 'view:payroll-approval'];
    return /\/(valider|rouvrir)$/.test(normalizedPath)
      ? ['edit:payroll-approval']
      : ['edit:payroll'];
  }
  if (sous('/comptabilite'))
    return [isRead ? 'view:accounting' : 'edit:accounting'];
  if (isRead && normalizedPath === '/candidatures-personnel')
    return ['view:recruiting', 'view:hr'];

  if (normalizedPath.startsWith('/finances/')) {
    if (isRead)
      return [...EXPENSE_READERS, 'view:hr', 'view:payroll', 'view:accounting'];
    // Un demandeur peut enregistrer le fournisseur de son devis.
    if (
      method.toUpperCase() === 'POST' &&
      normalizedPath === '/finances/fournisseurs'
    )
      return ['edit:finance-settings', 'edit:expenses'];
    return ['edit:finance-settings'];
  }

  // Le site internet, et les cours en ligne montrés aux étudiants.
  if (sous('/vitrine/gestion') || sous('/formations'))
    return [isRead ? 'view:website' : 'edit:website'];

  // Annonces aux étudiants.
  if (sous('/annonces'))
    return [isRead ? 'view:announcements' : 'edit:announcements'];

  // Accès des étudiants à leur espace : suivi depuis la fiche de la personne.
  if (sous('/comptes-etudiants'))
    return isRead
      ? ['view:people', 'view:enrollments']
      : ['edit:people', 'edit:enrollments'];

  const routes: Array<[string, AccessArea]> = [
    ['/demandes-bourse', 'scholarships'],
    ['/inscriptions', 'enrollments'],
    ['/paiements', 'payments'],
    ['/prospects', 'prospects'],
    // Les lycéens du formulaire public se suivent avec les prospects.
    ['/futurs-etudiants', 'prospects'],
    ['/personnes', 'people'],
    ['/candidatures-personnel', 'recruiting'],
    ['/types-bourse', 'references'],
    ['/elements-requis', 'references'],
    ['/rapports', 'reports'],
  ];
  const route = routes.find(
    ([prefix]) =>
      normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`),
  );
  if (!route) return null;
  const permission =
    `${isRead ? 'view' : 'edit'}:${route[1]}` as AccessPermission;
  // La caisse choisit dans ces listes le dossier à encaisser.
  if (isRead && ['scholarships', 'enrollments'].includes(route[1]))
    return [permission, 'view:certificates', 'view:payments'];
  return [permission];
}
