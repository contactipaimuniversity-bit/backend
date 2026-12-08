import {
  JOURS,
  anneeAcademiqueCourante,
  date,
  jourDeLaSemaine,
  libelle,
  liste,
  nb,
  nom,
  nomClasse,
  personnesTrouvees,
  pluriel,
  pourcent,
  aucunResultat,
  plusieursResultats,
  reponseSansNom,
} from '../assistant.outils';
import type { Contexte, Question } from '../assistant.types';
import {
  D,
  dansJours,
  heuresDe,
  ilYA,
  joursEntre,
  minutesDe,
  moyenne,
  periodeDe,
  sesClasses,
  sesCours,
  tableauRepartition,
  totauxPar,
} from './aides';

// Cours et emploi du temps, assiduité, notes et délibérations. Un enseignant
// sans rôle de scolarité ne voit que ses propres cours et leurs classes.

const ECRAN_ENSEIGNEMENT = {
  libelle: 'Enseignement',
  chemin: '/academique/enseignement',
};
const ECRAN_CLASSES = { libelle: 'Classes', chemin: '/academique/classes' };
const ECRAN_NOTES = { libelle: 'Notes', chemin: '/academique/notes' };
const ECRAN_DELIBERATIONS = {
  libelle: 'Délibérations',
  chemin: '/academique/deliberations',
};
const ECRAN_STRUCTURE = {
  libelle: 'Structure',
  chemin: '/academique/structure',
};

const avecClasse = {
  classe: { include: { filiere: { select: { code: true } } } },
} as const;
const restreint = (contexte: Contexte) =>
  contexte.enseignantId ? ' (vos cours)' : '';

// Les cours de l'année en cours, dans le périmètre de l'utilisateur.
async function coursDeLAnnee(contexte: Contexte) {
  const annee = await anneeAcademiqueCourante(contexte);
  if (!annee) return [];
  return contexte.prisma.cours.findMany({
    where: { classe: { anneeAcademiqueId: annee.id }, ...sesCours(contexte) },
    include: {
      ...avecClasse,
      matiere: { select: { nom: true, volumeHoraire: true } },
      enseignant: { select: { nom: true, prenom: true, categorie: true } },
      creneaux: { include: { salle: { select: { nom: true } } } },
      seances: { select: { dureeMinutes: true, date: true } },
    },
  });
}
type CoursAnnee = Awaited<ReturnType<typeof coursDeLAnnee>>[number];
const duree = (creneau: { heureDebut: string; heureFin: string }) =>
  Math.max(
    0,
    (minutesDe(creneau.heureFin) ?? 0) - (minutesDe(creneau.heureDebut) ?? 0),
  );
const fait = (cours: CoursAnnee) =>
  cours.seances.reduce((total, seance) => total + seance.dureeMinutes, 0);
const chevauche = (
  a: { heureDebut: string; heureFin: string },
  b: { heureDebut: string; heureFin: string },
) =>
  (minutesDe(a.heureDebut) ?? 0) < (minutesDe(b.heureFin) ?? 0) &&
  (minutesDe(b.heureDebut) ?? 0) < (minutesDe(a.heureFin) ?? 0);

const cours: Question[] = [
  {
    id: 'avancement-volume-horaire',
    domaine: 'Académique',
    question: 'Où en est chaque cours par rapport à son volume horaire prévu ?',
    motsCles: [
      'avancement',
      'volume horaire',
      'heures faites',
      'programme',
      'progression',
      'retard',
    ],
    droits: D.academique,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const lignes = (await coursDeLAnnee(contexte)).filter(
        (item) => item.matiere.volumeHoraire > 0,
      );
      const faites = lignes.reduce((total, item) => total + fait(item), 0);
      const prevues = lignes.reduce(
        (total, item) => total + item.matiere.volumeHoraire * 60,
        0,
      );
      return {
        texte: `${heuresDe(faites)} faites sur ${heuresDe(prevues)} prévues (${pourcent(faites, prevues)})${restreint(contexte)}.`,
        liste: liste(
          [
            'Classe',
            'Matière',
            'Enseignant',
            'Faites',
            'Prévues',
            'Avancement',
          ],
          lignes
            .sort(
              (a, b) =>
                fait(a) / (a.matiere.volumeHoraire * 60) -
                fait(b) / (b.matiere.volumeHoraire * 60),
            )
            .map((item) => [
              nomClasse(item.classe),
              item.matiere.nom,
              nom(item.enseignant),
              heuresDe(fait(item)),
              `${nb(item.matiere.volumeHoraire)} h`,
              pourcent(fait(item), item.matiere.volumeHoraire * 60),
            ]),
        ),
      };
    },
  },
  {
    id: 'cours-volume-depasse',
    domaine: 'Académique',
    question: 'Quels cours ont dépassé leur volume horaire ?',
    motsCles: [
      'dépassé',
      'trop d’heures',
      'volume dépassé',
      'au-delà',
      'heures en trop',
    ],
    droits: D.academique,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const lignes = (await coursDeLAnnee(contexte)).filter(
        (item) =>
          item.matiere.volumeHoraire > 0 &&
          fait(item) > item.matiere.volumeHoraire * 60,
      );
      return {
        texte: `${pluriel(lignes.length, 'cours a', 'cours ont')} dépassé leur volume horaire${restreint(contexte)}.`,
        liste: liste(
          ['Classe', 'Matière', 'Enseignant', 'Faites', 'Prévues'],
          lignes.map((item) => [
            nomClasse(item.classe),
            item.matiere.nom,
            nom(item.enseignant),
            heuresDe(fait(item)),
            `${nb(item.matiere.volumeHoraire)} h`,
          ]),
        ),
      };
    },
  },
  {
    id: 'cours-jamais-commences',
    domaine: 'Académique',
    question: 'Quels cours n’ont encore eu aucune séance ?',
    motsCles: [
      'pas commencé',
      'aucune séance',
      'jamais eu cours',
      'en attente',
      'pas démarré',
    ],
    droits: D.academique,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const lignes = (await coursDeLAnnee(contexte)).filter(
        (item) => !item.seances.length,
      );
      return {
        texte: `${pluriel(lignes.length, 'cours n’a', 'cours n’ont')} encore eu aucune séance${restreint(contexte)}.`,
        liste: liste(
          ['Classe', 'Matière', 'Enseignant'],
          lignes.map((item) => [
            nomClasse(item.classe),
            item.matiere.nom,
            nom(item.enseignant),
          ]),
        ),
      };
    },
  },
  {
    id: 'heures-par-enseignant-periode',
    domaine: 'Académique',
    question:
      'Combien d’heures chaque enseignant a-t-il faites sur une période ?',
    motsCles: [
      'heures',
      'enseignant',
      'professeur',
      'prof',
      'fait',
      'vacations',
      'période',
    ],
    droits: [...D.academique, ...D.rh],
    periode: true,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const seances = await contexte.prisma.seanceCours.findMany({
        where: {
          ...(bornes ? { date: bornes } : {}),
          ...(contexte.enseignantId
            ? { enseignantId: contexte.enseignantId }
            : {}),
        },
        select: {
          dureeMinutes: true,
          enseignant: { select: { nom: true, prenom: true } },
        },
      });
      const groupes = totauxPar(
        seances,
        (seance) => nom(seance.enseignant),
        (seance) => seance.dureeMinutes,
      );
      return {
        texte: `${quand}, ${heuresDe(seances.reduce((total, seance) => total + seance.dureeMinutes, 0))} de cours en ${pluriel(seances.length, 'séance')}.`,
        liste: liste(
          ['Enseignant', 'Heures', 'Séances'],
          groupes.map(([enseignant, minutes, nombre]) => [
            enseignant,
            heuresDe(minutes),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'heures-par-classe-periode',
    domaine: 'Académique',
    question: 'Combien d’heures de cours chaque classe a-t-elle reçues ?',
    motsCles: ['heures', 'classe', 'reçues', 'cours faits', 'période'],
    droits: D.academique,
    periode: true,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const seances = await contexte.prisma.seanceCours.findMany({
        where: {
          ...(bornes ? { date: bornes } : {}),
          cours: sesCours(contexte),
        },
        select: { dureeMinutes: true, cours: { select: avecClasse } },
      });
      const groupes = totauxPar(
        seances,
        (seance) => nomClasse(seance.cours.classe),
        (seance) => seance.dureeMinutes,
      );
      return {
        texte: `${quand}, heures de cours reçues par classe${restreint(contexte)}.`,
        liste: liste(
          ['Classe', 'Heures', 'Séances'],
          groupes.map(([classe, minutes, nombre]) => [
            classe,
            heuresDe(minutes),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'seances-hors-creneau',
    domaine: 'Académique',
    question: 'Quelles séances ont eu lieu en dehors de l’emploi du temps ?',
    motsCles: [
      'hors créneau',
      'rattrapage',
      'en dehors',
      'non prévu',
      'séance supplémentaire',
    ],
    droits: D.academique,
    periode: true,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const seances = await contexte.prisma.seanceCours.findMany({
        where: {
          horsCreneau: true,
          ...(bornes ? { date: bornes } : {}),
          cours: sesCours(contexte),
        },
        include: {
          cours: {
            include: { ...avecClasse, matiere: { select: { nom: true } } },
          },
          enseignant: { select: { nom: true, prenom: true } },
        },
        orderBy: { date: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(seances.length, 'séance hors créneau', 'séances hors créneau')}.`,
        liste: liste(
          ['Date', 'Classe', 'Matière', 'Enseignant', 'Durée'],
          seances.map((seance) => [
            date(seance.date),
            nomClasse(seance.cours.classe),
            seance.cours.matiere.nom,
            nom(seance.enseignant),
            heuresDe(seance.dureeMinutes),
          ]),
        ),
      };
    },
  },
  {
    id: 'cours-demain',
    domaine: 'Assiduité et emploi du temps',
    question: 'Quels cours sont prévus demain ?',
    motsCles: [
      'demain',
      'programme de demain',
      'emploi du temps',
      'prochain jour',
    ],
    droits: D.assiduite,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const jour = jourDeLaSemaine(dansJours(contexte.maintenant, 1));
      const lignes = (await coursDeLAnnee(contexte)).flatMap((item) =>
        item.creneaux
          .filter((creneau) => creneau.jour === jour)
          .map((creneau) => ({ item, creneau })),
      );
      return {
        texte: `${JOURS[jour]} : ${pluriel(lignes.length, 'créneau prévu', 'créneaux prévus')}${restreint(contexte)}.`,
        liste: liste(
          ['Heure', 'Classe', 'Matière', 'Enseignant', 'Salle'],
          lignes
            .sort((a, b) =>
              a.creneau.heureDebut.localeCompare(b.creneau.heureDebut),
            )
            .map(({ item, creneau }) => [
              `${creneau.heureDebut}–${creneau.heureFin}`,
              nomClasse(item.classe),
              item.matiere.nom,
              nom(item.enseignant),
              creneau.salle?.nom ?? '—',
            ]),
        ),
      };
    },
  },
  {
    id: 'mon-emploi-du-temps',
    domaine: 'Assiduité et emploi du temps',
    question: 'Quel est mon emploi du temps de la semaine ?',
    motsCles: [
      'mon emploi du temps',
      'mes cours',
      'ma semaine',
      'mon planning',
      'quand j’enseigne',
    ],
    droits: ['view:teaching'],
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      if (!contexte.employeId)
        return {
          texte: 'Votre compte n’est relié à aucun dossier du personnel.',
        };
      const annee = await anneeAcademiqueCourante(contexte);
      const creneaux = await contexte.prisma.creneau.findMany({
        where: {
          cours: {
            enseignantId: contexte.employeId,
            ...(annee ? { classe: { anneeAcademiqueId: annee.id } } : {}),
          },
        },
        include: {
          salle: { select: { nom: true } },
          cours: {
            include: { ...avecClasse, matiere: { select: { nom: true } } },
          },
        },
        orderBy: [{ jour: 'asc' }, { heureDebut: 'asc' }],
      });
      return {
        texte: `${pluriel(creneaux.length, 'créneau', 'créneaux')} par semaine, soit ${heuresDe(creneaux.reduce((total, creneau) => total + duree(creneau), 0))}.`,
        liste: liste(
          ['Jour', 'Heure', 'Classe', 'Matière', 'Salle'],
          creneaux.map((creneau) => [
            JOURS[creneau.jour],
            `${creneau.heureDebut}–${creneau.heureFin}`,
            nomClasse(creneau.cours.classe),
            creneau.cours.matiere.nom,
            creneau.salle?.nom ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'charge-hebdo-classe',
    domaine: 'Assiduité et emploi du temps',
    question: 'Combien d’heures de cours par semaine a chaque classe ?',
    motsCles: [
      'heures par semaine',
      'charge',
      'hebdomadaire',
      'classe',
      'volume',
    ],
    droits: D.assiduite,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const lignes = await coursDeLAnnee(contexte);
      const groupes = totauxPar(
        lignes,
        (item) => nomClasse(item.classe),
        (item) =>
          item.creneaux.reduce((total, creneau) => total + duree(creneau), 0),
      );
      return {
        texte: `Heures de cours par semaine, selon l'emploi du temps${restreint(contexte)}.`,
        liste: liste(
          ['Classe', 'Heures par semaine', 'Cours'],
          groupes.map(([classe, minutes, nombre]) => [
            classe,
            heuresDe(minutes),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'charge-hebdo-enseignant',
    domaine: 'Assiduité et emploi du temps',
    question: 'Combien d’heures par semaine enseigne chaque enseignant ?',
    motsCles: [
      'heures par semaine',
      'enseignant',
      'charge',
      'service',
      'emploi du temps',
    ],
    droits: [...D.structure, ...D.rh],
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const lignes = await coursDeLAnnee(contexte);
      const groupes = totauxPar(
        lignes,
        (item) => (item.enseignant ? nom(item.enseignant) : 'Sans enseignant'),
        (item) =>
          item.creneaux.reduce((total, creneau) => total + duree(creneau), 0),
      );
      return {
        texte: `Heures par semaine de chaque enseignant, selon l'emploi du temps.`,
        liste: liste(
          ['Enseignant', 'Heures par semaine', 'Cours'],
          groupes.map(([enseignant, minutes, nombre]) => [
            enseignant,
            heuresDe(minutes),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'conflits-salles',
    domaine: 'Assiduité et emploi du temps',
    question: 'Y a-t-il des salles réservées deux fois au même moment ?',
    motsCles: [
      'conflit',
      'salle',
      'double réservation',
      'chevauchement',
      'collision',
    ],
    droits: D.structure,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const lignes = (await coursDeLAnnee(contexte)).flatMap((item) =>
        item.creneaux
          .filter((creneau) => creneau.salleId)
          .map((creneau) => ({ item, creneau })),
      );
      const conflits = lignes.flatMap((a, index) =>
        lignes
          .slice(index + 1)
          .filter(
            (b) =>
              b.creneau.salleId === a.creneau.salleId &&
              b.creneau.jour === a.creneau.jour &&
              chevauche(a.creneau, b.creneau) &&
              !(
                a.creneau.regroupement &&
                a.creneau.regroupement === b.creneau.regroupement
              ),
          )
          .map((b) => ({ a, b })),
      );
      return {
        texte: conflits.length
          ? `${pluriel(conflits.length, 'conflit de salle', 'conflits de salle')}.`
          : 'Aucune salle n’est réservée deux fois au même moment.',
        liste: liste(
          ['Salle', 'Jour', 'Cours 1', 'Cours 2'],
          conflits.map(({ a, b }) => [
            a.creneau.salle?.nom ?? '—',
            JOURS[a.creneau.jour],
            `${nomClasse(a.item.classe)} ${a.item.matiere.nom} ${a.creneau.heureDebut}–${a.creneau.heureFin}`,
            `${nomClasse(b.item.classe)} ${b.item.matiere.nom} ${b.creneau.heureDebut}–${b.creneau.heureFin}`,
          ]),
        ),
      };
    },
  },
  {
    id: 'conflits-enseignants',
    domaine: 'Assiduité et emploi du temps',
    question: 'Un enseignant a-t-il deux cours au même moment ?',
    motsCles: [
      'conflit',
      'enseignant',
      'deux cours',
      'même heure',
      'chevauchement',
    ],
    droits: D.structure,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const lignes = (await coursDeLAnnee(contexte))
        .filter((item) => item.enseignantId)
        .flatMap((item) => item.creneaux.map((creneau) => ({ item, creneau })));
      const conflits = lignes.flatMap((a, index) =>
        lignes
          .slice(index + 1)
          .filter(
            (b) =>
              b.item.enseignantId === a.item.enseignantId &&
              b.creneau.jour === a.creneau.jour &&
              chevauche(a.creneau, b.creneau) &&
              !(
                a.creneau.regroupement &&
                a.creneau.regroupement === b.creneau.regroupement
              ),
          )
          .map((b) => ({ a, b })),
      );
      return {
        texte: conflits.length
          ? `${pluriel(conflits.length, 'conflit d’enseignant', 'conflits d’enseignants')}.`
          : 'Aucun enseignant n’a deux cours au même moment.',
        liste: liste(
          ['Enseignant', 'Jour', 'Cours 1', 'Cours 2'],
          conflits.map(({ a, b }) => [
            nom(a.item.enseignant),
            JOURS[a.creneau.jour],
            `${nomClasse(a.item.classe)} ${a.creneau.heureDebut}–${a.creneau.heureFin}`,
            `${nomClasse(b.item.classe)} ${b.creneau.heureDebut}–${b.creneau.heureFin}`,
          ]),
        ),
      };
    },
  },
  {
    id: 'salles-libres-maintenant',
    domaine: 'Assiduité et emploi du temps',
    question: 'Quelles salles sont libres en ce moment ?',
    motsCles: [
      'salle libre',
      'disponible',
      'maintenant',
      'en ce moment',
      'inoccupée',
    ],
    droits: D.assiduite,
    ecran: ECRAN_STRUCTURE,
    async repondre(contexte) {
      const jour = jourDeLaSemaine(contexte.maintenant);
      const local = new Date(contexte.maintenant.getTime() + 60 * 60 * 1000);
      const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
      const annee = await anneeAcademiqueCourante(contexte);
      const [salles, occupes] = await Promise.all([
        contexte.prisma.salle.findMany({
          where: { actif: true },
          orderBy: { nom: 'asc' },
        }),
        contexte.prisma.creneau.findMany({
          where: {
            jour,
            salleId: { not: null },
            ...(annee
              ? { cours: { classe: { anneeAcademiqueId: annee.id } } }
              : {}),
          },
          select: { salleId: true, heureDebut: true, heureFin: true },
        }),
      ]);
      const prises = new Set(
        occupes
          .filter(
            (creneau) =>
              (minutesDe(creneau.heureDebut) ?? 0) <= minute &&
              minute < (minutesDe(creneau.heureFin) ?? 0),
          )
          .map((creneau) => creneau.salleId),
      );
      const libres = salles.filter((salle) => !prises.has(salle.id));
      return {
        texte: `${pluriel(libres.length, 'salle est libre', 'salles sont libres')} en ce moment, sur ${nb(salles.length)}.`,
        liste: liste(
          ['Salle', 'Capacité'],
          libres.map((salle) => [
            salle.nom,
            salle.capacite ? nb(salle.capacite) : '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'occupation-salles',
    domaine: 'Assiduité et emploi du temps',
    question: 'Combien d’heures par semaine chaque salle est-elle occupée ?',
    motsCles: [
      'occupation',
      'salle',
      'taux',
      'utilisation',
      'heures par semaine',
    ],
    droits: D.structure,
    ecran: ECRAN_STRUCTURE,
    async repondre(contexte) {
      const lignes = (await coursDeLAnnee(contexte)).flatMap((item) =>
        item.creneaux.filter((creneau) => creneau.salle),
      );
      const groupes = totauxPar(
        lignes,
        (creneau) => creneau.salle?.nom,
        (creneau) => duree(creneau),
      );
      return {
        texte: `Occupation hebdomadaire des salles selon l'emploi du temps.`,
        liste: liste(
          ['Salle', 'Heures par semaine', 'Créneaux'],
          groupes.map(([salle, minutes, nombre]) => [
            salle,
            heuresDe(minutes),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'classes-sans-emploi-du-temps',
    domaine: 'Assiduité et emploi du temps',
    question:
      'Quelles classes ou quels cours n’ont pas encore de créneau dans l’emploi du temps ?',
    motsCles: [
      'sans créneau',
      'pas d’emploi du temps',
      'non planifié',
      'oublié',
      'manquant',
    ],
    droits: D.structure,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const lignes = (await coursDeLAnnee(contexte)).filter(
        (item) => !item.creneaux.length,
      );
      return {
        texte: `${pluriel(lignes.length, 'cours n’a', 'cours n’ont')} aucun créneau dans l'emploi du temps.`,
        liste: liste(
          ['Classe', 'Matière', 'Enseignant'],
          lignes.map((item) => [
            nomClasse(item.classe),
            item.matiere.nom,
            nom(item.enseignant),
          ]),
        ),
      };
    },
  },
  {
    id: 'enseignants-sans-cours',
    domaine: 'Académique',
    question: 'Quels enseignants n’ont aucun cours cette année ?',
    motsCles: [
      'sans cours',
      'pas de cours',
      'enseignant libre',
      'non affecté',
      'disponible',
    ],
    droits: [...D.structure, ...D.rh],
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      const lignes = await contexte.prisma.employe.findMany({
        where: {
          statut: 'ACTIF',
          categorie: { startsWith: 'ENSEIGNANT' },
          cours: {
            none: annee ? { classe: { anneeAcademiqueId: annee.id } } : {},
          },
        },
        orderBy: { nom: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'enseignant actif n’a', 'enseignants actifs n’ont')} aucun cours cette année.`,
        liste: liste(
          ['Enseignant', 'Catégorie', 'Fonction'],
          lignes.map((ligne) => [
            nom(ligne),
            libelle(ligne.categorie),
            ligne.fonction,
          ]),
        ),
      };
    },
  },
  {
    id: 'cours-par-categorie-enseignant',
    domaine: 'Académique',
    question:
      'Quelle part des cours est assurée par des permanents et par des vacataires ?',
    motsCles: [
      'vacataires',
      'permanents',
      'part',
      'répartition',
      'qui enseigne',
    ],
    droits: [...D.structure, ...D.rh],
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const lignes = await coursDeLAnnee(contexte);
      return {
        texte: `${pluriel(lignes.length, 'cours')} cette année, selon le statut de l'enseignant.`,
        liste: tableauRepartition(
          'Enseignant',
          lignes.map((item) =>
            item.enseignant
              ? libelle(item.enseignant.categorie)
              : 'Sans enseignant',
          ),
        ),
      };
    },
  },
  {
    id: 'credits-par-semestre',
    domaine: 'Académique',
    question:
      'Combien de crédits compte chaque semestre, par filière et niveau ?',
    motsCles: ['crédits', 'ECTS', 'semestre', 'maquette', 'filière', 'niveau'],
    droits: D.structure,
    ecran: ECRAN_STRUCTURE,
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      const unites = await contexte.prisma.uniteEnseignement.findMany({
        where: annee
          ? {
              OR: [
                { anneeAcademiqueId: annee.id },
                { anneeAcademiqueId: null },
              ],
            }
          : {},
        include: { filiere: { select: { code: true } } },
      });
      const groupes = totauxPar(
        unites,
        (unite) => `${unite.filiere.code} ${unite.niveau} S${unite.semestre}`,
        (unite) => unite.credits,
      );
      return {
        texte: `Crédits par semestre, selon les maquettes.`,
        liste: liste(
          ['Filière, niveau, semestre', 'Crédits', 'Unités'],
          groupes
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([cle, credits, nombre]) => [cle, nb(credits), nb(nombre)]),
        ),
      };
    },
  },
  {
    id: 'ue-sans-matiere',
    domaine: 'Académique',
    question: 'Quelles unités d’enseignement n’ont aucune matière ?',
    motsCles: ['UE vide', 'sans matière', 'maquette incomplète', 'unité'],
    droits: D.structure,
    ecran: ECRAN_STRUCTURE,
    async repondre({ prisma }) {
      const lignes = await prisma.uniteEnseignement.findMany({
        where: { matieres: { none: { actif: true } } },
        include: { filiere: { select: { code: true } } },
      });
      return {
        texte: `${pluriel(lignes.length, 'unité d’enseignement n’a', 'unités d’enseignement n’ont')} aucune matière active.`,
        liste: liste(
          ['Code', 'Unité', 'Filière', 'Niveau', 'Semestre'],
          lignes.map((ligne) => [
            ligne.code,
            ligne.nom,
            ligne.filiere.code,
            ligne.niveau,
            `S${ligne.semestre}`,
          ]),
        ),
      };
    },
  },
  {
    id: 'mes-seances-periode',
    domaine: 'Académique',
    question: 'Quelles séances ai-je faites sur une période ?',
    motsCles: [
      'mes séances',
      'mes heures',
      'ce que j’ai fait',
      'mon cahier de textes',
      'mes cours faits',
    ],
    droits: ['view:teaching'],
    periode: true,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      if (!contexte.employeId)
        return {
          texte: 'Votre compte n’est relié à aucun dossier du personnel.',
        };
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const seances = await contexte.prisma.seanceCours.findMany({
        where: {
          enseignantId: contexte.employeId,
          ...(bornes ? { date: bornes } : {}),
        },
        include: {
          cours: {
            include: { ...avecClasse, matiere: { select: { nom: true } } },
          },
        },
        orderBy: { date: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(seances.length, 'séance')} pour ${heuresDe(seances.reduce((total, seance) => total + seance.dureeMinutes, 0))}.`,
        liste: liste(
          ['Date', 'Classe', 'Matière', 'Durée', 'Contenu'],
          seances.map((seance) => [
            date(seance.date),
            nomClasse(seance.cours.classe),
            seance.cours.matiere.nom,
            heuresDe(seance.dureeMinutes),
            seance.contenu,
          ]),
        ),
      };
    },
  },
];

// Absences d'étudiants d'une période, dans le périmètre de l'utilisateur.
async function absencesPeriode(
  contexte: Contexte,
  defaut: 'semaine' | 'mois' = 'mois',
) {
  const { bornes, quand } = await periodeDe(contexte, defaut);
  const absences = await contexte.prisma.absenceEtudiant.findMany({
    where: {
      seance: {
        ...(bornes ? { date: bornes } : {}),
        cours: sesCours(contexte),
      },
    },
    include: {
      seance: {
        select: {
          date: true,
          dureeMinutes: true,
          cours: {
            include: { ...avecClasse, matiere: { select: { nom: true } } },
          },
        },
      },
      inscription: {
        select: { personne: { select: { nom: true, prenom: true } } },
      },
    },
  });
  return { quand, absences };
}

const assiduite: Question[] = [
  {
    id: 'absences-par-classe-periode',
    domaine: 'Assiduité et emploi du temps',
    question: 'Quelle classe a le plus d’absences ?',
    motsCles: ['absences', 'classe', 'absentéisme', 'le plus', 'période'],
    droits: D.assiduite,
    periode: true,
    ecran: ECRAN_CLASSES,
    async repondre(contexte) {
      const { quand, absences } = await absencesPeriode(contexte);
      const groupes = totauxPar(
        absences,
        (absence) => nomClasse(absence.seance.cours.classe),
        (absence) => absence.seance.dureeMinutes,
      );
      return {
        texte: `${quand}, ${pluriel(absences.length, 'absence')} relevée${absences.length > 1 ? 's' : ''}${restreint(contexte)}.`,
        liste: liste(
          ['Classe', 'Absences', 'Heures manquées'],
          groupes
            .sort((a, b) => b[2] - a[2])
            .map(([classe, minutes, nombre]) => [
              classe,
              nb(nombre),
              heuresDe(minutes),
            ]),
        ),
      };
    },
  },
  {
    id: 'absences-par-matiere',
    domaine: 'Assiduité et emploi du temps',
    question: 'Dans quelles matières les étudiants s’absentent-ils le plus ?',
    motsCles: ['absences', 'matière', 'cours séchés', 'le plus', 'désintérêt'],
    droits: D.assiduite,
    periode: true,
    ecran: ECRAN_CLASSES,
    async repondre(contexte) {
      const { quand, absences } = await absencesPeriode(contexte);
      const groupes = totauxPar(
        absences,
        (absence) =>
          `${absence.seance.cours.matiere.nom} (${nomClasse(absence.seance.cours.classe)})`,
        () => 1,
      );
      return {
        texte: `${quand}, absences par matière${restreint(contexte)}.`,
        liste: liste(
          ['Matière', 'Absences'],
          groupes.map(([matiere, , nombre]) => [matiere, nb(nombre)]),
        ),
      };
    },
  },
  {
    id: 'etudiants-plus-absents',
    domaine: 'Assiduité et emploi du temps',
    question: 'Quels étudiants s’absentent le plus ?',
    motsCles: [
      'plus absents',
      'absentéistes',
      'absent souvent',
      'top',
      'manquent',
    ],
    droits: D.assiduite,
    periode: true,
    ecran: ECRAN_CLASSES,
    async repondre(contexte) {
      const { quand, absences } = await absencesPeriode(contexte);
      const groupes = new Map<
        string,
        { classe: string; nombre: number; minutes: number; justifiees: number }
      >();
      for (const absence of absences) {
        const cle = nom(absence.inscription.personne);
        const groupe = groupes.get(cle) ?? {
          classe: nomClasse(absence.seance.cours.classe),
          nombre: 0,
          minutes: 0,
          justifiees: 0,
        };
        groupe.nombre += 1;
        groupe.minutes += absence.seance.dureeMinutes;
        if (absence.justifiee) groupe.justifiees += 1;
        groupes.set(cle, groupe);
      }
      const lignes = [...groupes.entries()]
        .sort((a, b) => b[1].minutes - a[1].minutes)
        .slice(0, 20);
      return {
        texte: `${quand}, les étudiants les plus absents${restreint(contexte)}.`,
        liste: liste(
          ['Étudiant', 'Classe', 'Absences', 'Heures manquées', 'Justifiées'],
          lignes.map(([etudiant, groupe]) => [
            etudiant,
            groupe.classe,
            nb(groupe.nombre),
            heuresDe(groupe.minutes),
            nb(groupe.justifiees),
          ]),
        ),
      };
    },
  },
  {
    id: 'absences-justifiees-ou-non',
    domaine: 'Assiduité et emploi du temps',
    question: 'Quelle part des absences est justifiée ?',
    motsCles: ['justifiées', 'non justifiées', 'justificatif', 'motif', 'part'],
    droits: D.assiduite,
    periode: true,
    ecran: ECRAN_CLASSES,
    async repondre(contexte) {
      const { quand, absences } = await absencesPeriode(contexte);
      const justifiees = absences.filter((absence) => absence.justifiee).length;
      return {
        texte: `${quand}, ${nb(justifiees)} absences justifiées sur ${nb(absences.length)} (${pourcent(justifiees, absences.length)})${restreint(contexte)}.`,
        liste: tableauRepartition(
          'Motif',
          absences
            .filter((absence) => absence.justifiee)
            .map((absence) => absence.motif),
          'Sans motif précisé',
        ),
      };
    },
  },
  {
    id: 'absences-par-jour-semaine',
    domaine: 'Assiduité et emploi du temps',
    question:
      'Quels jours de la semaine les étudiants s’absentent-ils le plus ?',
    motsCles: ['jour', 'lundi', 'samedi', 'vendredi', 'semaine', 'absences'],
    droits: D.assiduite,
    periode: true,
    ecran: ECRAN_CLASSES,
    async repondre(contexte) {
      const { quand, absences } = await absencesPeriode(contexte);
      return {
        texte: `${quand}, absences selon le jour de la semaine${restreint(contexte)}.`,
        liste: tableauRepartition(
          'Jour',
          absences.map(
            (absence) => JOURS[jourDeLaSemaine(absence.seance.date)],
          ),
        ),
      };
    },
  },
  {
    id: 'absences-etudiant',
    domaine: 'Assiduité et emploi du temps',
    question: 'Quelles sont les absences d’un étudiant ?',
    motsCles: ['absences de', 'étudiant', 'assiduité', 'présence', 'manqué'],
    droits: D.assiduite,
    parametre: { type: 'nom', libelle: "Nom ou matricule de l'étudiant" },
    ecran: ECRAN_CLASSES,
    async repondre(contexte) {
      if (!contexte.parametre) return reponseSansNom;
      const personnes = await personnesTrouvees(contexte);
      if (!personnes?.length) return aucunResultat(contexte.parametre);
      if (personnes.length > 1) return plusieursResultats(personnes);
      const absences = await contexte.prisma.absenceEtudiant.findMany({
        where: {
          inscription: { personneId: personnes[0].id },
          seance: { cours: sesCours(contexte) },
        },
        include: {
          seance: {
            select: {
              date: true,
              heureDebut: true,
              dureeMinutes: true,
              cours: { select: { matiere: { select: { nom: true } } } },
            },
          },
        },
        orderBy: { seance: { date: 'desc' } },
      });
      return {
        texte: `${nom(personnes[0])} : ${pluriel(absences.length, 'absence')}, soit ${heuresDe(absences.reduce((total, absence) => total + absence.seance.dureeMinutes, 0))} manquées, dont ${nb(absences.filter((absence) => absence.justifiee).length)} justifiée(s)${restreint(contexte)}.`,
        liste: liste(
          ['Date', 'Heure', 'Matière', 'Durée', 'Justifiée'],
          absences.map((absence) => [
            date(absence.seance.date),
            absence.seance.heureDebut,
            absence.seance.cours.matiere.nom,
            heuresDe(absence.seance.dureeMinutes),
            absence.justifiee ? (absence.motif ?? 'Oui') : 'Non',
          ]),
        ),
      };
    },
  },
  {
    id: 'retards-par-classe-periode',
    domaine: 'Assiduité et emploi du temps',
    question: 'Quels étudiants arrivent le plus souvent en retard ?',
    motsCles: [
      'retards',
      'en retard',
      'ponctualité',
      'arrivent tard',
      'minutes',
    ],
    droits: D.assiduite,
    periode: true,
    ecran: ECRAN_CLASSES,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const retards = await contexte.prisma.retardEtudiant.findMany({
        where: {
          seance: {
            ...(bornes ? { date: bornes } : {}),
            cours: sesCours(contexte),
          },
        },
        include: {
          seance: { select: { cours: { select: avecClasse } } },
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
        },
      });
      const groupes = totauxPar(
        retards,
        (retard) =>
          `${nom(retard.inscription.personne)} (${nomClasse(retard.seance.cours.classe)})`,
        (retard) => retard.minutes,
      );
      return {
        texte: `${quand}, ${pluriel(retards.length, 'retard')} pour ${heuresDe(retards.reduce((total, retard) => total + retard.minutes, 0))} au total${restreint(contexte)}.`,
        liste: liste(
          ['Étudiant', 'Retards', 'Minutes cumulées'],
          groupes
            .sort((a, b) => b[2] - a[2])
            .slice(0, 20)
            .map(([etudiant, minutes, nombre]) => [
              etudiant,
              nb(nombre),
              nb(minutes),
            ]),
        ),
      };
    },
  },
  {
    id: 'absences-enseignants-periode',
    domaine: 'Assiduité et emploi du temps',
    question:
      'Combien d’heures de cours ont été perdues à cause d’absences d’enseignants ?',
    motsCles: [
      'heures perdues',
      'absence enseignant',
      'prof absent',
      'cours annulés',
      'justifiées',
    ],
    droits: [...D.structure, ...D.rh],
    periode: true,
    ecran: ECRAN_ENSEIGNEMENT,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const absences = await contexte.prisma.absenceEnseignant.findMany({
        where: bornes ? { date: bornes } : {},
        include: {
          enseignant: { select: { nom: true, prenom: true } },
          cours: { select: avecClasse },
        },
      });
      const groupes = new Map<
        string,
        { minutes: number; nombre: number; justifiees: number }
      >();
      for (const absence of absences) {
        const cle = nom(absence.enseignant);
        const groupe = groupes.get(cle) ?? {
          minutes: 0,
          nombre: 0,
          justifiees: 0,
        };
        groupe.minutes += absence.dureeMinutes;
        groupe.nombre += 1;
        if (absence.justifiee) groupe.justifiees += 1;
        groupes.set(cle, groupe);
      }
      return {
        texte: `${quand}, ${heuresDe(absences.reduce((total, absence) => total + absence.dureeMinutes, 0))} de cours perdues en ${pluriel(absences.length, 'absence d’enseignant', 'absences d’enseignants')}.`,
        liste: liste(
          ['Enseignant', 'Absences', 'Heures perdues', 'Justifiées'],
          [...groupes.entries()]
            .sort((a, b) => b[1].minutes - a[1].minutes)
            .map(([enseignant, groupe]) => [
              enseignant,
              nb(groupe.nombre),
              heuresDe(groupe.minutes),
              nb(groupe.justifiees),
            ]),
        ),
      };
    },
  },
];

// Notes : un enseignant restreint ne voit que les évaluations de ses cours.
const sesEvaluations = (contexte: Contexte) => ({ cours: sesCours(contexte) });

const notes: Question[] = [
  {
    id: 'taux-reussite-evaluations',
    domaine: 'Notes et délibérations',
    question: 'Quel est le taux de réussite à chaque évaluation récente ?',
    motsCles: [
      'taux de réussite',
      'moyenne',
      'évaluation',
      'résultats',
      'réussi',
      'échec',
    ],
    droits: D.notes,
    periode: true,
    ecran: ECRAN_NOTES,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const evaluations = await contexte.prisma.evaluation.findMany({
        where: {
          ...sesEvaluations(contexte),
          ...(bornes ? { date: bornes } : {}),
          notes: { some: { valeur: { not: null } } },
        },
        include: {
          notes: { select: { valeur: true, absent: true } },
          cours: {
            include: { ...avecClasse, matiere: { select: { nom: true } } },
          },
        },
        orderBy: { date: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(evaluations.length, 'évaluation notée', 'évaluations notées')}${restreint(contexte)}.`,
        liste: liste(
          ['Date', 'Classe', 'Matière', 'Moyenne /20', 'Réussite'],
          evaluations.map((evaluation) => {
            const valeurs = evaluation.notes
              .filter((note) => note.valeur !== null)
              .map(
                (note) =>
                  (Number(note.valeur) * 20) / Number(evaluation.bareme),
              );
            return [
              date(evaluation.date),
              nomClasse(evaluation.cours.classe),
              evaluation.cours.matiere.nom,
              nb(moyenne(valeurs) ?? 0),
              pourcent(
                valeurs.filter((valeur) => valeur >= 10).length,
                valeurs.length,
              ),
            ];
          }),
        ),
      };
    },
  },
  {
    id: 'matieres-plus-difficiles',
    domaine: 'Notes et délibérations',
    question: 'Dans quelles matières les moyennes sont-elles les plus basses ?',
    motsCles: [
      'difficile',
      'plus basse',
      'échec',
      'faible',
      'matière',
      'moyenne',
    ],
    droits: [...D.notes, ...D.stats],
    ecran: ECRAN_NOTES,
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      const notesAnnee = await contexte.prisma.note.findMany({
        where: {
          valeur: { not: null },
          evaluation: {
            ...sesEvaluations(contexte),
            ...(annee
              ? {
                  cours: {
                    ...sesCours(contexte),
                    classe: { anneeAcademiqueId: annee.id },
                  },
                }
              : {}),
          },
        },
        select: {
          valeur: true,
          evaluation: {
            select: {
              bareme: true,
              cours: {
                select: { matiere: { select: { nom: true } }, ...avecClasse },
              },
            },
          },
        },
      });
      const groupes = new Map<string, number[]>();
      for (const note of notesAnnee) {
        const cle = `${note.evaluation.cours.matiere.nom} (${nomClasse(note.evaluation.cours.classe)})`;
        groupes.set(cle, [
          ...(groupes.get(cle) ?? []),
          (Number(note.valeur) * 20) / Number(note.evaluation.bareme),
        ]);
      }
      const lignes = [...groupes.entries()]
        .map(([matiere, valeurs]) => ({
          matiere,
          moyenne: moyenne(valeurs) ?? 0,
          nombre: valeurs.length,
          reussite: valeurs.filter((valeur) => valeur >= 10).length,
        }))
        .sort((a, b) => a.moyenne - b.moyenne);
      return {
        texte: `Moyennes par matière cette année, de la plus basse à la plus haute${restreint(contexte)}.`,
        liste: liste(
          ['Matière', 'Moyenne /20', 'Notes', 'Réussite'],
          lignes.map((ligne) => [
            ligne.matiere,
            nb(ligne.moyenne),
            nb(ligne.nombre),
            pourcent(ligne.reussite, ligne.nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'absents-aux-evaluations',
    domaine: 'Notes et délibérations',
    question: 'Quels étudiants ont été absents à des évaluations ?',
    motsCles: [
      'absent',
      'examen manqué',
      'pas composé',
      'rattrapage',
      'évaluation',
    ],
    droits: [...D.notes, ...D.academique],
    periode: true,
    ecran: ECRAN_NOTES,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.note.findMany({
        where: {
          absent: true,
          evaluation: {
            ...sesEvaluations(contexte),
            ...(bornes ? { date: bornes } : {}),
          },
        },
        include: {
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
          evaluation: {
            include: {
              cours: {
                include: { ...avecClasse, matiere: { select: { nom: true } } },
              },
            },
          },
        },
        orderBy: { evaluation: { date: 'desc' } },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'absence', 'absences')} à des évaluations${restreint(contexte)}.`,
        liste: liste(
          ['Étudiant', 'Classe', 'Matière', 'Évaluation', 'Date'],
          lignes.map((ligne) => [
            nom(ligne.inscription.personne),
            nomClasse(ligne.evaluation.cours.classe),
            ligne.evaluation.cours.matiere.nom,
            ligne.evaluation.libelle,
            date(ligne.evaluation.date),
          ]),
        ),
      };
    },
  },
  {
    id: 'anonymats-non-leves',
    domaine: 'Notes et délibérations',
    question: 'Quelles évaluations anonymes n’ont pas encore levé l’anonymat ?',
    motsCles: ['anonymat', 'anonyme', 'lever', 'copies', 'numéros'],
    droits: D.notes,
    ecran: ECRAN_NOTES,
    async repondre(contexte) {
      const lignes = await contexte.prisma.evaluation.findMany({
        where: {
          ...sesEvaluations(contexte),
          anonyme: true,
          anonymatLeveLe: null,
        },
        include: {
          cours: {
            include: { ...avecClasse, matiere: { select: { nom: true } } },
          },
        },
        orderBy: { date: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'évaluation anonyme attend', 'évaluations anonymes attendent')} la levée de l'anonymat${restreint(contexte)}.`,
        liste: liste(
          ['Date', 'Classe', 'Matière', 'Évaluation', 'Statut'],
          lignes.map((ligne) => [
            date(ligne.date),
            nomClasse(ligne.cours.classe),
            ligne.cours.matiere.nom,
            ligne.libelle,
            libelle(ligne.statut),
          ]),
        ),
      };
    },
  },
  {
    id: 'notes-etudiant',
    domaine: 'Notes et délibérations',
    question: 'Quelles sont les notes d’un étudiant ?',
    motsCles: ['notes de', 'relevé', 'bulletin', 'résultats de', 'étudiant'],
    droits: D.notes,
    parametre: { type: 'nom', libelle: "Nom ou matricule de l'étudiant" },
    ecran: ECRAN_NOTES,
    async repondre(contexte) {
      if (!contexte.parametre) return reponseSansNom;
      const personnes = await personnesTrouvees(contexte);
      if (!personnes?.length) return aucunResultat(contexte.parametre);
      if (personnes.length > 1) return plusieursResultats(personnes);
      const lignes = await contexte.prisma.note.findMany({
        where: {
          inscription: { personneId: personnes[0].id },
          evaluation: sesEvaluations(contexte),
        },
        include: {
          evaluation: {
            include: {
              cours: { select: { matiere: { select: { nom: true } } } },
            },
          },
        },
        orderBy: { evaluation: { date: 'desc' } },
      });
      const sur20 = lignes
        .filter((ligne) => ligne.valeur !== null)
        .map(
          (ligne) =>
            (Number(ligne.valeur) * 20) / Number(ligne.evaluation.bareme),
        );
      return {
        texte: `${nom(personnes[0])} : ${pluriel(lignes.length, 'note')}, moyenne brute ${moyenne(sur20) === null ? '—' : `${nb(moyenne(sur20)!)} / 20`} (non pondérée)${restreint(contexte)}.`,
        liste: liste(
          ['Date', 'Matière', 'Évaluation', 'Note'],
          lignes.map((ligne) => [
            date(ligne.evaluation.date),
            ligne.evaluation.cours.matiere.nom,
            ligne.evaluation.libelle,
            ligne.absent
              ? 'Absent'
              : ligne.valeur === null
                ? '—'
                : `${nb(Number(ligne.valeur))} / ${nb(Number(ligne.evaluation.bareme))}`,
          ]),
        ),
      };
    },
  },
  {
    id: 'moyennes-classe',
    domaine: 'Notes et délibérations',
    question: 'Quelles sont les notes et moyennes des étudiants d’une classe ?',
    motsCles: ['notes de la classe', 'moyennes', 'classe', 'classement'],
    droits: D.notes,
    parametre: { type: 'classe', libelle: 'Classe' },
    ecran: ECRAN_NOTES,
    async repondre(contexte) {
      const classe = contexte.parametre
        ? await contexte.prisma.classe.findFirst({
            where: { id: contexte.parametre, ...sesClasses(contexte) },
            include: avecClasse.classe.include,
          })
        : null;
      if (!classe)
        return {
          texte: 'Choisissez une classe parmi celles qui vous sont ouvertes.',
        };
      const inscrits = await contexte.prisma.inscription.findMany({
        where: { classeId: classe.id, statut: { not: 'ABANDONNEE' } },
        select: {
          personne: { select: { nom: true, prenom: true, matricule: true } },
          notes: {
            where: { evaluation: sesEvaluations(contexte) },
            select: {
              valeur: true,
              absent: true,
              evaluation: { select: { bareme: true } },
            },
          },
        },
      });
      // Moyenne brute sur 20, sans les coefficients : la moyenne officielle
      // reste celle de la délibération.
      const lignes = inscrits
        .map((item) => {
          const sur20 = item.notes
            .filter((note) => note.valeur !== null)
            .map(
              (note) =>
                (Number(note.valeur) * 20) / Number(note.evaluation.bareme),
            );
          return {
            item,
            moyenne: moyenne(sur20),
            notes: sur20.length,
            absences: item.notes.filter((note) => note.absent).length,
          };
        })
        .sort((a, b) => (b.moyenne ?? -1) - (a.moyenne ?? -1));
      return {
        texte: `${nomClasse(classe)} : ${pluriel(inscrits.length, 'étudiant')}, moyennes brutes sur 20, non pondérées${restreint(contexte)}.`,
        liste: liste(
          ['Étudiant', 'Matricule', 'Moyenne', 'Notes', 'Absences'],
          lignes.map(({ item, moyenne: valeur, notes, absences }) => [
            nom(item.personne),
            item.personne.matricule ?? '—',
            valeur === null ? '—' : `${nb(valeur)} / 20`,
            nb(notes),
            nb(absences),
          ]),
        ),
      };
    },
  },
  {
    id: 'taux-admis-par-classe',
    domaine: 'Notes et délibérations',
    question: 'Quel est le taux d’admis dans chaque classe ?',
    motsCles: [
      'taux d’admis',
      'réussite',
      'classe',
      'admis',
      'ajournés',
      'pourcentage',
    ],
    droits: [...D.jury, ...D.stats],
    ecran: ECRAN_DELIBERATIONS,
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      const resultats = await contexte.prisma.resultatDeliberation.findMany({
        where: {
          deliberation: {
            statut: 'CLOTUREE',
            classe: {
              ...sesClasses(contexte),
              ...(annee ? { anneeAcademiqueId: annee.id } : {}),
            },
          },
        },
        select: {
          decision: true,
          moyenne: true,
          deliberation: {
            select: {
              semestre: true,
              classe: { include: { filiere: { select: { code: true } } } },
            },
          },
        },
      });
      const groupes = new Map<
        string,
        { total: number; admis: number; moyennes: number[] }
      >();
      for (const resultat of resultats) {
        const cle = `${nomClasse(resultat.deliberation.classe)} S${resultat.deliberation.semestre}`;
        const groupe = groupes.get(cle) ?? { total: 0, admis: 0, moyennes: [] };
        groupe.total += 1;
        if (resultat.decision.startsWith('ADMIS')) groupe.admis += 1;
        if (resultat.moyenne !== null)
          groupe.moyennes.push(Number(resultat.moyenne));
        groupes.set(cle, groupe);
      }
      return {
        texte: `Résultats des délibérations clôturées cette année.`,
        liste: liste(
          [
            'Classe et semestre',
            'Étudiants',
            'Admis',
            'Taux',
            'Moyenne de classe',
          ],
          [...groupes.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([cle, groupe]) => [
              cle,
              nb(groupe.total),
              nb(groupe.admis),
              pourcent(groupe.admis, groupe.total),
              nb(moyenne(groupe.moyennes) ?? 0),
            ]),
        ),
      };
    },
  },
  {
    id: 'ajournes-liste',
    domaine: 'Notes et délibérations',
    question: 'Quels étudiants ont été ajournés ?',
    motsCles: ['ajournés', 'échoué', 'recalés', 'redoublent', 'non admis'],
    droits: D.jury,
    ecran: ECRAN_DELIBERATIONS,
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      const lignes = await contexte.prisma.resultatDeliberation.findMany({
        where: {
          decision: 'AJOURNE',
          deliberation: {
            statut: 'CLOTUREE',
            classe: annee ? { anneeAcademiqueId: annee.id } : {},
          },
        },
        include: {
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
          deliberation: {
            select: {
              semestre: true,
              classe: { include: { filiere: { select: { code: true } } } },
            },
          },
        },
        orderBy: { moyenne: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'étudiant ajourné', 'étudiants ajournés')} aux délibérations clôturées de cette année.`,
        liste: liste(
          ['Étudiant', 'Classe', 'Semestre', 'Moyenne', 'Crédits'],
          lignes.map((ligne) => [
            nom(ligne.inscription.personne),
            nomClasse(ligne.deliberation.classe),
            `S${ligne.deliberation.semestre}`,
            ligne.moyenne === null ? '—' : nb(Number(ligne.moyenne)),
            `${nb(ligne.creditsAcquis)} / ${nb(ligne.creditsTotal)}`,
          ]),
        ),
      };
    },
  },
  {
    id: 'ue-plus-de-dettes',
    domaine: 'Notes et délibérations',
    question:
      'Quelles unités d’enseignement sont le plus souvent à rattraper ?',
    motsCles: ['dettes', 'UE', 'rattrapage', 'non validée', 'le plus souvent'],
    droits: [...D.jury, ...D.stats],
    ecran: ECRAN_DELIBERATIONS,
    async repondre({ prisma }) {
      const lignes = await prisma.creditUE.findMany({
        where: { statut: 'DETTE' },
        select: { code: true, nom: true, niveau: true },
      });
      return {
        texte: `${pluriel(lignes.length, 'unité restant à rattraper', 'unités restant à rattraper')}, tous étudiants confondus.`,
        liste: tableauRepartition(
          'Unité',
          lignes.map((ligne) => `${ligne.code} ${ligne.nom} (${ligne.niveau})`),
        ),
      };
    },
  },
  {
    id: 'mentions-par-classe',
    domaine: 'Notes et délibérations',
    question: 'Combien de mentions (bien, assez bien…) par classe ?',
    motsCles: [
      'mentions',
      'très bien',
      'bien',
      'assez bien',
      'passable',
      'classe',
    ],
    droits: [...D.jury, ...D.stats],
    ecran: ECRAN_DELIBERATIONS,
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      const lignes = await contexte.prisma.resultatDeliberation.findMany({
        where: {
          mention: { not: null },
          deliberation: {
            statut: 'CLOTUREE',
            classe: annee ? { anneeAcademiqueId: annee.id } : {},
          },
        },
        select: {
          mention: true,
          deliberation: {
            select: {
              semestre: true,
              classe: { include: { filiere: { select: { code: true } } } },
            },
          },
        },
      });
      return {
        texte: `${pluriel(lignes.length, 'mention')} attribuée${lignes.length > 1 ? 's' : ''} cette année.`,
        liste: tableauRepartition(
          'Classe et mention',
          lignes.map(
            (ligne) =>
              `${nomClasse(ligne.deliberation.classe)} S${ligne.deliberation.semestre} — ${ligne.mention}`,
          ),
        ),
      };
    },
  },
  {
    id: 'deliberations-ouvertes-longtemps',
    domaine: 'Notes et délibérations',
    question:
      'Quelles délibérations sont ouvertes depuis plus de deux semaines ?',
    motsCles: [
      'ouverte',
      'longtemps',
      'pas clôturée',
      'en retard',
      'délibération',
    ],
    droits: D.jury,
    ecran: ECRAN_DELIBERATIONS,
    async repondre({ prisma, maintenant }) {
      const lignes = await prisma.deliberation.findMany({
        where: {
          statut: 'OUVERTE',
          dateOuverture: { lt: ilYA(maintenant, 15) },
        },
        include: {
          classe: { include: { filiere: { select: { code: true } } } },
        },
        orderBy: { dateOuverture: 'asc' },
      });
      return {
        texte: `${pluriel(lignes.length, 'délibération est ouverte', 'délibérations sont ouvertes')} depuis plus de 15 jours.`,
        liste: liste(
          ['Classe', 'Semestre', 'Ouverte le', 'Depuis', 'Par'],
          lignes.map((ligne) => [
            nomClasse(ligne.classe),
            `S${ligne.semestre}`,
            date(ligne.dateOuverture),
            `${nb(joursEntre(ligne.dateOuverture, maintenant))} j`,
            ligne.ouverteParNom,
          ]),
        ),
      };
    },
  },
  {
    id: 'classes-sans-deliberation',
    domaine: 'Notes et délibérations',
    question:
      'Quelles classes n’ont pas encore de délibération pour un semestre ?',
    motsCles: [
      'sans délibération',
      'pas délibéré',
      'manquante',
      'semestre',
      'à faire',
    ],
    droits: D.jury,
    ecran: ECRAN_DELIBERATIONS,
    async repondre(contexte) {
      const annee = await anneeAcademiqueCourante(contexte);
      if (!annee) return { texte: 'Aucune année académique en cours.' };
      const classes = await contexte.prisma.classe.findMany({
        where: { anneeAcademiqueId: annee.id },
        include: {
          filiere: { select: { code: true } },
          deliberations: { select: { semestre: true } },
        },
      });
      const semestre1Fini = annee.finSemestre1
        ? annee.finSemestre1 < contexte.maintenant
        : false;
      const lignes = classes.flatMap((classe) =>
        [1, 2]
          .filter(
            (semestre) =>
              !classe.deliberations.some(
                (item) => item.semestre === semestre,
              ) &&
              (semestre === 1
                ? semestre1Fini
                : annee.dateFin < contexte.maintenant),
          )
          .map((semestre) => [nomClasse(classe), `S${semestre}`]),
      );
      return {
        texte: lignes.length
          ? `${pluriel(lignes.length, 'délibération manque', 'délibérations manquent')} pour un semestre terminé.`
          : 'Toutes les classes ont leur délibération pour les semestres terminés.',
        liste: liste(['Classe', 'Semestre'], lignes),
      };
    },
  },
  {
    id: 'resultats-bourse-directe',
    domaine: 'Notes et délibérations',
    question:
      'Les boursiers réussissent-ils mieux que les inscrits en direct ?',
    motsCles: [
      'boursiers',
      'direct',
      'comparaison',
      'réussite',
      'moyenne',
      'mieux',
    ],
    droits: D.stats,
    ecran: ECRAN_DELIBERATIONS,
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
          moyenne: true,
          decision: true,
          inscription: {
            select: { viaBourse: true, personne: { select: { sexe: true } } },
          },
        },
      });
      const groupe = (
        filtre: (resultat: (typeof resultats)[number]) => boolean,
      ) => {
        const siens = resultats.filter(filtre);
        return [
          nb(siens.length),
          nb(
            moyenne(
              siens
                .filter((resultat) => resultat.moyenne !== null)
                .map((resultat) => Number(resultat.moyenne)),
            ) ?? 0,
          ),
          pourcent(
            siens.filter((resultat) => resultat.decision.startsWith('ADMIS'))
              .length,
            siens.length,
          ),
        ];
      };
      return {
        texte: `Comparaison des résultats des délibérations clôturées cette année.`,
        liste: liste(
          ['Groupe', 'Résultats', 'Moyenne', 'Admis'],
          [
            [
              'Boursiers',
              ...groupe((resultat) => resultat.inscription.viaBourse),
            ],
            [
              'Inscrits en direct',
              ...groupe((resultat) => !resultat.inscription.viaBourse),
            ],
            [
              'Femmes',
              ...groupe(
                (resultat) => resultat.inscription.personne.sexe === 'F',
              ),
            ],
            [
              'Hommes',
              ...groupe(
                (resultat) => resultat.inscription.personne.sexe === 'M',
              ),
            ],
          ],
        ),
      };
    },
  },
  {
    id: 'evaluations-par-type',
    domaine: 'Notes et délibérations',
    question:
      'Combien d’évaluations de chaque type (contrôle, examen…) ont été faites ?',
    motsCles: ['contrôle', 'examen', 'type', 'devoirs', 'nombre d’évaluations'],
    droits: [...D.notes, ...D.academique],
    periode: true,
    ecran: ECRAN_NOTES,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = await contexte.prisma.evaluation.findMany({
        where: {
          ...sesEvaluations(contexte),
          ...(bornes ? { date: bornes } : {}),
        },
        select: { type: true, statut: true },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'évaluation')}${restreint(contexte)}.`,
        liste: tableauRepartition(
          'Type et statut',
          lignes.map(
            (ligne) => `${libelle(ligne.type)} — ${libelle(ligne.statut)}`,
          ),
        ),
      };
    },
  },
];

export const QUESTIONS_PLUS_ACADEMIQUES: Question[] = [
  ...cours,
  ...assiduite,
  ...notes,
];
