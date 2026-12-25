import type { AccessPermission } from '../../auth/access-control';
import { CHAMPS_RECETTE, recettes } from '../../common/recettes';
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
  anneeScolaireCourante,
  aucunResultat,
  aujourdhui,
  date,
  dateHeure,
  ENCAISSEMENTS,
  etapeDepense,
  inscritsEn,
  libelle,
  liste,
  MOIS,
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
} from '../assistant.outils';
import { normaliser } from '../assistant.rules';
import { phraseEncaisse, recettesEtDepenses } from './aides';
import type { Contexte, Question, Reponse } from '../assistant.types';

// Caisse et paiements, scolarité, dépenses et budget, comptabilité.

type Periode = { gte: Date; lt: Date };

// Ce que les étudiants ont payé sur une période, et ce qui leur a été rendu. Un
// report ne fait que déplacer de l'argent : il n'entre ni ne sort.
export async function mouvements({ prisma }: Contexte, periode?: Periode) {
  const paiements = await prisma.paiement.findMany({
    where: {
      ...(periode ? { datePaiement: periode } : {}),
      typePaiement: { not: 'REPORT' },
    },
    select: { ...CHAMPS_RECETTE, modePaiement: true, datePaiement: true },
  });
  const entrees = paiements.filter(
    (item) => item.typePaiement !== 'REMBOURSEMENT',
  );
  const rendus = paiements.filter(
    (item) => item.typePaiement === 'REMBOURSEMENT',
  );
  const encaisse = recettes(entrees);
  return {
    entrees,
    encaisse,
    total: somme(encaisse.map((item) => item.montant)),
    rendu: Math.abs(somme(rendus.map((item) => item.montant))),
    rendus: rendus.length,
  };
}

function reponseMouvements(
  quand: string,
  { encaisse, total, rendu, rendus }: Awaited<ReturnType<typeof mouvements>>,
): Reponse {
  const texte = phraseEncaisse(quand, encaisse);
  if (!rendu) return { texte };
  const rendre = `${montant(rendu)} ont été rendus à ${rendus > 1 ? 'des étudiants' : 'un étudiant'}`;
  const reste =
    total >= rendu ? `, il reste donc ${montant(total - rendu)}` : '';
  return { texte: `${texte} ${rendre}${reste}.` };
}

// L'argent encaissé, selon ce qu'il paie.
function pourQuoi({ encaisse }: Awaited<ReturnType<typeof mouvements>>) {
  const parType = new Map<string, number>();
  for (const item of encaisse)
    parType.set(
      item.typePaiement,
      (parType.get(item.typePaiement) ?? 0) + Number(item.montant),
    );
  return liste(
    ['Payé pour', 'Montant'],
    [...parType.entries()]
      .filter(([, total]) => total !== 0)
      .sort((a, b) => b[1] - a[1])
      .map(([type, total]) => [libelle(type), montant(total)]),
  );
}

const PAIEMENTS: AccessPermission[] = ['view:payments'];
const JOURNAL: AccessPermission[] = [
  'view:accounting',
  'view:payment-validation',
];

const caisse: Question[] = [
  {
    id: 'encaisse-aujourdhui',
    domaine: 'Paiements',
    question: "Combien a-t-on encaissé aujourd'hui ?",
    motsCles: [
      'encaissé',
      'aujourd',
      'caisse',
      'recette',
      'jour',
      'argent',
      "payé aujourd'hui",
      "reçu aujourd'hui",
      "argent aujourd'hui",
      'argent reçu',
    ],
    droits: [...PAIEMENTS, 'view:daily-summary'],
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      return reponseMouvements(
        "Aujourd'hui",
        await mouvements(contexte, aujourdhui(contexte.maintenant)),
      );
    },
  },
  {
    id: 'encaisse-7-jours',
    domaine: 'Paiements',
    question: 'Combien a-t-on encaissé ces 7 derniers jours, jour par jour ?',
    motsCles: ['encaissé', 'semaine', 'jour par jour', 'recette', '7 jours'],
    droits: PAIEMENTS,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const calcul = await mouvements(
        contexte,
        septDerniersJours(contexte.maintenant),
      );
      const parJour = new Map<string, number>();
      for (const item of calcul.entrees) {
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
    domaine: 'Paiements',
    question: 'Combien a-t-on encaissé ce mois-ci, et pour quoi ?',
    motsCles: [
      'encaissé',
      'mois',
      'type',
      'mensualité',
      'inscription',
      'recette',
      'paiement',
    ],
    droits: PAIEMENTS,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const calcul = await mouvements(
        contexte,
        moisEnCours(contexte.maintenant),
      );
      return {
        ...reponseMouvements('Depuis le début du mois', calcul),
        liste: pourQuoi(calcul),
      };
    },
  },
  {
    id: 'encaisse-par-mode',
    domaine: 'Paiements',
    question: 'Combien ce mois-ci en espèces, en mobile money… ?',
    motsCles: [
      'mode',
      'espèces',
      'mobile money',
      'virement',
      'chèque',
      'règlement',
      'paiements',
      'réglés',
    ],
    droits: PAIEMENTS,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { encaisse } = await mouvements(
        contexte,
        moisEnCours(contexte.maintenant),
      );
      const parMode = new Map<string, number>();
      for (const item of encaisse) {
        const mode = libelle(item.modePaiement ?? 'ESPECES');
        parMode.set(mode, (parMode.get(mode) ?? 0) + Number(item.montant));
      }
      return {
        texte: phraseEncaisse('Depuis le début du mois', encaisse),
        liste: liste(
          ['Payé en', 'Montant'],
          [...parMode.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([mode, total]) => [mode, montant(total)]),
        ),
      };
    },
  },
  {
    id: 'encaisse-par-agent',
    domaine: 'Paiements',
    question: 'Qui a encaissé combien ce mois-ci ?',
    motsCles: ['agent', 'caissier', 'qui', 'encaissé', 'guichet'],
    droits: ['view:payment-validation', 'view:reports'],
    ecran: '/paiements?vue=caisse',
    async repondre(contexte) {
      const { encaisse } = await mouvements(
        contexte,
        moisEnCours(contexte.maintenant),
      );
      const parAgent = new Map<string, { total: number; n: number }>();
      for (const item of encaisse) {
        const agent = item.saisiParNom ?? 'Non renseigné';
        const cumul = parAgent.get(agent) ?? { total: 0, n: 0 };
        parAgent.set(agent, {
          total: cumul.total + Number(item.montant),
          n: cumul.n + (item.retrait ? 0 : 1),
        });
      }
      return {
        texte: phraseEncaisse('Depuis le début du mois', encaisse),
        liste: liste(
          ['Encaissé par', 'Paiements', 'Montant'],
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
    domaine: 'Paiements',
    question: 'Quels sont les derniers paiements ?',
    motsCles: [
      'dernier',
      'paiement',
      'récent',
      'reçu',
      'versement',
      'enregistrés',
    ],
    droits: PAIEMENTS,
    ecran: '/paiements?vue=journal',
    async repondre({ prisma }) {
      const derniers = await prisma.paiement.findMany({
        where: { typePaiement: { in: [...ENCAISSEMENTS] } },
        include: {
          annulation: { select: { id: true } },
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
        texte: `Les ${nb(derniers.length)} derniers paiements.`,
        liste: liste(
          ['Date', 'Étudiant', 'Payé pour', 'Montant', 'Reçu', 'Encaissé par'],
          derniers.map((item) => [
            dateHeure(item.datePaiement),
            nom((item.inscription ?? item.demandeBourse)?.personne),
            libelle(item.typePaiement),
            montant(item.montant),
            item.annulation ? 'Annulé' : (item.numeroRecu ?? '—'),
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
        'Quels paiements ont été annulés ce mois-ci ?',
        'ANNULATION',
        ['annulation', 'annulé', 'erreur', 'encaissement'],
        'paiement annulé',
      ],
      [
        'remboursements-mois',
        "À qui a-t-on rendu de l'argent ce mois-ci ?",
        'REMBOURSEMENT',
        ['remboursement', 'rembourser', 'trop-perçu', 'rendu'],
        'somme rendue',
      ],
    ] as const
  ).map(([id, question, type, motsCles, mot]): Question => ({
    id,
    domaine: 'Paiements',
    question,
    motsCles: [...motsCles],
    droits: PAIEMENTS,
    ecran: '/paiements?vue=journal',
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
          ['Date', 'Étudiant', 'Montant', 'Raison', 'Par'],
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
    domaine: 'Paiements',
    question:
      'Combien de paiements les finances doivent-elles encore confirmer ?',
    motsCles: [
      'remise',
      'confirmer',
      'valider',
      'encaissement',
      'attente',
      'finances',
      'encaissements',
      'attendent',
      'confirmation',
    ],
    droits: ['view:payment-validation'],
    ecran: '/paiements/validation',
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
        texte: `${pluriel(enAttente.length, 'paiement attend', 'paiements attendent')} la confirmation des finances, pour ${montant(somme(enAttente.map((item) => item.montant)))}.`,
        liste: liste(
          ['Encaissé par', 'Paiements', 'Montant'],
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
    domaine: 'Paiements',
    question: "Quels paiements les finances n'ont-elles pas reçus ?",
    motsCles: [
      'non reçu',
      'remise',
      'manquant',
      'écart',
      'caisse',
      'encaissements',
      'déclarés',
    ],
    droits: ['view:payment-validation'],
    ecran: '/paiements/validation',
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
        texte: `${pluriel(lignes.length, 'paiement n’a pas été reçu', 'paiements n’ont pas été reçus')} par les finances, pour ${montant(somme(lignes.map((item) => item.montant)))}.`,
        liste: liste(
          ['Date', 'Étudiant', 'Montant', 'Encaissé par', 'Raison'],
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
    domaine: 'Paiements',
    question: "Qu'a payé un étudiant ?",
    motsCles: ['payé', 'étudiant', 'historique', 'versements', 'reçus'],
    droits: PAIEMENTS,
    parametre: { type: 'nom', libelle: 'Nom ou matricule de l’étudiant' },
    ecran: '/paiements?vue=journal',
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
      const paye = somme(encaisse.map((item) => item.montant));
      const reste = somme(
        lignes
          .filter((item) => item.typePaiement !== 'REPORT')
          .map((item) => item.montant),
      );
      return {
        texte: `${nom(personne)} : ${pluriel(encaisse.length, 'paiement')} pour ${montant(paye)}.${reste === paye ? '' : ` En enlevant ce qui a été annulé ou rendu : ${montant(reste)}.`}`,
        liste: liste(
          ['Date', 'Payé pour', 'Montant', 'Reçu', 'Payé en'],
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
    domaine: 'Paiements',
    question: 'Combien a-t-on encaissé en tout, et pour quoi ?',
    motsCles: [
      'total',
      'encaissé',
      'depuis',
      'début',
      'cumul',
      'type',
      'paiement',
    ],
    droits: [...PAIEMENTS, 'view:reports', 'view:dashboard-collected'],
    ecran: '/rapports?vue=activite',
    async repondre(contexte) {
      const calcul = await mouvements(contexte);
      return {
        ...reponseMouvements('Depuis le début', calcul),
        liste: pourQuoi(calcul),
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
    domaine: 'Mois à payer',
    question: 'Combien les étudiants doivent-ils encore ?',
    motsCles: ['reste', 'recouvrer', 'impayé', 'dû', 'créance', 'arriérés'],
    droits: [
      ...PAIEMENTS,
      'view:reports',
      'view:accounting',
      'view:dashboard-receivables',
    ],
    ecran: '/paiements?vue=mensualites',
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
        texte: `Les étudiants doivent encore ${montant(bourses + inscriptions + mois)}.`,
        chiffres: [
          { libelle: 'Frais des demandes de bourse', valeur: montant(bourses) },
          { libelle: "Frais d'inscription", valeur: montant(inscriptions) },
          {
            libelle: 'Scolarité (mois et autres frais)',
            valeur: montant(mois),
          },
        ],
      };
    },
  },
  {
    id: 'retards-scolarite',
    domaine: 'Mois à payer',
    question: 'Quels étudiants sont en retard de paiement ?',
    motsCles: [
      'retard',
      'échéance',
      'dépassée',
      'impayé',
      'scolarité',
      'mensualité',
      'échéances',
      'dépassées',
      'payées',
      'qui doit',
      "doit de l'argent",
      "doivent de l'argent",
      'liste des impayés',
      'pas payé',
      'pas encore payé',
      'impayés',
    ],
    droits: [...PAIEMENTS, 'view:reports'],
    etudes: true,
    ecran: '/paiements?vue=mensualites',
    async repondre(contexte) {
      const enRetard = (await contexte.situations())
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
        where: {
          id: { in: enRetard.map((item) => item.inscriptionId) },
          ...inscritsEn(contexte.etudes),
        },
        select: {
          id: true,
          filiere: true,
          niveau: true,
          personne: { select: { nom: true, prenom: true, telephone: true } },
        },
      });
      const de = new Map(personnes.map((item) => [item.id, item]));
      const retards = enRetard.filter((item) => de.has(item.inscriptionId));
      return {
        texte: `${pluriel(retards.length, 'étudiant est', 'étudiants sont')} en retard, pour ${montant(somme(retards.map((item) => item.resteEchu)))} en tout.`,
        liste: liste(
          ['Étudiant', 'Filière', 'Mois en retard', 'À payer', 'Téléphone'],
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
    domaine: 'Mois à payer',
    question: "Qui a payé un mois, et qui ne l'a pas payé ?",
    motsCles: ['mois', 'à jour', 'payé', 'mensualité', 'non payé', 'scolarité'],
    droits: [...PAIEMENTS, 'view:reports', 'view:payment-validation'],
    parametre: { type: 'mois', libelle: 'Mois de scolarité', facultatif: true },
    etudes: true,
    ecran: '/paiements?vue=mensualites',
    async repondre(contexte) {
      const calendrier = await contexte.prisma.moisScolarite.findMany({
        orderBy: { dateLimite: 'asc' },
      });
      const choisi = contexte.parametre
        ? calendrier.find((item) => item.id === contexte.parametre)
        : moisASuivre(calendrier, contexte.maintenant);
      if (!choisi)
        return {
          texte:
            'Les mois à payer ne sont pas encore choisis dans les réglages.',
        };
      const situations = new Map(
        (await contexte.situations()).map((item) => [item.inscriptionId, item]),
      );
      const inscrits = await contexte.prisma.inscription.findMany({
        where: {
          statut: { not: 'ABANDONNEE' },
          anneeScolaire: choisi.anneeScolaire,
          ...inscritsEn(contexte.etudes),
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
        texte: `${choisi.libelle} ${choisi.anneeScolaire} (date limite le ${date(choisi.dateLimite)}) : ${pluriel(compter('PAYE'), 'étudiant a', 'étudiants ont')} payé, ${enRetard.length > 1 ? `${nb(enRetard.length)} n'ont` : `${enRetard.length || 'aucun'} n'a`} pas tout payé.`,
        chiffres: [
          { libelle: 'Ont payé', valeur: nb(compter('PAYE')) },
          { libelle: 'En partie', valeur: nb(compter('PARTIEL')) },
          { libelle: 'Rien payé', valeur: nb(compter('NON_PAYE')) },
          { libelle: 'Rien à payer', valeur: nb(compter('RIEN_A_PAYER')) },
          {
            libelle: 'Reste à payer',
            valeur: montant(somme(enRetard.map((item) => item.reste))),
          },
        ],
        liste: liste(
          ['Étudiant', 'Filière', 'Mois à payer', 'Reste', 'Téléphone'],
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
    domaine: 'Mois à payer',
    question: 'Quels mois faut-il payer cette année, et avant quelle date ?',
    motsCles: [
      'calendrier',
      'mensualité',
      'date limite',
      'mois',
      'échéance',
      'mensualités',
    ],
    droits: ['view:tuition-settings', ...PAIEMENTS],
    ecran: '/finances/scolarite?vue=tarifs',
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
    domaine: 'Mois à payer',
    question:
      'Combien coûte un mois de scolarité selon le niveau et la filière ?',
    motsCles: ['tarif', 'prix', 'mensualité', 'coût', 'niveau', 'filière'],
    droits: ['view:tuition-settings', ...PAIEMENTS],
    ecran: '/finances/scolarite?vue=tarifs',
    async repondre({ prisma }) {
      const tarifs = await prisma.tarifScolarite.findMany({
        include: { filiere: { select: { nom: true } } },
        orderBy: [{ niveau: 'asc' }],
      });
      return {
        texte: `${pluriel(tarifs.length, 'prix', 'prix')} pour un mois. « Toutes » : le même prix pour toutes les filières du niveau.`,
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
    domaine: 'Mois à payer',
    question: 'Quels autres frais demande-t-on cette année (polo, badge…) ?',
    motsCles: [
      'frais annexe',
      'polo',
      'badge',
      'sortie',
      'tenue',
      'annexes',
      'demandés',
    ],
    droits: ['view:tuition-settings', ...PAIEMENTS],
    ecran: '/finances/scolarite?vue=annexes',
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      const frais = await contexte.prisma.fraisAnnexe.findMany({
        where: { actif: true, ...(annee ? { anneeScolaire: annee } : {}) },
        include: { filiere: { select: { nom: true } } },
        orderBy: { nom: 'asc' },
      });
      return {
        texte: `${pluriel(frais.length, 'autre frais demandé', 'autres frais demandés')}${annee ? ` en ${annee}` : ''}.`,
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
    domaine: 'Mois à payer',
    question: 'Quels arrangements de paiement ont été accordés ?',
    motsCles: [
      'exception',
      'exonération',
      'faveur',
      'remise',
      'geste',
      'exceptions',
      'scolarité',
      'accordées',
    ],
    droits: ['view:tuition-adjustments'],
    ecran: '/academique/etudiants',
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
        texte: `${pluriel(exceptions.length, 'arrangement accordé', 'arrangements accordés')}.`,
        liste: liste(
          [
            'Étudiant',
            'Sur',
            'Arrangement',
            'Montant avant',
            'Raison',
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
    domaine: 'Mois à payer',
    question:
      'Quels étudiants ont une réduction ou des dates de paiement à eux ?',
    motsCles: [
      'réduction',
      'individuelle',
      'personnalisé',
      'échéancier',
      'faveur',
    ],
    droits: ['view:tuition-adjustments'],
    ecran: '/academique/etudiants',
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
        orderBy: [
          { personne: { nom: 'asc' } },
          { personne: { prenom: 'asc' } },
        ],
      });
      return {
        texte: `${pluriel(inscriptions.length, 'étudiant a', 'étudiants ont')} une réduction ou un prix changé à la main.`,
        liste: liste(
          ['Étudiant', 'Année', 'Réduction', 'Mois changés à la main'],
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
    domaine: 'Mois à payer',
    question:
      "Combien d'étudiants paient le prix ordinaire, et combien ont une bourse ou une réduction ?",
    motsCles: [
      'régime',
      'bourse',
      'tarif normal',
      'boursier',
      'payant',
      'scolarité',
    ],
    droits: [...PAIEMENTS, 'view:tuition-adjustments', 'view:tuition-settings'],
    ecran: '/academique/etudiants',
    async repondre(contexte) {
      const situations = await contexte.situations();
      return reponseRepartition(
        `${pluriel(situations.length, 'étudiant')} avec des mois à payer.`,
        'Prix',
        situations.map((item) => item.regime.split(' · ')[0]),
      );
    },
  },
  {
    id: 'situation-etudiant',
    domaine: 'Mois à payer',
    question: 'Combien doit encore un étudiant ?',
    motsCles: ['doit', 'reste', 'étudiant', 'situation', 'solde', 'dette'],
    droits: [...PAIEMENTS, 'view:tuition-adjustments'],
    parametre: { type: 'nom', libelle: 'Nom ou matricule de l’étudiant' },
    ecran: '/paiements?vue=mensualites',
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
        liste: liste(['Année', 'Pour', 'Date limite', 'Reste'], lignes),
      };
    },
  },
  {
    id: 'mois-paye-etudiant',
    domaine: 'Mois à payer',
    question: 'Un étudiant a-t-il payé son mois ?',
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
    ecran: '/paiements?vue=mensualites',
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
          texte: `${nom(personne)} n’a encore aucun mois à payer.`,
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
            texte: `${nom(personne)} n’a pas de mois « ${libelleMois} » à payer.`,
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
            libelle: 'Reste sur les mois',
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
    domaine: 'Mois à payer',
    question: "Garde-t-on le bulletin d'un étudiant qui n'a pas tout payé ?",
    motsCles: [
      'bulletin',
      'retenu',
      'blocage',
      'impayé',
      'relevé',
      'bulletins',
      'retenus',
      'quand',
      'scolarité',
      'soldée',
    ],
    droits: [
      'view:academics',
      'view:deliberations',
      ...PAIEMENTS,
      'view:tuition-settings',
    ],
    ecran: '/academique/structure?vue=regles',
    async repondre({ prisma }) {
      const parametres = await prisma.parametresAcademiques.findUnique({
        where: { id: 'academique' },
      });
      return parametres?.blocageImpayes
        ? {
            texte:
              'Oui : le bulletin attend tant qu’il reste à payer l’inscription ou un mois déjà passé.',
          }
        : {
            texte: 'Non : le bulletin est donné même s’il reste à payer.',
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
    domaine: 'Dépenses',
    question: 'Combien de dépenses attendent un accord ?',
    motsCles: [
      'dépense',
      'valider',
      'validation',
      'attente',
      'état de besoin',
      'soumise',
    ],
    droits: ['view:expense-approval', 'view:expense-final-approval'],
    ecran: '/depenses/validation',
    async repondre({ prisma }) {
      const lignes = await prisma.depense.findMany({
        where: { statut: { in: ['SOUMISE', 'VALIDATION_FINALE'] } },
        orderBy: { dateSoumission: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'dépense attend', 'dépenses attendent')} un accord, pour ${montant(somme(lignes.map((item) => item.montant)))}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Montant', 'Étape', 'Demandé par', 'Envoyée le'],
          lignes.map((item) => [
            item.numero,
            item.objet,
            montant(item.montant),
            etapeDepense(item.statut),
            item.initiateurNom,
            date(item.dateSoumission),
          ]),
        ),
      };
    },
  },
  {
    id: 'depenses-par-statut',
    domaine: 'Dépenses',
    question: 'Où en sont les demandes de dépense ?',
    motsCles: [
      'dépense',
      'statut',
      'étape',
      'circuit',
      'état de besoin',
      'dépenses',
    ],
    droits: LECTEURS_DEPENSES,
    ecran: '/etats-de-besoin',
    async repondre(contexte) {
      const lignes = await contexte.prisma.depense.findMany({
        where: portee(contexte),
        select: { statut: true },
      });
      return reponseRepartition(
        `${pluriel(lignes.length, 'dépense')}${voitTout(contexte.acteur) ? '' : ' que vous avez demandées'}, par étape.`,
        'Étape',
        lignes.map((item) => etapeDepense(item.statut)),
      );
    },
  },
  {
    id: 'mes-etats-de-besoin',
    domaine: 'Dépenses',
    question: 'Où en sont mes demandes de dépense ?',
    motsCles: ['mes', 'état de besoin', 'demande', 'dépense', 'suivi', 'états'],
    droits: LECTEURS_DEPENSES,
    ecran: '/etats-de-besoin',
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
            etapeDepense(item.statut),
            date(item.dateCreation),
          ]),
        ),
      };
    },
  },
  {
    id: 'depenses-non-payees',
    domaine: 'Dépenses',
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
    ecran: '/depenses/execution',
    async repondre({ suivi, maintenant }) {
      const jour = jourLocal(maintenant);
      const { depensesNonPayees } = await suivi.journal({
        debut: jour,
        fin: jour,
      });
      return {
        texte: `${pluriel(depensesNonPayees.nombre, 'dépense n’est', 'dépenses ne sont')} pas encore payée${depensesNonPayees.nombre > 1 ? 's' : ''}, pour ${montant(depensesNonPayees.montant)} restant à payer.`,
        chiffres: [
          {
            libelle: 'Attendent un accord',
            valeur: nb(depensesNonPayees.aValider),
          },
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
            etapeDepense(item.statut),
            montant(item.reste),
            item.demandeParNom,
          ]),
        ),
      };
    },
  },
  {
    id: 'decaissements-mois',
    domaine: 'Dépenses',
    question: 'Combien a-t-on payé pour les dépenses ce mois-ci ?',
    motsCles: ['décaissement', 'décaissé', 'payé', 'dépense', 'mois', 'sortie'],
    droits: [
      'view:expense-payment',
      'view:finance-settings',
      'view:accounting',
    ],
    ecran: '/depenses/execution',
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
        texte: `${montant(somme(lignes.map((item) => item.montant)))} payés depuis le début du mois (${pluriel(lignes.length, 'paiement')}).`,
        chiffres: [...parMode.entries()].map(([mode, total]) => ({
          libelle: mode,
          valeur: montant(total),
        })),
        liste: liste(
          ['Date', 'Dépense', 'Montant', 'Payé en', 'Payé par'],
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
    domaine: 'Dépenses',
    question: 'Combien reste-t-il pour chaque catégorie du budget ?',
    motsCles: [
      'budget',
      'disponible',
      'consommé',
      'ligne',
      'catégorie',
      'reste',
    ],
    droits: CONTROLEURS_DEPENSES,
    ecran: '/budget',
    async repondre(contexte) {
      const exercice = await exerciceOuvert(contexte);
      if (!exercice) return { texte: 'Aucune année de budget n’est ouverte.' };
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
        texte: `Budget ${exercice.libelle} : il reste ${montant(budget - consomme)} sur ${montant(budget)}.`,
        liste: liste(
          [
            'Catégorie',
            'Prévu',
            'Attend un accord',
            'Accepté',
            'Payé',
            'Reste',
          ],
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
    domaine: 'Dépenses',
    question: 'Pour quoi dépense-t-on le plus cette année ?',
    motsCles: [
      'dépense',
      'catégorie',
      'poste',
      'plus',
      'répartition',
      'catégories',
      'budgétaire',
    ],
    droits: CONTROLEURS_DEPENSES,
    ecran: '/budget',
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
        texte: `${montant(total)} de dépenses acceptées${exercice ? ` en ${exercice.libelle}` : ''}.`,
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
    domaine: 'Dépenses',
    question: 'Chez quels fournisseurs dépense-t-on le plus ?',
    motsCles: [
      'fournisseur',
      'principal',
      'achat',
      'prestataire',
      'principaux',
    ],
    droits: [
      'view:expense-payment',
      'view:finance-settings',
      'view:expense-final-approval',
    ],
    ecran: '/finances/parametres?vue=fournisseurs',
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
        texte: `${pluriel(parFournisseur.size, 'fournisseur a', 'fournisseurs ont')} des dépenses acceptées.`,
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
    domaine: 'Dépenses',
    question: 'Quelles dépenses ont été refusées, et pourquoi ?',
    motsCles: ['rejetée', 'refus', 'dépense', 'motif', 'rejet', 'rejetées'],
    droits: LECTEURS_DEPENSES,
    ecran: '/etats-de-besoin',
    async repondre(contexte) {
      const lignes = await contexte.prisma.depense.findMany({
        where: { statut: 'REJETEE', ...portee(contexte) },
        orderBy: { dateCreation: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'dépense refusée', 'dépenses refusées')}${voitTout(contexte.acteur) ? '' : ' parmi les vôtres'}.`,
        liste: liste(
          ['Numéro', 'Objet', 'Montant', 'Demandé par', 'Raison'],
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
    domaine: 'Dépenses',
    question:
      'À partir de quelle somme une dépense demande-t-elle deux accords ?',
    motsCles: [
      'seuil',
      'double validation',
      'règle',
      'montant',
      'budget bloquant',
      'validations',
    ],
    droits: CONTROLEURS_DEPENSES,
    ecran: '/finances/parametres?vue=regles',
    async repondre({ prisma }) {
      const parametres = await prisma.parametresFinance.findUnique({
        where: { id: 'finance' },
      });
      // Valeurs par défaut du schéma tant que rien n'a été enregistré.
      const seuil = Number(parametres?.seuilDoubleValidation ?? 500000);
      const bloquant = parametres?.budgetBloquant ?? true;
      const separation = parametres?.separationPaiement ?? true;
      return {
        texte: `Une dépense d'au moins ${montant(seuil)} demande deux accords.`,
        chiffres: [
          { libelle: 'Deux accords à partir de', valeur: montant(seuil) },
          {
            libelle: 'On ne peut pas dépasser le budget',
            valeur: bloquant ? 'Oui' : 'Non',
          },
          {
            libelle: 'Qui donne son accord ne paie pas',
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
    question: "Quel argent est entré et sorti aujourd'hui ?",
    motsCles: ['journal', 'entrées', 'sorties', 'solde', 'aujourd', 'argent'],
    droits: JOURNAL,
    ecran: '/journal',
    async repondre({ suivi, maintenant }) {
      const jour = jourLocal(maintenant);
      const journal = await suivi.journal({ debut: jour, fin: jour });
      return {
        texte: `Aujourd'hui : ${montant(journal.totalEntrees)} d'entrées et ${montant(journal.totalSorties)} de sorties.`,
        chiffres: [
          { libelle: 'Entrées', valeur: montant(journal.totalEntrees) },
          { libelle: 'Sorties', valeur: montant(journal.totalSorties) },
          { libelle: 'Reste du jour', valeur: montant(journal.solde) },
          {
            libelle: 'Argent en fin de journée',
            valeur:
              journal.soldeFin === null
                ? 'Argent de départ pas encore noté'
                : montant(journal.soldeFin),
          },
          {
            libelle: 'Paiements à confirmer',
            valeur: montant(journal.aConfirmer),
          },
        ],
        liste: liste(
          ['Entrée ou sortie', 'Pour', 'Montant'],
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
    ecran: '/journal',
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
            "On ne sait pas encore combien il y avait dans la caisse au départ : notez-le d'abord.",
        };
      return {
        texte: `Il doit y avoir ${montant(journal.soldeFin)} en espèces dans la caisse ce soir.`,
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
    question: "Combien d'écritures sont à valider ?",
    motsCles: [
      'écriture',
      'brouillon',
      'valider',
      'comptable',
      'manuelle',
      'comptables',
      'attendent',
      'être',
      'validées',
    ],
    droits: ['view:accounting'],
    ecran: '/comptabilite?vue=journal&etat=a-valider',
    async repondre({ prisma }) {
      const lignes = await prisma.ecritureComptable.findMany({
        where: { statut: 'BROUILLON' },
        orderBy: { date: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'écriture est', 'écritures sont')} à valider.`,
        liste: liste(
          ['Numéro', 'Date', 'Journal', 'Libellé', 'Écrite par'],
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
    ecran: '/comptabilite?vue=journal',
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
    question: 'Combien y a-t-il en caisse, en banque et en mobile money ?',
    motsCles: [
      'trésorerie',
      'banque',
      'caisse',
      'solde',
      'compte',
      'classe 5',
      'comptable',
      'comptes',
    ],
    droits: ['view:accounting'],
    ecran: '/comptabilite?vue=comptes',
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
        texte: `${montant(somme([...de.values()]))} en tout, d'après les écritures validées.`,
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
    question: 'Quelles sont les dépenses et les recettes du mois ?',
    motsCles: [
      'charges',
      'produits',
      'résultat',
      'mois',
      'classe 6',
      'classe 7',
    ],
    droits: ['view:accounting'],
    periode: true,
    ecran: '/comptabilite?vue=etats',
    repondre: (contexte) => recettesEtDepenses(contexte, 'mois'),
  },
];

export const QUESTIONS_FINANCES: Question[] = [
  ...caisse,
  ...scolarite,
  ...depenses,
  ...comptabilite,
];
