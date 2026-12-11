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
const MANQUANT = { statut: { in: ['ATTENDU' as const, 'MANQUANT' as const] } };

const prospects: Question[] = [
  {
    id: 'prospects-actifs',
    domaine: 'Admissions',
    question: 'Combien de prospects sont encore à suivre ?',
    motsCles: ['prospect', 'suivre', 'actifs', 'relance'],
    droits: ['view:prospects', 'view:dashboard-prospects'],
    ecran: { libelle: 'Prospects', chemin: '/prospects' },
    async repondre({ prisma }) {
      const [aRelancer, relances, total] = await Promise.all([
        prisma.prospect.count({ where: { statutRelance: 'A_RELANCER' } }),
        prisma.prospect.count({ where: { statutRelance: 'RELANCE' } }),
        prisma.prospect.count(),
      ]);
      return {
        texte: `${pluriel(aRelancer + relances, 'prospect est', 'prospects sont')} encore à suivre, sur ${nb(total)} enregistrés.`,
        chiffres: [
          { libelle: 'À relancer', valeur: nb(aRelancer) },
          { libelle: 'Déjà relancés', valeur: nb(relances) },
          { libelle: 'Total des prospects', valeur: nb(total) },
        ],
      };
    },
  },
  {
    id: 'prospects-par-statut',
    domaine: 'Admissions',
    question: 'Comment se répartissent les prospects par statut de relance ?',
    motsCles: ['prospect', 'statut', 'répartition', 'converti', 'abandonné'],
    droits: ['view:prospects'],
    ecran: { libelle: 'Prospects', chemin: '/prospects' },
    async repondre({ prisma }) {
      const tous = await prisma.prospect.findMany({
        select: { statutRelance: true },
      });
      return reponseRepartition(
        `${pluriel(tous.length, 'prospect enregistré', 'prospects enregistrés')}, par statut de relance.`,
        'Statut',
        tous.map((item) => libelle(item.statutRelance)),
      );
    },
  },
  {
    id: 'prospects-relances-dues',
    domaine: 'Admissions',
    question: "Quels prospects faut-il relancer d'ici aujourd'hui ?",
    motsCles: [
      'prospect',
      'relancer',
      'aujourd',
      'rappeler',
      'prochaine relance',
    ],
    droits: ['view:prospects', 'view:dashboard-followups'],
    ecran: { libelle: 'Prospects', chemin: '/prospects' },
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
        texte: `${pluriel(dus.length, 'prospect a', 'prospects ont')} une relance prévue au plus tard aujourd'hui.`,
        chiffres: [
          { libelle: 'Relances dues', valeur: nb(dus.length) },
          {
            libelle: 'Prospects actifs sans date de relance',
            valeur: nb(sansDate),
          },
        ],
        liste: liste(
          ['Prospect', 'Téléphone', 'Relance prévue le', 'Filière souhaitée'],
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
    domaine: 'Admissions',
    question: 'Combien de prospects ont été convertis ?',
    motsCles: ['prospect', 'converti', 'conversion', 'taux'],
    droits: ['view:prospects'],
    ecran: { libelle: 'Prospects', chemin: '/prospects' },
    async repondre({ prisma }) {
      const [convertis, total] = await Promise.all([
        prisma.prospect.count({ where: { statutRelance: 'CONVERTI' } }),
        prisma.prospect.count(),
      ]);
      return {
        texte: `${pluriel(convertis, 'prospect a', 'prospects ont')} été converti${convertis > 1 ? 's' : ''}, soit ${pourcent(convertis, total)} des ${nb(total)} prospects.`,
        chiffres: [
          { libelle: 'Convertis', valeur: nb(convertis) },
          { libelle: 'Taux de conversion', valeur: pourcent(convertis, total) },
        ],
      };
    },
  },
  {
    id: 'prospects-abandonnes',
    domaine: 'Admissions',
    question: 'Combien de prospects ont abandonné ?',
    motsCles: ['prospect', 'abandon', 'abandonné', 'perdu'],
    droits: ['view:prospects'],
    ecran: { libelle: 'Prospects', chemin: '/prospects' },
    async repondre({ prisma }) {
      const [abandons, total] = await Promise.all([
        prisma.prospect.count({ where: { statutRelance: 'ABANDONNE' } }),
        prisma.prospect.count(),
      ]);
      return {
        texte: `${pluriel(abandons, 'prospect a', 'prospects ont')} abandonné, soit ${pourcent(abandons, total)} des prospects.`,
        chiffres: [{ libelle: 'Abandons', valeur: nb(abandons) }],
      };
    },
  },
  {
    id: 'prospects-sources',
    domaine: 'Admissions',
    question: "Comment les prospects ont-ils connu l'IPAIM ?",
    motsCles: [
      'prospect',
      'source',
      'connu',
      'canal',
      'publicité',
      'communication',
    ],
    droits: ['view:prospects'],
    ecran: { libelle: 'Prospects', chemin: '/prospects' },
    async repondre({ prisma }) {
      const tous = await prisma.prospect.findMany({
        select: { sourceConnaissance: true },
      });
      return reponseRepartition(
        `Origine déclarée de ${pluriel(tous.length, 'prospect')}.`,
        'Source',
        tous.map((item) => item.sourceConnaissance),
      );
    },
  },
  {
    id: 'prospects-filieres',
    domaine: 'Admissions',
    question: 'Quelles filières intéressent le plus les prospects ?',
    motsCles: ['prospect', 'filière', 'souhaitée', 'intérêt'],
    droits: ['view:prospects'],
    ecran: { libelle: 'Prospects', chemin: '/prospects' },
    async repondre({ prisma }) {
      const tous = await prisma.prospect.findMany({
        select: { filiereSouhaitee: true },
      });
      return reponseRepartition(
        `Filière souhaitée par ${pluriel(tous.length, 'prospect')}.`,
        'Filière',
        tous.map((item) => item.filiereSouhaitee),
      );
    },
  },
  {
    id: 'prospects-nouveaux-mois',
    domaine: 'Admissions',
    question: 'Combien de nouveaux prospects ce mois-ci ?',
    motsCles: ['prospect', 'nouveau', 'mois', 'enregistré'],
    droits: ['view:prospects'],
    ecran: { libelle: 'Prospects', chemin: '/prospects' },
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
        texte: `${pluriel(nouveaux.length, 'nouveau prospect', 'nouveaux prospects')} depuis le début du mois.`,
        liste: liste(
          ['Prospect', 'Enregistré le', 'Filière souhaitée', 'Statut'],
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
    domaine: 'Admissions',
    question:
      'Combien de relances de prospects ont été faites ces 7 derniers jours ?',
    motsCles: ['relance', 'prospect', 'semaine', 'appels', 'suivi'],
    droits: ['view:prospects'],
    ecran: { libelle: 'Prospects', chemin: '/prospects' },
    async repondre({ prisma, maintenant }) {
      const relances = await prisma.prospectRelance.findMany({
        where: { date: septDerniersJours(maintenant) },
        select: { utilisateurNom: true },
      });
      return reponseRepartition(
        `${pluriel(relances.length, 'relance enregistrée', 'relances enregistrées')} ces 7 derniers jours, par personne.`,
        'Fait par',
        relances.map((item) => item.utilisateurNom),
      );
    },
  },
];

const futurs: Question[] = [
  {
    id: 'futurs-total',
    domaine: 'Admissions',
    question: 'Combien de lycéens se sont signalés par le formulaire public ?',
    motsCles: ['futur', 'lycéen', 'formulaire', 'enregistrement', 'public'],
    droits: ['view:prospects'],
    ecran: { libelle: 'Futurs étudiants', chemin: '/futurs-etudiants' },
    async repondre({ prisma }) {
      const [total, contactes] = await Promise.all([
        prisma.futurEtudiant.count(),
        prisma.futurEtudiant.count({ where: { contacte: true } }),
      ]);
      return {
        texte: `${pluriel(total, 'lycéen s’est signalé', 'lycéens se sont signalés')} ; ${nb(contactes)} ont déjà été contactés.`,
        chiffres: [
          { libelle: 'Signalés', valeur: nb(total) },
          { libelle: 'Contactés', valeur: nb(contactes) },
          { libelle: 'À contacter', valeur: nb(total - contactes) },
        ],
      };
    },
  },
  {
    id: 'futurs-a-contacter',
    domaine: 'Admissions',
    question: 'Quels futurs étudiants restent à contacter ?',
    motsCles: ['futur', 'lycéen', 'contacter', 'appeler'],
    droits: ['view:prospects'],
    ecran: { libelle: 'Futurs étudiants', chemin: '/futurs-etudiants' },
    async repondre({ prisma }) {
      const restants = await prisma.futurEtudiant.findMany({
        where: { contacte: false },
        orderBy: { dateEnregistrement: 'asc' },
      });
      return {
        texte: `${pluriel(restants.length, 'futur étudiant reste', 'futurs étudiants restent')} à contacter, du plus ancien au plus récent.`,
        liste: liste(
          [
            'Lycéen',
            'École',
            'Filière souhaitée',
            'Téléphone du tuteur',
            'Signalé le',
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
    domaine: 'Admissions',
    question: 'Quelles filières les futurs étudiants souhaitent-ils ?',
    motsCles: ['futur', 'lycéen', 'filière', 'souhaitée'],
    droits: ['view:prospects'],
    ecran: { libelle: 'Futurs étudiants', chemin: '/futurs-etudiants' },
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
    domaine: 'Admissions',
    question: 'De quels lycées viennent les futurs étudiants ?',
    motsCles: ['futur', 'lycée', 'école', 'établissement', 'origine'],
    droits: ['view:prospects'],
    ecran: { libelle: 'Futurs étudiants', chemin: '/futurs-etudiants' },
    async repondre({ prisma }) {
      const tous = await prisma.futurEtudiant.findMany({
        select: { ecole: true },
      });
      return reponseRepartition(
        `Lycée d'origine de ${pluriel(tous.length, 'futur étudiant', 'futurs étudiants')}.`,
        'Lycée',
        tous.map((item) => item.ecole),
      );
    },
  },
  {
    id: 'futurs-series',
    domaine: 'Admissions',
    question: 'Dans quelles séries sont les futurs étudiants ?',
    motsCles: ['futur', 'série', 'bac', 'classe', 'terminale'],
    droits: ['view:prospects'],
    ecran: { libelle: 'Futurs étudiants', chemin: '/futurs-etudiants' },
    async repondre({ prisma }) {
      const tous = await prisma.futurEtudiant.findMany({
        select: { serie: true },
      });
      return reponseRepartition(
        `Série de ${pluriel(tous.length, 'futur étudiant', 'futurs étudiants')}.`,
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
    ecran: { libelle: 'Demandes de bourse', chemin: '/demandes' },
    async repondre({ prisma }) {
      const tous = await prisma.demandeBourse.findMany({
        select: { statut: true },
      });
      return reponseRepartition(
        `${pluriel(tous.length, 'demande de bourse a', 'demandes de bourse ont')} été déposée${tous.length > 1 ? 's' : ''}.`,
        'Statut',
        tous.map((item) => libelle(item.statut)),
      );
    },
  },
  {
    id: 'demandes-en-cours',
    domaine: 'Bourses',
    question: "Combien de demandes de bourse sont en cours d'examen ?",
    motsCles: [
      'demande',
      'bourse',
      'en cours',
      'attente',
      'délibération',
      'examen',
    ],
    droits: ['view:scholarships', 'view:dashboard-applications-open'],
    ecran: { libelle: 'Demandes de bourse', chemin: '/demandes' },
    async repondre({ prisma }) {
      const comptes = await Promise.all(
        EN_COURS.map((statut) =>
          prisma.demandeBourse.count({ where: { statut } }),
        ),
      );
      const total = comptes.reduce((somme, n) => somme + n, 0);
      return {
        texte: `${pluriel(total, 'demande est', 'demandes sont')} en cours d'examen.`,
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
    ecran: { libelle: 'Demandes de bourse', chemin: '/demandes' },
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
    ecran: { libelle: 'Demandes de bourse', chemin: '/demandes' },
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
    ecran: { libelle: 'Demandes de bourse', chemin: '/demandes' },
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
    ecran: { libelle: 'Demandes de bourse', chemin: '/demandes' },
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
      'Quelles filières sont les plus demandées par les candidats boursiers ?',
    motsCles: ['demande', 'bourse', 'filière', 'souhaitée', 'demandée'],
    droits: ['view:scholarships'],
    ecran: { libelle: 'Demandes de bourse', chemin: '/demandes' },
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
    question: "De quelles écoles d'origine viennent les candidats boursiers ?",
    motsCles: ['demande', 'bourse', 'école', 'origine', 'lycée'],
    droits: ['view:scholarships'],
    ecran: { libelle: 'Demandes de bourse', chemin: '/demandes' },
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
    question: "Quel est le taux d'acceptation des demandes de bourse ?",
    motsCles: ['taux', 'acceptation', 'bourse', 'refus', 'décision'],
    droits: ['view:scholarships'],
    ecran: { libelle: 'Demandes de bourse', chemin: '/demandes' },
    async repondre({ prisma }) {
      const [acceptees, refusees] = await Promise.all([
        prisma.demandeBourse.count({ where: { statut: 'ACCEPTEE' } }),
        prisma.demandeBourse.count({ where: { statut: 'REFUSEE' } }),
      ]);
      const decidees = acceptees + refusees;
      return {
        texte: `Sur ${pluriel(decidees, 'demande tranchée', 'demandes tranchées')}, ${pourcent(acceptees, decidees)} ont été acceptées.`,
        chiffres: [
          { libelle: 'Acceptées', valeur: nb(acceptees) },
          { libelle: 'Refusées', valeur: nb(refusees) },
          {
            libelle: "Taux d'acceptation",
            valeur: pourcent(acceptees, decidees),
          },
        ],
      };
    },
  },
  {
    id: 'demandes-incompletes',
    domaine: 'Bourses',
    question: 'Quelles demandes de bourse ont un dossier incomplet ?',
    motsCles: [
      'demande',
      'bourse',
      'incomplet',
      'pièce',
      'manquante',
      'dossier',
    ],
    droits: ['view:scholarships'],
    ecran: { libelle: 'Demandes de bourse', chemin: '/demandes' },
    async repondre({ prisma }) {
      const demandes = await prisma.demandeBourse.findMany({
        where: { elementsDossier: { some: MANQUANT } },
        include: {
          personne: { select: { nom: true, prenom: true } },
          elementsDossier: {
            where: MANQUANT,
            include: { elementRequis: { select: { nom: true } } },
          },
        },
        orderBy: { dateDepot: 'asc' },
      });
      return {
        texte: `${pluriel(demandes.length, 'demande de bourse a', 'demandes de bourse ont')} encore des pièces attendues ou manquantes.`,
        liste: liste(
          ['Candidat', 'Statut', 'Pièces à fournir'],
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
    question: 'Quels types de bourse existent et à quelles conditions ?',
    motsCles: ['type', 'bourse', 'condition', 'réduction', 'moyenne', 'frais'],
    droits: ['view:references', 'view:scholarships', 'view:tuition-settings'],
    ecran: { libelle: 'Frais de scolarité', chemin: '/finances/scolarite' },
    async repondre({ prisma }) {
      const types = await prisma.typeBourse.findMany({
        orderBy: { nom: 'asc' },
      });
      return {
        texte: `${pluriel(types.length, 'type de bourse est défini', 'types de bourse sont définis')}.`,
        liste: liste(
          [
            'Type',
            "Frais d'inscription",
            'Scolarité',
            'Réduction',
            'Moyenne à conserver',
          ],
          types.map((item) => [
            item.nom,
            `${nb(Number(item.fraisInscription))} F`,
            item.modeScolarite === 'MOIS_FIXES'
              ? 'Échéances fixes'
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
    question:
      'Quelles bourses ont été retirées ou maintenues après une moyenne insuffisante ?',
    motsCles: [
      'bourse',
      'retirée',
      'maintenue',
      'moyenne',
      'insuffisante',
      'décision',
    ],
    droits: [
      'view:scholarships',
      'view:deliberations',
      'view:tuition-adjustments',
    ],
    ecran: { libelle: 'Frais de scolarité', chemin: '/finances/scolarite' },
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
        texte: `${pluriel(decisions.length, 'décision a', 'décisions ont')} été prise${decisions.length > 1 ? 's' : ''} : ${nb(retirees)} retrait${retirees > 1 ? 's' : ''}, ${nb(decisions.length - retirees)} maintien${decisions.length - retirees > 1 ? 's' : ''}.`,
        liste: liste(
          ['Étudiant', 'Filière', 'Décision', 'Motif', 'Le', 'Par'],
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
    domaine: 'Inscriptions',
    question: 'Combien d’étudiants sont inscrits cette année ?',
    motsCles: ['inscrit', 'étudiant', 'effectif', 'année', 'combien'],
    droits: ['view:enrollments', 'view:dashboard-enrollments'],
    ecran: { libelle: 'Inscriptions', chemin: '/inscriptions' },
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Aucune inscription n’est enregistrée.' };
      const tous = await contexte.prisma.inscription.findMany({
        where: { anneeScolaire: annee },
        select: { statut: true, viaBourse: true },
      });
      const actifs = tous.filter((item) => item.statut !== 'ABANDONNEE');
      return {
        texte: `${pluriel(actifs.length, 'étudiant est inscrit', 'étudiants sont inscrits')} en ${annee} (abandons exclus).`,
        chiffres: [
          {
            libelle: 'En cours',
            valeur: nb(
              tous.filter((item) => item.statut === 'EN_COURS').length,
            ),
          },
          {
            libelle: 'Complètes',
            valeur: nb(
              tous.filter((item) => item.statut === 'COMPLETE').length,
            ),
          },
          { libelle: 'Abandons', valeur: nb(tous.length - actifs.length) },
          {
            libelle: 'Via une bourse',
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
        'Combien d’inscrits par filière cette année ?',
        ['filière', 'inscrit', 'effectif'],
        'Filière',
        (item: Ligne) => item.filiereRef?.nom ?? item.filiere,
      ],
      [
        'inscrits-par-niveau',
        'Combien d’inscrits par niveau cette année ?',
        ['niveau', 'inscrit', 'L1', 'L2', 'L3'],
        'Niveau',
        (item: Ligne) => item.niveau,
      ],
      [
        'inscrits-par-pole',
        'Combien d’inscrits par pôle cette année ?',
        ['pôle', 'domaine', 'inscrit'],
        'Pôle',
        (item: Ligne) => item.filiereRef?.pole?.nom,
      ],
      [
        'inscrits-par-sexe',
        'Quelle est la répartition des inscrits entre filles et garçons ?',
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
        'Dans quelles villes habitent les inscrits ?',
        ['ville', 'résidence', 'habitent', 'brazzaville', 'pointe-noire'],
        'Ville',
        (item: Ligne) => item.personne.ville,
      ],
      [
        'inscrits-bourse-ou-directe',
        'Combien d’inscrits sont venus par une bourse et combien en inscription directe ?',
        ['bourse', 'directe', 'inscription', 'mode'],
        "Mode d'entrée",
        (item: Ligne) =>
          item.viaBourse ? 'Via une bourse' : 'Inscription directe',
      ],
    ] as const
  ).map(([id, question, motsCles, colonne, cle]): Question => ({
    id,
    domaine: 'Inscriptions',
    question,
    motsCles: [...motsCles],
    droits: ['view:enrollments'],
    ecran: { libelle: 'Inscriptions', chemin: '/inscriptions' },
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Aucune inscription n’est enregistrée.' };
      const lignes = await inscritsDeLAnnee(contexte.prisma, annee);
      return reponseRepartition(
        `${pluriel(lignes.length, 'inscrit')} en ${annee}, par ${colonne.toLowerCase()}.`,
        colonne,
        lignes.map(cle),
      );
    },
  })),
  {
    id: 'inscriptions-du-mois',
    domaine: 'Inscriptions',
    question: 'Combien d’inscriptions ont été enregistrées ce mois-ci ?',
    motsCles: ['inscription', 'mois', 'nouvelle', 'enregistrée'],
    droits: ['view:enrollments'],
    ecran: { libelle: 'Inscriptions', chemin: '/inscriptions' },
    async repondre({ prisma, maintenant }) {
      const nouvelles = await prisma.inscription.findMany({
        where: { dateInscription: moisEnCours(maintenant) },
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: { dateInscription: 'desc' },
      });
      return {
        texte: `${pluriel(nouvelles.length, 'inscription enregistrée', 'inscriptions enregistrées')} depuis le début du mois.`,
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
    domaine: 'Inscriptions',
    question: 'Quels étudiants ont abandonné cette année ?',
    motsCles: ['abandon', 'abandonné', 'inscription', 'départ'],
    droits: ['view:enrollments'],
    ecran: { libelle: 'Inscriptions', chemin: '/inscriptions' },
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
        texte: `${pluriel(abandons.length, 'inscription abandonnée', 'inscriptions abandonnées')}${annee ? ` en ${annee}` : ''}.`,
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
    domaine: 'Inscriptions',
    question: 'Quels inscrits n’ont pas encore de matricule ?',
    motsCles: ['matricule', 'numéro', 'étudiant', 'sans'],
    droits: ['view:enrollments'],
    ecran: { libelle: 'Inscriptions', chemin: '/inscriptions' },
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Aucune inscription n’est enregistrée.' };
      const sans = await contexte.prisma.inscription.findMany({
        where: {
          anneeScolaire: annee,
          statut: { not: 'ABANDONNEE' },
          personne: { matricule: null },
        },
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: { personne: { nom: 'asc' } },
      });
      return {
        texte: `${pluriel(sans.length, 'inscrit n’a', 'inscrits n’ont')} pas encore de matricule en ${annee}. Le matricule est attribué dès que les frais d'inscription sont payés.`,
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
    domaine: 'Inscriptions',
    question: 'Quels inscrits ne sont encore affectés à aucune classe ?',
    motsCles: ['classe', 'affectation', 'sans classe', 'affecter'],
    droits: ['view:enrollments', 'view:academics'],
    ecran: { libelle: 'Classes et étudiants', chemin: '/academique/classes' },
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Aucune inscription n’est enregistrée.' };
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
        texte: `${pluriel(sans.length, 'inscrit n’est', 'inscrits ne sont')} affecté${sans.length > 1 ? 's' : ''} à aucune classe en ${annee}.`,
        liste: liste(
          ['Étudiant', 'Filière', 'Niveau'],
          sans.map((item) => [nom(item.personne), item.filiere, item.niveau]),
        ),
      };
    },
  },
  {
    id: 'dossiers-incomplets',
    domaine: 'Inscriptions',
    question: 'Combien de dossiers sont incomplets ?',
    motsCles: ['dossier', 'incomplet', 'pièce', 'manquante', 'document'],
    droits: [
      'view:enrollments',
      'view:scholarships',
      'view:dashboard-incomplete',
    ],
    ecran: { libelle: 'Rapports', chemin: '/rapports' },
    async repondre({ prisma }) {
      const [demandes, inscriptionsIncompletes] = await Promise.all([
        prisma.demandeBourse.count({
          where: { elementsDossier: { some: MANQUANT } },
        }),
        prisma.inscription.count({
          where: { elementsDossier: { some: MANQUANT } },
        }),
      ]);
      return {
        texte: `${pluriel(demandes + inscriptionsIncompletes, 'dossier attend', 'dossiers attendent')} encore des pièces.`,
        chiffres: [
          { libelle: 'Demandes de bourse', valeur: nb(demandes) },
          { libelle: 'Inscriptions', valeur: nb(inscriptionsIncompletes) },
        ],
      };
    },
  },
  {
    id: 'pieces-manquantes',
    domaine: 'Inscriptions',
    question: 'Quelles pièces manquent le plus souvent dans les dossiers ?',
    motsCles: ['pièce', 'manquante', 'document', 'élément', 'dossier'],
    droits: ['view:enrollments', 'view:scholarships'],
    ecran: { libelle: 'Rapports', chemin: '/rapports' },
    async repondre({ prisma }) {
      const elements = await prisma.elementDossier.findMany({
        where: MANQUANT,
        select: { elementRequis: { select: { nom: true } } },
      });
      return reponseRepartition(
        `${pluriel(elements.length, 'pièce attendue ou manquante', 'pièces attendues ou manquantes')}, tous dossiers confondus.`,
        'Pièce',
        elements.map((item) => item.elementRequis.nom),
      );
    },
  },
  {
    id: 'dossier-etudiant',
    domaine: 'Inscriptions',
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
    ecran: { libelle: 'Personnes', chemin: '/personnes' },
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
              where: MANQUANT,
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
            'Année / dépôt',
            'Filière et niveau',
            'Statut',
            'Classe',
            'Pièces à fournir',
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
    domaine: 'Inscriptions',
    question: 'Combien d’étudiants ont activé leur espace étudiant ?',
    motsCles: [
      'espace',
      'étudiant',
      'application',
      'compte',
      'activé',
      'mobile',
    ],
    droits: ['view:people', 'view:enrollments'],
    ecran: { libelle: "Fiches d'accès", chemin: '/acces-etudiants' },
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
        texte: `${pluriel(actives, 'étudiant a', 'étudiants ont')} activé leur espace, sur ${pluriel(comptes, 'accès créé', 'accès créés')}.`,
        chiffres: [
          { libelle: 'Espaces activés', valeur: nb(actives) },
          {
            libelle: 'Codes remis, pas encore activés',
            valeur: nb(comptes - actives - desactives),
          },
          { libelle: 'Accès désactivés', valeur: nb(desactives) },
        ],
      };
    },
  },
  {
    id: 'cartes-etudiant',
    domaine: 'Inscriptions',
    question: "Combien d'inscrits ont une carte d'étudiant valide ?",
    motsCles: ['carte', 'étudiant', 'badge', 'qr', 'valide'],
    droits: ['view:enrollments', 'view:academics'],
    ecran: { libelle: 'Contrôle des cartes', chemin: '/cartes/controle' },
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Aucune inscription n’est enregistrée.' };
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
        texte: `${nb(avecCarte)} des ${pluriel(inscrits, 'inscrit')} de ${annee} ont une carte active et encore valable.`,
        chiffres: [
          { libelle: 'Avec carte valide', valeur: nb(avecCarte) },
          { libelle: 'Sans carte valide', valeur: nb(inscrits - avecCarte) },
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
