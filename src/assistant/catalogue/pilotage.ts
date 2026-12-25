import { CHAMPS_RECETTE, recettes } from '../../common/recettes';
import { peut } from '../../common/acteur';
import {
  aujourdhui,
  dateHeure,
  ENCAISSEMENTS,
  libelle,
  liste,
  montant,
  nb,
  pluriel,
  reponseRepartition,
  septDerniersJours,
  somme,
} from '../assistant.outils';
import { estPaiement, phraseRetraits } from './aides';
import { mouvements } from './finances';
import type { Chiffre, Question } from '../assistant.types';

// Vue d'ensemble de l'établissement, et questions réservées aux administrateurs.

const resteObligation = (element: {
  montantAttendu: unknown;
  paiements: Array<{ montant: unknown }>;
}) =>
  Math.max(
    0,
    Number(element.montantAttendu ?? 0) -
      somme(element.paiements.map((item) => item.montant)),
  );

export const QUESTIONS_PILOTAGE: Question[] = [
  {
    id: 'chiffres-cles',
    domaine: "L'école en bref",
    question: "Quels sont les chiffres importants de l'école ?",
    motsCles: [
      'chiffres',
      'clés',
      'synthèse',
      'résumé',
      'tableau de bord',
      'situation générale',
      'établissement',
    ],
    // Chacun ne reçoit que les cartes de la Vue d'ensemble attribuées à son poste.
    droits: [
      'view:dashboard-prospects',
      'view:dashboard-applications',
      'view:dashboard-applications-open',
      'view:dashboard-people',
      'view:dashboard-enrollments',
      'view:dashboard-collected',
      'view:dashboard-receivables',
    ],
    ecran: '/',
    async repondre(contexte) {
      const { prisma, acteur } = contexte;
      const voit = (zone: string) => peut(acteur, `view:dashboard-${zone}`);
      const chiffres: Chiffre[] = [];
      if (voit('prospects'))
        chiffres.push({
          libelle: 'Personnes intéressées à suivre',
          valeur: nb(
            await prisma.prospect.count({
              where: { statutRelance: { in: ['A_RELANCER', 'RELANCE'] } },
            }),
          ),
        });
      if (voit('applications'))
        chiffres.push({
          libelle: 'Demandes de bourse',
          valeur: nb(await prisma.demandeBourse.count()),
        });
      if (voit('applications-open'))
        chiffres.push({
          libelle: 'Demandes sans réponse',
          valeur: nb(
            await prisma.demandeBourse.count({
              where: {
                statut: {
                  in: ['EN_ATTENTE', 'ENTRETIEN_PROGRAMME', 'EN_DELIBERATION'],
                },
              },
            }),
          ),
        });
      if (voit('people'))
        chiffres.push({
          libelle: 'Étudiants',
          valeur: nb(
            await prisma.personne.count({
              where: {
                OR: [
                  { demandesBourse: { some: {} } },
                  { inscriptions: { some: {} } },
                ],
              },
            }),
          ),
        });
      if (voit('enrollments'))
        chiffres.push({
          libelle: 'Inscriptions',
          valeur: nb(await prisma.inscription.count()),
        });
      if (voit('collected'))
        chiffres.push({
          libelle: 'Encaissé depuis le début',
          valeur: montant((await mouvements(contexte)).total),
        });
      if (voit('receivables')) {
        const [obligations, situations] = await Promise.all([
          prisma.elementDossier.findMany({
            select: {
              montantAttendu: true,
              paiements: { select: { montant: true } },
            },
          }),
          contexte.situations(),
        ]);
        chiffres.push({
          libelle: 'Les étudiants doivent encore',
          valeur: montant(
            somme(obligations.map(resteObligation)) +
              somme(situations.map((item) => item.resteTotal)),
          ),
        });
      }
      return {
        texte: "Les chiffres importants de l'école.",
        chiffres,
      };
    },
  },
  {
    id: 'activite-du-jour',
    domaine: "L'école en bref",
    question: "Qu'est-ce qui a été fait aujourd'hui ?",
    motsCles: [
      'aujourd',
      'journée',
      'activité',
      'résumé',
      'bilan du jour',
      'enregistré',
    ],
    droits: ['view:daily-summary'],
    ecran: '/journee',
    async repondre({ prisma, maintenant }) {
      const jour = aujourdhui(maintenant);
      const [
        prospects,
        relances,
        demandes,
        inscriptions,
        paiements,
        candidatures,
      ] = await Promise.all([
        prisma.prospect.count({
          where: { personne: { dateEnregistrement: jour } },
        }),
        prisma.prospectRelance.count({ where: { date: jour } }),
        prisma.demandeBourse.count({ where: { dateDepot: jour } }),
        prisma.inscription.count({ where: { dateInscription: jour } }),
        prisma.paiement.findMany({
          where: {
            datePaiement: jour,
            typePaiement: { in: [...ENCAISSEMENTS, 'ANNULATION'] },
          },
          select: CHAMPS_RECETTE,
        }),
        prisma.candidaturePersonnel.count({ where: { dateDepot: jour } }),
      ]);
      const recus = recettes(paiements);
      const nombre = recus.filter(estPaiement).length;
      return {
        texte: `Aujourd'hui : ${pluriel(inscriptions, 'inscription')}, ${pluriel(demandes, 'demande')} de bourse et ${pluriel(nombre, 'paiement')}${nombre ? ` pour ${montant(somme(recus.map((item) => item.montant)))}` : ''}.${phraseRetraits(recus)}`,
        chiffres: [
          { libelle: 'Nouvelles personnes intéressées', valeur: nb(prospects) },
          { libelle: 'Appels', valeur: nb(relances) },
          { libelle: 'Demandes de bourse', valeur: nb(demandes) },
          { libelle: 'Inscriptions', valeur: nb(inscriptions) },
          { libelle: 'Paiements', valeur: nb(nombre) },
          { libelle: 'Candidatures', valeur: nb(candidatures) },
        ],
      };
    },
  },
  {
    id: 'tendance-6-mois',
    domaine: "L'école en bref",
    question: "Combien de demandes de bourse et d'inscriptions depuis 6 mois ?",
    motsCles: [
      'évolution',
      'tendance',
      '6 mois',
      'progression',
      'courbe',
      'évoluent',
    ],
    droits: ['view:dashboard-trend', 'view:reports'],
    ecran: '/',
    async repondre({ prisma, maintenant }) {
      const debut = new Date(
        Date.UTC(maintenant.getUTCFullYear(), maintenant.getUTCMonth() - 5, 1),
      );
      const [demandes, inscriptions] = await Promise.all([
        prisma.demandeBourse.findMany({
          where: { dateDepot: { gte: debut } },
          select: { dateDepot: true },
        }),
        prisma.inscription.findMany({
          where: { dateInscription: { gte: debut } },
          select: { dateInscription: true },
        }),
      ]);
      const lignes = Array.from({ length: 6 }, (_, index) => {
        const mois = new Date(
          Date.UTC(debut.getUTCFullYear(), debut.getUTCMonth() + index, 1),
        );
        const suivant = new Date(
          Date.UTC(mois.getUTCFullYear(), mois.getUTCMonth() + 1, 1),
        );
        const dans = (valeur: Date) => valeur >= mois && valeur < suivant;
        return [
          new Intl.DateTimeFormat('fr-FR', {
            month: 'long',
            year: 'numeric',
            timeZone: 'UTC',
          }).format(mois),
          nb(demandes.filter((item) => dans(item.dateDepot)).length),
          nb(inscriptions.filter((item) => dans(item.dateInscription)).length),
        ];
      });
      return {
        texte: `${pluriel(demandes.length, 'demande')} de bourse et ${pluriel(inscriptions.length, 'inscription')} sur les 6 derniers mois.`,
        liste: liste(['Mois', 'Demandes de bourse', 'Inscriptions'], lignes),
      };
    },
  },
  {
    id: 'utilisateurs-par-poste',
    domaine: "L'école en bref",
    question: 'Combien de collègues ont un compte, par poste ?',
    motsCles: [
      'utilisateur',
      'compte',
      'poste',
      'accès',
      'connexion',
      'comptes',
      'utilisateurs',
    ],
    droits: [],
    adminSeulement: true,
    ecran: '/parametres/utilisateurs',
    async repondre({ prisma }) {
      const comptes = await prisma.utilisateur.findMany({
        select: { role: true, poste: { select: { nom: true } } },
      });
      return reponseRepartition(
        `${pluriel(comptes.length, 'collègue a', 'collègues ont')} un compte.`,
        'Poste',
        comptes.map((item) =>
          item.role === 'admin' ? 'Administrateur' : item.poste?.nom,
        ),
        'Sans poste',
      );
    },
  },
  {
    id: 'derniere-sauvegarde',
    domaine: "L'école en bref",
    question: 'Quand a été faite la dernière copie de sécurité ?',
    motsCles: [
      'sauvegarde',
      'backup',
      'copie',
      'restauration',
      'lieu',
      'réussi',
    ],
    droits: [],
    adminSeulement: true,
    ecran: '/sauvegardes',
    async repondre({ prisma }) {
      const [derniere, reussie] = await Promise.all([
        prisma.sauvegarde.findFirst({ orderBy: { date: 'desc' } }),
        prisma.sauvegarde.findFirst({
          where: { statut: 'REUSSIE' },
          orderBy: { date: 'desc' },
        }),
      ]);
      if (!derniere)
        return { texte: "Aucune copie de sécurité n'a encore été faite." };
      return {
        texte: `Dernière copie le ${dateHeure(derniere.date)} : ${derniere.statut === 'REUSSIE' ? 'elle est bonne' : "elle n'a pas marché"}.`,
        chiffres: [
          {
            libelle: 'Dernière bonne copie',
            valeur: dateHeure(reussie?.date),
          },
          {
            libelle: 'Copie gardée ailleurs',
            valeur: reussie?.copieExterneLe
              ? dateHeure(reussie.copieExterneLe)
              : 'Aucune',
          },
          {
            libelle: 'Dernière vérification',
            valeur: reussie?.dateTest
              ? dateHeure(reussie.dateTest)
              : 'Jamais vérifiée',
          },
        ],
      };
    },
  },
  {
    id: 'corbeille',
    domaine: "L'école en bref",
    question: 'Que contient la corbeille ?',
    motsCles: [
      'corbeille',
      'supprimé',
      'suppression',
      'restaurer',
      'qui a supprimé',
      'effacé',
      'supprimé un paiement',
    ],
    droits: [],
    adminSeulement: true,
    ecran: '/corbeille',
    async repondre({ prisma }) {
      const elements = await prisma.elementCorbeille.findMany({
        select: { type: true },
      });
      return reponseRepartition(
        `${pluriel(elements.length, 'élément supprimé', 'éléments supprimés')} dans la corbeille.`,
        'Type',
        elements.map((item) => libelle(item.type)),
      );
    },
  },
  {
    id: 'acces-refuses',
    domaine: "L'école en bref",
    question:
      'Combien de fois le système a-t-il refusé quelque chose ces 7 derniers jours ?',
    motsCles: [
      'accès refusé',
      'sécurité',
      'tentative',
      'audit',
      'interdit',
      'tentatives',
      'refusées',
    ],
    droits: [],
    adminSeulement: true,
    ecran: '/audit',
    async repondre({ prisma, maintenant }) {
      const refus = await prisma.journalActivite.findMany({
        where: { action: 'Accès refusé', date: septDerniersJours(maintenant) },
        select: { utilisateurNom: true },
      });
      return reponseRepartition(
        `${pluriel(refus.length, 'refus', 'refus')} ces 7 derniers jours.`,
        'Nom',
        refus.map((item) => item.utilisateurNom),
      );
    },
  },
  {
    id: 'impressions-7-jours',
    domaine: "L'école en bref",
    question: 'Quels documents ont été imprimés ces 7 derniers jours ?',
    motsCles: [
      'impression',
      'imprimé',
      'document',
      'PDF',
      'reçu',
      'certificat',
    ],
    droits: [],
    adminSeulement: true,
    ecran: '/impressions',
    async repondre({ prisma, maintenant }) {
      const impressions = await prisma.impression.findMany({
        where: { date: septDerniersJours(maintenant) },
        select: { typeDocument: true },
      });
      return reponseRepartition(
        `${pluriel(impressions.length, 'document imprimé ou gardé en fichier', 'documents imprimés ou gardés en fichier')} ces 7 derniers jours.`,
        'Document',
        impressions.map((item) => libelle(item.typeDocument)),
      );
    },
  },
];
