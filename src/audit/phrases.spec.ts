import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  aUnePhrase,
  codesDonnes,
  decrire,
  filtreRubrique,
  RUBRIQUES,
} from './phrases';

const evenement = (
  methode: string,
  chemin: string,
  envoye: Record<string, unknown> = {},
  entiteId: string | null = null,
) => ({
  action: 'Modification · donnée de gestion',
  ressource: 'donnée de gestion',
  entiteId,
  methode,
  chemin,
  donnees: { envoye },
});

// Toutes les routes qui écrivent, lues dans les contrôleurs.
function routesEcrites(dossier: string): Array<[string, string]> {
  return readdirSync(dossier, { withFileTypes: true }).flatMap((entree) => {
    const chemin = join(dossier, entree.name);
    if (entree.isDirectory()) return routesEcrites(chemin);
    if (!entree.name.endsWith('.controller.ts')) return [];
    let base = '';
    const routes: Array<[string, string]> = [];
    for (const trouve of readFileSync(chemin, 'utf8').matchAll(
      /@Controller\(\s*(?:'([^']*)')?\s*\)|@(Post|Patch|Put|Delete)\(\s*(?:'([^']*)')?\s*\)/g,
    )) {
      if (!trouve[2]) base = trouve[1] ?? '';
      else
        routes.push([
          trouve[2].toUpperCase(),
          `/${[base, trouve[3]].filter(Boolean).join('/')}`,
        ]);
    }
    return routes;
  });
}

// Ce que le journal n'enregistre pas : les mesures de l'audit, les impressions
// (elles ont leur liste), le site public et l'application des étudiants.
const HORS_JOURNAL = /^\/(audit|impressions|enregistrements|etudiant)(\/|$)/;

describe('les phrases du journal', () => {
  it('a une phrase pour chaque action du logiciel', () => {
    const routes = routesEcrites(join(__dirname, '..')).filter(
      ([, route]) => !HORS_JOURNAL.test(route),
    );
    expect(routes.length).toBeGreaterThan(150);
    expect(
      routes
        .filter(([methode, route]) => !aUnePhrase(methode, route))
        .map((route) => route.join(' ')),
    ).toEqual([]);
  });

  it('dit ce qui a été fait, et à quel endroit du menu', () => {
    expect(decrire(evenement('POST', '/paiements', {}, 'p1'))).toEqual({
      phrase: 'Paiement encaissé',
      rubrique: 'Paiements',
      cible: { genre: 'paiement', id: 'p1' },
    });
    expect(
      decrire(evenement('PUT', '/notes/evaluations/e1/notes')),
    ).toMatchObject({
      phrase: 'Notes mises',
      rubrique: 'Cours et notes',
      cible: { genre: 'devoir', id: 'e1' },
    });
  });

  it('choisit la phrase selon ce qui a été envoyé', () => {
    const decision = (statut: string) =>
      decrire(evenement('PATCH', '/demandes-bourse/d1/decision', { statut }))
        .phrase;
    expect(decision('ACCEPTEE')).toBe('Bourse accordée');
    expect(decision('REFUSEE')).toBe('Bourse refusée');
    const demande = (preparation?: object) =>
      decrire(evenement('POST', '/demandes-bourse', { preparation })).phrase;
    expect(demande()).toBe('Demande de bourse enregistrée');
    expect(demande({ raisonGratuit: 'Enfant du personnel' })).toBe(
      'Demande de bourse enregistrée, frais de dépôt gratuits',
    );
    expect(
      decrire(evenement('POST', '/cartes', { inscriptionIds: ['a', 'b'] })),
    ).toMatchObject({ phrase: "2 cartes d'étudiant faites", cible: null });
    expect(
      decrire(evenement('POST', '/cartes', { inscriptionIds: ['a'] })),
    ).toMatchObject({
      phrase: "Carte d'étudiant faite",
      cible: { genre: 'inscription', id: 'a' },
    });
    expect(
      decrire(
        evenement('POST', '/deliberations/classes/c1/semestres/0/cloturer'),
      ).phrase,
    ).toBe("Résultats de l'année validés");
  });

  it("parle de l'étudiant plutôt que de sa classe", () => {
    expect(
      decrire(evenement('DELETE', '/academique/classes/c1/affectations/i1'))
        .cible,
    ).toEqual({ genre: 'inscription', id: 'i1' });
    const placer = (adresse: string, inscriptionIds: string[]) =>
      decrire(evenement('POST', adresse, { inscriptionIds, classeId: 'c1' }));
    expect(placer('/inscriptions/mise-en-classe', ['i1'])).toMatchObject({
      phrase: 'Étudiant mis en classe',
      cible: { genre: 'inscription', id: 'i1' },
    });
    expect(
      placer('/academique/classes/c1/affectations', ['i1', 'i2']),
    ).toMatchObject({
      phrase: '2 étudiants mis en classe',
      cible: { genre: 'classe', id: 'c1' },
    });
    expect(decrire(evenement('POST', '/documents/EMPLOYE/e1')).cible).toEqual({
      genre: 'employe',
      id: 'e1',
    });
    expect(
      decrire(
        evenement('POST', '/academique/maquette/importer', {
          filiereId: 'f1',
          niveau: 'L1',
        }),
      ),
    ).toMatchObject({
      phrase: 'Matières ajoutées depuis Excel',
      cible: { genre: 'filiere', id: 'f1' },
    });
  });

  it("dit si l'appel est nouveau ou corrigé", () => {
    const appel = (envoye: Record<string, unknown>) =>
      decrire(evenement('POST', '/enseignant/appel', envoye));
    expect(appel({ creneauId: 'k1' })).toMatchObject({
      phrase: 'Appel envoyé par le professeur',
      cible: { genre: 'creneau', id: 'k1' },
    });
    expect(appel({ creneauId: 'k1', correction: true }).phrase).toBe(
      'Appel corrigé par le professeur',
    );
  });

  it("retrouve à qui un paquet de codes d'accès a été donné", () => {
    const paquet = evenement('POST', '/comptes-etudiants/codes', {
      personneIds: ['p1', 'p2', 3],
    });
    expect(codesDonnes(paquet)).toEqual(['p1', 'p2']);
    expect(codesDonnes(evenement('POST', '/comptes-etudiants/codes'))).toEqual(
      [],
    );
    expect(codesDonnes(evenement('POST', '/paiements'))).toEqual([]);
  });

  it("range les documents d'un employé avec le personnel", () => {
    expect(decrire(evenement('POST', '/documents/EMPLOYE/e1')).rubrique).toBe(
      'Personnel',
    );
    expect(decrire(evenement('POST', '/documents/PERSONNE/p1')).rubrique).toBe(
      'Étudiants',
    );
  });

  it("dit si une dépense est validée et payée, ou si c'est un premier accord", () => {
    const valider = (envoye: Record<string, unknown>) =>
      decrire(evenement('POST', '/depenses/d1/valider', envoye)).phrase;
    expect(valider({})).toBe('Accord donné pour une dépense');
    expect(valider({ mode: 'ESPECES' })).toBe('Dépense validée et payée');
  });

  it('rend lisibles les plus anciennes lignes, sans adresse', () => {
    expect(
      decrire({
        action: 'Création · paiement',
        ressource: 'paiement',
        entiteId: 'p1',
      }),
    ).toEqual({
      phrase: 'Ajout · paiement',
      rubrique: 'Paiements',
      cible: null,
    });
  });

  it('retrouve les lignes de chaque sujet du menu', () => {
    for (const rubrique of RUBRIQUES)
      expect(filtreRubrique(rubrique)?.OR?.length).toBeGreaterThan(1);
    expect(filtreRubrique('Inconnu')).toBeNull();
    expect(filtreRubrique('Paiements')?.OR).toContainEqual({
      methode: 'POST',
      chemin: { startsWith: '/paiements/', endsWith: '/annulation' },
    });
  });
});
