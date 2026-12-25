import { parseNote } from './saisie';

describe('parseNote', () => {
  it('accepte toutes les notes à deux décimales, de 0 au barème', () => {
    for (let centieme = 0; centieme <= 2000; centieme += 1) {
      const note = Number((centieme / 100).toFixed(2));
      expect(parseNote(note, 20)).toBe(note);
    }
    expect(parseNote('8,2', 20)).toBe(8.2);
  });

  it('refuse une note trop précise ou hors du barème', () => {
    expect(() => parseNote('12,345', 20)).toThrow('deux chiffres au plus');
    expect(() => parseNote(21, 20)).toThrow('entre 0 et 20');
    expect(() => parseNote('', 20)).toThrow('entre 0 et 20');
  });
});
