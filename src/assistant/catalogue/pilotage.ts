import { peut } from '../../common/acteur';
import {
  ENCAISSEMENTS,
  aujourdhui,
  dateHeure,
  liste,
  montant,
  nb,
  pluriel,
  reponseRepartition,
  septDerniersJours,
  somme,
} from '../assistant.outils';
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
    domaine: 'Pilotage',
    question: "Quels sont les chiffres clés de l'établissement ?",
    motsCles: [
      'chiffres',
      'clés',
      'synthèse',
      'résumé',
      'tableau de bord',
      'situation générale',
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
    ecran: { libelle: "Vue d'ensemble", chemin: '/' },
    async repondre(contexte) {
      const { prisma, acteur } = contexte;
      const voit = (zone: string) => peut(acteur, `view:dashboard-${zone}`);
      const chiffres: Chiffre[] = [];
      if (voit('prospects'))
        chiffres.push({
          libelle: 'Prospects actifs',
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
          libelle: 'Demandes en cours',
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
          libelle: 'Effectif total',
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
          libelle: 'Total encaissé',
          valeur: montant(
            (await prisma.paiement.aggregate({ _sum: { montant: true } }))._sum
              .montant,
          ),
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
          libelle: 'Reste à recouvrer',
          valeur: montant(
            somme(obligations.map(resteObligation)) +
              somme(situations.map((item) => item.resteTotal)),
          ),
        });
      }
      return {
        texte: "Les chiffres de la Vue d'ensemble qui vous sont attribués.",
        chiffres,
      };
    },
  },
  {
    id: 'activite-du-jour',
    domaine: 'Pilotage',
    question: "Qu'est-ce qui a été enregistré aujourd'hui ?",
    motsCles: ['aujourd', 'journée', 'activité', 'résumé', 'bilan du jour'],
    droits: ['view:daily-summary'],
    ecran: { libelle: 'Résumé de la journée', chemin: '/journee' },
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
            typePaiement: { in: [...ENCAISSEMENTS] },
          },
          select: { montant: true },
        }),
        prisma.candidaturePersonnel.count({ where: { dateDepot: jour } }),
      ]);
      return {
        texte: `Aujourd'hui : ${pluriel(inscriptions, 'inscription')}, ${pluriel(demandes, 'demande')} de bourse et ${pluriel(paiements.length, 'encaissement')} pour ${montant(somme(paiements.map((item) => item.montant)))}.`,
        chiffres: [
          { libelle: 'Nouveaux prospects', valeur: nb(prospects) },
          { libelle: 'Relances', valeur: nb(relances) },
          { libelle: 'Demandes de bourse', valeur: nb(demandes) },
          { libelle: 'Inscriptions', valeur: nb(inscriptions) },
          { libelle: 'Encaissements', valeur: nb(paiements.length) },
          { libelle: 'Candidatures au recrutement', valeur: nb(candidatures) },
        ],
      };
    },
  },
  {
    id: 'tendance-6-mois',
    domaine: 'Pilotage',
    question:
      'Comment évoluent les demandes de bourse et les inscriptions sur 6 mois ?',
    motsCles: ['évolution', 'tendance', '6 mois', 'progression', 'courbe'],
    droits: ['view:dashboard-trend', 'view:reports'],
    ecran: { libelle: "Vue d'ensemble", chemin: '/' },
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
    domaine: 'Pilotage',
    question: 'Combien de comptes utilisateurs y a-t-il, par poste ?',
    motsCles: ['utilisateur', 'compte', 'poste', 'accès', 'connexion'],
    droits: [],
    adminSeulement: true,
    ecran: { libelle: 'Paramètres', chemin: '/parametres/utilisateurs' },
    async repondre({ prisma }) {
      const comptes = await prisma.utilisateur.findMany({
        select: { role: true, poste: { select: { nom: true } } },
      });
      return reponseRepartition(
        `${pluriel(comptes.length, 'compte')} de gestion.`,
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
    domaine: 'Pilotage',
    question: 'Quand a eu lieu la dernière sauvegarde, et a-t-elle réussi ?',
    motsCles: ['sauvegarde', 'backup', 'copie', 'restauration'],
    droits: [],
    adminSeulement: true,
    ecran: { libelle: 'Sauvegardes', chemin: '/sauvegardes' },
    async repondre({ prisma }) {
      const [derniere, reussie] = await Promise.all([
        prisma.sauvegarde.findFirst({ orderBy: { date: 'desc' } }),
        prisma.sauvegarde.findFirst({
          where: { statut: 'REUSSIE' },
          orderBy: { date: 'desc' },
        }),
      ]);
      if (!derniere)
        return { texte: "Aucune sauvegarde n'a encore été faite." };
      return {
        texte: `Dernière sauvegarde le ${dateHeure(derniere.date)} : ${derniere.statut === 'REUSSIE' ? 'réussie' : 'en échec'}.`,
        chiffres: [
          {
            libelle: 'Dernière sauvegarde réussie',
            valeur: dateHeure(reussie?.date),
          },
          {
            libelle: 'Copie hors du serveur',
            valeur: reussie?.copieExterneLe
              ? dateHeure(reussie.copieExterneLe)
              : 'Aucune',
          },
          {
            libelle: 'Dernier test de restauration',
            valeur: reussie?.dateTest
              ? `${dateHeure(reussie.dateTest)} (${reussie.resultatTest ?? '—'})`
              : 'Jamais testée',
          },
        ],
      };
    },
  },
  {
    id: 'corbeille',
    domaine: 'Pilotage',
    question: 'Que contient la corbeille ?',
    motsCles: ['corbeille', 'supprimé', 'suppression', 'restaurer'],
    droits: [],
    adminSeulement: true,
    ecran: { libelle: 'Corbeille', chemin: '/corbeille' },
    async repondre({ prisma }) {
      const elements = await prisma.elementCorbeille.findMany({
        select: { type: true },
      });
      return reponseRepartition(
        `${pluriel(elements.length, 'élément supprimé', 'éléments supprimés')} dans la corbeille.`,
        'Type',
        elements.map((item) => item.type),
      );
    },
  },
  {
    id: 'acces-refuses',
    domaine: 'Pilotage',
    question: 'Combien de tentatives d’accès refusées ces 7 derniers jours ?',
    motsCles: ['accès refusé', 'sécurité', 'tentative', 'audit', 'interdit'],
    droits: [],
    adminSeulement: true,
    ecran: { libelle: 'Audit', chemin: '/audit' },
    async repondre({ prisma, maintenant }) {
      const refus = await prisma.journalActivite.findMany({
        where: { action: 'Accès refusé', date: septDerniersJours(maintenant) },
        select: { utilisateurNom: true },
      });
      return reponseRepartition(
        `${pluriel(refus.length, 'accès refusé', 'accès refusés')} ces 7 derniers jours, par utilisateur.`,
        'Utilisateur',
        refus.map((item) => item.utilisateurNom),
      );
    },
  },
  {
    id: 'impressions-7-jours',
    domaine: 'Pilotage',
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
    ecran: { libelle: 'Impressions', chemin: '/impressions' },
    async repondre({ prisma, maintenant }) {
      const impressions = await prisma.impression.findMany({
        where: { date: septDerniersJours(maintenant) },
        select: { typeDocument: true },
      });
      return reponseRepartition(
        `${pluriel(impressions.length, 'document imprimé ou exporté', 'documents imprimés ou exportés')} ces 7 derniers jours.`,
        'Document',
        impressions.map((item) => item.typeDocument),
      );
    },
  },
];
