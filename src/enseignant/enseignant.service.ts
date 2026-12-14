import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Acteur } from '../common/acteur';
import { minutes, parseEntier, texteRequis } from '../common/saisie';
import { ScolariteService } from '../academique/scolarite.service';
import { CloudinaryService } from '../fichiers/cloudinary.service';
import { PrismaService } from '../prisma/prisma.service';
import { maintenantLocal } from '../rh/cartes-personnel.service';
import { CAHIER_A_COMPLETER } from '../rh/rh.rules';

type Body = Record<string, unknown>;

// Au-delà de ce délai après le début du cours, un étudiant scanné est en retard.
export const TOLERANCE_RETARD_MINUTES = 15;

const empreinte = (jeton: string) =>
  createHash('sha256').update(jeton).digest('hex');

const nomClasse = (classe: {
  niveau: string;
  groupe: string;
  filiere: { code: string };
}) =>
  `${classe.filiere.code} ${classe.niveau}${classe.groupe === 'A' ? '' : ` ${classe.groupe}`}`;

// L'application des enseignants : leurs cours du jour et l'appel par scan des
// cartes d'étudiant. Tout passe par la fiche employé liée au compte connecté.
@Injectable()
export class EnseignantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scolarite: ScolariteService,
    private readonly cloudinary: CloudinaryService,
  ) {}

  private async enseignant(acteur: Acteur) {
    const employe = await this.prisma.employe.findUnique({
      where: { utilisateurId: acteur.id },
      select: {
        id: true,
        nom: true,
        prenom: true,
        matricule: true,
        categorie: true,
        statut: true,
      },
    });
    if (!employe || !employe.categorie.startsWith('ENSEIGNANT'))
      throw new ForbiddenException(
        "Votre compte n'est pas lié à une fiche d'enseignant : demandez à la RH de le rattacher",
      );
    if (employe.statut !== 'ACTIF')
      throw new ForbiddenException("Votre fiche d'enseignant n'est pas active");
    return employe;
  }

  // Les créneaux du jour de l'enseignant ; les cours communs à plusieurs
  // classes (même regroupement) ne font qu'un seul appel.
  private async creneauxDuJour(employeId: string, jour: Date) {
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
        salle: { select: { nom: true } },
        cours: {
          include: {
            matiere: { select: { nom: true } },
            classe: { include: { filiere: { select: { code: true } } } },
          },
        },
      },
      orderBy: { heureDebut: 'asc' },
    });
    const groupes = new Map<string, typeof creneaux>();
    for (const creneau of creneaux) {
      const cle = creneau.regroupement ?? creneau.id;
      groupes.set(cle, [...(groupes.get(cle) ?? []), creneau]);
    }
    return [...groupes.values()];
  }

  async coursDuJour(acteur: Acteur) {
    const employe = await this.enseignant(acteur);
    const { jour, heure } = maintenantLocal();
    const groupes = await this.creneauxDuJour(employe.id, jour);
    const seances = await this.prisma.seanceCours.findMany({
      where: {
        date: jour,
        coursId: { in: groupes.flat().map((creneau) => creneau.coursId) },
      },
      select: { coursId: true, heureDebut: true, contenu: true },
    });
    return {
      enseignant: employe,
      date: jour,
      heure,
      toleranceRetard: TOLERANCE_RETARD_MINUTES,
      cours: groupes.map((groupe) => {
        const [premier] = groupe;
        const tenues = groupe.map((creneau) =>
          seances.find(
            (seance) =>
              seance.coursId === creneau.coursId &&
              seance.heureDebut === creneau.heureDebut,
          ),
        );
        return {
          creneauId: premier.id,
          heureDebut: premier.heureDebut,
          heureFin: premier.heureFin,
          matiere: premier.cours.matiere.nom,
          classe: groupe
            .map((creneau) => nomClasse(creneau.cours.classe))
            .join(' · '),
          salle: premier.salle?.nom ?? null,
          // Appel déjà fait : cahier de textes rempli pour toutes les classes.
          appelFait: tenues.every(
            (seance) => seance && seance.contenu !== CAHIER_A_COMPLETER,
          ),
        };
      }),
    };
  }

  private async groupeDe(creneauId: string, employeId: string) {
    const creneau = await this.prisma.creneau.findUnique({
      where: { id: creneauId },
      include: { cours: true },
    });
    if (!creneau || creneau.cours.enseignantId !== employeId)
      throw new NotFoundException('Ce cours ne fait pas partie de vos cours');
    const groupe = creneau.regroupement
      ? await this.prisma.creneau.findMany({
          where: { regroupement: creneau.regroupement },
          include: { cours: true },
        })
      : [creneau];
    return { creneau, groupe };
  }

  // La liste d'appel : les étudiants des classes du cours, avec l'empreinte de
  // leur carte en cours (le jeton lui-même ne quitte pas le serveur).
  async liste(creneauId: string, acteur: Acteur) {
    const employe = await this.enseignant(acteur);
    const { creneau, groupe } = await this.groupeDe(creneauId, employe.id);
    const { jour } = maintenantLocal();
    const inscriptions = await this.prisma.inscription.findMany({
      where: {
        classeId: { in: groupe.map((item) => item.cours.classeId) },
        statut: { not: 'ABANDONNEE' },
      },
      include: {
        personne: {
          select: {
            id: true,
            nom: true,
            prenom: true,
            matricule: true,
            photoUrl: true,
          },
        },
        classe: { include: { filiere: { select: { code: true } } } },
        cartes: {
          where: { active: true, valableJusquau: { gte: new Date() } },
          select: { jeton: true },
        },
      },
    });
    const seances = await this.prisma.seanceCours.findMany({
      where: {
        date: jour,
        heureDebut: creneau.heureDebut,
        coursId: { in: groupe.map((item) => item.coursId) },
      },
      include: { absences: true, retards: true },
    });
    const declarees = seances.filter(
      (seance) => seance.contenu !== CAHIER_A_COMPLETER,
    );
    return {
      creneauId: creneau.id,
      heureDebut: creneau.heureDebut,
      heureFin: creneau.heureFin,
      // Appel déjà envoyé : on le montre tel qu'il a été enregistré.
      envoye: declarees.length
        ? {
            contenu: declarees[0].contenu,
            absents: declarees.flatMap((seance) =>
              seance.absences.map((absence) => absence.inscriptionId),
            ),
            retards: declarees.flatMap((seance) =>
              seance.retards.map((retard) => ({
                inscriptionId: retard.inscriptionId,
                minutes: retard.minutes,
              })),
            ),
          }
        : null,
      etudiants: inscriptions
        .map((inscription) => ({
          inscriptionId: inscription.id,
          personneId: inscription.personne.id,
          nom: inscription.personne.nom,
          prenom: inscription.personne.prenom,
          matricule: inscription.personne.matricule,
          photo: Boolean(inscription.personne.photoUrl),
          classe: inscription.classe ? nomClasse(inscription.classe) : '',
          cartes: inscription.cartes.map((carte) => empreinte(carte.jeton)),
        }))
        .sort(
          (first, second) =>
            first.nom.localeCompare(second.nom, 'fr') ||
            first.prenom.localeCompare(second.prenom, 'fr'),
        ),
    };
  }

  // Photo d'un étudiant, seulement s'il suit l'un des cours de l'enseignant.
  async photo(personneId: string, acteur: Acteur) {
    const employe = await this.enseignant(acteur);
    const personne = await this.prisma.personne.findFirst({
      where: {
        id: personneId,
        inscriptions: {
          some: {
            statut: { not: 'ABANDONNEE' },
            classe: { cours: { some: { enseignantId: employe.id } } },
          },
        },
      },
      select: { photoUrl: true, photoPublicId: true },
    });
    if (!personne?.photoUrl || !personne.photoPublicId)
      throw new NotFoundException('Aucune photo pour cet étudiant');
    const format = /\.(jpe?g|png|webp)$/i.exec(personne.photoUrl)?.[1] ?? 'jpg';
    return this.cloudinary.telechargerImage(
      personne.photoPublicId,
      format.toLowerCase(),
    );
  }

  // Envoi de l'appel : une séance par classe du cours, avec le cahier de
  // textes ; les étudiants non pointés sont absents.
  async envoyerAppel(body: Body, acteur: Acteur) {
    const employe = await this.enseignant(acteur);
    const { creneau, groupe } = await this.groupeDe(
      texteRequis(body.creneauId, 'Le cours'),
      employe.id,
    );
    const { jour, heure } = maintenantLocal();
    if (creneau.jour !== jour.getUTCDay())
      throw new BadRequestException("Ce cours n'a pas lieu aujourd'hui");
    if (minutes(heure) < minutes(creneau.heureDebut))
      throw new BadRequestException(
        `Le cours commence à ${creneau.heureDebut} : l'appel s'envoie une fois le cours commencé`,
      );
    const contenu = texteRequis(
      body.contenu,
      'Le contenu de la séance (cahier de textes)',
      5,
      2000,
    );
    const presents = new Set(
      Array.isArray(body.presents)
        ? body.presents.filter((id): id is string => typeof id === 'string')
        : [],
    );
    const retards = new Map<string, number>();
    if (Array.isArray(body.retards))
      for (const item of body.retards as Body[])
        retards.set(
          texteRequis(item?.inscriptionId, "L'étudiant en retard"),
          parseEntier(item?.minutes, 'Les minutes de retard', 1, 240),
        );
    const dureeMinutes = Math.max(
      30,
      minutes(creneau.heureFin) - minutes(creneau.heureDebut),
    );
    const resultats: Array<{
      classeId: string;
      absents: number;
      retards: number;
    }> = [];
    for (const item of groupe) {
      const inscrits = await this.prisma.inscription.findMany({
        where: { classeId: item.cours.classeId, statut: { not: 'ABANDONNEE' } },
        select: { id: true },
      });
      const absents = inscrits.filter(
        (inscription) =>
          !presents.has(inscription.id) && !retards.has(inscription.id),
      );
      const enRetard = inscrits.filter((inscription) =>
        retards.has(inscription.id),
      );
      await this.scolarite.createSeance(
        {
          coursId: item.coursId,
          date: jour.toISOString(),
          heureDebut: item.heureDebut,
          dureeMinutes,
          contenu,
          absents: absents.map((inscription) => ({
            inscriptionId: inscription.id,
          })),
          retards: enRetard.map((inscription) => ({
            inscriptionId: inscription.id,
            minutes: retards.get(inscription.id),
          })),
        },
        acteur,
      );
      resultats.push({
        classeId: item.cours.classeId,
        absents: absents.length,
        retards: enRetard.length,
      });
    }
    return {
      envoye: true,
      absents: resultats.reduce((total, item) => total + item.absents, 0),
      retards: resultats.reduce((total, item) => total + item.retards, 0),
    };
  }
}
