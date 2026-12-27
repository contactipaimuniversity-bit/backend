import { requiredPermissionForRequest } from './access-control';

describe('requiredPermissionForRequest', () => {
  it('opens the dashboard figures to any of their cards', () => {
    const required = requiredPermissionForRequest('/rapports/synthese', 'GET');
    expect(required).toContain('view:dashboard-collected');
    expect(required).toContain('view:dashboard-recent-enrollments');
    expect(required).not.toContain('view:daily-summary');
    expect(requiredPermissionForRequest('/rapports/a-faire', 'GET')).toContain(
      'view:dashboard-unpaid',
    );
  });

  it('gives the daily recap its own right', () => {
    expect(
      requiredPermissionForRequest('/rapports/activite-journee', 'GET'),
    ).toEqual(['view:daily-summary']);
  });

  it('allows certificate access to read dossier records without edit access', () => {
    expect(requiredPermissionForRequest('/inscriptions/123', 'GET')).toEqual([
      'view:enrollments',
      'view:certificates',
      'view:payments',
    ]);
    expect(requiredPermissionForRequest('/inscriptions/123', 'PATCH')).toEqual([
      'edit:enrollments',
    ]);
  });

  it('lets the cash desk find the dossier to collect without editing it', () => {
    for (const path of ['/inscriptions', '/demandes-bourse', '/inscriptions/1'])
      expect(requiredPermissionForRequest(path, 'GET')).toContain(
        'view:payments',
      );
    expect(requiredPermissionForRequest('/inscriptions', 'POST')).toEqual([
      'edit:enrollments',
    ]);
    expect(
      requiredPermissionForRequest('/demandes-bourse/1', 'DELETE'),
    ).toEqual(['edit:scholarships']);
  });

  it('opens the scholars list to those who see the scholarship files', () => {
    expect(
      requiredPermissionForRequest('/demandes-bourse/boursiers', 'GET'),
    ).toEqual(['view:scholarships', 'view:certificates', 'view:payments']);
  });

  it('opens the enrollment balances to the certificate desk', () => {
    expect(requiredPermissionForRequest('/inscriptions/soldes', 'GET')).toEqual(
      ['view:enrollments', 'view:certificates', 'view:payments'],
    );
  });

  it('opens the students list to the desk, the cash and the school office', () => {
    const required = requiredPermissionForRequest('/etudiants', 'GET');
    for (const permission of [
      'view:enrollments',
      'view:people',
      'view:payments',
      'view:academics',
    ])
      expect(required).toContain(permission);
    // Un enseignant ne voit que ses classes, un agent d'accueil que le scan.
    expect(required).not.toContain('view:grades');
    expect(required).not.toContain('view:card-scan');
  });

  it('opens one sheet per person to everyone who works on their file', () => {
    const required = requiredPermissionForRequest('/etudiants/1', 'GET');
    for (const permission of [
      'view:enrollments',
      'view:payments',
      'view:academics',
      'view:scholarships',
    ])
      expect(required).toContain(permission);
    expect(required).not.toContain('view:grades');
    // La scolarité imprime les cartes : elle lit la photo sans pouvoir la changer.
    expect(requiredPermissionForRequest('/personnes/1/photo', 'GET')).toContain(
      'view:academics',
    );
    expect(
      requiredPermissionForRequest('/personnes/1/photo', 'POST'),
    ).not.toContain('edit:academics');
  });

  it('lets whoever enrolls a student put them in their class', () => {
    expect(
      requiredPermissionForRequest('/inscriptions/mise-en-classe', 'POST'),
    ).toEqual(['edit:enrollments', 'edit:academics']);
    expect(
      requiredPermissionForRequest('/inscriptions/classes', 'GET'),
    ).toContain('view:enrollments');
    // Changer un étudiant de classe reste à la scolarité.
    expect(
      requiredPermissionForRequest(
        '/academique/inscriptions/1/changement-classe',
        'POST',
      ),
    ).toEqual(['edit:academics']);
  });

  it('gives the enrollment form the school years it offers', () => {
    expect(requiredPermissionForRequest('/academique/annees', 'GET')).toContain(
      'view:enrollments',
    );
    expect(requiredPermissionForRequest('/academique/annees', 'POST')).toEqual([
      'edit:academics',
    ]);
  });

  it('opens the session profile to every signed-in user', () => {
    expect(requiredPermissionForRequest('/auth/me', 'GET')).toBeNull();
  });

  it('opens the online courses list to those who manage the website', () => {
    expect(requiredPermissionForRequest('/formations', 'GET')).toEqual([
      'view:website',
    ]);
    expect(requiredPermissionForRequest('/formations/id', 'PATCH')).toEqual([
      'edit:website',
    ]);
  });

  it('requires a dedicated permission to cancel a payment', () => {
    expect(
      requiredPermissionForRequest('/paiements/123/annulation', 'POST'),
    ).toEqual(['edit:payment-cancellation']);
    expect(
      requiredPermissionForRequest('/paiements/123/affectation', 'PATCH'),
    ).toEqual(['edit:payments']);
  });

  it('keeps a free application fee to those who grant tuition favours', () => {
    for (const [path, method] of [
      ['/demandes-bourse/123/exceptions', 'POST'],
      ['/demandes-bourse/123/exceptions/456', 'DELETE'],
    ])
      expect(requiredPermissionForRequest(path, method)).toEqual([
        'edit:tuition-adjustments',
      ]);
  });

  it('does not apply module permissions to similarly prefixed routes', () => {
    expect(
      requiredPermissionForRequest('/personnes-archive', 'GET'),
    ).toBeNull();
  });

  it('keeps payment reads scoped to payment endpoints and dossier finance data', () => {
    expect(
      requiredPermissionForRequest('/demandes-bourse/123/paiements', 'GET'),
    ).toEqual(['view:payments']);
    expect(
      requiredPermissionForRequest('/inscriptions/123/finance', 'GET'),
    ).toEqual(['view:enrollments', 'view:certificates', 'view:payments']);
  });

  it('requires prospect permissions for follow-up history and writes', () => {
    expect(
      requiredPermissionForRequest('/prospects/123/relances', 'GET'),
    ).toEqual(['view:prospects']);
    expect(
      requiredPermissionForRequest('/prospects/123/relances', 'POST'),
    ).toEqual(['edit:prospects']);
  });

  it('lets dossier agents read the people list and scholarship types they need', () => {
    const guichet = [
      'view:people',
      'view:scholarships',
      'view:enrollments',
      'view:payments',
    ];
    expect(requiredPermissionForRequest('/personnes', 'GET')).toEqual(guichet);
    // La fiche unique d'une personne s'ouvre depuis la caisse comme depuis un dossier.
    expect(requiredPermissionForRequest('/personnes/123', 'GET')).toEqual(
      guichet,
    );
    expect(
      requiredPermissionForRequest('/personnes/123/historique', 'GET'),
    ).toEqual(guichet);
    expect(requiredPermissionForRequest('/personnes/123', 'PATCH')).toEqual([
      'edit:people',
    ]);
    expect(
      requiredPermissionForRequest('/personnes/123/photo', 'POST'),
    ).toEqual(['edit:people', 'edit:scholarships', 'edit:enrollments']);
    expect(requiredPermissionForRequest('/types-bourse', 'GET')).toContain(
      'view:payments',
    );
    expect(requiredPermissionForRequest('/types-bourse', 'POST')).toEqual([
      'edit:references',
      'edit:tuition-settings',
    ]);
  });

  it('gives each step of the expense workflow to its own role', () => {
    expect(requiredPermissionForRequest('/depenses', 'POST')).toEqual([
      'edit:expenses',
    ]);
    expect(
      requiredPermissionForRequest('/depenses/123/valider', 'POST'),
    ).toEqual(['edit:expense-approval', 'edit:expense-final-approval']);
    expect(
      requiredPermissionForRequest('/depenses/deja-payee', 'POST'),
    ).toEqual(['edit:expense-payment']);
    expect(requiredPermissionForRequest('/depenses/123', 'GET')).toContain(
      'view:expense-payment',
    );
  });

  it('reserves financial settings to their owners, except supplier creation', () => {
    expect(requiredPermissionForRequest('/finances/budget', 'PUT')).toEqual([
      'edit:finance-settings',
    ]);
    expect(
      requiredPermissionForRequest('/finances/fournisseurs', 'POST'),
    ).toEqual(['edit:finance-settings', 'edit:expenses']);
    expect(
      requiredPermissionForRequest('/finances/fournisseurs/123', 'PATCH'),
    ).toEqual(['edit:finance-settings']);
  });

  it('reserves the cash handover validation to its own right', () => {
    expect(requiredPermissionForRequest('/paiements/remises', 'GET')).toEqual([
      'view:payment-validation',
    ]);
    expect(requiredPermissionForRequest('/paiements/remises', 'POST')).toEqual([
      'edit:payment-validation',
    ]);
    expect(
      requiredPermissionForRequest('/paiements/remises/compteur', 'GET'),
    ).toEqual(['view:payment-validation']);
    // Encaisser ne donne pas le droit de valider.
    expect(requiredPermissionForRequest('/paiements', 'POST')).toEqual([
      'edit:payments',
    ]);
  });

  it('lets the entrance staff scan cards without editing them', () => {
    expect(requiredPermissionForRequest('/cartes/scan', 'GET')).toEqual([
      'view:card-scan',
      'view:enrollments',
      'view:academics',
    ]);
    expect(requiredPermissionForRequest('/cartes', 'POST')).toEqual([
      'edit:enrollments',
      'edit:academics',
    ]);
    expect(requiredPermissionForRequest('/cartes', 'GET')).not.toContain(
      'view:card-scan',
    );
    expect(
      requiredPermissionForRequest('/cartes/abc/desactivation', 'POST'),
    ).toEqual(['edit:enrollments', 'edit:academics']);
    expect(
      requiredPermissionForRequest('/personnes/123/photo', 'GET'),
    ).toContain('view:card-scan');
  });

  it('shows late payments to payment and report users', () => {
    expect(
      requiredPermissionForRequest('/rapports/paiements-en-retard', 'GET'),
    ).toEqual(['view:reports', 'view:payments']);
  });

  it('shows the student receivables report to accounting, report, or payment users', () => {
    expect(
      requiredPermissionForRequest('/rapports/recouvrement', 'GET'),
    ).toEqual(['view:accounting', 'view:reports', 'view:payments']);
  });
});
