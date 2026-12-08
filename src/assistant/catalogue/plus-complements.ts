import { STATUTS_ENGAGES, montantRetenu } from '../../depenses/depenses.rules';
import {
  ENCAISSEMENTS,
  anneeAcademiqueCourante,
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
import type { Question } from '../assistant.types';
import {
  D,
  dansJours,
  heuresDe,
  minutesDe,
  moyenne,
  periodeDe,
  porteeDepenses,
  sesCours,
  tableauRepartition,
  totauxPar,
} from './aides';

// Questions de contrôle et de suivi qui complètent les autres domaines.

const moisDe = (instant: Date) => {
  const local = new Date(instant.getTime() + 60 * 60 * 1000);
  return `${String(local.getUTCMonth() + 1).padStart(2, '0')}/${local.getUTCFullYear()}`;
};
const ordreMois = (libelleMois: string) =>
  libelleMois.split('/').reverse().join('-');
const avecClasse = {
  classe: { include: { filiere: { select: { code: true } } } },
} as const;

export const QUESTIONS_PLUS_COMPLEMENTS: Question[] = [
  {
    id: 'paiements-sans-recu',
    domaine: 'Caisse et paiements',
    question: 'Y a-t-il des encaissements sans numéro de reçu ?',
    motsCles: [
      'sans reçu',
      'reçu manquant',
      'contrôle',
      'numéro de reçu',
      'anomalie',
    ],
    droits: D.remises,
    periode: true,
    ecran: { libelle: 'Paiements', chemin: '/paiements' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.paiement.findMany({
        where: {
          numeroRecu: null,
          typePaiement: { in: [...ENCAISSEMENTS] },
          ...(bornes ? { datePaiement: bornes } : {}),
        },
        orderBy: { datePaiement: 'desc' },
      });
      return {
        texte: lignes.length
          ? `${quand}, ${pluriel(lignes.length, 'encaissement n’a', 'encaissements n’ont')} pas de numéro de reçu.`
          : `${quand}, tous les encaissements ont un numéro de reçu.`,
        liste: liste(
          ['Date', 'Type', 'Montant', 'Caissier'],
          lignes.map((ligne) => [
            date(ligne.datePaiement),
            libelle(ligne.typePaiement),
            montant(ligne.montant),
            ligne.saisiParNom ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'encaisse-par-classe',
    domaine: 'Caisse et paiements',
    question: 'Combien chaque classe a-t-elle payé ?',
    motsCles: ['classe', 'payé', 'recette par classe', 'encaissé', 'rapporte'],
    droits: D.paiements,
    periode: true,
    ecran: { libelle: 'Paiements', chemin: '/paiements' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.paiement.findMany({
        where: {
          typePaiement: { in: [...ENCAISSEMENTS] },
          annulation: { is: null },
          inscriptionId: { not: null },
          ...(bornes ? { datePaiement: bornes } : {}),
        },
        select: { montant: true, inscription: { select: avecClasse } },
      });
      const groupes = totauxPar(
        lignes,
        (ligne) =>
          ligne.inscription?.classe
            ? nomClasse(ligne.inscription.classe)
            : 'Sans classe',
        (ligne) => ligne.montant,
      );
      const total = somme(lignes.map((ligne) => ligne.montant));
      return {
        texte: `${quand}, ${montant(total)} encaissés auprès des étudiants inscrits.`,
        liste: liste(
          ['Classe', 'Montant', 'Versements', 'Part'],
          groupes.map(([classe, valeur, nombre]) => [
            classe,
            montant(valeur),
            nb(nombre),
            pourcent(valeur, total),
          ]),
        ),
      };
    },
  },
  {
    id: 'encaisse-mois-par-mois',
    domaine: 'Caisse et paiements',
    question: 'Combien a-t-on encaissé chaque mois depuis la rentrée ?',
    motsCles: [
      'mois par mois',
      'évolution',
      'chaque mois',
      'mensuel',
      'tendance',
      'recettes',
    ],
    droits: [...D.paiements, ...D.rapports],
    periode: true,
    ecran: { libelle: 'Rapports', chemin: '/rapports' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.paiement.findMany({
        where: {
          typePaiement: { in: [...ENCAISSEMENTS] },
          annulation: { is: null },
          ...(bornes ? { datePaiement: bornes } : {}),
        },
        select: { montant: true, datePaiement: true },
      });
      const groupes = totauxPar(
        lignes,
        (ligne) => moisDe(ligne.datePaiement),
        (ligne) => ligne.montant,
      ).sort((a, b) => ordreMois(a[0]).localeCompare(ordreMois(b[0])));
      return {
        texte: `${quand}, ${montant(somme(lignes.map((ligne) => ligne.montant)))} encaissés.`,
        liste: liste(
          ['Mois', 'Encaissé', 'Versements'],
          groupes.map(([mois, valeur, nombre]) => [
            mois,
            montant(valeur),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'depenses-mois-par-mois',
    domaine: 'Dépenses et budget',
    question: 'Combien a-t-on engagé de dépenses chaque mois ?',
    motsCles: [
      'mois par mois',
      'évolution',
      'dépenses mensuelles',
      'tendance',
      'chaque mois',
    ],
    droits: D.depenses,
    periode: true,
    ecran: { libelle: 'Dépenses', chemin: '/depenses/execution' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.depense.findMany({
        where: {
          ...porteeDepenses(contexte),
          statut: { in: [...STATUTS_ENGAGES] },
          ...(bornes ? { dateCreation: bornes } : {}),
        },
        select: { montant: true, montantFacture: true, dateCreation: true },
      });
      const groupes = totauxPar(
        lignes,
        (ligne) => moisDe(ligne.dateCreation),
        (ligne) => montantRetenu(ligne),
      ).sort((a, b) => ordreMois(a[0]).localeCompare(ordreMois(b[0])));
      return {
        texte: `${quand}, ${montant(somme(lignes.map((ligne) => montantRetenu(ligne))))} de dépenses engagées.`,
        liste: liste(
          ['Mois', 'Engagé', 'Dépenses'],
          groupes.map(([mois, valeur, nombre]) => [
            mois,
            montant(valeur),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'decaissements-par-payeur',
    domaine: 'Dépenses et budget',
    question: 'Qui a effectué les paiements de dépenses, et pour combien ?',
    motsCles: [
      'qui a payé',
      'payeur',
      'trésorier',
      'décaissements',
      'contrôle',
    ],
    droits: D.controleDepenses,
    periode: true,
    ecran: { libelle: 'Dépenses', chemin: '/depenses/execution' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.decaissement.findMany({
        where: bornes ? { datePaiement: bornes } : {},
        select: { montant: true, payeParNom: true },
      });
      return {
        texte: `${quand}, ${montant(somme(lignes.map((ligne) => ligne.montant)))} décaissés.`,
        liste: liste(
          ['Payé par', 'Montant', 'Paiements'],
          totauxPar(
            lignes,
            (ligne) => ligne.payeParNom,
            (ligne) => ligne.montant,
          ).map(([qui, valeur, nombre]) => [qui, montant(valeur), nb(nombre)]),
        ),
      };
    },
  },
  {
    id: 'fournisseurs-sans-identifiant',
    domaine: 'Dépenses et budget',
    question:
      'Quels fournisseurs actifs n’ont pas d’identifiant fiscal ou de téléphone ?',
    motsCles: [
      'fournisseur',
      'NIU',
      'identifiant fiscal',
      'fiche incomplète',
      'contrôle',
    ],
    droits: D.controleDepenses,
    ecran: { libelle: 'Dépenses', chemin: '/depenses/execution' },
    async repondre({ prisma }) {
      const lignes = await prisma.fournisseur.findMany({
        where: {
          actif: true,
          OR: [{ identifiantFiscal: null }, { telephone: null }],
        },
        orderBy: { nom: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'fournisseur actif a', 'fournisseurs actifs ont')} une fiche incomplète.`,
        liste: liste(
          ['Fournisseur', 'Identifiant fiscal', 'Téléphone'],
          lignes.map((ligne) => [
            ligne.nom,
            ligne.identifiantFiscal ?? 'Manque',
            ligne.telephone ?? 'Manque',
          ]),
        ),
      };
    },
  },
  {
    id: 'notes-saisies-par-enseignant',
    domaine: 'Notes et délibérations',
    question: 'Qui a saisi des notes récemment, et combien ?',
    motsCles: [
      'saisie des notes',
      'qui a saisi',
      'notes entrées',
      'activité',
      'enseignants',
    ],
    droits: D.notes,
    periode: true,
    ecran: { libelle: 'Notes', chemin: '/academique/notes' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'semaine');
      const lignes = await contexte.prisma.note.findMany({
        where: {
          ...(bornes ? { dateSaisie: bornes } : {}),
          evaluation: { cours: sesCours(contexte) },
        },
        select: { saisieParNom: true },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'note saisie', 'notes saisies')}.`,
        liste: liste(
          ['Saisi par', 'Notes'],
          totauxPar(
            lignes,
            (ligne) => ligne.saisieParNom,
            () => 1,
          ).map(([qui, , nombre]) => [qui, nb(nombre)]),
        ),
      };
    },
  },
  {
    id: 'evaluations-sans-salle',
    domaine: 'Notes et délibérations',
    question: 'Quelles évaluations à venir n’ont ni salle ni surveillant ?',
    motsCles: [
      'salle',
      'surveillant',
      'organisation',
      'examen',
      'manque',
      'logistique',
    ],
    droits: [...D.notes, ...D.structure],
    ecran: { libelle: 'Notes', chemin: '/academique/notes' },
    async repondre(contexte) {
      const lignes = await contexte.prisma.evaluation.findMany({
        where: {
          cours: sesCours(contexte),
          date: {
            gte: contexte.maintenant,
            lt: dansJours(contexte.maintenant, 30),
          },
          OR: [{ salleId: null }, { surveillant: null }],
        },
        include: {
          cours: {
            include: { ...avecClasse, matiere: { select: { nom: true } } },
          },
        },
        orderBy: { date: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'évaluation des 30 prochains jours manque', 'évaluations des 30 prochains jours manquent')} de salle ou de surveillant.`,
        liste: liste(
          ['Date', 'Classe', 'Matière', 'Salle', 'Surveillant'],
          lignes.map((ligne) => [
            date(ligne.date),
            nomClasse(ligne.cours.classe),
            ligne.cours.matiere.nom,
            ligne.salleId ? 'Oui' : 'Manque',
            ligne.surveillant ?? 'Manque',
          ]),
        ),
      };
    },
  },
  {
    id: 'seances-sans-pointage-enseignant',
    domaine: 'Assiduité et emploi du temps',
    question:
      'Quelles séances n’ont pas d’heure d’arrivée ou de départ de l’enseignant ?',
    motsCles: [
      'pointage',
      'heure d’arrivée',
      'présence enseignant',
      'contrôle',
      'émargement',
    ],
    droits: [...D.structure, ...D.rh],
    periode: true,
    ecran: { libelle: 'Enseignement', chemin: '/academique/enseignement' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.seanceCours.findMany({
        where: {
          ...(bornes ? { date: bornes } : {}),
          OR: [{ heureArrivee: null }, { heureDepart: null }],
        },
        include: {
          enseignant: { select: { nom: true, prenom: true } },
          cours: {
            include: { ...avecClasse, matiere: { select: { nom: true } } },
          },
        },
        orderBy: { date: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'séance sans arrivée ou départ noté', 'séances sans arrivée ou départ notés')}.`,
        liste: liste(
          ['Date', 'Enseignant', 'Classe', 'Matière'],
          lignes.map((ligne) => [
            date(ligne.date),
            nom(ligne.enseignant),
            nomClasse(ligne.cours.classe),
            ligne.cours.matiere.nom,
          ]),
        ),
      };
    },
  },
  {
    id: 'seances-jour-par-jour',
    domaine: 'Assiduité et emploi du temps',
    question: 'Combien de séances de cours ont eu lieu chaque jour ?',
    motsCles: [
      'séances',
      'chaque jour',
      'jour par jour',
      'activité',
      'cours faits',
    ],
    droits: D.academique,
    periode: true,
    ecran: { libelle: 'Enseignement', chemin: '/academique/enseignement' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'semaine');
      const lignes = await contexte.prisma.seanceCours.findMany({
        where: {
          ...(bornes ? { date: bornes } : {}),
          cours: sesCours(contexte),
        },
        select: { date: true, dureeMinutes: true },
      });
      const groupes = totauxPar(
        lignes,
        (ligne) => date(ligne.date),
        (ligne) => ligne.dureeMinutes,
      ).sort((a, b) =>
        a[0]
          .split('/')
          .reverse()
          .join('')
          .localeCompare(b[0].split('/').reverse().join('')),
      );
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'séance')} pour ${heuresDe(lignes.reduce((total, ligne) => total + ligne.dureeMinutes, 0))}.`,
        liste: liste(
          ['Jour', 'Séances', 'Heures'],
          groupes.map(([jour, minutes, nombre]) => [
            jour,
            nb(nombre),
            heuresDe(minutes),
          ]),
        ),
      };
    },
  },
  {
    id: 'annonces-expirent',
    domaine: 'Académique',
    question:
      'Quelles annonces aux étudiants expirent dans les 7 prochains jours ?',
    motsCles: ['annonce', 'expire', 'fin', 'communication', 'étudiants'],
    droits: ['view:announcements', 'view:academics'],
    ecran: { libelle: 'Annonces', chemin: '/annonces' },
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.annonce.findMany({
        where: { expireLe: { gte: maintenant, lt: dansJours(maintenant, 7) } },
        orderBy: { expireLe: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'annonce expire', 'annonces expirent')} dans les 7 prochains jours.`,
        liste: liste(
          ['Titre', 'Importance', 'Expire le', 'Par'],
          lignes.map((ligne) => [
            ligne.titre,
            libelle(ligne.importance),
            date(ligne.expireLe),
            ligne.creeParNom,
          ]),
        ),
      };
    },
  },
  {
    id: 'annonces-publiees-periode',
    domaine: 'Académique',
    question: 'Combien d’annonces a-t-on publiées, et de quelle importance ?',
    motsCles: [
      'annonces publiées',
      'communication',
      'importance',
      'urgentes',
      'période',
    ],
    droits: ['view:announcements', 'view:academics'],
    periode: true,
    ecran: { libelle: 'Annonces', chemin: '/annonces' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.annonce.findMany({
        where: bornes ? { publieeLe: bornes } : {},
        select: { importance: true },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'annonce publiée', 'annonces publiées')}.`,
        liste: tableauRepartition(
          'Importance',
          lignes.map((ligne) => libelle(ligne.importance)),
        ),
      };
    },
  },
  {
    id: 'conges-refuses',
    domaine: 'Ressources humaines',
    question: 'Quelles demandes de congé ont été refusées, et pourquoi ?',
    motsCles: [
      'congé refusé',
      'refus',
      'motif',
      'décision',
      'demande de congé',
    ],
    droits: D.rh,
    periode: true,
    ecran: { libelle: 'Personnel', chemin: '/personnel' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.conge.findMany({
        where: { statut: 'REFUSE', ...(bornes ? { dateDemande: bornes } : {}) },
        include: { employe: { select: { nom: true, prenom: true } } },
        orderBy: { dateDecision: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'demande de congé refusée', 'demandes de congé refusées')}.`,
        liste: liste(
          ['Nom', 'Type', 'Du', 'Au', 'Décidé par', 'Commentaire'],
          lignes.map((ligne) => [
            nom(ligne.employe),
            libelle(ligne.type),
            date(ligne.dateDebut),
            date(ligne.dateFin),
            ligne.decideParNom ?? '—',
            ligne.commentaireDecision ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'presence-moyenne-personnel',
    domaine: 'Ressources humaines',
    question:
      'Combien d’heures par jour le personnel est-il présent en moyenne ?',
    motsCles: [
      'présence',
      'heures par jour',
      'temps de travail',
      'pointage',
      'durée',
    ],
    droits: D.rh,
    periode: true,
    ecran: { libelle: 'Personnel', chemin: '/personnel' },
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const pointages = await contexte.prisma.pointagePersonnel.findMany({
        where: {
          heureArrivee: { not: null },
          heureDepart: { not: null },
          ...(bornes ? { date: bornes } : {}),
        },
        include: { employe: { select: { nom: true, prenom: true } } },
      });
      const durees = new Map<string, number[]>();
      for (const pointage of pointages) {
        const minutes =
          (minutesDe(pointage.heureDepart) ?? 0) -
          (minutesDe(pointage.heureArrivee) ?? 0);
        if (minutes > 0)
          durees.set(nom(pointage.employe), [
            ...(durees.get(nom(pointage.employe)) ?? []),
            minutes,
          ]);
      }
      const toutes = [...durees.values()].flat();
      return {
        texte: `${quand}, ${heuresDe(moyenne(toutes) ?? 0)} de présence par jour en moyenne (${pluriel(toutes.length, 'journée pointée', 'journées pointées')}).`,
        liste: liste(
          ['Nom', 'Présence moyenne', 'Jours pointés'],
          [...durees.entries()]
            .sort((a, b) => (moyenne(a[1]) ?? 0) - (moyenne(b[1]) ?? 0))
            .map(([qui, valeurs]) => [
              qui,
              heuresDe(moyenne(valeurs) ?? 0),
              nb(valeurs.length),
            ]),
        ),
      };
    },
  },
  {
    id: 'credits-acquis-par-classe',
    domaine: 'Notes et délibérations',
    question:
      'Combien de crédits les étudiants ont-ils validés en moyenne, par classe ?',
    motsCles: [
      'crédits',
      'validés',
      'acquis',
      'moyenne',
      'progression',
      'classe',
    ],
    droits: [...D.jury, ...D.stats],
    ecran: { libelle: 'Délibérations', chemin: '/academique/deliberations' },
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      const resultats = await contexte.prisma.resultatDeliberation.findMany({
        where: {
          deliberation: {
            statut: 'CLOTUREE',
            classe: annee ? { anneeAcademiqueId: annee.id } : {},
          },
        },
        select: {
          creditsAcquis: true,
          creditsTotal: true,
          deliberation: {
            select: {
              semestre: true,
              classe: { include: { filiere: { select: { code: true } } } },
            },
          },
        },
      });
      const groupes = new Map<string, { acquis: number[]; total: number }>();
      for (const resultat of resultats) {
        const cle = `${nomClasse(resultat.deliberation.classe)} S${resultat.deliberation.semestre}`;
        const groupe = groupes.get(cle) ?? {
          acquis: [],
          total: resultat.creditsTotal,
        };
        groupe.acquis.push(resultat.creditsAcquis);
        groupes.set(cle, groupe);
      }
      return {
        texte: `Crédits validés en moyenne aux délibérations clôturées de cette année.`,
        liste: liste(
          [
            'Classe et semestre',
            'Crédits validés (moyenne)',
            'Sur',
            'Tout validé',
          ],
          [...groupes.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([cle, groupe]) => [
              cle,
              nb(moyenne(groupe.acquis) ?? 0),
              nb(groupe.total),
              pourcent(
                groupe.acquis.filter((valeur) => valeur >= groupe.total).length,
                groupe.acquis.length,
              ),
            ]),
        ),
      };
    },
  },
];
