import { PrismaService } from '../prisma/prisma.service';
import {
  type Description,
  decrire,
  type Evenement,
  type Genre,
  valeursEnvoyees,
} from './phrases';

// De qui, de quoi parle une ligne du journal : le nom de l'étudiant, l'objet de
// la dépense, la matière du devoir… et la fiche à ouvrir pour en savoir plus.

/** La fiche où se retrouve ce que l'action a touché. */
export type Fiche =
  | { genre: 'personne'; id: string }
  | { genre: 'employe'; id: string }
  | { genre: 'depense'; id: string }
  | { genre: 'paie'; id: string }
  | { genre: 'classe'; id: string }
  | { genre: 'cours'; id: string }
  | { genre: 'devoir'; id: string; coursId: string }
  | { genre: 'evaluation'; id: string; employeId: string };

export type Cible = {
  nom: string | null;
  detail: string | null;
  montant: number | null;
  fiche: Fiche | null;
};
export type LigneDecrite = Description & { sujet: Cible };

type Personne = { nom: string; prenom?: string | null };
type Trouve = {
  id: string;
  nom: string;
  detail?: string | null;
  montant?: number | null;
  fiche?: Fiche | null;
};

const nomComplet = (personne?: Personne | null) =>
  personne ? [personne.prenom, personne.nom].filter(Boolean).join(' ') : '';
const objet = (valeur: unknown): Record<string, unknown> | null =>
  valeur && typeof valeur === 'object' && !Array.isArray(valeur)
    ? (valeur as Record<string, unknown>)
    : null;
const texte = (valeur: unknown) =>
  typeof valeur === 'string' && valeur.trim() ? valeur.trim() : null;
const joindre = (...parties: Array<string | null | undefined>) =>
  parties.filter(Boolean).join(' · ') || null;
const nomClasse = (classe: {
  niveau: string;
  groupe: string;
  filiere: { code: string };
}) =>
  `${classe.filiere.code} ${classe.niveau}${classe.groupe === 'A' ? '' : ` ${classe.groupe}`}`;
const mois = (annee: number, numero: number) =>
  new Intl.DateTimeFormat('fr-FR', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(annee, numero - 1, 1)));

// Ce que règle un paiement, avec les mots du reçu.
const REGLE: Record<string, string> = {
  FRAIS_DEPOT: 'Frais de dépôt',
  FRAIS_INSCRIPTION: "Frais d'inscription",
  ECHEANCE_BOURSE: 'Bourse',
  MENSUALITE: 'Scolarité',
  FRAIS_ANNEXE: 'Autre frais',
};

const PERSONNE = { select: { id: true, nom: true, prenom: true } } as const;
const CLASSE = {
  select: {
    id: true,
    niveau: true,
    groupe: true,
    filiere: { select: { code: true } },
  },
} as const;
const COURS = {
  select: { id: true, matiere: { select: { nom: true } }, classe: CLASSE },
} as const;
const EMPLOYE = {
  select: { id: true, nom: true, prenom: true, fonction: true },
} as const;

type CoursLu = {
  id: string;
  matiere: { nom: string };
  classe: Parameters<typeof nomClasse>[0];
};
type EmployeLu = Personne & { id: string; fonction: string };

const duCours = (id: string, cours: CoursLu): Trouve => ({
  id,
  nom: cours.matiere.nom,
  detail: nomClasse(cours.classe),
  fiche: { genre: 'cours', id: cours.id },
});
// Le mot des écrans, même pour les fiches écrites avant.
const metier = (fonction: string) =>
  fonction.replace(/^Enseignante?\b/i, 'Professeur');
const deLEmploye = (id: string, employe: EmployeLu): Trouve => ({
  id,
  nom: nomComplet(employe),
  detail: metier(employe.fonction),
  fiche: { genre: 'employe', id: employe.id },
});

/** Pour chaque genre, comment retrouver un nom, un détail et une fiche. */
const lecteurs = (
  prisma: PrismaService,
): Record<Genre, (ids: string[]) => Promise<Trouve[]>> => {
  const parId = (ids: string[]) => ({ id: { in: ids } });
  return {
    personne: async (ids) =>
      (
        await prisma.personne.findMany({
          where: parId(ids),
          select: { id: true, nom: true, prenom: true, matricule: true },
        })
      ).map((item) => ({
        id: item.id,
        nom: nomComplet(item),
        detail: item.matricule,
        fiche: { genre: 'personne', id: item.id },
      })),
    demande: async (ids) =>
      (
        await prisma.demandeBourse.findMany({
          where: parId(ids),
          select: { id: true, filiereSouhaitee: true, personne: PERSONNE },
        })
      ).map((item) => ({
        id: item.id,
        nom: nomComplet(item.personne),
        detail: item.filiereSouhaitee,
        fiche: { genre: 'personne', id: item.personne.id },
      })),
    inscription: async (ids) =>
      (
        await prisma.inscription.findMany({
          where: parId(ids),
          select: { id: true, filiere: true, niveau: true, personne: PERSONNE },
        })
      ).map((item) => ({
        id: item.id,
        nom: nomComplet(item.personne),
        detail: `${item.filiere} ${item.niveau}`,
        fiche: { genre: 'personne', id: item.personne.id },
      })),
    prospect: async (ids) =>
      (
        await prisma.prospect.findMany({
          where: parId(ids),
          select: { id: true, filiereSouhaitee: true, personne: PERSONNE },
        })
      ).map((item) => ({
        id: item.id,
        nom: nomComplet(item.personne),
        detail: item.filiereSouhaitee,
        fiche: { genre: 'personne', id: item.personne.id },
      })),
    lyceen: async (ids) =>
      (
        await prisma.futurEtudiant.findMany({
          where: parId(ids),
          select: { id: true, nom: true, prenom: true, filiereSouhaitee: true },
        })
      ).map((item) => ({
        id: item.id,
        nom: nomComplet(item),
        detail: item.filiereSouhaitee,
      })),
    paiement: async (ids) =>
      (
        await prisma.paiement.findMany({
          where: parId(ids),
          select: {
            id: true,
            montant: true,
            typePaiement: true,
            numeroRecu: true,
            demandeBourse: { select: { personne: PERSONNE } },
            inscription: { select: { personne: PERSONNE } },
          },
        })
      ).map((item) => {
        const personne =
          item.demandeBourse?.personne ?? item.inscription?.personne;
        return {
          id: item.id,
          nom: nomComplet(personne),
          detail: joindre(
            REGLE[item.typePaiement],
            item.numeroRecu && `reçu ${item.numeroRecu}`,
          ),
          montant: Math.abs(Number(item.montant)),
          fiche: personne ? { genre: 'personne', id: personne.id } : null,
        };
      }),
    carte: async (ids) =>
      (
        await prisma.carteEtudiant.findMany({
          where: parId(ids),
          select: { id: true, inscription: { select: { personne: PERSONNE } } },
        })
      ).map((item) => ({
        id: item.id,
        nom: nomComplet(item.inscription.personne),
        fiche: { genre: 'personne', id: item.inscription.personne.id },
      })),
    annonce: async (ids) =>
      (
        await prisma.annonce.findMany({
          where: parId(ids),
          select: { id: true, titre: true },
        })
      ).map((item) => ({ id: item.id, nom: item.titre })),
    filiere: async (ids) =>
      prisma.filiere.findMany({
        where: parId(ids),
        select: { id: true, nom: true },
      }),
    classe: async (ids) =>
      (await prisma.classe.findMany({ where: parId(ids), ...CLASSE })).map(
        (item) => ({
          id: item.id,
          nom: nomClasse(item),
          fiche: { genre: 'classe', id: item.id },
        }),
      ),
    cours: async (ids) =>
      (await prisma.cours.findMany({ where: parId(ids), ...COURS })).map(
        (item) => duCours(item.id, item),
      ),
    creneau: async (ids) =>
      (
        await prisma.creneau.findMany({
          where: parId(ids),
          select: { id: true, cours: COURS },
        })
      ).map((item) => duCours(item.id, item.cours)),
    seance: async (ids) =>
      (
        await prisma.seanceCours.findMany({
          where: parId(ids),
          select: { id: true, cours: COURS },
        })
      ).map((item) => duCours(item.id, item.cours)),
    absenceEtudiant: async (ids) =>
      (
        await prisma.absenceEtudiant.findMany({
          where: parId(ids),
          select: {
            id: true,
            inscription: { select: { personne: PERSONNE } },
            seance: { select: { cours: COURS } },
          },
        })
      ).map((item) => ({
        id: item.id,
        nom: nomComplet(item.inscription.personne),
        detail: item.seance.cours.matiere.nom,
        fiche: { genre: 'personne', id: item.inscription.personne.id },
      })),
    devoir: async (ids) =>
      (
        await prisma.evaluation.findMany({
          where: parId(ids),
          select: { id: true, libelle: true, cours: COURS },
        })
      ).map((item) => ({
        id: item.id,
        nom: item.cours.matiere.nom,
        detail: joindre(item.libelle, nomClasse(item.cours.classe)),
        fiche: { genre: 'devoir', id: item.id, coursId: item.cours.id },
      })),
    dette: async (ids) =>
      (
        await prisma.creditUE.findMany({
          where: parId(ids),
          select: { id: true, nom: true, personne: PERSONNE },
        })
      ).map((item) => ({
        id: item.id,
        nom: nomComplet(item.personne),
        detail: item.nom,
        fiche: { genre: 'personne', id: item.personne.id },
      })),
    depense: async (ids) =>
      (
        await prisma.depense.findMany({
          where: parId(ids),
          select: { id: true, numero: true, objet: true },
        })
      ).map((item) => ({
        id: item.id,
        nom: item.objet,
        detail: item.numero,
        fiche: { genre: 'depense', id: item.id },
      })),
    compte: async (ids) =>
      (
        await prisma.compteComptable.findMany({
          where: parId(ids),
          select: { id: true, numero: true, libelle: true },
        })
      ).map((item) => ({
        id: item.id,
        nom: item.libelle,
        detail: `Compte ${item.numero}`,
      })),
    categorieDepense: async (ids) =>
      prisma.categorieDepense.findMany({
        where: parId(ids),
        select: { id: true, nom: true },
      }),
    employe: async (ids) =>
      (await prisma.employe.findMany({ where: parId(ids), ...EMPLOYE })).map(
        (item) => deLEmploye(item.id, item),
      ),
    contrat: async (ids) =>
      (
        await prisma.contrat.findMany({
          where: parId(ids),
          select: { id: true, employe: EMPLOYE },
        })
      ).map((item) => deLEmploye(item.id, item.employe)),
    conge: async (ids) =>
      (
        await prisma.conge.findMany({
          where: parId(ids),
          select: { id: true, employe: EMPLOYE },
        })
      ).map((item) => deLEmploye(item.id, item.employe)),
    absence: async (ids) =>
      (
        await prisma.absencePersonnel.findMany({
          where: parId(ids),
          select: { id: true, employe: EMPLOYE },
        })
      ).map((item) => deLEmploye(item.id, item.employe)),
    carteEmploye: async (ids) =>
      (
        await prisma.carteEmploye.findMany({
          where: parId(ids),
          select: { id: true, employe: EMPLOYE },
        })
      ).map((item) => deLEmploye(item.id, item.employe)),
    bulletin: async (ids) =>
      (
        await prisma.bulletinPaie.findMany({
          where: parId(ids),
          select: {
            id: true,
            employe: EMPLOYE,
            periode: { select: { annee: true, mois: true } },
          },
        })
      ).map((item) => ({
        ...deLEmploye(item.id, item.employe),
        detail: mois(item.periode.annee, item.periode.mois),
      })),
    paie: async (ids) =>
      (
        await prisma.periodePaie.findMany({
          where: parId(ids),
          select: { id: true, annee: true, mois: true },
        })
      ).map((item) => ({
        id: item.id,
        nom: mois(item.annee, item.mois),
        fiche: { genre: 'paie', id: item.id },
      })),
    candidature: async (ids) =>
      (
        await prisma.candidaturePersonnel.findMany({
          where: parId(ids),
          select: { id: true, nom: true, prenom: true, fonction: true },
        })
      ).map((item) => ({
        id: item.id,
        nom: nomComplet(item),
        detail: item.fonction,
      })),
    evaluation: async (ids) =>
      (
        await prisma.evaluationPersonnel.findMany({
          where: parId(ids),
          select: {
            id: true,
            titulaire: true,
            fonction: true,
            fiche: { select: { employeId: true } },
          },
        })
      ).map((item) => ({
        id: item.id,
        nom: item.titulaire,
        detail: metier(item.fonction),
        // Un poste resté sans titulaire n'a plus de fiche d'employé à ouvrir.
        fiche: item.fiche.employeId
          ? {
              genre: 'evaluation',
              id: item.id,
              employeId: item.fiche.employeId,
            }
          : null,
      })),
    ecriture: async (ids) =>
      (
        await prisma.ecritureComptable.findMany({
          where: parId(ids),
          select: {
            id: true,
            libelle: true,
            numero: true,
            lignes: { select: { debit: true } },
          },
        })
      ).map((item) => ({
        id: item.id,
        nom: item.libelle,
        detail: item.numero,
        montant: item.lignes.reduce(
          (total, ligne) => total + Number(ligne.debit),
          0,
        ),
      })),
    utilisateur: async (ids) =>
      (
        await prisma.utilisateur.findMany({
          where: parId(ids),
          select: {
            id: true,
            nom: true,
            prenom: true,
            poste: { select: { nom: true } },
          },
        })
      ).map((item) => ({
        id: item.id,
        nom: nomComplet(item),
        detail: item.poste?.nom ?? null,
      })),
  };
};

const montantEnvoye = (evenement: Evenement) => {
  const montant = Number(valeursEnvoyees(evenement).montant);
  return Number.isFinite(montant) && montant > 0 ? montant : null;
};

// Une fiche supprimée, ou un réglage : le nom se lit dans ce que le journal a gardé.
function dansLaLigne(evenement: Evenement): string | null {
  const envoye = valeursEnvoyees(evenement);
  const source =
    objet(objet(evenement.donnees)?.supprime) ??
    objet(envoye.nouvellePersonne) ??
    envoye;
  const personne = objet(source.personne) ?? source;
  const nom = [texte(personne.prenom), texte(personne.nom)]
    .filter(Boolean)
    .join(' ');
  return (
    nom ||
    texte(source.titre) ||
    texte(source.objet) ||
    texte(source.libelle) ||
    // Connexion : l'adresse utilisée identifie la tentative.
    texte(source.email)
  );
}

/**
 * Dit chaque ligne du journal avec une phrase, et retrouve de qui ou de quoi
 * elle parle. Un seul aller-retour par sorte de fiche, quel que soit le nombre
 * de lignes.
 */
export async function decrireLignes<T extends Evenement>(
  prisma: PrismaService,
  evenements: T[],
): Promise<Map<T, LigneDecrite>> {
  const descriptions = new Map(
    evenements.map((evenement) => [evenement, decrire(evenement)]),
  );
  const ids = new Map<Genre, Set<string>>();
  for (const { cible } of descriptions.values()) {
    if (!cible) continue;
    if (!ids.has(cible.genre)) ids.set(cible.genre, new Set());
    ids.get(cible.genre)!.add(cible.id);
  }
  const lire = lecteurs(prisma);
  const trouves = new Map<string, Trouve>();
  await Promise.all(
    [...ids].map(async ([genre, liste]) => {
      for (const trouve of await lire[genre]([...liste]))
        trouves.set(`${genre}:${trouve.id}`, trouve);
    }),
  );
  // Ce qui n'existe plus a gardé son nom dans la corbeille.
  const perdus = [...descriptions.values()].flatMap(({ cible }) =>
    cible && !trouves.has(`${cible.genre}:${cible.id}`) ? [cible.id] : [],
  );
  const jetes = new Map(
    perdus.length
      ? (
          await prisma.elementCorbeille.findMany({
            where: { entiteId: { in: [...new Set(perdus)] } },
            select: { entiteId: true, libelle: true },
          })
        ).map((item) => [item.entiteId, item.libelle])
      : [],
  );
  return new Map(
    [...descriptions].map(([evenement, description]) => {
      const { cible } = description;
      const trouve = cible
        ? trouves.get(`${cible.genre}:${cible.id}`)
        : undefined;
      return [
        evenement,
        {
          ...description,
          sujet: {
            nom:
              trouve?.nom ||
              (cible ? jetes.get(cible.id) : null) ||
              dansLaLigne(evenement),
            detail: trouve?.detail ?? null,
            montant: trouve?.montant ?? montantEnvoye(evenement),
            fiche: trouve?.fiche ?? null,
          },
        },
      ];
    }),
  );
}
