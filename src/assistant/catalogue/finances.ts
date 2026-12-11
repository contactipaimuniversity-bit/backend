import type { AccessPermission } from '../../auth/access-control';
import {
  STATUTS_ENGAGES,
  montantRetenu,
  voitTout,
} from '../../depenses/depenses.rules';
import {
  jourLocal,
  moisASuivre,
  statutMensualite,
} from '../../rapports/suivi-finances.rules';
import {
  ENCAISSEMENTS,
  anneeScolaireCourante,
  aucunResultat,
  aujourdhui,
  date,
  dateHeure,
  libelle,
  liste,
  moisEnCours,
  montant,
  nb,
  nom,
  personnesTrouvees,
  pluriel,
  plusieursResultats,
  reponseRepartition,
  reponseSansNom,
  septDerniersJours,
  somme,
  MOIS,
} from '../assistant.outils';
import { normaliser } from '../assistant.rules';
import type { Contexte, Question, Reponse } from '../assistant.types';

// Caisse et paiements, scolarité, dépenses et budget, comptabilité.

type Periode = { gte: Date; lt: Date };

// Ce qui est entré et sorti par la caisse sur une période. Un report ne fait
// que déplacer de l'argent d'une obligation à l'autre : il n'entre ni ne sort.
async function mouvements({ prisma }: Contexte, periode: Periode) {
  const paiements = await prisma.paiement.findMany({
    where: { datePaiement: periode, typePaiement: { not: 'REPORT' } },
    select: {
      montant: true,
      typePaiement: true,
      modePaiement: true,
      saisiParNom: true,
      datePaiement: true,
    },
  });
  const encaisse = paiements.filter((item) =>
    (ENCAISSEMENTS as readonly string[]).includes(item.typePaiement),
  );
  const annulations = paiements.filter(
    (item) => item.typePaiement === 'ANNULATION',
  );
  const remboursements = paiements.filter(
    (item) => item.typePaiement === 'REMBOURSEMENT',
  );
  return {
    paiements,
    encaisse,
    brut: somme(encaisse.map((item) => item.montant)),
    annule: somme(annulations.map((item) => item.montant)),
    rembourse: somme(remboursements.map((item) => item.montant)),
    net: somme(paiements.map((item) => item.montant)),
  };
}

function reponseMouvements(
  quand: string,
  calcul: Awaited<ReturnType<typeof mouvements>>,
): Reponse {
  return {
    texte: `${quand}, ${montant(calcul.brut)} ont été encaissés (${pluriel(calcul.encaisse.length, 'versement')}), soit ${montant(calcul.net)} après annulations et remboursements.`,
    chiffres: [
      { libelle: 'Encaissé', valeur: montant(calcul.brut) },
      { libelle: 'Annulations', valeur: montant(calcul.annule) },
      { libelle: 'Remboursements', valeur: montant(calcul.rembourse) },
      { libelle: 'Net', valeur: montant(calcul.net) },
    ],
  };
}

const PAIEMENTS: AccessPermission[] = ['view:payments'];
const JOURNAL: AccessPermission[] = [
  'view:accounting',
  'view:payment-validation',
];

const caisse: Question[] = [
  {
    id: 'encaisse-aujourdhui',
    domaine: 'Caisse et paiements',
    question: "Combien a-t-on encaissé aujourd'hui ?",
    motsCles: ['encaissé', 'aujourd', 'caisse', 'recette', 'jour', 'argent'],
    droits: [...PAIEMENTS, 'view:daily-summary'],
    ecran: { libelle: 'Paiements', chemin: '/paiements' },
    async repondre(contexte) {
      return reponseMouvements(
        "Aujourd'hui",
        await mouvements(contexte, aujourdhui(contexte.maintenant)),
      );
    },
  },
  {
    id: 'encaisse-7-jours',
    domaine: 'Caisse et paiements',
    question: 'Combien a-t-on encaissé ces 7 derniers jours, jour par jour ?',
    motsCles: ['encaissé', 'semaine', 'jour par jour', 'recette', '7 jours'],
    droits: PAIEMENTS,
    ecran: { libelle: 'Paiements', chemin: '/paiements' },
    async repondre(contexte) {
      const calcul = await mouvements(
        contexte,
        septDerniersJours(contexte.maintenant),
      );
      const parJour = new Map<string, number>();
      for (const item of calcul.encaisse) {
        const jour = jourLocal(item.datePaiement);
        parJour.set(jour, (parJour.get(jour) ?? 0) + Number(item.montant));
      }
      return {
        ...reponseMouvements('Ces 7 derniers jours', calcul),
        liste: liste(
          ['Jour', 'Encaissé'],
          [...parJour.entries()]
            .sort(([premier], [second]) => second.localeCompare(premier))
            .map(([jour, total]) => [
              jour.split('-').reverse().join('/'),
              montant(total),
            ]),
        ),
      };
    },
  },
  {
    id: 'encaisse-mois-par-type',
    domaine: 'Caisse et paiements',
    question: 'Combien a-t-on encaissé ce mois-ci, par type de paiement ?',
    motsCles: [
      'encaissé',
      'mois',
      'type',
      'mensualité',
      'inscription',
      'recette',
    ],
    droits: PAIEMENTS,
    ecran: { libelle: 'Paiements', chemin: '/paiements' },
    async repondre(contexte) {
      const calcul = await mouvements(
        contexte,
        moisEnCours(contexte.maintenant),
      );
      const parType = new Map<string, number>();
      for (const item of calcul.paiements)
        parType.set(
          item.typePaiement,
          (parType.get(item.typePaiement) ?? 0) + Number(item.montant),
        );
      return {
        ...reponseMouvements('Depuis le début du mois', calcul),
        liste: liste(
          ['Type', 'Montant'],
          [...parType.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([type, total]) => [libelle(type), montant(total)]),
        ),
      };
    },
  },
  {
    id: 'encaisse-par-mode',
    domaine: 'Caisse et paiements',
    question:
      'Comment les paiements du mois ont-ils été réglés (espèces, mobile money…) ?',
    motsCles: [
      'mode',
      'espèces',
      'mobile money',
      'virement',
      'chèque',
      'règlement',
    ],
    droits: PAIEMENTS,
    ecran: { libelle: 'Paiements', chemin: '/paiements' },
    async repondre(contexte) {
      const { encaisse, brut } = await mouvements(
        contexte,
        moisEnCours(contexte.maintenant),
      );
      const parMode = new Map<string, number>();
      for (const item of encaisse) {
        const mode = libelle(item.modePaiement ?? 'ESPECES');
        parMode.set(mode, (parMode.get(mode) ?? 0) + Number(item.montant));
      }
      return {
        texte: `${montant(brut)} encaissés depuis le début du mois, par mode de règlement.`,
        liste: liste(
          ['Mode', 'Montant'],
          [...parMode.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([mode, total]) => [mode, montant(total)]),
        ),
      };
    },
  },
  {
    id: 'encaisse-par-agent',
    domaine: 'Caisse et paiements',
    question: 'Qui a encaissé combien ce mois-ci ?',
    motsCles: ['agent', 'caissier', 'qui', 'encaissé', 'guichet'],
    droits: ['view:payment-validation', 'view:reports'],
    ecran: {
      libelle: 'Validation des encaissements',
      chemin: '/paiements/validation',
    },
    async repondre(contexte) {
      const { encaisse, brut } = await mouvements(
        contexte,
        moisEnCours(contexte.maintenant),
      );
      const parAgent = new Map<string, { total: number; n: number }>();
      for (const item of encaisse) {
        const agent = item.saisiParNom ?? 'Non renseigné';
        const cumul = parAgent.get(agent) ?? { total: 0, n: 0 };
        parAgent.set(agent, {
          total: cumul.total + Number(item.montant),
          n: cumul.n + 1,
        });
      }
      return {
        texte: `${montant(brut)} encaissés depuis le début du mois, par personne.`,
        liste: liste(
          ['Encaissé par', 'Versements', 'Montant'],
          [...parAgent.entries()]
            .sort((a, b) => b[1].total - a[1].total)
            .map(([agent, cumul]) => [
              agent,
              nb(cumul.n),
              montant(cumul.total),
            ]),
        ),
      };
    },
  },
  {
    id: 'derniers-paiements',
    domaine: 'Caisse et paiements',
    question: 'Quels sont les derniers paiements enregistrés ?',
    motsCles: ['dernier', 'paiement', 'récent', 'reçu', 'versement'],
    droits: PAIEMENTS,
    ecran: { libelle: 'Paiements', chemin: '/paiements' },
    async repondre({ prisma }) {
      const derniers = await prisma.paiement.findMany({
        where: { typePaiement: { in: [...ENCAISSEMENTS] } },
        include: {
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
          demandeBourse: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
        },
        orderBy: [{ datePaiement: 'desc' }, { enregistreLe: 'desc' }],
        take: 15,
      });
      return {
        texte: `Les ${nb(derniers.length)} derniers encaissements.`,
        liste: liste(
          ['Date', 'Étudiant', 'Type', 'Montant', 'Reçu', 'Par'],
          derniers.map((item) => [
            dateHeure(item.datePaiement),
            nom((item.inscription ?? item.demandeBourse)?.personne),
            libelle(item.typePaiement),
            montant(item.montant),
            item.numeroRecu ?? '—',
            item.saisiParNom ?? '—',
          ]),
        ),
      };
    },
  },
  ...(
    [
      [
        'annulations-mois',
        'Quels encaissements ont été annulés ce mois-ci ?',
        'ANNULATION',
        ['annulation', 'annulé', 'erreur', 'encaissement'],
        'annulation',
      ],
      [
        'remboursements-mois',
        'Quels remboursements ont été faits ce mois-ci ?',
        'REMBOURSEMENT',
        ['remboursement', 'rembourser', 'trop-perçu', 'rendu'],
        'remboursement',
      ],
    ] as const
  ).map(([id, question, type, motsCles, mot]): Question => ({
    id,
    domaine: 'Caisse et paiements',
    question,
    motsCles: [...motsCles],
    droits: PAIEMENTS,
    ecran: { libelle: 'Paiements', chemin: '/paiements' },
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.paiement.findMany({
        where: { typePaiement: type, datePaiement: moisEnCours(maintenant) },
        include: {
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
          demandeBourse: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
        },
        orderBy: { datePaiement: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, mot)} ce mois-ci, pour ${montant(Math.abs(somme(lignes.map((item) => item.montant))))}.`,
        liste: liste(
          ['Date', 'Étudiant', 'Montant', 'Motif', 'Par'],
          lignes.map((item) => [
            date(item.datePaiement),
            nom((item.inscription ?? item.demandeBourse)?.personne),
            montant(Math.abs(Number(item.montant))),
            item.motif ?? '—',
            item.saisiParNom ?? '—',
          ]),
        ),
      };
    },
  })),
  {
    id: 'remises-en-attente',
    domaine: 'Caisse et paiements',
    question:
      'Combien d’encaissements attendent la confirmation de remise aux finances ?',
    motsCles: [
      'remise',
      'confirmer',
      'valider',
      'encaissement',
      'attente',
      'finances',
    ],
    droits: ['view:payment-validation'],
    ecran: {
      libelle: 'Validation des encaissements',
      chemin: '/paiements/validation',
    },
    async repondre({ prisma }) {
      const enAttente = await prisma.paiement.findMany({
        where: {
          statutRemise: 'EN_ATTENTE',
          typePaiement: { in: [...ENCAISSEMENTS] },
          annulation: { is: null },
        },
        select: { montant: true, saisiParNom: true },
      });
      const parAgent = new Map<string, { total: number; n: number }>();
      for (const item of enAttente) {
        const agent = item.saisiParNom ?? 'Non renseigné';
        const cumul = parAgent.get(agent) ?? { total: 0, n: 0 };
        parAgent.set(agent, {
          total: cumul.total + Number(item.montant),
          n: cumul.n + 1,
        });
      }
      return {
        texte: `${pluriel(enAttente.length, 'encaissement attend', 'encaissements attendent')} la confirmation de remise, pour ${montant(somme(enAttente.map((item) => item.montant)))}.`,
        liste: liste(
          ['Encaissé par', 'Versements', 'Montant'],
          [...parAgent.entries()].map(([agent, cumul]) => [
            agent,
            nb(cumul.n),
            montant(cumul.total),
          ]),
        ),
      };
    },
  },
  {
    id: 'remises-non-recues',
    domaine: 'Caisse et paiements',
    question:
      'Quels encaissements ont été déclarés non reçus par les finances ?',
    motsCles: ['non reçu', 'remise', 'manquant', 'écart', 'caisse'],
    droits: ['view:payment-validation'],
    ecran: {
      libelle: 'Validation des encaissements',
      chemin: '/paiements/validation',
    },
    async repondre({ prisma }) {
      const lignes = await prisma.paiement.findMany({
        where: { statutRemise: 'NON_RECU' },
        include: {
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
          demandeBourse: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
        },
        orderBy: { datePaiement: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'encaissement déclaré', 'encaissements déclarés')} non reçu${lignes.length > 1 ? 's' : ''}, pour ${montant(somme(lignes.map((item) => item.montant)))}.`,
        liste: liste(
          ['Date', 'Étudiant', 'Montant', 'Encaissé par', 'Motif'],
          lignes.map((item) => [
            date(item.datePaiement),
            nom((item.inscription ?? item.demandeBourse)?.personne),
            montant(item.montant),
            item.saisiParNom ?? '—',
            item.remiseMotif ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'paiements-etudiant',
    domaine: 'Caisse et paiements',
    question: "Qu'a payé un étudiant ?",
    motsCles: ['payé', 'étudiant', 'historique', 'versements', 'reçus'],
    droits: PAIEMENTS,
    parametre: { type: 'nom', libelle: 'Nom ou matricule de l’étudiant' },
    ecran: { libelle: 'Paiements', chemin: '/paiements' },
    async repondre(contexte) {
      const trouvees = await personnesTrouvees(contexte);
      if (!trouvees) return reponseSansNom;
      if (!trouvees.length) return aucunResultat(contexte.parametre ?? '');
      if (trouvees.length > 1) return plusieursResultats(trouvees);
      const personne = trouvees[0];
      const lignes = await contexte.prisma.paiement.findMany({
        where: {
          OR: [
            { inscription: { personneId: personne.id } },
            { demandeBourse: { personneId: personne.id } },
          ],
        },
        orderBy: { datePaiement: 'desc' },
      });
      const encaisse = lignes.filter((item) =>
        (ENCAISSEMENTS as readonly string[]).includes(item.typePaiement),
      );
      return {
        texte: `${nom(personne)} : ${pluriel(encaisse.length, 'versement')} pour ${montant(somme(encaisse.map((item) => item.montant)))}, ${montant(somme(lignes.filter((item) => item.typePaiement !== 'REPORT').map((item) => item.montant)))} après annulations et remboursements.`,
        liste: liste(
          ['Date', 'Type', 'Montant', 'Reçu', 'Mode'],
          lignes.map((item) => [
            date(item.datePaiement),
            libelle(item.typePaiement),
            montant(item.montant),
            item.numeroRecu ?? '—',
            libelle(item.modePaiement),
          ]),
        ),
      };
    },
  },
  {
    id: 'encaisse-depuis-le-debut',
    domaine: 'Caisse et paiements',
    question: 'Combien a-t-on encaissé au total, par type de paiement ?',
    motsCles: ['total', 'encaissé', 'depuis', 'début', 'cumul', 'type'],
    droits: [...PAIEMENTS, 'view:reports', 'view:dashboard-collected'],
    ecran: { libelle: 'Rapports', chemin: '/rapports' },
    async repondre({ prisma }) {
      const groupes = await prisma.paiement.groupBy({
        by: ['typePaiement'],
        _sum: { montant: true },
        _count: true,
      });
      const total = somme(groupes.map((item) => item._sum.montant));
      return {
        texte: `${montant(total)} encaissés au total, tous paiements confondus (annulations et remboursements déduits).`,
        liste: liste(
          ['Type', 'Lignes', 'Montant'],
          groupes
            .sort(
              (a, b) =>
                Number(b._sum.montant ?? 0) - Number(a._sum.montant ?? 0),
            )
            .map((item) => [
              libelle(item.typePaiement),
              nb(item._count),
              montant(item._sum.montant),
            ]),
        ),
      };
    },
  },
];

// Reste à payer d'une obligation (frais de dépôt, frais d'inscription...).
const resteObligation = (element: {
  montantAttendu: unknown;
  paiements: Array<{ montant: unknown }>;
}) =>
  Math.max(
    0,
    Number(element.montantAttendu ?? 0) -
      somme(element.paiements.map((item) => item.montant)),
  );

const scolarite: Question[] = [
  {
    id: 'reste-a-recouvrer',
    domaine: 'Scolarité',
    question: 'Combien reste-t-il à recouvrer ?',
    motsCles: ['reste', 'recouvrer', 'impayé', 'dû', 'créance', 'arriérés'],
    droits: [
      ...PAIEMENTS,
      'view:reports',
      'view:accounting',
      'view:dashboard-receivables',
    ],
    ecran: { libelle: 'Rapports', chemin: '/rapports' },
    async repondre(contexte) {
      const [obligations, situations] = await Promise.all([
        contexte.prisma.elementDossier.findMany({
          select: {
            montantAttendu: true,
            demandeBourseId: true,
            inscriptionId: true,
            paiements: { select: { montant: true } },
          },
        }),
        contexte.situations(),
      ]);
      const bourses = somme(
        obligations.filter((item) => item.demandeBourseId).map(resteObligation),
      );
      const inscriptions = somme(
        obligations.filter((item) => item.inscriptionId).map(resteObligation),
      );
      const mois = somme(situations.map((item) => item.resteTotal));
      return {
        texte: `Il reste ${montant(bourses + inscriptions + mois)} à recouvrer.`,
        chiffres: [
          { libelle: 'Frais des demandes de bourse', valeur: montant(bourses) },
          { libelle: "Frais d'inscription", valeur: montant(inscriptions) },
          {
            libelle: 'Scolarité (mois et frais annexes)',
            valeur: montant(mois),
          },
        ],
      };
    },
  },
  {
    id: 'retards-scolarite',
    domaine: 'Scolarité',
    question:
      'Quels étudiants ont des échéances de scolarité dépassées et non payées ?',
    motsCles: [
      'retard',
      'échéance',
      'dépassée',
      'impayé',
      'scolarité',
      'mensualité',
    ],
    droits: [...PAIEMENTS, 'view:reports'],
    ecran: { libelle: 'Rapports', chemin: '/rapports' },
    async repondre(contexte) {
      const retards = (await contexte.situations())
        .map((situation) => {
          const echues = situation.lignes.filter(
            (ligne) =>
              ligne.reste > 0 &&
              ligne.dateLimite !== null &&
              ligne.dateLimite < contexte.maintenant,
          );
          return {
            ...situation,
            echues,
            resteEchu: somme(echues.map((ligne) => ligne.reste)),
          };
        })
        .filter((item) => item.echues.length)
        .sort((a, b) => b.resteEchu - a.resteEchu);
      const personnes = await contexte.prisma.inscription.findMany({
        where: { id: { in: retards.map((item) => item.inscriptionId) } },
        select: {
          id: true,
          filiere: true,
          niveau: true,
          personne: { select: { nom: true, prenom: true, telephone: true } },
        },
      });
      const de = new Map(personnes.map((item) => [item.id, item]));
      return {
        texte: `${pluriel(retards.length, 'étudiant a', 'étudiants ont')} des échéances dépassées, pour ${montant(somme(retards.map((item) => item.resteEchu)))} échus non payés.`,
        liste: liste(
          [
            'Étudiant',
            'Filière',
            'Échéances en retard',
            'Échu non payé',
            'Téléphone',
          ],
          retards.map((item) => {
            const inscription = de.get(item.inscriptionId);
            return [
              nom(inscription?.personne),
              inscription
                ? `${inscription.filiere} · ${inscription.niveau}`
                : '—',
              item.echues.map((ligne) => ligne.libelle).join(', '),
              montant(item.resteEchu),
              inscription?.personne.telephone ?? '—',
            ];
          }),
        ),
      };
    },
  },
  {
    id: 'mois-a-jour',
    domaine: 'Scolarité',
    question: 'Qui est à jour et qui ne l’est pas pour le mois de scolarité ?',
    motsCles: ['mois', 'à jour', 'payé', 'mensualité', 'non payé', 'scolarité'],
    droits: [...PAIEMENTS, 'view:reports', 'view:payment-validation'],
    parametre: { type: 'mois', libelle: 'Mois de scolarité', facultatif: true },
    ecran: { libelle: 'Rapports', chemin: '/rapports' },
    async repondre(contexte) {
      const calendrier = await contexte.prisma.moisScolarite.findMany({
        orderBy: { dateLimite: 'asc' },
      });
      const choisi = contexte.parametre
        ? calendrier.find((item) => item.id === contexte.parametre)
        : moisASuivre(calendrier, contexte.maintenant);
      if (!choisi)
        return {
          texte: 'Le calendrier des mensualités n’est pas encore saisi.',
        };
      const situations = new Map(
        (await contexte.situations()).map((item) => [item.inscriptionId, item]),
      );
      const inscrits = await contexte.prisma.inscription.findMany({
        where: {
          statut: { not: 'ABANDONNEE' },
          anneeScolaire: choisi.anneeScolaire,
        },
        select: {
          id: true,
          filiere: true,
          niveau: true,
          personne: { select: { nom: true, prenom: true, telephone: true } },
        },
        orderBy: [
          { personne: { nom: 'asc' } },
          { personne: { prenom: 'asc' } },
        ],
      });
      // Ce mois et ceux d'avant : un retard plus ancien compte aussi.
      const etudiants = inscrits.map((inscription) => {
        const dues = (situations.get(inscription.id)?.lignes ?? []).filter(
          (ligne) =>
            ligne.type === 'MENSUALITE' &&
            ligne.dateLimite !== null &&
            ligne.dateLimite <= choisi.dateLimite,
        );
        const attendu = somme(dues.map((ligne) => ligne.montant));
        const reste = somme(dues.map((ligne) => ligne.reste));
        return {
          inscription,
          reste,
          statut: statutMensualite(attendu, reste),
          mois: dues
            .filter((ligne) => ligne.reste > 0)
            .map((ligne) => ligne.libelle),
        };
      });
      const compter = (...statuts: string[]) =>
        etudiants.filter((item) => statuts.includes(item.statut)).length;
      const enRetard = etudiants.filter(
        (item) => item.statut === 'NON_PAYE' || item.statut === 'PARTIEL',
      );
      return {
        texte: `${choisi.libelle} ${choisi.anneeScolaire} (date limite le ${date(choisi.dateLimite)}) : ${nb(compter('PAYE'))} étudiants à jour, ${nb(enRetard.length)} pas à jour.`,
        chiffres: [
          { libelle: 'À jour', valeur: nb(compter('PAYE')) },
          { libelle: 'En partie', valeur: nb(compter('PARTIEL')) },
          { libelle: 'Rien payé', valeur: nb(compter('NON_PAYE')) },
          { libelle: 'Rien à payer', valeur: nb(compter('RIEN_A_PAYER')) },
          {
            libelle: 'Reste dû',
            valeur: montant(somme(enRetard.map((item) => item.reste))),
          },
        ],
        liste: liste(
          ['Étudiant', 'Filière', 'Mois non soldés', 'Reste', 'Téléphone'],
          enRetard.map((item) => [
            nom(item.inscription.personne),
            `${item.inscription.filiere} · ${item.inscription.niveau}`,
            item.mois.join(', '),
            montant(item.reste),
            item.inscription.personne.telephone ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'calendrier-scolarite',
    domaine: 'Scolarité',
    question: 'Quel est le calendrier des mensualités de cette année ?',
    motsCles: ['calendrier', 'mensualité', 'date limite', 'mois', 'échéance'],
    droits: ['view:tuition-settings', ...PAIEMENTS],
    ecran: { libelle: 'Frais de scolarité', chemin: '/finances/scolarite' },
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      const mois = await contexte.prisma.moisScolarite.findMany({
        where: annee ? { anneeScolaire: annee } : {},
        orderBy: { ordre: 'asc' },
      });
      return {
        texte: `${pluriel(mois.length, 'mois de scolarité')}${annee ? ` en ${annee}` : ''}.`,
        liste: liste(
          ['Mois', 'Date limite'],
          mois.map((item) => [item.libelle, date(item.dateLimite)]),
        ),
      };
    },
  },
  {
    id: 'tarifs-scolarite',
    domaine: 'Scolarité',
    question:
      'Combien coûte un mois de scolarité selon le niveau et la filière ?',
    motsCles: ['tarif', 'prix', 'mensualité', 'coût', 'niveau', 'filière'],
    droits: ['view:tuition-settings', ...PAIEMENTS],
    ecran: { libelle: 'Frais de scolarité', chemin: '/finances/scolarite' },
    async repondre({ prisma }) {
      const tarifs = await prisma.tarifScolarite.findMany({
        include: { filiere: { select: { nom: true } } },
        orderBy: [{ niveau: 'asc' }],
      });
      return {
        texte: `${pluriel(tarifs.length, 'tarif mensuel est défini', 'tarifs mensuels sont définis')}. Un tarif sans filière vaut pour tout le niveau.`,
        liste: liste(
          ['Niveau', 'Filière', 'Prix du mois'],
          tarifs.map((item) => [
            item.niveau,
            item.filiere?.nom ?? 'Toutes',
            montant(item.montantMensuel),
          ]),
        ),
      };
    },
  },
  {
    id: 'frais-annexes',
    domaine: 'Scolarité',
    question: 'Quels frais annexes sont demandés cette année ?',
    motsCles: ['frais annexe', 'polo', 'badge', 'sortie', 'tenue'],
    droits: ['view:tuition-settings', ...PAIEMENTS],
    ecran: { libelle: 'Frais de scolarité', chemin: '/finances/scolarite' },
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      const frais = await contexte.prisma.fraisAnnexe.findMany({
        where: { actif: true, ...(annee ? { anneeScolaire: annee } : {}) },
        include: { filiere: { select: { nom: true } } },
        orderBy: { nom: 'asc' },
      });
      return {
        texte: `${pluriel(frais.length, 'frais annexe actif', 'frais annexes actifs')}${annee ? ` en ${annee}` : ''}.`,
        liste: liste(
          ['Frais', 'Montant', 'Pour', 'Date limite'],
          frais.map((item) => [
            item.nom,
            montant(item.montant),
            item.cible === 'GROUPE'
              ? [
                  item.niveau ?? 'Tous niveaux',
                  item.filiere?.nom ?? 'toutes filières',
                ].join(' · ')
              : 'À la demande',
            date(item.dateLimite),
          ]),
        ),
      };
    },
  },
  {
    id: 'exceptions-scolarite',
    domaine: 'Scolarité',
    question: 'Quelles exceptions de scolarité ont été accordées ?',
    motsCles: ['exception', 'exonération', 'faveur', 'remise', 'geste'],
    droits: ['view:tuition-adjustments'],
    ecran: { libelle: 'Frais de scolarité', chemin: '/finances/scolarite' },
    async repondre({ prisma }) {
      const exceptions = await prisma.exceptionScolarite.findMany({
        include: {
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
          elementDossier: {
            select: { elementRequis: { select: { nom: true } } },
          },
        },
        orderBy: { le: 'desc' },
      });
      const modes: Record<string, string> = {
        EXONERATION: 'Exonération',
        POURCENTAGE: 'Pourcentage',
        MONTANT: 'Montant',
      };
      return {
        texte: `${pluriel(exceptions.length, 'exception accordée', 'exceptions accordées')}.`,
        liste: liste(
          [
            'Étudiant',
            'Sur',
            'Exception',
            'Montant avant',
            'Motif',
            'Par',
            'Le',
          ],
          exceptions.map((item) => [
            nom(item.inscription.personne),
            item.mois ?? item.elementDossier?.elementRequis.nom ?? '—',
            `${modes[item.mode] ?? item.mode}${item.valeur === null ? '' : ` ${nb(Number(item.valeur))}${item.mode === 'POURCENTAGE' ? ' %' : ' F'}`}`,
            montant(item.montantInitial),
            item.motif,
            item.parNom,
            date(item.le),
          ]),
        ),
      };
    },
  },
  {
    id: 'reductions-individuelles',
    domaine: 'Scolarité',
    question:
      'Quels étudiants ont une réduction individuelle ou un échéancier personnalisé ?',
    motsCles: [
      'réduction',
      'individuelle',
      'personnalisé',
      'échéancier',
      'faveur',
    ],
    droits: ['view:tuition-adjustments'],
    ecran: { libelle: 'Frais de scolarité', chemin: '/finances/scolarite' },
    async repondre({ prisma }) {
      const inscriptions = await prisma.inscription.findMany({
        where: {
          statut: { not: 'ABANDONNEE' },
          OR: [
            { reductionIndividuelle: { not: null } },
            { echeancierPersonnalise: true },
          ],
        },
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: { personne: { nom: 'asc' } },
      });
      return {
        texte: `${pluriel(inscriptions.length, 'étudiant a', 'étudiants ont')} une réduction individuelle ou un échéancier retouché à la main.`,
        liste: liste(
          ['Étudiant', 'Année', 'Réduction', 'Échéancier personnalisé'],
          inscriptions.map((item) => [
            nom(item.personne),
            item.anneeScolaire,
            item.reductionIndividuelle === null
              ? '—'
              : `${nb(Number(item.reductionIndividuelle))} %`,
            item.echeancierPersonnalise ? 'Oui' : 'Non',
          ]),
        ),
      };
    },
  },
  {
    id: 'regimes-scolarite',
    domaine: 'Scolarité',
    question:
      'Combien d’étudiants par régime de scolarité (bourse, tarif normal…) ?',
    motsCles: ['régime', 'bourse', 'tarif normal', 'boursier', 'payant'],
    droits: [...PAIEMENTS, 'view:tuition-adjustments', 'view:tuition-settings'],
    ecran: { libelle: 'Frais de scolarité', chemin: '/finances/scolarite' },
    async repondre(contexte) {
      const situations = await contexte.situations();
      return reponseRepartition(
        `${pluriel(situations.length, 'étudiant')} avec un échéancier, par régime.`,
        'Régime',
        situations.map((item) => item.regime.split(' · ')[0]),
      );
    },
  },
  {
    id: 'situation-etudiant',
    domaine: 'Scolarité',
    question: 'Combien doit encore un étudiant ?',
    motsCles: ['doit', 'reste', 'étudiant', 'situation', 'solde', 'dette'],
    droits: [...PAIEMENTS, 'view:tuition-adjustments'],
    parametre: { type: 'nom', libelle: 'Nom ou matricule de l’étudiant' },
    ecran: { libelle: 'Paiements', chemin: '/paiements' },
    async repondre(contexte) {
      const trouvees = await personnesTrouvees(contexte);
      if (!trouvees) return reponseSansNom;
      if (!trouvees.length) return aucunResultat(contexte.parametre ?? '');
      if (trouvees.length > 1) return plusieursResultats(trouvees);
      const personne = trouvees[0];
      const inscriptions = await contexte.prisma.inscription.findMany({
        where: { personneId: personne.id, statut: { not: 'ABANDONNEE' } },
        include: {
          elementsDossier: {
            where: { montantAttendu: { not: null } },
            include: {
              elementRequis: { select: { nom: true } },
              paiements: { select: { montant: true } },
            },
          },
        },
      });
      const situations = new Map(
        (await contexte.situations()).map((item) => [item.inscriptionId, item]),
      );
      const lignes: string[][] = [];
      let total = 0;
      for (const inscription of inscriptions) {
        for (const element of inscription.elementsDossier) {
          const reste = resteObligation(element);
          total += reste;
          if (reste > 0)
            lignes.push([
              inscription.anneeScolaire,
              element.elementRequis.nom,
              '—',
              montant(reste),
            ]);
        }
        for (const ligne of situations.get(inscription.id)?.lignes ?? []) {
          total += ligne.reste;
          if (ligne.reste > 0)
            lignes.push([
              inscription.anneeScolaire,
              ligne.libelle,
              date(ligne.dateLimite),
              montant(ligne.reste),
            ]);
        }
      }
      return {
        texte: `${nom(personne)} doit encore ${montant(total)}.`,
        liste: liste(['Année', 'Obligation', 'Date limite', 'Reste'], lignes),
      };
    },
  },
  {
    id: 'mois-paye-etudiant',
    domaine: 'Scolarité',
    question: 'Un étudiant a-t-il payé son mois de scolarité ?',
    motsCles: [
      'a payé',
      'a-t-il payé',
      'a-t-elle payé',
      'déjà payé',
      'son mois',
      'mensualité',
      'mois de',
      'est à jour',
      'scolarité',
    ],
    droits: [...PAIEMENTS, 'view:tuition-adjustments'],
    parametre: { type: 'nom', libelle: 'Nom ou matricule de l’étudiant' },
    periode: true,
    ecran: { libelle: 'Paiements', chemin: '/paiements' },
    async repondre(contexte) {
      const trouvees = await personnesTrouvees(contexte);
      if (!trouvees) return reponseSansNom;
      if (!trouvees.length) return aucunResultat(contexte.parametre ?? '');
      if (trouvees.length > 1) return plusieursResultats(trouvees);
      const personne = trouvees[0];
      const inscriptions = await contexte.prisma.inscription.findMany({
        where: { personneId: personne.id, statut: { not: 'ABANDONNEE' } },
        select: { id: true, anneeScolaire: true },
        orderBy: { anneeScolaire: 'desc' },
      });
      const situations = new Map(
        (await contexte.situations()).map((item) => [item.inscriptionId, item]),
      );
      const mois = inscriptions.flatMap((inscription) =>
        (situations.get(inscription.id)?.lignes ?? [])
          .filter((ligne) => ligne.type === 'MENSUALITE')
          .map((ligne) => ({ ...ligne, annee: inscription.anneeScolaire })),
      );
      if (!mois.length)
        return {
          texte: `${nom(personne)} n’a pas encore d’échéancier de scolarité : aucun mois n’est attendu.`,
        };
      const etat = (ligne: (typeof mois)[number]) =>
        ligne.reste <= 0
          ? 'Payé'
          : ligne.paye > 0
            ? `Partiel (reste ${montant(ligne.reste)})`
            : ligne.dateLimite && ligne.dateLimite < contexte.maintenant
              ? 'Non payé, en retard'
              : 'Non payé';
      // Le mois demandé (« novembre ») : celui de la période citée.
      let cible: (typeof mois)[number] | undefined;
      if (contexte.periode) {
        const milieu = new Date(contexte.periode.gte.getTime() + 12 * 3600_000);
        const libelleMois = `${MOIS[milieu.getUTCMonth() + 1]} ${milieu.getUTCFullYear()}`;
        // Sans année dite (« janvier »), le mois du même nom dans l'échéancier.
        cible =
          mois.find(
            (ligne) => normaliser(ligne.libelle) === normaliser(libelleMois),
          ) ??
          mois.find((ligne) =>
            normaliser(ligne.libelle).startsWith(
              normaliser(MOIS[milieu.getUTCMonth() + 1]),
            ),
          );
        if (!cible)
          return {
            texte: `${nom(personne)} n’a pas de mensualité « ${libelleMois} » dans son échéancier.`,
            liste: liste(
              ['Mois', 'Date limite', 'Montant', 'État'],
              mois.map((ligne) => [
                ligne.libelle,
                ligne.dateLimite ? date(ligne.dateLimite) : '—',
                montant(ligne.montant),
                etat(ligne),
              ]),
            ),
          };
      }
      const payes = mois.filter((ligne) => ligne.reste <= 0).length;
      const texte = cible
        ? cible.reste <= 0
          ? `Oui : ${nom(personne)} a payé ${cible.libelle} (${montant(cible.montant)}).`
          : cible.paye > 0
            ? `En partie : ${nom(personne)} a versé ${montant(cible.paye)} sur ${montant(cible.montant)} pour ${cible.libelle}, il reste ${montant(cible.reste)}${cible.dateLimite ? ` (date limite ${date(cible.dateLimite)})` : ''}.`
            : `Non : ${nom(personne)} n’a pas encore payé ${cible.libelle} (${montant(cible.montant)}${cible.dateLimite ? `, date limite ${date(cible.dateLimite)}${cible.dateLimite < contexte.maintenant ? ', dépassée' : ''}` : ''}).`
        : `${nom(personne)} a payé ${pluriel(payes, 'mois')} sur ${nb(mois.length)}.`;
      return {
        texte,
        chiffres: [
          {
            libelle: 'Mois payés',
            valeur: `${nb(payes)} / ${nb(mois.length)}`,
          },
          {
            libelle: 'Reste sur les mensualités',
            valeur: montant(
              mois.reduce((total, ligne) => total + ligne.reste, 0),
            ),
          },
        ],
        liste: liste(
          ['Mois', 'Date limite', 'Montant', 'État'],
          mois.map((ligne) => [
            ligne === cible ? `▶ ${ligne.libelle}` : ligne.libelle,
            ligne.dateLimite ? date(ligne.dateLimite) : '—',
            montant(ligne.montant),
            etat(ligne),
          ]),
        ),
      };
    },
  },
  {
    id: 'retenue-bulletins',
    domaine: 'Scolarité',
    question:
      'Les bulletins sont-ils retenus quand la scolarité n’est pas soldée ?',
    motsCles: ['bulletin', 'retenu', 'blocage', 'impayé', 'relevé'],
    droits: [
      'view:academics',
      'view:deliberations',
      ...PAIEMENTS,
      'view:tuition-settings',
    ],
    ecran: { libelle: 'Structure académique', chemin: '/academique/structure' },
    async repondre({ prisma }) {
      const parametres = await prisma.parametresAcademiques.findUnique({
        where: { id: 'academique' },
      });
      return parametres?.blocageImpayes
        ? {
            texte:
              'Oui : bulletins et relevés sont retenus tant qu’il reste à payer sur les frais du dossier d’inscription ou sur une échéance de scolarité déjà passée.',
          }
        : {
            texte:
              'Non : la retenue des bulletins pour impayés n’est pas activée dans les paramètres académiques.',
          };
    },
  },
];

const LECTEURS_DEPENSES: AccessPermission[] = [
  'view:expenses',
  'view:expense-approval',
  'view:expense-final-approval',
  'view:expense-payment',
  'view:finance-settings',
];
const CONTROLEURS_DEPENSES: AccessPermission[] = LECTEURS_DEPENSES.slice(1);

// Sans rôle de contrôle, on ne voit que ses propres demandes (comme l'écran).
const portee = ({ acteur }: Contexte) =>
  voitTout(acteur) ? {} : { initiateurId: acteur.id };

async function exerciceOuvert({ prisma, maintenant }: Contexte) {
  return (
    (await prisma.exerciceBudgetaire.findFirst({
      where: {
        cloture: false,
        dateDebut: { lte: maintenant },
        dateFin: { gte: maintenant },
      },
      orderBy: { dateDebut: 'desc' },
    })) ??
    (await prisma.exerciceBudgetaire.findFirst({
      where: { cloture: false },
      orderBy: { dateDebut: 'desc' },
    }))
  );
}

const depenses: Question[] = [
  {
    id: 'depenses-a-valider',
    domaine: 'Dépenses et budget',
    question: 'Combien de dépenses attendent une validation ?',
    motsCles: [
      'dépense',
      'valider',
      'validation',
      'attente',
      'état de besoin',
      'soumise',
    ],
    droits: ['view:expense-approval', 'view:expense-final-approval'],
    ecran: {
      libelle: 'Validation des dépenses',
      chemin: '/depenses/validation',
    },
    async repondre({ prisma }) {
      const lignes = await prisma.depense.findMany({
        where: { statut: { in: ['SOUMISE', 'VALIDATION_FINALE'] } },
        orderBy: { dateSoumission: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'dépense attend', 'dépenses attendent')} une validation, pour ${montant(somme(lignes.map((item) => item.montant)))}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Montant', 'Étape', 'Demandé par', 'Soumise le'],
          lignes.map((item) => [
            item.numero,
            item.objet,
            montant(item.montant),
            libelle(item.statut),
            item.initiateurNom,
            date(item.dateSoumission),
          ]),
        ),
      };
    },
  },
  {
    id: 'depenses-par-statut',
    domaine: 'Dépenses et budget',
    question: 'Où en sont les dépenses, par étape du circuit ?',
    motsCles: ['dépense', 'statut', 'étape', 'circuit', 'état de besoin'],
    droits: LECTEURS_DEPENSES,
    ecran: { libelle: 'États de besoin', chemin: '/etats-de-besoin' },
    async repondre(contexte) {
      const lignes = await contexte.prisma.depense.findMany({
        where: portee(contexte),
        select: { statut: true },
      });
      return reponseRepartition(
        `${pluriel(lignes.length, 'dépense')}${voitTout(contexte.acteur) ? '' : ' que vous avez demandées'}, par étape.`,
        'Étape',
        lignes.map((item) => libelle(item.statut)),
      );
    },
  },
  {
    id: 'mes-etats-de-besoin',
    domaine: 'Dépenses et budget',
    question: 'Où en sont mes états de besoin ?',
    motsCles: ['mes', 'état de besoin', 'demande', 'dépense', 'suivi'],
    droits: LECTEURS_DEPENSES,
    ecran: { libelle: 'États de besoin', chemin: '/etats-de-besoin' },
    async repondre({ prisma, acteur }) {
      const lignes = await prisma.depense.findMany({
        where: { initiateurId: acteur.id },
        orderBy: { dateCreation: 'desc' },
      });
      return {
        texte: `Vous avez demandé ${pluriel(lignes.length, 'dépense')}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Montant', 'Étape', 'Créée le'],
          lignes.map((item) => [
            item.numero,
            item.objet,
            montant(item.montant),
            libelle(item.statut),
            date(item.dateCreation),
          ]),
        ),
      };
    },
  },
  {
    id: 'depenses-non-payees',
    domaine: 'Dépenses et budget',
    question: 'Quelles dépenses sont demandées mais pas encore payées ?',
    motsCles: [
      'dépense',
      'non payée',
      'reste à payer',
      'fournisseur',
      'facture',
      'engagée',
    ],
    droits: [...CONTROLEURS_DEPENSES, 'view:accounting'],
    ecran: { libelle: 'Exécution des dépenses', chemin: '/depenses/execution' },
    async repondre({ suivi, maintenant }) {
      const jour = jourLocal(maintenant);
      const { depensesNonPayees } = await suivi.journal({
        debut: jour,
        fin: jour,
      });
      return {
        texte: `${pluriel(depensesNonPayees.nombre, 'dépense n’est', 'dépenses ne sont')} pas encore payée${depensesNonPayees.nombre > 1 ? 's' : ''}, pour ${montant(depensesNonPayees.montant)} restant à payer.`,
        chiffres: [
          { libelle: 'À valider', valeur: nb(depensesNonPayees.aValider) },
          {
            libelle: 'Reste à payer',
            valeur: montant(depensesNonPayees.montant),
          },
        ],
        liste: liste(
          ['Numéro', 'Objet', 'Catégorie', 'Étape', 'Reste', 'Demandé par'],
          depensesNonPayees.liste.map((item) => [
            item.numero,
            item.objet,
            item.categorie,
            libelle(item.statut),
            montant(item.reste),
            item.demandeParNom,
          ]),
        ),
      };
    },
  },
  {
    id: 'decaissements-mois',
    domaine: 'Dépenses et budget',
    question: 'Combien a-t-on décaissé pour les dépenses ce mois-ci ?',
    motsCles: ['décaissement', 'décaissé', 'payé', 'dépense', 'mois', 'sortie'],
    droits: [
      'view:expense-payment',
      'view:finance-settings',
      'view:accounting',
    ],
    ecran: { libelle: 'Exécution des dépenses', chemin: '/depenses/execution' },
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.decaissement.findMany({
        where: { datePaiement: moisEnCours(maintenant) },
        include: { depense: { select: { objet: true, numero: true } } },
        orderBy: { datePaiement: 'desc' },
      });
      const parMode = new Map<string, number>();
      for (const item of lignes)
        parMode.set(
          libelle(item.mode),
          (parMode.get(libelle(item.mode)) ?? 0) + Number(item.montant),
        );
      return {
        texte: `${montant(somme(lignes.map((item) => item.montant)))} décaissés depuis le début du mois (${pluriel(lignes.length, 'paiement')}).`,
        chiffres: [...parMode.entries()].map(([mode, total]) => ({
          libelle: mode,
          valeur: montant(total),
        })),
        liste: liste(
          ['Date', 'Dépense', 'Montant', 'Mode', 'Payé par'],
          lignes.map((item) => [
            date(item.datePaiement),
            `${item.depense.numero} · ${item.depense.objet}`,
            montant(item.montant),
            libelle(item.mode),
            item.payeParNom,
          ]),
        ),
      };
    },
  },
  {
    id: 'budget-consommation',
    domaine: 'Dépenses et budget',
    question: 'Combien reste-t-il sur chaque ligne du budget ?',
    motsCles: [
      'budget',
      'disponible',
      'consommé',
      'ligne',
      'catégorie',
      'reste',
    ],
    droits: CONTROLEURS_DEPENSES,
    ecran: { libelle: 'Budget', chemin: '/budget' },
    async repondre(contexte) {
      const exercice = await exerciceOuvert(contexte);
      if (!exercice) return { texte: 'Aucun exercice budgétaire ouvert.' };
      const lignes = await contexte.prisma.ligneBudget.findMany({
        where: { exerciceId: exercice.id },
        include: { categorie: { select: { nom: true } } },
        orderBy: { categorie: { nom: 'asc' } },
      });
      const consommees = await Promise.all(
        lignes.map((ligne) =>
          contexte.finances.consommation(exercice.id, ligne.categorieId),
        ),
      );
      const budget = somme(lignes.map((ligne) => ligne.montant));
      const consomme = somme(consommees.map((item) => item.total));
      return {
        texte: `Exercice ${exercice.libelle} : ${montant(consomme)} consommés sur ${montant(budget)} budgétés, ${montant(budget - consomme)} disponibles.`,
        liste: liste(
          ['Catégorie', 'Budget', 'Réservé', 'Engagé', 'Payé', 'Disponible'],
          lignes.map((ligne, index) => {
            const item = consommees[index];
            return [
              ligne.categorie.nom,
              montant(ligne.montant),
              montant(item.reserve),
              montant(item.engage),
              montant(item.paye),
              montant(Number(ligne.montant) - item.total),
            ];
          }),
        ),
      };
    },
  },
  {
    id: 'depenses-par-categorie',
    domaine: 'Dépenses et budget',
    question:
      'Sur quelles catégories dépense-t-on le plus cette année budgétaire ?',
    motsCles: ['dépense', 'catégorie', 'poste', 'plus', 'répartition'],
    droits: CONTROLEURS_DEPENSES,
    ecran: { libelle: 'Budget', chemin: '/budget' },
    async repondre(contexte) {
      const exercice = await exerciceOuvert(contexte);
      const lignes = await contexte.prisma.depense.findMany({
        where: {
          statut: { in: [...STATUTS_ENGAGES] },
          ...(exercice ? { exerciceId: exercice.id } : {}),
        },
        select: {
          montant: true,
          montantFacture: true,
          categorie: { select: { nom: true } },
        },
      });
      const parCategorie = new Map<string, number>();
      for (const item of lignes)
        parCategorie.set(
          item.categorie.nom,
          (parCategorie.get(item.categorie.nom) ?? 0) + montantRetenu(item),
        );
      const total = somme([...parCategorie.values()]);
      return {
        texte: `${montant(total)} de dépenses validées${exercice ? ` sur l'exercice ${exercice.libelle}` : ''}, par catégorie.`,
        liste: liste(
          ['Catégorie', 'Montant'],
          [...parCategorie.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([categorie, valeur]) => [categorie, montant(valeur)]),
        ),
      };
    },
  },
  {
    id: 'fournisseurs-principaux',
    domaine: 'Dépenses et budget',
    question: 'Quels sont nos principaux fournisseurs ?',
    motsCles: ['fournisseur', 'principal', 'achat', 'prestataire'],
    droits: [
      'view:expense-payment',
      'view:finance-settings',
      'view:expense-final-approval',
    ],
    ecran: { libelle: 'Paramètres finances', chemin: '/finances/parametres' },
    async repondre({ prisma }) {
      const lignes = await prisma.depense.findMany({
        where: {
          statut: { in: [...STATUTS_ENGAGES] },
          fournisseurId: { not: null },
        },
        select: {
          montant: true,
          montantFacture: true,
          fournisseur: { select: { nom: true } },
        },
      });
      const parFournisseur = new Map<string, { total: number; n: number }>();
      for (const item of lignes) {
        const cle = item.fournisseur!.nom;
        const cumul = parFournisseur.get(cle) ?? { total: 0, n: 0 };
        parFournisseur.set(cle, {
          total: cumul.total + montantRetenu(item),
          n: cumul.n + 1,
        });
      }
      return {
        texte: `${pluriel(parFournisseur.size, 'fournisseur a', 'fournisseurs ont')} des dépenses validées.`,
        liste: liste(
          ['Fournisseur', 'Dépenses', 'Montant'],
          [...parFournisseur.entries()]
            .sort((a, b) => b[1].total - a[1].total)
            .map(([fournisseur, cumul]) => [
              fournisseur,
              nb(cumul.n),
              montant(cumul.total),
            ]),
        ),
      };
    },
  },
  {
    id: 'depenses-rejetees',
    domaine: 'Dépenses et budget',
    question: 'Quelles dépenses ont été rejetées, et pourquoi ?',
    motsCles: ['rejetée', 'refus', 'dépense', 'motif', 'rejet'],
    droits: LECTEURS_DEPENSES,
    ecran: { libelle: 'États de besoin', chemin: '/etats-de-besoin' },
    async repondre(contexte) {
      const lignes = await contexte.prisma.depense.findMany({
        where: { statut: 'REJETEE', ...portee(contexte) },
        orderBy: { dateCreation: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'dépense rejetée', 'dépenses rejetées')}${voitTout(contexte.acteur) ? '' : ' parmi les vôtres'}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Montant', 'Demandé par', 'Motif du rejet'],
          lignes.map((item) => [
            item.numero,
            item.objet,
            montant(item.montant),
            item.initiateurNom,
            item.motifRejet ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'regles-depenses',
    domaine: 'Dépenses et budget',
    question:
      'À partir de quel montant une dépense demande-t-elle deux validations ?',
    motsCles: [
      'seuil',
      'double validation',
      'règle',
      'montant',
      'budget bloquant',
    ],
    droits: CONTROLEURS_DEPENSES,
    ecran: { libelle: 'Paramètres finances', chemin: '/finances/parametres' },
    async repondre({ prisma }) {
      const parametres = await prisma.parametresFinance.findUnique({
        where: { id: 'finance' },
      });
      // Valeurs par défaut du schéma tant que rien n'a été enregistré.
      const seuil = Number(parametres?.seuilDoubleValidation ?? 500000);
      const bloquant = parametres?.budgetBloquant ?? true;
      const separation = parametres?.separationPaiement ?? true;
      return {
        texte: `Une dépense d'au moins ${montant(seuil)} demande deux validations.`,
        chiffres: [
          { libelle: 'Seuil de double validation', valeur: montant(seuil) },
          { libelle: 'Budget bloquant', valeur: bloquant ? 'Oui' : 'Non' },
          {
            libelle: 'Le payeur ne peut pas être un valideur',
            valeur: separation ? 'Oui' : 'Non',
          },
        ],
      };
    },
  },
];

const comptabilite: Question[] = [
  {
    id: 'journal-aujourdhui',
    domaine: 'Comptabilité',
    question:
      "Quelles sont les entrées et les sorties d'argent d'aujourd'hui ?",
    motsCles: ['journal', 'entrées', 'sorties', 'solde', 'aujourd', 'argent'],
    droits: JOURNAL,
    ecran: { libelle: 'Journal des entrées et dépenses', chemin: '/journal' },
    async repondre({ suivi, maintenant }) {
      const jour = jourLocal(maintenant);
      const journal = await suivi.journal({ debut: jour, fin: jour });
      return {
        texte: `Aujourd'hui : ${montant(journal.totalEntrees)} d'entrées et ${montant(journal.totalSorties)} de sorties.`,
        chiffres: [
          { libelle: 'Entrées', valeur: montant(journal.totalEntrees) },
          { libelle: 'Sorties', valeur: montant(journal.totalSorties) },
          { libelle: 'Solde du jour', valeur: montant(journal.solde) },
          {
            libelle: 'Solde en fin de journée',
            valeur:
              journal.soldeFin === null
                ? 'Solde de départ non saisi'
                : montant(journal.soldeFin),
          },
          {
            libelle: 'Encaissements à confirmer',
            valeur: montant(journal.aConfirmer),
          },
        ],
        liste: liste(
          ['Sens', 'Nature', 'Montant'],
          journal.parNature.map((item) => [
            item.sens === 'ENTREE' ? 'Entrée' : 'Sortie',
            item.nature,
            montant(item.total),
          ]),
        ),
      };
    },
  },
  {
    id: 'caisse-especes',
    domaine: 'Comptabilité',
    question: 'Combien y a-t-il en espèces dans la caisse ?',
    motsCles: ['caisse', 'espèces', 'liquide', 'solde', 'cash'],
    droits: JOURNAL,
    ecran: { libelle: 'Journal des entrées et dépenses', chemin: '/journal' },
    async repondre({ suivi, maintenant }) {
      const jour = jourLocal(maintenant);
      const journal = await suivi.journal({
        debut: jour,
        fin: jour,
        especes: '1',
      });
      if (journal.soldeFin === null)
        return {
          texte:
            "Le solde de départ de la caisse n'est pas saisi : le journal ne peut pas encore calculer ce qu'il y a en caisse.",
        };
      return {
        texte: `D'après le journal, la caisse doit contenir ${montant(journal.soldeFin)} en espèces ce soir.`,
        chiffres: [
          {
            libelle: 'Au début de la journée',
            valeur: montant(journal.report),
          },
          {
            libelle: "Entrées en espèces aujourd'hui",
            valeur: montant(journal.totalEntrees),
          },
          {
            libelle: "Sorties en espèces aujourd'hui",
            valeur: montant(journal.totalSorties),
          },
        ],
      };
    },
  },
  {
    id: 'ecritures-brouillon',
    domaine: 'Comptabilité',
    question: 'Combien d’écritures comptables attendent d’être validées ?',
    motsCles: ['écriture', 'brouillon', 'valider', 'comptable', 'manuelle'],
    droits: ['view:accounting'],
    ecran: { libelle: 'Comptabilité', chemin: '/comptabilite' },
    async repondre({ prisma }) {
      const lignes = await prisma.ecritureComptable.findMany({
        where: { statut: 'BROUILLON' },
        orderBy: { date: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'écriture en brouillon attend', 'écritures en brouillon attendent')} d'être validée${lignes.length > 1 ? 's' : ''}.`,
        liste: liste(
          ['Numéro', 'Date', 'Journal', 'Libellé', 'Saisie par'],
          lignes.map((item) => [
            item.numero,
            date(item.date),
            item.journal,
            item.libelle,
            item.creeParNom,
          ]),
        ),
      };
    },
  },
  {
    id: 'ecritures-du-mois',
    domaine: 'Comptabilité',
    question: 'Combien d’écritures ont été passées ce mois-ci, par journal ?',
    motsCles: ['écriture', 'journal', 'mois', 'caisse', 'banque', 'achats'],
    droits: ['view:accounting'],
    ecran: { libelle: 'Comptabilité', chemin: '/comptabilite' },
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.ecritureComptable.findMany({
        where: { date: moisEnCours(maintenant) },
        select: { journal: true },
      });
      const journaux: Record<string, string> = {
        CA: 'Caisse',
        BQ: 'Banque',
        MM: 'Mobile money',
        AC: 'Achats',
        VT: 'Produits',
        PA: 'Paie',
        OD: 'Opérations diverses',
      };
      return reponseRepartition(
        `${pluriel(lignes.length, 'écriture')} depuis le début du mois, par journal.`,
        'Journal',
        lignes.map((item) => journaux[item.journal] ?? item.journal),
      );
    },
  },
  {
    id: 'soldes-tresorerie',
    domaine: 'Comptabilité',
    question: 'Quel est le solde comptable des comptes de trésorerie ?',
    motsCles: ['trésorerie', 'banque', 'caisse', 'solde', 'compte', 'classe 5'],
    droits: ['view:accounting'],
    ecran: { libelle: 'Comptabilité', chemin: '/comptabilite' },
    async repondre({ prisma }) {
      const comptes = await prisma.compteComptable.findMany({
        where: { classe: 5 },
        orderBy: { numero: 'asc' },
      });
      const totaux = await prisma.ligneEcriture.groupBy({
        by: ['compteId'],
        where: {
          compteId: { in: comptes.map((item) => item.id) },
          ecriture: { statut: 'VALIDEE' },
        },
        _sum: { debit: true, credit: true },
      });
      const de = new Map(
        totaux.map((item) => [
          item.compteId,
          Number(item._sum.debit ?? 0) - Number(item._sum.credit ?? 0),
        ]),
      );
      const lignes = comptes.filter((item) => de.has(item.id));
      return {
        texte: `Solde comptable des comptes de trésorerie (écritures validées) : ${montant(somme([...de.values()]))}.`,
        liste: liste(
          ['Compte', 'Libellé', 'Solde'],
          lignes.map((item) => [
            item.numero,
            item.libelle,
            montant(de.get(item.id)),
          ]),
        ),
      };
    },
  },
  {
    id: 'charges-produits-mois',
    domaine: 'Comptabilité',
    question: 'Quelles sont les charges et les produits du mois ?',
    motsCles: [
      'charges',
      'produits',
      'résultat',
      'mois',
      'classe 6',
      'classe 7',
    ],
    droits: ['view:accounting'],
    ecran: { libelle: 'Comptabilité', chemin: '/comptabilite' },
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.ligneEcriture.findMany({
        where: {
          ecriture: { statut: 'VALIDEE', date: moisEnCours(maintenant) },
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
          .filter((item) => item.compte.classe === 6)
          .map((item) => Number(item.debit) - Number(item.credit)),
      );
      const produits = somme(
        lignes
          .filter((item) => item.compte.classe === 7)
          .map((item) => Number(item.credit) - Number(item.debit)),
      );
      return {
        texte: `Depuis le début du mois : ${montant(produits)} de produits et ${montant(charges)} de charges (écritures validées).`,
        chiffres: [
          { libelle: 'Produits (classe 7)', valeur: montant(produits) },
          { libelle: 'Charges (classe 6)', valeur: montant(charges) },
          { libelle: 'Écart', valeur: montant(produits - charges) },
        ],
      };
    },
  },
];

export const QUESTIONS_FINANCES: Question[] = [
  ...caisse,
  ...scolarite,
  ...depenses,
  ...comptabilite,
];
