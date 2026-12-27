import { PIECE_MANQUANTE } from '../../common/pieces';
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
  quandResultat,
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
    domaine: 'Candidats',
    question:
      'Combien de personnes intéressées a-t-on notées sur une période ?',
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
    ecran: '/prospects',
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
        texte: `${quand}, ${pluriel(lignes.length, 'nouvelle personne intéressée', 'nouvelles personnes intéressées')}.`,
        liste: liste(
          [
            'Nom',
            'Filière souhaitée',
            'A connu l’école par',
            'Téléphone',
            'Le',
          ],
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
    domaine: 'Candidats',
    question: "Combien d'appels chaque collègue a-t-il faits ?",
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
    ecran: '/prospects',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'semaine');
      const lignes = await contexte.prisma.prospectRelance.findMany({
        where: bornes ? { date: bornes } : {},
        select: { utilisateurNom: true, statutRelance: true },
      });
      const groupes = conversions(lignes, (ligne) => ligne.utilisateurNom);
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'appel noté')} par ${pluriel(groupes.length, 'collègue')}.`,
        liste: liste(
          ['Collègue', 'Appels', 'S’inscrivent ensuite'],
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
    domaine: 'Candidats',
    question: "Quelles personnes intéressées n'a-t-on jamais rappelées ?",
    motsCles: [
      'jamais relancé',
      'oublié',
      'pas appelé',
      'sans relance',
      'négligé',
      'prospects',
      'relancés',
    ],
    droits: D.prospects,
    ecran: '/prospects',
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
        texte: `${pluriel(lignes.length, 'personne intéressée n’a', 'personnes intéressées n’ont')} encore jamais été rappelée${lignes.length > 1 ? 's' : ''}.`,
        liste: liste(
          ['Nom', 'Téléphone', 'Filière souhaitée', 'Notée le'],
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
    domaine: 'Candidats',
    question: 'Quels appels prévus sont en retard ?',
    motsCles: [
      'relance en retard',
      'date dépassée',
      'pas rappelé',
      'oubli',
      'prochaine relance',
      'relances',
      'prévues',
    ],
    droits: D.prospects,
    ecran: '/prospects',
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
        texte: `${pluriel(lignes.length, 'appel prévu est', 'appels prévus sont')} en retard.`,
        liste: liste(
          ['Nom', 'Téléphone', 'Prévu le', 'Retard', 'Dernier appel'],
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
    domaine: 'Candidats',
    question: 'Qui faut-il rappeler dans les 7 prochains jours ?',
    motsCles: [
      'à venir',
      'prévues',
      'semaine prochaine',
      'planning',
      'rappels',
      'relances',
    ],
    droits: D.prospects,
    ecran: '/prospects',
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
        texte: `${pluriel(lignes.length, 'appel prévu', 'appels prévus')} dans les 7 prochains jours.`,
        liste: liste(
          ['Le', 'Nom', 'Téléphone', 'Prévu par'],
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
    domaine: 'Candidats',
    question:
      "Qu'est-ce qui amène le plus d'inscriptions : radio, amis, internet… ?",
    motsCles: [
      'source',
      'conversion',
      'efficace',
      'publicité',
      'radio',
      'facebook',
      'bouche à oreille',
      'marketing',
      'connaissance',
      'taux',
    ],
    droits: D.prospects,
    ecran: '/prospects',
    async repondre({ prisma }) {
      const lignes = await prisma.prospect.findMany({
        select: { sourceConnaissance: true, statutRelance: true },
      });
      const groupes = conversions(lignes, (ligne) => ligne.sourceConnaissance);
      return {
        texte: `Combien de personnes intéressées s'inscrivent, selon la façon dont elles ont connu l'école.`,
        liste: liste(
          ['Par', 'Personnes', 'S’inscrivent', 'Part'],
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
    domaine: 'Candidats',
    question:
      "Pour quelle filière les personnes intéressées s'inscrivent-elles le plus ?",
    motsCles: [
      'conversion',
      'filière',
      'taux',
      'attractive',
      'transformés',
      'souhaitée',
      'convertit',
      'mieux',
      'prospects',
    ],
    droits: D.prospects,
    ecran: '/prospects',
    async repondre({ prisma }) {
      const lignes = await prisma.prospect.findMany({
        select: { filiereSouhaitee: true, statutRelance: true },
      });
      const groupes = conversions(lignes, (ligne) => ligne.filiereSouhaitee);
      return {
        texte: `Combien de personnes intéressées s'inscrivent, selon la filière souhaitée.`,
        liste: liste(
          ['Filière', 'Personnes', 'S’inscrivent', 'Part'],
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
    domaine: 'Candidats',
    question: 'De quoi parlent le plus les personnes intéressées ?',
    motsCles: [
      'thèmes',
      'sujets',
      'questions des prospects',
      'préoccupations',
      'discussion',
    ],
    droits: D.prospects,
    periode: true,
    ecran: '/prospects',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'tout');
      const lignes = await contexte.prisma.themeDiscussion.findMany({
        where: bornes ? { date: bornes } : {},
        select: { theme: true },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'sujet abordé', 'sujets abordés')} au téléphone.`,
        liste: tableauRepartition(
          'Sujet',
          lignes.map((ligne) => ligne.theme),
        ),
      };
    },
  },
  {
    id: 'intentions-prospects',
    domaine: 'Candidats',
    question: 'Que veulent les personnes intéressées ?',
    motsCles: [
      'intention',
      'décidé',
      'hésite',
      'motivation',
      'projet',
      'intentions',
      'prospects',
      'exprimées',
    ],
    droits: D.prospects,
    ecran: '/prospects',
    async repondre({ prisma }) {
      const lignes = await prisma.prospect.findMany({
        where: { statutRelance: { in: ['A_RELANCER', 'RELANCE'] } },
        select: { intention: true },
      });
      return {
        texte: `Ce que ${lignes.length > 1 ? 'veulent' : 'veut'} ${pluriel(lignes.length, 'personne')} encore à suivre.`,
        liste: tableauRepartition(
          'Pour',
          lignes.map((ligne) => ligne.intention),
        ),
      };
    },
  },
  {
    id: 'prospects-par-quartier',
    domaine: 'Candidats',
    question:
      'De quels quartiers et villes viennent les personnes intéressées ?',
    motsCles: [
      'quartier',
      'ville',
      'zone',
      'géographique',
      'habitent',
      'provenance',
      'prospects',
    ],
    droits: D.prospects,
    ecran: '/prospects',
    async repondre({ prisma }) {
      const lignes = await prisma.prospect.findMany({
        select: { personne: { select: { quartier: true, ville: true } } },
      });
      return {
        texte: `Où ${lignes.length > 1 ? 'habitent' : 'habite'} ${pluriel(lignes.length, 'personne intéressée')}.`,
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
    domaine: 'Candidats',
    question: 'Quelles personnes intéressées se sont inscrites récemment ?',
    motsCles: [
      'convertis',
      'inscrits',
      'récemment',
      'devenus étudiants',
      'succès',
      'prospects',
    ],
    droits: D.prospects,
    periode: true,
    ecran: '/prospects',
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
        texte: `${quand}, ${pluriel(lignes.length, 'personne s’inscrit', 'personnes s’inscrivent')}.`,
        liste: liste(
          ['Nom', 'Filière souhaitée', 'Le', 'Noté par'],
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
    domaine: 'Candidats',
    question:
      'Combien de lycéens ont laissé leur nom sur le site sur une période ?',
    motsCles: [
      'lycéens',
      'formulaire',
      'futurs étudiants',
      'nouveaux',
      'site',
      'inscrits',
    ],
    droits: D.prospects,
    periode: true,
    ecran: '/futurs-etudiants',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.futurEtudiant.findMany({
        where: bornes ? { dateEnregistrement: bornes } : {},
        orderBy: { dateEnregistrement: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'lycéen a laissé son nom', 'lycéens ont laissé leur nom')} sur le site.`,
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
    domaine: 'Candidats',
    question: 'Combien de filles et de garçons parmi les lycéens du site ?',
    motsCles: [
      'filles',
      'garçons',
      'sexe',
      'genre',
      'femmes',
      'hommes',
      'futurs',
      'étudiants',
    ],
    droits: D.prospects,
    ecran: '/futurs-etudiants',
    async repondre({ prisma }) {
      const lignes = await prisma.futurEtudiant.findMany({
        select: { sexe: true },
      });
      return {
        texte: `${pluriel(lignes.length, 'lycéen')} du site.`,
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
    domaine: 'Candidats',
    question:
      "Où les lycéens du site ont-ils entendu parler de l'école (salon, visite de lycée…) ?",
    motsCles: [
      'origine',
      'salon',
      'site',
      'visite',
      'campagne',
      'canal',
      'viennent',
      'inscriptions',
      'formulaire',
    ],
    droits: D.prospects,
    ecran: '/futurs-etudiants',
    async repondre({ prisma }) {
      const lignes = await prisma.futurEtudiant.findMany({
        select: { origine: true },
      });
      return {
        texte: `Où ${pluriel(lignes.length, 'lycéen a', 'lycéens ont')} entendu parler de l'école.`,
        liste: tableauRepartition(
          'Par',
          lignes.map((ligne) => ligne.origine),
        ),
      };
    },
  },
  {
    id: 'futurs-taux-contact',
    domaine: 'Candidats',
    question: 'Combien de lycéens du site a-t-on déjà appelés ?',
    motsCles: [
      'contactés',
      'appelés',
      'taux',
      'suivi',
      'reste à appeler',
      'part',
      'futurs',
      'étudiants',
      'contactée',
    ],
    droits: D.prospects,
    ecran: '/futurs-etudiants',
    async repondre({ prisma }) {
      const [total, contactes] = await Promise.all([
        prisma.futurEtudiant.count(),
        prisma.futurEtudiant.count({ where: { contacte: true } }),
      ]);
      return {
        texte: total
          ? `${nb(contactes)} lycéens du site sur ${nb(total)} ont été appelés ; il en reste ${nb(total - contactes)}.`
          : "Aucun lycéen n'a encore laissé son nom sur le site.",
        chiffres: [
          { libelle: 'Déjà appelés', valeur: nb(contactes) },
          { libelle: 'À appeler', valeur: nb(total - contactes) },
        ],
      };
    },
  },
  {
    id: 'futurs-par-classe-lycee',
    domaine: 'Candidats',
    question: 'En quelle classe sont les lycéens du site ?',
    motsCles: [
      'terminale',
      'première',
      'classe',
      'lycée',
      'bac',
      'futurs',
      'étudiants',
    ],
    droits: D.prospects,
    ecran: '/futurs-etudiants',
    async repondre({ prisma }) {
      const lignes = await prisma.futurEtudiant.findMany({
        select: { classe: true },
      });
      return {
        texte: `Classe de ${pluriel(lignes.length, 'lycéen')} du site.`,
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
    question: 'Où en sont les demandes de bourse, par niveau ?',
    motsCles: [
      'niveau',
      'première année',
      'deuxième année',
      'statut',
      'demandes',
      'demandé',
    ],
    droits: D.bourses,
    ecran: '/demandes',
    async repondre({ prisma }) {
      const lignes = await prisma.demandeBourse.findMany({
        select: { niveauDemande: true, statut: true },
      });
      return {
        texte: `${pluriel(lignes.length, 'demande de bourse', 'demandes de bourse')}.`,
        liste: tableauRepartition(
          'Niveau et réponse',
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
      'Dans quelles filières les demandes de bourse sont-elles le plus acceptées ?',
    motsCles: [
      'filière',
      'boursiers',
      'demandée',
      'acceptation',
      'candidats',
      'demandent',
      'taux',
    ],
    droits: D.bourses,
    ecran: '/demandes',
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
          ['Filière', 'Demandes', 'Acceptées', 'Refusées', 'Part acceptée'],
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
    ecran: '/demandes',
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
          ['Candidat', 'Filière', 'Entretien le', 'Attente', 'Où on en est'],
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
    ecran: '/demandes',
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
          ['Candidat', 'Niveau', 'Filière', 'Déposée le', 'Où on en est'],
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
    ecran: '/demandes',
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
    ecran: '/demandes',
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
          ['Candidat', 'Filière', 'Déposée le', 'Attente', 'Où on en est'],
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
    question: "Quels candidats à la bourse n'ont pas payé leur dossier ?",
    motsCles: [
      'frais de dépôt',
      'pas payé',
      'impayé',
      'dépôt',
      'candidats',
      'boursiers',
    ],
    droits: [...D.bourses, ...D.paiements],
    ecran: '/demandes',
    async repondre({ prisma }) {
      const lignes = await prisma.demandeBourse.findMany({
        where: {
          statut: { not: 'REFUSEE' },
          paiements: {
            none: { typePaiement: 'FRAIS_DEPOT', annulation: { is: null } },
          },
          // Ceux pour qui c'est gratuit n'ont rien à payer.
          elementsDossier: { none: { exception: { isNot: null } } },
        },
        include: {
          personne: { select: { nom: true, prenom: true, telephone: true } },
        },
        orderBy: { dateDepot: 'desc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'candidat n’a', 'candidats n’ont')} pas encore payé le dossier.`,
        liste: liste(
          ['Candidat', 'Téléphone', 'Filière', 'Déposée le', 'Où on en est'],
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
    ecran: '/academique/etudiants',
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
    question: 'Quels paiements des boursiers arrivent bientôt ?',
    motsCles: [
      'échéance',
      'bourse',
      'à venir',
      'tranche',
      'calendrier',
      'échéances',
    ],
    droits: [...D.bourses, ...D.paiements],
    ecran: '/demandes',
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.echeanceBourse.findMany({
        where: {
          dateEcheance: { gte: maintenant, lt: dansJours(maintenant, 45) },
        },
        include: { typeBourse: { select: { nom: true } } },
        orderBy: { dateEcheance: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'paiement de boursier est attendu', 'paiements de boursiers sont attendus')} dans les 45 prochains jours.`,
        liste: liste(
          ['Date', 'Bourse', 'Paiement', 'Montant attendu'],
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
    question: 'Quels boursiers ont une moyenne trop basse pour leur bourse ?',
    motsCles: [
      'sous la moyenne',
      'risque',
      'perdre la bourse',
      'moyenne minimale',
      'insuffisante',
      'minimum',
      'exigé',
    ],
    droits: [...D.bourses, ...D.jury],
    ecran: '/finances/scolarite?vue=confirmer',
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
        texte: `${pluriel(lignes.length, 'résultat de boursier est', 'résultats de boursiers sont')} trop bas pour garder la bourse.`,
        liste: liste(
          ['Étudiant', 'Bourse', 'Semestre', 'Moyenne', 'Il faut'],
          lignes.map((ligne) => [
            nom(ligne.inscription.personne),
            ligne.inscription.demandeBourse?.typeBourse?.nom ?? '—',
            quandResultat(ligne.deliberation.semestre),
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
    orderBy: [{ personne: { nom: 'asc' } }, { personne: { prenom: 'asc' } }],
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
    domaine: 'Étudiants',
    question,
    motsCles,
    droits: D.inscriptions,
    ecran: '/academique/etudiants',
    async repondre(contexte) {
      const { annee, lignes } = await inscritsAnnee(contexte);
      const colonnes = repartition(lignes.map(cleColonne))
        .map(([valeur]) => valeur)
        .sort();
      const rangees = repartition(lignes.map(cleLigne)).map(
        ([valeur]) => valeur,
      );
      return {
        texte: `${pluriel(lignes.length, 'étudiant')}${annee ? ` en ${annee}` : ''}, par ${ligneDe.toLowerCase()} et par ${colonneDe.toLowerCase()}.`,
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
    "Combien d'étudiants avec et sans bourse dans chaque classe ?",
    ['classe', 'boursiers', 'direct', 'mode', 'bourse'],
    'Classe',
    'Bourse',
    (ligne) => (ligne.classe ? nomClasse(ligne.classe) : 'Sans classe'),
    (ligne) => (ligne.viaBourse ? 'Avec bourse' : 'Sans bourse'),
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
    "Combien d'étudiants par filière et par niveau ?",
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
    "Combien d'étudiants avec et sans bourse dans chaque filière ?",
    ['boursiers', 'direct', 'mode', 'filière', 'bourse'],
    'Filière',
    'Bourse',
    filiere,
    (ligne) => (ligne.viaBourse ? 'Avec bourse' : 'Sans bourse'),
  ),
  croise(
    'inscrits-niveau-mode',
    "Combien d'étudiants avec et sans bourse à chaque niveau ?",
    ['boursiers', 'direct', 'niveau', 'L1', 'première année'],
    'Niveau',
    'Bourse',
    (ligne) => ligne.niveau,
    (ligne) => (ligne.viaBourse ? 'Avec bourse' : 'Sans bourse'),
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
    domaine: 'Étudiants',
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
    ecran: '/academique/etudiants',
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
        texte: ages.length
          ? `Les étudiants ont ${nb(Math.round(moyenne(ages)!))} ans en moyenne (${nb(ages.length)} dates de naissance connues sur ${nb(lignes.length)}).`
          : "Aucune date de naissance n'est notée.",
        liste: tableauRepartition('Âge', ages.map(tranche)),
      };
    },
  },
  {
    id: 'inscriptions-periode',
    domaine: 'Étudiants',
    question: "Combien d'inscriptions sur une période ?",
    motsCles: [
      'inscriptions',
      'nouveaux inscrits',
      'enregistrées',
      'semaine',
      'période',
    ],
    droits: D.inscriptions,
    periode: true,
    ecran: '/academique/etudiants',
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
          ['Étudiant', 'Niveau', 'Filière', 'Bourse', 'Le'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.niveau,
            ligne.filiere,
            ligne.viaBourse ? 'Oui' : 'Non',
            date(ligne.dateInscription),
          ]),
        ),
      };
    },
  },
  {
    id: 'inscriptions-par-mois',
    domaine: 'Étudiants',
    question: "Combien d'inscriptions mois par mois ?",
    motsCles: [
      'évolution',
      'mois par mois',
      'rythme',
      'tendance',
      'courbe',
      'évolué',
    ],
    droits: D.inscriptions,
    ecran: '/academique/etudiants',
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
    domaine: 'Étudiants',
    question: "A-t-on plus ou moins d'étudiants que l'an dernier ?",
    motsCles: [
      'an dernier',
      'année précédente',
      'comparaison',
      'évolution',
      'hausse',
      'baisse',
      'inscrits',
    ],
    droits: D.inscriptions,
    ecran: '/academique/etudiants',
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
          ? `${nb(courant)} étudiants en ${annee}, contre ${nb(avant)} en ${precedente} : ${courant >= avant ? 'hausse' : 'baisse'} de ${nb(Math.abs(courant - avant))} (${pourcent(Math.abs(courant - avant), avant)}).`
          : `${nb(courant)} étudiants en ${annee}. Aucun n'est noté pour ${precedente}.`,
        chiffres: [
          { libelle: annee, valeur: nb(courant) },
          { libelle: precedente, valeur: nb(avant) },
        ],
      };
    },
  },
  {
    id: 'inscrits-coordonnees-manquantes',
    domaine: 'Étudiants',
    question: "Quels étudiants n'ont aucun numéro de téléphone ?",
    motsCles: [
      'téléphone',
      'injoignable',
      'contact manquant',
      'tuteur',
      'coordonnées',
      'inscrits',
    ],
    droits: D.inscriptions,
    ecran: '/academique/etudiants',
    async repondre(contexte) {
      const { lignes } = await inscritsAnnee(contexte, {
        personne: { telephone: null, tuteurTelephone: null },
      });
      return {
        texte: `${pluriel(lignes.length, 'étudiant n’a', 'étudiants n’ont')} aucun numéro de téléphone.`,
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
    domaine: 'Étudiants',
    question: "Quels étudiants n'ont pas encore de photo ?",
    motsCles: [
      'photo',
      'sans photo',
      'carte',
      'portrait',
      'identité',
      'inscrits',
    ],
    droits: [...D.inscriptions, ...D.cartes],
    ecran: '/academique/etudiants?manque=photo',
    async repondre(contexte) {
      const { lignes } = await inscritsAnnee(contexte, {
        personne: { photoUrl: null },
      });
      return {
        texte: `${pluriel(lignes.length, 'étudiant n’a', 'étudiants n’ont')} pas encore de photo.`,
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
    domaine: 'Étudiants',
    question: "Quels étudiants n'ont pas encore leur code pour l'application ?",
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
      'inscrits',
    ],
    droits: ['view:people', 'view:enrollments'],
    ecran: '/acces-etudiants?vue=codes',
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
          ? `${pluriel(lignes.length, 'étudiant n’a', 'étudiants n’ont')} pas encore de code${sansMatricule ? `, dont ${nb(sansMatricule)} sans matricule (il faut d'abord payer l'inscription)` : ''}.`
          : 'Tous les étudiants ont leur code.',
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
    domaine: 'Étudiants',
    question:
      "Quels étudiants ont leur code mais n'ont pas encore ouvert l'application ?",
    motsCles: [
      'code remis',
      'pas activé',
      'non activé',
      'activation',
      'espace étudiant',
      'code d’accès',
      'code expiré',
      'codes',
      'activés',
    ],
    droits: ['view:people', 'view:enrollments'],
    ecran: '/acces-etudiants?vue=codes',
    async repondre(contexte) {
      const comptes = await contexte.prisma.compteEtudiant.findMany({
        where: { activeLe: null, desactiveLe: null },
        select: {
          codeCreeLe: true,
          codeExpireLe: true,
          personne: { select: { nom: true, prenom: true, matricule: true } },
        },
        orderBy: [
          { personne: { nom: 'asc' } },
          { personne: { prenom: 'asc' } },
        ],
      });
      const expires = comptes.filter(
        (compte) =>
          compte.codeExpireLe && compte.codeExpireLe < contexte.maintenant,
      ).length;
      return {
        texte: comptes.length
          ? `${pluriel(comptes.length, 'étudiant a', 'étudiants ont')} un code sans avoir encore ouvert l'application${expires ? `, dont ${nb(expires)} avec un code trop ancien, à refaire` : ''}.`
          : "Personne pour l'instant.",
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
    domaine: 'Étudiants',
    question:
      'À quelles fiches manque-t-il la date de naissance, le sexe ou la ville ?',
    motsCles: [
      'fiche incomplète',
      'date de naissance',
      'sexe',
      'ville',
      'informations manquantes',
      'qualité',
      'étudiants',
      'incomplètes',
    ],
    droits: D.inscriptions,
    ecran: '/academique/etudiants',
    async repondre(contexte) {
      const { lignes } = await inscritsAnnee(contexte, {
        personne: {
          OR: [{ dateNaissance: null }, { sexe: null }, { ville: null }],
        },
      });
      return {
        texte: `${pluriel(lignes.length, 'fiche d’étudiant est à compléter', 'fiches d’étudiants sont à compléter')}.`,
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
    domaine: 'Étudiants',
    question:
      'Dans quelles filières les étudiants ont-ils apporté toutes leurs pièces ?',
    motsCles: [
      'dossiers complets',
      'pièces',
      'filière',
      'taux',
      'documents',
      'part',
      'complète',
    ],
    droits: D.inscriptions,
    ecran: '/academique/etudiants?manque=pieces',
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
            where: PIECE_MANQUANTE,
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
        texte: `Étudiants qui ont apporté toutes leurs pièces, par filière.`,
        liste: liste(
          ['Filière', 'Tout apporté', 'Pièces manquantes', 'Part'],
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
    domaine: 'Étudiants',
    question: "Quelles inscriptions ne sont pas finies depuis plus d'un mois ?",
    motsCles: ['en cours', 'pas finalisée', 'bloquée', 'un mois', 'inachevée'],
    droits: D.inscriptions,
    ecran: '/academique/etudiants',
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
        texte: `${pluriel(lignes.length, 'inscription n’est', 'inscriptions ne sont')} pas finies après 30 jours.`,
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
    domaine: 'Étudiants',
    question: 'Quelles cartes d’étudiant expirent dans le mois ?',
    motsCles: ['carte', 'expire', 'validité', 'renouveler', 'fin de validité'],
    droits: D.cartes,
    ecran: '/acces-etudiants',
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
    domaine: 'Étudiants',
    question: 'Quelles cartes d’étudiant ont été désactivées, et pourquoi ?',
    motsCles: ['carte désactivée', 'perdue', 'volée', 'bloquée', 'motif'],
    droits: D.cartes,
    ecran: '/acces-etudiants',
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
          ['Étudiant', 'Désactivée le', 'Raison'],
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
    domaine: 'Étudiants',
    question: "Quels étudiants n'ont pas encore leur carte ?",
    motsCles: [
      'sans carte',
      'pas de carte',
      'carte à faire',
      'imprimer',
      'inscrits',
      'étudiant',
    ],
    droits: D.cartes,
    ecran: '/acces-etudiants',
    async repondre(contexte) {
      const { lignes } = await inscritsAnnee(contexte, {
        cartes: { none: { active: true } },
      });
      return {
        texte: `${pluriel(lignes.length, 'étudiant n’a', 'étudiants n’ont')} pas encore leur carte.`,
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
    domaine: 'Étudiants',
    question: "Les étudiants se servent-ils de l'application ?",
    motsCles: [
      'espace étudiant',
      'application',
      'connexion',
      'utilisent',
      'mobile',
      'actifs',
      'ligne',
      'connexions',
      'récentes',
    ],
    droits: [...D.inscriptions, 'view:card-scan'],
    ecran: '/acces-etudiants?vue=codes',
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
        texte: comptes.length
          ? `Sur ${pluriel(comptes.length, 'étudiant qui a reçu son code', 'étudiants qui ont reçu leur code')}, ${nb(actives.length)} ${actives.length > 1 ? 'ont' : 'a'} ouvert l'application.${actives.length ? ` ${pluriel(semaine, "s'en est servi", "s'en sont servis")} ces 7 derniers jours, ${nb(mois)} ces 30 derniers jours.` : ''}${bloques ? ` ${pluriel(bloques, 'compte est bloqué', 'comptes sont bloqués')} après des erreurs de mot de passe.` : ''}`
          : "Aucun étudiant n'a encore reçu de code.",
        chiffres: [
          { libelle: 'Ont ouvert l’application', valeur: nb(actives.length) },
          { libelle: 'Depuis 7 jours', valeur: nb(semaine) },
          { libelle: 'Depuis 30 jours', valeur: nb(mois) },
          { libelle: 'Comptes bloqués', valeur: nb(bloques) },
        ],
      };
    },
  },
  {
    id: 'changements-de-classe',
    domaine: 'Étudiants',
    question: 'Quels étudiants ont changé de classe cette année ?',
    motsCles: [
      'changé de classe',
      'transfert',
      'déplacé',
      'réaffecté',
      'historique',
    ],
    droits: [...D.inscriptions, ...D.structure],
    ecran: '/academique/classes',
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
          ['Étudiant', 'Ancienne classe', 'Quittée le', 'Raison', 'Par'],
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
    domaine: 'Étudiants',
    question: "Combien d'étudiants se sont réinscrits cette année ?",
    motsCles: [
      'réinscrits',
      'réinscription',
      'anciens',
      'fidélité',
      'continuent',
      'autre',
    ],
    droits: D.inscriptions,
    ecran: '/academique/etudiants',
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
        texte: `Sur ${pluriel(lignes.length, 'étudiant')}${annee ? ` en ${annee}` : ''}, ${nb(reinscrits.size)} étaient déjà là une autre année (${pourcent(reinscrits.size, lignes.length)}).`,
      };
    },
  },
  {
    id: 'effectif-moyen-classe',
    domaine: 'Étudiants',
    question: 'Quelles classes sont les plus remplies ?',
    motsCles: [
      'moyenne par classe',
      'remplissage',
      'taux de remplissage',
      'capacité',
      'pleine',
      'étudiants',
    ],
    droits: [...D.inscriptions, ...D.structure],
    ecran: '/academique/classes',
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
          ['Classe', 'Étudiants', 'Places', 'Places prises'],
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
