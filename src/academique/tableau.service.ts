import { Injectable } from '@nestjs/common';
import type { Acteur } from '../common/acteur';
import { maintenantLocal } from '../common/heure-locale';
import { minutes } from '../common/saisie';
import { PrismaService } from '../prisma/prisma.service';
import { CAHIER_A_COMPLETER } from '../rh/rh.rules';
import { StructureService } from './structure.service';

const JOUR_MS = 24 * 60 * 60 * 1000;

// Tableau de bord académique : ce qui demande une action aujourd'hui.
@Injectable()
export class TableauAcademiqueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly structure: StructureService,
  ) {}

  // Un professeur n'y trouve que ce qui touche ses propres matières.
  async aujourdhui(acteur: Acteur) {
    const [annee, seul] = await Promise.all([
      this.structure.anneeCourante(),
      this.structure.enseignantRestreint(acteur),
    ]);
    const { jour: debut, heure } = maintenantLocal();
    const fin = new Date(debut.getTime() + JOUR_MS - 1);
    const dansSeptJours = new Date(debut.getTime() + 8 * JOUR_MS - 1);
    if (!annee)
      return { annee: null, date: debut, cours: null, evaluations: null };
    const deLAnnee = {
      classe: { anneeAcademiqueId: annee.id },
      ...(seul ? { enseignantId: seul } : {}),
    };
    const duJour = { date: { gte: debut, lte: fin } };
    const [
      regles,
      creneaux,
      seances,
      absencesEnseignants,
      evaluations,
      classes,
      coursSansEnseignant,
      inscriptionsSansClasse,
      seancesAnnee,
    ] = await Promise.all([
      this.structure.regles(),
      this.prisma.creneau.findMany({
        where: { jour: debut.getUTCDay(), cours: deLAnnee },
        include: {
          cours: {
            include: {
              matiere: { select: { nom: true } },
              enseignant: { select: { nom: true, prenom: true } },
              classe: { include: { filiere: true } },
            },
          },
        },
        orderBy: { heureDebut: 'asc' },
      }),
      this.prisma.seanceCours.findMany({
        where: { ...duJour, cours: deLAnnee },
        select: { coursId: true, heureDebut: true, contenu: true },
      }),
      this.prisma.absenceEnseignant.findMany({
        where: { ...duJour, cours: deLAnnee },
        select: { coursId: true, heureDebut: true },
      }),
      this.prisma.evaluation.findMany({
        where: { statut: 'OUVERTE', cours: deLAnnee },
        include: {
          notes: { select: { valeur: true, absent: true } },
          cours: {
            include: {
              matiere: {
                select: { nom: true, ue: { select: { code: true } } },
              },
              classe: { include: { filiere: true } },
            },
          },
        },
        orderBy: [{ date: 'asc' }, { libelle: 'asc' }],
      }),
      this.prisma.classe.findMany({
        where: { anneeAcademiqueId: annee.id },
        include: {
          filiere: true,
          inscriptions: {
            where: { statut: { not: 'ABANDONNEE' } },
            select: {
              id: true,
              personne: { select: { id: true, nom: true, prenom: true } },
            },
          },
          _count: { select: { cours: { where: { creneaux: { some: {} } } } } },
        },
      }),
      this.prisma.cours.findMany({
        where: { ...deLAnnee, enseignantId: null, matiere: { actif: true } },
        select: {
          id: true,
          matiere: { select: { nom: true } },
          classe: { include: { filiere: true } },
        },
      }),
      this.prisma.inscription.count({
        where: {
          anneeScolaire: annee.libelle,
          classeId: null,
          statut: { not: 'ABANDONNEE' },
        },
      }),
      this.prisma.seanceCours.findMany({
        where: { cours: deLAnnee },
        select: {
          dureeMinutes: true,
          cours: { select: { classeId: true } },
          absences: {
            where: { justifiee: false },
            select: { inscriptionId: true },
          },
        },
      }),
    ]);

    const cle = (item: { coursId: string; heureDebut: string }) =>
      `${item.coursId}@${item.heureDebut}`;
    const tenues = new Set(seances.map(cle));
    const manquees = new Set(absencesEnseignants.map(cle));
    const lignes = creneaux.map((creneau) => ({
      creneauId: creneau.id,
      heureDebut: creneau.heureDebut,
      heureFin: creneau.heureFin,
      dureeMinutes: minutes(creneau.heureFin) - minutes(creneau.heureDebut),
      classe: this.structure.nomClasse(creneau.cours.classe),
      matiere: creneau.cours.matiere.nom,
      enseignant: creneau.cours.enseignant,
      etat: tenues.has(cle(creneau))
        ? 'PRESENT'
        : manquees.has(cle(creneau))
          ? 'ABSENT'
          : 'A_POINTER',
    }));
    const compter = (etat: string) =>
      lignes.filter((ligne) => ligne.etat === etat).length;
    // L'appel reste à faire : le cours a commencé, le professeur n'est pas
    // absent, et une des classes qui le suivent attend encore son appel.
    const appels = new Set(
      seances
        .filter((seance) => seance.contenu !== CAHIER_A_COMPLETER)
        .map(cle),
    );
    const coursDe = (creneau: (typeof creneaux)[number]) =>
      creneau.regroupement ?? creneau.id;
    const sansProfesseur = new Set(
      creneaux.filter((creneau) => manquees.has(cle(creneau))).map(coursDe),
    );
    const sansAppel = new Set(
      creneaux
        .filter(
          (creneau) =>
            creneau.heureDebut <= heure &&
            !appels.has(cle(creneau)) &&
            !sansProfesseur.has(coursDe(creneau)),
        )
        .map(coursDe),
    );

    // Qui a déjà acquis l'unité ne repasse pas la matière : on n'attend pas sa note.
    const acquises = new Map(
      await Promise.all(
        [
          ...new Map(
            evaluations.map((evaluation) => [
              evaluation.cours.classeId,
              evaluation.cours.classe,
            ]),
          ).values(),
        ].map(
          async (classe) =>
            [classe.id, await this.structure.unitesAcquises(classe)] as const,
        ),
      ),
    );
    const attendus = (cours: (typeof evaluations)[number]['cours']) =>
      (
        classes.find((classe) => classe.id === cours.classeId)?.inscriptions ??
        []
      ).filter(
        (inscription) =>
          !acquises
            .get(cours.classeId)
            ?.get(inscription.personne.id)
            ?.has(cours.matiere.ue.code),
      ).length;

    const epreuves = evaluations.map((evaluation) => {
      const effectif = attendus(evaluation.cours);
      const saisies = evaluation.notes.filter(
        (note) => note.absent || note.valeur !== null,
      ).length;
      return {
        id: evaluation.id,
        coursId: evaluation.coursId,
        libelle: evaluation.libelle,
        type: evaluation.type,
        date: evaluation.date,
        heureDebut: evaluation.heureDebut,
        matiere: evaluation.cours.matiere.nom,
        classe: this.structure.nomClasse(evaluation.cours.classe),
        anonyme: evaluation.anonyme,
        saisies,
        effectif,
        // Au rattrapage, seuls ceux qui l'ont passé ont une note.
        complete:
          evaluation.type === 'RATTRAPAGE'
            ? saisies > 0
            : effectif > 0 && saisies >= effectif,
      };
    });
    const passee = (date: Date | null) => date !== null && date < debut;
    const proche = (date: Date | null) =>
      date !== null && date >= debut && date <= dansSeptJours;

    // Étudiants au-delà du seuil d'absences non justifiées, classe par classe.
    type Compte = { minutes: number; cours: number };
    const tenuesParClasse = new Map<string, Compte>();
    const manqueesParEtudiant = new Map<string, Compte>();
    const ajouter = (comptes: Map<string, Compte>, id: string, duree: number) =>
      comptes.set(id, {
        minutes: (comptes.get(id)?.minutes ?? 0) + duree,
        cours: (comptes.get(id)?.cours ?? 0) + 1,
      });
    for (const seance of seancesAnnee) {
      ajouter(tenuesParClasse, seance.cours.classeId, seance.dureeMinutes);
      for (const absence of seance.absences)
        ajouter(
          manqueesParEtudiant,
          absence.inscriptionId,
          seance.dureeMinutes,
        );
    }
    const alertes = classes
      .flatMap((classe) => {
        const tenues = tenuesParClasse.get(classe.id);
        if (!tenues?.minutes) return [];
        return classe.inscriptions.flatMap((inscription) => {
          const manquees = manqueesParEtudiant.get(inscription.id);
          const taux =
            Math.round(((manquees?.minutes ?? 0) / tenues.minutes) * 1000) / 10;
          return taux >= regles.seuilAbsences
            ? [
                {
                  personne: inscription.personne,
                  classeId: classe.id,
                  classe: this.structure.nomClasse(classe),
                  taux,
                  // Plus parlant qu'un pourcentage : tant de cours manqués sur tant.
                  manques: manquees?.cours ?? 0,
                  cours: tenues.cours,
                },
              ]
            : [];
        });
      })
      .sort((a, b) => b.taux - a.taux);

    return {
      annee: { id: annee.id, libelle: annee.libelle },
      date: debut,
      cours: {
        total: lignes.length,
        emarges: compter('PRESENT'),
        absents: compter('ABSENT'),
        aPointer: sansAppel.size,
        lignes,
      },
      evaluations: {
        // Toutes les notes sont saisies : il ne manque que la validation.
        aValider: epreuves.filter((item) => item.complete),
        // L'épreuve est passée et des notes manquent encore.
        enRetard: epreuves.filter(
          (item) => !item.complete && passee(item.date),
        ),
        prochaines: epreuves.filter((item) => proche(item.date)),
        // Anonymat obligatoire : épreuves proches dont les fiches ne sont pas prêtes.
        fichesAGenerer: regles.anonymatObligatoire
          ? epreuves.filter((item) => !item.anonyme && proche(item.date))
          : [],
      },
      assiduite: {
        seuil: regles.seuilAbsences,
        total: alertes.length,
        etudiants: alertes.slice(0, 10),
      },
      // La mise en place de l'année est l'affaire de la scolarité.
      aCompleter: seul
        ? {
            coursSansEnseignant: 0,
            matieresSansProfesseur: [],
            classesSansEmploiDuTemps: [],
            inscriptionsSansClasse: 0,
          }
        : {
            coursSansEnseignant: coursSansEnseignant.length,
            // De quoi choisir le professeur sans quitter l'écran.
            matieresSansProfesseur: coursSansEnseignant
              .map((item) => ({
                id: item.id,
                matiere: item.matiere.nom,
                classe: this.structure.nomClasse(item.classe),
              }))
              .sort(
                (a, b) =>
                  a.classe.localeCompare(b.classe, 'fr') ||
                  a.matiere.localeCompare(b.matiere, 'fr'),
              ),
            classesSansEmploiDuTemps: classes
              .filter((classe) => classe._count.cours === 0)
              .map((classe) => ({
                id: classe.id,
                nom: this.structure.nomClasse(classe),
              })),
            inscriptionsSansClasse,
          },
    };
  }
}
