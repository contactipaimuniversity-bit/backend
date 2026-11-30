import {
  bornesLocales,
  moisASuivre,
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

  it('suit novembre, à payer avant le 5 décembre', () => {
    const calendrier = [
      { nom: 'Novembre', dateLimite: new Date('2026-12-04T23:00:00Z') },
      { nom: 'Décembre', dateLimite: new Date('2027-01-04T23:00:00Z') },
    ];
    const suivi = (date: string) =>
      moisASuivre(calendrier, new Date(date))?.nom;
    expect(suivi('2026-11-10T12:00:00Z')).toBe('Novembre');
    expect(suivi('2026-11-30T12:00:00Z')).toBe('Novembre');
    expect(suivi('2026-12-20T12:00:00Z')).toBe('Novembre');
    expect(suivi('2026-12-25T12:00:00Z')).toBe('Décembre');
    expect(suivi('2027-06-01T12:00:00Z')).toBe('Décembre');
    expect(moisASuivre([], new Date())).toBeUndefined();
  });

  it('distingue payé, partiel, non payé et rien à payer', () => {
    expect(statutMensualite(25000, 0)).toBe('PAYE');
    expect(statutMensualite(25000, 10000)).toBe('PARTIEL');
    expect(statutMensualite(25000, 25000)).toBe('NON_PAYE');
    expect(statutMensualite(0, 0)).toBe('RIEN_A_PAYER');
  });
});
