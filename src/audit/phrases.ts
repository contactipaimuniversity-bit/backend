import type { Prisma } from '../../generated/prisma/client';

// Ce que chaque action veut dire, en une phrase que tout le monde comprend.
// La phrase se calcule à la lecture, depuis l'adresse appelée : les lignes déjà
// enregistrées dans le journal deviennent lisibles elles aussi.

/** Les entrées du menu : on retrouve une action là où on l'a faite. */
export const RUBRIQUES = [
  'Étudiants',
  'Candidats',
  'Paiements',
  'Cours et notes',
  'Dépenses',
  'Personnel',
  'Comptabilité',
  'Réglages',
  'Connexions',
] as const;
export type Rubrique = (typeof RUBRIQUES)[number];

/** Ce que l'action concerne : de quoi retrouver un nom et une fiche. */
export type Genre =
  | 'personne'
  | 'demande'
  | 'inscription'
  | 'prospect'
  | 'lyceen'
  | 'paiement'
  | 'carte'
  | 'annonce'
  | 'filiere'
  | 'classe'
  | 'cours'
  | 'creneau'
  | 'seance'
  | 'absenceEtudiant'
  | 'devoir'
  | 'dette'
  | 'depense'
  | 'categorieDepense'
  | 'employe'
  | 'contrat'
  | 'conge'
  | 'absence'
  | 'carteEmploye'
  | 'candidature'
  | 'paie'
  | 'bulletin'
  | 'evaluation'
  | 'ecriture'
  | 'compte'
  | 'utilisateur';

type Valeurs = Record<string, unknown>;
type Methode = 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type Phrase = string | ((envoye: Valeurs, adresse: Valeurs) => string);
/** L'élément créé (« paiement »), ou le champ envoyé qui dit de quoi on parle. */
type Sujet = Genre | [champ: string, genre: Genre];
type Regle = [methode: Methode, route: string, phrase: Phrase, sujet?: Sujet];

const nombre = (valeur: unknown) =>
  Array.isArray(valeur) ? valeur.length : typeof valeur === 'number' ? 1 : 0;
/** « Carte d'étudiant faite », « 12 cartes d'étudiant faites ». */
const compter = (valeur: unknown, une: string, plusieurs: string) => {
  const total = nombre(valeur);
  return total > 1 ? `${total} ${plusieurs}` : une;
};
export const phraseDesCodes = (personnes: unknown) =>
  compter(personnes, "Code d'accès donné", "codes d'accès donnés");

// Une pièce ou une fourniture touchée dans la liste d'un dossier.
const piece = ({ statut }: Valeurs) =>
  statut === 'FOURNI' || statut === 'SUBSTITUE'
    ? 'Pièce reçue'
    : statut === undefined
      ? 'Pièce corrigée'
      : 'Pièce notée comme manquante';

const demandeBourse = ({ preparation }: Valeurs) =>
  (preparation as Valeurs | null)?.raisonGratuit
    ? 'Demande de bourse enregistrée, frais de dépôt gratuits'
    : 'Demande de bourse enregistrée';

const decisionBourse = ({ statut }: Valeurs) =>
  ({
    ENTRETIEN_PROGRAMME: 'Entretien fixé',
    EN_DELIBERATION: 'Entretien fait, décision en attente',
    ACCEPTEE: 'Bourse accordée',
    REFUSEE: 'Bourse refusée',
    EN_ATTENTE: 'Demande de bourse remise en attente',
  })[String(statut)] ?? 'Décision de bourse corrigée';

const candidature = ({ statut }: Valeurs) =>
  ({
    ENTRETIEN_PROGRAMME: 'Entretien fixé avec le candidat à un poste',
    ENTRETIEN_REALISE: 'Entretien fait avec le candidat à un poste',
    RETENU: 'Candidature à un poste retenue',
    REFUSE: 'Candidature à un poste refusée',
  })[String(statut)] ?? 'Candidature à un poste corrigée';

const devoir = (suite: string) => (envoye: Valeurs) =>
  `${envoye.type === 'EXAMEN' ? 'Examen' : envoye.type === 'RATTRAPAGE' ? 'Rattrapage' : 'Devoir'} ${suite}`;

const jury =
  (annee: string, semestre: string) => (envoye: Valeurs, ou: Valeurs) =>
    ou.semestre === '0'
      ? annee
      : `${semestre} ${String(ou.semestre)}${envoye.avecAnnee ? ' et année' : ''}`;

const REGLES: Record<Rubrique, Regle[]> = {
  Étudiants: [
    ['POST', '/inscriptions', 'Étudiant inscrit', 'inscription'],
    [
      'PATCH',
      '/inscriptions/:inscription',
      ({ statut, reclasser }) =>
        statut === 'ABANDONNEE'
          ? "Départ de l'école noté"
          : reclasser
            ? 'Filière ou niveau changé'
            : 'Inscription corrigée',
    ],
    ['DELETE', '/inscriptions/:inscription', 'Inscription supprimée'],
    ['PATCH', '/inscriptions/:inscription/elements/:piece', piece],
    [
      'POST',
      '/inscriptions/mise-en-classe',
      ({ inscriptionIds }) =>
        compter(
          inscriptionIds,
          'Étudiant mis en classe',
          'étudiants mis en classe',
        ),
      ['classeId', 'classe'],
    ],
    ['POST', '/personnes', 'Fiche créée', 'personne'],
    ['PATCH', '/personnes/:personne', 'Fiche corrigée'],
    ['DELETE', '/personnes/:personne', 'Fiche supprimée'],
    ['POST', '/personnes/:personne/photo', 'Photo ajoutée'],
    ['DELETE', '/personnes/:personne/photo', 'Photo retirée'],
    ['POST', '/documents/:cible/:id', 'Document ajouté au dossier'],
    ['DELETE', '/documents/:document', 'Document retiré du dossier'],
    [
      'POST',
      '/cartes',
      ({ inscriptionIds }) =>
        compter(
          inscriptionIds,
          "Carte d'étudiant faite",
          "cartes d'étudiant faites",
        ),
      ['inscriptionIds', 'inscription'],
    ],
    ['POST', '/cartes/:carte/desactivation', "Carte d'étudiant bloquée"],
    [
      'POST',
      '/comptes-etudiants/codes',
      ({ personneIds }) => phraseDesCodes(personneIds),
      ['personneIds', 'personne'],
    ],
    ['POST', '/comptes-etudiants/:personne/code', "Code d'accès donné"],
    [
      'POST',
      '/comptes-etudiants/:personne/desactivation',
      "Accès à l'application fermé",
    ],
    ['POST', '/academique/classes', 'Classe créée', 'classe'],
    [
      'POST',
      '/academique/classes/:classe/affectations',
      ({ inscriptionIds }) =>
        compter(
          inscriptionIds,
          'Étudiant mis en classe',
          'étudiants mis en classe',
        ),
    ],
    [
      'DELETE',
      '/academique/classes/:classe/affectations/:inscription',
      'Étudiant retiré de sa classe',
    ],
    [
      'POST',
      '/academique/classes/:classe/repartition',
      'Étudiants répartis dans les classes',
    ],
    [
      'POST',
      '/academique/inscriptions/:inscription/changer-classe',
      'Étudiant changé de classe',
    ],
    ['POST', '/annonces', 'Annonce publiée', 'annonce'],
    ['PATCH', '/annonces/:annonce', 'Annonce modifiée'],
    ['DELETE', '/annonces/:annonce', 'Annonce supprimée'],
  ],
  Candidats: [
    ['POST', '/demandes-bourse', demandeBourse, 'demande'],
    ['PATCH', '/demandes-bourse/:demande', 'Demande de bourse corrigée'],
    [
      'PATCH',
      '/demandes-bourse/:demande/informations',
      'Demande de bourse corrigée',
    ],
    ['PATCH', '/demandes-bourse/:demande/decision', decisionBourse],
    ['PATCH', '/demandes-bourse/:demande/elements/:piece', piece],
    [
      'POST',
      '/demandes-bourse/:demande/exceptions',
      'Frais de dépôt rendus gratuits',
    ],
    [
      'DELETE',
      '/demandes-bourse/:demande/exceptions/:exception',
      'Frais de dépôt de nouveau à payer',
    ],
    ['DELETE', '/demandes-bourse/:demande', 'Demande de bourse supprimée'],
    ['POST', '/prospects', 'Personne intéressée ajoutée', 'prospect'],
    ['PATCH', '/prospects/:prospect', 'Personne intéressée corrigée'],
    ['POST', '/prospects/:prospect/relances', 'Appel noté'],
    ['POST', '/prospects/:prospect/themes', 'Sujet de discussion noté'],
    [
      'PATCH',
      '/futurs-etudiants/:lyceen',
      ({ contacte }) =>
        contacte === false
          ? 'Lycéen remis dans les appels à faire'
          : 'Lycéen noté comme appelé',
    ],
    ['DELETE', '/futurs-etudiants/:lyceen', 'Lycéen retiré de la liste'],
  ],
  Paiements: [
    ['POST', '/paiements', 'Paiement encaissé', 'paiement'],
    [
      'PATCH',
      '/paiements/:paiement/affectation',
      "Paiement relié au frais qu'il règle",
    ],
    ['POST', '/paiements/:paiement/annulation', 'Paiement annulé'],
    [
      'POST',
      '/paiements/remboursements',
      "Argent rendu à l'étudiant",
      'paiement',
    ],
    [
      'POST',
      '/paiements/reports',
      'Argent payé en trop gardé pour un autre frais',
      'paiement',
    ],
    [
      'POST',
      '/paiements/remises',
      ({ ids, statut }) =>
        statut === 'NON_RECU'
          ? compter(
              ids,
              'Paiement noté comme non reçu',
              'paiements notés comme non reçus',
            )
          : statut === 'EN_ATTENTE'
            ? compter(
                ids,
                'Paiement remis en attente',
                'paiements remis en attente',
              )
            : compter(
                ids,
                'Argent de la caisse confirmé',
                "paiements confirmés, l'argent est reçu",
              ),
      ['ids', 'paiement'],
    ],
    [
      'POST',
      '/frais-scolarite/bourses/decision',
      ({ decision }) =>
        decision === 'RETIREE' ? 'Bourse retirée' : 'Bourse gardée',
      ['inscriptionId', 'inscription'],
    ],
    [
      'POST',
      '/frais-scolarite/inscriptions/:inscription/annexes',
      'Autres frais choisis',
    ],
    [
      'POST',
      '/frais-scolarite/inscriptions/:inscription/exceptions',
      'Arrangement accordé',
    ],
    [
      'DELETE',
      '/frais-scolarite/inscriptions/:inscription/exceptions/:exception',
      'Arrangement retiré',
    ],
    [
      'POST',
      '/frais-scolarite/inscriptions/:inscription/lignes',
      'Montant à payer ajouté',
    ],
    [
      'PUT',
      '/frais-scolarite/inscriptions/:inscription/lignes/:ligne',
      'Montant à payer changé',
    ],
    [
      'DELETE',
      '/frais-scolarite/inscriptions/:inscription/lignes/:ligne',
      'Montant à payer retiré',
    ],
    [
      'POST',
      '/frais-scolarite/inscriptions/:inscription/nombre-mois',
      'Nombre de mois à payer changé',
    ],
    [
      'POST',
      '/frais-scolarite/inscriptions/:inscription/reduction',
      'Réduction accordée',
    ],
    [
      'POST',
      '/frais-scolarite/inscriptions/:inscription/reinitialiser',
      'Prix normal remis',
    ],
    [
      'POST',
      '/frais-scolarite/inscriptions/:inscription/retablir-bourse',
      'Bourse rendue',
    ],
  ],
  'Cours et notes': [
    ['POST', '/notes/evaluations', devoir('créé'), 'devoir'],
    ['PATCH', '/notes/evaluations/:devoir', devoir('modifié')],
    ['DELETE', '/notes/evaluations/:devoir', devoir('supprimé')],
    ['PUT', '/notes/evaluations/:devoir/notes', 'Notes mises'],
    [
      'PUT',
      '/notes/evaluations/:devoir/copies',
      'Notes mises sur les copies sans nom',
    ],
    ['PUT', '/notes/evaluations/:devoir/absents', "Absents à l'examen notés"],
    [
      'POST',
      '/notes/evaluations/:devoir/anonymat',
      'Codes donnés pour corriger sans les noms',
    ],
    ['POST', '/notes/evaluations/:devoir/valider', 'Notes validées'],
    [
      'POST',
      '/notes/evaluations/:devoir/rouvrir',
      'Notes rouvertes pour les corriger',
    ],
    [
      'POST',
      '/scolarite/seances',
      'Cours noté, appel fait',
      ['coursId', 'cours'],
    ],
    ['PATCH', '/scolarite/seances/:seance', 'Cours fait corrigé'],
    ['DELETE', '/scolarite/seances/:seance', 'Cours fait retiré'],
    [
      'PATCH',
      '/scolarite/absences/:absenceEtudiant',
      ({ justifiee }) =>
        justifiee === false ? 'Excuse retirée' : 'Absence excusée',
    ],
    [
      'POST',
      '/enseignant/appel',
      ({ correction }) =>
        correction === true
          ? 'Appel corrigé par le professeur'
          : 'Appel envoyé par le professeur',
      ['creneauId', 'creneau'],
    ],
    [
      'POST',
      '/rh/pointage/enseignants/presence',
      'Professeur présent',
      ['creneauId', 'creneau'],
    ],
    [
      'POST',
      '/rh/pointage/enseignants/absence',
      'Professeur absent',
      ['creneauId', 'creneau'],
    ],
    [
      'DELETE',
      '/rh/pointage/enseignants/:creneau',
      'Présence du professeur effacée',
    ],
    [
      'POST',
      '/academique/creneaux',
      "Cours ajouté à l'emploi du temps",
      ['coursId', 'cours'],
    ],
    [
      'PATCH',
      '/academique/creneaux/:creneau',
      "Cours déplacé dans l'emploi du temps",
    ],
    [
      'DELETE',
      '/academique/creneaux/:creneau',
      "Cours retiré de l'emploi du temps",
    ],
    [
      'PATCH',
      '/academique/cours/:cours',
      ({ enseignantId }) =>
        enseignantId === null
          ? 'Professeur retiré de la matière'
          : 'Professeur choisi pour la matière',
    ],
    [
      'POST',
      '/academique/unites',
      'Groupe de matières ajouté',
      ['filiereId', 'filiere'],
    ],
    ['PATCH', '/academique/unites/:unite', 'Groupe de matières modifié'],
    ['DELETE', '/academique/unites/:unite', 'Groupe de matières supprimé'],
    ['POST', '/academique/matieres', 'Matière ajoutée'],
    ['PATCH', '/academique/matieres/:matiere', 'Matière modifiée'],
    ['DELETE', '/academique/matieres/:matiere', 'Matière supprimée'],
    ['POST', '/academique/maquette/copier', 'Matières recopiées'],
    [
      'POST',
      '/academique/maquette/importer',
      'Matières ajoutées depuis Excel',
      ['filiereId', 'filiere'],
    ],
    [
      'POST',
      '/academique/maquette/reconduire',
      "Matières de l'an dernier reprises",
    ],
    [
      'POST',
      '/deliberations/classes/:classe/semestres/:semestre/cloturer',
      jury("Résultats de l'année validés", 'Résultats validés : semestre'),
    ],
    [
      'POST',
      '/deliberations/classes/:classe/semestres/:semestre/rouvrir',
      jury("Résultats de l'année rouverts", 'Résultats rouverts : semestre'),
    ],
    [
      'POST',
      '/deliberations/classes/:classe/reinscriptions',
      "Étudiants réinscrits pour l'année suivante",
    ],
    [
      'POST',
      '/deliberations/dettes/:dette/rattrapage',
      'Note de rattrapage mise',
    ],
  ],
  Dépenses: [
    ['POST', '/depenses', 'Demande de dépense préparée', 'depense'],
    ['PATCH', '/depenses/:depense', 'Demande de dépense corrigée'],
    ['POST', '/depenses/:depense/soumettre', 'Demande de dépense envoyée'],
    ['POST', '/depenses/deja-payee', 'Dépense déjà payée notée', 'depense'],
    [
      'POST',
      '/depenses/:depense/valider',
      ({ mode }) =>
        mode ? 'Dépense validée et payée' : 'Accord donné pour une dépense',
    ],
    ['POST', '/depenses/:depense/rejeter', 'Dépense refusée'],
    [
      'POST',
      '/depenses/:depense/reprendre',
      'Demande de dépense reprise pour la corriger',
    ],
    ['POST', '/depenses/:depense/annuler', 'Dépense annulée'],
    ['POST', '/depenses/:depense/reception', 'Livraison reçue'],
    ['POST', '/depenses/:depense/facture', 'Facture enregistrée'],
    ['POST', '/depenses/:depense/decaissements', 'Dépense payée'],
    ['POST', '/depenses/:depense/pieces', 'Document joint à la dépense'],
    [
      'DELETE',
      '/depenses/:depense/pieces/:piece',
      'Document retiré de la dépense',
    ],
    [
      'PUT',
      '/finances/budget',
      'Budget modifié',
      ['categorieId', 'categorieDepense'],
    ],
    ['POST', '/finances/exercices', 'Année de budget ouverte'],
    [
      'PATCH',
      '/finances/exercices/:exercice',
      ({ cloture }) =>
        cloture === true
          ? 'Année de budget terminée'
          : cloture === false
            ? 'Année de budget rouverte'
            : 'Année de budget modifiée',
    ],
    ['POST', '/finances/categories', 'Catégorie de dépense ajoutée'],
    [
      'PATCH',
      '/finances/categories/:categorie',
      'Catégorie de dépense modifiée',
    ],
    ['POST', '/finances/fournisseurs', 'Fournisseur ajouté'],
    ['PATCH', '/finances/fournisseurs/:fournisseur', 'Fournisseur modifié'],
    ['PATCH', '/finances/parametres', 'Règle des dépenses changée'],
  ],
  Personnel: [
    ['POST', '/rh/employes', 'Employé ajouté', 'employe'],
    ['PATCH', '/rh/employes/:employe', "Fiche d'un employé corrigée"],
    ['POST', '/rh/employes/:employe/sortie', "Départ d'un employé noté"],
    ['POST', '/rh/employes/:employe/reintegration', "Retour d'un employé noté"],
    ['POST', '/rh/employes/:employe/contrats', 'Contrat fait'],
    ['POST', '/rh/contrats/:contrat/augmentation', 'Salaire changé'],
    ['POST', '/rh/contrats/:contrat/fin', 'Contrat terminé'],
    ['POST', '/rh/employes/:employe/conges', 'Congé demandé'],
    [
      'POST',
      '/rh/conges/:conge/decision',
      ({ approuve }) => (approuve === true ? 'Congé accepté' : 'Congé refusé'),
    ],
    ['POST', '/rh/conges/:conge/annulation', 'Congé annulé'],
    ['POST', '/rh/employes/:employe/absences', "Absence d'un employé notée"],
    ['DELETE', '/rh/absences/:absence', "Absence d'un employé effacée"],
    ['POST', '/documents/EMPLOYE/:employe', 'Document ajouté au dossier'],
    ['PATCH', '/rh/parametres', 'Règle des congés et des horaires changée'],
    [
      'PUT',
      '/rh/pointage/personnel/:employe',
      "Heure d'arrivée ou de départ notée",
    ],
    ['DELETE', '/rh/pointage/personnel/:employe', 'Présence effacée'],
    [
      'POST',
      '/rh/pointage/personnel/:employe/absence',
      "Absence d'un employé notée",
    ],
    ['POST', '/rh/pointage/scan', 'Présence notée avec la carte'],
    [
      'POST',
      '/rh/cartes',
      ({ employeIds }) =>
        compter(employeIds, "Carte d'employé faite", "cartes d'employé faites"),
      ['employeIds', 'employe'],
    ],
    [
      'POST',
      '/rh/cartes/:carteEmploye/desactivation',
      "Carte d'employé bloquée",
    ],
    [
      'POST',
      '/candidatures-personnel',
      'Candidature à un poste enregistrée',
      'candidature',
    ],
    ['PATCH', '/candidatures-personnel/:candidature', candidature],
    ['PATCH', '/candidatures-personnel/:candidature/elements/:piece', piece],
    ['POST', '/paie/periodes', 'Paie du mois préparée', 'paie'],
    ['POST', '/paie/periodes/:paie/recalculer', 'Paie recalculée'],
    ['POST', '/paie/periodes/:paie/valider', 'Paie validée'],
    ['POST', '/paie/periodes/:paie/rouvrir', 'Paie rouverte pour la corriger'],
    ['POST', '/paie/periodes/:paie/payer', 'Salaires versés'],
    [
      'POST',
      '/paie/periodes/:paie/echeances',
      "Heures d'un professeur payées avant la date prévue",
    ],
    ['PATCH', '/paie/bulletins/:bulletin', 'Bulletin de paie corrigé'],
    ['POST', '/paie/rubriques', 'Prime ou retenue créée'],
    ['PATCH', '/paie/rubriques/:rubrique', 'Prime ou retenue modifiée'],
    [
      'PUT',
      '/paie/employes/:employe/rubriques',
      "Prime ou retenue d'un employé changée",
    ],
    [
      'PATCH',
      '/evaluations-personnel/fiches/:employe',
      "Questions d'évaluation changées",
    ],
    [
      'POST',
      '/evaluations-personnel/campagnes',
      'Évaluation du personnel commencée',
    ],
    [
      'PATCH',
      '/evaluations-personnel/campagnes/:campagne',
      "Dates de l'évaluation du personnel changées",
    ],
    [
      'POST',
      '/evaluations-personnel/campagnes/:campagne/cloturer',
      'Évaluation du personnel terminée',
    ],
    [
      'POST',
      '/evaluations-personnel/campagnes/:campagne/rouvrir',
      'Évaluation du personnel rouverte',
    ],
    [
      'PUT',
      '/evaluations-personnel/evaluations/:evaluation/responsable',
      ({ terminer }) =>
        terminer === true ? 'Employé noté' : "Notes d'un employé préparées",
    ],
    [
      'PUT',
      '/evaluations-personnel/evaluations/:evaluation/fiche-papier',
      "Feuille d'évaluation recopiée",
    ],
    [
      'PUT',
      '/mon-evaluation/:evaluation',
      ({ terminer }) =>
        terminer === true
          ? "Évaluation remplie par l'employé"
          : "Évaluation commencée par l'employé",
    ],
  ],
  Comptabilité: [
    ['POST', '/comptabilite/entrees', "Entrée d'argent ajoutée", 'ecriture'],
    [
      'POST',
      '/comptabilite/ecritures',
      'Écriture comptable ajoutée',
      'ecriture',
    ],
    [
      'POST',
      '/comptabilite/ecritures/:ecriture/valider',
      'Écriture comptable validée',
    ],
    [
      'POST',
      '/comptabilite/ecritures/:ecriture/extourner',
      'Écriture comptable annulée',
    ],
    [
      'DELETE',
      '/comptabilite/ecritures/:ecriture',
      'Écriture comptable supprimée',
    ],
    ['POST', '/comptabilite/comptes', 'Compte comptable ajouté'],
    ['PATCH', '/comptabilite/comptes/:compte', 'Compte comptable modifié'],
    [
      'PUT',
      '/rapports/journal-operations/solde-depart',
      'Argent de départ noté',
    ],
  ],
  Réglages: [
    ['POST', '/academique/annees', 'Année scolaire ouverte'],
    ['PATCH', '/academique/annees/:annee', 'Année scolaire modifiée'],
    ['POST', '/academique/niveaux', 'Niveau ajouté'],
    ['PATCH', '/academique/niveaux/:niveau', 'Niveau modifié'],
    ['POST', '/academique/filieres', 'Filière ajoutée', 'filiere'],
    ['PATCH', '/academique/filieres/:filiere', 'Filière modifiée'],
    [
      'POST',
      '/academique/filieres/rapprochement',
      'Inscriptions reliées à leur filière',
    ],
    ['POST', '/academique/poles', 'Pôle ajouté'],
    ['PATCH', '/academique/poles/:pole', 'Pôle modifié'],
    ['POST', '/academique/poles/structure-type', 'Pôles et filières préparés'],
    ['POST', '/academique/salles', 'Salle ajoutée'],
    ['PATCH', '/academique/salles/:salle', 'Salle modifiée'],
    ['PATCH', '/academique/parametres', 'Règle de passage changée'],
    [
      'POST',
      '/academique/importer',
      'Années et filières reprises des inscriptions',
    ],
    ['POST', '/types-bourse', 'Bourse ajoutée à la liste'],
    ['PATCH', '/types-bourse/:bourse', 'Bourse modifiée dans la liste'],
    ['DELETE', '/types-bourse/:bourse', 'Bourse supprimée de la liste'],
    [
      'POST',
      '/types-bourse/:bourse/echeances',
      "Date de paiement d'une bourse ajoutée",
    ],
    ['POST', '/elements-requis', 'Pièce ou frais ajouté à la liste'],
    [
      'PATCH',
      '/elements-requis/:element',
      'Pièce ou frais modifié dans la liste',
    ],
    [
      'DELETE',
      '/elements-requis/:element',
      'Pièce ou frais supprimé de la liste',
    ],
    ['PUT', '/frais-scolarite/calendrier', 'Mois à payer changés'],
    ['PUT', '/frais-scolarite/tarifs', 'Prix de la scolarité changé'],
    [
      'POST',
      '/frais-scolarite/appliquer',
      'Nouveaux prix appliqués aux étudiants',
    ],
    ['POST', '/frais-scolarite/bourses', 'Bourse ajoutée à la liste'],
    [
      'PUT',
      '/frais-scolarite/bourses/:bourse',
      'Bourse modifiée dans la liste',
    ],
    ['POST', '/frais-scolarite/annexes', 'Autre frais ajouté à la liste'],
    [
      'PUT',
      '/frais-scolarite/annexes/:annexe',
      'Autre frais modifié dans la liste',
    ],
    [
      'PATCH',
      '/frais-scolarite/annexes/:annexe/actif',
      ({ actif }) =>
        actif === true ? 'Autre frais remis' : 'Autre frais arrêté',
    ],
    ['POST', '/utilisateurs', "Compte d'un collègue créé", 'utilisateur'],
    ['DELETE', '/utilisateurs/:utilisateur', "Compte d'un collègue supprimé"],
    [
      'PATCH',
      '/utilisateurs/:utilisateur/acces',
      "Droits d'un collègue changés",
    ],
    [
      'PATCH',
      '/utilisateurs/me',
      ({ motDePasse, nouveauMotDePasse }) =>
        motDePasse !== undefined || nouveauMotDePasse !== undefined
          ? 'Mot de passe changé'
          : 'Son propre compte modifié',
    ],
    ['POST', '/utilisateurs/me/photo', 'Photo de son compte changée'],
    ['DELETE', '/utilisateurs/me/photo', 'Photo de son compte retirée'],
    ['POST', '/utilisateurs/postes', 'Poste créé'],
    ['PATCH', '/utilisateurs/postes/:poste', "Droits d'un poste changés"],
    ['DELETE', '/utilisateurs/postes/:poste', 'Poste supprimé'],
    [
      'PATCH',
      '/utilisateurs/:utilisateur/mot-de-passe',
      "Mot de passe d'un collègue changé",
    ],
    [
      'POST',
      '/corbeille/:element/restaurer',
      'Élément supprimé remis en place',
    ],
    ['DELETE', '/corbeille/:element', 'Élément supprimé pour toujours'],
    ['POST', '/sauvegardes', 'Copie de sécurité faite'],
    [
      'POST',
      '/sauvegardes/:sauvegarde/copie-externe',
      'Copie de sécurité gardée ailleurs',
    ],
    ['POST', '/sauvegardes/:sauvegarde/test', 'Copie de sécurité vérifiée'],
    ['POST', '/suggestions', 'Idée envoyée'],
    ['PATCH', '/suggestions/:suggestion/lue', 'Idée lue'],
    ['POST', '/formations', 'Formation des étudiants ajoutée'],
    ['PATCH', '/formations/:formation', 'Formation des étudiants modifiée'],
    ['DELETE', '/formations/:formation', 'Formation des étudiants retirée'],
    ['POST', '/vitrine/gestion/diapositives', 'Image du site ajoutée'],
    ['PATCH', '/vitrine/gestion/diapositives/:image', 'Image du site modifiée'],
    [
      'DELETE',
      '/vitrine/gestion/diapositives/:image',
      'Image du site supprimée',
    ],
    ['POST', '/vitrine/gestion/ordre', 'Images du site remises en ordre'],
    ['POST', '/vitrine/gestion/actualites', 'Nouvelle du site ajoutée'],
    [
      'PATCH',
      '/vitrine/gestion/actualites/:nouvelle',
      'Nouvelle du site modifiée',
    ],
    [
      'DELETE',
      '/vitrine/gestion/actualites/:nouvelle',
      'Nouvelle du site supprimée',
    ],
    ['POST', '/vitrine/gestion/questions', 'Question du site ajoutée'],
    [
      'PATCH',
      '/vitrine/gestion/questions/:question',
      'Question du site modifiée',
    ],
    [
      'DELETE',
      '/vitrine/gestion/questions/:question',
      'Question du site supprimée',
    ],
    [
      'POST',
      '/vitrine/gestion/questions/ordre',
      'Questions du site remises en ordre',
    ],
  ],
  Connexions: [
    ['POST', '/auth/login', 'Connexion'],
    ['POST', '/auth/empreinte/entrer', 'Connexion par empreinte ou visage'],
    [
      'POST',
      '/auth/empreinte/question',
      'Connexion par empreinte ou visage commencée',
    ],
    [
      'POST',
      '/auth/empreinte/preparer',
      'Activation de son empreinte ou de son visage commencée',
    ],
    [
      'POST',
      '/auth/empreinte',
      'Son empreinte ou son visage activé sur un appareil',
    ],
    [
      'DELETE',
      '/auth/empreinte/:id',
      "Son empreinte ou son visage retiré d'un appareil",
    ],
  ],
};

const GENRES = new Set<string>([
  'personne',
  'demande',
  'inscription',
  'prospect',
  'lyceen',
  'carte',
  'annonce',
  'paiement',
  'filiere',
  'classe',
  'cours',
  'creneau',
  'seance',
  'absenceEtudiant',
  'devoir',
  'dette',
  'depense',
  'employe',
  'contrat',
  'conge',
  'absence',
  'carteEmploye',
  'candidature',
  'paie',
  'bulletin',
  'evaluation',
  'ecriture',
  'compte',
  'utilisateur',
] satisfies Genre[]);

// Un document se range dans le dossier d'une personne, d'une demande, d'une
// inscription ou d'un employé : l'adresse dit lequel.
const CIBLES_DE_DOCUMENT: Record<string, Genre> = {
  PERSONNE: 'personne',
  DEMANDE_BOURSE: 'demande',
  INSCRIPTION: 'inscription',
  EMPLOYE: 'employe',
};

type RegleLue = {
  methode: Methode;
  route: string;
  motif: RegExp;
  parties: string[];
  phrase: Phrase;
  sujet?: Sujet;
  rubrique: Rubrique;
};

// L'adresse la plus précise d'abord.
const TOUTES: RegleLue[] = RUBRIQUES.flatMap((rubrique) =>
  REGLES[rubrique].map(([methode, route, phrase, sujet]) => ({
    methode,
    route,
    motif: new RegExp(`^${route.replace(/:\w+/g, '([^/]+)')}$`),
    parties: [...route.matchAll(/:(\w+)/g)].map((partie) => partie[1]),
    phrase,
    sujet,
    rubrique,
  })),
).sort((premiere, seconde) => premiere.parties.length - seconde.parties.length);

// Sans phrase exacte (consultation refusée, très ancienne ligne), l'adresse ou
// le sujet enregistré dit au moins de quelle partie du logiciel il s'agit.
const PAR_ADRESSE: Array<[string, Rubrique]> = [
  ['/inscriptions', 'Étudiants'],
  ['/etudiants', 'Étudiants'],
  ['/personnes', 'Étudiants'],
  ['/cartes', 'Étudiants'],
  ['/comptes-etudiants', 'Étudiants'],
  ['/documents', 'Étudiants'],
  ['/annonces', 'Étudiants'],
  ['/academique/classes', 'Étudiants'],
  ['/demandes-bourse', 'Candidats'],
  ['/prospects', 'Candidats'],
  ['/futurs-etudiants', 'Candidats'],
  ['/paiements', 'Paiements'],
  ['/frais-scolarite/inscriptions', 'Paiements'],
  ['/rapports/mensualites', 'Paiements'],
  ['/rapports/paiements-en-retard', 'Paiements'],
  ['/rapports/recouvrement', 'Paiements'],
  ['/notes', 'Cours et notes'],
  ['/deliberations', 'Cours et notes'],
  ['/scolarite', 'Cours et notes'],
  ['/enseignant', 'Cours et notes'],
  ['/academique/cours', 'Cours et notes'],
  ['/academique/creneaux', 'Cours et notes'],
  ['/depenses', 'Dépenses'],
  ['/finances', 'Dépenses'],
  ['/rh', 'Personnel'],
  ['/paie', 'Personnel'],
  ['/candidatures-personnel', 'Personnel'],
  ['/evaluations-personnel', 'Personnel'],
  ['/mon-evaluation', 'Personnel'],
  ['/comptabilite', 'Comptabilité'],
  ['/rapports/journal-operations', 'Comptabilité'],
  ['/auth', 'Connexions'],
];
const PAR_SUJET: Record<string, Rubrique> = {
  'demande de bourse': 'Candidats',
  prospect: 'Candidats',
  inscription: 'Étudiants',
  'fiche personne': 'Étudiants',
  paiement: 'Paiements',
  dépense: 'Dépenses',
  budget: 'Dépenses',
  notes: 'Cours et notes',
  délibération: 'Cours et notes',
  'séance de cours': 'Cours et notes',
  'dossier de recrutement': 'Personnel',
  'dossier du personnel': 'Personnel',
  paie: 'Personnel',
  'écriture comptable': 'Comptabilité',
  session: 'Connexions',
};

/** Un écran ou une action que le poste de la personne ne permet pas. */
export const ACCES_REFUSE = 'Accès refusé';

/** Une ligne du journal, telle qu'elle est enregistrée. */
export type Evenement = {
  action: string;
  ressource: string;
  entiteId: string | null;
  methode?: string | null;
  chemin?: string | null;
  donnees?: unknown;
};

export type Description = {
  phrase: string;
  rubrique: Rubrique;
  /** Ce que l'action concerne, quand on peut le retrouver. */
  cible: { genre: Genre; id: string } | null;
};

const objet = (valeur: unknown): Valeurs =>
  valeur && typeof valeur === 'object' && !Array.isArray(valeur)
    ? (valeur as Valeurs)
    : {};

/** Les valeurs envoyées avec l'action (sans les secrets). */
export const valeursEnvoyees = (evenement: Pick<Evenement, 'donnees'>) =>
  objet(objet(evenement.donnees).envoye);

/**
 * Les codes d'une classe partent par petits paquets : à qui celui-ci en a donné.
 * Vide pour toute autre action.
 */
export const codesDonnes = (evenement: Evenement): string[] => {
  if (
    evenement.methode !== 'POST' ||
    evenement.chemin !== '/comptes-etudiants/codes'
  )
    return [];
  const { personneIds } = valeursEnvoyees(evenement);
  return Array.isArray(personneIds)
    ? personneIds.filter((id): id is string => typeof id === 'string')
    : [];
};

/** « Création · paiement » devient « Ajout · paiement » : le mot du quotidien. */
const ancienne = (action: string) => {
  const texte = action
    .replace(/^Refusé · /, '')
    .replace(/^Création · /, 'Ajout · ')
    .replace(/^Rejet · /, 'Refus · ')
    .replace(/^Versement · /, 'Paiement · ');
  return texte.charAt(0).toLocaleUpperCase('fr') + texte.slice(1);
};

function regleDe(evenement: Evenement) {
  const chemin = evenement.chemin?.replace(/\/$/, '');
  if (!chemin || !evenement.methode) return null;
  for (const regle of TOUTES) {
    if (regle.methode !== evenement.methode) continue;
    const trouve = regle.motif.exec(chemin);
    if (trouve)
      return {
        regle,
        adresse: Object.fromEntries(
          regle.parties.map((nom, rang) => [nom, trouve[rang + 1]]),
        ),
      };
  }
  return null;
}

function cibleDe(
  evenement: Evenement,
  regle: RegleLue,
  adresse: Record<string, string>,
): Description['cible'] {
  if (regle.route === '/documents/:cible/:id') {
    const genre = CIBLES_DE_DOCUMENT[adresse.cible?.toUpperCase()];
    return genre ? { genre, id: adresse.id } : null;
  }
  // Un seul étudiant est concerné : c'est de lui qu'on parle, pas de sa classe.
  const { inscriptionIds } = valeursEnvoyees(evenement);
  if (
    Array.isArray(inscriptionIds) &&
    inscriptionIds.length === 1 &&
    typeof inscriptionIds[0] === 'string'
  )
    return { genre: 'inscription', id: inscriptionIds[0] };
  // Le dernier nom connu de l'adresse : l'étudiant plutôt que sa classe.
  const nomme = regle.parties.findLast((nom) => GENRES.has(nom));
  if (nomme) return { genre: nomme as Genre, id: adresse[nomme] };
  if (Array.isArray(regle.sujet)) {
    const [champ, genre] = regle.sujet;
    const valeur = valeursEnvoyees(evenement)[champ];
    const id: unknown =
      Array.isArray(valeur) && valeur.length === 1 ? valeur[0] : valeur;
    return typeof id === 'string' ? { genre, id } : null;
  }
  return regle.sujet && evenement.entiteId
    ? { genre: regle.sujet, id: evenement.entiteId }
    : null;
}

/** Dit une ligne du journal avec les mots de l'écran où l'action se fait. */
export function decrire(evenement: Evenement): Description {
  const trouvee = regleDe(evenement);
  if (trouvee) {
    const { regle, adresse } = trouvee;
    return {
      phrase:
        typeof regle.phrase === 'string'
          ? regle.phrase
          : regle.phrase(valeursEnvoyees(evenement), adresse),
      rubrique: regle.rubrique,
      cible: cibleDe(evenement, regle, adresse),
    };
  }
  const { chemin } = evenement;
  const rubrique =
    (chemin &&
      PAR_ADRESSE.find(
        ([debut]) => chemin === debut || chemin.startsWith(`${debut}/`),
      )?.[1]) ||
    PAR_SUJET[evenement.ressource] ||
    'Réglages';
  return {
    phrase:
      evenement.action === ACCES_REFUSE
        ? 'Écran ou action non permis'
        : ancienne(evenement.action),
    rubrique,
    cible: null,
  };
}

/** La phrase existe-t-elle pour cette route ? Sert à vérifier qu'aucune n'est oubliée. */
export const aUnePhrase = (methode: string, route: string) =>
  TOUTES.some(
    (regle) =>
      regle.methode === methode &&
      regle.route.replace(/:\w+/g, ':') === route.replace(/:\w+/g, ':'),
  );

/** Les lignes du journal qui appartiennent à une rubrique du menu. */
export function filtreRubrique(
  rubrique: string,
): Prisma.JournalActiviteWhereInput | null {
  const regles = TOUTES.filter((regle) => regle.rubrique === rubrique);
  if (!regles.length) return null;
  return {
    OR: [
      ...regles.map(({ methode, route }) =>
        route.includes(':')
          ? {
              methode,
              chemin: {
                startsWith: route.slice(0, route.indexOf(':')),
                endsWith: route
                  .slice(route.lastIndexOf(':'))
                  .replace(/^:\w+/, ''),
                // Les documents des employés se rangent avec le personnel.
                ...(route === '/documents/:cible/:id'
                  ? { not: { startsWith: '/documents/EMPLOYE/' } }
                  : {}),
              },
            }
          : { methode, chemin: route },
      ),
      // Les plus anciennes lignes ne gardent que leur sujet.
      {
        chemin: null,
        ressource: {
          in: Object.keys(PAR_SUJET).filter(
            (sujet) => PAR_SUJET[sujet] === rubrique,
          ),
        },
      },
    ],
  };
}
