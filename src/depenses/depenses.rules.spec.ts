import {
  Acteur,
  actionsPossibles,
  blocageAnnulation,
  blocageDepenseFaite,
  blocageEtape,
  etapeSuivante,
  blocageFacture,
  blocagePaiement,
  blocageReception,
  blocageValidation,
  DepenseCircuit,
  niveauxRequis,
  parseMontant,
  tientLesFinances,
  validerPaie,
} from './depenses.rules';

const acteur = (id: string, ...permissions: string[]): Acteur => ({
  id,
  nom: id,
  role: 'employe',
  permissions,
});

// Elle donne l'accord et elle paie : la responsable des finances.
const responsable = (id = 'finances') =>
  acteur(id, 'edit:expense-approval', 'edit:expense-payment');

const depense = (overrides: Partial<DepenseCircuit> = {}): DepenseCircuit => ({
  statut: 'SOUMISE',
  niveauxRequis: 1,
  initiateurId: 'initiateur',
  validation1ParId: null,
  validation2ParId: null,
  montant: '100000.00',
  montantFacture: null,
  livraisonRequise: true,
  totalPaye: 0,
  ...overrides,
});

describe('règles du circuit de dépense', () => {
  it('exige deux validations à partir du seuil ou hors budget', () => {
    expect(niveauxRequis(499_999, 500_000, false)).toBe(1);
    expect(niveauxRequis(500_000, 500_000, false)).toBe(2);
    expect(niveauxRequis(1_000, 500_000, true)).toBe(2);
  });

  it('interdit de valider sa propre demande, sauf à la responsable des finances', () => {
    expect(
      blocageValidation(
        depense(),
        acteur('initiateur', 'edit:expenses', 'edit:expense-approval'),
      ),
    ).toMatch(/vous avez demandé/i);
    expect(
      blocageValidation(depense(), acteur('autre', 'edit:expense-approval')),
    ).toBeNull();
    // Les siennes sont déjà payées : elles n'attendent personne.
    expect(blocageValidation(depense(), responsable('initiateur'))).toBeNull();
    expect(
      blocageValidation(
        depense({ statut: 'VALIDATION_FINALE', validation1ParId: 'v1' }),
        responsable('initiateur'),
      ),
    ).toBeNull();
    const admin: Acteur = { ...acteur('initiateur'), role: 'admin' };
    expect(blocageValidation(depense(), admin)).toBeNull();
    // Demander des dépenses ne donne pas le droit de les accepter.
    expect(
      blocageValidation(depense(), acteur('initiateur', 'edit:expenses')),
    ).toMatch(/pas le droit d'accepter/);
  });

  it("fait sortir l'argent quand la responsable des finances valide", () => {
    expect(tientLesFinances(responsable())).toBe(true);
    expect(tientLesFinances(acteur('chef', 'edit:expense-approval'))).toBe(
      false,
    );
    expect(validerPaie(depense(), responsable())).toBe(true);
    // Une personne qui donne seulement son accord ne sort pas l'argent.
    expect(
      validerPaie(depense(), acteur('chef', 'edit:expense-approval')),
    ).toBe(false);
    // Une grosse demande attend d'abord un deuxième accord…
    const grosse = depense({ niveauxRequis: 2 });
    expect(validerPaie(grosse, responsable())).toBe(false);
    expect(blocageValidation(grosse, responsable())).toBeNull();
    // … donné par quelqu'un d'autre, puis elle paie.
    const direction = acteur(
      'direction',
      'edit:expense-approval',
      'edit:expense-final-approval',
      'edit:expense-payment',
    );
    const enFinale = depense({
      statut: 'VALIDATION_FINALE',
      niveauxRequis: 2,
      validation1ParId: 'finances',
    });
    expect(blocageValidation(enFinale, direction)).toBeNull();
    expect(validerPaie(enFinale, direction)).toBe(false);
    // Les siennes n'attendent personne, quel que soit le montant.
    expect(validerPaie(grosse, responsable('initiateur'))).toBe(true);
    expect(validerPaie(depense({ statut: 'PAYEE' }), responsable())).toBe(
      false,
    );
  });

  it('ne laisse noter une dépense déjà payée que par la responsable des finances', () => {
    expect(blocageDepenseFaite(responsable())).toBeNull();
    for (const autre of [
      acteur('demandeur', 'edit:expenses'),
      acteur('chef', 'edit:expense-approval'),
      acteur('caisse', 'edit:expense-payment'),
    ])
      expect(blocageDepenseFaite(autre)).toMatch(/donnera son accord/);
  });

  it('réserve chaque niveau de validation au rôle correspondant', () => {
    expect(
      blocageValidation(
        depense(),
        acteur('autre', 'edit:expense-final-approval'),
      ),
    ).toMatch(/pas le droit d'accepter/);
    expect(
      blocageValidation(
        depense({ statut: 'VALIDATION_FINALE', validation1ParId: 'v1' }),
        acteur('v2', 'edit:expense-approval'),
      ),
    ).toMatch(/deuxième accord/);
  });

  it('impose une seconde personne pour la validation finale', () => {
    const enFinale = depense({
      statut: 'VALIDATION_FINALE',
      niveauxRequis: 2,
      validation1ParId: 'v1',
    });
    expect(
      blocageValidation(enFinale, acteur('v1', 'edit:expense-final-approval')),
    ).toMatch(/autre personne/);
    expect(
      blocageValidation(enFinale, acteur('v2', 'edit:expense-final-approval')),
    ).toBeNull();
  });

  it('exige la livraison avant la facture quand la catégorie le prévoit', () => {
    const comptable = acteur('comptable', 'edit:expense-payment');
    expect(blocageFacture(depense({ statut: 'VALIDEE' }), comptable)).toMatch(
      /livraison/,
    );
    expect(
      blocageFacture(depense({ statut: 'RECEPTIONNEE' }), comptable),
    ).toBeNull();
    expect(
      blocageFacture(
        depense({ statut: 'VALIDEE', livraisonRequise: false }),
        comptable,
      ),
    ).toBeNull();
  });

  it('laisse le demandeur ou le service exécutant constater la livraison', () => {
    const validee = depense({ statut: 'VALIDEE' });
    expect(blocageReception(validee, acteur('initiateur'))).toBeNull();
    expect(blocageReception(validee, acteur('tiers'))).not.toBeNull();
    expect(
      blocageReception(
        depense({ statut: 'VALIDEE', livraisonRequise: false }),
        acteur('initiateur'),
      ),
    ).toMatch(/livraison/);
  });

  it('attend la facture quand une autre personne paie, pas quand la responsable paie', () => {
    const caisse = acteur('caisse', 'edit:expense-payment');
    expect(blocagePaiement(depense({ statut: 'FACTUREE' }), caisse)).toBeNull();
    expect(blocagePaiement(depense({ statut: 'VALIDEE' }), caisse)).toMatch(
      /Ajoutez d'abord la facture/,
    );
    expect(
      blocagePaiement(
        depense({ statut: 'FACTUREE' }),
        acteur('initiateur', 'edit:expense-payment'),
      ),
    ).toMatch(/vous avez demandé/i);
    for (const statut of [
      'VALIDEE',
      'RECEPTIONNEE',
      'FACTUREE',
      'PAYEE_PARTIELLEMENT',
    ])
      expect(blocagePaiement(depense({ statut }), responsable())).toBeNull();
    // Elle paie aussi ce qu'elle a demandé ou accepté.
    expect(
      blocagePaiement(
        depense({ statut: 'VALIDEE', validation1ParId: 'initiateur' }),
        responsable('initiateur'),
      ),
    ).toBeNull();
    for (const statut of ['SOUMISE', 'PAYEE', 'ANNULEE'])
      expect(blocagePaiement(depense({ statut }), responsable())).toMatch(
        /ne se paie pas maintenant/,
      );
    expect(
      blocagePaiement(depense({ statut: 'FACTUREE' }), acteur('x')),
    ).toMatch(/pas le droit de payer/);
  });

  it("réserve l'annulation après paiement à la responsable des finances", () => {
    const valideur = acteur('v1', 'edit:expense-approval');
    for (const statut of ['PAYEE', 'PAYEE_PARTIELLEMENT']) {
      const payee = depense({ statut, totalPaye: 10 });
      expect(blocageAnnulation(payee, valideur)).toMatch(/déjà payée/);
      expect(blocageAnnulation(payee, acteur('initiateur'))).toMatch(
        /déjà payée/,
      );
      expect(blocageAnnulation(payee, responsable())).toBeNull();
      expect(
        blocageAnnulation({ ...payee, anneeTerminee: true }, responsable()),
      ).toMatch(/terminée/);
    }
    expect(
      blocageAnnulation(depense({ statut: 'VALIDEE' }), acteur('initiateur')),
    ).toMatch(/donne les accords/);
    expect(
      blocageAnnulation(depense({ statut: 'VALIDEE' }), valideur),
    ).toBeNull();
    expect(blocageAnnulation(depense(), acteur('initiateur'))).toBeNull();
    expect(blocageAnnulation(depense(), responsable())).toBeNull();
    expect(
      blocageAnnulation(depense({ statut: 'ANNULEE' }), responsable()),
    ).toMatch(/ne peut plus/);
  });

  it("ne propose à l'écran que les actions réellement permises", () => {
    const actions = actionsPossibles(
      depense({ statut: 'BROUILLON' }),
      acteur('initiateur', 'edit:expenses'),
    );
    expect(actions).toMatchObject({
      modifier: true,
      soumettre: true,
      valider: false,
      validerPaie: false,
      payer: false,
      annuler: true,
    });
    expect(actionsPossibles(depense(), responsable())).toMatchObject({
      valider: true,
      validerPaie: true,
      payer: false,
      annuler: true,
    });
    expect(
      actionsPossibles(depense({ statut: 'PAYEE' }), responsable()),
    ).toMatchObject({ valider: false, payer: false, annuler: true });
  });

  it("n'explique un refus qu'à la personne qui a ce rôle", () => {
    const enFinale = depense({
      statut: 'VALIDATION_FINALE',
      validation1ParId: 'v1',
    });
    expect(
      actionsPossibles(enFinale, acteur('v1', 'edit:expense-final-approval'))
        .blocageValidation,
    ).toMatch(/déjà donné/);
    // Aux autres, l'écran dit seulement qui doit agir.
    for (const statut of ['SOUMISE', 'VALIDATION_FINALE', 'FACTUREE'])
      expect(
        actionsPossibles(
          depense({ statut }),
          acteur('initiateur', 'edit:expenses'),
        ),
      ).toMatchObject({ blocageValidation: null, blocagePaiement: null });
  });

  it('refuse les montants nuls, négatifs ou trop précis', () => {
    expect(parseMontant('12 500,50', 'Montant')).toBe(12500.5);
    expect(() => parseMontant('0', 'Montant')).toThrow();
    expect(() => parseMontant('-5', 'Montant')).toThrow();
    expect(() => parseMontant('1.234', 'Montant')).toThrow();
  });

  it("dit pour chaque étape si l'acteur peut la faire", () => {
    const caisse = acteur('caisse', 'edit:expense-payment');
    const chef = acteur('chef', 'edit:expense-approval');
    expect(blocageEtape(depense(), chef)).toBeNull();
    expect(blocageEtape(depense(), responsable())).toBeNull();
    expect(blocageEtape(depense(), caisse)).toMatch(/pas le droit/);
    // La livraison se note par la personne qui a demandé, ou par la caisse.
    const acceptee = depense({ statut: 'VALIDEE', validation1ParId: 'chef' });
    expect(blocageEtape(acceptee, acteur('initiateur'))).toBeNull();
    expect(blocageEtape(acceptee, caisse)).toBeNull();
    expect(blocageEtape(acceptee, responsable())).toBeNull();
    expect(blocageEtape(acceptee, chef)).toMatch(/livraison/);
    // Sans livraison à attendre, l'étape suivante est la facture.
    const sansLivraison = depense({
      statut: 'VALIDEE',
      livraisonRequise: false,
    });
    expect(blocageEtape(sansLivraison, acteur('initiateur'))).toMatch(
      /pas le droit de payer/,
    );
    expect(blocageEtape(sansLivraison, caisse)).toBeNull();
    expect(blocageEtape(depense({ statut: 'FACTUREE' }), caisse)).toBeNull();
    // Une demande pas envoyée ou déjà payée n'attend personne.
    for (const statut of ['BROUILLON', 'REJETEE', 'PAYEE', 'ANNULEE'])
      expect(blocageEtape(depense({ statut }), caisse)).toBeUndefined();
  });

  it("nomme l'étape suivante du circuit", () => {
    const etapes = (livraisonRequise: boolean) =>
      [
        'SOUMISE',
        'VALIDATION_FINALE',
        'VALIDEE',
        'RECEPTIONNEE',
        'FACTUREE',
        'PAYEE_PARTIELLEMENT',
        'PAYEE',
      ].map((statut) => etapeSuivante(depense({ statut, livraisonRequise })));
    const [accord, fin] = [
      ['ACCORD', 'ACCORD'],
      ['FACTURE', 'PAIEMENT', 'PAIEMENT', null],
    ];
    expect(etapes(true)).toEqual([...accord, 'LIVRAISON', ...fin]);
    expect(etapes(false)).toEqual([...accord, 'FACTURE', ...fin]);
  });
});
