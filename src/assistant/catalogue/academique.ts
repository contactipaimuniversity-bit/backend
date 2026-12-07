import type { AccessPermission } from '../../auth/access-control';
import { CAHIER_A_COMPLETER } from '../../rh/rh.rules';
import {
  JOURS,
  aucunResultat,
  anneeAcademiqueCourante,
  date,
  jourDeLaSemaine,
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
import type { Contexte, Question, Reponse } from '../assistant.types';

// Structure, emploi du temps et assiduité, notes et délibérations.

const LECTURE: AccessPermission[] = [
  'view:academics',
  'view:teaching',
  'view:grades',
  'view:deliberations',
  'view:academic-stats',
];
const ENSEIGNEMENT: AccessPermission[] = ['view:teaching', 'view:academics'];
const NOTES: AccessPermission[] = ['view:grades', 'view:deliberations'];
const JURY: AccessPermission[] = ['view:deliberations', 'view:academics'];
const STATS: AccessPermission[] = [
  'view:academic-stats',
  'view:deliberations',
  'view:academics',
];

const avecFiliere = { filiere: { select: { code: true, nom: true } } } as const;
const actif = { statut: { not: 'ABANDONNEE' as const } };

// Un enseignant sans rôle de scolarité ne voit que ses propres cours.
const sesCours = ({ enseignantId }: Contexte) =>
  enseignantId ? { enseignantId } : {};

async function classesDeLAnnee(contexte: Contexte) {
  const annee = await anneeAcademiqueCourante(contexte);
  if (!annee) return { annee: null, classes: [] };
  const classes = await contexte.prisma.classe.findMany({
    where: {
      anneeAcademiqueId: annee.id,
      ...(contexte.enseignantId
        ? { cours: { some: { enseignantId: contexte.enseignantId } } }
        : {}),
    },
    include: {
      ...avecFiliere,
      _count: { select: { inscriptions: { where: actif } } },
    },
    orderBy: [
      { filiere: { code: 'asc' } },
      { niveau: 'asc' },
      { groupe: 'asc' },
    ],
  });
  return { annee, classes };
}

// La classe choisie, si l'utilisateur peut la voir.
async function classeChoisie(contexte: Contexte) {
  if (!contexte.parametre) return null;
  return contexte.prisma.classe.findFirst({
    where: {
      id: contexte.parametre,
      ...(contexte.enseignantId
        ? { cours: { some: { enseignantId: contexte.enseignantId } } }
        : {}),
    },
    include: { ...avecFiliere, anneeAcademique: true },
  });
}
const classeManquante: Reponse = {
  texte: 'Choisissez une classe parmi celles qui vous sont ouvertes.',
};

const heures = (minutes: number) =>
  `${nb(Math.round((minutes / 60) * 10) / 10)} h`;

const structure: Question[] = [
  {
    id: 'annee-en-cours',
    domaine: 'Académique',
    question: "Quelle est l'année académique en cours ?",
    motsCles: ['année', 'académique', 'semestre', 'dates', 'rentrée'],
    droits: LECTURE,
    ecran: { libelle: 'Structure académique', chemin: '/academique/structure' },
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      if (!annee)
        return { texte: "Aucune année académique n'est enregistrée." };
      return {
        texte: `L'année en cours est ${annee.libelle}, du ${date(annee.dateDebut)} au ${date(annee.dateFin)}.`,
        chiffres: [
          { libelle: 'Statut', valeur: libelle(annee.statut) },
          {
            libelle: 'Fin du premier semestre',
            valeur: date(annee.finSemestre1),
          },
        ],
      };
    },
  },
  {
    id: 'classes-effectifs',
    domaine: 'Académique',
    question: 'Quelles sont les classes de cette année et leurs effectifs ?',
    motsCles: ['classe', 'effectif', 'groupe', 'combien', 'étudiants'],
    droits: [
      'view:academics',
      'view:deliberations',
      'view:teaching',
      'view:grades',
    ],
    ecran: { libelle: 'Classes et étudiants', chemin: '/academique/classes' },
    async repondre(contexte) {
      const { annee, classes } = await classesDeLAnnee(contexte);
      if (!annee)
        return { texte: "Aucune année académique n'est enregistrée." };
      const total = classes.reduce(
        (somme, classe) => somme + classe._count.inscriptions,
        0,
      );
      return {
        texte: `${pluriel(classes.length, 'classe')} en ${annee.libelle}${contexte.enseignantId ? ' où vous enseignez' : ''}, pour ${pluriel(total, 'étudiant')}.`,
        liste: liste(
          ['Classe', 'Filière', 'Effectif', 'Capacité'],
          classes.map((classe) => [
            nomClasse(classe),
            classe.filiere.nom,
            nb(classe._count.inscriptions),
            classe.capacite ? nb(classe.capacite) : '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'classes-surchargees',
    domaine: 'Académique',
    question: 'Quelles classes dépassent leur capacité ?',
    motsCles: ['capacité', 'surcharge', 'pleine', 'classe', 'places'],
    droits: ['view:academics'],
    ecran: { libelle: 'Classes et étudiants', chemin: '/academique/classes' },
    async repondre(contexte) {
      const { annee, classes } = await classesDeLAnnee(contexte);
      if (!annee)
        return { texte: "Aucune année académique n'est enregistrée." };
      const pleines = classes.filter(
        (classe) =>
          classe.capacite && classe._count.inscriptions > classe.capacite,
      );
      const sansCapacite = classes.filter((classe) => !classe.capacite).length;
      return {
        texte: `${pluriel(pleines.length, 'classe dépasse', 'classes dépassent')} sa capacité en ${annee.libelle}.`,
        chiffres: [
          {
            libelle: 'Classes sans capacité renseignée',
            valeur: nb(sansCapacite),
          },
        ],
        liste: liste(
          ['Classe', 'Effectif', 'Capacité'],
          pleines.map((classe) => [
            nomClasse(classe),
            nb(classe._count.inscriptions),
            nb(classe.capacite!),
          ]),
        ),
      };
    },
  },
  {
    id: 'etudiants-classe',
    domaine: 'Académique',
    question: 'Quels étudiants composent une classe ?',
    motsCles: ['étudiants', 'classe', 'liste', 'appel', 'élèves'],
    droits: [
      'view:academics',
      'view:deliberations',
      'view:teaching',
      'view:grades',
    ],
    parametre: { type: 'classe', libelle: 'Classe' },
    ecran: { libelle: 'Classes et étudiants', chemin: '/academique/classes' },
    async repondre(contexte) {
      const classe = await classeChoisie(contexte);
      if (!classe) return classeManquante;
      const inscrits = await contexte.prisma.inscription.findMany({
        where: { classeId: classe.id, ...actif },
        include: {
          personne: {
            select: { nom: true, prenom: true, matricule: true, sexe: true },
          },
        },
        orderBy: [
          { personne: { nom: 'asc' } },
          { personne: { prenom: 'asc' } },
        ],
      });
      const filles = inscrits.filter(
        (item) => item.personne.sexe === 'F',
      ).length;
      return {
        texte: `${nomClasse(classe)} compte ${pluriel(inscrits.length, 'étudiant')} (${nb(filles)} filles).`,
        liste: liste(
          ['Étudiant', 'Matricule'],
          inscrits.map((item) => [
            nom(item.personne),
            item.personne.matricule ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'filieres-par-pole',
    domaine: 'Académique',
    question: 'Quelles filières sont ouvertes, par pôle ?',
    motsCles: ['filière', 'pôle', 'formation', 'offre', 'ouverte'],
    droits: ['view:academics'],
    ecran: { libelle: 'Structure académique', chemin: '/academique/structure' },
    async repondre({ prisma }) {
      const filieres = await prisma.filiere.findMany({
        where: { actif: true },
        include: { pole: { select: { nom: true, ordre: true } } },
        orderBy: [{ pole: { ordre: 'asc' } }, { nom: 'asc' }],
      });
      return {
        texte: `${pluriel(filieres.length, 'filière active', 'filières actives')}.`,
        liste: liste(
          ['Pôle', 'Code', 'Filière', 'Particularité'],
          filieres.map((item) => [
            item.pole?.nom ?? '—',
            item.code,
            item.nom,
            [
              item.troncCommun ? 'Tronc commun' : null,
              item.niveauFinal ? `s'arrête en ${item.niveauFinal}` : null,
            ]
              .filter(Boolean)
              .join(', ') || '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'maquette-classe',
    domaine: 'Académique',
    question: "Quelles unités d'enseignement et matières suit une classe ?",
    motsCles: [
      'maquette',
      'UE',
      'unité',
      'matière',
      'crédits',
      'coefficient',
      'programme',
    ],
    droits: [
      'view:academics',
      'view:grades',
      'view:deliberations',
      'view:teaching',
    ],
    parametre: { type: 'classe', libelle: 'Classe' },
    ecran: { libelle: 'Structure académique', chemin: '/academique/structure' },
    async repondre(contexte) {
      const classe = await classeChoisie(contexte);
      if (!classe) return classeManquante;
      const unites = await contexte.prisma.uniteEnseignement.findMany({
        where: {
          anneeAcademiqueId: classe.anneeAcademiqueId,
          filiereId: classe.filiereId,
          niveau: classe.niveau,
        },
        include: {
          matieres: { where: { actif: true }, orderBy: { code: 'asc' } },
        },
        orderBy: [{ semestre: 'asc' }, { ordre: 'asc' }],
      });
      const credits = unites.reduce((somme, ue) => somme + ue.credits, 0);
      return {
        texte: `${nomClasse(classe)} : ${pluriel(unites.length, "unité d'enseignement", "unités d'enseignement")} pour ${nb(credits)} crédits.`,
        liste: liste(
          [
            'Semestre',
            'UE',
            'Crédits',
            'Matière',
            'Coefficient',
            'Volume horaire',
          ],
          unites.flatMap((ue) =>
            (ue.matieres.length
              ? ue.matieres.map((matiere) => matiere as typeof matiere | null)
              : [null]
            ).map((matiere) => [
              `S${ue.semestre}`,
              `${ue.code} · ${ue.nom}`,
              nb(ue.credits),
              matiere ? matiere.nom : '—',
              matiere ? nb(Number(matiere.coefficient)) : '—',
              matiere ? `${nb(matiere.volumeHoraire)} h` : '—',
            ]),
          ),
        ),
      };
    },
  },
  {
    id: 'cours-sans-enseignant',
    domaine: 'Académique',
    question: "Quels cours n'ont pas encore d'enseignant ?",
    motsCles: [
      'cours',
      'enseignant',
      'sans',
      'attribuer',
      'affectation',
      'professeur',
    ],
    droits: ['view:academics', 'view:teaching'],
    ecran: { libelle: 'Enseignement', chemin: '/academique/enseignement' },
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      if (!annee)
        return { texte: "Aucune année académique n'est enregistrée." };
      const cours = await contexte.prisma.cours.findMany({
        where: { enseignantId: null, classe: { anneeAcademiqueId: annee.id } },
        include: {
          matiere: { select: { nom: true, volumeHoraire: true } },
          classe: { include: avecFiliere },
        },
        orderBy: [
          { classe: { filiere: { code: 'asc' } } },
          { classe: { niveau: 'asc' } },
        ],
      });
      return {
        texte: `${pluriel(cours.length, "cours n'a", "cours n'ont")} pas d'enseignant en ${annee.libelle}.`,
        liste: liste(
          ['Classe', 'Matière', 'Volume horaire'],
          cours.map((item) => [
            nomClasse(item.classe),
            item.matiere.nom,
            `${nb(item.matiere.volumeHoraire)} h`,
          ]),
        ),
      };
    },
  },
  {
    id: 'charge-enseignants',
    domaine: 'Académique',
    question: 'Combien de cours et d’heures prévues a chaque enseignant ?',
    motsCles: [
      'enseignant',
      'charge',
      'cours',
      'volume horaire',
      'heures',
      'service',
    ],
    droits: ['view:academics', 'view:hr'],
    ecran: { libelle: 'Enseignement', chemin: '/academique/enseignement' },
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      if (!annee)
        return { texte: "Aucune année académique n'est enregistrée." };
      const cours = await contexte.prisma.cours.findMany({
        where: {
          enseignantId: { not: null },
          classe: { anneeAcademiqueId: annee.id },
        },
        select: {
          enseignant: { select: { nom: true, prenom: true, categorie: true } },
          matiere: { select: { volumeHoraire: true } },
        },
      });
      const parEnseignant = new Map<
        string,
        { categorie: string; n: number; heures: number }
      >();
      for (const item of cours) {
        const cle = nom(item.enseignant);
        const cumul = parEnseignant.get(cle) ?? {
          categorie: item.enseignant!.categorie,
          n: 0,
          heures: 0,
        };
        parEnseignant.set(cle, {
          ...cumul,
          n: cumul.n + 1,
          heures: cumul.heures + item.matiere.volumeHoraire,
        });
      }
      return {
        texte: `${pluriel(parEnseignant.size, 'enseignant a', 'enseignants ont')} des cours en ${annee.libelle}.`,
        liste: liste(
          ['Enseignant', 'Catégorie', 'Cours', 'Volume horaire prévu'],
          [...parEnseignant.entries()]
            .sort((a, b) => b[1].heures - a[1].heures)
            .map(([enseignant, cumul]) => [
              enseignant,
              libelle(cumul.categorie),
              nb(cumul.n),
              `${nb(cumul.heures)} h`,
            ]),
        ),
      };
    },
  },
  {
    id: 'mes-cours',
    domaine: 'Académique',
    question: 'Quels cours me sont attribués ?',
    motsCles: ['mes cours', 'attribués', 'enseigne', 'mes classes', 'matières'],
    droits: ['view:teaching', 'view:grades'],
    ecran: { libelle: 'Enseignement', chemin: '/academique/enseignement' },
    async repondre(contexte) {
      if (!contexte.employeId)
        return {
          texte:
            "Votre compte n'est pas relié à un dossier du personnel : aucun cours ne peut vous être attribué.",
        };
      const annee = await anneeAcademiqueCourante(contexte);
      const cours = await contexte.prisma.cours.findMany({
        where: {
          enseignantId: contexte.employeId,
          ...(annee ? { classe: { anneeAcademiqueId: annee.id } } : {}),
        },
        include: {
          matiere: { select: { nom: true, volumeHoraire: true } },
          classe: { include: avecFiliere },
        },
      });
      return {
        texte: `${pluriel(cours.length, 'cours vous est attribué', 'cours vous sont attribués')}${annee ? ` en ${annee.libelle}` : ''}.`,
        liste: liste(
          ['Classe', 'Matière', 'Volume horaire'],
          cours.map((item) => [
            nomClasse(item.classe),
            item.matiere.nom,
            `${nb(item.matiere.volumeHoraire)} h`,
          ]),
        ),
      };
    },
  },
  {
    id: 'salles',
    domaine: 'Académique',
    question: 'Quelles salles sont disponibles et quelle est leur capacité ?',
    motsCles: ['salle', 'capacité', 'local', 'amphi'],
    droits: ENSEIGNEMENT,
    ecran: { libelle: 'Structure académique', chemin: '/academique/structure' },
    async repondre({ prisma }) {
      const salles = await prisma.salle.findMany({
        where: { actif: true },
        orderBy: { nom: 'asc' },
      });
      return {
        texte: `${pluriel(salles.length, 'salle active', 'salles actives')}.`,
        liste: liste(
          ['Salle', 'Capacité'],
          salles.map((item) => [
            item.nom,
            item.capacite ? `${nb(item.capacite)} places` : '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'regles-calcul',
    domaine: 'Académique',
    question: 'Quelles sont les règles de calcul des notes et des résultats ?',
    motsCles: [
      'règle',
      'calcul',
      'moyenne',
      'contrôle continu',
      'examen',
      'compensation',
      'crédits',
    ],
    droits: LECTURE,
    ecran: { libelle: 'Structure académique', chemin: '/academique/structure' },
    async repondre({ prisma }) {
      const regles = await prisma.parametresAcademiques.findUnique({
        where: { id: 'academique' },
      });
      // Valeurs par défaut du schéma tant que rien n'a été enregistré.
      const cc = Number(regles?.poidsControleContinu ?? 40);
      const oui = (valeur: boolean) => (valeur ? 'Oui' : 'Non');
      return {
        texte: `La moyenne d'une matière compte le contrôle continu pour ${nb(cc)} % et l'examen pour ${nb(100 - cc)} %. Une matière est validée à partir de ${nb(Number(regles?.moyenneValidation ?? 10))}/20.`,
        chiffres: [
          {
            libelle: 'Note éliminatoire',
            valeur:
              regles?.noteEliminatoire === null ||
              regles?.noteEliminatoire === undefined
                ? 'Aucune'
                : `${nb(Number(regles.noteEliminatoire))}/20`,
          },
          {
            libelle: 'Compensation au semestre',
            valeur: oui(regles?.compensationSemestre ?? true),
          },
          {
            libelle: "Compensation sur l'année",
            valeur: oui(regles?.compensationAnnuelle ?? true),
          },
          {
            libelle: 'Crédits pour passer avec des dettes',
            valeur: nb(regles?.creditsPassage ?? 45),
          },
          {
            libelle: "Seuil d'alerte d'absences non justifiées",
            valeur: `${nb(Number(regles?.seuilAbsences ?? 30))} % des heures`,
          },
          {
            libelle: 'Anonymat obligatoire',
            valeur: oui(regles?.anonymatObligatoire ?? false),
          },
        ],
      };
    },
  },
  {
    id: 'annonces-actives',
    domaine: 'Académique',
    question: 'Quelles annonces les étudiants voient-ils en ce moment ?',
    motsCles: ['annonce', 'message', 'étudiants', 'information', 'publiée'],
    droits: ['view:announcements'],
    ecran: { libelle: 'Annonces', chemin: '/annonces' },
    async repondre({ prisma, maintenant }) {
      const annonces = await prisma.annonce.findMany({
        where: {
          publieeLe: { lte: maintenant },
          OR: [{ expireLe: null }, { expireLe: { gt: maintenant } }],
        },
        orderBy: [{ epinglee: 'desc' }, { publieeLe: 'desc' }],
      });
      return {
        texte: `${pluriel(annonces.length, 'annonce est', 'annonces sont')} visible${annonces.length > 1 ? 's' : ''} par les étudiants.`,
        liste: liste(
          ['Titre', 'Importance', 'Destinataires', 'Publiée le', 'Expire le'],
          annonces.map((item) => [
            item.titre,
            item.importance === 'IMPORTANTE' ? 'Importante' : 'Normale',
            item.personneId
              ? 'Un étudiant'
              : item.classeId
                ? 'Une classe'
                : item.filiereId || item.niveau
                  ? 'Une filière ou un niveau'
                  : 'Tous',
            date(item.publieeLe),
            date(item.expireLe),
          ]),
        ),
      };
    },
  },
];

// Assiduité d'une classe, comme l'écran : heures manquées sans justification
// face aux heures tenues par toute la classe.
async function assiduiteDesClasses(contexte: Contexte, classeIds: string[]) {
  const seances = await contexte.prisma.seanceCours.findMany({
    where: { cours: { classeId: { in: classeIds } } },
    select: {
      dureeMinutes: true,
      cours: { select: { classeId: true } },
      absences: { select: { inscriptionId: true, justifiee: true } },
    },
  });
  const tenues = new Map<string, number>();
  const injustifiees = new Map<string, number>();
  for (const seance of seances) {
    tenues.set(
      seance.cours.classeId,
      (tenues.get(seance.cours.classeId) ?? 0) + seance.dureeMinutes,
    );
    for (const absence of seance.absences)
      if (!absence.justifiee)
        injustifiees.set(
          absence.inscriptionId,
          (injustifiees.get(absence.inscriptionId) ?? 0) + seance.dureeMinutes,
        );
  }
  return { tenues, injustifiees };
}

const assiduite: Question[] = [
  {
    id: 'cours-aujourdhui',
    domaine: 'Assiduité et emploi du temps',
    question: "Quels cours sont prévus aujourd'hui ?",
    motsCles: [
      'cours',
      'aujourd',
      'emploi du temps',
      'programme',
      'journée',
      'créneau',
    ],
    droits: [...ENSEIGNEMENT, 'view:grades'],
    ecran: {
      libelle: 'Tableau de bord académique',
      chemin: '/academique/tableau-de-bord',
    },
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      if (!annee)
        return { texte: "Aucune année académique n'est enregistrée." };
      const jour = jourDeLaSemaine(contexte.maintenant);
      const creneaux = await contexte.prisma.creneau.findMany({
        where: {
          jour,
          cours: {
            classe: { anneeAcademiqueId: annee.id },
            ...sesCours(contexte),
          },
        },
        include: {
          salle: { select: { nom: true } },
          cours: {
            include: {
              matiere: { select: { nom: true } },
              enseignant: { select: { nom: true, prenom: true } },
              classe: { include: avecFiliere },
            },
          },
        },
        orderBy: { heureDebut: 'asc' },
      });
      return {
        texte: `${JOURS[jour]} : ${pluriel(creneaux.length, 'cours prévu', 'cours prévus')} à l'emploi du temps${contexte.enseignantId ? ' pour vous' : ''}.`,
        liste: liste(
          ['Heure', 'Classe', 'Matière', 'Enseignant', 'Salle'],
          creneaux.map((item) => [
            `${item.heureDebut}–${item.heureFin}`,
            nomClasse(item.cours.classe),
            item.cours.matiere.nom,
            nom(item.cours.enseignant),
            item.salle?.nom ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'emploi-du-temps-classe',
    domaine: 'Assiduité et emploi du temps',
    question: "Quel est l'emploi du temps d'une classe ?",
    motsCles: ['emploi du temps', 'classe', 'semaine', 'horaires', 'planning'],
    droits: [...ENSEIGNEMENT, 'view:grades'],
    parametre: { type: 'classe', libelle: 'Classe' },
    ecran: { libelle: 'Enseignement', chemin: '/academique/enseignement' },
    async repondre(contexte) {
      const classe = await classeChoisie(contexte);
      if (!classe) return classeManquante;
      const creneaux = await contexte.prisma.creneau.findMany({
        where: { cours: { classeId: classe.id } },
        include: {
          salle: { select: { nom: true } },
          cours: {
            include: {
              matiere: { select: { nom: true } },
              enseignant: { select: { nom: true, prenom: true } },
            },
          },
        },
        orderBy: [{ jour: 'asc' }, { heureDebut: 'asc' }],
      });
      return {
        texte: `${nomClasse(classe)} : ${pluriel(creneaux.length, 'créneau', 'créneaux')} par semaine.`,
        liste: liste(
          ['Jour', 'Heure', 'Matière', 'Enseignant', 'Salle'],
          creneaux.map((item) => [
            JOURS[item.jour] ?? String(item.jour),
            `${item.heureDebut}–${item.heureFin}`,
            item.cours.matiere.nom,
            nom(item.cours.enseignant),
            item.salle?.nom ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'seances-7-jours',
    domaine: 'Assiduité et emploi du temps',
    question:
      'Combien de séances ont été tenues ces 7 derniers jours, par enseignant ?',
    motsCles: [
      'séance',
      'tenue',
      'cahier de textes',
      'semaine',
      'heures',
      'enseignant',
    ],
    droits: ENSEIGNEMENT,
    ecran: { libelle: 'Enseignement', chemin: '/academique/enseignement' },
    async repondre(contexte) {
      const seances = await contexte.prisma.seanceCours.findMany({
        where: {
          date: septDerniersJours(contexte.maintenant),
          cours: sesCours(contexte),
        },
        select: {
          dureeMinutes: true,
          enseignant: { select: { nom: true, prenom: true } },
        },
      });
      const parEnseignant = new Map<string, { n: number; minutes: number }>();
      for (const item of seances) {
        const cle = nom(item.enseignant);
        const cumul = parEnseignant.get(cle) ?? { n: 0, minutes: 0 };
        parEnseignant.set(cle, {
          n: cumul.n + 1,
          minutes: cumul.minutes + item.dureeMinutes,
        });
      }
      return {
        texte: `${pluriel(seances.length, 'séance tenue', 'séances tenues')} ces 7 derniers jours, soit ${heures(seances.reduce((somme, item) => somme + item.dureeMinutes, 0))}.`,
        liste: liste(
          ['Enseignant', 'Séances', 'Heures'],
          [...parEnseignant.entries()]
            .sort((a, b) => b[1].minutes - a[1].minutes)
            .map(([enseignant, cumul]) => [
              enseignant,
              nb(cumul.n),
              heures(cumul.minutes),
            ]),
        ),
      };
    },
  },
  {
    id: 'cahiers-a-completer',
    domaine: 'Assiduité et emploi du temps',
    question: 'Quelles séances ont un cahier de textes à compléter ?',
    motsCles: [
      'cahier de textes',
      'compléter',
      'contenu',
      'séance',
      'émargement',
    ],
    droits: ENSEIGNEMENT,
    ecran: { libelle: 'Enseignement', chemin: '/academique/enseignement' },
    async repondre(contexte) {
      const seances = await contexte.prisma.seanceCours.findMany({
        where: { contenu: CAHIER_A_COMPLETER, cours: sesCours(contexte) },
        include: {
          enseignant: { select: { nom: true, prenom: true } },
          cours: {
            include: {
              matiere: { select: { nom: true } },
              classe: { include: avecFiliere },
            },
          },
        },
        orderBy: { date: 'asc' },
      });
      return {
        texte: `${pluriel(seances.length, 'séance a', 'séances ont')} un cahier de textes encore à compléter.`,
        liste: liste(
          ['Date', 'Classe', 'Matière', 'Enseignant'],
          seances.map((item) => [
            date(item.date),
            nomClasse(item.cours.classe),
            item.cours.matiere.nom,
            nom(item.enseignant),
          ]),
        ),
      };
    },
  },
  {
    id: 'absences-enseignants-mois',
    domaine: 'Assiduité et emploi du temps',
    question: 'Quels enseignants se sont absentés ce mois-ci ?',
    motsCles: ['absence', 'enseignant', 'professeur', 'mois', 'non venu'],
    droits: [...ENSEIGNEMENT, 'view:hr'],
    ecran: { libelle: 'Enseignement', chemin: '/academique/enseignement' },
    async repondre(contexte) {
      const absences = await contexte.prisma.absenceEnseignant.findMany({
        where: {
          date: moisEnCours(contexte.maintenant),
          ...sesCours(contexte),
        },
        include: {
          enseignant: { select: { nom: true, prenom: true } },
          cours: {
            include: {
              matiere: { select: { nom: true } },
              classe: { include: avecFiliere },
            },
          },
        },
        orderBy: { date: 'desc' },
      });
      const nonJustifiees = absences.filter((item) => !item.justifiee).length;
      return {
        texte: `${pluriel(absences.length, 'absence d’enseignant', 'absences d’enseignants')} ce mois-ci, dont ${nb(nonJustifiees)} non justifiée${nonJustifiees > 1 ? 's' : ''}.`,
        liste: liste(
          ['Date', 'Enseignant', 'Classe', 'Matière', 'Durée', 'Justifiée'],
          absences.map((item) => [
            date(item.date),
            nom(item.enseignant),
            nomClasse(item.cours.classe),
            item.cours.matiere.nom,
            heures(item.dureeMinutes),
            item.justifiee ? 'Oui' : 'Non',
          ]),
        ),
      };
    },
  },
  {
    id: 'absences-etudiants-7-jours',
    domaine: 'Assiduité et emploi du temps',
    question:
      'Combien d’absences d’étudiants ces 7 derniers jours, par classe ?',
    motsCles: ['absence', 'étudiant', 'semaine', 'classe', 'appel'],
    droits: [...ENSEIGNEMENT, 'view:grades'],
    ecran: { libelle: 'Classes et étudiants', chemin: '/academique/classes' },
    async repondre(contexte) {
      const absences = await contexte.prisma.absenceEtudiant.findMany({
        where: {
          seance: {
            date: septDerniersJours(contexte.maintenant),
            cours: sesCours(contexte),
          },
        },
        select: {
          justifiee: true,
          seance: {
            select: { cours: { select: { classe: { include: avecFiliere } } } },
          },
        },
      });
      const parClasse = new Map<
        string,
        { total: number; justifiees: number }
      >();
      for (const item of absences) {
        const cle = nomClasse(item.seance.cours.classe);
        const cumul = parClasse.get(cle) ?? { total: 0, justifiees: 0 };
        parClasse.set(cle, {
          total: cumul.total + 1,
          justifiees: cumul.justifiees + (item.justifiee ? 1 : 0),
        });
      }
      return {
        texte: `${pluriel(absences.length, 'absence relevée', 'absences relevées')} aux appels de ces 7 derniers jours.`,
        liste: liste(
          ['Classe', 'Absences', 'Justifiées'],
          [...parClasse.entries()]
            .sort((a, b) => b[1].total - a[1].total)
            .map(([classe, cumul]) => [
              classe,
              nb(cumul.total),
              nb(cumul.justifiees),
            ]),
        ),
      };
    },
  },
  {
    id: 'retards-etudiants-7-jours',
    domaine: 'Assiduité et emploi du temps',
    question: 'Combien de retards d’étudiants ces 7 derniers jours ?',
    motsCles: ['retard', 'étudiant', 'semaine', 'ponctualité'],
    droits: [...ENSEIGNEMENT, 'view:grades'],
    ecran: { libelle: 'Classes et étudiants', chemin: '/academique/classes' },
    async repondre(contexte) {
      const retards = await contexte.prisma.retardEtudiant.findMany({
        where: {
          seance: {
            date: septDerniersJours(contexte.maintenant),
            cours: sesCours(contexte),
          },
        },
        select: {
          minutes: true,
          seance: {
            select: { cours: { select: { classe: { include: avecFiliere } } } },
          },
        },
      });
      const minutes = retards.reduce((somme, item) => somme + item.minutes, 0);
      return {
        ...reponseRepartition(
          `${pluriel(retards.length, 'retard relevé', 'retards relevés')} ces 7 derniers jours, pour ${nb(minutes)} minutes au total.`,
          'Classe',
          retards.map((item) => nomClasse(item.seance.cours.classe)),
        ),
      };
    },
  },
  {
    id: 'alerte-absences',
    domaine: 'Assiduité et emploi du temps',
    question: "Quels étudiants dépassent le seuil d'absences non justifiées ?",
    motsCles: [
      'seuil',
      'absences',
      'alerte',
      'assiduité',
      'non justifiées',
      'exclusion',
    ],
    droits: [...ENSEIGNEMENT, 'view:deliberations'],
    ecran: { libelle: 'Classes et étudiants', chemin: '/academique/classes' },
    async repondre(contexte) {
      const { annee, classes } = await classesDeLAnnee(contexte);
      if (!annee)
        return { texte: "Aucune année académique n'est enregistrée." };
      const regles = await contexte.prisma.parametresAcademiques.findUnique({
        where: { id: 'academique' },
      });
      const seuil = Number(regles?.seuilAbsences ?? 30);
      if (seuil <= 0)
        return { texte: "Aucun seuil d'alerte d'absences n'est fixé." };
      const { tenues, injustifiees } = await assiduiteDesClasses(
        contexte,
        classes.map((classe) => classe.id),
      );
      const inscrits = await contexte.prisma.inscription.findMany({
        where: {
          classeId: { in: classes.map((classe) => classe.id) },
          ...actif,
        },
        select: {
          id: true,
          classeId: true,
          personne: { select: { nom: true, prenom: true } },
        },
      });
      const nomDe = new Map(
        classes.map((classe) => [classe.id, nomClasse(classe)]),
      );
      const signales = inscrits
        .map((item) => {
          const total = tenues.get(item.classeId!) ?? 0;
          const manque = injustifiees.get(item.id) ?? 0;
          return {
            item,
            manque,
            taux: total > 0 ? Math.round((manque / total) * 1000) / 10 : 0,
          };
        })
        .filter((ligne) => ligne.taux >= seuil)
        .sort((a, b) => b.taux - a.taux);
      return {
        texte: `${pluriel(signales.length, 'étudiant atteint', 'étudiants atteignent')} le seuil de ${nb(seuil)} % d'heures d'absence non justifiée.`,
        liste: liste(
          [
            'Étudiant',
            'Classe',
            'Heures non justifiées',
            'Part des heures tenues',
          ],
          signales.map((ligne) => [
            nom(ligne.item.personne),
            nomDe.get(ligne.item.classeId!) ?? '—',
            heures(ligne.manque),
            `${nb(ligne.taux)} %`,
          ]),
        ),
      };
    },
  },
  {
    id: 'mes-heures-du-mois',
    domaine: 'Assiduité et emploi du temps',
    question: "Combien d'heures de cours ai-je faites ce mois-ci ?",
    motsCles: ['mes heures', 'séances', 'mois', 'vacation', 'enseigné'],
    droits: ['view:teaching', 'view:grades'],
    ecran: { libelle: 'Enseignement', chemin: '/academique/enseignement' },
    async repondre(contexte) {
      if (!contexte.employeId)
        return {
          texte: "Votre compte n'est pas relié à un dossier du personnel.",
        };
      const seances = await contexte.prisma.seanceCours.findMany({
        where: {
          enseignantId: contexte.employeId,
          date: moisEnCours(contexte.maintenant),
        },
        select: { dureeMinutes: true, periodePaieId: true },
      });
      const minutes = seances.reduce(
        (somme, item) => somme + item.dureeMinutes,
        0,
      );
      const nonPayees = seances
        .filter((item) => !item.periodePaieId)
        .reduce((somme, item) => somme + item.dureeMinutes, 0);
      return {
        texte: `Vous avez tenu ${pluriel(seances.length, 'séance')} ce mois-ci, soit ${heures(minutes)}.`,
        chiffres: [
          {
            libelle: 'Heures pas encore réglées par une paie',
            valeur: heures(nonPayees),
          },
        ],
      };
    },
  },
];

const notes: Question[] = [
  {
    id: 'evaluations-a-venir',
    domaine: 'Notes et délibérations',
    question:
      'Quels devoirs et examens sont prévus dans les 7 prochains jours ?',
    motsCles: [
      'examen',
      'devoir',
      'contrôle',
      'évaluation',
      'calendrier',
      'prochains',
    ],
    droits: [...NOTES, ...ENSEIGNEMENT],
    ecran: { libelle: 'Évaluations et notes', chemin: '/academique/notes' },
    async repondre(contexte) {
      const epreuves = await contexte.prisma.evaluation.findMany({
        where: {
          date: septProchainsJours(contexte.maintenant),
          cours: sesCours(contexte),
        },
        include: {
          salle: { select: { nom: true } },
          cours: {
            include: {
              matiere: { select: { nom: true } },
              classe: { include: avecFiliere },
            },
          },
        },
        orderBy: [{ date: 'asc' }, { heureDebut: 'asc' }],
      });
      return {
        texte: `${pluriel(epreuves.length, 'épreuve est prévue', 'épreuves sont prévues')} d'ici 7 jours.`,
        liste: liste(
          ['Date', 'Heure', 'Classe', 'Matière', 'Épreuve', 'Salle'],
          epreuves.map((item) => [
            date(item.date),
            item.heureDebut ? `${item.heureDebut}–${item.heureFin ?? ''}` : '—',
            nomClasse(item.cours.classe),
            item.cours.matiere.nom,
            `${item.libelle} (${libelle(item.type)})`,
            item.salle?.nom ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'notes-manquantes',
    domaine: 'Notes et délibérations',
    question: 'Quelles évaluations ouvertes ont encore des notes manquantes ?',
    motsCles: [
      'notes',
      'manquantes',
      'saisie',
      'évaluation',
      'ouverte',
      'retard',
    ],
    droits: NOTES,
    ecran: { libelle: 'Évaluations et notes', chemin: '/academique/notes' },
    async repondre(contexte) {
      const epreuves = await contexte.prisma.evaluation.findMany({
        where: { statut: 'OUVERTE', cours: sesCours(contexte) },
        include: {
          _count: { select: { notes: true } },
          cours: {
            include: {
              matiere: { select: { nom: true } },
              enseignant: { select: { nom: true, prenom: true } },
              classe: {
                include: {
                  ...avecFiliere,
                  _count: { select: { inscriptions: { where: actif } } },
                },
              },
            },
          },
        },
        orderBy: { date: 'asc' },
      });
      const incompletes = epreuves.filter(
        (item) => item._count.notes < item.cours.classe._count.inscriptions,
      );
      return {
        texte: `${pluriel(incompletes.length, 'évaluation ouverte n’a', 'évaluations ouvertes n’ont')} pas encore une note pour chaque étudiant de la classe.`,
        liste: liste(
          [
            'Classe',
            'Matière',
            'Évaluation',
            'Date',
            'Notes saisies',
            'Enseignant',
          ],
          incompletes.map((item) => [
            nomClasse(item.cours.classe),
            item.cours.matiere.nom,
            item.libelle,
            date(item.date),
            `${nb(item._count.notes)} / ${nb(item.cours.classe._count.inscriptions)}`,
            nom(item.cours.enseignant),
          ]),
        ),
      };
    },
  },
  {
    id: 'evaluations-a-valider',
    domaine: 'Notes et délibérations',
    question: 'Quelles évaluations passées ne sont pas encore validées ?',
    motsCles: ['valider', 'évaluation', 'ouverte', 'verrouiller', 'passée'],
    droits: NOTES,
    ecran: { libelle: 'Évaluations et notes', chemin: '/academique/notes' },
    async repondre(contexte) {
      const { gte } = aujourdhui(contexte.maintenant);
      const epreuves = await contexte.prisma.evaluation.findMany({
        where: {
          statut: 'OUVERTE',
          date: { lt: gte },
          cours: sesCours(contexte),
        },
        include: {
          cours: {
            include: {
              matiere: { select: { nom: true } },
              classe: { include: avecFiliere },
            },
          },
        },
        orderBy: { date: 'asc' },
      });
      return {
        texte: `${pluriel(epreuves.length, 'évaluation passée reste ouverte', 'évaluations passées restent ouvertes')} à la saisie.`,
        liste: liste(
          ['Date', 'Classe', 'Matière', 'Évaluation', 'Type'],
          epreuves.map((item) => [
            date(item.date),
            nomClasse(item.cours.classe),
            item.cours.matiere.nom,
            item.libelle,
            libelle(item.type),
          ]),
        ),
      };
    },
  },
  {
    id: 'evaluations-validees-30-jours',
    domaine: 'Notes et délibérations',
    question:
      'Quelles évaluations ont été validées récemment, avec leur moyenne ?',
    motsCles: [
      'validée',
      'moyenne',
      'évaluation',
      'résultat',
      'récent',
      'notes',
    ],
    droits: [...NOTES, 'view:academics'],
    ecran: { libelle: 'Évaluations et notes', chemin: '/academique/notes' },
    async repondre(contexte) {
      const depuis = new Date(
        contexte.maintenant.getTime() - 30 * 24 * 60 * 60 * 1000,
      );
      const epreuves = await contexte.prisma.evaluation.findMany({
        where: {
          statut: 'VALIDEE',
          dateValidation: { gte: depuis },
          cours: sesCours(contexte),
        },
        include: {
          notes: { select: { valeur: true, absent: true } },
          cours: {
            include: {
              matiere: { select: { nom: true } },
              classe: { include: avecFiliere },
            },
          },
        },
        orderBy: { dateValidation: 'desc' },
      });
      return {
        texte: `${pluriel(epreuves.length, 'évaluation validée', 'évaluations validées')} ces 30 derniers jours. La moyenne est celle des copies notées, absents exclus, sur le barème de l'épreuve.`,
        liste: liste(
          [
            'Validée le',
            'Classe',
            'Matière',
            'Évaluation',
            'Copies',
            'Moyenne',
          ],
          epreuves.map((item) => {
            const notees = item.notes.filter(
              (note) => !note.absent && note.valeur !== null,
            );
            const moyenne = notees.length
              ? notees.reduce((somme, note) => somme + Number(note.valeur), 0) /
                notees.length
              : null;
            return [
              date(item.dateValidation),
              nomClasse(item.cours.classe),
              item.cours.matiere.nom,
              item.libelle,
              nb(notees.length),
              moyenne === null
                ? '—'
                : `${nb(Math.round(moyenne * 100) / 100)} / ${nb(Number(item.bareme))}`,
            ];
          }),
        ),
      };
    },
  },
  {
    id: 'copies-anonymes',
    domaine: 'Notes et délibérations',
    question:
      'Combien d’évaluations sont corrigées sous anonymat en ce moment ?',
    motsCles: ['anonymat', 'anonyme', 'copies', 'correction', 'code'],
    droits: ['view:deliberations'],
    ecran: { libelle: 'Évaluations et notes', chemin: '/academique/notes' },
    async repondre({ prisma }) {
      const epreuves = await prisma.evaluation.findMany({
        where: { anonyme: true, statut: 'OUVERTE' },
        include: {
          cours: {
            include: {
              matiere: { select: { nom: true } },
              classe: { include: avecFiliere },
            },
          },
        },
      });
      return {
        texte: `${pluriel(epreuves.length, 'évaluation ouverte est corrigée', 'évaluations ouvertes sont corrigées')} sous anonymat.`,
        liste: liste(
          ['Classe', 'Matière', 'Évaluation'],
          epreuves.map((item) => [
            nomClasse(item.cours.classe),
            item.cours.matiere.nom,
            item.libelle,
          ]),
        ),
      };
    },
  },
  {
    id: 'deliberations-etat',
    domaine: 'Notes et délibérations',
    question: 'Où en sont les délibérations de cette année ?',
    motsCles: [
      'délibération',
      'jury',
      'clôturée',
      'ouverte',
      'semestre',
      'état',
    ],
    droits: JURY,
    ecran: { libelle: 'Délibérations', chemin: '/academique/deliberations' },
    async repondre(contexte) {
      const { annee, classes } = await classesDeLAnnee(contexte);
      if (!annee)
        return { texte: "Aucune année académique n'est enregistrée." };
      const deliberations = await contexte.prisma.deliberation.findMany({
        where: { classeId: { in: classes.map((classe) => classe.id) } },
      });
      const etat = (classeId: string, semestre: number) => {
        const trouvee = deliberations.find(
          (item) => item.classeId === classeId && item.semestre === semestre,
        );
        return trouvee ? libelle(trouvee.statut) : 'Pas ouverte';
      };
      const closes = deliberations.filter(
        (item) => item.statut === 'CLOTUREE',
      ).length;
      return {
        texte: `${pluriel(deliberations.length, 'délibération ouverte ou clôturée', 'délibérations ouvertes ou clôturées')} en ${annee.libelle}, dont ${nb(closes)} clôturée${closes > 1 ? 's' : ''}.`,
        liste: liste(
          ['Classe', 'Semestre 1', 'Semestre 2', 'Annuelle'],
          classes.map((classe) => [
            nomClasse(classe),
            etat(classe.id, 1),
            etat(classe.id, 2),
            etat(classe.id, 0),
          ]),
        ),
      };
    },
  },
  {
    id: 'resultats-classe',
    domaine: 'Notes et délibérations',
    question:
      "Quels sont les résultats de la dernière délibération d'une classe ?",
    motsCles: [
      'résultats',
      'classe',
      'admis',
      'ajourné',
      'rang',
      'moyenne',
      'délibération',
    ],
    droits: STATS,
    parametre: { type: 'classe', libelle: 'Classe' },
    ecran: { libelle: 'Délibérations', chemin: '/academique/deliberations' },
    async repondre(contexte) {
      const classe = await classeChoisie(contexte);
      if (!classe) return classeManquante;
      const deliberation = await contexte.prisma.deliberation.findFirst({
        where: { classeId: classe.id, statut: 'CLOTUREE' },
        orderBy: { dateCloture: 'desc' },
        include: {
          resultats: {
            include: {
              inscription: {
                select: { personne: { select: { nom: true, prenom: true } } },
              },
            },
            orderBy: { rang: 'asc' },
          },
        },
      });
      if (!deliberation)
        return {
          texte: `${nomClasse(classe)} n'a encore aucune délibération clôturée.`,
        };
      const quand =
        deliberation.semestre === 0
          ? 'annuelle'
          : `du semestre ${deliberation.semestre}`;
      const moyennes = deliberation.resultats
        .filter((item) => item.moyenne !== null)
        .map((item) => Number(item.moyenne));
      const decisions = new Map<string, number>();
      for (const item of deliberation.resultats)
        decisions.set(
          libelle(item.decision),
          (decisions.get(libelle(item.decision)) ?? 0) + 1,
        );
      return {
        texte: `Délibération ${quand} de ${nomClasse(classe)}, clôturée le ${date(deliberation.dateCloture)} : ${pluriel(deliberation.resultats.length, 'étudiant')}.`,
        chiffres: [
          ...[...decisions.entries()].map(([decision, n]) => ({
            libelle: decision,
            valeur: nb(n),
          })),
          {
            libelle: 'Moyenne de la classe',
            valeur: moyennes.length
              ? `${nb(Math.round((moyennes.reduce((a, b) => a + b, 0) / moyennes.length) * 100) / 100)}/20`
              : '—',
          },
        ],
        liste: liste(
          ['Rang', 'Étudiant', 'Moyenne', 'Crédits', 'Décision', 'Mention'],
          deliberation.resultats.map((item) => [
            item.rang ? nb(item.rang) : '—',
            nom(item.inscription.personne),
            item.moyenne === null ? '—' : nb(Number(item.moyenne)),
            `${nb(item.creditsAcquis)}/${nb(item.creditsTotal)}`,
            libelle(item.decision),
            item.mention ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'taux-reussite',
    domaine: 'Notes et délibérations',
    question:
      'Quel est le taux de réussite aux délibérations annuelles de cette année ?',
    motsCles: ['taux', 'réussite', 'admis', 'ajournés', 'passage', 'annuel'],
    droits: STATS,
    ecran: {
      libelle: 'Statistiques académiques',
      chemin: '/academique/statistiques',
    },
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      if (!annee)
        return { texte: "Aucune année académique n'est enregistrée." };
      const resultats = await contexte.prisma.resultatDeliberation.findMany({
        where: {
          deliberation: {
            semestre: 0,
            statut: 'CLOTUREE',
            classe: { anneeAcademiqueId: annee.id },
          },
        },
        select: { decision: true },
      });
      if (!resultats.length)
        return {
          texte: `Aucune délibération annuelle n'est encore clôturée en ${annee.libelle}.`,
        };
      const admis = resultats.filter(
        (item) =>
          item.decision === 'ADMIS' || item.decision === 'ADMIS_AVEC_DETTES',
      ).length;
      return {
        ...reponseRepartition(
          `${pourcent(admis, resultats.length)} des ${nb(resultats.length)} étudiants délibérés en ${annee.libelle} passent (avec ou sans dettes).`,
          'Décision',
          resultats.map((item) => libelle(item.decision)),
        ),
      };
    },
  },
  {
    id: 'mentions',
    domaine: 'Notes et délibérations',
    question: 'Combien d’étudiants ont obtenu une mention cette année ?',
    motsCles: [
      'mention',
      'très bien',
      'bien',
      'assez bien',
      'passable',
      'excellence',
    ],
    droits: STATS,
    ecran: {
      libelle: 'Statistiques académiques',
      chemin: '/academique/statistiques',
    },
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      if (!annee)
        return { texte: "Aucune année académique n'est enregistrée." };
      const resultats = await contexte.prisma.resultatDeliberation.findMany({
        where: {
          mention: { not: null },
          deliberation: {
            statut: 'CLOTUREE',
            classe: { anneeAcademiqueId: annee.id },
          },
        },
        select: { mention: true, deliberation: { select: { semestre: true } } },
      });
      return reponseRepartition(
        `${pluriel(resultats.length, 'mention attribuée', 'mentions attribuées')} dans les délibérations clôturées de ${annee.libelle} (semestres et année).`,
        'Mention',
        resultats.map((item) => item.mention),
      );
    },
  },
  {
    id: 'majors',
    domaine: 'Notes et délibérations',
    question: 'Qui sont les majors de chaque classe ?',
    motsCles: [
      'major',
      'premier',
      'meilleur',
      'rang',
      'classement',
      'excellence',
    ],
    droits: STATS,
    ecran: { libelle: 'Délibérations', chemin: '/academique/deliberations' },
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      if (!annee)
        return { texte: "Aucune année académique n'est enregistrée." };
      const premiers = await contexte.prisma.resultatDeliberation.findMany({
        where: {
          rang: 1,
          deliberation: {
            statut: 'CLOTUREE',
            classe: { anneeAcademiqueId: annee.id },
          },
        },
        include: {
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
          deliberation: {
            select: { semestre: true, classe: { include: avecFiliere } },
          },
        },
        orderBy: [
          { deliberation: { classeId: 'asc' } },
          { deliberation: { semestre: 'asc' } },
        ],
      });
      return {
        texte: `${pluriel(premiers.length, 'premier de classe', 'premiers de classe')} dans les délibérations clôturées de ${annee.libelle}.`,
        liste: liste(
          ['Classe', 'Délibération', 'Étudiant', 'Moyenne', 'Mention'],
          premiers.map((item) => [
            nomClasse(item.deliberation.classe),
            item.deliberation.semestre === 0
              ? 'Annuelle'
              : `Semestre ${item.deliberation.semestre}`,
            nom(item.inscription.personne),
            item.moyenne === null ? '—' : nb(Number(item.moyenne)),
            item.mention ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'dettes-ue',
    domaine: 'Notes et délibérations',
    question: "Combien d'unités d'enseignement restent à rattraper (dettes) ?",
    motsCles: ['dette', 'rattrapage', 'UE', 'unité', 'à rattraper', 'crédits'],
    droits: JURY,
    ecran: { libelle: 'Délibérations', chemin: '/academique/deliberations' },
    async repondre({ prisma }) {
      const dettes = await prisma.creditUE.findMany({
        where: { statut: 'DETTE' },
        select: {
          code: true,
          nom: true,
          niveau: true,
          annee: true,
          personneId: true,
        },
      });
      const etudiants = new Set(dettes.map((item) => item.personneId)).size;
      return {
        ...reponseRepartition(
          `${pluriel(dettes.length, 'unité reste', 'unités restent')} à rattraper, pour ${pluriel(etudiants, 'étudiant')}.`,
          'Unité',
          dettes.map(
            (item) =>
              `${item.code} · ${item.nom} (${item.niveau}, ${item.annee})`,
          ),
        ),
      };
    },
  },
  {
    id: 'resultats-etudiant',
    domaine: 'Notes et délibérations',
    question: "Quels sont les résultats d'un étudiant aux délibérations ?",
    motsCles: [
      'résultats',
      'étudiant',
      'bulletin',
      'moyenne',
      'relevé',
      'notes',
    ],
    droits: JURY,
    parametre: { type: 'nom', libelle: 'Nom ou matricule de l’étudiant' },
    ecran: { libelle: 'Classes et étudiants', chemin: '/academique/classes' },
    async repondre(contexte) {
      const trouvees = await personnesTrouvees(contexte);
      if (!trouvees) return reponseSansNom;
      if (!trouvees.length) return aucunResultat(contexte.parametre ?? '');
      if (trouvees.length > 1) return plusieursResultats(trouvees);
      const personne = trouvees[0];
      const resultats = await contexte.prisma.resultatDeliberation.findMany({
        where: {
          inscription: { personneId: personne.id },
          deliberation: { statut: 'CLOTUREE' },
        },
        include: {
          deliberation: {
            select: {
              semestre: true,
              dateCloture: true,
              classe: {
                include: {
                  ...avecFiliere,
                  anneeAcademique: { select: { libelle: true } },
                },
              },
            },
          },
        },
        orderBy: { deliberation: { dateCloture: 'desc' } },
      });
      const dettes = await contexte.prisma.creditUE.count({
        where: { personneId: personne.id, statut: 'DETTE' },
      });
      return {
        texte: `${nom(personne)} : ${pluriel(resultats.length, 'délibération clôturée', 'délibérations clôturées')}, ${pluriel(dettes, 'unité', 'unités')} à rattraper.`,
        liste: liste(
          [
            'Année',
            'Classe',
            'Délibération',
            'Moyenne',
            'Crédits',
            'Décision',
            'Rang',
          ],
          resultats.map((item) => [
            item.deliberation.classe.anneeAcademique.libelle,
            nomClasse(item.deliberation.classe),
            item.deliberation.semestre === 0
              ? 'Annuelle'
              : `Semestre ${item.deliberation.semestre}`,
            item.moyenne === null ? '—' : nb(Number(item.moyenne)),
            `${nb(item.creditsAcquis)}/${nb(item.creditsTotal)}`,
            libelle(item.decision),
            item.rang ? nb(item.rang) : '—',
          ]),
        ),
      };
    },
  },
];

export const QUESTIONS_ACADEMIQUES: Question[] = [
  ...structure,
  ...assiduite,
  ...notes,
];
