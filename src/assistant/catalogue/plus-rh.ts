import { PAIEMENTS_COMPTES } from '../../depenses/depenses.rules';
import {
  anneeScolaireCourante,
  aucunResultat,
  date,
  ENCAISSEMENTS,
  heurePlus,
  libelle,
  liste,
  MOIS,
  montant,
  nb,
  nom,
  parNom,
  pluriel,
  plusieursResultats,
  pourcent,
  SANS_FICHE,
  somme,
} from '../assistant.outils';
import type { Contexte, Question } from '../assistant.types';
import {
  D,
  age,
  aucunePaie,
  dansJours,
  joursEntre,
  libellePaie,
  minutesDe,
  moyenne,
  paieDuMois,
  periodeDe,
  tableauRepartition,
  totauxPar,
} from './aides';

// Personnel, congés, présence, recrutement, paie ; questions personnelles
// (« mes congés ») limitées au dossier de la personne connectée ; pilotage.

const actifs = { statut: 'ACTIF' };

// Un employé cherché par nom, prénom ou matricule, même mal écrits.
const employeTrouve = ({ prisma, parametre }: Contexte) =>
  parNom(parametre, () =>
    prisma.employe.findMany({ orderBy: [{ nom: 'asc' }, { prenom: 'asc' }] }),
  );

const personnel: Question[] = [
  {
    id: 'personnel-par-sexe',
    domaine: 'Personnel',
    question:
      'Combien de femmes et d’hommes dans le personnel, par catégorie ?',
    motsCles: ['femmes', 'hommes', 'sexe', 'parité', 'genre', 'personnel'],
    droits: D.rh,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma }) {
      const lignes = await prisma.employe.findMany({
        where: actifs,
        select: { sexe: true, categorie: true },
      });
      return {
        texte: `${pluriel(lignes.length, 'personne', 'personnes')}.`,
        liste: tableauRepartition(
          'Catégorie et sexe',
          lignes.map(
            (ligne) =>
              `${libelle(ligne.categorie)} — ${ligne.sexe === 'F' ? 'Femmes' : ligne.sexe === 'M' ? 'Hommes' : 'Non renseigné'}`,
          ),
        ),
      };
    },
  },
  {
    id: 'ages-personnel',
    domaine: 'Personnel',
    question: 'Quel âge a le personnel, et qui approche de la retraite ?',
    motsCles: ['âge', 'retraite', 'pyramide', 'jeunes', 'anciens', 'personnel'],
    droits: D.rh,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.employe.findMany({
        where: { ...actifs, dateNaissance: { not: null } },
        orderBy: { dateNaissance: 'asc' },
      });
      const ages = lignes.map((ligne) => ({
        ligne,
        age: age(ligne.dateNaissance!, maintenant),
      }));
      const proches = ages.filter((item) => item.age >= 58);
      return {
        texte: ages.length
          ? `Le personnel a ${nb(Math.round(moyenne(ages.map((item) => item.age))!))} ans en moyenne. ${pluriel(proches.length, 'personne a', 'personnes ont')} 58 ans ou plus.`
          : "Aucune date de naissance n'est notée dans les fiches des employés.",
        liste: liste(
          ['Nom', 'Âge', 'Métier', 'Catégorie'],
          proches.map((item) => [
            nom(item.ligne),
            `${nb(item.age)} ans`,
            item.ligne.fonction,
            libelle(item.ligne.categorie),
          ]),
        ),
      };
    },
  },
  {
    id: 'anciennete-personnel',
    domaine: 'Personnel',
    question: "Depuis combien de temps chacun travaille-t-il à l'école ?",
    motsCles: [
      'ancienneté',
      'depuis quand',
      'plus ancien',
      'embauché',
      'années de service',
      'personnel',
    ],
    droits: D.rh,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.employe.findMany({
        where: actifs,
        orderBy: { dateEmbauche: 'asc' },
      });
      const annees = lignes.map(
        (ligne) => joursEntre(ligne.dateEmbauche, maintenant) / 365.25,
      );
      return {
        texte: `Ancienneté moyenne : ${nb(Math.round((moyenne(annees) ?? 0) * 10) / 10)} ans, pour ${pluriel(lignes.length, 'personne', 'personnes')}.`,
        liste: liste(
          ['Nom', 'Métier', 'Embauché le', 'Ancienneté'],
          lignes
            .slice(0, 20)
            .map((ligne, index) => [
              nom(ligne),
              ligne.fonction,
              date(ligne.dateEmbauche),
              pluriel(Math.floor(annees[index]), 'an'),
            ]),
        ),
      };
    },
  },
  {
    id: 'embauches-periode',
    domaine: 'Personnel',
    question: 'Qui a été embauché sur une période ?',
    motsCles: ['embauches', 'recrutés', 'nouveaux', 'arrivées', 'entrées'],
    droits: D.rh,
    periode: true,
    ecran: '/personnel?vue=dossiers',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.employe.findMany({
        where: bornes ? { dateEmbauche: bornes } : {},
        orderBy: { dateEmbauche: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'embauche')}.`,
        liste: liste(
          ['Nom', 'Métier', 'Catégorie', 'Embauché le'],
          lignes.map((ligne) => [
            nom(ligne),
            ligne.fonction,
            libelle(ligne.categorie),
            date(ligne.dateEmbauche),
          ]),
        ),
      };
    },
  },
  {
    id: 'contrats-fin-proche',
    domaine: 'Personnel',
    question: 'Quels contrats finissent dans les deux prochains mois ?',
    motsCles: [
      'fin de contrat',
      'échéance',
      'renouveler',
      'CDD',
      'expire',
      'contrat',
      'arrivent',
    ],
    droits: D.rh,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.contrat.findMany({
        where: {
          statut: 'ACTIF',
          dateFin: { gte: maintenant, lt: dansJours(maintenant, 60) },
        },
        include: {
          employe: { select: { nom: true, prenom: true, fonction: true } },
        },
        orderBy: { dateFin: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'contrat se termine', 'contrats se terminent')} dans les 60 prochains jours.`,
        liste: liste(
          ['Nom', 'Métier', 'Type', 'Fin le', 'Dans'],
          lignes.map((ligne) => [
            nom(ligne.employe),
            ligne.employe.fonction,
            ligne.type,
            date(ligne.dateFin),
            `${nb(joursEntre(maintenant, ligne.dateFin!))} j`,
          ]),
        ),
      };
    },
  },
  {
    id: 'employes-sans-contrat',
    domaine: 'Personnel',
    question: "Quels employés n'ont pas de contrat ?",
    motsCles: [
      'sans contrat',
      'pas de contrat',
      'irrégulier',
      'contrat manquant',
      'actifs',
      'aucun',
      'cours',
    ],
    droits: D.rh,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma }) {
      const lignes = await prisma.employe.findMany({
        where: { ...actifs, contrats: { none: { statut: 'ACTIF' } } },
        orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
      });
      return {
        texte: `${pluriel(lignes.length, 'employé n’a', 'employés n’ont')} pas de contrat en cours.`,
        liste: liste(
          ['Nom', 'Matricule', 'Métier'],
          lignes.map((ligne) => [nom(ligne), ligne.matricule, ligne.fonction]),
        ),
      };
    },
  },
  {
    id: 'dossiers-personnel-incomplets',
    domaine: 'Personnel',
    question:
      'À quels employés manque-t-il le numéro CNSS, le téléphone ou la date de naissance ?',
    motsCles: [
      'CNSS',
      'dossier incomplet',
      'téléphone',
      'informations manquantes',
      'personnel',
      'dossiers',
      'incomplets',
    ],
    droits: D.rh,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma }) {
      const lignes = await prisma.employe.findMany({
        where: {
          ...actifs,
          OR: [
            { numeroCnss: null },
            { telephone: null },
            { dateNaissance: null },
          ],
        },
        orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
      });
      return {
        texte: `${pluriel(lignes.length, 'fiche d’employé est à compléter', 'fiches d’employés sont à compléter')}.`,
        liste: liste(
          ['Nom', 'CNSS', 'Téléphone', 'Date de naissance'],
          lignes.map((ligne) => [
            nom(ligne),
            ligne.numeroCnss ? 'Oui' : 'Manque',
            ligne.telephone ? 'Oui' : 'Manque',
            ligne.dateNaissance ? 'Oui' : 'Manque',
          ]),
        ),
      };
    },
  },
  {
    id: 'personnel-mode-paiement',
    domaine: 'Personnel',
    question:
      'Comment le personnel est-il payé (espèces, virement, mobile money) ?',
    motsCles: [
      'mode de paiement',
      'virement',
      'espèces',
      'mobile money',
      'salaire',
    ],
    droits: [...D.rh, ...D.paie],
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma }) {
      const lignes = await prisma.employe.findMany({
        where: actifs,
        select: { modePaiement: true },
      });
      return {
        texte: `Comment ${lignes.length > 1 ? 'sont payées' : 'est payée'} ${pluriel(lignes.length, 'personne')}.`,
        liste: tableauRepartition(
          'Payée en',
          lignes.map((ligne) => libelle(ligne.modePaiement)),
        ),
      };
    },
  },
  {
    id: 'conges-periode',
    domaine: 'Personnel',
    question: 'Qui a été ou sera en congé sur une période ?',
    motsCles: ['congés', 'en congé', 'vacances', 'absent', 'période'],
    droits: D.rh,
    periode: true,
    ecran: '/personnel?vue=dossiers',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.conge.findMany({
        where: {
          statut: 'APPROUVE',
          ...(bornes
            ? { dateDebut: { lt: bornes.lt }, dateFin: { gte: bornes.gte } }
            : {}),
        },
        include: { employe: { select: { nom: true, prenom: true } } },
        orderBy: { dateDebut: 'asc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'congé accordé', 'congés accordés')}.`,
        liste: liste(
          ['Nom', 'Type', 'Du', 'Au', 'Jours'],
          lignes.map((ligne) => [
            nom(ligne.employe),
            libelle(ligne.type),
            date(ligne.dateDebut),
            date(ligne.dateFin),
            nb(ligne.jours),
          ]),
        ),
      };
    },
  },
  {
    id: 'conges-a-venir',
    domaine: 'Personnel',
    question: 'Quels congés commencent dans les 30 prochains jours ?',
    motsCles: ['congés à venir', 'bientôt en congé', 'départs', 'prochains'],
    droits: D.rh,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.conge.findMany({
        where: {
          statut: 'APPROUVE',
          dateDebut: { gte: maintenant, lt: dansJours(maintenant, 30) },
        },
        include: {
          employe: { select: { nom: true, prenom: true, fonction: true } },
        },
        orderBy: { dateDebut: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'congé commence', 'congés commencent')} dans les 30 prochains jours.`,
        liste: liste(
          ['Nom', 'Métier', 'Du', 'Au', 'Type'],
          lignes.map((ligne) => [
            nom(ligne.employe),
            ligne.employe.fonction,
            date(ligne.dateDebut),
            date(ligne.dateFin),
            libelle(ligne.type),
          ]),
        ),
      };
    },
  },
  {
    id: 'soldes-conges',
    domaine: 'Personnel',
    question:
      'Combien de jours de congé chacun a-t-il pris et combien lui en reste-t-il cette année ?',
    motsCles: [
      'solde',
      'jours restants',
      'congés pris',
      'reliquat',
      'droit à congé',
    ],
    droits: D.rh,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma, maintenant }) {
      const annee = new Date(
        maintenant.getTime() + 60 * 60 * 1000,
      ).getUTCFullYear();
      const debut = new Date(Date.UTC(annee, 0, 1) - 60 * 60 * 1000);
      const [parametres, employes] = await Promise.all([
        prisma.parametresRH.findFirst(),
        prisma.employe.findMany({
          where: actifs,
          include: {
            conges: {
              where: {
                statut: 'APPROUVE',
                type: 'ANNUEL',
                dateDebut: { gte: debut },
              },
              select: { jours: true },
            },
          },
          orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
        }),
      ]);
      const droit = parametres?.joursCongeAnnuel ?? 26;
      return {
        texte: `Chacun a droit à ${nb(droit)} jours de congé en ${annee}.`,
        liste: liste(
          ['Nom', 'Pris', 'Reste'],
          employes.map((employe) => {
            const pris = employe.conges.reduce(
              (total, conge) => total + conge.jours,
              0,
            );
            return [nom(employe), nb(pris), nb(droit - pris)];
          }),
        ),
      };
    },
  },
  {
    id: 'conges-par-type',
    domaine: 'Personnel',
    question:
      'Combien de jours de congé ont été pris, par type (annuel, maladie…) ?',
    motsCles: [
      'maladie',
      'maternité',
      'type de congé',
      'jours pris',
      'sans solde',
    ],
    droits: D.rh,
    periode: true,
    ecran: '/personnel?vue=dossiers',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.conge.findMany({
        where: { statut: 'APPROUVE', ...(bornes ? { dateDebut: bornes } : {}) },
        select: { type: true, jours: true },
      });
      const groupes = totauxPar(
        lignes,
        (ligne) => libelle(ligne.type),
        (ligne) => ligne.jours,
      );
      return {
        texte: `${quand}, ${pluriel(somme(lignes.map((ligne) => ligne.jours)), 'jour de congé pris', 'jours de congé pris')}.`,
        liste: liste(
          ['Type', 'Jours', 'Congés'],
          groupes.map(([type, jours, nombre]) => [type, nb(jours), nb(nombre)]),
        ),
      };
    },
  },
  {
    id: 'absences-personnel-par-employe',
    domaine: 'Personnel',
    question: 'Qui s’absente le plus dans le personnel ?',
    motsCles: [
      'absences',
      'personnel',
      'absentéisme',
      'le plus',
      'jours d’absence',
    ],
    droits: D.rh,
    periode: true,
    ecran: '/personnel?vue=pointage',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.absencePersonnel.findMany({
        where: bornes ? { date: bornes } : {},
        include: { employe: { select: { nom: true, prenom: true } } },
      });
      const groupes = totauxPar(
        lignes,
        (ligne) => nom(ligne.employe),
        (ligne) => ligne.jours,
      );
      return {
        texte: `${quand}, ${pluriel(somme(lignes.map((ligne) => ligne.jours)), "jour d'absence")} dans le personnel.`,
        liste: liste(
          ['Nom', 'Jours', 'Absences', 'Justifiées'],
          groupes.map(([qui, jours, nombre]) => [
            qui,
            nb(jours),
            nb(nombre),
            nb(
              lignes.filter(
                (ligne) => nom(ligne.employe) === qui && ligne.justifiee,
              ).length,
            ),
          ]),
        ),
      };
    },
  },
  {
    id: 'retards-personnel-periode',
    domaine: 'Personnel',
    question: 'Qui arrive souvent en retard parmi le personnel ?',
    motsCles: [
      'retard',
      'ponctualité',
      'arrivée',
      'pointage',
      'personnel',
      'tard',
    ],
    droits: D.rh,
    periode: true,
    ecran: '/personnel?vue=pointage',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const parametres = await contexte.prisma.parametresRH.findFirst();
      const limite =
        (minutesDe(parametres?.heureArrivee ?? '08:00') ?? 480) +
        (parametres?.toleranceRetard ?? 10);
      const pointages = await contexte.prisma.pointagePersonnel.findMany({
        where: {
          heureArrivee: { not: null },
          ...(bornes ? { date: bornes } : {}),
        },
        include: { employe: { select: { nom: true, prenom: true } } },
      });
      const retards = pointages.filter(
        (pointage) => (minutesDe(pointage.heureArrivee) ?? 0) > limite,
      );
      const groupes = totauxPar(
        retards,
        (pointage) => nom(pointage.employe),
        (pointage) => (minutesDe(pointage.heureArrivee) ?? 0) - limite,
      );
      return {
        texte: `${quand}, ${pluriel(retards.length, 'arrivée en retard', 'arrivées en retard')} sur ${nb(pointages.length)} (après ${heurePlus(parametres?.heureArrivee ?? '08:00', parametres?.toleranceRetard ?? 10)}).`,
        liste: liste(
          ['Nom', 'Retards', 'Minutes en tout'],
          groupes
            .sort((a, b) => b[2] - a[2])
            .map(([qui, minutes, nombre]) => [qui, nb(nombre), nb(minutes)]),
        ),
      };
    },
  },
  {
    id: 'departs-anticipes',
    domaine: 'Personnel',
    question: 'Qui part avant l’heure de fin de journée ?',
    motsCles: ['départ', 'part tôt', 'avant l’heure', 'quitte', 'pointage'],
    droits: D.rh,
    periode: true,
    ecran: '/personnel?vue=pointage',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const parametres = await contexte.prisma.parametresRH.findFirst();
      const fin = minutesDe(parametres?.heureDepart ?? '16:00') ?? 960;
      const pointages = await contexte.prisma.pointagePersonnel.findMany({
        where: {
          heureDepart: { not: null },
          ...(bornes ? { date: bornes } : {}),
        },
        include: { employe: { select: { nom: true, prenom: true } } },
      });
      const tot = pointages.filter(
        (pointage) => (minutesDe(pointage.heureDepart) ?? fin) < fin - 15,
      );
      const groupes = totauxPar(
        tot,
        (pointage) => nom(pointage.employe),
        () => 1,
      );
      return {
        texte: `${quand}, ${pluriel(tot.length, 'départ', 'départs')} plus de 15 min avant ${parametres?.heureDepart ?? '16:00'}.`,
        liste: liste(
          ['Nom', 'Départs anticipés'],
          groupes
            .sort((a, b) => b[2] - a[2])
            .map(([qui, , nombre]) => [qui, nb(nombre)]),
        ),
      };
    },
  },
  {
    id: 'candidatures-par-fonction',
    domaine: 'Personnel',
    question: 'Pour quels postes reçoit-on des candidatures ?',
    motsCles: ['candidatures', 'fonction', 'poste', 'recrutement', 'CV'],
    droits: D.rh,
    ecran: '/recrutement',
    async repondre({ prisma }) {
      const lignes = await prisma.candidaturePersonnel.findMany({
        select: { fonction: true, statut: true },
      });
      return {
        texte: `${pluriel(lignes.length, 'candidature')}.`,
        liste: tableauRepartition(
          'Poste et statut',
          lignes.map((ligne) => `${ligne.fonction} — ${libelle(ligne.statut)}`),
        ),
      };
    },
  },
  {
    id: 'candidatures-dossier-incomplet',
    domaine: 'Personnel',
    question: 'À quelles candidatures manque-t-il un papier ?',
    motsCles: [
      'dossier incomplet',
      'pièces manquantes',
      'candidature',
      'diplôme',
      'CV',
    ],
    droits: D.rh,
    ecran: '/recrutement',
    async repondre({ prisma }) {
      const lignes = await prisma.candidaturePersonnel.findMany({
        where: {
          statut: { in: ['DEPOSE', 'ENTRETIEN_PROGRAMME'] },
          elementsDossier: {
            some: { obligatoire: true, statut: { not: 'FOURNI' } },
          },
        },
        include: {
          elementsDossier: {
            where: { obligatoire: true, statut: { not: 'FOURNI' } },
            select: { nom: true },
          },
        },
      });
      return {
        texte: `${pluriel(lignes.length, 'candidature n’a', 'candidatures n’ont')} pas tous les papiers demandés.`,
        liste: liste(
          ['Candidat', 'Poste', 'Papiers qui manquent'],
          lignes.map((ligne) => [
            nom(ligne),
            ligne.fonction,
            ligne.elementsDossier.map((element) => element.nom).join(', '),
          ]),
        ),
      };
    },
  },
  {
    id: 'employes-sans-compte',
    domaine: 'Personnel',
    question: "Quels employés n'ont pas de compte pour se connecter ?",
    motsCles: [
      'compte',
      'connexion',
      'accès',
      'utilisateur',
      'pas de compte',
      'membres',
      'personnel',
    ],
    droits: D.rh,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma }) {
      const lignes = await prisma.employe.findMany({
        where: { ...actifs, utilisateurId: null },
        orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
      });
      return {
        texte: `${pluriel(lignes.length, 'employé n’a', 'employés n’ont')} pas de compte.`,
        liste: liste(
          ['Nom', 'Métier', 'Catégorie'],
          lignes.map((ligne) => [
            nom(ligne),
            ligne.fonction,
            libelle(ligne.categorie),
          ]),
        ),
      };
    },
  },
  {
    id: 'fiches-poste-manquantes',
    domaine: 'Personnel',
    question: "Quels employés n'ont pas encore de fiche de poste ?",
    motsCles: [
      'fiche de poste',
      'évaluation',
      'objectifs',
      'manquante',
      'membres',
      'personnel',
    ],
    droits: [...D.rh, 'view:evaluations'],
    ecran: '/evaluation-personnel',
    async repondre({ prisma }) {
      const fiches = await prisma.fichePersonnel.findMany({
        where: { actif: true, employeId: { not: null } },
        select: { employeId: true },
      });
      const lignes = await prisma.employe.findMany({
        where: {
          ...actifs,
          id: { notIn: fiches.map((fiche) => fiche.employeId!) },
        },
        orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
      });
      return {
        texte: `${pluriel(lignes.length, 'employé n’a', 'employés n’ont')} pas encore de fiche de poste.`,
        liste: liste(
          ['Nom', 'Métier'],
          lignes.map((ligne) => [nom(ligne), ligne.fonction]),
        ),
      };
    },
  },
  {
    id: 'fiche-employe',
    domaine: 'Personnel',
    question: "Que sait-on d'un employé (métier, contrat, congés) ?",
    motsCles: [
      'fiche',
      'employé',
      'dossier de',
      'informations sur',
      'contrat de',
      'membre',
      'personnel',
      'fonction',
    ],
    droits: D.rh,
    parametre: { type: 'nom', libelle: "Nom ou matricule de l'employé" },
    ecran: '/personnel?vue=dossiers',
    async repondre(contexte) {
      const employes = await employeTrouve(contexte);
      if (!employes)
        return { texte: 'Indiquez le nom, le prénom ou le matricule.' };
      if (!employes.length) return aucunResultat(contexte.parametre ?? '');
      if (employes.length > 1) return plusieursResultats(employes);
      const employe = employes[0];
      const [contrat, conges] = await Promise.all([
        contexte.prisma.contrat.findFirst({
          where: { employeId: employe.id, statut: 'ACTIF' },
          orderBy: { dateDebut: 'desc' },
        }),
        contexte.prisma.conge.findMany({
          where: { employeId: employe.id, statut: 'APPROUVE' },
          orderBy: { dateDebut: 'desc' },
          take: 3,
        }),
      ]);
      return {
        texte: `${nom(employe)} (${employe.matricule}) : ${employe.fonction}${employe.service ? `, ${employe.service}` : ''}, à l'école depuis le ${date(employe.dateEmbauche)}${employe.statut === 'ACTIF' ? '' : ' (parti depuis)'}.`,
        chiffres: [
          {
            libelle: 'Contrat',
            valeur: contrat
              ? `${contrat.type}${contrat.dateFin ? ` jusqu’au ${date(contrat.dateFin)}` : ''}`
              : 'Aucun en cours',
          },
          {
            libelle: 'Derniers congés',
            valeur: conges.length
              ? conges
                  .map(
                    (conge) =>
                      `${date(conge.dateDebut)} (${nb(conge.jours)} j)`,
                  )
                  .join(', ')
              : 'Aucun',
          },
        ],
      };
    },
  },
];

// Ce qui concerne la personne connectée : jamais le dossier d'un autre.
const moi: Question[] = [
  {
    id: 'mes-conges',
    pour: 'employe',
    domaine: 'Personnel',
    question:
      'Combien de jours de congé me reste-t-il, et où en sont mes demandes ?',
    motsCles: [
      'mes congés',
      'mon solde',
      'me reste',
      'ma demande de congé',
      'mes vacances',
    ],
    droits: [],
    async repondre({ prisma, employeId, maintenant }) {
      if (!employeId)
        return {
          texte: SANS_FICHE,
        };
      const annee = new Date(
        maintenant.getTime() + 60 * 60 * 1000,
      ).getUTCFullYear();
      const debut = new Date(Date.UTC(annee, 0, 1) - 60 * 60 * 1000);
      const [parametres, conges] = await Promise.all([
        prisma.parametresRH.findFirst(),
        prisma.conge.findMany({
          where: { employeId },
          orderBy: { dateDebut: 'desc' },
          take: 10,
        }),
      ]);
      const droit = parametres?.joursCongeAnnuel ?? 26;
      const pris = conges
        .filter(
          (conge) =>
            conge.statut === 'APPROUVE' &&
            conge.type === 'ANNUEL' &&
            conge.dateDebut >= debut,
        )
        .reduce((total, conge) => total + conge.jours, 0);
      return {
        texte: pris
          ? `En ${annee}, vous avez pris ${pluriel(pris, 'jour')} de congé sur ${nb(droit)} : il vous en reste ${nb(droit - pris)}.`
          : `En ${annee}, vous n'avez pas encore pris de congé : il vous reste ${pluriel(droit, 'jour')}.`,
        liste: liste(
          ['Type', 'Du', 'Au', 'Jours', 'Réponse'],
          conges.map((conge) => [
            libelle(conge.type),
            date(conge.dateDebut),
            date(conge.dateFin),
            nb(conge.jours),
            libelle(conge.statut),
          ]),
        ),
      };
    },
  },
  {
    id: 'mon-contrat',
    pour: 'employe',
    domaine: 'Personnel',
    question: 'Quel est mon contrat, et quand finit-il ?',
    motsCles: [
      'mon contrat',
      'ma fin de contrat',
      'mon type de contrat',
      'mon embauche',
      'jusqu',
      'court',
    ],
    droits: [],
    async repondre({ prisma, employeId }) {
      if (!employeId)
        return {
          texte: SANS_FICHE,
        };
      const contrat = await prisma.contrat.findFirst({
        where: { employeId, statut: 'ACTIF' },
        orderBy: { dateDebut: 'desc' },
      });
      return contrat
        ? {
            texte: `Votre contrat en cours : ${contrat.type}, depuis le ${date(contrat.dateDebut)}${contrat.dateFin ? `, jusqu'au ${date(contrat.dateFin)}` : ', sans date de fin'}.`,
          }
        : {
            texte:
              'Aucun contrat n’est noté à votre nom. Demandez au responsable du personnel.',
          };
    },
  },
  {
    id: 'mes-bulletins',
    pour: 'employe',
    domaine: 'Paie',
    question: 'Quels sont mes derniers bulletins de paie ?',
    motsCles: [
      'mon salaire',
      'ma paie',
      'mes bulletins',
      'mon net',
      'combien je touche',
    ],
    droits: [],
    async repondre({ prisma, employeId }) {
      if (!employeId)
        return {
          texte: SANS_FICHE,
        };
      const bulletins = await prisma.bulletinPaie.findMany({
        where: { employeId, periode: { statut: { in: ['VALIDEE', 'PAYEE'] } } },
        include: {
          periode: { select: { mois: true, annee: true, statut: true } },
        },
        orderBy: [
          { periode: { annee: 'desc' } },
          { periode: { mois: 'desc' } },
        ],
        take: 6,
      });
      return {
        texte: bulletins.length
          ? `Vos ${nb(bulletins.length)} derniers bulletins de paie.`
          : 'Aucun bulletin de paie à votre nom pour l’instant.',
        liste: liste(
          ['Mois', 'Brut', 'Retenues', 'Net', 'Étape'],
          bulletins.map((bulletin) => [
            `${MOIS[bulletin.periode.mois]} ${bulletin.periode.annee}`,
            montant(bulletin.brut),
            montant(bulletin.totalRetenues),
            montant(bulletin.net),
            libelle(bulletin.periode.statut),
          ]),
        ),
      };
    },
  },
];

const paie: Question[] = [
  {
    id: 'charges-patronales',
    domaine: 'Paie',
    question: "Combien coûte la paie en tout, charges de l'école comprises ?",
    motsCles: [
      'charges patronales',
      'coût total',
      'CNSS',
      'employeur',
      'cotisations',
      'réellement',
    ],
    droits: D.paie,
    periode: true,
    ecran: '/paie?vue=periodes',
    async repondre(contexte) {
      const periode = await paieDuMois(contexte);
      if (!periode) return { texte: aucunePaie(contexte) };
      const brut = somme(periode.bulletins.map((bulletin) => bulletin.brut));
      const charges = somme(
        periode.bulletins.map((bulletin) => bulletin.chargesPatronales),
      );
      return {
        texte: `${libellePaie(periode)} : ${montant(brut)} de salaires et ${montant(charges)} de charges payées par l'école, soit ${montant(brut + charges)} en tout.`,
        chiffres: [
          { libelle: 'Brut', valeur: montant(brut) },
          {
            libelle: 'Retenues salariales',
            valeur: montant(
              somme(
                periode.bulletins.map((bulletin) => bulletin.totalRetenues),
              ),
            ),
          },
          {
            libelle: 'Net versé',
            valeur: montant(
              somme(periode.bulletins.map((bulletin) => bulletin.net)),
            ),
          },
          { libelle: 'Charges payées par l’école', valeur: montant(charges) },
          { libelle: 'En tout', valeur: montant(brut + charges) },
        ],
      };
    },
  },
  {
    id: 'evolution-paie',
    domaine: 'Paie',
    question: 'La paie a-t-elle augmenté par rapport au mois précédent ?',
    motsCles: [
      'évolution',
      'augmenté',
      'mois précédent',
      'comparaison',
      'hausse',
    ],
    droits: D.paie,
    ecran: '/paie?vue=periodes',
    async repondre({ prisma }) {
      const periodes = await prisma.periodePaie.findMany({
        orderBy: [{ annee: 'desc' }, { mois: 'desc' }],
        take: 2,
        include: { bulletins: { select: { net: true, employeId: true } } },
      });
      if (periodes.length < 2)
        return { texte: 'Il faut au moins deux paies pour comparer.' };
      const [courante, precedente] = periodes;
      const a = somme(courante.bulletins.map((bulletin) => bulletin.net));
      const b = somme(precedente.bulletins.map((bulletin) => bulletin.net));
      return {
        texte: `${libellePaie(courante)} : ${montant(a)} pour ${pluriel(courante.bulletins.length, 'personne')}, contre ${montant(b)} pour ${pluriel(precedente.bulletins.length, 'personne')} en ${libellePaie(precedente)}, soit ${montant(Math.abs(a - b))} de ${a >= b ? 'plus' : 'moins'} (${pourcent(Math.abs(a - b), b)}).`,
      };
    },
  },
  {
    id: 'vacations-payees',
    domaine: 'Paie',
    question: "Combien d'heures de cours ont été payées, et à qui ?",
    motsCles: ['vacation', 'vacataires', 'heures payées', 'taux horaire'],
    droits: D.paie,
    periode: true,
    ecran: '/paie?vue=periodes',
    async repondre(contexte) {
      const periode = await paieDuMois(contexte);
      if (!periode) return { texte: aucunePaie(contexte) };
      const lignes = periode.bulletins.filter(
        (bulletin) => Number(bulletin.heuresVacation) > 0,
      );
      return {
        texte: `${libellePaie(periode)} : ${nb(somme(lignes.map((bulletin) => bulletin.heuresVacation)))} heures de cours payées à ${pluriel(lignes.length, 'personne')}.`,
        liste: liste(
          ['Nom', 'Heures', 'Taux horaire', 'Net'],
          lignes.map((bulletin) => [
            nom(bulletin.employe),
            nb(Number(bulletin.heuresVacation)),
            montant(bulletin.tauxHoraire),
            montant(bulletin.net),
          ]),
        ),
      };
    },
  },
  {
    id: 'absences-deduites-paie',
    domaine: 'Paie',
    question: 'Combien de jours d’absence ont été retenus sur la paie ?',
    motsCles: ['absence', 'retenue', 'déduit', 'jours retenus', 'sanction'],
    droits: D.paie,
    periode: true,
    ecran: '/paie?vue=periodes',
    async repondre(contexte) {
      const periode = await paieDuMois(contexte);
      if (!periode) return { texte: aucunePaie(contexte) };
      const lignes = periode.bulletins.filter(
        (bulletin) => Number(bulletin.joursAbsence) > 0,
      );
      return {
        texte: `${libellePaie(periode)} : ${pluriel(somme(lignes.map((bulletin) => bulletin.joursAbsence)), "jour d'absence")} en moins sur la paie de ${pluriel(lignes.length, 'personne')}.`,
        liste: liste(
          ['Nom', 'Jours retenus'],
          lignes.map((bulletin) => [
            nom(bulletin.employe),
            nb(Number(bulletin.joursAbsence)),
          ]),
        ),
      };
    },
  },
  {
    id: 'paie-par-mode-versement',
    domaine: 'Paie',
    question:
      'Combien faut-il verser en espèces, par virement ou par mobile money pour la paie ?',
    motsCles: [
      'verser',
      'espèces',
      'virement',
      'mobile money',
      'préparer',
      'liquidité',
    ],
    droits: D.paie,
    periode: true,
    ecran: '/paie?vue=periodes',
    async repondre(contexte) {
      const periode = await paieDuMois(contexte);
      if (!periode) return { texte: aucunePaie(contexte) };
      const groupes = totauxPar(
        periode.bulletins,
        (bulletin) => libelle(bulletin.employe.modePaiement),
        (bulletin) => bulletin.net,
      );
      return {
        texte: `Paie de ${libellePaie(periode)} (${libelle(periode.statut).toLowerCase()}), selon la façon de payer.`,
        liste: liste(
          ['Payée en', 'Montant net', 'Personnes'],
          groupes.map(([mode, total, nombre]) => [
            mode,
            montant(total),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'bulletin-employe',
    domaine: 'Paie',
    question: 'Quel est le dernier bulletin de paie d’un employé ?',
    motsCles: [
      'bulletin de',
      'salaire de',
      'combien gagne',
      'paie de',
      'net de',
    ],
    droits: D.paie,
    parametre: { type: 'nom', libelle: "Nom ou matricule de l'employé" },
    ecran: '/paie?vue=periodes',
    async repondre(contexte) {
      const employes = await employeTrouve(contexte);
      if (!employes)
        return { texte: 'Indiquez le nom, le prénom ou le matricule.' };
      if (!employes.length) return aucunResultat(contexte.parametre ?? '');
      if (employes.length > 1) return plusieursResultats(employes);
      const bulletin = await contexte.prisma.bulletinPaie.findFirst({
        where: { employeId: employes[0].id },
        include: {
          periode: { select: { mois: true, annee: true, statut: true } },
        },
        orderBy: [
          { periode: { annee: 'desc' } },
          { periode: { mois: 'desc' } },
        ],
      });
      if (!bulletin)
        return { texte: `Aucun bulletin pour ${nom(employes[0])}.` };
      return {
        texte: `Dernier bulletin de ${nom(employes[0])} : ${libellePaie(bulletin.periode)} (${libelle(bulletin.periode.statut).toLowerCase()}).`,
        chiffres: [
          { libelle: 'Brut', valeur: montant(bulletin.brut) },
          { libelle: 'Retenues', valeur: montant(bulletin.totalRetenues) },
          { libelle: 'Net', valeur: montant(bulletin.net) },
        ],
      };
    },
  },
];

const pilotage: Question[] = [
  {
    id: 'bilan-periode',
    domaine: "L'école en bref",
    question:
      "Que s'est-il passé sur une période : inscriptions, argent encaissé, dépenses ?",
    motsCles: [
      'bilan',
      'résumé',
      'récapitulatif',
      'synthèse',
      'semaine',
      'activité',
      'encaissements',
      'prospects',
    ],
    droits: ['view:reports', 'view:daily-summary'],
    periode: true,
    ecran: '/rapports?vue=activite',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'semaine');
      const filtre = bornes ?? undefined;
      const [inscriptions, paiements, decaissements, prospects, demandes] =
        await Promise.all([
          contexte.prisma.inscription.count({
            where: filtre ? { dateInscription: filtre } : {},
          }),
          contexte.prisma.paiement.findMany({
            where: {
              typePaiement: { in: [...ENCAISSEMENTS, 'ANNULATION'] },
              ...(filtre ? { datePaiement: filtre } : {}),
            },
            select: { montant: true },
          }),
          contexte.prisma.decaissement.findMany({
            where: {
              ...PAIEMENTS_COMPTES,
              ...(filtre ? { datePaiement: filtre } : {}),
            },
            select: { montant: true },
          }),
          contexte.prisma.prospect.count({
            where: filtre ? { personne: { dateEnregistrement: filtre } } : {},
          }),
          contexte.prisma.demandeBourse.count({
            where: filtre ? { dateDepot: filtre } : {},
          }),
        ]);
      return {
        texte: `${quand} : ${pluriel(inscriptions, 'inscription')}, ${montant(somme(paiements.map((ligne) => ligne.montant)))} encaissés, ${montant(somme(decaissements.map((ligne) => ligne.montant)))} de dépenses payées, ${pluriel(prospects, 'nouvelle personne intéressée', 'nouvelles personnes intéressées')} et ${pluriel(demandes, 'demande de bourse', 'demandes de bourse')}.`,
        chiffres: [
          { libelle: 'Inscriptions', valeur: nb(inscriptions) },
          {
            libelle: 'Encaissé',
            valeur: montant(somme(paiements.map((ligne) => ligne.montant))),
          },
          {
            libelle: 'Dépenses payées',
            valeur: montant(somme(decaissements.map((ligne) => ligne.montant))),
          },
          { libelle: 'Personnes intéressées', valeur: nb(prospects) },
          { libelle: 'Demandes de bourse', valeur: nb(demandes) },
        ],
      };
    },
  },
  {
    id: 'activite-utilisateurs',
    domaine: "L'école en bref",
    question: 'Qui a le plus travaillé dans le logiciel sur une période ?',
    motsCles: [
      'activité',
      'utilisateurs',
      'actions',
      'qui travaille',
      'journal',
      'saisies',
    ],
    droits: [],
    adminSeulement: true,
    periode: true,
    ecran: '/audit',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'semaine');
      const lignes = await contexte.prisma.journalActivite.findMany({
        where: {
          methode: { in: ['POST', 'PATCH', 'PUT', 'DELETE'] },
          ...(bornes ? { date: bornes } : {}),
        },
        select: { utilisateurNom: true },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'action', 'actions')} dans le logiciel.`,
        liste: liste(
          ['Nom', 'Actions'],
          totauxPar(
            lignes,
            (ligne) => ligne.utilisateurNom,
            () => 1,
          ).map(([qui, , nombre]) => [qui, nb(nombre)]),
        ),
      };
    },
  },
  {
    id: 'points-attention',
    domaine: "L'école en bref",
    question: "Qu'y a-t-il à faire aujourd'hui ?",
    motsCles: [
      'attention',
      'urgent',
      'à faire',
      'alertes',
      'priorités',
      'en attente',
      'demande',
    ],
    droits: ['view:reports', 'view:daily-summary'],
    ecran: '/',
    async repondre(contexte) {
      const { prisma, maintenant } = contexte;
      const annee = await anneeScolaireCourante(contexte);
      const [remises, depenses, conges, evaluations, relances, sansPaiement] =
        await Promise.all([
          prisma.paiement.count({
            where: {
              statutRemise: 'EN_ATTENTE',
              typePaiement: { in: [...ENCAISSEMENTS] },
              annulation: { is: null },
            },
          }),
          prisma.depense.count({
            where: { statut: { in: ['SOUMISE', 'VALIDATION_FINALE'] } },
          }),
          prisma.conge.count({ where: { statut: 'DEMANDE' } }),
          prisma.evaluation.count({
            where: { statut: 'OUVERTE', date: { lt: maintenant } },
          }),
          prisma.prospectRelance.count({
            where: {
              dateProchaineRelance: { lt: maintenant },
              prospect: { statutRelance: { in: ['A_RELANCER', 'RELANCE'] } },
            },
          }),
          prisma.inscription.count({
            where: {
              ...(annee ? { anneeScolaire: annee } : {}),
              statut: { not: 'ABANDONNEE' },
              paiements: {
                none: {
                  typePaiement: { in: [...ENCAISSEMENTS] },
                  annulation: { is: null },
                },
              },
            },
          }),
        ]);
      const attentes: Array<[libelle: string, nombre: number]> = [
        ['Paiements à confirmer', remises],
        ['Dépenses qui attendent un accord', depenses],
        ['Demandes de congé', conges],
        ['Devoirs et examens à valider', evaluations],
        ['Appels en retard', relances],
        ['Étudiants qui n’ont rien payé', sansPaiement],
      ];
      const chiffres = attentes
        .filter(([, nombre]) => nombre > 0)
        .map(([libelle, nombre]) => ({ libelle, valeur: nb(nombre) }));
      return chiffres.length
        ? { texte: "Voici ce qui attend aujourd'hui.", chiffres }
        : { texte: "Rien n'attend aujourd'hui." };
    },
  },
];

export const QUESTIONS_PLUS_RH: Question[] = [
  ...personnel,
  ...moi,
  ...paie,
  ...pilotage,
];
