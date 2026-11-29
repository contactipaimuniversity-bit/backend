import {
  bornesLocales,
  moisASuivre,
  moisSuivant,
  statutMensualite,
} from './suivi-finances.rules';

describe('suivi des finances', () => {
  it('borne une période à l’heure de Brazzaville', () => {
    const { gte, lt } = bornesLocales('2026-11-01', '2026-11-30');
    expect(gte.toISOString()).toBe('2026-10-31T23:00:00.000Z');
    expect(lt.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(() => bornesLocales('2026-11-30', '2026-11-01')).toThrow();
    expect(() => bornesLocales('2026-02-31')).toThrow();
  });

  it('suit le mois suivant à partir du 25', () => {
    expect(moisASuivre(new Date('2026-11-24T12:00:00Z'))).toBe('2026-11');
    expect(moisASuivre(new Date('2026-11-29T12:00:00Z'))).toBe('2026-12');
    expect(moisASuivre(new Date('2026-12-31T12:00:00Z'))).toBe('2027-01');
    expect(moisSuivant('2026-12')).toBe('2027-01');
  });

  it('distingue payé, partiel, non payé et sans échéance', () => {
    expect(statutMensualite(9, 25000, 0)).toBe('PAYE');
    expect(statutMensualite(9, 25000, 10000)).toBe('PARTIEL');
    expect(statutMensualite(9, 25000, 25000)).toBe('NON_PAYE');
    expect(statutMensualite(9, 0, 0)).toBe('RIEN_A_PAYER');
    expect(statutMensualite(0, 0, 0)).toBe('SANS_ECHEANCE');
  });
});
