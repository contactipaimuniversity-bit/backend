import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { parseEntier, texteOptionnel, texteRequis } from '../common/saisie';
import { MODELES, type Rubrique } from './modeles';

// Règles des fiches et des notes : sans base de données, donc testables seules.

export type Notes = Record<
  string,
  { note: number | null; commentaire: string | null }
>;

const SOURCES = ['POSTE', 'OBJECTIFS', 'COMPETENCES'] as const;

type Objet = Record<string, unknown>;
const objet = (value: unknown): Objet =>
  value && typeof value === 'object' ? (value as Objet) : {};

// Des rubriques saisies : les identifiants connus sont gardés, pour que les notes
// déjà données restent attachées à leur question.
export function lireRubriques(value: unknown): Rubrique[] {
  if (!Array.isArray(value))
    throw new BadRequestException('Les rubriques sont attendues en liste');
  if (value.length > 40) throw new BadRequestException('40 parties au maximum');
  const vus = new Set<string>();
  const identifiant = (brut: unknown) => {
    const id =
      typeof brut === 'string' &&
      /^[\w-]{1,60}$/.test(brut) &&
      !brut.startsWith('__') &&
      !vus.has(brut)
        ? brut
        : randomUUID();
    vus.add(id);
    return id;
  };
  return value.map((element: unknown) => {
    const brut = objet(element);
    const lignes: unknown[] = Array.isArray(brut.lignes) ? brut.lignes : [];
    if (lignes.length > 60)
      throw new BadRequestException('60 lignes par partie au maximum');
    const source = SOURCES.find((item) => item === brut.source);
    return {
      id: identifiant(brut.id),
      titre: texteRequis(brut.titre, 'Le titre de chaque partie', 1, 160),
      ...(source ? { source } : {}),
      lignes: lignes.map((item) => {
        const ligne = objet(item);
        return {
          id: identifiant(ligne.id),
          texte: texteRequis(ligne.texte, 'Le texte de chaque ligne', 1, 500),
          detail: texteOptionnel(ligne.detail, 500),
        };
      }),
    };
  });
}

const METIER_LIBRE = 'autre-metier';

// Le modèle le plus proche de ce que fait une personne : celui dont le mot vient
// en premier dans sa fonction. Un professeur part des questions communes.
export function metierProche(employe: {
  categorie: string;
  fonction: string;
}): string {
  if (employe.categorie.startsWith('ENSEIGNANT')) return METIER_LIBRE;
  const fonction = employe.fonction
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const trouves = MODELES.flatMap((modele) => {
    const mot = modele.mots?.exec(fonction);
    return mot ? [{ cle: modele.cle, rang: mot.index, mot: mot[0] }] : [];
  }).sort((a, b) => a.rang - b.rang || b.mot.length - a.mot.length);
  return trouves[0]?.cle ?? METIER_LIBRE;
}

// La grille d'une personne : ses missions, ses objectifs, puis ses compétences.
export function grilleDe(fiche: {
  poste: unknown;
  objectifs: unknown;
  competences: unknown;
}): Rubrique[] {
  const copie = (rubriques: unknown, source: string) =>
    (rubriques as Rubrique[])
      .filter((rubrique) => rubrique.lignes.length > 0)
      .map((rubrique) => ({ ...rubrique, source }));
  return [
    ...copie(fiche.poste, 'POSTE'),
    ...copie(fiche.objectifs, 'OBJECTIFS'),
    ...copie(fiche.competences, 'COMPETENCES'),
  ];
}

export const questionsDe = (grille: Rubrique[]) =>
  grille.flatMap((rubrique) => rubrique.lignes);

// Notes de 1 à 10 ; seules les questions de la grille sont retenues.
export function lireNotes(value: unknown, grille: Rubrique[]): Notes {
  const saisies = objet(value);
  const notes: Notes = {};
  for (const question of questionsDe(grille)) {
    if (!Object.hasOwn(saisies, question.id)) continue;
    const brut = objet(saisies[question.id]);
    const vide =
      brut.note === null || brut.note === undefined || brut.note === '';
    const commentaire = texteOptionnel(brut.commentaire, 1000);
    if (vide && !commentaire) continue;
    notes[question.id] = {
      note: vide ? null : parseEntier(brut.note, 'Chaque note', 1, 10),
      commentaire,
    };
  }
  return notes;
}

const noteDe = (notes: Notes, id: string) => notes[id]?.note ?? null;

export const sansNote = (notes: Notes, grille: Rubrique[]) =>
  questionsDe(grille).filter((question) => noteDe(notes, question.id) === null)
    .length;

export function moyenne(notes: Notes, grille: Rubrique[]): number | null {
  const valeurs = questionsDe(grille).flatMap((question) => {
    const note = noteDe(notes, question.id);
    return note === null ? [] : [note];
  });
  if (!valeurs.length) return null;
  const total = valeurs.reduce((somme, note) => somme + note, 0);
  return Math.round((total / valeurs.length) * 100) / 100;
}

// Le jour qu'il est à Brazzaville (UTC+1 toute l'année) : une campagne s'ouvre
// et se ferme à minuit, heure locale.
export const jourLocal = (date: Date) =>
  new Date(date.getTime() + 60 * 60 * 1000).toISOString().slice(0, 10);

export type EtatCampagne = 'A_VENIR' | 'EN_COURS' | 'TERMINEE' | 'CLOTUREE';

export function etatCampagne(
  campagne: { statut: string; dateDebut: Date; dateFin: Date },
  maintenant = new Date(),
): EtatCampagne {
  if (campagne.statut === 'CLOTUREE') return 'CLOTUREE';
  const jour = jourLocal(maintenant);
  if (jour < campagne.dateDebut.toISOString().slice(0, 10)) return 'A_VENIR';
  if (jour > campagne.dateFin.toISOString().slice(0, 10)) return 'TERMINEE';
  return 'EN_COURS';
}
