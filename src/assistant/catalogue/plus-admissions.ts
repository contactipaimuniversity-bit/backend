import type { Prisma } from '../../../generated/prisma/client';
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
  repartition,
} from '../assistant.outils';
import type { Contexte, Question } from '../assistant.types';
import {
  D,
  age,
  dansJours,
  ilYA,
  joursEntre,
  moyenne,
  periodeDe,
  tableauRepartition,
  totauxPar,
} from './aides';

// Prospects, futurs étudiants, bourses et inscriptions : questions de suivi
// quotidien, souvent sur une période citée librement.

const ECRAN_PROSPECTS = { libelle: 'Prospects', chemin: '/prospects' };
const ECRAN_FUTURS = {
  libelle: 'Futurs étudiants',
  chemin: '/futurs-etudiants',
};
const ECRAN_BOURSES = { libelle: 'Demandes de bourse', chemin: '/demandes' };
const ECRAN_INSCRIPTIONS = { libelle: 'Inscriptions', chemin: '/inscriptions' };

// Taux de conversion d'un groupe de prospects.
function conversions<T extends { statutRelance: string }>(
  prospects: T[],
  cle: (prospect: T) => string | null | undefined,
) {
  const groupes = new Map<string, { total: number; convertis: number }>();
  for (const prospect of prospects) {
    const libelleGroupe = cle(prospect)?.trim() || 'Non renseigné';
    const groupe = groupes.get(libelleGroupe) ?? { total: 0, convertis: 0 };
    groupe.total += 1;
    if (prospect.statutRelance === 'CONVERTI') groupe.convertis += 1;
    groupes.set(libelleGroupe, groupe);
  }
  return [...groupes.entries()].sort((a, b) => b[1].total - a[1].total);
}

const prospects: Question[] = [
  {
    id: 'prospects-periode',
    domaine: 'Admissions',
    question:
      'Combien de nouveaux prospects a-t-on enregistrés sur une période ?',
    motsCles: [
      'nouveaux prospects',
      'enregistrés',
      'contacts',
      'intéressés',
      'semaine',
      'période',
    ],
    droits: D.prospects,
    periode: true,
    ecran: ECRAN_PROSPECTS,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'semaine');
      const lignes = await contexte.prisma.prospect.findMany({
        where: bornes ? { personne: { dateEnregistrement: bornes } } : {},
        include: {
          personne: {
            select: {
              nom: true,
              prenom: true,
              telephone: true,
              dateEnregistrement: true,
            },
          },
        },
        orderBy: { personne: { dateEnregistrement: 'desc' } },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'nouveau prospect', 'nouveaux prospects')}.`,
        liste: liste(
          ['Prospect', 'Filière souhaitée', 'Source', 'Téléphone', 'Le'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.filiereSouhaitee ?? '—',
            ligne.sourceConnaissance ?? '—',
            ligne.personne.telephone ?? '—',
            date(ligne.personne.dateEnregistrement),
          ]),
        ),
      };
    },
  },
  {
    id: 'relances-periode-par-agent',
    domaine: 'Admissions',
    question: 'Combien de relances chaque agent a-t-il faites ?',
    motsCles: [
      'relances',
      'appels',
      'agent',
      'qui a relancé',
      'suivi',
      'activité',
    ],
    droits: D.prospects,
    periode: true,
    ecran: ECRAN_PROSPECTS,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'semaine');
      const lignes = await contexte.prisma.prospectRelance.findMany({
        where: bornes ? { date: bornes } : {},
        select: { utilisateurNom: true, statutRelance: true },
      });
      const groupes = conversions(lignes, (ligne) => ligne.utilisateurNom);
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'relance')} par ${pluriel(groupes.length, 'agent')}.`,
        liste: liste(
          ['Agent', 'Relances', 'Conclues en conversion'],
          groupes.map(([agent, groupe]) => [
            agent,
            nb(groupe.total),
            nb(groupe.convertis),
          ]),
        ),
      };
    },
  },
  {
    id: 'prospects-jamais-relances',
    domaine: 'Admissions',
    question: 'Quels prospects n’ont jamais été relancés ?',
    motsCles: [
      'jamais relancé',
      'oublié',
      'pas appelé',
      'sans relance',
      'négligé',
    ],
    droits: D.prospects,
    ecran: ECRAN_PROSPECTS,
    async repondre({ prisma }) {
      const lignes = await prisma.prospect.findMany({
        where: {
          statutRelance: { in: ['A_RELANCER', 'RELANCE'] },
          relances: { none: {} },
        },
        include: {
          personne: {
            select: {
              nom: true,
              prenom: true,
              telephone: true,
              dateEnregistrement: true,
            },
          },
        },
        orderBy: { personne: { dateEnregistrement: 'asc' } },
      });
      return {
        texte: `${pluriel(lignes.length, 'prospect suivi n’a', 'prospects suivis n’ont')} encore jamais été relancé${lignes.length > 1 ? 's' : ''}.`,
        liste: liste(
          ['Prospect', 'Téléphone', 'Filière souhaitée', 'Enregistré le'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.personne.telephone ?? '—',
            ligne.filiereSouhaitee ?? '—',
            date(ligne.personne.dateEnregistrement),
          ]),
        ),
      };
    },
  },
  {
    id: 'relances-en-retard',
    domaine: 'Admissions',
    question: 'Quelles relances prévues sont en retard ?',
    motsCles: [
      'relance en retard',
      'date dépassée',
      'pas rappelé',
      'oubli',
      'prochaine relance',
    ],
    droits: D.prospects,
    ecran: ECRAN_PROSPECTS,
    async repondre({ prisma, maintenant }) {
      const suivis = await prisma.prospect.findMany({
        where: { statutRelance: { in: ['A_RELANCER', 'RELANCE'] } },
        include: {
          personne: { select: { nom: true, prenom: true, telephone: true } },
          relances: { orderBy: { date: 'desc' }, take: 1 },
        },
      });
      const lignes = suivis
        .filter(
          (prospect) =>
            prospect.relances[0]?.dateProchaineRelance &&
            prospect.relances[0].dateProchaineRelance < ilYA(maintenant, 1),
        )
        .sort(
          (a, b) =>
            a.relances[0].dateProchaineRelance!.getTime() -
            b.relances[0].dateProchaineRelance!.getTime(),
        );
      return {
        texte: `${pluriel(lignes.length, 'relance prévue a', 'relances prévues ont')} dépassé leur date.`,
        liste: liste(
          ['Prospect', 'Téléphone', 'Prévue le', 'Retard', 'Dernier échange'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.personne.telephone ?? '—',
            date(ligne.relances[0].dateProchaineRelance),
            `${nb(joursEntre(ligne.relances[0].dateProchaineRelance!, maintenant))} j`,
            ligne.relances[0].commentaire,
          ]),
        ),
      };
    },
  },
  {
    id: 'relances-semaine-a-venir',
    domaine: 'Admissions',
    question: 'Quelles relances sont prévues dans les 7 prochains jours ?',
    motsCles: [
      'à venir',
      'prévues',
      'semaine prochaine',
      'planning',
      'rappels',
    ],
    droits: D.prospects,
    ecran: ECRAN_PROSPECTS,
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.prospectRelance.findMany({
        where: {
          dateProchaineRelance: {
            gte: maintenant,
            lt: dansJours(maintenant, 7),
          },
          prospect: { statutRelance: { in: ['A_RELANCER', 'RELANCE'] } },
        },
        include: {
          prospect: {
            include: {
              personne: {
                select: { nom: true, prenom: true, telephone: true },
              },
            },
          },
        },
        orderBy: { dateProchaineRelance: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'relance prévue', 'relances prévues')} dans les 7 prochains jours.`,
        liste: liste(
          ['Le', 'Prospect', 'Téléphone', 'Prévue par'],
          lignes.map((ligne) => [
            date(ligne.dateProchaineRelance),
            nom(ligne.prospect.personne),
            ligne.prospect.personne.telephone ?? '—',
            ligne.utilisateurNom,
          ]),
        ),
      };
    },
  },
  {
    id: 'conversion-par-source',
    domaine: 'Admissions',
    question:
      'Quelle source de connaissance amène le plus d’inscriptions (taux de conversion) ?',
    motsCles: [
      'source',
      'conversion',
      'efficace',
      'publicité',
      'radio',
      'facebook',
      'bouche à oreille',
      'marketing',
    ],
    droits: D.prospects,
    ecran: ECRAN_PROSPECTS,
    async repondre({ prisma }) {
      const lignes = await prisma.prospect.findMany({
        select: { sourceConnaissance: true, statutRelance: true },
      });
      const groupes = conversions(lignes, (ligne) => ligne.sourceConnaissance);
      return {
        texte: `Taux de conversion des ${nb(lignes.length)} prospects, selon la façon dont ils ont connu l'établissement.`,
        liste: liste(
          ['Source', 'Prospects', 'Convertis', 'Taux'],
          groupes.map(([source, groupe]) => [
            source,
            nb(groupe.total),
            nb(groupe.convertis),
            pourcent(groupe.convertis, groupe.total),
          ]),
        ),
      };
    },
  },
  {
    id: 'conversion-par-filiere',
    domaine: 'Admissions',
    question: 'Quelle filière souhaitée convertit le mieux les prospects ?',
    motsCles: ['conversion', 'filière', 'taux', 'attractive', 'transformés'],
    droits: D.prospects,
    ecran: ECRAN_PROSPECTS,
    async repondre({ prisma }) {
      const lignes = await prisma.prospect.findMany({
        select: { filiereSouhaitee: true, statutRelance: true },
      });
      const groupes = conversions(lignes, (ligne) => ligne.filiereSouhaitee);
      return {
        texte: `Taux de conversion des prospects par filière souhaitée.`,
        liste: liste(
          ['Filière', 'Prospects', 'Convertis', 'Taux'],
          groupes.map(([filiere, groupe]) => [
            filiere,
            nb(groupe.total),
            nb(groupe.convertis),
            pourcent(groupe.convertis, groupe.total),
          ]),
        ),
      };
    },
  },
  {
    id: 'themes-discussion',
    domaine: 'Admissions',
    question: 'De quoi parlent le plus les prospects (thèmes de discussion) ?',
    motsCles: [
      'thèmes',
      'sujets',
      'questions des prospects',
      'préoccupations',
      'discussion',
    ],
    droits: D.prospects,
    periode: true,
    ecran: ECRAN_PROSPECTS,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'tout');
      const lignes = await contexte.prisma.themeDiscussion.findMany({
        where: bornes ? { date: bornes } : {},
        select: { theme: true },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'thème abordé', 'thèmes abordés')} avec les prospects.`,
        liste: tableauRepartition(
          'Thème',
          lignes.map((ligne) => ligne.theme),
        ),
      };
    },
  },
  {
    id: 'intentions-prospects',
    domaine: 'Admissions',
    question: 'Quelles intentions les prospects ont-ils exprimées ?',
    motsCles: ['intention', 'décidé', 'hésite', 'motivation', 'projet'],
    droits: D.prospects,
    ecran: ECRAN_PROSPECTS,
    async repondre({ prisma }) {
      const lignes = await prisma.prospect.findMany({
        where: { statutRelance: { in: ['A_RELANCER', 'RELANCE'] } },
        select: { intention: true },
      });
      return {
        texte: `Intentions des ${nb(lignes.length)} prospects encore suivis.`,
        liste: tableauRepartition(
          'Intention',
          lignes.map((ligne) => ligne.intention),
        ),
      };
    },
  },
  {
    id: 'prospects-par-quartier',
    domaine: 'Admissions',
    question: 'De quels quartiers et villes viennent les prospects ?',
    motsCles: [
      'quartier',
      'ville',
      'zone',
      'géographique',
      'habitent',
      'provenance',
    ],
    droits: D.prospects,
    ecran: ECRAN_PROSPECTS,
    async repondre({ prisma }) {
      const lignes = await prisma.prospect.findMany({
        select: { personne: { select: { quartier: true, ville: true } } },
      });
      return {
        texte: `Provenance des ${nb(lignes.length)} prospects.`,
        liste: tableauRepartition(
          'Quartier, ville',
          lignes.map((ligne) =>
            [ligne.personne.quartier, ligne.personne.ville]
              .filter(Boolean)
              .join(', '),
          ),
        ),
      };
    },
  },
  {
    id: 'prospects-convertis-periode',
    domaine: 'Admissions',
    question: 'Quels prospects se sont inscrits récemment ?',
    motsCles: [
      'convertis',
      'inscrits',
      'récemment',
      'devenus étudiants',
      'succès',
    ],
    droits: D.prospects,
    periode: true,
    ecran: ECRAN_PROSPECTS,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.prospectRelance.findMany({
        where: {
          statutRelance: 'CONVERTI',
          ...(bornes ? { date: bornes } : {}),
        },
        include: {
          prospect: {
            include: { personne: { select: { nom: true, prenom: true } } },
          },
        },
        orderBy: { date: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'prospect converti', 'prospects convertis')}.`,
        liste: liste(
          ['Prospect', 'Filière souhaitée', 'Converti le', 'Par'],
          lignes.map((ligne) => [
            nom(ligne.prospect.personne),
            ligne.prospect.filiereSouhaitee ?? '—',
            date(ligne.date),
            ligne.utilisateurNom,
          ]),
        ),
      };
    },
  },
];

const futurs: Question[] = [
  {
    id: 'futurs-periode',
    domaine: 'Admissions',
    question:
      'Combien de lycéens se sont inscrits sur le formulaire sur une période ?',
    motsCles: ['lycéens', 'formulaire', 'futurs étudiants', 'nouveaux', 'site'],
    droits: D.prospects,
    periode: true,
    ecran: ECRAN_FUTURS,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.futurEtudiant.findMany({
        where: bornes ? { dateEnregistrement: bornes } : {},
        orderBy: { dateEnregistrement: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'futur étudiant', 'futurs étudiants')} enregistré${lignes.length > 1 ? 's' : ''}.`,
        liste: liste(
          ['Nom', 'Lycée', 'Série', 'Filière souhaitée', 'Le'],
          lignes.map((ligne) => [
            nom(ligne),
            ligne.ecole,
            ligne.serie,
            ligne.filiereSouhaitee,
            date(ligne.dateEnregistrement),
          ]),
        ),
      };
    },
  },
  {
    id: 'futurs-par-sexe',
    domaine: 'Admissions',
    question: 'Combien de filles et de garçons parmi les futurs étudiants ?',
    motsCles: ['filles', 'garçons', 'sexe', 'genre', 'femmes', 'hommes'],
    droits: D.prospects,
    ecran: ECRAN_FUTURS,
    async repondre({ prisma }) {
      const lignes = await prisma.futurEtudiant.findMany({
        select: { sexe: true },
      });
      return {
        texte: `Répartition des ${nb(lignes.length)} futurs étudiants.`,
        liste: tableauRepartition(
          'Sexe',
          lignes.map((ligne) =>
            ligne.sexe === 'F'
              ? 'Filles'
              : ligne.sexe === 'M'
                ? 'Garçons'
                : ligne.sexe,
          ),
        ),
      };
    },
  },
  {
    id: 'futurs-par-origine',
    domaine: 'Admissions',
    question:
      'D’où viennent les inscriptions au formulaire (salon, site, visite de lycée…) ?',
    motsCles: ['origine', 'salon', 'site', 'visite', 'campagne', 'canal'],
    droits: D.prospects,
    ecran: ECRAN_FUTURS,
    async repondre({ prisma }) {
      const lignes = await prisma.futurEtudiant.findMany({
        select: { origine: true },
      });
      return {
        texte: `Origine des ${nb(lignes.length)} futurs étudiants.`,
        liste: tableauRepartition(
          'Origine',
          lignes.map((ligne) => ligne.origine),
        ),
      };
    },
  },
  {
    id: 'futurs-taux-contact',
    domaine: 'Admissions',
    question: 'Quelle part des futurs étudiants a déjà été contactée ?',
    motsCles: ['contactés', 'appelés', 'taux', 'suivi', 'reste à appeler'],
    droits: D.prospects,
    ecran: ECRAN_FUTURS,
    async repondre({ prisma }) {
      const [total, contactes] = await Promise.all([
        prisma.futurEtudiant.count(),
        prisma.futurEtudiant.count({ where: { contacte: true } }),
      ]);
      return {
        texte: `${nb(contactes)} futurs étudiants sur ${nb(total)} ont été contactés (${pourcent(contactes, total)}) ; ${nb(total - contactes)} restent à appeler.`,
        chiffres: [
          { libelle: 'Contactés', valeur: nb(contactes) },
          { libelle: 'À contacter', valeur: nb(total - contactes) },
        ],
      };
    },
  },
  {
    id: 'futurs-par-classe-lycee',
    domaine: 'Admissions',
    question: 'En quelle classe de lycée sont les futurs étudiants ?',
    motsCles: ['terminale', 'première', 'classe', 'lycée', 'bac'],
    droits: D.prospects,
    ecran: ECRAN_FUTURS,
    async repondre({ prisma }) {
      const lignes = await prisma.futurEtudiant.findMany({
        select: { classe: true },
      });
      return {
        texte: `Classe actuelle des ${nb(lignes.length)} futurs étudiants.`,
        liste: tableauRepartition(
          'Classe',
          lignes.map((ligne) => ligne.classe),
        ),
      };
    },
  },
];

const bourses: Question[] = [
  {
    id: 'demandes-bourse-par-niveau',
    domaine: 'Bourses',
    question:
      'Combien de demandes de bourse par niveau demandé et par statut ?',
    motsCles: [
      'niveau',
      'première année',
      'deuxième année',
      'statut',
      'demandes',
    ],
    droits: D.bourses,
    ecran: ECRAN_BOURSES,
    async repondre({ prisma }) {
      const lignes = await prisma.demandeBourse.findMany({
        select: { niveauDemande: true, statut: true },
      });
      return {
        texte: `${pluriel(lignes.length, 'demande de bourse', 'demandes de bourse')}.`,
        liste: tableauRepartition(
          'Niveau et statut',
          lignes.map(
            (ligne) =>
              `${libelle(ligne.niveauDemande)} — ${libelle(ligne.statut)}`,
          ),
        ),
      };
    },
  },
  {
    id: 'demandes-bourse-par-filiere',
    domaine: 'Bourses',
    question:
      'Quelles filières les candidats boursiers demandent-ils, et avec quel taux d’acceptation ?',
    motsCles: ['filière', 'boursiers', 'demandée', 'acceptation', 'candidats'],
    droits: D.bourses,
    ecran: ECRAN_BOURSES,
    async repondre({ prisma }) {
      const lignes = await prisma.demandeBourse.findMany({
        select: { filiereSouhaitee: true, statut: true },
      });
      const groupes = new Map<
        string,
        { total: number; acceptees: number; refusees: number }
      >();
      for (const ligne of lignes) {
        const groupe = groupes.get(ligne.filiereSouhaitee) ?? {
          total: 0,
          acceptees: 0,
          refusees: 0,
        };
        groupe.total += 1;
        if (ligne.statut === 'ACCEPTEE') groupe.acceptees += 1;
        if (ligne.statut === 'REFUSEE') groupe.refusees += 1;
        groupes.set(ligne.filiereSouhaitee, groupe);
      }
      return {
        texte: `Demandes de bourse par filière souhaitée.`,
        liste: liste(
          [
            'Filière',
            'Demandes',
            'Acceptées',
            'Refusées',
            'Taux d’acceptation',
          ],
          [...groupes.entries()]
            .sort((a, b) => b[1].total - a[1].total)
            .map(([filiere, groupe]) => [
              filiere,
              nb(groupe.total),
              nb(groupe.acceptees),
              nb(groupe.refusees),
              pourcent(groupe.acceptees, groupe.acceptees + groupe.refusees),
            ]),
        ),
      };
    },
  },
  {
    id: 'entretiens-sans-decision',
    domaine: 'Bourses',
    question:
      'Quels candidats ont passé l’entretien mais attendent encore une décision ?',
    motsCles: [
      'sans décision',
      'attente',
      'entretien passé',
      'délibération',
      'réponse',
    ],
    droits: D.bourses,
    ecran: ECRAN_BOURSES,
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.demandeBourse.findMany({
        where: {
          dateEntretien: { lt: maintenant },
          statut: { in: ['ENTRETIEN_PROGRAMME', 'EN_DELIBERATION'] },
        },
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: { dateEntretien: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'candidat attend', 'candidats attendent')} une décision après l'entretien.`,
        liste: liste(
          ['Candidat', 'Filière', 'Entretien le', 'Attente', 'Statut'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.filiereSouhaitee,
            date(ligne.dateEntretien),
            `${nb(joursEntre(ligne.dateEntretien!, maintenant))} j`,
            libelle(ligne.statut),
          ]),
        ),
      };
    },
  },
  {
    id: 'demandes-bourse-periode',
    domaine: 'Bourses',
    question:
      'Combien de demandes de bourse ont été déposées sur une période ?',
    motsCles: [
      'déposées',
      'nouvelles demandes',
      'dépôt',
      'candidatures',
      'période',
    ],
    droits: D.bourses,
    periode: true,
    ecran: ECRAN_BOURSES,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.demandeBourse.findMany({
        where: bornes ? { dateDepot: bornes } : {},
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: { dateDepot: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'demande déposée', 'demandes déposées')}.`,
        liste: liste(
          ['Candidat', 'Niveau', 'Filière', 'Déposée le', 'Statut'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            libelle(ligne.niveauDemande),
            ligne.filiereSouhaitee,
            date(ligne.dateDepot),
            libelle(ligne.statut),
          ]),
        ),
      };
    },
  },
  {
    id: 'decisions-bourse-periode',
    domaine: 'Bourses',
    question: 'Quelles décisions de bourse ont été prises sur une période ?',
    motsCles: [
      'décisions',
      'acceptées',
      'refusées',
      'résultats',
      'jury',
      'période',
    ],
    droits: D.bourses,
    periode: true,
    ecran: ECRAN_BOURSES,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.demandeBourse.findMany({
        where: {
          statut: { in: ['ACCEPTEE', 'REFUSEE'] },
          dateDecision: bornes ?? { not: null },
        },
        include: {
          personne: { select: { nom: true, prenom: true } },
          typeBourse: { select: { nom: true } },
        },
        orderBy: { dateDecision: 'desc' },
      });
      const acceptees = lignes.filter(
        (ligne) => ligne.statut === 'ACCEPTEE',
      ).length;
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'décision')} : ${nb(acceptees)} acceptée${acceptees > 1 ? 's' : ''} et ${nb(lignes.length - acceptees)} refusée${lignes.length - acceptees > 1 ? 's' : ''}.`,
        liste: liste(
          ['Candidat', 'Filière', 'Décision', 'Bourse', 'Le'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.filiereSouhaitee,
            libelle(ligne.statut),
            ligne.typeBourse?.nom ?? '—',
            date(ligne.dateDecision),
          ]),
        ),
      };
    },
  },
  {
    id: 'demandes-bourse-anciennes',
    domaine: 'Bourses',
    question: 'Quelles demandes de bourse attendent depuis plus d’un mois ?',
    motsCles: [
      'attendent',
      'longtemps',
      'un mois',
      'anciennes',
      'bloquées',
      'retard',
    ],
    droits: D.bourses,
    ecran: ECRAN_BOURSES,
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.demandeBourse.findMany({
        where: {
          statut: {
            in: ['EN_ATTENTE', 'ENTRETIEN_PROGRAMME', 'EN_DELIBERATION'],
          },
          dateDepot: { lt: ilYA(maintenant, 30) },
        },
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: { dateDepot: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'demande attend', 'demandes attendent')} depuis plus de 30 jours.`,
        liste: liste(
          ['Candidat', 'Filière', 'Déposée le', 'Attente', 'Statut'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.filiereSouhaitee,
            date(ligne.dateDepot),
            `${nb(joursEntre(ligne.dateDepot, maintenant))} j`,
            libelle(ligne.statut),
          ]),
        ),
      };
    },
  },
  {
    id: 'demandes-sans-frais-depot',
    domaine: 'Bourses',
    question: 'Quels candidats boursiers n’ont pas payé les frais de dépôt ?',
    motsCles: ['frais de dépôt', 'pas payé', 'impayé', 'dépôt', 'candidats'],
    droits: [...D.bourses, ...D.paiements],
    ecran: ECRAN_BOURSES,
    async repondre({ prisma }) {
      const lignes = await prisma.demandeBourse.findMany({
        where: {
          statut: { not: 'REFUSEE' },
          paiements: {
            none: { typePaiement: 'FRAIS_DEPOT', annulation: { is: null } },
          },
        },
        include: {
          personne: { select: { nom: true, prenom: true, telephone: true } },
        },
        orderBy: { dateDepot: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'candidat n’a', 'candidats n’ont')} pas encore payé les frais de dépôt.`,
        liste: liste(
          ['Candidat', 'Téléphone', 'Filière', 'Déposée le', 'Statut'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.personne.telephone ?? '—',
            ligne.filiereSouhaitee,
            date(ligne.dateDepot),
            libelle(ligne.statut),
          ]),
        ),
      };
    },
  },
  {
    id: 'boursiers-inscrits-par-type',
    domaine: 'Bourses',
    question:
      'Combien de boursiers sont inscrits cette année, par type de bourse ?',
    motsCles: [
      'boursiers inscrits',
      'type de bourse',
      'effectif',
      'cette année',
    ],
    droits: [...D.bourses, ...D.inscriptions],
    ecran: ECRAN_INSCRIPTIONS,
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      const lignes = await contexte.prisma.inscription.findMany({
        where: {
          ...(annee ? { anneeScolaire: annee } : {}),
          viaBourse: true,
          statut: { not: 'ABANDONNEE' },
        },
        select: {
          bourseRetireeLe: true,
          demandeBourse: { select: { typeBourse: { select: { nom: true } } } },
        },
      });
      return {
        texte: `${pluriel(lignes.length, 'boursier inscrit', 'boursiers inscrits')}${annee ? ` en ${annee}` : ''}.`,
        liste: tableauRepartition(
          'Type de bourse',
          lignes.map((ligne) =>
            ligne.bourseRetireeLe
              ? 'Bourse retirée'
              : ligne.demandeBourse?.typeBourse?.nom,
          ),
        ),
      };
    },
  },
  {
    id: 'echeances-bourse-a-venir',
    domaine: 'Bourses',
    question: 'Quelles échéances de bourse arrivent bientôt ?',
    motsCles: ['échéance', 'bourse', 'à venir', 'tranche', 'calendrier'],
    droits: [...D.bourses, ...D.paiements],
    ecran: ECRAN_BOURSES,
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.echeanceBourse.findMany({
        where: {
          dateEcheance: { gte: maintenant, lt: dansJours(maintenant, 45) },
        },
        include: { typeBourse: { select: { nom: true } } },
        orderBy: { dateEcheance: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'échéance de bourse', 'échéances de bourse')} dans les 45 prochains jours.`,
        liste: liste(
          ['Date', 'Bourse', 'Échéance', 'Montant attendu'],
          lignes.map((ligne) => [
            date(ligne.dateEcheance),
            ligne.typeBourse.nom,
            ligne.libelle,
            ligne.montantAttendu === null ? '—' : montant(ligne.montantAttendu),
          ]),
        ),
      };
    },
  },
  {
    id: 'boursiers-sous-moyenne',
    domaine: 'Bourses',
    question:
      'Quels boursiers ont une moyenne sous le minimum exigé par leur bourse ?',
    motsCles: [
      'sous la moyenne',
      'risque',
      'perdre la bourse',
      'moyenne minimale',
      'insuffisante',
    ],
    droits: [...D.bourses, ...D.jury],
    ecran: { libelle: 'Délibérations', chemin: '/academique/deliberations' },
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      const resultats = await contexte.prisma.resultatDeliberation.findMany({
        where: {
          moyenne: { not: null },
          inscription: {
            viaBourse: true,
            bourseRetireeLe: null,
            ...(annee ? { anneeScolaire: annee } : {}),
          },
        },
        include: {
          deliberation: { select: { semestre: true } },
          inscription: {
            select: {
              personne: { select: { nom: true, prenom: true } },
              demandeBourse: {
                select: {
                  typeBourse: { select: { nom: true, moyenneMinimale: true } },
                },
              },
            },
          },
        },
      });
      const lignes = resultats.filter((resultat) => {
        const minimum =
          resultat.inscription.demandeBourse?.typeBourse?.moyenneMinimale;
        return (
          minimum !== null &&
          minimum !== undefined &&
          Number(resultat.moyenne) < Number(minimum)
        );
      });
      return {
        texte: `${pluriel(lignes.length, 'résultat de boursier est', 'résultats de boursiers sont')} sous la moyenne minimale de leur bourse.`,
        liste: liste(
          ['Étudiant', 'Bourse', 'Semestre', 'Moyenne', 'Minimum'],
          lignes.map((ligne) => [
            nom(ligne.inscription.personne),
            ligne.inscription.demandeBourse?.typeBourse?.nom ?? '—',
            `S${ligne.deliberation.semestre}`,
            nb(Number(ligne.moyenne)),
            nb(
              Number(
                ligne.inscription.demandeBourse?.typeBourse?.moyenneMinimale,
              ),
            ),
          ]),
        ),
      };
    },
  },
];

// Les inscrits de l'année, avec ce qu'il faut pour les répartir.
async function inscritsAnnee(
  contexte: Contexte,
  where: Prisma.InscriptionWhereInput = {},
) {
  const annee = await anneeScolaireCourante(contexte);
  const lignes = await contexte.prisma.inscription.findMany({
    where: {
      ...(annee ? { anneeScolaire: annee } : {}),
      statut: { not: 'ABANDONNEE' },
      ...where,
    },
    include: {
      personne: {
        select: {
          nom: true,
          prenom: true,
          sexe: true,
          ville: true,
          dateNaissance: true,
          telephone: true,
          tuteurTelephone: true,
          photoUrl: true,
          matricule: true,
        },
      },
      filiereRef: { select: { nom: true, pole: { select: { nom: true } } } },
      classe: { include: { filiere: { select: { code: true } } } },
    },
    orderBy: { personne: { nom: 'asc' } },
  });
  return { annee, lignes };
}
const filiere = (ligne: {
  filiere: string;
  filiereRef: { nom: string } | null;
}) => ligne.filiereRef?.nom ?? ligne.filiere;
const sexe = (valeur: string | null) =>
  valeur === 'F' ? 'Femmes' : valeur === 'M' ? 'Hommes' : 'Non renseigné';

function croise(
  id: string,
  question: string,
  motsCles: string[],
  ligneDe: string,
  colonneDe: string,
  cleLigne: (
    ligne: Awaited<ReturnType<typeof inscritsAnnee>>['lignes'][number],
  ) => string,
  cleColonne: (
    ligne: Awaited<ReturnType<typeof inscritsAnnee>>['lignes'][number],
  ) => string,
): Question {
  return {
    id,
    domaine: 'Inscriptions',
    question,
    motsCles,
    droits: D.inscriptions,
    ecran: ECRAN_INSCRIPTIONS,
    async repondre(contexte) {
      const { annee, lignes } = await inscritsAnnee(contexte);
      const colonnes = repartition(lignes.map(cleColonne))
        .map(([valeur]) => valeur)
        .sort();
      const rangees = repartition(lignes.map(cleLigne)).map(
        ([valeur]) => valeur,
      );
      return {
        texte: `${pluriel(lignes.length, 'inscrit')}${annee ? ` en ${annee}` : ''}, par ${ligneDe.toLowerCase()} et ${colonneDe.toLowerCase()}.`,
        liste: liste(
          [ligneDe, ...colonnes, 'Total'],
          rangees.map((rangee) => {
            const siennes = lignes.filter(
              (ligne) => cleLigne(ligne) === rangee,
            );
            return [
              rangee,
              ...colonnes.map((colonne) =>
                nb(
                  siennes.filter((ligne) => cleColonne(ligne) === colonne)
                    .length,
                ),
              ),
              nb(siennes.length),
            ];
          }),
        ),
      };
    },
  };
}

const inscriptions: Question[] = [
  croise(
    'inscrits-classe-mode',
    'Combien de boursiers et d’inscrits en direct dans chaque classe ?',
    ['classe', 'boursiers', 'direct', 'mode', 'bourse'],
    'Classe',
    'Mode',
    (ligne) => (ligne.classe ? nomClasse(ligne.classe) : 'Sans classe'),
    (ligne) => (ligne.viaBourse ? 'Bourse' : 'Directe'),
  ),
  croise(
    'inscrits-niveau-sexe',
    'Combien de filles et de garçons à chaque niveau ?',
    ['filles', 'garçons', 'niveau', 'L1', 'L2', 'sexe'],
    'Niveau',
    'Sexe',
    (ligne) => ligne.niveau,
    (ligne) => sexe(ligne.personne.sexe),
  ),
  croise(
    'inscrits-filiere-niveau',
    'Combien d’inscrits par filière et par niveau ?',
    ['filière', 'niveau', 'tableau', 'croisé', 'effectifs', 'L1', 'L2'],
    'Filière',
    'Niveau',
    filiere,
    (ligne) => ligne.niveau,
  ),
  croise(
    'inscrits-filiere-sexe',
    'Combien de filles et de garçons dans chaque filière ?',
    ['filles', 'garçons', 'sexe', 'filière', 'parité', 'genre'],
    'Filière',
    'Sexe',
    filiere,
    (ligne) => sexe(ligne.personne.sexe),
  ),
  croise(
    'inscrits-filiere-mode',
    'Combien de boursiers et d’inscrits en direct dans chaque filière ?',
    ['boursiers', 'direct', 'mode', 'filière', 'bourse'],
    'Filière',
    'Mode',
    filiere,
    (ligne) => (ligne.viaBourse ? 'Bourse' : 'Directe'),
  ),
  croise(
    'inscrits-niveau-mode',
    'Combien de boursiers et d’inscrits en direct par niveau ?',
    ['boursiers', 'direct', 'niveau', 'L1', 'première année'],
    'Niveau',
    'Mode',
    (ligne) => ligne.niveau,
    (ligne) => (ligne.viaBourse ? 'Bourse' : 'Directe'),
  ),
  croise(
    'inscrits-classe-sexe',
    'Combien de filles et de garçons dans chaque classe ?',
    ['filles', 'garçons', 'classe', 'sexe'],
    'Classe',
    'Sexe',
    (ligne) => (ligne.classe ? nomClasse(ligne.classe) : 'Sans classe'),
    (ligne) => sexe(ligne.personne.sexe),
  ),
  {
    id: 'ages-inscrits',
    domaine: 'Inscriptions',
    question: 'Quel âge ont nos étudiants ?',
    motsCles: [
      'âge',
      'ans',
      'jeunes',
      'moyenne d’âge',
      'tranche d’âge',
      'plus âgé',
    ],
    droits: D.inscriptions,
    ecran: ECRAN_INSCRIPTIONS,
    async repondre(contexte) {
      const { lignes } = await inscritsAnnee(contexte);
      const ages = lignes
        .filter((ligne) => ligne.personne.dateNaissance)
        .map((ligne) =>
          age(ligne.personne.dateNaissance!, contexte.maintenant),
        );
      const tranche = (valeur: number) =>
        valeur < 18
          ? 'Moins de 18 ans'
          : valeur <= 20
            ? '18 à 20 ans'
            : valeur <= 23
              ? '21 à 23 ans'
              : valeur <= 26
                ? '24 à 26 ans'
                : 'Plus de 26 ans';
      return {
        texte: `Âge moyen : ${moyenne(ages) === null ? '—' : `${nb(moyenne(ages)!)} ans`} (${nb(ages.length)} dates de naissance connues sur ${nb(lignes.length)}).`,
        liste: tableauRepartition('Âge', ages.map(tranche)),
      };
    },
  },
  {
    id: 'inscriptions-periode',
    domaine: 'Inscriptions',
    question: 'Combien d’inscriptions a-t-on enregistrées sur une période ?',
    motsCles: [
      'inscriptions',
      'nouveaux inscrits',
      'enregistrées',
      'semaine',
      'période',
    ],
    droits: D.inscriptions,
    periode: true,
    ecran: ECRAN_INSCRIPTIONS,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'semaine');
      const lignes = await contexte.prisma.inscription.findMany({
        where: bornes ? { dateInscription: bornes } : {},
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: { dateInscription: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'inscription')}.`,
        liste: liste(
          ['Étudiant', 'Niveau', 'Filière', 'Mode', 'Le'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.niveau,
            ligne.filiere,
            ligne.viaBourse ? 'Bourse' : 'Directe',
            date(ligne.dateInscription),
          ]),
        ),
      };
    },
  },
  {
    id: 'inscriptions-par-mois',
    domaine: 'Inscriptions',
    question: 'Comment les inscriptions ont-elles évolué mois par mois ?',
    motsCles: ['évolution', 'mois par mois', 'rythme', 'tendance', 'courbe'],
    droits: D.inscriptions,
    ecran: ECRAN_INSCRIPTIONS,
    async repondre(contexte) {
      const { annee, lignes } = await inscritsAnnee(contexte);
      const mois = totauxPar(
        lignes,
        (ligne) => ligne.dateInscription.toISOString().slice(0, 7),
        () => 1,
      ).sort((a, b) => a[0].localeCompare(b[0]));
      return {
        texte: `Inscriptions${annee ? ` de ${annee}` : ''}, mois par mois.`,
        liste: liste(
          ['Mois', 'Inscriptions'],
          mois.map(([cle, , nombre]) => [
            cle.split('-').reverse().join('/'),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'comparaison-annee-precedente',
    domaine: 'Inscriptions',
    question: 'A-t-on plus ou moins d’inscrits que l’an dernier ?',
    motsCles: [
      'an dernier',
      'année précédente',
      'comparaison',
      'évolution',
      'hausse',
      'baisse',
    ],
    droits: D.inscriptions,
    ecran: ECRAN_INSCRIPTIONS,
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Aucune année scolaire en cours.' };
      const [debut] = annee.split('-').map(Number);
      const precedente = `${debut - 1}-${debut}`;
      const [courant, avant] = await Promise.all([
        contexte.prisma.inscription.count({
          where: { anneeScolaire: annee, statut: { not: 'ABANDONNEE' } },
        }),
        contexte.prisma.inscription.count({
          where: { anneeScolaire: precedente, statut: { not: 'ABANDONNEE' } },
        }),
      ]);
      return {
        texte: avant
          ? `${nb(courant)} inscrits en ${annee}, contre ${nb(avant)} en ${precedente} : ${courant >= avant ? 'hausse' : 'baisse'} de ${nb(Math.abs(courant - avant))} (${pourcent(Math.abs(courant - avant), avant)}).`
          : `${nb(courant)} inscrits en ${annee} ; aucune inscription enregistrée en ${precedente}.`,
        chiffres: [
          { libelle: annee, valeur: nb(courant) },
          { libelle: precedente, valeur: nb(avant) },
        ],
      };
    },
  },
  {
    id: 'inscrits-coordonnees-manquantes',
    domaine: 'Inscriptions',
    question: 'Quels inscrits n’ont ni téléphone ni téléphone de tuteur ?',
    motsCles: [
      'téléphone',
      'injoignable',
      'contact manquant',
      'tuteur',
      'coordonnées',
    ],
    droits: D.inscriptions,
    ecran: ECRAN_INSCRIPTIONS,
    async repondre(contexte) {
      const { lignes } = await inscritsAnnee(contexte, {
        personne: { telephone: null, tuteurTelephone: null },
      });
      return {
        texte: `${pluriel(lignes.length, 'inscrit n’a', 'inscrits n’ont')} aucun numéro de téléphone enregistré.`,
        liste: liste(
          ['Étudiant', 'Niveau', 'Filière'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.niveau,
            filiere(ligne),
          ]),
        ),
      };
    },
  },
  {
    id: 'inscrits-sans-photo',
    domaine: 'Inscriptions',
    question: 'Quels inscrits n’ont pas encore de photo d’identité ?',
    motsCles: ['photo', 'sans photo', 'carte', 'portrait', 'identité'],
    droits: [...D.inscriptions, ...D.cartes],
    ecran: ECRAN_INSCRIPTIONS,
    async repondre(contexte) {
      const { lignes } = await inscritsAnnee(contexte, {
        personne: { photoUrl: null },
      });
      return {
        texte: `${pluriel(lignes.length, 'inscrit n’a', 'inscrits n’ont')} pas de photo : leur carte ne peut pas être imprimée.`,
        liste: liste(
          ['Étudiant', 'Classe', 'Matricule'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.classe ? nomClasse(ligne.classe) : 'Sans classe',
            ligne.personne.matricule ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'inscrits-sans-acces',
    domaine: 'Inscriptions',
    question:
      'Quels inscrits n’ont pas encore reçu leur code d’accès à l’espace étudiant ?',
    motsCles: [
      'code d’accès',
      'accès',
      'espace étudiant',
      'application',
      'pas reçu',
      'pas encore reçu',
      'sans code',
      'sans accès',
      'aucun accès',
      'fiche d’accès',
      'code',
    ],
    droits: ['view:people', 'view:enrollments'],
    ecran: { libelle: "Fiches d'accès", chemin: '/acces-etudiants' },
    async repondre(contexte) {
      const { lignes } = await inscritsAnnee(contexte, {
        personne: { compteEtudiant: { is: null } },
      });
      // Le code d'accès s'appuie sur le matricule : sans lui, il ne peut pas être créé.
      const sansMatricule = lignes.filter(
        (ligne) => !ligne.personne.matricule,
      ).length;
      return {
        texte: lignes.length
          ? `${pluriel(lignes.length, 'inscrit n’a', 'inscrits n’ont')} pas encore reçu de code d’accès${sansMatricule ? `, dont ${nb(sansMatricule)} sans matricule (le code ne peut pas encore être créé)` : ''}.`
          : 'Tous les inscrits ont reçu leur code d’accès.',
        liste: liste(
          ['Étudiant', 'Classe', 'Matricule'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.classe ? nomClasse(ligne.classe) : 'Sans classe',
            ligne.personne.matricule ?? 'Pas de matricule',
          ]),
        ),
      };
    },
  },
  {
    id: 'acces-non-actives',
    domaine: 'Inscriptions',
    question:
      'Quels codes d’accès remis n’ont pas encore été activés par les étudiants ?',
    motsCles: [
      'code remis',
      'pas activé',
      'non activé',
      'activation',
      'espace étudiant',
      'code d’accès',
      'code expiré',
    ],
    droits: ['view:people', 'view:enrollments'],
    ecran: { libelle: "Fiches d'accès", chemin: '/acces-etudiants' },
    async repondre(contexte) {
      const comptes = await contexte.prisma.compteEtudiant.findMany({
        where: { activeLe: null, desactiveLe: null },
        select: {
          codeCreeLe: true,
          codeExpireLe: true,
          personne: { select: { nom: true, prenom: true, matricule: true } },
        },
        orderBy: { personne: { nom: 'asc' } },
      });
      const expires = comptes.filter(
        (compte) =>
          compte.codeExpireLe && compte.codeExpireLe < contexte.maintenant,
      ).length;
      return {
        texte: comptes.length
          ? `${pluriel(comptes.length, 'étudiant a', 'étudiants ont')} un code d’accès sans avoir encore activé leur espace${expires ? `, dont ${nb(expires)} au code expiré (à renouveler depuis les fiches d’accès)` : ''}.`
          : 'Tous les codes remis ont été activés.',
        liste: liste(
          ['Étudiant', 'Matricule', 'Code remis le', 'Code'],
          comptes.map((compte) => [
            nom(compte.personne),
            compte.personne.matricule ?? '—',
            compte.codeCreeLe ? date(compte.codeCreeLe) : '—',
            compte.codeExpireLe && compte.codeExpireLe < contexte.maintenant
              ? 'Expiré'
              : 'Valable',
          ]),
        ),
      };
    },
  },
  {
    id: 'inscrits-sans-naissance',
    domaine: 'Inscriptions',
    question:
      'Quelles fiches d’étudiants sont incomplètes (date de naissance, sexe, ville) ?',
    motsCles: [
      'fiche incomplète',
      'date de naissance',
      'sexe',
      'ville',
      'informations manquantes',
      'qualité',
    ],
    droits: D.inscriptions,
    ecran: ECRAN_INSCRIPTIONS,
    async repondre(contexte) {
      const { lignes } = await inscritsAnnee(contexte, {
        personne: {
          OR: [{ dateNaissance: null }, { sexe: null }, { ville: null }],
        },
      });
      return {
        texte: `${pluriel(lignes.length, 'fiche d’inscrit est incomplète', 'fiches d’inscrits sont incomplètes')}.`,
        liste: liste(
          ['Étudiant', 'Date de naissance', 'Sexe', 'Ville'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.personne.dateNaissance ? 'Oui' : 'Manque',
            ligne.personne.sexe ? 'Oui' : 'Manque',
            ligne.personne.ville ? 'Oui' : 'Manque',
          ]),
        ),
      };
    },
  },
  {
    id: 'dossiers-par-filiere',
    domaine: 'Inscriptions',
    question: 'Quelle part des dossiers est complète, filière par filière ?',
    motsCles: ['dossiers complets', 'pièces', 'filière', 'taux', 'documents'],
    droits: D.inscriptions,
    ecran: ECRAN_INSCRIPTIONS,
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      const lignes = await contexte.prisma.inscription.findMany({
        where: {
          ...(annee ? { anneeScolaire: annee } : {}),
          statut: { not: 'ABANDONNEE' },
        },
        select: {
          filiere: true,
          filiereRef: { select: { nom: true } },
          elementsDossier: {
            where: { statut: { in: ['ATTENDU', 'MANQUANT'] } },
            select: { id: true },
          },
        },
      });
      const groupes = new Map<string, { total: number; complets: number }>();
      for (const ligne of lignes) {
        const groupe = groupes.get(filiere(ligne)) ?? { total: 0, complets: 0 };
        groupe.total += 1;
        if (!ligne.elementsDossier.length) groupe.complets += 1;
        groupes.set(filiere(ligne), groupe);
      }
      return {
        texte: `Dossiers complets, par filière.`,
        liste: liste(
          ['Filière', 'Complets', 'Incomplets', 'Taux'],
          [...groupes.entries()].map(([nomFiliere, groupe]) => [
            nomFiliere,
            nb(groupe.complets),
            nb(groupe.total - groupe.complets),
            pourcent(groupe.complets, groupe.total),
          ]),
        ),
      };
    },
  },
  {
    id: 'inscriptions-en-cours-anciennes',
    domaine: 'Inscriptions',
    question: 'Quelles inscriptions sont « en cours » depuis plus d’un mois ?',
    motsCles: ['en cours', 'pas finalisée', 'bloquée', 'un mois', 'inachevée'],
    droits: D.inscriptions,
    ecran: ECRAN_INSCRIPTIONS,
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.inscription.findMany({
        where: {
          statut: 'EN_COURS',
          dateInscription: { lt: ilYA(maintenant, 30) },
        },
        include: { personne: { select: { nom: true, prenom: true } } },
        orderBy: { dateInscription: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'inscription est', 'inscriptions sont')} « en cours » depuis plus de 30 jours.`,
        liste: liste(
          ['Étudiant', 'Niveau', 'Filière', 'Depuis le'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.niveau,
            ligne.filiere,
            date(ligne.dateInscription),
          ]),
        ),
      };
    },
  },
  {
    id: 'cartes-expirent-bientot',
    domaine: 'Inscriptions',
    question: 'Quelles cartes d’étudiant expirent dans le mois ?',
    motsCles: ['carte', 'expire', 'validité', 'renouveler', 'fin de validité'],
    droits: D.cartes,
    ecran: { libelle: 'Contrôle des cartes', chemin: '/cartes/controle' },
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.carteEtudiant.findMany({
        where: {
          active: true,
          valableJusquau: { gte: maintenant, lt: dansJours(maintenant, 30) },
        },
        include: {
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
        },
        orderBy: { valableJusquau: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'carte expire', 'cartes expirent')} dans les 30 prochains jours.`,
        liste: liste(
          ['Étudiant', 'Valable jusqu’au'],
          lignes.map((ligne) => [
            nom(ligne.inscription.personne),
            date(ligne.valableJusquau),
          ]),
        ),
      };
    },
  },
  {
    id: 'cartes-desactivees',
    domaine: 'Inscriptions',
    question: 'Quelles cartes d’étudiant ont été désactivées, et pourquoi ?',
    motsCles: ['carte désactivée', 'perdue', 'volée', 'bloquée', 'motif'],
    droits: D.cartes,
    ecran: { libelle: 'Contrôle des cartes', chemin: '/cartes/controle' },
    async repondre({ prisma }) {
      const lignes = await prisma.carteEtudiant.findMany({
        where: { active: false },
        include: {
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
        },
        orderBy: { desactiveeLe: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'carte désactivée', 'cartes désactivées')}.`,
        liste: liste(
          ['Étudiant', 'Désactivée le', 'Motif'],
          lignes.map((ligne) => [
            nom(ligne.inscription.personne),
            date(ligne.desactiveeLe),
            ligne.motifDesactivation ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'inscrits-sans-carte',
    domaine: 'Inscriptions',
    question: 'Quels inscrits n’ont pas encore de carte d’étudiant ?',
    motsCles: ['sans carte', 'pas de carte', 'carte à faire', 'imprimer'],
    droits: D.cartes,
    ecran: { libelle: 'Contrôle des cartes', chemin: '/cartes/controle' },
    async repondre(contexte) {
      const { lignes } = await inscritsAnnee(contexte, {
        cartes: { none: { active: true } },
      });
      return {
        texte: `${pluriel(lignes.length, 'inscrit n’a', 'inscrits n’ont')} pas de carte active.`,
        liste: liste(
          ['Étudiant', 'Classe', 'Photo'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.classe ? nomClasse(ligne.classe) : 'Sans classe',
            ligne.personne.photoUrl ? 'Oui' : 'Non',
          ]),
        ),
      };
    },
  },
  {
    id: 'espaces-etudiants-usage',
    domaine: 'Inscriptions',
    question:
      'Les étudiants utilisent-ils leur espace en ligne (connexions récentes) ?',
    motsCles: [
      'espace étudiant',
      'application',
      'connexion',
      'utilisent',
      'mobile',
      'actifs',
    ],
    droits: [...D.inscriptions, 'view:card-scan'],
    ecran: { libelle: 'Accès étudiants', chemin: '/acces-etudiants' },
    async repondre({ prisma, maintenant }) {
      const comptes = await prisma.compteEtudiant.findMany({
        where: { desactiveLe: null },
        select: { activeLe: true, derniereConnexion: true, bloqueJusqua: true },
      });
      const actives = comptes.filter((compte) => compte.activeLe);
      const semaine = actives.filter(
        (compte) =>
          compte.derniereConnexion &&
          compte.derniereConnexion >= ilYA(maintenant, 7),
      ).length;
      const mois = actives.filter(
        (compte) =>
          compte.derniereConnexion &&
          compte.derniereConnexion >= ilYA(maintenant, 30),
      ).length;
      const bloques = comptes.filter(
        (compte) => compte.bloqueJusqua && compte.bloqueJusqua > maintenant,
      ).length;
      return {
        texte: `${nb(actives.length)} espaces activés sur ${nb(comptes.length)} : ${nb(semaine)} connectés ces 7 derniers jours, ${nb(mois)} ces 30 derniers jours. ${pluriel(bloques, 'compte est', 'comptes sont')} bloqué${bloques > 1 ? 's' : ''} après des erreurs de mot de passe.`,
        chiffres: [
          { libelle: 'Activés', valeur: nb(actives.length) },
          { libelle: 'Connectés (7 j)', valeur: nb(semaine) },
          { libelle: 'Connectés (30 j)', valeur: nb(mois) },
          { libelle: 'Bloqués', valeur: nb(bloques) },
        ],
      };
    },
  },
  {
    id: 'changements-de-classe',
    domaine: 'Inscriptions',
    question: 'Quels étudiants ont changé de classe cette année ?',
    motsCles: [
      'changé de classe',
      'transfert',
      'déplacé',
      'réaffecté',
      'historique',
    ],
    droits: [...D.inscriptions, ...D.structure],
    ecran: { libelle: 'Classes', chemin: '/academique/classes' },
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      const historiques = await contexte.prisma.historiqueClasse.findMany({
        where: {
          au: { not: null },
          inscription: annee ? { anneeScolaire: annee } : {},
        },
        include: {
          classe: { include: { filiere: { select: { code: true } } } },
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
        },
        orderBy: { au: 'desc' },
      });
      return {
        texte: `${pluriel(historiques.length, 'changement de classe', 'changements de classe')}${annee ? ` en ${annee}` : ''}.`,
        liste: liste(
          ['Étudiant', 'Ancienne classe', 'Quittée le', 'Motif', 'Par'],
          historiques.map((ligne) => [
            nom(ligne.inscription.personne),
            nomClasse(ligne.classe),
            date(ligne.au),
            ligne.motif ?? '—',
            ligne.parNom ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'reinscriptions',
    domaine: 'Inscriptions',
    question:
      'Combien d’étudiants se sont réinscrits d’une année sur l’autre ?',
    motsCles: [
      'réinscrits',
      'réinscription',
      'anciens',
      'fidélité',
      'continuent',
    ],
    droits: D.inscriptions,
    ecran: ECRAN_INSCRIPTIONS,
    async repondre(contexte) {
      const { annee, lignes } = await inscritsAnnee(contexte);
      const anciens = await contexte.prisma.inscription.findMany({
        where: {
          personneId: { in: lignes.map((ligne) => ligne.personneId) },
          anneeScolaire: { not: annee ?? '' },
        },
        select: { personneId: true },
      });
      const reinscrits = new Set(anciens.map((ligne) => ligne.personneId));
      return {
        texte: `Sur ${pluriel(lignes.length, 'inscrit')}${annee ? ` en ${annee}` : ''}, ${nb(reinscrits.size)} avaient déjà été inscrits une année précédente (${pourcent(reinscrits.size, lignes.length)}).`,
      };
    },
  },
  {
    id: 'effectif-moyen-classe',
    domaine: 'Inscriptions',
    question:
      'Combien d’étudiants y a-t-il en moyenne par classe, et quelles classes sont les plus remplies ?',
    motsCles: [
      'moyenne par classe',
      'remplissage',
      'taux de remplissage',
      'capacité',
      'pleine',
    ],
    droits: [...D.inscriptions, ...D.structure],
    ecran: { libelle: 'Classes', chemin: '/academique/classes' },
    async repondre(contexte) {
      const { lignes } = await inscritsAnnee(contexte, {
        classeId: { not: null },
      });
      const groupes = totauxPar(
        lignes,
        (ligne) => (ligne.classe ? nomClasse(ligne.classe) : null),
        () => 1,
      );
      const capacites = new Map(
        lignes
          .filter((ligne) => ligne.classe)
          .map((ligne) => [nomClasse(ligne.classe!), ligne.classe!.capacite]),
      );
      return {
        texte: `${nb(groupes.length ? lignes.length / groupes.length : 0)} étudiants par classe en moyenne, sur ${pluriel(groupes.length, 'classe')}.`,
        liste: liste(
          ['Classe', 'Étudiants', 'Capacité', 'Remplissage'],
          groupes
            .sort((a, b) => b[2] - a[2])
            .map(([classe, , nombre]) => [
              classe,
              nb(nombre),
              capacites.get(classe) ? nb(capacites.get(classe)!) : '—',
              capacites.get(classe)
                ? pourcent(nombre, capacites.get(classe)!)
                : '—',
            ]),
        ),
      };
    },
  },
];

export const QUESTIONS_PLUS_ADMISSIONS: Question[] = [
  ...prospects,
  ...futurs,
  ...bourses,
  ...inscriptions,
];
