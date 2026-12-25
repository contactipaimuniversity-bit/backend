import { rechercheNotee, rechercheSouple, ressemble } from './recherche';

const personnes: Array<[string, string, string | null, string | null]> = [
  ['dinga', 'Dominique Gérard DINGA', '06 612 34 56', '26GC0012'],
  ['mabiala', 'Philippe MABIALA', '05 500 00 01', '26GC0004'],
  ['nkounkou', 'Chancelle NKOUNKOU', null, null],
  ['dongo', 'Domi DONGO', null, null],
  ['bemba', 'Jordan BEMBA', '06 777 10 20', '26GL0010'],
  ['bamba', 'Prince BAMBA', null, null],
  ['malonga', 'Jean Pierre MALONGA', null, null],
  ['mpassi', 'Joseph MPASSI', null, null],
];
const fiches = personnes.map(([id, ...textes]) => ({ id, textes }));
const cherche = (requete: string) => rechercheSouple(fiches, requete);

describe('rechercheSouple', () => {
  it('ignore accents, majuscules et ordre des mots', () => {
    expect(cherche('gerard')).toEqual(['dinga']);
    expect(cherche('dominique dinga')).toEqual(['dinga']);
    expect(cherche('Dinga Dominique')).toEqual(['dinga']);
  });

  it('accepte un début ou un bout de mot', () => {
    expect(cherche('nkoun')).toEqual(['nkounkou']);
    expect(cherche('dom')).toEqual(['dinga', 'dongo']);
    expect(cherche('passi')).toEqual(['mpassi']);
  });

  it("trouve ce qui s'écrit comme ça se prononce", () => {
    expect(cherche('dominik')).toEqual(['dinga']);
    expect(cherche('filipe mabyala')).toEqual(['mabiala']);
    expect(cherche('nkunku')).toEqual(['nkounkou']);
    expect(cherche('shancel')).toEqual(['nkounkou']);
    expect(cherche('mpasi josef')).toEqual(['mpassi']);
  });

  it('pardonne les lettres oubliées, en trop, changées ou inversées', () => {
    expect(cherche('jrdan bmeba')).toEqual(['bemba']);
    expect(cherche('chancell nkounko')).toEqual(['nkounkou']);
    expect(cherche('jordann benba')).toEqual(['bemba']);
    expect(cherche('malonnga')).toEqual(['malonga']);
  });

  it('accepte les mots collés ou coupés, et un mot de trop', () => {
    expect(cherche('jeanpierre malonga')).toEqual(['malonga']);
    expect(cherche('bembajordan')).toEqual(['bemba']);
    expect(cherche('m passi')).toEqual(['mpassi']);
    expect(cherche('madame Chancelle')).toEqual(['nkounkou']);
    expect(cherche('chancelle nkounkou infirmière')).toEqual(['nkounkou']);
  });

  it('préfère ce qui est bien écrit', () => {
    expect(cherche('bamba')).toEqual(['bamba']);
    expect(cherche('bemba')).toEqual(['bemba']);
    expect(rechercheNotee(fiches, 'bemba').niveau).toBe(4);
    expect(rechercheNotee(fiches, 'bemda').niveau).toBe(2);
  });

  it('ajoute les noms voisins quand on choisit une personne', () => {
    expect(rechercheSouple(fiches, 'bemba', { voisins: true })).toEqual([
      'bemba',
      'bamba',
    ]);
  });

  it('retrouve un numéro sans ses espaces ni ses zéros, ou avec un chiffre faux', () => {
    expect(cherche('066123456')).toEqual(['dinga']);
    expect(cherche('+242 06 612 34 56')).toEqual(['dinga']);
    expect(cherche('066123457')).toEqual(['dinga']);
    expect(cherche('26 gc 0004')).toEqual(['mabiala']);
    expect(cherche('26gc4')).toEqual(['mabiala']);
  });

  it("retrouve un reçu sans l'année ni les zéros", () => {
    const recus = [
      { id: 'a', textes: ['RC-2026-000126'] },
      { id: 'b', textes: ['RC-2026-000012'] },
    ];
    expect(rechercheSouple(recus, 'RC126')).toEqual(['a']);
    expect(rechercheSouple(recus, 'rc 2026 126')).toEqual(['a']);
    expect(rechercheSouple(recus, 'rc12')).toEqual(['b']);
  });

  it("ne rapproche pas un nom d'un quartier que l'écran ne montre pas", () => {
    const fiche = { id: 'a', textes: ['Rose MABIALA', { ferme: 'Bacongo' }] };
    expect(rechercheSouple([fiche], 'bacongo')).toEqual(['a']);
    expect(rechercheSouple([fiche], 'bakongo')).toEqual(['a']);
    expect(rechercheSouple([fiche], 'baconga')).toEqual([]);
  });

  it('ne propose rien de trop éloigné', () => {
    expect(cherche('kouassi')).toEqual([]);
    expect(cherche('xyz')).toEqual([]);
    expect(cherche('')).toEqual([]);
  });

  it("dit si deux textes se ressemblent, dans l'ordre qu'on veut", () => {
    expect(ressemble('genie sivil', 'Génie Civil')).toBe(true);
    expect(ressemble('gestion', 'Génie Civil')).toBe(false);
  });
});
