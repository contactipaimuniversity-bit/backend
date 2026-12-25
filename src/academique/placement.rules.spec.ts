import {
  ClasseAChoisir,
  classeConseillee,
  classerClasses,
} from './placement.rules';

const classe = (
  nom: string,
  options: Partial<ClasseAChoisir> = {},
): ClasseAChoisir => ({
  id: nom,
  nom,
  troncCommun: false,
  effectif: 0,
  capacite: null,
  cours: 0,
  ...options,
});

const noms = (classes: ClasseAChoisir[]) =>
  classerClasses(classes).map((item) => item.nom);

describe('choix de la classe', () => {
  it('suit le tronc commun quand c’est lui qui a les cours', () => {
    expect(
      noms([
        classe('AGA L1'),
        classe('TC-MGT L1', { troncCommun: true, cours: 12, effectif: 20 }),
      ]),
    ).toEqual(['TC-MGT L1', 'AGA L1']);
  });

  it('suit la classe de la filière quand les étudiants y sont', () => {
    expect(
      noms([
        classe('TC-TEC L1', { troncCommun: true, cours: 12 }),
        classe('GL L1', { cours: 8, effectif: 14 }),
      ]),
    ).toEqual(['GL L1', 'TC-TEC L1']);
  });

  it('préfère le tronc commun au tout début, quand rien ne les départage', () => {
    expect(
      noms([
        classe('GL L1', { cours: 8 }),
        classe('TC-TEC L1', { troncCommun: true, cours: 8 }),
      ]),
    ).toEqual(['TC-TEC L1', 'GL L1']);
  });

  it('équilibre les groupes d’une même filière', () => {
    expect(
      classeConseillee([
        classe('GC L1', { cours: 9, effectif: 31 }),
        classe('GC L1 B', { cours: 9, effectif: 18 }),
      ])?.nom,
    ).toBe('GC L1 B');
  });

  it('laisse de côté une classe complète, sans jamais dépasser sa capacité', () => {
    const pleine = classe('GC L1', { cours: 9, effectif: 30, capacite: 30 });
    expect(
      classeConseillee([pleine, classe('GC L1 B', { cours: 9 })])?.nom,
    ).toBe('GC L1 B');
    expect(classeConseillee([pleine])).toBeNull();
  });

  it('ne conseille rien quand aucune classe n’existe', () => {
    expect(classeConseillee([])).toBeNull();
  });
});
