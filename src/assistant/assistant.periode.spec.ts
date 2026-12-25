import { readFileSync } from 'fs';
import { join } from 'path';
import { lirePeriodeTexte } from './assistant.periode';
import { encoder, lireVocabulaire } from './assistant.tokenizer';

describe('période lue sans modèle de langage', () => {
  const AUJOURDHUI = '2026-12-11'; // un vendredi

  it('lit un mois cité, sans année : le plus récent passé', () => {
    expect(
      lirePeriodeTexte(
        'Le mois de novembre  nous fait en caisser combien',
        AUJOURDHUI,
      ),
    ).toEqual({
      du: '2026-11-01',
      au: '2026-11-30',
      libelle: 'en novembre 2026',
    });
    expect(lirePeriodeTexte('encaissé en mars', AUJOURDHUI)).toEqual({
      du: '2026-03-01',
      au: '2026-03-31',
      libelle: 'en mars 2026',
    });
    expect(lirePeriodeTexte('en Février 2025 ?', AUJOURDHUI)?.du).toBe(
      '2025-02-01',
    );
  });

  it('arrête le mois en cours à aujourd’hui', () => {
    expect(lirePeriodeTexte('paiements de décembre', AUJOURDHUI)).toEqual({
      du: '2026-12-01',
      au: '2026-12-11',
      libelle: 'en décembre 2026',
    });
  });

  it('lit les jours et les semaines', () => {
    expect(lirePeriodeTexte('hier', AUJOURDHUI)?.du).toBe('2026-12-10');
    expect(
      lirePeriodeTexte("ce qu'on a encaissé aujourdhui", AUJOURDHUI)?.du,
    ).toBe(AUJOURDHUI);
    expect(lirePeriodeTexte('la semaine dernière', AUJOURDHUI)).toMatchObject({
      du: '2026-11-30',
      au: '2026-12-06',
    });
    expect(lirePeriodeTexte('cette semaine', AUJOURDHUI)?.du).toBe(
      '2026-12-07',
    );
    expect(lirePeriodeTexte('les 10 derniers jours', AUJOURDHUI)?.du).toBe(
      '2026-12-02',
    );
    expect(lirePeriodeTexte('le mois dernier', AUJOURDHUI)?.libelle).toBe(
      'en novembre 2026',
    );
  });

  it('lit « depuis octobre » et « en 2026 »', () => {
    expect(
      lirePeriodeTexte('combien encaissé depuis octobre', AUJOURDHUI),
    ).toEqual({
      du: '2026-10-01',
      au: AUJOURDHUI,
      libelle: 'depuis octobre 2026',
    });
    expect(lirePeriodeTexte('les paiements en 2025', AUJOURDHUI)).toEqual({
      du: '2025-01-01',
      au: '2025-12-31',
      libelle: 'en 2025',
    });
    // Une année scolaire n'est pas une année civile.
    expect(lirePeriodeTexte('inscrits en 2026-2027', AUJOURDHUI)).toBeNull();
  });

  it('ne voit pas de période là où il n’y en a pas', () => {
    expect(
      lirePeriodeTexte('qui doit le plus d argent', AUJOURDHUI),
    ).toBeNull();
    expect(
      lirePeriodeTexte('les sept derniers prospects', AUJOURDHUI),
    ).toBeNull();
    expect(
      lirePeriodeTexte('mais combien de boursiers', AUJOURDHUI),
    ).toBeNull();
  });
});

describe('tokenizer de la recherche par le sens', () => {
  const vocabulaire = lireVocabulaire(
    readFileSync(
      join(__dirname, '..', '..', 'modeles', 'assistant', 'vocab.txt'),
      'utf8',
    ),
  );

  // Identifiants donnés par le tokenizer d'origine (transformers.js) sur le même vocabulaire.
  it('découpe comme le tokenizer d’origine, fautes et symboles compris', () => {
    expect(
      encoder(
        vocabulaire,
        'query: Le mois de novembre  nous fait en caisser combien',
      ),
    ).toEqual([
      0, 37, 820, 12, 448, 6565, 8, 7467, 1230, 1793, 22, 40014, 1282, 78288, 2,
    ]);
    expect(
      encoder(vocabulaire, 'query: Ça coûte combien ? 25 000 FCFA… «école» 😀'),
    ).toEqual([
      0, 37, 820, 12, 12197, 29986, 13, 78288, 486, 492, 1419, 7352, 7143, 27,
      80, 30447, 142, 6, 3, 2,
    ]);
  });

  it('coupe un texte trop long en gardant la fin de séquence', () => {
    const ids = encoder(vocabulaire, 'encaissé '.repeat(300));
    expect(ids).toHaveLength(128);
    expect(ids[127]).toBe(2);
  });
});
