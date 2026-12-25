import { anneeDesEtudiants } from '../../common/annee-etudiants';
import {
  DEMANDE_INCOMPLETE,
  inscriptionIncomplete,
  PIECE_MANQUANTE,
} from '../../common/pieces';
import {
  aucunResultat,
  anneeScolaireCourante,
  date,
  libelle,
  liste,
  moisEnCours,
  nb,
  nom,
  nomClasse,
  personnesTrouvees,
  pluriel,
  plusieursResultats,
  pourcent,
  reponseRepartition,
  reponseSansNom,
  septDerniersJours,
  septProchainsJours,
  aujourdhui,
} from '../assistant.outils';
import type { Question } from '../assistant.types';

// Prospects, lycéens du formulaire public, demandes de bourse et inscriptions.

const ACTIFS = {
  statutRelance: { in: ['A_RELANCER' as const, 'RELANCE' as const] },
};
const EN_COURS = [
  'EN_ATTENTE',
  'ENTRETIEN_PROGRAMME',
  'EN_DELIBERATION',
] as const;

const prospects: Question[] = [
  {
    id: 'prospects-actifs',
    domaine: 'Candidats',
    question: 'Combien de personnes intéressées faut-il encore rappeler ?',
    motsCles: ['prospect', 'suivre', 'actifs', 'relance', 'prospects'],
    droits: ['view:prospects', 'view:dashboard-prospects'],
    ecran: '/prospects',
    async repondre({ prisma }) {
      const [aRelancer, relances, total] = await Promise.all([
        prisma.prospect.count({ where: { statutRelance: 'A_RELANCER' } }),
        prisma.prospect.count({ where: { statutRelance: 'RELANCE' } }),
        prisma.prospect.count(),
      ]);
      return {
        texte: `${pluriel(aRelancer + relances, 'personne intéressée est', 'personnes intéressées sont')} encore à suivre, sur ${nb(total)}.`,
        chiffres: [
          { libelle: 'À rappeler', valeur: nb(aRelancer) },
          { libelle: 'On attend leur réponse', valeur: nb(relances) },
          { libelle: 'En tout', valeur: nb(total) },
        ],
      };
    },
  },
  {
    id: 'prospects-par-statut',
    domaine: 'Candidats',
    question:
      'Où en sont les personnes intéressées : à rappeler, en attente, inscrites ?',
    motsCles: [
      'prospect',
      'statut',
      'répartition',
      'converti',
      'abandonné',
      'répartissent',
      'prospects',
      'relance',
    ],
    droits: ['view:prospects'],
    ecran: '/prospects',
    async repondre({ prisma }) {
      const tous = await prisma.prospect.findMany({
        select: { statutRelance: true },
      });
      return reponseRepartition(
        `Où en ${tous.length > 1 ? 'sont' : 'est'} ${pluriel(tous.length, 'personne intéressée')}.`,
        'Où on en est',
        tous.map((item) => libelle(item.statutRelance)),
      );
    },
  },
  {
    id: 'prospects-relances-dues',
    domaine: 'Candidats',
    question: "Qui faut-il rappeler aujourd'hui ?",
    motsCles: [
      'prospect',
      'relancer',
      'aujourd',
      'rappeler',
      'prochaine relance',
      'prospects',
    ],
    droits: ['view:prospects', 'view:dashboard-followups'],
    ecran: '/prospects',
    async repondre({ prisma, maintenant }) {
      const { lt } = aujourdhui(maintenant);
      const actifs = await prisma.prospect.findMany({
        where: ACTIFS,
        include: {
          personne: { select: { nom: true, prenom: true, telephone: true } },
          relances: { orderBy: [{ date: 'desc' }, { id: 'desc' }], take: 1 },
        },
      });
      const dus = actifs
        .filter((item) => {
          const prochaine = item.relances[0]?.dateProchaineRelance;
          return prochaine && prochaine < lt;
        })
        .sort(
          (premier, second) =>
            premier.relances[0].dateProchaineRelance!.getTime() -
            second.relances[0].dateProchaineRelance!.getTime(),
        );
      const sansDate = actifs.filter(
        (item) => !item.relances[0]?.dateProchaineRelance,
      ).length;
      return {
        texte: `${pluriel(dus.length, 'personne est', 'personnes sont')} à rappeler aujourd'hui.`,
        chiffres: [
          { libelle: 'À rappeler aujourd’hui', valeur: nb(dus.length) },
          {
            libelle: 'À suivre, sans date de rappel',
            valeur: nb(sansDate),
          },
        ],
        liste: liste(
          ['Nom', 'Téléphone', 'À rappeler le', 'Filière souhaitée'],
          dus.map((item) => [
            nom(item.personne),
            item.personne.telephone ?? '—',
            date(item.relances[0].dateProchaineRelance),
            item.filiereSouhaitee ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'prospects-convertis',
    domaine: 'Candidats',
    question: 'Combien de personnes intéressées se sont inscrites ?',
    motsCles: [
      'prospect',
      'converti',
      'conversion',
      'taux',
      'prospects',
      'convertis',
    ],
    droits: ['view:prospects'],
    ecran: '/prospects',
    async repondre({ prisma }) {
      const [convertis, total] = await Promise.all([
        prisma.prospect.count({ where: { statutRelance: 'CONVERTI' } }),
        prisma.prospect.count(),
      ]);
      return {
        texte: convertis
          ? `Sur ${pluriel(total, 'personne intéressée')}, ${nb(convertis)} ${convertis > 1 ? "s'inscrivent" : "s'inscrit"} (${pourcent(convertis, total)}).`
          : "Aucune personne intéressée ne s'est encore inscrite.",
        chiffres: [
          { libelle: 'S’inscrivent', valeur: nb(convertis) },
          { libelle: 'Part', valeur: pourcent(convertis, total) },
        ],
      };
    },
  },
  {
    id: 'prospects-abandonnes',
    domaine: 'Candidats',
    question: 'Combien de personnes intéressées ne veulent plus venir ?',
    motsCles: ['prospect', 'abandon', 'abandonné', 'perdu', 'prospects'],
    droits: ['view:prospects'],
    ecran: '/prospects',
    async repondre({ prisma }) {
      const [abandons, total] = await Promise.all([
        prisma.prospect.count({ where: { statutRelance: 'ABANDONNE' } }),
        prisma.prospect.count(),
      ]);
      return {
        texte: abandons
          ? `Sur ${pluriel(total, 'personne intéressée')}, ${nb(abandons)} ne ${abandons > 1 ? 'veulent' : 'veut'} plus venir (${pourcent(abandons, total)}).`
          : "Aucune personne intéressée n'a dit qu'elle ne viendra pas.",
        chiffres: [{ libelle: 'Ne veulent plus venir', valeur: nb(abandons) }],
      };
    },
  },
  {
    id: 'prospects-sources',
    domaine: 'Candidats',
    question: "Comment les personnes intéressées ont-elles connu l'IPAIM ?",
    motsCles: [
      'prospect',
      'source',
      'connu',
      'canal',
      'publicité',
      'communication',
      'prospects',
    ],
    droits: ['view:prospects'],
    ecran: '/prospects',
    async repondre({ prisma }) {
      const tous = await prisma.prospect.findMany({
        select: { sourceConnaissance: true },
      });
      return reponseRepartition(
        `Comment ${pluriel(tous.length, 'personne intéressée a', 'personnes intéressées ont')} connu l'école.`,
        'Par',
        tous.map((item) => item.sourceConnaissance),
      );
    },
  },
  {
    id: 'prospects-filieres',
    domaine: 'Candidats',
    question: 'Quelles filières intéressent le plus les gens ?',
    motsCles: ['prospect', 'filière', 'souhaitée', 'intérêt', 'prospects'],
    droits: ['view:prospects'],
    ecran: '/prospects',
    async repondre({ prisma }) {
      const tous = await prisma.prospect.findMany({
        select: { filiereSouhaitee: true },
      });
      return reponseRepartition(
        `Filière souhaitée par ${pluriel(tous.length, 'personne intéressée')}.`,
        'Filière',
        tous.map((item) => item.filiereSouhaitee),
      );
    },
  },
  {
    id: 'prospects-nouveaux-mois',
    domaine: 'Candidats',
    question: 'Combien de nouvelles personnes intéressées ce mois-ci ?',
    motsCles: [
      'prospect',
      'nouveau',
      'mois',
      'enregistré',
      'nouveaux',
      'prospects',
    ],
    droits: ['view:prospects'],
    ecran: '/prospects',
    async repondre({ prisma, maintenant }) {
      const periode = moisEnCours(maintenant);
      const nouveaux = await prisma.prospect.findMany({
        where: { personne: { dateEnregistrement: periode } },
        include: {
          personne: {
            select: { nom: true, prenom: true, dateEnregistrement: true },
          },
        },
        orderBy: { personne: { dateEnregistrement: 'desc' } },
      });
      return {
        texte: `${pluriel(nouveaux.length, 'nouvelle personne intéressée', 'nouvelles personnes intéressées')} depuis le début du mois.`,
        liste: liste(
          ['Nom', 'Notée le', 'Filière souhaitée', 'Où on en est'],
          nouveaux.map((item) => [
            nom(item.personne),
            date(item.personne.dateEnregistrement),
            item.filiereSouhaitee ?? '—',
            libelle(item.statutRelance),
          ]),
        ),
      };
    },
  },
  {
    id: 'relances-semaine',
    domaine: 'Candidats',
    question:
      "Combien d'appels aux personnes intéressées ces 7 derniers jours ?",
    motsCles: [
      'relance',
      'prospect',
      'semaine',
      'appels',
      'suivi',
      'relances',
      'prospects',
    ],
    droits: ['view:prospects'],
    ecran: '/prospects',
    async repondre({ prisma, maintenant }) {
      const relances = await prisma.prospectRelance.findMany({
        where: { date: septDerniersJours(maintenant) },
        select: { utilisateurNom: true },
      });
      return reponseRepartition(
        `${pluriel(relances.length, 'appel noté', 'appels notés')} ces 7 derniers jours.`,
        'Fait par',
        relances.map((item) => item.utilisateurNom),
      );
    },
  },
];

const futurs: Question[] = [
  {
    id: 'futurs-total',
    domaine: 'Candidats',
    question: 'Combien de lycéens ont laissé leur nom sur le site ?',
    motsCles: [
      'futur',
      'lycéen',
      'formulaire',
      'enregistrement',
      'public',
      'signalés',
    ],
    droits: ['view:prospects'],
    ecran: '/futurs-etudiants',
    async repondre({ prisma }) {
      const [total, contactes] = await Promise.all([
        prisma.futurEtudiant.count(),
        prisma.futurEtudiant.count({ where: { contacte: true } }),
      ]);
      return {
        texte: `${pluriel(total, 'lycéen a laissé son nom', 'lycéens ont laissé leur nom')} sur le site ; ${nb(contactes)} déjà appelé${contactes > 1 ? 's' : ''}.`,
        chiffres: [
          { libelle: 'Ont laissé leur nom', valeur: nb(total) },
          { libelle: 'Déjà appelés', valeur: nb(contactes) },
          { libelle: 'À appeler', valeur: nb(total - contactes) },
        ],
      };
    },
  },
  {
    id: 'futurs-a-contacter',
    domaine: 'Candidats',
    question: 'Quels lycéens du site reste-t-il à appeler ?',
    motsCles: [
      'futur',
      'lycéen',
      'contacter',
      'appeler',
      'futurs',
      'étudiants',
      'restent',
    ],
    droits: ['view:prospects'],
    ecran: '/futurs-etudiants',
    async repondre({ prisma }) {
      const restants = await prisma.futurEtudiant.findMany({
        where: { contacte: false },
        orderBy: { dateEnregistrement: 'asc' },
      });
      return {
        texte: `${pluriel(restants.length, 'lycéen reste', 'lycéens restent')} à appeler, du plus ancien au plus récent.`,
        liste: liste(
          [
            'Nom',
            'Lycée',
            'Filière souhaitée',
            'Téléphone du parent',
            'Noté le',
          ],
          restants.map((item) => [
            nom(item),
            item.ecole,
            item.filiereSouhaitee,
            item.tuteurTelephone,
            date(item.dateEnregistrement),
          ]),
        ),
      };
    },
  },
  {
    id: 'futurs-filieres',
    domaine: 'Candidats',
    question: 'Quelles filières les lycéens du site veulent-ils ?',
    motsCles: [
      'futur',
      'lycéen',
      'filière',
      'souhaitée',
      'futurs',
      'étudiants',
      'souhaitent',
    ],
    droits: ['view:prospects'],
    ecran: '/futurs-etudiants',
    async repondre({ prisma }) {
      const tous = await prisma.futurEtudiant.findMany({
        select: { filiereSouhaitee: true },
      });
      return reponseRepartition(
        `Filière souhaitée par ${pluriel(tous.length, 'lycéen')}.`,
        'Filière',
        tous.map((item) => item.filiereSouhaitee),
      );
    },
  },
  {
    id: 'futurs-ecoles',
    domaine: 'Candidats',
    question: 'De quels lycées viennent les lycéens du site ?',
    motsCles: [
      'futur',
      'lycée',
      'école',
      'établissement',
      'origine',
      'futurs',
      'étudiants',
    ],
    droits: ['view:prospects'],
    ecran: '/futurs-etudiants',
    async repondre({ prisma }) {
      const tous = await prisma.futurEtudiant.findMany({
        select: { ecole: true },
      });
      return reponseRepartition(
        `Lycée de ${pluriel(tous.length, 'lycéen')} du site.`,
        'Lycée',
        tous.map((item) => item.ecole),
      );
    },
  },
  {
    id: 'futurs-series',
    domaine: 'Candidats',
    question: 'Dans quelles séries sont les lycéens du site ?',
    motsCles: [
      'futur',
      'série',
      'bac',
      'classe',
      'terminale',
      'futurs',
      'étudiants',
    ],
    droits: ['view:prospects'],
    ecran: '/futurs-etudiants',
    async repondre({ prisma }) {
      const tous = await prisma.futurEtudiant.findMany({
        select: { serie: true },
      });
      return reponseRepartition(
        `Série de ${pluriel(tous.length, 'lycéen')} du site.`,
        'Série',
        tous.map((item) => item.serie),
      );
    },
  },
];

const bourses: Question[] = [
  {
    id: 'demandes-total',
    domaine: 'Bourses',
    question: 'Combien de demandes de bourse ont été déposées ?',
    motsCles: ['demande', 'bourse', 'déposée', 'total', 'candidature'],
    droits: ['view:scholarships', 'view:dashboard-applications'],
    ecran: '/demandes',
    async repondre({ prisma }) {
      const tous = await prisma.demandeBourse.findMany({
        select: { statut: true },
      });
      return reponseRepartition(
        `${pluriel(tous.length, 'demande de bourse a', 'demandes de bourse ont')} été déposée${tous.length > 1 ? 's' : ''}.`,
        'Où on en est',
        tous.map((item) => libelle(item.statut)),
      );
    },
  },
  {
    id: 'demandes-en-cours',
    domaine: 'Bourses',
    question: 'Combien de demandes de bourse attendent une décision ?',
    motsCles: [
      'demande',
      'bourse',
      'en cours',
      'attente',
      'délibération',
      'examen',
    ],
    droits: ['view:scholarships', 'view:dashboard-applications-open'],
    ecran: '/demandes',
    async repondre({ prisma }) {
      const comptes = await Promise.all(
        EN_COURS.map((statut) =>
          prisma.demandeBourse.count({ where: { statut } }),
        ),
      );
      const total = comptes.reduce((somme, n) => somme + n, 0);
      return {
        texte: `${pluriel(total, 'demande attend', 'demandes attendent')} une décision.`,
        chiffres: EN_COURS.map((statut, index) => ({
          libelle: libelle(statut),
          valeur: nb(comptes[index]),
        })),
      };
    },
  },
  {
    id: 'entretiens-a-venir',
    domaine: 'Bourses',
    question:
      'Quels entretiens de bourse sont prévus dans les 7 prochains jours ?',
    motsCles: ['entretien', 'bourse', 'prévu', 'semaine', 'programmé'],
    droits: ['view:scholarships', 'view:dashboard-interviews'],
    ecran: '/demandes',
    async repondre({ prisma, maintenant }) {
      const demandes = await prisma.demandeBourse.findMany({
        where: {
          statut: 'ENTRETIEN_PROGRAMME',
          dateEntretien: septProchainsJours(maintenant),
        },
        include: {
          personne: { select: { nom: true, prenom: true, telephone: true } },
        },
        orderBy: { dateEntretien: 'asc' },
      });
      return {
        texte: `${pluriel(demandes.length, 'entretien est prévu', 'entretiens sont prévus')} d'ici 7 jours.`,
        liste: liste(
          ['Candidat', 'Date', 'Filière', 'Équipe', 'Téléphone'],
          demandes.map((item) => [
            nom(item.personne),
            date(item.dateEntretien),
            item.filiereSouhaitee,
            item.equipeEntretien ?? '—',
            item.personne.telephone ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'bourses-acceptees-par-type',
    domaine: 'Bourses',
    question: 'Combien de bourses ont été accordées, par type de bourse ?',
    motsCles: ['bourse', 'acceptée', 'accordée', 'type', 'boursier'],
    droits: ['view:scholarships', 'view:dashboard-scholarship-types'],
    ecran: '/demandes',
    async repondre({ prisma }) {
      const acceptees = await prisma.demandeBourse.findMany({
        where: { statut: 'ACCEPTEE' },
        select: { typeBourse: { select: { nom: true } } },
      });
      return reponseRepartition(
        `${pluriel(acceptees.length, 'demande acceptée', 'demandes acceptées')}, par type de bourse.`,
        'Type de bourse',
        acceptees.map((item) => item.typeBourse?.nom),
        'Type non choisi',
      );
    },
  },
  {
    id: 'acceptes-non-inscrits',
    domaine: 'Bourses',
    question: 'Quels boursiers acceptés ne sont pas encore inscrits ?',
    motsCles: [
      'bourse',
      'acceptée',
      'non inscrit',
      'admis',
      'inscription',
      'attente',
    ],
    droits: ['view:scholarships'],
    ecran: '/demandes',
    async repondre({ prisma }) {
      const demandes = await prisma.demandeBourse.findMany({
        where: { statut: 'ACCEPTEE', inscriptions: { none: {} } },
        include: {
          personne: { select: { nom: true, prenom: true, telephone: true } },
          typeBourse: { select: { nom: true } },
        },
        orderBy: { dateDecision: 'asc' },
      });
      return {
        texte: `${pluriel(demandes.length, 'boursier accepté n’est', 'boursiers acceptés ne sont')} pas encore inscrit${demandes.length > 1 ? 's' : ''}.`,
        liste: liste(
          [
            'Boursier',
            'Niveau',
            'Filière',
            'Type de bourse',
            'Décision le',
            'Téléphone',
          ],
          demandes.map((item) => [
            nom(item.personne),
            libelle(item.niveauDemande),
            item.filiereSouhaitee,
            item.typeBourse?.nom ?? '—',
            date(item.dateDecision),
            item.personne.telephone ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'demandes-par-niveau',
    domaine: 'Bourses',
    question:
      'Combien de demandes de bourse en première et en deuxième année ?',
    motsCles: ['demande', 'bourse', 'niveau', 'première', 'deuxième', 'année'],
    droits: ['view:scholarships'],
    ecran: '/demandes',
    async repondre({ prisma }) {
      const tous = await prisma.demandeBourse.findMany({
        select: { niveauDemande: true },
      });
      return reponseRepartition(
        `${pluriel(tous.length, 'demande de bourse')}, par niveau demandé.`,
        'Niveau',
        tous.map((item) => libelle(item.niveauDemande)),
      );
    },
  },
  {
    id: 'demandes-par-filiere',
    domaine: 'Bourses',
    question:
      'Quelles filières sont les plus demandées par les candidats à la bourse ?',
    motsCles: [
      'demande',
      'bourse',
      'filière',
      'souhaitée',
      'demandée',
      'boursiers',
    ],
    droits: ['view:scholarships'],
    ecran: '/demandes',
    async repondre({ prisma }) {
      const tous = await prisma.demandeBourse.findMany({
        select: { filiereSouhaitee: true },
      });
      return reponseRepartition(
        `Filière souhaitée dans ${pluriel(tous.length, 'demande')} de bourse.`,
        'Filière',
        tous.map((item) => item.filiereSouhaitee),
      );
    },
  },
  {
    id: 'demandes-par-ecole',
    domaine: 'Bourses',
    question: 'De quelles écoles viennent les candidats à la bourse ?',
    motsCles: ['demande', 'bourse', 'école', 'origine', 'lycée', 'boursiers'],
    droits: ['view:scholarships'],
    ecran: '/demandes',
    async repondre({ prisma }) {
      const tous = await prisma.demandeBourse.findMany({
        select: { ecoleOrigine: true },
      });
      return reponseRepartition(
        `École d'origine dans ${pluriel(tous.length, 'demande')} de bourse.`,
        'École',
        tous.map((item) => item.ecoleOrigine),
      );
    },
  },
  {
    id: 'taux-acceptation-bourses',
    domaine: 'Bourses',
    question: 'Quelle part des demandes de bourse est acceptée ?',
    motsCles: ['taux', 'acceptation', 'bourse', 'refus', 'décision'],
    droits: ['view:scholarships'],
    ecran: '/demandes',
    async repondre({ prisma }) {
      const [acceptees, refusees] = await Promise.all([
        prisma.demandeBourse.count({ where: { statut: 'ACCEPTEE' } }),
        prisma.demandeBourse.count({ where: { statut: 'REFUSEE' } }),
      ]);
      const decidees = acceptees + refusees;
      return {
        texte: `Sur ${pluriel(decidees, 'demande qui a eu sa réponse', 'demandes qui ont eu leur réponse')}, ${pourcent(acceptees, decidees)} ont été acceptées.`,
        chiffres: [
          { libelle: 'Acceptées', valeur: nb(acceptees) },
          { libelle: 'Refusées', valeur: nb(refusees) },
          {
            libelle: 'Part acceptée',
            valeur: pourcent(acceptees, decidees),
          },
        ],
      };
    },
  },
  {
    id: 'demandes-incompletes',
    domaine: 'Bourses',
    question: 'À quelles demandes de bourse manque-t-il une pièce ?',
    motsCles: [
      'demande',
      'bourse',
      'incomplet',
      'pièce',
      'manquante',
      'dossier',
    ],
    droits: ['view:scholarships'],
    ecran: '/demandes',
    async repondre({ prisma }) {
      const demandes = await prisma.demandeBourse.findMany({
        where: { elementsDossier: { some: PIECE_MANQUANTE } },
        include: {
          personne: { select: { nom: true, prenom: true } },
          elementsDossier: {
            where: PIECE_MANQUANTE,
            include: { elementRequis: { select: { nom: true } } },
          },
        },
        orderBy: { dateDepot: 'asc' },
      });
      return {
        texte: `${pluriel(demandes.length, 'demande de bourse n’a', 'demandes de bourse n’ont')} pas encore toutes leurs pièces.`,
        liste: liste(
          ['Candidat', 'Où on en est', 'Pièces à apporter'],
          demandes.map((item) => [
            nom(item.personne),
            libelle(item.statut),
            item.elementsDossier
              .map((element) => element.elementRequis.nom)
              .join(', '),
          ]),
        ),
      };
    },
  },
  {
    id: 'types-bourse',
    domaine: 'Bourses',
    question: 'Quelles bourses existent, et à quelles conditions ?',
    motsCles: [
      'type',
      'bourse',
      'condition',
      'réduction',
      'moyenne',
      'frais',
      'types',
    ],
    droits: ['view:references', 'view:scholarships', 'view:tuition-settings'],
    ecran: '/finances/scolarite?vue=bourses',
    async repondre({ prisma }) {
      const types = await prisma.typeBourse.findMany({
        orderBy: { nom: 'asc' },
      });
      return {
        texte: `${pluriel(types.length, 'bourse existe', 'bourses existent')}.`,
        liste: liste(
          [
            'Type',
            "Frais d'inscription",
            'Scolarité',
            'Réduction',
            'Moyenne à garder',
          ],
          types.map((item) => [
            item.nom,
            `${nb(Number(item.fraisInscription))} F`,
            item.modeScolarite === 'MOIS_FIXES'
              ? 'Paiements à dates fixes'
              : 'Mois réduits',
            item.tauxReduction === null
              ? '—'
              : `${nb(Number(item.tauxReduction))} %`,
            item.moyenneMinimale === null
              ? 'Aucune condition'
              : `${nb(Number(item.moyenneMinimale))} (${item.verificationMoyenne === 'ANNEE' ? 'à l’année' : 'au semestre'})`,
          ]),
        ),
      };
    },
  },
  {
    id: 'bourses-retirees',
    domaine: 'Bourses',
    question: 'Qui a gardé ou perdu sa bourse à cause de sa moyenne ?',
    motsCles: [
      'bourse',
      'retirée',
      'maintenue',
      'moyenne',
      'insuffisante',
      'décision',
      'bourses',
      'retirées',
      'maintenues',
      'après',
    ],
    droits: [
      'view:scholarships',
      'view:deliberations',
      'view:tuition-adjustments',
    ],
    ecran: '/finances/scolarite?vue=confirmer',
    async repondre({ prisma }) {
      const decisions = await prisma.decisionBourse.findMany({
        include: {
          inscription: {
            select: {
              personne: { select: { nom: true, prenom: true } },
              filiere: true,
            },
          },
        },
        orderBy: { le: 'desc' },
      });
      const retirees = decisions.filter(
        (item) => item.decision === 'RETIREE',
      ).length;
      return {
        texte: `${pluriel(decisions.length, 'décision')} : ${pluriel(decisions.length - retirees, 'bourse gardée')}, ${pluriel(retirees, 'bourse perdue')}.`,
        liste: liste(
          ['Étudiant', 'Filière', 'Décision', 'Raison', 'Le', 'Par'],
          decisions.map((item) => [
            nom(item.inscription.personne),
            item.inscription.filiere,
            item.decision === 'RETIREE' ? 'Retirée' : 'Maintenue',
            item.motif ?? '—',
            date(item.le),
            item.parNom,
          ]),
        ),
      };
    },
  },
];

// Inscriptions de l'année suivie, hors abandons sauf mention contraire.
const inscriptions: Question[] = [
  {
    id: 'inscrits-annee',
    domaine: 'Étudiants',
    question: 'Combien d’étudiants sont inscrits cette année ?',
    motsCles: [
      'inscrit',
      'étudiant',
      'effectif',
      'année',
      'combien',
      "combien d'étudiants",
      "nombre d'étudiants",
      "combien d'inscrits",
      "nombre d'inscrits",
    ],
    droits: ['view:enrollments', 'view:dashboard-enrollments'],
    ecran: '/academique/etudiants',
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Personne n’est encore inscrit.' };
      const tous = await contexte.prisma.inscription.findMany({
        where: { anneeScolaire: annee },
        select: { statut: true, viaBourse: true },
      });
      const actifs = tous.filter((item) => item.statut !== 'ABANDONNEE');
      return {
        texte: `${pluriel(actifs.length, 'étudiant est inscrit', 'étudiants sont inscrits')} en ${annee}, sans ceux qui sont partis.`,
        chiffres: [
          {
            libelle: 'Inscription en cours',
            valeur: nb(
              tous.filter((item) => item.statut === 'EN_COURS').length,
            ),
          },
          {
            libelle: 'Inscription terminée',
            valeur: nb(
              tous.filter((item) => item.statut === 'COMPLETE').length,
            ),
          },
          { libelle: 'Partis', valeur: nb(tous.length - actifs.length) },
          {
            libelle: 'Avec une bourse',
            valeur: nb(actifs.filter((item) => item.viaBourse).length),
          },
        ],
      };
    },
  },
  ...(
    [
      [
        'inscrits-par-filiere',
        "Combien d'étudiants par filière cette année ?",
        ['filière', 'inscrit', 'effectif'],
        'Filière',
        (item: Ligne) => item.filiereRef?.nom ?? item.filiere,
      ],
      [
        'inscrits-par-niveau',
        "Combien d'étudiants par niveau cette année ?",
        ['niveau', 'inscrit', 'L1', 'L2', 'L3'],
        'Niveau',
        (item: Ligne) => item.niveau,
      ],
      [
        'inscrits-par-pole',
        "Combien d'étudiants par pôle cette année ?",
        ['pôle', 'domaine', 'inscrit'],
        'Pôle',
        (item: Ligne) => item.filiereRef?.pole?.nom,
      ],
      [
        'inscrits-par-sexe',
        'Combien de filles et de garçons cette année ?',
        ['sexe', 'filles', 'garçons', 'femmes', 'hommes', 'genre'],
        'Sexe',
        (item: Ligne) =>
          item.personne.sexe === 'F'
            ? 'Féminin'
            : item.personne.sexe === 'M'
              ? 'Masculin'
              : item.personne.sexe,
      ],
      [
        'inscrits-par-ville',
        'Dans quelles villes habitent les étudiants ?',
        ['ville', 'résidence', 'habitent', 'brazzaville', 'pointe-noire'],
        'Ville',
        (item: Ligne) => item.personne.ville,
      ],
      [
        'inscrits-bourse-ou-directe',
        "Combien d'étudiants ont une bourse, et combien n'en ont pas ?",
        ['bourse', 'directe', 'inscription', 'mode'],
        'Bourse',
        (item: Ligne) => (item.viaBourse ? 'Avec une bourse' : 'Sans bourse'),
      ],
    ] as const
  ).map(([id, question, motsCles, colonne, cle]): Question => ({
    id,
    domaine: 'Étudiants',
    question,
    motsCles: [...motsCles],
    droits: ['view:enrollments'],
    ecran: '/academique/etudiants',
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Personne n’est encore inscrit.' };
      const lignes = await inscritsDeLAnnee(contexte.prisma, annee);
      return reponseRepartition(
        `${pluriel(lignes.length, 'étudiant')} en ${annee}.`,
        colonne,
        lignes.map(cle),
      );
    },
  })),
  {
    id: 'inscriptions-du-mois',
    domaine: 'Étudiants',
    question: "Combien d'inscriptions ce mois-ci ?",
    motsCles: [
      'inscription',
      'mois',
      'nouvelle',
      'enregistrée',
      'enregistrées',
    ],
    droits: ['view:enrollments'],
    ecran: '/academique/etudiants',
    async repondre({ prisma, maintenant }) {
      const nouvelles = await prisma.inscription.findMany({
        where: { dateInscription: moisEnCours(maintenant) },
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: { dateInscription: 'desc' },
      });
      return {
        texte: `${pluriel(nouvelles.length, 'inscription', 'inscriptions')} depuis le début du mois.`,
        liste: liste(
          ['Étudiant', 'Filière', 'Niveau', 'Le'],
          nouvelles.map((item) => [
            nom(item.personne),
            item.filiere,
            item.niveau,
            date(item.dateInscription),
          ]),
        ),
      };
    },
  },
  {
    id: 'inscriptions-abandonnees',
    domaine: 'Étudiants',
    question: "Quels étudiants ont quitté l'école cette année ?",
    motsCles: ['abandon', 'abandonné', 'inscription', 'départ'],
    droits: ['view:enrollments'],
    ecran: '/academique/etudiants?manque=partis',
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      const abandons = await contexte.prisma.inscription.findMany({
        where: {
          statut: 'ABANDONNEE',
          ...(annee ? { anneeScolaire: annee } : {}),
        },
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: { modifieLe: 'desc' },
      });
      return {
        texte: `${pluriel(abandons.length, 'étudiant a quitté l’école', 'étudiants ont quitté l’école')}${annee ? ` en ${annee}` : ''}.`,
        liste: liste(
          ['Étudiant', 'Filière', 'Niveau'],
          abandons.map((item) => [
            nom(item.personne),
            item.filiere,
            item.niveau,
          ]),
        ),
      };
    },
  },
  {
    id: 'inscrits-sans-matricule',
    domaine: 'Étudiants',
    question: "Quels étudiants n'ont pas encore de matricule ?",
    motsCles: ['matricule', 'numéro', 'étudiant', 'sans', 'inscrits'],
    droits: ['view:enrollments'],
    ecran: '/academique/etudiants',
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Personne n’est encore inscrit.' };
      const sans = await contexte.prisma.inscription.findMany({
        where: {
          anneeScolaire: annee,
          statut: { not: 'ABANDONNEE' },
          personne: { matricule: null },
        },
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: [
          { personne: { nom: 'asc' } },
          { personne: { prenom: 'asc' } },
        ],
      });
      return {
        texte: `${pluriel(sans.length, 'étudiant n’a', 'étudiants n’ont')} pas encore de matricule. Il est donné tout seul dès que l'inscription est payée.`,
        liste: liste(
          ['Étudiant', 'Filière', 'Niveau', 'Inscrit le'],
          sans.map((item) => [
            nom(item.personne),
            item.filiere,
            item.niveau,
            date(item.dateInscription),
          ]),
        ),
      };
    },
  },
  {
    id: 'inscrits-sans-classe',
    domaine: 'Étudiants',
    question: "Quels étudiants n'ont pas encore de classe ?",
    motsCles: [
      'classe',
      'affectation',
      'sans classe',
      'affecter',
      'inscrits',
      'affectés',
      'aucune',
    ],
    droits: ['view:enrollments', 'view:academics'],
    ecran: '/academique/etudiants?classe=aucune',
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Personne n’est encore inscrit.' };
      const sans = await contexte.prisma.inscription.findMany({
        where: {
          anneeScolaire: annee,
          statut: { not: 'ABANDONNEE' },
          classeId: null,
        },
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: [{ filiere: 'asc' }, { personne: { nom: 'asc' } }],
      });
      return {
        texte: `${pluriel(sans.length, 'étudiant n’a', 'étudiants n’ont')} pas encore de classe.`,
        liste: liste(
          ['Étudiant', 'Filière', 'Niveau'],
          sans.map((item) => [nom(item.personne), item.filiere, item.niveau]),
        ),
      };
    },
  },
  {
    id: 'dossiers-incomplets',
    domaine: 'Étudiants',
    question: "À combien d'étudiants manque-t-il une pièce ?",
    motsCles: [
      'dossier',
      'incomplet',
      'pièce',
      'manquante',
      'document',
      'dossiers',
      'incomplets',
    ],
    droits: [
      'view:enrollments',
      'view:scholarships',
      'view:dashboard-incomplete',
    ],
    ecran: '/academique/etudiants?manque=pieces',
    async repondre({ prisma }) {
      const [demandes, inscriptionsIncompletes] = await Promise.all([
        prisma.demandeBourse.count({ where: DEMANDE_INCOMPLETE }),
        prisma.inscription.count({
          where: inscriptionIncomplete(await anneeDesEtudiants(prisma)),
        }),
      ]);
      return {
        texte: `${pluriel(demandes + inscriptionsIncompletes, 'dossier attend', 'dossiers attendent')} encore une pièce ou plus.`,
        chiffres: [
          { libelle: 'Demandes de bourse', valeur: nb(demandes) },
          { libelle: 'Inscriptions', valeur: nb(inscriptionsIncompletes) },
        ],
      };
    },
  },
  {
    id: 'pieces-manquantes',
    domaine: 'Étudiants',
    question: 'Quelles pièces manquent le plus souvent ?',
    motsCles: [
      'pièce',
      'manquante',
      'document',
      'élément',
      'dossier',
      'dossiers',
    ],
    droits: ['view:enrollments', 'view:scholarships'],
    ecran: '/academique/etudiants?manque=pieces',
    async repondre({ prisma }) {
      const elements = await prisma.elementDossier.findMany({
        where: PIECE_MANQUANTE,
        select: { elementRequis: { select: { nom: true } } },
      });
      return reponseRepartition(
        `${pluriel(elements.length, 'pièce reste', 'pièces restent')} à apporter en tout.`,
        'Pièce',
        elements.map((item) => item.elementRequis.nom),
      );
    },
  },
  {
    id: 'dossier-etudiant',
    domaine: 'Étudiants',
    question: "Où en est le dossier d'un étudiant ?",
    motsCles: [
      'dossier',
      'étudiant',
      'fiche',
      'situation',
      'inscription',
      'classe',
    ],
    droits: ['view:enrollments', 'view:people'],
    parametre: { type: 'nom', libelle: 'Nom ou matricule de l’étudiant' },
    ecran: '/academique/etudiants',
    async repondre(contexte) {
      const trouvees = await personnesTrouvees(contexte);
      if (!trouvees) return reponseSansNom;
      if (!trouvees.length) return aucunResultat(contexte.parametre ?? '');
      if (trouvees.length > 1) return plusieursResultats(trouvees);
      const personne = trouvees[0];
      const [dossiers, demandes] = await Promise.all([
        contexte.prisma.inscription.findMany({
          where: { personneId: personne.id },
          include: {
            classe: { include: { filiere: { select: { code: true } } } },
            elementsDossier: {
              where: PIECE_MANQUANTE,
              include: { elementRequis: { select: { nom: true } } },
            },
          },
          orderBy: { dateInscription: 'desc' },
        }),
        contexte.prisma.demandeBourse.findMany({
          where: { personneId: personne.id },
          include: { typeBourse: { select: { nom: true } } },
          orderBy: { dateDepot: 'desc' },
        }),
      ]);
      return {
        texte: `${nom(personne)}${personne.matricule ? ` (matricule ${personne.matricule})` : ''} : ${pluriel(dossiers.length, 'inscription')} et ${pluriel(demandes.length, 'demande')} de bourse.`,
        liste: liste(
          [
            'Dossier',
            'Année ou date',
            'Filière et niveau',
            'Où on en est',
            'Classe',
            'Pièces à apporter',
          ],
          [
            ...dossiers.map((item) => [
              'Inscription',
              item.anneeScolaire,
              `${item.filiere} · ${item.niveau}`,
              libelle(item.statut),
              item.classe ? nomClasse(item.classe) : '—',
              item.elementsDossier
                .map((element) => element.elementRequis.nom)
                .join(', ') || 'Aucune',
            ]),
            ...demandes.map((item) => [
              'Demande de bourse',
              date(item.dateDepot),
              `${item.filiereSouhaitee} · ${libelle(item.niveauDemande)}`,
              `${libelle(item.statut)}${item.typeBourse ? ` (${item.typeBourse.nom})` : ''}`,
              '—',
              '—',
            ]),
          ],
        ),
      };
    },
  },
  {
    id: 'espaces-etudiants',
    domaine: 'Étudiants',
    question: "Combien d'étudiants ont ouvert leur application ?",
    motsCles: [
      'espace',
      'étudiant',
      'application',
      'compte',
      'activé',
      'mobile',
    ],
    droits: ['view:people', 'view:enrollments'],
    ecran: '/acces-etudiants?vue=codes',
    details: ['acces-non-actives', 'inscrits-sans-acces'],
    async repondre({ prisma }) {
      const [comptes, actives, desactives] = await Promise.all([
        prisma.compteEtudiant.count(),
        prisma.compteEtudiant.count({
          where: { activeLe: { not: null }, desactiveLe: null },
        }),
        prisma.compteEtudiant.count({ where: { desactiveLe: { not: null } } }),
      ]);
      return {
        texte: `${pluriel(actives, 'étudiant a', 'étudiants ont')} ouvert l'application, sur ${pluriel(comptes, 'code remis', 'codes remis')}.`,
        chiffres: [
          { libelle: 'Ont ouvert l’application', valeur: nb(actives) },
          {
            libelle: 'Ont leur code, pas encore ouvert',
            valeur: nb(comptes - actives - desactives),
          },
          { libelle: 'Accès bloqués', valeur: nb(desactives) },
        ],
      };
    },
  },
  {
    id: 'cartes-etudiant',
    domaine: 'Étudiants',
    question: "Combien d'étudiants ont leur carte ?",
    motsCles: ['carte', 'étudiant', 'badge', 'qr', 'valide', 'inscrits'],
    droits: ['view:enrollments', 'view:academics'],
    ecran: '/acces-etudiants',
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Personne n’est encore inscrit.' };
      const valide = {
        active: true,
        valableJusquau: { gte: contexte.maintenant },
      };
      const [inscrits, avecCarte] = await Promise.all([
        contexte.prisma.inscription.count({
          where: { anneeScolaire: annee, statut: { not: 'ABANDONNEE' } },
        }),
        contexte.prisma.inscription.count({
          where: {
            anneeScolaire: annee,
            statut: { not: 'ABANDONNEE' },
            cartes: { some: valide },
          },
        }),
      ]);
      return {
        texte: `${nb(avecCarte)} étudiants sur ${nb(inscrits)} ont leur carte.`,
        chiffres: [
          { libelle: 'Ont leur carte', valeur: nb(avecCarte) },
          { libelle: 'N’ont pas de carte', valeur: nb(inscrits - avecCarte) },
        ],
      };
    },
  },
];

type Ligne = Awaited<ReturnType<typeof inscritsDeLAnnee>>[number];

function inscritsDeLAnnee(
  prisma: Parameters<Question['repondre']>[0]['prisma'],
  annee: string,
) {
  return prisma.inscription.findMany({
    where: { anneeScolaire: annee, statut: { not: 'ABANDONNEE' } },
    select: {
      niveau: true,
      filiere: true,
      viaBourse: true,
      filiereRef: { select: { nom: true, pole: { select: { nom: true } } } },
      personne: { select: { sexe: true, ville: true } },
    },
  });
}

export const QUESTIONS_ADMISSIONS: Question[] = [
  ...prospects,
  ...futurs,
  ...bourses,
  ...inscriptions,
];
