import { jourLocal } from '../../rapports/suivi-finances.rules';
import { STATUTS_ENGAGES, montantRetenu } from '../../depenses/depenses.rules';
import {
  anneeScolaireCourante,
  date,
  enJours,
  etapeDepense,
  libelle,
  liste,
  montant,
  nb,
  nom,
  nomClasse,
  pluriel,
  pourcent,
  somme,
} from '../assistant.outils';
import type { Contexte, Question, Reponse } from '../assistant.types';
import {
  D,
  dansJours,
  ilYA,
  joursEntre,
  moyenne,
  periodeDe,
  phraseSalaires,
  porteeDepenses,
  recettesEtDepenses,
  totauxPar,
  voitToutesDepenses,
} from './aides';

// Scolarité (retards, recouvrement, échéances), dépenses et comptabilité.

// La situation de chaque étudiant, avec ce qu'il faut savoir de lui.
async function situationsDetaillees(contexte: Contexte) {
  const situations = await contexte.situations();
  const inscriptions = await contexte.prisma.inscription.findMany({
    where: {
      id: { in: situations.map((situation) => situation.inscriptionId) },
    },
    select: {
      id: true,
      niveau: true,
      filiere: true,
      viaBourse: true,
      filiereRef: { select: { nom: true } },
      classe: { include: { filiere: { select: { code: true } } } },
      personne: {
        select: {
          nom: true,
          prenom: true,
          matricule: true,
          telephone: true,
          tuteurTelephone: true,
        },
      },
    },
  });
  const parId = new Map(
    inscriptions.map((inscription) => [inscription.id, inscription]),
  );
  const maintenant = contexte.maintenant;
  return situations.flatMap((situation) => {
    const inscription = parId.get(situation.inscriptionId);
    if (!inscription) return [];
    const echues = situation.lignes.filter(
      (ligne) => ligne.dateLimite !== null && ligne.dateLimite < maintenant,
    );
    return [
      {
        ...situation,
        inscription,
        echues,
        du: somme(echues.map((ligne) => ligne.montant)),
        payeEchu: somme(echues.map((ligne) => ligne.paye)),
        resteEchu: somme(echues.map((ligne) => ligne.reste)),
        moisEnRetard: echues.filter(
          (ligne) => ligne.reste > 0 && ligne.type === 'MENSUALITE',
        ).length,
      },
    ];
  });
}
type Situation = Awaited<ReturnType<typeof situationsDetaillees>>[number];
const filiereDe = (situation: Situation) =>
  situation.inscription.filiereRef?.nom ?? situation.inscription.filiere;
const classeDe = (situation: Situation) =>
  situation.inscription.classe
    ? nomClasse(situation.inscription.classe)
    : 'Sans classe';

function retardsPar(
  id: string,
  question: string,
  motsCles: string[],
  colonne: string,
  cle: (situation: Situation) => string,
): Question {
  return {
    id,
    domaine: 'Mois à payer',
    question,
    motsCles,
    droits: D.scolarite,
    ecran: '/paiements?vue=mensualites',
    async repondre(contexte) {
      const situations = await situationsDetaillees(contexte);
      const groupes = new Map<
        string,
        {
          du: number;
          paye: number;
          reste: number;
          retard: number;
          total: number;
        }
      >();
      for (const situation of situations) {
        const libelleGroupe = cle(situation);
        const groupe = groupes.get(libelleGroupe) ?? {
          du: 0,
          paye: 0,
          reste: 0,
          retard: 0,
          total: 0,
        };
        groupe.du += situation.du;
        groupe.paye += situation.payeEchu;
        groupe.reste += situation.resteEchu;
        groupe.total += 1;
        if (situation.resteEchu > 0) groupe.retard += 1;
        groupes.set(libelleGroupe, groupe);
      }
      const lignes = [...groupes.entries()].sort(
        (a, b) => b[1].reste - a[1].reste,
      );
      const reste = somme(lignes.map(([, groupe]) => groupe.reste));
      return {
        texte: `${montant(reste)} à payer pour les mois déjà passés.`,
        liste: liste(
          [colonne, 'Reste à payer', 'Déjà payé', 'Étudiants en retard'],
          lignes.map(([libelleGroupe, groupe]) => [
            libelleGroupe,
            montant(groupe.reste),
            pourcent(groupe.paye, groupe.du),
            `${nb(groupe.retard)} / ${nb(groupe.total)}`,
          ]),
        ),
      };
    },
  };
}

const scolarite: Question[] = [
  {
    id: 'taux-recouvrement',
    domaine: 'Mois à payer',
    question: 'Quelle part des mois déjà passés a été payée ?',
    motsCles: [
      'taux',
      'recouvrement',
      'recouvré',
      'pourcentage payé',
      'performance',
      'scolarité',
      'échue',
    ],
    droits: D.scolarite,
    ecran: '/paiements?vue=mensualites',
    async repondre(contexte) {
      const situations = await situationsDetaillees(contexte);
      const du = somme(situations.map((situation) => situation.du));
      const paye = somme(situations.map((situation) => situation.payeEchu));
      const enRetard = situations.filter(
        (situation) => situation.resteEchu > 0,
      ).length;
      return {
        texte: `Pour les mois déjà passés, ${montant(paye)} ont été payés sur ${montant(du)} (${pourcent(paye, du)}). ${pluriel(enRetard, 'étudiant est', 'étudiants sont')} en retard sur ${nb(situations.length)}.`,
        chiffres: [
          { libelle: 'Mois déjà passés', valeur: montant(du) },
          { libelle: 'Payé', valeur: montant(paye) },
          { libelle: 'Reste à payer', valeur: montant(du - paye) },
          { libelle: 'Part payée', valeur: pourcent(paye, du) },
        ],
      };
    },
  },
  retardsPar(
    'retards-par-filiere',
    "Quelle filière doit le plus d'argent ?",
    ['filière', 'impayés', 'retards', 'dette', 'scolarité'],
    'Filière',
    filiereDe,
  ),
  retardsPar(
    'retards-par-niveau',
    'Combien doit chaque niveau (L1, L2…) ?',
    ['niveau', 'impayés', 'L1', 'L2', 'retards'],
    'Niveau',
    (situation) => situation.inscription.niveau,
  ),
  retardsPar(
    'retards-par-classe',
    "Quelle classe doit le plus d'argent ?",
    ['classe', 'impayés', 'doit', 'retards', 'dette'],
    'Classe',
    classeDe,
  ),
  retardsPar(
    'retards-par-regime',
    'Combien doivent les étudiants avec une bourse, une réduction ou au prix ordinaire ?',
    ['régime', 'bourse', 'réduction', 'plein tarif', 'boursiers', 'impayés'],
    'Prix',
    (situation) => situation.regime,
  ),
  {
    id: 'retards-trois-mois',
    domaine: 'Mois à payer',
    question: 'Quels étudiants ont trois mois de retard ou plus ?',
    motsCles: [
      'trois mois',
      '3 mois',
      'plusieurs mois',
      'gros retard',
      'mauvais payeurs',
      'relance',
      'scolarité',
    ],
    droits: D.scolarite,
    ecran: '/paiements?vue=mensualites',
    async repondre(contexte) {
      const lignes = (await situationsDetaillees(contexte))
        .filter((situation) => situation.moisEnRetard >= 3)
        .sort((a, b) => b.resteEchu - a.resteEchu);
      return {
        texte: `${pluriel(lignes.length, 'étudiant a', 'étudiants ont')} au moins trois mois de retard, pour ${montant(somme(lignes.map((ligne) => ligne.resteEchu)))}.`,
        liste: liste(
          [
            'Étudiant',
            'Classe',
            'Mois en retard',
            'En retard',
            'Téléphone du parent',
          ],
          lignes.map((ligne) => [
            nom(ligne.inscription.personne),
            classeDe(ligne),
            nb(ligne.moisEnRetard),
            montant(ligne.resteEchu),
            ligne.inscription.personne.tuteurTelephone ??
              ligne.inscription.personne.telephone ??
              '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'plus-gros-impayes',
    domaine: 'Mois à payer',
    question: "Qui doit le plus d'argent à l'école ?",
    motsCles: [
      'doit le plus',
      'plus gros',
      'dette',
      'impayé',
      'débiteurs',
      'top',
      'établissement',
    ],
    droits: D.scolarite,
    ecran: '/paiements?vue=mensualites',
    async repondre(contexte) {
      const lignes = (await situationsDetaillees(contexte))
        .filter((situation) => situation.resteEchu > 0)
        .sort((a, b) => b.resteEchu - a.resteEchu);
      return {
        texte: `Ceux qui doivent le plus, sur ${pluriel(lignes.length, 'étudiant')} en retard.`,
        liste: liste(
          ['Étudiant', 'Classe', 'En retard', 'Reste pour l’année'],
          lignes
            .slice(0, 20)
            .map((ligne) => [
              nom(ligne.inscription.personne),
              classeDe(ligne),
              montant(ligne.resteEchu),
              montant(ligne.resteTotal),
            ]),
        ),
      };
    },
  },
  {
    id: 'boursiers-en-retard',
    domaine: 'Mois à payer',
    question: 'Quels boursiers sont en retard de paiement ?',
    motsCles: ['boursiers', 'bourse', 'retard', 'impayé', 'en retard'],
    droits: D.scolarite,
    ecran: '/paiements?vue=mensualites',
    async repondre(contexte) {
      const lignes = (await situationsDetaillees(contexte)).filter(
        (situation) =>
          situation.inscription.viaBourse && situation.resteEchu > 0,
      );
      return {
        texte: `${pluriel(lignes.length, 'boursier est', 'boursiers sont')} en retard, pour ${montant(somme(lignes.map((ligne) => ligne.resteEchu)))}.`,
        liste: liste(
          ['Étudiant', 'Classe', 'En retard', 'Prix'],
          lignes.map((ligne) => [
            nom(ligne.inscription.personne),
            classeDe(ligne),
            montant(ligne.resteEchu),
            ligne.regime,
          ]),
        ),
      };
    },
  },
  {
    id: 'scolarite-soldee',
    domaine: 'Mois à payer',
    question: 'Quels étudiants ont déjà payé toute leur année ?',
    motsCles: [
      'soldé',
      'tout payé',
      'année payée',
      'à jour complet',
      'rien à payer',
    ],
    droits: D.scolarite,
    ecran: '/paiements?vue=mensualites',
    async repondre(contexte) {
      const situations = await situationsDetaillees(contexte);
      const lignes = situations.filter(
        (situation) => situation.lignes.length && situation.resteTotal <= 0,
      );
      return {
        texte: `${pluriel(lignes.length, 'étudiant a', 'étudiants ont')} payé toute leur année, sur ${nb(situations.length)}.`,
        liste: liste(
          ['Étudiant', 'Classe', 'Prix'],
          lignes.map((ligne) => [
            nom(ligne.inscription.personne),
            classeDe(ligne),
            ligne.regime,
          ]),
        ),
      };
    },
  },
  {
    id: 'attendu-ce-mois',
    domaine: 'Mois à payer',
    question: 'Combien doit-on encaisser ce mois-ci ?',
    motsCles: [
      'attendu',
      'prévu',
      'à encaisser',
      'ce mois',
      'prévision',
      'échéance du mois',
      'scolarité',
    ],
    droits: D.scolarite,
    periode: true,
    ecran: '/paiements?vue=mensualites',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = (await contexte.situations()).flatMap((situation) =>
        situation.lignes.filter(
          (ligne) =>
            ligne.dateLimite &&
            (!bornes ||
              (ligne.dateLimite >= bornes.gte && ligne.dateLimite < bornes.lt)),
        ),
      );
      const du = somme(lignes.map((ligne) => ligne.montant));
      const paye = somme(lignes.map((ligne) => ligne.paye));
      return {
        texte: `${quand}, les étudiants doivent payer ${montant(du)}. ${montant(paye)} sont déjà payés, il reste ${montant(du - paye)}.`,
        chiffres: [
          { libelle: 'Attendu', valeur: montant(du) },
          { libelle: 'Déjà payé', valeur: montant(paye) },
          { libelle: 'Reste', valeur: montant(du - paye) },
        ],
      };
    },
  },
  {
    id: 'echeances-sept-jours',
    domaine: 'Mois à payer',
    question: 'Quels étudiants doivent payer dans les 7 prochains jours ?',
    motsCles: [
      'prochains jours',
      'bientôt',
      'à venir',
      'échéance proche',
      'rappel',
      'semaine prochaine',
    ],
    droits: D.scolarite,
    ecran: '/paiements?vue=mensualites',
    async repondre(contexte) {
      const fin = dansJours(contexte.maintenant, 7);
      const lignes = (await situationsDetaillees(contexte)).flatMap(
        (situation) =>
          situation.lignes
            .filter(
              (ligne) =>
                ligne.reste > 0 &&
                ligne.dateLimite &&
                ligne.dateLimite >= contexte.maintenant &&
                ligne.dateLimite < fin,
            )
            .map((ligne) => ({ situation, ligne })),
      );
      return {
        texte: `${pluriel(lignes.length, 'paiement est attendu', 'paiements sont attendus')} dans les 7 prochains jours, pour ${montant(somme(lignes.map(({ ligne }) => ligne.reste)))}.`,
        liste: liste(
          ['Étudiant', 'Classe', 'Mois', 'Date limite', 'Reste'],
          lignes.map(({ situation, ligne }) => [
            nom(situation.inscription.personne),
            classeDe(situation),
            ligne.libelle,
            date(ligne.dateLimite),
            montant(ligne.reste),
          ]),
        ),
      };
    },
  },
  {
    id: 'frais-annexes-impayes',
    domaine: 'Mois à payer',
    question: 'Quels autres frais ne sont pas encore payés (polo, badge…) ?',
    motsCles: [
      'frais annexe',
      'polo',
      'badge',
      'impayé',
      'pas payé',
      'annexes',
      'restent',
      'impayés',
      'étudiants',
    ],
    droits: D.scolarite,
    ecran: '/paiements?vue=mensualites',
    async repondre(contexte) {
      const lignes = (await contexte.situations()).flatMap((situation) =>
        situation.lignes.filter((ligne) => ligne.type !== 'MENSUALITE'),
      );
      const groupes = new Map<
        string,
        { du: number; reste: number; impayes: number; total: number }
      >();
      for (const ligne of lignes) {
        const groupe = groupes.get(ligne.libelle) ?? {
          du: 0,
          reste: 0,
          impayes: 0,
          total: 0,
        };
        groupe.du += ligne.montant;
        groupe.reste += ligne.reste;
        groupe.total += 1;
        if (ligne.reste > 0) groupe.impayes += 1;
        groupes.set(ligne.libelle, groupe);
      }
      return {
        texte: `${montant(somme(lignes.map((ligne) => ligne.reste)))} restent à payer pour les autres frais.`,
        liste: liste(
          ['Frais', 'Reste à payer', 'Étudiants', 'Déjà payé'],
          [...groupes.entries()].map(([frais, groupe]) => [
            frais,
            montant(groupe.reste),
            `${nb(groupe.impayes)} / ${nb(groupe.total)}`,
            pourcent(groupe.du - groupe.reste, groupe.du),
          ]),
        ),
      };
    },
  },
  {
    id: 'inscrits-sans-echeancier',
    domaine: 'Mois à payer',
    question:
      "Pour quels étudiants le prix de la scolarité n'est-il pas fixé ?",
    motsCles: [
      'échéancier',
      'sans échéancier',
      'pas de mois',
      'manquant',
      'tarif absent',
      'inscrits',
    ],
    droits: D.scolarite,
    ecran: '/finances/scolarite?vue=tarifs',
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      const lignes = await contexte.prisma.inscription.findMany({
        where: {
          ...(annee ? { anneeScolaire: annee } : {}),
          statut: { not: 'ABANDONNEE' },
          lignesScolarite: { none: {} },
        },
        include: { personne: { select: { nom: true, prenom: true } } },
      });
      return {
        texte: `${pluriel(lignes.length, 'étudiant n’a', 'étudiants n’ont')} pas encore de mois à payer : il manque sans doute le prix de leur niveau.`,
        liste: liste(
          ['Étudiant', 'Niveau', 'Filière'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.niveau,
            ligne.filiere,
          ]),
        ),
      };
    },
  },
];

// Dépenses : un poste sans rôle de contrôle ne voit que ses propres demandes.
const sesDepenses = (contexte: Contexte, mot = 'dépense') =>
  voitToutesDepenses(contexte) ? mot : `${mot} (les vôtres)`;

function depensesPar(
  id: string,
  question: string,
  motsCles: string[],
  colonne: string,
  cle: (depense: {
    categorie: { nom: string };
    fournisseur: { nom: string } | null;
    initiateurNom: string;
  }) => string | null | undefined,
): Question {
  return {
    id,
    domaine: 'Dépenses',
    question,
    motsCles,
    droits: D.depenses,
    periode: true,
    ecran: '/etats-de-besoin',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.depense.findMany({
        where: {
          ...porteeDepenses(contexte),
          statut: { in: [...STATUTS_ENGAGES] },
          ...(bornes ? { dateCreation: bornes } : {}),
        },
        include: {
          categorie: { select: { nom: true } },
          fournisseur: { select: { nom: true } },
        },
      });
      const groupes = totauxPar(
        lignes,
        (ligne) => cle(ligne),
        (ligne) => montantRetenu(ligne),
      );
      const total = somme(lignes.map(montantRetenu));
      return {
        texte: `${quand}, ${montant(total)} pour ${pluriel(lignes.length, sesDepenses(contexte, 'dépense acceptée'))}.`,
        liste: liste(
          [colonne, 'Montant', 'Dépenses', 'Part'],
          groupes.map(([libelleGroupe, total2, nombre]) => [
            libelleGroupe,
            montant(total2),
            nb(nombre),
            pourcent(total2, total),
          ]),
        ),
      };
    },
  };
}

const depenses: Question[] = [
  depensesPar(
    'depenses-par-categorie-periode',
    'Combien a-t-on dépensé par catégorie sur une période ?',
    ['catégorie', 'poste de dépense', 'nature', 'dépensé', 'charges'],
    'Catégorie',
    (depense) => depense.categorie.nom,
  ),
  depensesPar(
    'depenses-par-fournisseur-periode',
    'Combien a-t-on dépensé chez chaque fournisseur ?',
    ['fournisseur', 'prestataire', 'chez qui', 'acheté'],
    'Fournisseur',
    (depense) => depense.fournisseur?.nom ?? 'Sans fournisseur',
  ),
  depensesPar(
    'depenses-par-demandeur',
    'Qui demande le plus de dépenses ?',
    ['demandeur', 'qui demande', 'initiateur', 'service'],
    'Demandé par',
    (depense) => depense.initiateurNom,
  ),
  {
    id: 'decaissements-par-mode',
    domaine: 'Dépenses',
    question: 'Combien de dépenses a-t-on payées en espèces, par virement… ?',
    motsCles: [
      'décaissé',
      'sorti',
      'payé',
      'espèces',
      'virement',
      'chèque',
      'mode',
      'paiement',
    ],
    droits: D.controleDepenses,
    periode: true,
    ecran: '/depenses/execution',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.decaissement.findMany({
        where: bornes ? { datePaiement: bornes } : {},
      });
      const groupes = totauxPar(
        lignes,
        (ligne) => libelle(ligne.mode),
        (ligne) => ligne.montant,
      );
      const total = somme(lignes.map((ligne) => ligne.montant));
      return {
        texte: `${quand}, ${montant(total)} payés en ${pluriel(lignes.length, 'fois')}.`,
        liste: liste(
          ['Payé en', 'Montant', 'Paiements', 'Part'],
          groupes.map(([mode, total2, nombre]) => [
            mode,
            montant(total2),
            nb(nombre),
            pourcent(total2, total),
          ]),
        ),
      };
    },
  },
  {
    id: 'decaissements-liste',
    domaine: 'Dépenses',
    question: 'Quelles dépenses ont été payées sur une période ?',
    motsCles: [
      'décaissements',
      'paiements fournisseurs',
      'combien dépensé',
      'total des dépenses',
      'sorties',
      'liste',
      'payé à',
    ],
    droits: D.controleDepenses,
    periode: true,
    ecran: '/depenses/execution',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.decaissement.findMany({
        where: bornes ? { datePaiement: bornes } : {},
        include: {
          depense: {
            select: {
              numero: true,
              objet: true,
              fournisseur: { select: { nom: true } },
            },
          },
        },
        orderBy: { datePaiement: 'desc' },
      });
      return {
        texte: `${quand}, ${lignes.length ? `${montant(somme(lignes.map((ligne) => ligne.montant)))} payés pour les dépenses, en ${pluriel(lignes.length, 'paiement')}` : "aucune dépense n'a été payée"}.${await phraseSalaires(contexte, bornes)}`,
        liste: liste(
          ['Date', 'Pour quoi', 'À qui', 'Montant', 'Payé par', 'Numéro'],
          lignes.map((ligne) => [
            date(ligne.datePaiement),
            ligne.depense.objet,
            ligne.depense.fournisseur?.nom ?? '—',
            montant(ligne.montant),
            ligne.payeParNom,
            ligne.depense.numero,
          ]),
        ),
      };
    },
  },
  {
    id: 'depenses-hors-budget',
    domaine: 'Dépenses',
    question: "Quelles dépenses n'étaient pas prévues au budget ?",
    motsCles: ['hors budget', 'sans budget', 'dépassement', 'non prévu'],
    droits: D.depenses,
    ecran: '/budget',
    async repondre(contexte) {
      const lignes = await contexte.prisma.depense.findMany({
        where: {
          ...porteeDepenses(contexte),
          horsBudget: true,
          statut: { notIn: ['ANNULEE', 'REJETEE'] },
        },
        include: { categorie: { select: { nom: true } } },
        orderBy: { dateCreation: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, sesDepenses(contexte))} hors budget, pour ${montant(somme(lignes.map(montantRetenu)))}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Catégorie', 'Montant', 'Étape'],
          lignes.map((ligne) => [
            ligne.numero,
            ligne.objet,
            ligne.categorie.nom,
            montant(montantRetenu(ligne)),
            etapeDepense(ligne.statut),
          ]),
        ),
      };
    },
  },
  {
    id: 'depenses-double-validation',
    domaine: 'Dépenses',
    question: 'Quelles dépenses attendent le deuxième accord ?',
    motsCles: [
      'validation finale',
      'double validation',
      'deuxième signature',
      'direction',
      'gros montant',
    ],
    droits: D.controleDepenses,
    ecran: '/depenses/validation',
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.depense.findMany({
        where: { statut: 'VALIDATION_FINALE' },
        orderBy: { dateValidation1: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'dépense attend', 'dépenses attendent')} le deuxième accord, pour ${montant(somme(lignes.map(montantRetenu)))}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Montant', 'Premier accord', 'Attente'],
          lignes.map((ligne) => [
            ligne.numero,
            ligne.objet,
            montant(ligne.montant),
            ligne.validation1ParNom ?? '—',
            ligne.dateValidation1
              ? `${nb(joursEntre(ligne.dateValidation1, maintenant))} j`
              : '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'receptions-non-conformes',
    domaine: 'Dépenses',
    question: "Quelles livraisons n'étaient pas bonnes ?",
    motsCles: [
      'non conforme',
      'livraison',
      'réception',
      'problème',
      'défaut',
      'manque',
      'reçues',
      'conformes',
    ],
    droits: D.depenses,
    ecran: '/depenses/execution',
    async repondre(contexte) {
      const lignes = await contexte.prisma.depense.findMany({
        where: { ...porteeDepenses(contexte), receptionConforme: false },
        include: { fournisseur: { select: { nom: true } } },
        orderBy: { dateReception: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'livraison avec un problème', 'livraisons avec un problème')}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Fournisseur', 'Reçue le', 'Problème'],
          lignes.map((ligne) => [
            ligne.numero,
            ligne.objet,
            ligne.fournisseur?.nom ?? '—',
            date(ligne.dateReception),
            ligne.receptionCommentaire ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'dettes-fournisseurs',
    domaine: 'Dépenses',
    question: 'Combien doit-on encore à nos fournisseurs ?',
    motsCles: [
      'dette',
      'fournisseur',
      'reste à payer',
      'facture impayée',
      'on doit',
      'fournisseur à payer',
      'fournisseurs à payer',
      'payer les fournisseurs',
      'payer',
    ],
    droits: D.controleDepenses,
    ecran: '/depenses/execution',
    async repondre({ prisma }) {
      const lignes = await prisma.depense.findMany({
        where: {
          statut: {
            in: ['VALIDEE', 'RECEPTIONNEE', 'FACTUREE', 'PAYEE_PARTIELLEMENT'],
          },
        },
        include: {
          fournisseur: { select: { nom: true } },
          decaissements: { select: { montant: true } },
        },
      });
      const restes = lignes
        .map((ligne) => ({
          ligne,
          reste:
            montantRetenu(ligne) -
            somme(ligne.decaissements.map((item) => item.montant)),
        }))
        .filter((item) => item.reste > 0);
      const groupes = totauxPar(
        restes,
        (item) => item.ligne.fournisseur?.nom ?? 'Sans fournisseur',
        (item) => item.reste,
      );
      return {
        texte: `${montant(somme(restes.map((item) => item.reste)))} restent à payer pour ${pluriel(restes.length, 'dépense acceptée')}.`,
        liste: liste(
          ['Fournisseur', 'Reste à payer', 'Dépenses'],
          groupes.map(([fournisseur, total, nombre]) => [
            fournisseur,
            montant(total),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'delai-validation-depenses',
    domaine: 'Dépenses',
    question: "Combien de temps faut-il pour avoir l'accord d'une dépense ?",
    motsCles: [
      'délai',
      'temps',
      'lenteur',
      'combien de jours',
      'validation',
      'rapidité',
      'moyenne',
      'valider',
    ],
    droits: D.controleDepenses,
    periode: true,
    ecran: '/etats-de-besoin',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.depense.findMany({
        where: {
          dateSoumission: { not: null, ...(bornes ?? {}) },
          dateValidation1: { not: null },
        },
        select: {
          dateSoumission: true,
          dateValidation1: true,
          dateValidation2: true,
          decaissements: { select: { datePaiement: true } },
        },
      });
      const validation = moyenne(
        lignes.map((ligne) =>
          joursEntre(ligne.dateSoumission!, ligne.dateValidation1!),
        ),
      );
      const paiement = moyenne(
        lignes
          .filter((ligne) => ligne.decaissements.length)
          .map((ligne) =>
            joursEntre(
              ligne.dateSoumission!,
              ligne.decaissements[0].datePaiement,
            ),
          ),
      );
      return {
        texte: `${quand}, il faut en moyenne ${enJours(validation)} pour avoir l'accord${paiement === null ? '' : ` et ${enJours(paiement)} pour être payé`} (${pluriel(lignes.length, 'dépense')}).`,
      };
    },
  },
  {
    id: 'plus-grosses-depenses',
    domaine: 'Dépenses',
    question: "Quelles sont les plus grosses dépenses de l'année ?",
    motsCles: [
      'plus grosse',
      'plus chère',
      'gros montant',
      'top',
      'importante',
      'exercice',
    ],
    droits: D.depenses,
    periode: true,
    ecran: '/etats-de-besoin',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.depense.findMany({
        where: {
          ...porteeDepenses(contexte),
          statut: { in: [...STATUTS_ENGAGES] },
          ...(bornes ? { dateCreation: bornes } : {}),
        },
        include: { categorie: { select: { nom: true } } },
      });
      const triees = lignes
        .sort((a, b) => montantRetenu(b) - montantRetenu(a))
        .slice(0, 15);
      return {
        texte: `${quand}, les ${nb(triees.length)} plus grosses dépenses acceptées${voitToutesDepenses(contexte) ? '' : ' (les vôtres)'}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Catégorie', 'Montant', 'Étape'],
          triees.map((ligne) => [
            ligne.numero,
            ligne.objet,
            ligne.categorie.nom,
            montant(montantRetenu(ligne)),
            etapeDepense(ligne.statut),
          ]),
        ),
      };
    },
  },
  {
    id: 'depenses-annulees',
    domaine: 'Dépenses',
    question: 'Quelles dépenses ont été annulées, et pourquoi ?',
    motsCles: ['annulée', 'annulation', 'abandonnée', 'motif'],
    droits: D.depenses,
    periode: true,
    ecran: '/etats-de-besoin',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.depense.findMany({
        where: {
          ...porteeDepenses(contexte),
          statut: 'ANNULEE',
          ...(bornes ? { dateCreation: bornes } : {}),
        },
        orderBy: { dateCreation: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, sesDepenses(contexte, 'dépense annulée'))}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Montant', 'Raison'],
          lignes.map((ligne) => [
            ligne.numero,
            ligne.objet,
            montant(ligne.montant),
            ligne.motifAnnulation ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'brouillons-oublies',
    domaine: 'Dépenses',
    question:
      "Quelles demandes de dépense n'ont pas été envoyées depuis plus d'une semaine ?",
    motsCles: [
      'brouillon',
      'oubliée',
      'pas soumise',
      'en suspens',
      'non envoyée',
      'restées',
    ],
    droits: D.depenses,
    ecran: '/etats-de-besoin',
    async repondre(contexte) {
      const lignes = await contexte.prisma.depense.findMany({
        where: {
          ...porteeDepenses(contexte),
          statut: 'BROUILLON',
          dateCreation: { lt: ilYA(contexte.maintenant, 7) },
        },
        orderBy: { dateCreation: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'demande attend', 'demandes attendent')} d'être envoyée${lignes.length > 1 ? 's' : ''} depuis plus de 7 jours.`,
        liste: liste(
          ['Numéro', 'Objet', 'Montant', 'Créé le', 'Par'],
          lignes.map((ligne) => [
            ligne.numero,
            ligne.objet,
            montant(ligne.montant),
            date(ligne.dateCreation),
            ligne.initiateurNom,
          ]),
        ),
      };
    },
  },
  {
    id: 'budget-depasse',
    domaine: 'Dépenses',
    question: "Pour quelles catégories n'y a-t-il presque plus de budget ?",
    motsCles: [
      'dépassé',
      'épuisé',
      'presque',
      'alerte budget',
      '80 %',
      'consommé',
      'lignes',
      'épuisées',
      'dépassées',
    ],
    droits: D.controleDepenses,
    ecran: '/budget',
    async repondre({ prisma, maintenant }) {
      const exercice =
        (await prisma.exerciceBudgetaire.findFirst({
          where: {
            cloture: false,
            dateDebut: { lte: maintenant },
            dateFin: { gte: maintenant },
          },
        })) ??
        (await prisma.exerciceBudgetaire.findFirst({
          where: { cloture: false },
          orderBy: { dateDebut: 'desc' },
        }));
      if (!exercice) return { texte: 'Aucune année de budget n’est ouverte.' };
      const [lignes, engagees] = await Promise.all([
        prisma.ligneBudget.findMany({
          where: { exerciceId: exercice.id },
          include: { categorie: { select: { nom: true } } },
        }),
        prisma.depense.findMany({
          where: {
            exerciceId: exercice.id,
            statut: { in: [...STATUTS_ENGAGES] },
          },
          select: { categorieId: true, montant: true, montantFacture: true },
        }),
      ]);
      const alertes = lignes
        .map((ligne) => {
          const consomme = somme(
            engagees
              .filter((depense) => depense.categorieId === ligne.categorieId)
              .map(montantRetenu),
          );
          return {
            ligne,
            consomme,
            taux:
              Number(ligne.montant) > 0 ? consomme / Number(ligne.montant) : 1,
          };
        })
        .filter((item) => item.taux >= 0.8)
        .sort((a, b) => b.taux - a.taux);
      return {
        texte: `${pluriel(alertes.length, 'catégorie a', 'catégories ont')} déjà utilisé 80 % de leur budget ${exercice.libelle}, ou plus.`,
        liste: liste(
          ['Catégorie', 'Prévu', 'Accepté', 'Utilisé'],
          alertes.map((item) => [
            item.ligne.categorie.nom,
            montant(item.ligne.montant),
            montant(item.consomme),
            pourcent(item.consomme, Number(item.ligne.montant)),
          ]),
        ),
      };
    },
  },
  {
    id: 'categories-sans-budget',
    domaine: 'Dépenses',
    question: 'Quelles catégories de dépense n’ont pas de budget cette année ?',
    motsCles: [
      'sans budget',
      'pas de ligne',
      'catégorie oubliée',
      'non budgétisé',
    ],
    droits: D.controleDepenses,
    ecran: '/budget',
    async repondre({ prisma }) {
      const exercice = await prisma.exerciceBudgetaire.findFirst({
        where: { cloture: false },
        orderBy: { dateDebut: 'desc' },
      });
      if (!exercice) return { texte: 'Aucune année de budget n’est ouverte.' };
      const categories = await prisma.categorieDepense.findMany({
        where: { actif: true, budgets: { none: { exerciceId: exercice.id } } },
        orderBy: { nom: 'asc' },
      });
      return {
        texte: `${pluriel(categories.length, 'catégorie n’a', 'catégories n’ont')} rien de prévu dans le budget ${exercice.libelle}.`,
        liste: liste(
          ['Catégorie'],
          categories.map((categorie) => [categorie.nom]),
        ),
      };
    },
  },
  {
    id: 'payees-sans-preuve',
    domaine: 'Dépenses',
    question: 'À quelles dépenses payées manque-t-il la facture ou la preuve ?',
    motsCles: [
      'preuve',
      'facture',
      'pièce manquante',
      'justificatif',
      'contrôle',
      'audit',
      'paiement',
      'jointe',
    ],
    droits: D.controleDepenses,
    ecran: '/depenses/execution',
    async repondre({ prisma }) {
      const lignes = await prisma.depense.findMany({
        where: { statut: { in: ['PAYEE', 'PAYEE_PARTIELLEMENT'] } },
        include: { pieces: { select: { type: true } } },
        orderBy: { dateCreation: 'desc' },
      });
      const incompletes = lignes.filter(
        (ligne) =>
          !ligne.pieces.some((piece) => piece.type === 'FACTURE') ||
          !ligne.pieces.some((piece) => piece.type === 'PREUVE_PAIEMENT'),
      );
      return {
        texte: `${pluriel(incompletes.length, 'dépense payée', 'dépenses payées')} sans facture ou sans preuve de paiement jointe.`,
        liste: liste(
          ['Numéro', 'Objet', 'Montant', 'Facture', 'Preuve de paiement'],
          incompletes.map((ligne) => [
            ligne.numero,
            ligne.objet,
            montant(montantRetenu(ligne)),
            ligne.pieces.some((piece) => piece.type === 'FACTURE')
              ? 'Oui'
              : 'Non',
            ligne.pieces.some((piece) => piece.type === 'PREUVE_PAIEMENT')
              ? 'Oui'
              : 'Non',
          ]),
        ),
      };
    },
  },
  {
    id: 'solde-tresorerie-periode',
    domaine: 'Dépenses',
    question: "Combien d'argent est entré et sorti sur une période ?",
    motsCles: [
      'entrées',
      'sorties',
      'solde',
      'flux',
      'trésorerie',
      'bilan de la semaine',
      'gagné',
      'dépensé',
    ],
    droits: ['view:reports', 'view:accounting', 'view:finance-settings'],
    periode: true,
    ecran: '/journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      // Le même calcul que l'écran « Argent entré et sorti ».
      const { totalEntrees, totalSorties, solde } =
        await contexte.suivi.journal({
          debut: bornes ? jourLocal(bornes.gte) : undefined,
          fin: bornes
            ? jourLocal(new Date(bornes.lt.getTime() - 1))
            : undefined,
        });
      return {
        texte: `${quand}, ${montant(totalEntrees)} sont entrés et ${montant(totalSorties)} sont sortis. ${solde < 0 ? `Il est sorti ${montant(-solde)} de plus.` : `Il reste ${montant(solde)}.`}`,
      };
    },
  },
];

const comptabilite: Question[] = [
  {
    id: 'solde-compte',
    domaine: 'Comptabilité',
    question: 'Quel est le solde d’un compte comptable ?',
    motsCles: ['solde', 'compte', 'numéro de compte', '571', '521', 'balance'],
    droits: D.comptabilite,
    parametre: { type: 'nom', libelle: 'Numéro ou libellé du compte' },
    ecran: '/comptabilite?vue=comptes',
    async repondre({ prisma, parametre }): Promise<Reponse> {
      const cherche = parametre?.trim() ?? '';
      if (cherche.length < 2)
        return { texte: 'Indiquez le numéro ou le libellé du compte.' };
      const comptes = await prisma.compteComptable.findMany({
        where: {
          OR: [
            { numero: { startsWith: cherche } },
            { libelle: { contains: cherche, mode: 'insensitive' } },
          ],
        },
        include: {
          lignes: {
            where: { ecriture: { statut: 'VALIDEE' } },
            select: { debit: true, credit: true },
          },
        },
        orderBy: { numero: 'asc' },
        take: 15,
      });
      if (!comptes.length)
        return { texte: `Aucun compte ne correspond à « ${cherche} ».` };
      return {
        texte:
          comptes.length === 1
            ? `Le compte ${comptes[0].numero} ${comptes[0].libelle} a un solde de ${montant(somme(comptes[0].lignes.map((ligne) => ligne.debit)) - somme(comptes[0].lignes.map((ligne) => ligne.credit)))} (débit moins crédit).`
            : `${pluriel(comptes.length, 'compte correspond', 'comptes correspondent')}.`,
        liste: liste(
          ['Compte', 'Libellé', 'Débit', 'Crédit', 'Solde'],
          comptes.map((compte) => {
            const debit = somme(compte.lignes.map((ligne) => ligne.debit));
            const credit = somme(compte.lignes.map((ligne) => ligne.credit));
            return [
              compte.numero,
              compte.libelle,
              montant(debit),
              montant(credit),
              montant(debit - credit),
            ];
          }),
        ),
      };
    },
  },
  {
    id: 'balance-par-classe',
    domaine: 'Comptabilité',
    question: 'Quelle est la balance par classe de comptes ?',
    motsCles: [
      'balance',
      'classe de comptes',
      'classe 6',
      'classe 7',
      'total débit',
      'total crédit',
    ],
    droits: D.comptabilite,
    ecran: '/comptabilite?vue=comptes',
    async repondre({ prisma }) {
      const lignes = await prisma.ligneEcriture.findMany({
        where: { ecriture: { statut: 'VALIDEE' } },
        select: {
          debit: true,
          credit: true,
          compte: { select: { classe: true } },
        },
      });
      const classes = new Map<number, { debit: number; credit: number }>();
      for (const ligne of lignes) {
        const actuel = classes.get(ligne.compte.classe) ?? {
          debit: 0,
          credit: 0,
        };
        actuel.debit = somme([actuel.debit, ligne.debit]);
        actuel.credit = somme([actuel.credit, ligne.credit]);
        classes.set(ligne.compte.classe, actuel);
      }
      const debit = somme(lignes.map((ligne) => ligne.debit));
      const credit = somme(lignes.map((ligne) => ligne.credit));
      return {
        texte: `Total des débits ${montant(debit)}, total des crédits ${montant(credit)}${Math.abs(debit - credit) < 1 ? ' : la balance est équilibrée' : ` : écart de ${montant(debit - credit)}`}.`,
        liste: liste(
          ['Classe', 'Débit', 'Crédit', 'Solde'],
          [...classes.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([classe, totaux]) => [
              `Classe ${classe}`,
              montant(totaux.debit),
              montant(totaux.credit),
              montant(totaux.debit - totaux.credit),
            ]),
        ),
      };
    },
  },
  {
    id: 'ecritures-periode',
    domaine: 'Comptabilité',
    question:
      'Combien d’écritures ont été passées sur une période, et dans quels journaux ?',
    motsCles: ['écritures', 'journal', 'période', 'saisies', 'volume'],
    droits: D.comptabilite,
    periode: true,
    ecran: '/comptabilite?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'semaine');
      const lignes = await contexte.prisma.ecritureComptable.findMany({
        where: bornes ? { date: bornes } : {},
        select: { journal: true, sourceType: true, statut: true },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'écriture')}.`,
        liste: liste(
          ['Journal', 'Écritures'],
          totauxPar(
            lignes,
            (ligne) => libelle(ligne.journal),
            () => 1,
          ).map(([journal, , nombre]) => [journal, nb(nombre)]),
        ),
      };
    },
  },
  {
    id: 'ecritures-par-origine',
    domaine: 'Comptabilité',
    question:
      "D'où viennent les écritures (paiements, dépenses, paie, à la main) ?",
    motsCles: [
      'origine',
      'source',
      'automatique',
      'manuelle',
      'paie',
      'caisse',
      'comptables',
      'saisie',
    ],
    droits: D.comptabilite,
    periode: true,
    ecran: '/comptabilite?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.ecritureComptable.findMany({
        where: bornes ? { date: bornes } : {},
        select: { sourceType: true },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'écriture')}.`,
        liste: liste(
          ['Vient de', 'Écritures', 'Part'],
          totauxPar(
            lignes,
            (ligne) => libelle(ligne.sourceType),
            () => 1,
          ).map(([origine, , nombre]) => [
            origine,
            nb(nombre),
            pourcent(nombre, lignes.length),
          ]),
        ),
      };
    },
  },
  {
    id: 'ecritures-extournees',
    domaine: 'Comptabilité',
    question: 'Quelles écritures ont été annulées ?',
    motsCles: [
      'extourne',
      'extournée',
      'contre-passation',
      'annulée',
      'inverse',
      'extournées',
      'écriture',
    ],
    droits: D.comptabilite,
    ecran: '/comptabilite?vue=journal',
    async repondre({ prisma }) {
      const lignes = await prisma.ecritureComptable.findMany({
        where: { extourneParId: { not: null } },
        orderBy: { date: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'écriture annulée', 'écritures annulées')}.`,
        liste: liste(
          ['Numéro', 'Date', 'Journal', 'Libellé'],
          lignes.map((ligne) => [
            ligne.numero,
            date(ligne.date),
            libelle(ligne.journal),
            ligne.libelle,
          ]),
        ),
      };
    },
  },
  {
    id: 'resultat-exercice',
    domaine: 'Comptabilité',
    question:
      "L'école a-t-elle gagné ou perdu de l'argent depuis le début de l'année ?",
    motsCles: [
      'résultat',
      'bénéfice',
      'perte',
      'produits',
      'charges',
      'rentable',
    ],
    droits: [...D.comptabilite, 'view:reports'],
    periode: true,
    ecran: '/comptabilite?vue=etats',
    repondre: (contexte) => recettesEtDepenses(contexte, 'annee'),
  },
  ...(
    [
      [
        6,
        'charges-par-compte',
        'Quelles sont nos plus grosses dépenses, compte par compte ?',
        ['charges', 'coûts', 'classe 6', 'dépenses comptables'],
      ],
      [
        7,
        'produits-par-compte',
        "D'où viennent nos recettes, compte par compte ?",
        ['produits', 'recettes', 'classe 7', 'revenus'],
      ],
    ] as const
  ).map(([classe, id, question, motsCles]): Question => ({
    id,
    domaine: 'Comptabilité',
    question,
    motsCles: [...motsCles],
    droits: D.comptabilite,
    periode: true,
    ecran: '/comptabilite?vue=etats',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.ligneEcriture.findMany({
        where: {
          ecriture: { statut: 'VALIDEE', ...(bornes ? { date: bornes } : {}) },
          compte: { classe },
        },
        select: {
          debit: true,
          credit: true,
          compte: { select: { numero: true, libelle: true } },
        },
      });
      const groupes = totauxPar(
        lignes,
        (ligne) => `${ligne.compte.numero} ${ligne.compte.libelle}`,
        (ligne) =>
          classe === 6
            ? Number(ligne.debit) - Number(ligne.credit)
            : Number(ligne.credit) - Number(ligne.debit),
      );
      const total = somme(groupes.map(([, valeur]) => valeur));
      return {
        texte: `${quand}, ${montant(total)} de ${classe === 6 ? 'dépenses' : 'recettes'}.`,
        liste: liste(
          ['Compte', 'Montant', 'Part'],
          groupes.map(([compte, valeur]) => [
            compte,
            montant(valeur),
            pourcent(valeur, total),
          ]),
        ),
      };
    },
  })),
  {
    id: 'ecritures-desequilibrees',
    domaine: 'Comptabilité',
    question:
      'Y a-t-il des écritures déséquilibrées (débit différent du crédit) ?',
    motsCles: [
      'déséquilibrée',
      'erreur',
      'contrôle',
      'débit crédit',
      'anomalie',
    ],
    droits: D.comptabilite,
    ecran: '/comptabilite?vue=journal',
    async repondre({ prisma }) {
      const ecritures = await prisma.ecritureComptable.findMany({
        include: { lignes: { select: { debit: true, credit: true } } },
      });
      const anomalies = ecritures.filter(
        (ecriture) =>
          Math.abs(
            somme(ecriture.lignes.map((ligne) => ligne.debit)) -
              somme(ecriture.lignes.map((ligne) => ligne.credit)),
          ) >= 1,
      );
      return {
        texte: anomalies.length
          ? `${pluriel(anomalies.length, 'écriture déséquilibrée', 'écritures déséquilibrées')} sur ${nb(ecritures.length)}.`
          : `Les ${nb(ecritures.length)} écritures sont toutes équilibrées.`,
        liste: liste(
          ['Numéro', 'Date', 'Libellé', 'Écart'],
          anomalies.map((ecriture) => [
            ecriture.numero,
            date(ecriture.date),
            ecriture.libelle,
            montant(
              somme(ecriture.lignes.map((ligne) => ligne.debit)) -
                somme(ecriture.lignes.map((ligne) => ligne.credit)),
            ),
          ]),
        ),
      };
    },
  },
  {
    id: 'dernieres-ecritures',
    domaine: 'Comptabilité',
    question: 'Quelles sont les dernières écritures ?',
    motsCles: ['dernières', 'récentes', 'saisies', 'nouvelles écritures'],
    droits: D.comptabilite,
    ecran: '/comptabilite?vue=journal',
    async repondre({ prisma }) {
      const lignes = await prisma.ecritureComptable.findMany({
        orderBy: { dateSaisie: 'desc' },
        take: 15,
        include: { lignes: { select: { debit: true } } },
      });
      return {
        texte: `Les ${nb(lignes.length)} dernières écritures.`,
        liste: liste(
          ['Numéro', 'Date', 'Journal', 'Libellé', 'Montant', 'État'],
          lignes.map((ligne) => [
            ligne.numero,
            date(ligne.date),
            libelle(ligne.journal),
            ligne.libelle,
            montant(somme(ligne.lignes.map((item) => item.debit))),
            libelle(ligne.statut),
          ]),
        ),
      };
    },
  },
  {
    id: 'mouvements-tresorerie-jour',
    domaine: 'Comptabilité',
    question: "Qu'est-ce qui a bougé en caisse et en banque aujourd'hui ?",
    motsCles: [
      'trésorerie',
      'banque',
      'mouvements de trésorerie',
      'classe 5',
      'comptes de trésorerie',
      'enregistrés',
    ],
    droits: D.comptabilite,
    periode: true,
    ecran: '/comptabilite?vue=comptes',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'jour');
      const lignes = await contexte.prisma.ligneEcriture.findMany({
        where: {
          compte: { classe: 5 },
          ecriture: bornes ? { date: bornes } : {},
        },
        include: {
          compte: { select: { numero: true, libelle: true } },
          ecriture: { select: { libelle: true, date: true } },
        },
      });
      // De la caisse à la banque, l'argent change seulement de place.
      const soldes = new Map<string, number>();
      for (const ligne of lignes)
        soldes.set(
          ligne.ecritureId,
          somme([
            soldes.get(ligne.ecritureId),
            ligne.debit,
            -Number(ligne.credit),
          ]),
        );
      const mouvements = lignes.filter(
        (ligne) => soldes.get(ligne.ecritureId) !== 0,
      );
      const entrees = somme(mouvements.map((ligne) => ligne.debit));
      const sorties = somme(mouvements.map((ligne) => ligne.credit));
      return {
        texte: `${quand}, ${entrees ? `${montant(entrees)} sont entrés` : "rien n'est entré"} et ${sorties ? `${montant(sorties)} sont sortis` : "rien n'est sorti"}.${mouvements.length < lignes.length ? " L'argent passé de la caisse à la banque n'est pas compté." : ''}`,
        liste: liste(
          ['Date', 'Compte', 'Libellé', 'Entrée', 'Sortie'],
          lignes.map((ligne) => [
            date(ligne.ecriture.date),
            `${ligne.compte.numero} ${ligne.compte.libelle}`,
            ligne.libelle ?? ligne.ecriture.libelle,
            montant(ligne.debit),
            montant(ligne.credit),
          ]),
        ),
      };
    },
  },
];

export const QUESTIONS_PLUS_GESTION: Question[] = [
  ...scolarite,
  ...depenses,
  ...comptabilite,
];
