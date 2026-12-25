import { recettes, recettesPar } from './recettes';

const paiement = (id: string, montant: number, annulePar?: string) => ({
  id,
  montant,
  typePaiement: 'MENSUALITE',
  saisiParNom: 'Caisse',
  annulation: annulePar ? { id: annulePar } : null,
  annulePaiement: null,
});
const annulation = (id: string, montant: number, de: string) => ({
  id,
  montant,
  typePaiement: 'ANNULATION',
  saisiParNom: 'Directrice',
  annulation: null,
  annulePaiement: { id: de, typePaiement: 'MENSUALITE', saisiParNom: 'Caisse' },
});
const total = (lignes: Array<{ montant: number }>) =>
  lignes.reduce((somme, ligne) => somme + ligne.montant, 0);

describe('Argent reçu sur une période', () => {
  it('oublie un paiement annulé dans la même période', () => {
    const lignes = recettes([
      paiement('a', 30000),
      paiement('b', 25000, 'c'),
      annulation('c', -25000, 'b'),
    ]);
    expect(lignes.map((ligne) => ligne.id)).toEqual(['a']);
    expect(total(lignes)).toBe(30000);
  });

  it('garde en novembre un paiement annulé en décembre, et le retire de décembre', () => {
    const novembre = recettes([
      paiement('a', 30000),
      paiement('b', 25000, 'c'),
    ]);
    expect(total(novembre)).toBe(55000);
    expect(novembre.some((ligne) => ligne.retrait)).toBe(false);

    const decembre = recettes([
      paiement('d', 40000),
      annulation('c', -25000, 'b'),
    ]);
    expect(total(decembre)).toBe(15000);
    expect(decembre.find((ligne) => ligne.retrait)).toMatchObject({
      id: 'c',
      typePaiement: 'MENSUALITE',
      saisiParNom: 'Caisse',
    });
  });

  it('donne le même total mois par mois que sur toute la période', () => {
    const lignes = [
      { ...paiement('b', 25000, 'c'), mois: 'novembre' },
      { ...annulation('c', -25000, 'b'), mois: 'décembre' },
      { ...paiement('d', 40000), mois: 'décembre' },
    ];
    const parMois = recettesPar(lignes, (ligne) => ligne.mois);
    expect(total(parMois)).toBe(total(recettes(lignes)));
    expect(total(parMois.filter((ligne) => ligne.mois === 'novembre'))).toBe(
      25000,
    );
  });
});
