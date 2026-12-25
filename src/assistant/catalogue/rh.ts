import type { AccessPermission } from '../../auth/access-control';
import { minutes } from '../../common/saisie';
import { etatCampagne } from '../../evaluations-personnel/evaluations.rules';
import {
  aujourdhui,
  date,
  heurePlus,
  libelle,
  liste,
  MOIS,
  moisEnCours,
  montant,
  nb,
  nom,
  pluriel,
  reponseRepartition,
  SANS_FICHE,
  septProchainsJours,
  somme,
} from '../assistant.outils';
import type { Question } from '../assistant.types';
import { aucunePaie, libellePaie, paieDuMois } from './aides';

// Personnel, congés, pointage, recrutement, évaluation du personnel et paie.

const RH: AccessPermission[] = ['view:hr'];
const PAIE: AccessPermission[] = ['view:payroll', 'view:payroll-approval'];
const JOUR_MS = 24 * 60 * 60 * 1000;
const heures = (minutesTotal: number) =>
  `${nb(Math.round((minutesTotal / 60) * 10) / 10)} h`;

const personnel: Question[] = [
  {
    id: 'effectif-personnel',
    domaine: 'Personnel',
    question: "Combien de personnes travaillent à l'IPAIM ?",
    motsCles: [
      'personnel',
      'employés',
      'effectif',
      'catégorie',
      'enseignants',
      'combien',
    ],
    droits: RH,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma }) {
      const actifs = await prisma.employe.findMany({
        where: { statut: 'ACTIF' },
        select: { categorie: true },
      });
      return reponseRepartition(
        `${pluriel(actifs.length, 'personne travaille', 'personnes travaillent')} à l'IPAIM.`,
        'Catégorie',
        actifs.map((item) => libelle(item.categorie)),
      );
    },
  },
  {
    id: 'personnel-par-service',
    domaine: 'Personnel',
    question: 'Combien de personnes travaillent dans chaque service ?',
    motsCles: [
      'service',
      'personnel',
      'répartition',
      'département',
      'répartit',
    ],
    droits: RH,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma }) {
      const actifs = await prisma.employe.findMany({
        where: { statut: 'ACTIF' },
        select: { service: true },
      });
      return reponseRepartition(
        `${pluriel(actifs.length, 'personne')}, par service.`,
        'Service',
        actifs.map((item) => item.service),
      );
    },
  },
  {
    id: 'contrats-a-echeance',
    domaine: 'Personnel',
    question: 'Quels contrats finissent dans les 30 prochains jours ?',
    motsCles: [
      'contrat',
      'échéance',
      'fin',
      'renouveler',
      'CDD',
      'expire',
      'arrivent',
    ],
    droits: RH,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma, maintenant }) {
      const { gte } = aujourdhui(maintenant);
      const contrats = await prisma.contrat.findMany({
        where: {
          statut: 'ACTIF',
          dateFin: { gte, lt: new Date(gte.getTime() + 31 * JOUR_MS) },
        },
        include: {
          employe: { select: { nom: true, prenom: true, fonction: true } },
        },
        orderBy: { dateFin: 'asc' },
      });
      return {
        texte: `${pluriel(contrats.length, 'contrat finit', 'contrats finissent')} dans les 30 prochains jours.`,
        liste: liste(
          ['Employé', 'Métier', 'Contrat', 'Fin'],
          contrats.map((item) => [
            nom(item.employe),
            item.employe.fonction,
            item.type,
            date(item.dateFin),
          ]),
        ),
      };
    },
  },
  {
    id: 'contrats-par-type',
    domaine: 'Personnel',
    question: "Combien de contrats en cours (CDI, CDD, à l'heure, stage) ?",
    motsCles: ['contrat', 'type', 'CDI', 'CDD', 'vacation', 'stage'],
    droits: RH,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma }) {
      const contrats = await prisma.contrat.findMany({
        where: { statut: 'ACTIF' },
        select: { type: true },
      });
      return reponseRepartition(
        `${pluriel(contrats.length, 'contrat en cours', 'contrats en cours')}.`,
        'Type',
        contrats.map((item) => libelle(item.type)),
      );
    },
  },
  {
    id: 'conges-en-cours',
    domaine: 'Personnel',
    question: "Qui est en congé aujourd'hui ?",
    motsCles: ['congé', 'aujourd', 'absent', 'vacances', 'permission'],
    droits: RH,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma, maintenant }) {
      const { gte, lt } = aujourdhui(maintenant);
      const conges = await prisma.conge.findMany({
        where: { statut: 'APPROUVE', dateDebut: { lt }, dateFin: { gte } },
        include: {
          employe: { select: { nom: true, prenom: true, fonction: true } },
        },
        orderBy: { dateFin: 'asc' },
      });
      return {
        texte: `${pluriel(conges.length, 'personne est', 'personnes sont')} en congé aujourd'hui.`,
        liste: liste(
          ['Employé', 'Métier', 'Type', 'Du', 'Au'],
          conges.map((item) => [
            nom(item.employe),
            item.employe.fonction,
            libelle(item.type),
            date(item.dateDebut),
            date(item.dateFin),
          ]),
        ),
      };
    },
  },
  {
    id: 'conges-a-decider',
    domaine: 'Personnel',
    question: 'Quelles demandes de congé attendent une décision ?',
    motsCles: ['congé', 'demande', 'décision', 'approuver', 'attente'],
    droits: RH,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma }) {
      const conges = await prisma.conge.findMany({
        where: { statut: 'DEMANDE' },
        include: { employe: { select: { nom: true, prenom: true } } },
        orderBy: { dateDebut: 'asc' },
      });
      return {
        texte: `${pluriel(conges.length, 'demande de congé attend', 'demandes de congé attendent')} une décision.`,
        liste: liste(
          ['Employé', 'Type', 'Du', 'Au', 'Jours', 'Demandé le'],
          conges.map((item) => [
            nom(item.employe),
            libelle(item.type),
            date(item.dateDebut),
            date(item.dateFin),
            nb(item.jours),
            date(item.dateDemande),
          ]),
        ),
      };
    },
  },
  {
    id: 'absences-personnel-mois',
    domaine: 'Personnel',
    question: 'Qui a été absent ce mois-ci dans le personnel ?',
    motsCles: [
      'absence',
      'personnel',
      'mois',
      'employé',
      'justifiée',
      'absences',
      'relevées',
    ],
    droits: RH,
    ecran: '/personnel?vue=pointage',
    async repondre({ prisma, maintenant }) {
      const absences = await prisma.absencePersonnel.findMany({
        where: { date: moisEnCours(maintenant) },
        include: { employe: { select: { nom: true, prenom: true } } },
        orderBy: { date: 'desc' },
      });
      const jours = somme(absences.map((item) => item.jours));
      return {
        texte: `${pluriel(absences.length, 'absence relevée', 'absences relevées')} ce mois-ci, pour ${nb(jours)} jour${jours > 1 ? 's' : ''}.`,
        liste: liste(
          ['Date', 'Employé', 'Jours', 'Justifiée', 'Raison'],
          absences.map((item) => [
            date(item.date),
            nom(item.employe),
            nb(Number(item.jours)),
            item.justifiee ? 'Oui' : 'Non',
            item.motif ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'pointage-aujourdhui',
    domaine: 'Personnel',
    question: "Qui est en retard ou n'est pas encore arrivé aujourd'hui ?",
    motsCles: [
      'pointage',
      'retard',
      'arrivée',
      'présence',
      'aujourd',
      'ponctualité',
      'pointé',
    ],
    droits: RH,
    ecran: '/personnel?vue=pointage',
    async repondre({ prisma, maintenant }) {
      const jour = aujourdhui(maintenant);
      const [parametres, employes, pointages] = await Promise.all([
        prisma.parametresRH.findUnique({ where: { id: 'rh' } }),
        prisma.employe.findMany({
          where: {
            statut: 'ACTIF',
            categorie: { in: ['ADMINISTRATIF', 'TECHNIQUE'] },
          },
          select: { id: true, nom: true, prenom: true },
        }),
        prisma.pointagePersonnel.findMany({ where: { date: jour } }),
      ]);
      // Horaires par défaut du schéma tant que rien n'a été enregistré.
      const arrivee = parametres?.heureArrivee ?? '08:00';
      const tolerance = parametres?.toleranceRetard ?? 10;
      const de = new Map(pointages.map((item) => [item.employeId, item]));
      const enRetard = employes.filter((item) => {
        const heure = de.get(item.id)?.heureArrivee;
        return heure && minutes(heure) - minutes(arrivee) > tolerance;
      });
      const sansPointage = employes.filter(
        (item) => !de.get(item.id)?.heureArrivee,
      );
      return {
        texte: `Aujourd'hui, sur ${pluriel(employes.length, 'employé')} (sans les professeurs) : ${nb(enRetard.length)} en retard (après ${heurePlus(arrivee, tolerance)}), ${nb(sansPointage.length)} sans heure d'arrivée.`,
        liste: liste(
          ['Nom', 'Arrivée', 'Situation'],
          [
            ...enRetard.map((item) => [
              nom(item),
              de.get(item.id)!.heureArrivee!,
              `En retard de ${nb(minutes(de.get(item.id)!.heureArrivee!) - minutes(arrivee))} min`,
            ]),
            ...sansPointage.map((item) => [
              nom(item),
              '—',
              "Pas d'heure d'arrivée",
            ]),
          ],
        ),
      };
    },
  },
  {
    id: 'sorties-personnel',
    domaine: 'Personnel',
    question: "Quels employés ont quitté l'école cette année ?",
    motsCles: [
      'sortie',
      'départ',
      'démission',
      'quitté',
      'fin de contrat',
      'établissement',
    ],
    droits: RH,
    ecran: '/personnel?vue=dossiers',
    async repondre({ prisma, maintenant }) {
      const debut = new Date(Date.UTC(maintenant.getUTCFullYear(), 0, 1));
      const sorties = await prisma.employe.findMany({
        where: { statut: 'SORTI', dateSortie: { gte: debut } },
        orderBy: { dateSortie: 'desc' },
      });
      return {
        texte: `${pluriel(sorties.length, 'départ', 'départs')} depuis le 1er janvier.`,
        liste: liste(
          ['Employé', 'Métier', 'Parti le', 'Raison'],
          sorties.map((item) => [
            nom(item),
            item.fonction,
            date(item.dateSortie),
            item.motifSortie ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'heures-enseignants-a-regler',
    domaine: 'Personnel',
    question: "Combien d'heures de cours ne sont pas encore payées ?",
    motsCles: [
      'heures',
      'vacataire',
      'séances',
      'à payer',
      'enseignant',
      'régler',
      'tenues',
      'réglées',
      'paie',
      'payer les professeurs',
      'professeurs à payer',
      'doit payer',
      'professeurs',
    ],
    droits: ['view:hr', 'view:payroll'],
    ecran: '/paie?vue=periodes',
    async repondre({ prisma }) {
      const seances = await prisma.seanceCours.findMany({
        where: { periodePaieId: null, enseignantId: { not: null } },
        select: {
          dureeMinutes: true,
          enseignant: { select: { nom: true, prenom: true, categorie: true } },
        },
      });
      const parEnseignant = new Map<
        string,
        { categorie: string; minutes: number; n: number }
      >();
      for (const item of seances) {
        const cle = nom(item.enseignant);
        const cumul = parEnseignant.get(cle) ?? {
          categorie: item.enseignant!.categorie,
          minutes: 0,
          n: 0,
        };
        parEnseignant.set(cle, {
          ...cumul,
          minutes: cumul.minutes + item.dureeMinutes,
          n: cumul.n + 1,
        });
      }
      return {
        texte: `${pluriel(seances.length, 'cours n’est', 'cours ne sont')} pas encore payé${seances.length > 1 ? 's' : ''}, soit ${heures(seances.reduce((total, item) => total + item.dureeMinutes, 0))}.`,
        liste: liste(
          ['Professeur', 'Catégorie', 'Cours', 'Heures'],
          [...parEnseignant.entries()]
            .sort((a, b) => b[1].minutes - a[1].minutes)
            .map(([enseignant, cumul]) => [
              enseignant,
              libelle(cumul.categorie),
              nb(cumul.n),
              heures(cumul.minutes),
            ]),
        ),
      };
    },
  },
  {
    id: 'candidatures-personnel',
    domaine: 'Personnel',
    question: 'Où en sont les candidatures ?',
    motsCles: ['recrutement', 'candidature', 'candidat', 'poste', 'embauche'],
    droits: ['view:recruiting', 'view:hr'],
    ecran: '/recrutement',
    async repondre({ prisma }) {
      const candidatures = await prisma.candidaturePersonnel.findMany({
        select: { statut: true },
      });
      return reponseRepartition(
        `${pluriel(candidatures.length, 'candidature reçue', 'candidatures reçues')}, par étape.`,
        'Étape',
        candidatures.map((item) => libelle(item.statut)),
      );
    },
  },
  {
    id: 'entretiens-recrutement',
    domaine: 'Personnel',
    question:
      'Quels entretiens de recrutement sont prévus dans les 7 prochains jours ?',
    motsCles: ['entretien', 'recrutement', 'candidat', 'prévu'],
    droits: ['view:recruiting', 'view:hr'],
    ecran: '/recrutement',
    async repondre({ prisma, maintenant }) {
      const candidatures = await prisma.candidaturePersonnel.findMany({
        where: {
          statut: 'ENTRETIEN_PROGRAMME',
          dateEntretien: septProchainsJours(maintenant),
        },
        orderBy: { dateEntretien: 'asc' },
      });
      return {
        texte: `${pluriel(candidatures.length, 'entretien prévu', 'entretiens prévus')} d'ici 7 jours.`,
        liste: liste(
          ['Candidat', 'Pour le poste de', 'Date', 'Équipe'],
          candidatures.map((item) => [
            nom(item),
            item.fonction,
            date(item.dateEntretien),
            item.equipeEntretien ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'campagne-evaluation',
    domaine: 'Personnel',
    question: "Où en est l'évaluation du personnel ?",
    motsCles: [
      'évaluation',
      'campagne',
      'auto-évaluation',
      'entretien annuel',
      'noter le personnel',
      'personnel',
    ],
    droits: ['view:evaluations'],
    ecran: '/evaluation-personnel',
    async repondre({ prisma, maintenant }) {
      const campagne = await prisma.campagneEvaluation.findFirst({
        orderBy: [{ annee: 'desc' }, { dateDebut: 'desc' }],
        include: {
          evaluations: { select: { employeLe: true, responsableLe: true } },
        },
      });
      if (!campagne)
        return { texte: "Le personnel n'a encore jamais été évalué." };
      const etats: Record<string, string> = {
        A_VENIR: 'va commencer',
        EN_COURS: 'est en cours : chacun se donne ses notes',
        TERMINEE: 'attend les notes du responsable',
        CLOTUREE: 'est terminée',
      };
      const evaluations = campagne.evaluations;
      return {
        texte: `L'évaluation ${campagne.periode === 'MI_ANNEE' ? 'de milieu d’année' : 'de fin d’année'} ${campagne.annee} ${etats[etatCampagne(campagne, maintenant)]} (du ${date(campagne.dateDebut)} au ${date(campagne.dateFin)}).`,
        chiffres: [
          { libelle: 'Personnes à évaluer', valeur: nb(evaluations.length) },
          {
            libelle: 'Ont envoyé leurs notes',
            valeur: nb(evaluations.filter((item) => item.employeLe).length),
          },
          {
            libelle: 'Notées par leur responsable',
            valeur: nb(evaluations.filter((item) => item.responsableLe).length),
          },
        ],
      };
    },
  },
  {
    id: 'mon-evaluation',
    pour: 'employe',
    domaine: 'Personnel',
    question: 'Où en est mon évaluation ?',
    motsCles: ['mon évaluation', 'ma fiche', 'objectifs', 'auto-évaluation'],
    droits: [],
    ecran: '/mon-evaluation',
    async repondre({ prisma, acteur, maintenant }) {
      // Le compte est relié à la fiche d'employé, et l'évaluation à celle-ci.
      const employe = await prisma.employe.findFirst({
        where: { utilisateurId: acteur.id },
        select: { id: true },
      });
      const fiche =
        employe &&
        (await prisma.fichePersonnel.findUnique({
          where: { employeId: employe.id },
          include: {
            evaluations: {
              include: { campagne: true },
              orderBy: { campagne: { dateDebut: 'desc' } },
              take: 1,
            },
          },
        }));
      if (!employe)
        return {
          texte: SANS_FICHE,
        };
      const derniere = fiche?.evaluations[0];
      if (!derniere) return { texte: "Vous n'avez encore aucune évaluation." };
      const etat = etatCampagne(derniere.campagne, maintenant);
      const mesNotes = derniere.employeLe
        ? `vous avez envoyé vos notes le ${date(derniere.employeLe)}`
        : etat === 'EN_COURS'
          ? `donnez vos notes avant le ${date(derniere.campagne.dateFin)}`
          : etat === 'A_VENIR'
            ? `elle commence le ${date(derniere.campagne.dateDebut)}`
            : "vous n'avez pas envoyé vos notes";
      return {
        texte: `Évaluation ${derniere.campagne.periode === 'MI_ANNEE' ? 'de milieu d’année' : 'de fin d’année'} ${derniere.campagne.annee} : ${mesNotes}. ${derniere.responsableLe ? `Votre responsable vous a noté le ${date(derniere.responsableLe)}.` : 'Votre responsable ne vous a pas encore noté.'}`,
      };
    },
  },
];

const paie: Question[] = [
  {
    id: 'derniere-paie',
    domaine: 'Paie',
    question: 'Combien a coûté la paie ?',
    motsCles: ['paie', 'salaires', 'dernière', 'net', 'brut', 'charges'],
    droits: PAIE,
    periode: true,
    ecran: '/paie?vue=periodes',
    async repondre(contexte) {
      const periode = await paieDuMois(contexte);
      if (!periode) return { texte: aucunePaie(contexte) };
      const b = periode.bulletins;
      const net = montant(somme(b.map((item) => item.net)));
      const gens = pluriel(b.length, 'personne');
      return {
        texte: `Paie de ${libellePaie(periode)} : ${
          periode.statut === 'PAYEE'
            ? `${net} versés à ${gens}.`
            : `${net} à verser à ${gens}. ${periode.statut === 'VALIDEE' ? 'Elle est validée.' : 'Elle est encore à valider.'}`
        }`,
        chiffres: [
          {
            libelle: 'Brut',
            valeur: montant(somme(b.map((item) => item.brut))),
          },
          {
            libelle: 'Retenues',
            valeur: montant(somme(b.map((item) => item.totalRetenues))),
          },
          {
            libelle: 'Net à payer',
            valeur: montant(somme(b.map((item) => item.net))),
          },
          {
            libelle: 'Charges payées par l’école',
            valeur: montant(somme(b.map((item) => item.chargesPatronales))),
          },
        ],
      };
    },
  },
  {
    id: 'paies-en-attente',
    domaine: 'Paie',
    question: 'Quelles paies restent à valider ou à verser ?',
    motsCles: ['paie', 'valider', 'verser', 'attente', 'salaires', 'payer'],
    droits: PAIE,
    ecran: '/paie?vue=periodes',
    async repondre({ prisma }) {
      const periodes = await prisma.periodePaie.findMany({
        where: { statut: { in: ['OUVERTE', 'VALIDEE'] } },
        include: { bulletins: { select: { net: true } } },
        orderBy: [{ annee: 'asc' }, { mois: 'asc' }],
      });
      return {
        texte: `${pluriel(periodes.length, 'paie n’est', 'paies ne sont')} pas encore versée${periodes.length > 1 ? 's' : ''}.`,
        liste: liste(
          ['Mois', 'Étape', 'Bulletins', 'Net', 'Préparée par'],
          periodes.map((item) => [
            `${MOIS[item.mois]} ${item.annee}`,
            item.statut === 'OUVERTE' ? 'À valider' : 'Validée, à verser',
            nb(item.bulletins.length),
            montant(somme(item.bulletins.map((bulletin) => bulletin.net))),
            item.prepareParNom,
          ]),
        ),
      };
    },
  },
  {
    id: 'masse-salariale-annee',
    domaine: 'Paie',
    question: 'Combien coûtent les salaires, mois par mois ?',
    motsCles: ['masse salariale', 'année', 'mois', 'coût', 'salaires'],
    droits: PAIE,
    ecran: '/paie?vue=periodes',
    async repondre({ prisma, maintenant }) {
      const annee = maintenant.getUTCFullYear();
      const periodes = await prisma.periodePaie.findMany({
        where: { annee },
        include: {
          bulletins: {
            select: { brut: true, net: true, chargesPatronales: true },
          },
        },
        orderBy: { mois: 'asc' },
      });
      const cout = (item: (typeof periodes)[number]) =>
        somme(
          item.bulletins.map(
            (bulletin) =>
              Number(bulletin.brut) + Number(bulletin.chargesPatronales),
          ),
        );
      return {
        texte: `${annee} : ${montant(somme(periodes.map(cout)))} de salaires et de charges, sur ${pluriel(periodes.length, 'mois')}.`,
        liste: liste(
          ['Mois', 'Étape', 'Brut', 'Charges payées par l’école', 'Net'],
          periodes.map((item) => [
            MOIS[item.mois],
            libelle(item.statut),
            montant(somme(item.bulletins.map((b) => b.brut))),
            montant(somme(item.bulletins.map((b) => b.chargesPatronales))),
            montant(somme(item.bulletins.map((b) => b.net))),
          ]),
        ),
      };
    },
  },
  {
    id: 'paie-par-categorie',
    domaine: 'Paie',
    question:
      "Combien la dernière paie a-t-elle coûté, par groupe d'employés ?",
    motsCles: [
      'paie',
      'catégorie',
      'enseignants',
      'administratifs',
      'répartition',
      'répartit',
      'personnel',
    ],
    droits: PAIE,
    ecran: '/paie?vue=periodes',
    async repondre({ prisma }) {
      const periode = await prisma.periodePaie.findFirst({
        orderBy: [{ annee: 'desc' }, { mois: 'desc' }],
        include: {
          bulletins: { select: { categorie: true, net: true, brut: true } },
        },
      });
      if (!periode) return { texte: "Aucune paie n'a encore été préparée." };
      const parCategorie = new Map<
        string,
        { n: number; brut: number; net: number }
      >();
      for (const item of periode.bulletins) {
        const cumul = parCategorie.get(item.categorie) ?? {
          n: 0,
          brut: 0,
          net: 0,
        };
        parCategorie.set(item.categorie, {
          n: cumul.n + 1,
          brut: cumul.brut + Number(item.brut),
          net: cumul.net + Number(item.net),
        });
      }
      return {
        texte: `Paie de ${MOIS[periode.mois]} ${periode.annee}, par catégorie.`,
        liste: liste(
          ['Catégorie', 'Bulletins', 'Brut', 'Net'],
          [...parCategorie.entries()].map(([categorie, cumul]) => [
            libelle(categorie),
            nb(cumul.n),
            montant(cumul.brut),
            montant(cumul.net),
          ]),
        ),
      };
    },
  },
  {
    id: 'rubriques-paie',
    domaine: 'Paie',
    question: 'Quelles primes, retenues et cotisations applique-t-on ?',
    motsCles: [
      'rubrique',
      'prime',
      'retenue',
      'cotisation',
      'CNSS',
      'impôt',
      'rubriques',
      'paie',
      'appliquées',
    ],
    droits: PAIE,
    ecran: '/paie?vue=rubriques',
    async repondre({ prisma }) {
      const rubriques = await prisma.rubriquePaie.findMany({
        where: { actif: true },
        orderBy: [{ type: 'asc' }, { ordre: 'asc' }],
      });
      const modes: Record<string, string> = {
        FIXE: 'Montant fixe',
        POURCENTAGE_BASE: '% du salaire de base',
        POURCENTAGE_BRUT: '% du brut',
        VARIABLE: 'Saisie chaque mois',
      };
      const types: Record<string, string> = {
        GAIN: 'Gain',
        RETENUE: 'Retenue',
        PATRONALE: 'Charge payée par l’école',
      };
      return {
        texte: `${pluriel(rubriques.length, 'prime, retenue ou cotisation', 'primes, retenues et cotisations')}.`,
        liste: liste(
          ['Code', 'Libellé', 'Type', 'Calcul', 'Valeur'],
          rubriques.map((item) => [
            item.code,
            item.libelle,
            types[item.type] ?? item.type,
            modes[item.mode] ?? item.mode,
            item.mode === 'VARIABLE' ? '—' : nb(Number(item.valeur)),
          ]),
        ),
      };
    },
  },
];

export const QUESTIONS_RH: Question[] = [...personnel, ...paie];
