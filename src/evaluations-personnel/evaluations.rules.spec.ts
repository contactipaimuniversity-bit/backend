import {
  etatCampagne,
  grilleDe,
  lireNotes,
  lireRubriques,
  metierProche,
  moyenne,
  sansNote,
} from './evaluations.rules';

const grille = lireRubriques([
  { id: 'r1', titre: 'A', lignes: [{ id: 'q1', texte: 'Un' }] },
  { id: 'r2', titre: 'B', lignes: [{ id: 'q2', texte: 'Deux' }] },
]);

describe('évaluation du personnel', () => {
  it('garde les identifiants connus et en donne aux nouvelles lignes', () => {
    expect(grille[0].lignes[0].id).toBe('q1');
    const [rubrique] = lireRubriques([
      {
        titre: 'A',
        lignes: [
          { id: 'x', texte: 'Un' },
          { id: 'x', texte: 'Deux' },
        ],
      },
    ]);
    expect(rubrique.id).toBeTruthy();
    expect(rubrique.lignes[1].id).not.toBe('x');
  });

  it('refuse une note hors de 1 à 10 et ignore les questions inconnues', () => {
    for (const note of [0, 11, 5.5, 'abc'])
      expect(() => lireNotes({ q1: { note } }, grille)).toThrow();
    expect(lireNotes({ autre: { note: 5 } }, grille)).toEqual({});
  });

  it('compte les questions sans note et la moyenne', () => {
    const notes = lireNotes({ q1: { note: 5 } }, grille);
    expect(sansNote(notes, grille)).toBe(1);
    expect(moyenne(notes, grille)).toBe(5);
    expect(
      moyenne(lireNotes({ q1: { note: 5 }, q2: { note: 8 } }, grille), grille),
    ).toBe(6.5);
    expect(moyenne({}, grille)).toBeNull();
  });

  it('réunit le poste, les objectifs et les compétences', () => {
    const complete = grilleDe({
      poste: [grille[0]],
      objectifs: [],
      competences: [grille[1]],
    });
    expect(complete.map((item) => item.source)).toEqual([
      'POSTE',
      'COMPETENCES',
    ]);
  });

  it('propose le métier le plus proche de la fonction', () => {
    const proche = (fonction: string, categorie = 'ADMINISTRATIF') =>
      metierProche({ fonction, categorie });
    expect(proche('Directeur général')).toBe('direction-generale');
    expect(proche('Directrice des études')).toBe('responsable-academique');
    expect(proche('Secrétaire')).toBe('secretaire-comptable');
    expect(proche('Secrétaire générale')).toBe('responsable-administratif');
    expect(proche('Secrétaire académique')).toBe('secretaire-comptable');
    expect(proche('Caissière')).toBe('secretaire-comptable');
    expect(proche('Informaticien')).toBe('responsable-informatique');
    expect(proche('Gardien', 'TECHNIQUE')).toBe('autre-metier');
    expect(proche('Enseignant · Comptabilité', 'ENSEIGNANT_PERMANENT')).toBe(
      'autre-metier',
    );
  });

  it('ouvre et ferme la campagne au jour de Brazzaville', () => {
    const campagne = {
      statut: 'OUVERTE',
      dateDebut: new Date('2026-11-30T00:00:00Z'),
      dateFin: new Date('2026-12-05T00:00:00Z'),
    };
    const etat = (date: string) => etatCampagne(campagne, new Date(date));
    // 23 h 30 UTC le 29 : il est déjà 0 h 30 le 30 à Brazzaville.
    expect(etat('2026-11-29T22:30:00Z')).toBe('A_VENIR');
    expect(etat('2026-11-29T23:30:00Z')).toBe('EN_COURS');
    expect(etat('2026-12-05T22:30:00Z')).toBe('EN_COURS');
    expect(etat('2026-12-05T23:30:00Z')).toBe('TERMINEE');
    expect(
      etatCampagne(
        { ...campagne, statut: 'CLOTUREE' },
        new Date('2026-12-01T12:00:00Z'),
      ),
    ).toBe('CLOTUREE');
  });
});
