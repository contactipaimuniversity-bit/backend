import { anneeDuJour } from './annee-etudiants';

const annee = (libelle: string, statut = 'EN_COURS') => {
  const debut = Number(libelle.slice(0, 4));
  return {
    libelle,
    statut,
    dateDebut: new Date(Date.UTC(debut, 9, 1)),
    dateFin: new Date(Date.UTC(debut + 1, 6, 31)),
  };
};
const proposee = (annees: Array<ReturnType<typeof annee>>, jour: string) =>
  anneeDuJour(annees, new Date(jour))?.libelle;

describe("l'année proposée d'abord", () => {
  // Les plus récentes d'abord, comme les écrans les reçoivent.
  const annees = [
    annee('2027-2028', 'EN_COURS'),
    annee('2026-2027', 'EN_COURS'),
    annee('2025-2026', 'CLOTUREE'),
  ];

  it("est celle d'aujourd'hui, même quand la suivante est déjà créée", () => {
    expect(proposee(annees, '2026-12-25')).toBe('2026-2027');
    expect(proposee(annees, '2027-11-02')).toBe('2027-2028');
  });

  it("est la première ouverte quand le jour n'est dans aucune année", () => {
    expect(proposee(annees, '2027-08-15')).toBe('2027-2028');
    expect(proposee(annees, '2026-03-01')).toBe('2027-2028');
  });

  it('reste la dernière connue quand tout est terminé', () => {
    expect(proposee([annee('2025-2026', 'CLOTUREE')], '2026-03-01')).toBe(
      '2025-2026',
    );
    expect(proposee([], '2026-03-01')).toBeUndefined();
  });
});
