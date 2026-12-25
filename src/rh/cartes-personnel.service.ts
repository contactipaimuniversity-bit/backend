import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Acteur } from '../common/acteur';
import { maintenantLocal } from '../common/heure-locale';
import { minutes } from '../common/saisie';
import { nouveauJeton } from '../cartes/cartes.service';
import { PrismaService } from '../prisma/prisma.service';
import { PointageService } from './pointage.service';

type Body = Record<string, unknown>;

// Le QR code d'une carte professionnelle : un préfixe propre au personnel et un
// jeton de 24 caractères tirés au hasard. Une carte d'étudiant n'y passe pas.
export const PREFIXE_CARTE_EMPLOYE = 'IPAIM:P1:';
const FORMAT_CARTE_EMPLOYE = /^IPAIM:P1:[A-Z2-7]{24}$/;
// Un enseignant est accueilli jusqu'à une demi-heure avant son cours.
const AVANCE_MINUTES = 30;

const CATEGORIES: Record<string, string> = {
  ENSEIGNANT_PERMANENT: 'Enseignant permanent',
  ENSEIGNANT_VACATAIRE: 'Enseignant vacataire',
  ADMINISTRATIF: 'Administration',
  TECHNIQUE: 'Personnel technique',
};

@Injectable()
export class CartesPersonnelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pointage: PointageService,
  ) {}

  // Valable jusqu'à la fin de l'année académique en cours ; à défaut, un an.
  private async validite() {
    const maintenant = new Date();
    const annee = await this.prisma.anneeAcademique.findFirst({
      where: { dateDebut: { lte: maintenant }, dateFin: { gte: maintenant } },
      orderBy: { dateFin: 'desc' },
      select: { dateFin: true },
    });
    return (
      annee?.dateFin ??
      new Date(maintenant.getTime() + 365 * 24 * 60 * 60 * 1000)
    );
  }

  // Éditer les cartes d'un ou plusieurs employés. Une carte encore valable est
  // réimprimée telle quelle ; « renouveler » la remplace (carte perdue).
  async generer(body: Body, acteur: Acteur) {
    const ids = Array.isArray(body.employeIds)
      ? [...new Set(body.employeIds.filter((id) => typeof id === 'string'))]
      : [];
    if (!ids.length || ids.length > 200)
      throw new BadRequestException(
        'Choisissez au moins un employé, et 200 au plus à la fois',
      );
    const renouveler = body.renouveler === true;
    const employes = await this.prisma.employe.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        matricule: true,
        nom: true,
        prenom: true,
        categorie: true,
        fonction: true,
        service: true,
        statut: true,
      },
    });
    if (employes.length !== ids.length)
      throw new NotFoundException(
        "Cette personne n'est plus dans la liste du personnel",
      );
    const sortis = employes.filter((employe) => employe.statut === 'SORTI');
    if (sortis.length)
      throw new ConflictException(
        `Pas de carte pour une personne qui a quitté l'école : ${sortis.map((employe) => `${employe.prenom} ${employe.nom}`).join(', ')}`,
      );
    const valableJusquau = await this.validite();
    const maintenant = new Date();
    const cartes: Array<Record<string, unknown>> = [];
    for (const employe of employes) {
      const carte = await this.prisma.$transaction(async (transaction) => {
        const existante = await transaction.carteEmploye.findFirst({
          where: { employeId: employe.id, active: true },
          orderBy: { creeLe: 'desc' },
        });
        if (existante && !renouveler && existante.valableJusquau > maintenant)
          return existante;
        if (existante)
          await transaction.carteEmploye.updateMany({
            where: { employeId: employe.id, active: true },
            data: {
              active: false,
              desactiveeLe: maintenant,
              motifDesactivation: 'Remplacée par une nouvelle carte',
            },
          });
        return transaction.carteEmploye.create({
          data: {
            employeId: employe.id,
            jeton: nouveauJeton(PREFIXE_CARTE_EMPLOYE),
            valableJusquau,
            creeParNom: acteur.nom,
          },
        });
      });
      cartes.push({
        carteId: carte.id,
        jeton: carte.jeton,
        valableJusquau: carte.valableJusquau,
        creeLe: carte.creeLe,
        employe,
      });
    }
    return cartes;
  }

  async liste(employeId: string | undefined) {
    if (!employeId) throw new BadRequestException('Choisissez la personne');
    return this.prisma.carteEmploye.findMany({
      where: { employeId },
      select: {
        id: true,
        active: true,
        valableJusquau: true,
        creeLe: true,
        creeParNom: true,
        desactiveeLe: true,
        motifDesactivation: true,
      },
      orderBy: { creeLe: 'desc' },
    });
  }

  // Carte perdue ou volée : elle ne pointe plus.
  async desactiver(id: string, body: Body) {
    const motif = typeof body.motif === 'string' ? body.motif.trim() : '';
    if (motif.length < 3)
      throw new BadRequestException(
        'Dites pourquoi cette carte ne doit plus marcher',
      );
    const carte = await this.prisma.carteEmploye.findUnique({
      where: { id },
      select: { active: true },
    });
    if (!carte) throw new NotFoundException("Cette carte n'existe plus");
    if (!carte.active)
      throw new ConflictException('Cette carte ne marche déjà plus');
    return this.prisma.carteEmploye.update({
      where: { id },
      data: {
        active: false,
        desactiveeLe: new Date(),
        motifDesactivation: motif.slice(0, 300),
      },
      select: { id: true, active: true, desactiveeLe: true },
    });
  }

  // Une carte professionnelle scannée à l'accueil : le premier passage pointe
  // l'arrivée, le suivant le départ. Un enseignant émarge le cours qu'il donne
  // à ce moment-là ; le reste du personnel pointe sa journée.
  async scanner(body: Body, acteur: Acteur) {
    const code = (typeof body.code === 'string' ? body.code : '')
      .trim()
      .toUpperCase();
    if (!FORMAT_CARTE_EMPLOYE.test(code))
      throw new BadRequestException(
        "Ce n'est pas une carte du personnel de l'école",
      );
    const carte = await this.prisma.carteEmploye.findUnique({
      where: { jeton: code },
      include: {
        employe: {
          select: {
            id: true,
            matricule: true,
            nom: true,
            prenom: true,
            categorie: true,
            fonction: true,
            statut: true,
          },
        },
      },
    });
    if (!carte)
      throw new NotFoundException("Cette carte n'est pas connue de l'école");
    const { employe } = carte;
    const identite = {
      id: employe.id,
      matricule: employe.matricule,
      nom: employe.nom,
      prenom: employe.prenom,
      fonction: employe.fonction,
      categorie: CATEGORIES[employe.categorie] ?? employe.categorie,
    };
    if (!carte.active)
      return {
        verdict: 'DESACTIVEE',
        employe: identite,
        message: `Cette carte ne marche plus${carte.motifDesactivation ? ` (${carte.motifDesactivation})` : ''} : gardez-la.`,
      };
    if (carte.valableJusquau < new Date())
      return {
        verdict: 'EXPIREE',
        employe: identite,
        message:
          "Cette carte n'est plus valable : imprimez celle de cette année.",
      };
    if (employe.statut !== 'ACTIF')
      return {
        verdict: 'INACTIF',
        employe: identite,
        message:
          employe.statut === 'SORTI'
            ? "Cette personne a quitté l'école."
            : 'Cette personne est suspendue.',
      };
    const { jour, heure } = maintenantLocal();
    return employe.categorie.startsWith('ENSEIGNANT')
      ? this.emargerEnseignant(employe.id, identite, jour, heure, acteur)
      : this.pointerPersonnel(employe.id, identite, jour, heure, acteur);
  }

  private async pointerPersonnel(
    employeId: string,
    identite: Record<string, unknown>,
    jour: Date,
    heure: string,
    acteur: Acteur,
  ) {
    const existant = await this.prisma.pointagePersonnel.findUnique({
      where: { employeId_date: { employeId, date: jour } },
    });
    const arrivee = existant?.heureArrivee ?? null;
    // Deux passages à moins de deux minutes : le même, scanné deux fois.
    if (
      arrivee &&
      minutes(heure) - minutes(arrivee) < 2 &&
      !existant?.heureDepart
    )
      return {
        verdict: 'DEJA',
        employe: identite,
        message: `Arrivée déjà notée à ${arrivee}.`,
        heureArrivee: arrivee,
        heureDepart: null,
      };
    const depart = arrivee ? heure : null;
    await this.pointage.pointer(
      employeId,
      {
        date: jour.toISOString(),
        heureArrivee: arrivee ?? heure,
        heureDepart: depart ?? '',
        observation: existant?.observation ?? '',
      },
      acteur,
    );
    return {
      verdict: arrivee ? 'DEPART' : 'ARRIVEE',
      employe: identite,
      message: arrivee
        ? `Départ noté à ${heure} (arrivée à ${arrivee}).`
        : `Arrivée notée à ${heure}.`,
      heureArrivee: arrivee ?? heure,
      heureDepart: depart,
    };
  }

  private async emargerEnseignant(
    employeId: string,
    identite: Record<string, unknown>,
    jour: Date,
    heure: string,
    acteur: Acteur,
  ) {
    const fin = new Date(jour.getTime() + 24 * 60 * 60 * 1000 - 1);
    const creneaux = await this.prisma.creneau.findMany({
      where: {
        jour: jour.getUTCDay(),
        cours: {
          enseignantId: employeId,
          classe: {
            anneeAcademique: {
              dateDebut: { lte: fin },
              dateFin: { gte: jour },
            },
          },
        },
      },
      include: {
        cours: {
          include: {
            matiere: { select: { nom: true } },
            classe: { include: { filiere: { select: { code: true } } } },
          },
        },
      },
      orderBy: { heureDebut: 'asc' },
    });
    const maintenant = minutes(heure);
    const seances = await this.prisma.seanceCours.findMany({
      where: {
        date: jour,
        coursId: { in: creneaux.map((creneau) => creneau.coursId) },
      },
    });
    const seanceDe = (creneau: (typeof creneaux)[number]) =>
      seances.find(
        (seance) =>
          seance.coursId === creneau.coursId &&
          seance.heureDebut === creneau.heureDebut,
      );
    // Le cours en train de se tenir (ou qui commence dans la demi-heure).
    const courant = creneaux.find(
      (creneau) =>
        maintenant >= minutes(creneau.heureDebut) - AVANCE_MINUTES &&
        maintenant < minutes(creneau.heureFin),
    );
    // Sinon, un cours déjà commencé ce jour dont le départ reste à pointer.
    const enCours =
      courant ??
      [...creneaux]
        .reverse()
        .find(
          (creneau) =>
            maintenant >= minutes(creneau.heureFin) &&
            seanceDe(creneau)?.heureArrivee &&
            seanceDe(creneau)?.heureDepart === creneau.heureFin,
        );
    if (!enCours)
      return {
        verdict: 'AUCUN_COURS',
        employe: identite,
        message: creneaux.length
          ? `Aucun cours en ce moment. Aujourd'hui : ${creneaux.map((creneau) => `${creneau.heureDebut}–${creneau.heureFin} ${creneau.cours.matiere.nom}`).join(', ')}.`
          : "Aucun cours prévu aujourd'hui dans l'emploi du temps.",
      };
    const cours = {
      matiere: enCours.cours.matiere.nom,
      classe: `${enCours.cours.classe.filiere.code} ${enCours.cours.classe.niveau}${enCours.cours.classe.groupe === 'A' ? '' : ` ${enCours.cours.classe.groupe}`}`,
      heureDebut: enCours.heureDebut,
      heureFin: enCours.heureFin,
    };
    const seance = seanceDe(enCours);
    const arrivee = seance?.heureArrivee ?? null;
    if (arrivee && maintenant - minutes(arrivee) < 2)
      return {
        verdict: 'DEJA',
        employe: identite,
        cours,
        message: `Arrivée déjà émargée à ${arrivee}.`,
        heureArrivee: arrivee,
        heureDepart: null,
      };
    // Premier passage : arrivée, départ provisoire à la fin du créneau.
    // Passage suivant : le départ réel (jamais après la fin du créneau).
    const heures = arrivee
      ? {
          heureArrivee: arrivee,
          heureDepart:
            maintenant < minutes(enCours.heureFin) ? heure : enCours.heureFin,
        }
      : { heureArrivee: heure, heureDepart: enCours.heureFin };
    await this.pointage.marquerPresent(
      { date: jour.toISOString(), creneauId: enCours.id, ...heures },
      acteur,
    );
    return {
      verdict: arrivee ? 'DEPART' : 'ARRIVEE',
      employe: identite,
      cours,
      message: arrivee
        ? `Départ émargé à ${heures.heureDepart} (arrivée à ${arrivee}).`
        : `Arrivée émargée à ${heure} pour ${cours.matiere} (${cours.classe}).`,
      heureArrivee: heures.heureArrivee,
      heureDepart: arrivee ? heures.heureDepart : null,
      retardMinutes: Math.max(
        0,
        minutes(heures.heureArrivee) - minutes(enCours.heureDebut),
      ),
    };
  }
}
