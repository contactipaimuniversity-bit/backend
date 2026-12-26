import {
  Acteur,
  actionsPossibles,
  blocageAnnulation,
  blocageDepenseFaite,
  blocageValidation,
  DepenseCircuit,
  niveauxRequis,
  parseMontant,
  STATUTS_A_VALIDER,
  tientLesFinances,
  validerPaie,
} from './depenses.rules';

const acteur = (id: string, ...permissions: string[]): Acteur => ({
  id,
  nom: id,
  role: 'employe',
  permissions,
});

// Elle valide pour tout le monde et pour elle : la responsable des finances.
const responsable = (id = 'finances') =>
  acteur(id, 'edit:expense-approval', 'edit:expense-payment');

const depense = (overrides: Partial<DepenseCircuit> = {}): DepenseCircuit => ({
  statut: 'SOUMISE',
  niveauxRequis: 1,
  initiateurId: 'initiateur',
  validation1ParId: null,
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
    // Demander des dépenses ne donne pas le droit de les valider.
    expect(
      blocageValidation(depense(), acteur('initiateur', 'edit:expenses')),
    ).toMatch(/pas le droit de valider/);
  });

  it("fait sortir l'argent à chaque validation, qui que ce soit qui valide", () => {
    const chef = acteur('chef', 'edit:expense-approval');
    expect(tientLesFinances(responsable())).toBe(true);
    expect(tientLesFinances(chef)).toBe(false);
    for (const qui of [chef, responsable()])
      expect(validerPaie(depense(), qui)).toBe(true);
    // Rien ne sort pour qui ne peut pas valider, ni quand c'est déjà fait.
    expect(validerPaie(depense(), acteur('x', 'edit:expenses'))).toBe(false);
    for (const statut of ['BROUILLON', 'PAYEE', 'REJETEE', 'ANNULEE'])
      expect(validerPaie(depense({ statut }), responsable())).toBe(false);
  });

  it('attend le deuxième de deux accords pour payer', () => {
    const grosse = depense({ niveauxRequis: 2 });
    expect(blocageValidation(grosse, responsable())).toBeNull();
    expect(validerPaie(grosse, responsable())).toBe(false);
    const enFinale = depense({
      statut: 'VALIDATION_FINALE',
      niveauxRequis: 2,
      validation1ParId: 'finances',
    });
    expect(
      validerPaie(enFinale, acteur('direction', 'edit:expense-final-approval')),
    ).toBe(true);
    // Celle qui a donné le premier ne donne pas aussi le deuxième.
    expect(validerPaie(enFinale, responsable())).toBe(false);
    // Les siennes n'attendent personne, quel que soit le montant.
    expect(validerPaie(grosse, responsable('initiateur'))).toBe(true);
  });

  it("fait payer en la validant une dépense d'avant, acceptée mais pas payée", () => {
    for (const statut of STATUTS_A_VALIDER.slice(2)) {
      expect(validerPaie(depense({ statut }), responsable())).toBe(true);
      expect(
        actionsPossibles(depense({ statut }), responsable()),
      ).toMatchObject({ valider: true, validerPaie: true });
    }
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
    ).toMatch(/pas le droit de valider/);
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

  it("réserve l'annulation après paiement à la responsable des finances", () => {
    const valideur = acteur('v1', 'edit:expense-approval');
    for (const payee of [
      depense({ statut: 'PAYEE', totalPaye: 10 }),
      depense({ statut: 'PAYEE_PARTIELLEMENT', totalPaye: 10 }),
    ]) {
      expect(blocageAnnulation(payee, valideur)).toMatch(/déjà payée/);
      expect(blocageAnnulation(payee, acteur('initiateur'))).toMatch(
        /déjà payée/,
      );
      expect(blocageAnnulation(payee, responsable())).toBeNull();
      expect(
        blocageAnnulation({ ...payee, anneeTerminee: true }, responsable()),
      ).toMatch(/terminée/);
    }
    // Pas encore payée : la personne qui l'a demandée, ou qui donne les accords.
    for (const qui of [acteur('initiateur'), valideur, responsable()])
      expect(blocageAnnulation(depense(), qui)).toBeNull();
    expect(blocageAnnulation(depense(), acteur('tiers'))).toMatch(
      /ne peut être annulée que par/,
    );
    expect(
      blocageAnnulation(
        depense({ statut: 'ANNULEE', totalPaye: 10 }),
        responsable(),
      ),
    ).toMatch(/déjà annulée/);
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
      annuler: true,
    });
    expect(actionsPossibles(depense(), responsable())).toMatchObject({
      valider: true,
      validerPaie: true,
      annuler: true,
    });
    expect(
      actionsPossibles(depense({ statut: 'PAYEE' }), responsable()),
    ).toMatchObject({ valider: false, validerPaie: false, annuler: true });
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
    for (const statut of ['SOUMISE', 'VALIDATION_FINALE'])
      expect(
        actionsPossibles(
          depense({ statut }),
          acteur('initiateur', 'edit:expenses'),
        ).blocageValidation,
      ).toBeNull();
  });

  it('refuse les montants nuls, négatifs ou trop précis', () => {
    expect(parseMontant('12 500,50', 'Montant')).toBe(12500.5);
    expect(() => parseMontant('0', 'Montant')).toThrow();
    expect(() => parseMontant('-5', 'Montant')).toThrow();
    expect(() => parseMontant('1.234', 'Montant')).toThrow();
  });
});
