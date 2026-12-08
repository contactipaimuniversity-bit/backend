import { STATUTS_ENGAGES, montantRetenu } from '../../depenses/depenses.rules';
import {
  anneeScolaireCourante,
  date,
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
  porteeDepenses,
  totauxPar,
  voitToutesDepenses,
} from './aides';

// Scolarité (retards, recouvrement, échéances), dépenses et comptabilité.

const ECRAN_SCOLARITE = { libelle: 'Scolarité', chemin: '/finances/scolarite' };
const ECRAN_DEPENSES = { libelle: 'Dépenses', chemin: '/depenses/execution' };
const ECRAN_COMPTA = { libelle: 'Comptabilité', chemin: '/comptabilite' };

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
    domaine: 'Scolarité',
    question,
    motsCles,
    droits: D.scolarite,
    ecran: ECRAN_SCOLARITE,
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
        texte: `${montant(reste)} de scolarité échue restent impayés, répartis en ${pluriel(lignes.length, colonne.toLowerCase())}.`,
        liste: liste(
          [colonne, 'Échu impayé', 'Recouvré', 'Étudiants en retard'],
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
    domaine: 'Scolarité',
    question: 'Quel est le taux de recouvrement de la scolarité échue ?',
    motsCles: [
      'taux',
      'recouvrement',
      'recouvré',
      'pourcentage payé',
      'performance',
    ],
    droits: D.scolarite,
    ecran: ECRAN_SCOLARITE,
    async repondre(contexte) {
      const situations = await situationsDetaillees(contexte);
      const du = somme(situations.map((situation) => situation.du));
      const paye = somme(situations.map((situation) => situation.payeEchu));
      const enRetard = situations.filter(
        (situation) => situation.resteEchu > 0,
      ).length;
      return {
        texte: `Sur ${montant(du)} échus à ce jour, ${montant(paye)} ont été payés : ${pourcent(paye, du)} de recouvrement. ${pluriel(enRetard, 'étudiant est', 'étudiants sont')} en retard sur ${nb(situations.length)}.`,
        chiffres: [
          { libelle: 'Échu', valeur: montant(du) },
          { libelle: 'Payé', valeur: montant(paye) },
          { libelle: 'Impayé', valeur: montant(du - paye) },
          { libelle: 'Recouvrement', valeur: pourcent(paye, du) },
        ],
      };
    },
  },
  retardsPar(
    'retards-par-filiere',
    'Quelle filière a le plus d’impayés de scolarité ?',
    ['filière', 'impayés', 'retards', 'dette', 'scolarité'],
    'Filière',
    filiereDe,
  ),
  retardsPar(
    'retards-par-niveau',
    'Les impayés de scolarité par niveau (L1, L2…) ?',
    ['niveau', 'impayés', 'L1', 'L2', 'retards'],
    'Niveau',
    (situation) => situation.inscription.niveau,
  ),
  retardsPar(
    'retards-par-classe',
    'Quelle classe doit le plus de scolarité ?',
    ['classe', 'impayés', 'doit', 'retards', 'dette'],
    'Classe',
    classeDe,
  ),
  retardsPar(
    'retards-par-regime',
    'Les impayés de scolarité selon le régime (bourse, réduction, plein tarif) ?',
    ['régime', 'bourse', 'réduction', 'plein tarif', 'boursiers', 'impayés'],
    'Régime',
    (situation) => libelle(situation.regime),
  ),
  {
    id: 'retards-trois-mois',
    domaine: 'Scolarité',
    question:
      'Quels étudiants ont au moins trois mois de scolarité en retard ?',
    motsCles: [
      'trois mois',
      '3 mois',
      'plusieurs mois',
      'gros retard',
      'mauvais payeurs',
      'relance',
    ],
    droits: D.scolarite,
    ecran: ECRAN_SCOLARITE,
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
            'Échu impayé',
            'Téléphone du tuteur',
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
    domaine: 'Scolarité',
    question: 'Qui doit le plus d’argent à l’établissement ?',
    motsCles: [
      'doit le plus',
      'plus gros',
      'dette',
      'impayé',
      'débiteurs',
      'top',
    ],
    droits: D.scolarite,
    ecran: ECRAN_SCOLARITE,
    async repondre(contexte) {
      const lignes = (await situationsDetaillees(contexte))
        .filter((situation) => situation.resteEchu > 0)
        .sort((a, b) => b.resteEchu - a.resteEchu);
      return {
        texte: `Les ${nb(Math.min(20, lignes.length))} plus gros impayés échus, sur ${pluriel(lignes.length, 'étudiant en retard', 'étudiants en retard')}.`,
        liste: liste(
          ['Étudiant', 'Classe', 'Échu impayé', 'Reste sur l’année'],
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
    domaine: 'Scolarité',
    question: 'Quels boursiers sont en retard de paiement ?',
    motsCles: ['boursiers', 'bourse', 'retard', 'impayé', 'en retard'],
    droits: D.scolarite,
    ecran: ECRAN_SCOLARITE,
    async repondre(contexte) {
      const lignes = (await situationsDetaillees(contexte)).filter(
        (situation) =>
          situation.inscription.viaBourse && situation.resteEchu > 0,
      );
      return {
        texte: `${pluriel(lignes.length, 'boursier est', 'boursiers sont')} en retard, pour ${montant(somme(lignes.map((ligne) => ligne.resteEchu)))}.`,
        liste: liste(
          ['Étudiant', 'Classe', 'Échu impayé', 'Régime'],
          lignes.map((ligne) => [
            nom(ligne.inscription.personne),
            classeDe(ligne),
            montant(ligne.resteEchu),
            libelle(ligne.regime),
          ]),
        ),
      };
    },
  },
  {
    id: 'scolarite-soldee',
    domaine: 'Scolarité',
    question: 'Quels étudiants ont déjà payé toute leur année ?',
    motsCles: [
      'soldé',
      'tout payé',
      'année payée',
      'à jour complet',
      'rien à payer',
    ],
    droits: D.scolarite,
    ecran: ECRAN_SCOLARITE,
    async repondre(contexte) {
      const situations = await situationsDetaillees(contexte);
      const lignes = situations.filter(
        (situation) => situation.lignes.length && situation.resteTotal <= 0,
      );
      return {
        texte: `${pluriel(lignes.length, 'étudiant a', 'étudiants ont')} soldé toute leur scolarité de l'année, sur ${nb(situations.length)}.`,
        liste: liste(
          ['Étudiant', 'Classe', 'Régime'],
          lignes.map((ligne) => [
            nom(ligne.inscription.personne),
            classeDe(ligne),
            libelle(ligne.regime),
          ]),
        ),
      };
    },
  },
  {
    id: 'attendu-ce-mois',
    domaine: 'Scolarité',
    question: 'Combien de scolarité doit-on encaisser ce mois-ci ?',
    motsCles: [
      'attendu',
      'prévu',
      'à encaisser',
      'ce mois',
      'prévision',
      'échéance du mois',
    ],
    droits: D.scolarite,
    periode: true,
    ecran: ECRAN_SCOLARITE,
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
        texte: `${quand}, ${pluriel(lignes.length, 'échéance arrive', 'échéances arrivent')} à terme pour ${montant(du)} ; ${montant(paye)} sont déjà payés, il reste ${montant(du - paye)}.`,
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
    domaine: 'Scolarité',
    question: 'Quels étudiants ont une échéance dans les 7 prochains jours ?',
    motsCles: [
      'prochains jours',
      'bientôt',
      'à venir',
      'échéance proche',
      'rappel',
      'semaine prochaine',
    ],
    droits: D.scolarite,
    ecran: ECRAN_SCOLARITE,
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
        texte: `${pluriel(lignes.length, 'échéance non payée tombe', 'échéances non payées tombent')} dans les 7 prochains jours, pour ${montant(somme(lignes.map(({ ligne }) => ligne.reste)))}.`,
        liste: liste(
          ['Étudiant', 'Classe', 'Échéance', 'Date limite', 'Reste'],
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
    domaine: 'Scolarité',
    question:
      'Quels frais annexes restent impayés, et par combien d’étudiants ?',
    motsCles: ['frais annexe', 'polo', 'badge', 'impayé', 'pas payé'],
    droits: D.scolarite,
    ecran: ECRAN_SCOLARITE,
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
        texte: `${montant(somme(lignes.map((ligne) => ligne.reste)))} de frais annexes restent à payer.`,
        liste: liste(
          ['Frais', 'Reste', 'Impayés', 'Recouvré'],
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
    domaine: 'Scolarité',
    question: 'Quels inscrits n’ont pas encore d’échéancier de scolarité ?',
    motsCles: [
      'échéancier',
      'sans échéancier',
      'pas de mois',
      'manquant',
      'tarif absent',
    ],
    droits: D.scolarite,
    ecran: ECRAN_SCOLARITE,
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
        texte: `${pluriel(lignes.length, 'inscrit n’a', 'inscrits n’ont')} pas d’échéancier : vérifiez qu'un tarif existe pour leur niveau et leur filière.`,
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
    domaine: 'Dépenses et budget',
    question,
    motsCles,
    droits: D.depenses,
    periode: true,
    ecran: ECRAN_DEPENSES,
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
        texte: `${quand}, ${montant(total)} de ${sesDepenses(contexte)}s engagées (${nb(lignes.length)}).`,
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
    'Sur une période donnée, combien a-t-on dépensé par catégorie ?',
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
    domaine: 'Dépenses et budget',
    question: 'Combien a-t-on décaissé, par mode de paiement ?',
    motsCles: [
      'décaissé',
      'sorti',
      'payé',
      'espèces',
      'virement',
      'chèque',
      'mode',
    ],
    droits: D.controleDepenses,
    periode: true,
    ecran: ECRAN_DEPENSES,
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
        texte: `${quand}, ${montant(total)} décaissés en ${pluriel(lignes.length, 'paiement')}.`,
        liste: liste(
          ['Mode', 'Montant', 'Paiements', 'Part'],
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
    domaine: 'Dépenses et budget',
    question: 'Quels paiements de dépenses ont été faits sur une période ?',
    motsCles: [
      'décaissements',
      'paiements fournisseurs',
      'sorties',
      'liste',
      'payé à',
    ],
    droits: D.controleDepenses,
    periode: true,
    ecran: ECRAN_DEPENSES,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'semaine');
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
        texte: `${quand}, ${pluriel(lignes.length, 'décaissement')} pour ${montant(somme(lignes.map((ligne) => ligne.montant)))}.`,
        liste: liste(
          ['Date', 'Dépense', 'Objet', 'Bénéficiaire', 'Montant', 'Payé par'],
          lignes.map((ligne) => [
            date(ligne.datePaiement),
            ligne.depense.numero,
            ligne.depense.objet,
            ligne.depense.fournisseur?.nom ?? '—',
            montant(ligne.montant),
            ligne.payeParNom,
          ]),
        ),
      };
    },
  },
  {
    id: 'depenses-hors-budget',
    domaine: 'Dépenses et budget',
    question: 'Quelles dépenses ont été faites hors budget ?',
    motsCles: ['hors budget', 'sans budget', 'dépassement', 'non prévu'],
    droits: D.depenses,
    ecran: ECRAN_DEPENSES,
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
            libelle(ligne.statut),
          ]),
        ),
      };
    },
  },
  {
    id: 'depenses-double-validation',
    domaine: 'Dépenses et budget',
    question:
      'Quelles dépenses attendent la validation finale (double signature) ?',
    motsCles: [
      'validation finale',
      'double validation',
      'deuxième signature',
      'direction',
      'gros montant',
    ],
    droits: D.controleDepenses,
    ecran: {
      libelle: 'Validation des dépenses',
      chemin: '/depenses/validation',
    },
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.depense.findMany({
        where: { statut: 'VALIDATION_FINALE' },
        orderBy: { dateValidation1: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'dépense attend', 'dépenses attendent')} la validation finale, pour ${montant(somme(lignes.map(montantRetenu)))}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Montant', 'Première validation', 'Attente'],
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
    domaine: 'Dépenses et budget',
    question: 'Quelles livraisons ont été reçues non conformes ?',
    motsCles: [
      'non conforme',
      'livraison',
      'réception',
      'problème',
      'défaut',
      'manque',
    ],
    droits: D.depenses,
    ecran: ECRAN_DEPENSES,
    async repondre(contexte) {
      const lignes = await contexte.prisma.depense.findMany({
        where: { ...porteeDepenses(contexte), receptionConforme: false },
        include: { fournisseur: { select: { nom: true } } },
        orderBy: { dateReception: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'réception non conforme', 'réceptions non conformes')}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Fournisseur', 'Reçue le', 'Commentaire'],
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
    domaine: 'Dépenses et budget',
    question: 'Combien doit-on encore à nos fournisseurs ?',
    motsCles: [
      'dette',
      'fournisseur',
      'reste à payer',
      'facture impayée',
      'on doit',
    ],
    droits: D.controleDepenses,
    ecran: ECRAN_DEPENSES,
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
        texte: `${montant(somme(restes.map((item) => item.reste)))} restent à payer sur ${pluriel(restes.length, 'dépense engagée', 'dépenses engagées')}.`,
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
    domaine: 'Dépenses et budget',
    question: 'Combien de temps faut-il en moyenne pour valider une dépense ?',
    motsCles: [
      'délai',
      'temps',
      'lenteur',
      'combien de jours',
      'validation',
      'rapidité',
    ],
    droits: D.controleDepenses,
    periode: true,
    ecran: ECRAN_DEPENSES,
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
        texte: `${quand}, une dépense est validée en ${validation === null ? '—' : nb(validation)} jour(s) en moyenne après sa soumission${paiement === null ? '' : `, et payée en ${nb(paiement)} jour(s)`} (${pluriel(lignes.length, 'dépense')}).`,
      };
    },
  },
  {
    id: 'plus-grosses-depenses',
    domaine: 'Dépenses et budget',
    question: 'Quelles sont les plus grosses dépenses de l’exercice ?',
    motsCles: [
      'plus grosse',
      'plus chère',
      'gros montant',
      'top',
      'importante',
    ],
    droits: D.depenses,
    periode: true,
    ecran: ECRAN_DEPENSES,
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
        texte: `${quand}, les ${nb(triees.length)} plus grosses ${sesDepenses(contexte)}s engagées.`,
        liste: liste(
          ['Numéro', 'Objet', 'Catégorie', 'Montant', 'Étape'],
          triees.map((ligne) => [
            ligne.numero,
            ligne.objet,
            ligne.categorie.nom,
            montant(montantRetenu(ligne)),
            libelle(ligne.statut),
          ]),
        ),
      };
    },
  },
  {
    id: 'depenses-annulees',
    domaine: 'Dépenses et budget',
    question: 'Quelles dépenses ont été annulées, et pourquoi ?',
    motsCles: ['annulée', 'annulation', 'abandonnée', 'motif'],
    droits: D.depenses,
    periode: true,
    ecran: ECRAN_DEPENSES,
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
          ['Numéro', 'Objet', 'Montant', 'Motif'],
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
    domaine: 'Dépenses et budget',
    question:
      'Quelles demandes de dépense sont restées en brouillon depuis plus d’une semaine ?',
    motsCles: [
      'brouillon',
      'oubliée',
      'pas soumise',
      'en suspens',
      'non envoyée',
    ],
    droits: D.depenses,
    ecran: { libelle: 'États de besoin', chemin: '/etats-de-besoin' },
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
        texte: `${pluriel(lignes.length, 'brouillon attend', 'brouillons attendent')} depuis plus de 7 jours.`,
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
    domaine: 'Dépenses et budget',
    question: 'Quelles lignes du budget sont presque épuisées ou dépassées ?',
    motsCles: [
      'dépassé',
      'épuisé',
      'presque',
      'alerte budget',
      '80 %',
      'consommé',
    ],
    droits: D.controleDepenses,
    ecran: { libelle: 'Budget', chemin: '/budget' },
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
      if (!exercice) return { texte: 'Aucun exercice budgétaire ouvert.' };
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
        texte: `${pluriel(alertes.length, 'ligne du budget', 'lignes du budget')} ${exercice.libelle} consommée${alertes.length > 1 ? 's' : ''} à 80 % ou plus.`,
        liste: liste(
          ['Catégorie', 'Budget', 'Engagé', 'Consommé'],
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
    domaine: 'Dépenses et budget',
    question: 'Quelles catégories de dépense n’ont pas de budget cette année ?',
    motsCles: [
      'sans budget',
      'pas de ligne',
      'catégorie oubliée',
      'non budgétisé',
    ],
    droits: D.controleDepenses,
    ecran: { libelle: 'Budget', chemin: '/budget' },
    async repondre({ prisma }) {
      const exercice = await prisma.exerciceBudgetaire.findFirst({
        where: { cloture: false },
        orderBy: { dateDebut: 'desc' },
      });
      if (!exercice) return { texte: 'Aucun exercice budgétaire ouvert.' };
      const categories = await prisma.categorieDepense.findMany({
        where: { actif: true, budgets: { none: { exerciceId: exercice.id } } },
        orderBy: { nom: 'asc' },
      });
      return {
        texte: `${pluriel(categories.length, 'catégorie active n’a', 'catégories actives n’ont')} pas de ligne dans le budget ${exercice.libelle}.`,
        liste: liste(
          ['Catégorie'],
          categories.map((categorie) => [categorie.nom]),
        ),
      };
    },
  },
  {
    id: 'payees-sans-preuve',
    domaine: 'Dépenses et budget',
    question:
      'Quelles dépenses payées n’ont pas de facture ou de preuve de paiement jointe ?',
    motsCles: [
      'preuve',
      'facture',
      'pièce manquante',
      'justificatif',
      'contrôle',
      'audit',
    ],
    droits: D.controleDepenses,
    ecran: ECRAN_DEPENSES,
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
    domaine: 'Dépenses et budget',
    question: 'Sur une période, combien est entré et combien est sorti ?',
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
    ecran: { libelle: 'Journal', chemin: '/journal' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const [paiements, decaissements] = await Promise.all([
        contexte.prisma.paiement.findMany({
          where: {
            typePaiement: { not: 'REPORT' },
            ...(bornes ? { datePaiement: bornes } : {}),
          },
          select: { montant: true },
        }),
        contexte.prisma.decaissement.findMany({
          where: bornes ? { datePaiement: bornes } : {},
          select: { montant: true },
        }),
      ]);
      const entrees = somme(paiements.map((ligne) => ligne.montant));
      const sorties = somme(decaissements.map((ligne) => ligne.montant));
      return {
        texte: `${quand}, ${montant(entrees)} sont entrés (net des annulations et remboursements) et ${montant(sorties)} sont sortis pour les dépenses : solde de ${montant(entrees - sorties)}.`,
        chiffres: [
          { libelle: 'Entrées', valeur: montant(entrees) },
          { libelle: 'Sorties', valeur: montant(sorties) },
          { libelle: 'Solde', valeur: montant(entrees - sorties) },
        ],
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
    ecran: ECRAN_COMPTA,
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
    ecran: ECRAN_COMPTA,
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
    ecran: ECRAN_COMPTA,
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
            (ligne) => ligne.journal,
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
      'D’où viennent les écritures comptables (caisse, dépenses, paie, saisie manuelle) ?',
    motsCles: [
      'origine',
      'source',
      'automatique',
      'manuelle',
      'paie',
      'caisse',
    ],
    droits: D.comptabilite,
    periode: true,
    ecran: ECRAN_COMPTA,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.ecritureComptable.findMany({
        where: bornes ? { date: bornes } : {},
        select: { sourceType: true },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'écriture')}, par origine.`,
        liste: liste(
          ['Origine', 'Écritures', 'Part'],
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
    question:
      'Quelles écritures ont été extournées (annulées par une écriture inverse) ?',
    motsCles: [
      'extourne',
      'extournée',
      'contre-passation',
      'annulée',
      'inverse',
    ],
    droits: D.comptabilite,
    ecran: ECRAN_COMPTA,
    async repondre({ prisma }) {
      const lignes = await prisma.ecritureComptable.findMany({
        where: { extourneParId: { not: null } },
        orderBy: { date: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'écriture extournée', 'écritures extournées')}.`,
        liste: liste(
          ['Numéro', 'Date', 'Journal', 'Libellé'],
          lignes.map((ligne) => [
            ligne.numero,
            date(ligne.date),
            ligne.journal,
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
      'Quel est le résultat (produits moins charges) depuis le début de l’année ?',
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
    ecran: ECRAN_COMPTA,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.ligneEcriture.findMany({
        where: {
          ecriture: { statut: 'VALIDEE', ...(bornes ? { date: bornes } : {}) },
          compte: { classe: { in: [6, 7] } },
        },
        select: {
          debit: true,
          credit: true,
          compte: { select: { classe: true } },
        },
      });
      const charges = somme(
        lignes
          .filter((ligne) => ligne.compte.classe === 6)
          .map((ligne) => Number(ligne.debit) - Number(ligne.credit)),
      );
      const produits = somme(
        lignes
          .filter((ligne) => ligne.compte.classe === 7)
          .map((ligne) => Number(ligne.credit) - Number(ligne.debit)),
      );
      return {
        texte: `${quand}, ${montant(produits)} de produits et ${montant(charges)} de charges : ${produits - charges >= 0 ? 'excédent' : 'déficit'} de ${montant(Math.abs(produits - charges))}.`,
        chiffres: [
          { libelle: 'Produits', valeur: montant(produits) },
          { libelle: 'Charges', valeur: montant(charges) },
          { libelle: 'Résultat', valeur: montant(produits - charges) },
        ],
      };
    },
  },
  ...(
    [
      [
        6,
        'charges-par-compte',
        'Quelles sont nos principales charges, compte par compte ?',
        ['charges', 'coûts', 'classe 6', 'dépenses comptables'],
      ],
      [
        7,
        'produits-par-compte',
        'Quels sont nos principaux produits, compte par compte ?',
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
    ecran: ECRAN_COMPTA,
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
        texte: `${quand}, ${montant(total)} de ${classe === 6 ? 'charges' : 'produits'}.`,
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
    ecran: ECRAN_COMPTA,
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
    question: 'Quelles sont les dernières écritures saisies ?',
    motsCles: ['dernières', 'récentes', 'saisies', 'nouvelles écritures'],
    droits: D.comptabilite,
    ecran: ECRAN_COMPTA,
    async repondre({ prisma }) {
      const lignes = await prisma.ecritureComptable.findMany({
        orderBy: { dateSaisie: 'desc' },
        take: 15,
        include: { lignes: { select: { debit: true } } },
      });
      return {
        texte: `Les ${nb(lignes.length)} dernières écritures saisies.`,
        liste: liste(
          ['Numéro', 'Date', 'Journal', 'Libellé', 'Montant', 'Statut'],
          lignes.map((ligne) => [
            ligne.numero,
            date(ligne.date),
            ligne.journal,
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
    question:
      'Quels mouvements de trésorerie (caisse et banque) a-t-on enregistrés aujourd’hui ?',
    motsCles: [
      'trésorerie',
      'banque',
      'mouvements de trésorerie',
      'classe 5',
      'comptes de trésorerie',
    ],
    droits: D.comptabilite,
    periode: true,
    ecran: ECRAN_COMPTA,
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
      const entrees = somme(lignes.map((ligne) => ligne.debit));
      const sorties = somme(lignes.map((ligne) => ligne.credit));
      return {
        texte: `${quand}, ${montant(entrees)} sont entrés et ${montant(sorties)} sont sortis des comptes de trésorerie (${pluriel(lignes.length, 'mouvement')}).`,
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
