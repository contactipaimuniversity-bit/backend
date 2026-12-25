import { duMois, maintenantLocal } from './heure-locale';

describe("l'heure et les mois de l'école", () => {
  it("donne le jour et l'heure de Brazzaville, pas ceux du serveur", () => {
    // 23 h 30 à Londres : il est déjà minuit et demi, le lendemain, à l'école.
    const { jour, heure } = maintenantLocal(new Date('2026-12-24T23:30:00Z'));
    expect(jour.toISOString().slice(0, 10)).toBe('2026-12-25');
    expect(heure).toBe('00:30');
  });

  it('écrit le mois en toutes lettres', () => {
    expect(duMois(2026, 12)).toBe('de décembre 2026');
    expect(duMois(2026, 10)).toBe("d'octobre 2026");
    expect(duMois(2027, 4)).toBe("d'avril 2027");
    expect(duMois(2027, 8)).toBe("d'août 2027");
  });
});
