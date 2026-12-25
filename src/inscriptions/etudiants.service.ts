import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { StructureService } from '../academique/structure.service';
import { type Acteur, peut } from '../common/acteur';
import { arrondir } from '../frais-scolarite/frais-scolarite.rules';
import {
  situationScolarite,
  situationsScolarite,
} from '../frais-scolarite/frais-scolarite.situation';
import { PrismaService } from '../prisma/prisma.service';
import { attribuerMatricules, ceQuiManqueAuMatricule } from './matricules';

type LigneDue = { dateLimite: Date | null; reste: number };

// Ceux qui voient l'argent d'un étudiant : la caisse et les dossiers.
const LECTEURS_ARGENT = [
  'view:payments',
  'view:enrollments',
  'view:certificates',
  'view:tuition-settings',
];

// Ceux qui suivent les demandes de bourse, au guichet comme à la caisse.
const LECTEURS_DEMANDES = [
  'view:scholarships',
  'view:enrollments',
  'view:people',
  'view:payments',
  'view:certificates',
];

const PIECES = {
  select: {
    statut: true,
    montantAttendu: true,
    elementRequis: { select: { categorie: true, nom: true } },
    paiements: { select: { montant: true } },
  },
} as const;

type Piece = Prisma.ElementDossierGetPayload<typeof PIECES>;

// Ce qu'on lit d'une inscription, dans la liste comme sur la fiche.
const champsInscription = (maintenant: Date) =>
  ({
    id: true,
    anneeScolaire: true,
    niveau: true,
    filiere: true,
    filiereId: true,
    statut: true,
    dateInscription: true,
    viaBourse: true,
    demandeBourseId: true,
    filiereRef: {
      select: { nom: true, pole: { select: { id: true, nom: true } } },
    },
    classe: {
      select: {
        id: true,
        niveau: true,
        groupe: true,
        filiere: { select: { code: true } },
      },
    },
    demandeBourse: { select: { typeBourse: { select: { nom: true } } } },
    elementsDossier: PIECES,
    cartes: {
      where: { active: true, valableJusquau: { gt: maintenant } },
      select: { id: true },
      take: 1,
    },
  }) satisfies Prisma.InscriptionSelect;

type InscriptionLue = Prisma.InscriptionGetPayload<{
  select: ReturnType<typeof champsInscription>;
}>;

const COMPTE = {
  select: { activeLe: true, desactiveLe: true, codeExpireLe: true },
} as const;

// L'accès à l'application étudiant : utilisé, code remis et encore valable,
// fermé exprès, ou rien encore.
const accesDe = (
  compte: {
    activeLe: Date | null;
    desactiveLe: Date | null;
    codeExpireLe: Date | null;
  } | null,
  maintenant: Date,
) =>
  !compte
    ? 'AUCUN'
    : compte.desactiveLe
      ? 'FERME'
      : compte.activeLe
        ? 'ACTIF'
        : compte.codeExpireLe && compte.codeExpireLe > maintenant
          ? 'CODE_REMIS'
          : 'AUCUN';

const piecesManquantes = (pieces: Piece[]) =>
  pieces
    .filter(
      (piece) =>
        piece.elementRequis.categorie !== 'FRAIS' &&
        piece.statut !== 'FOURNI' &&
        piece.statut !== 'SUBSTITUE',
    )
    .map((piece) => piece.elementRequis.nom);

// Ce qui reste sur un frais du dossier (dépôt ou inscription) ; en moins, il
// a été payé en trop.
const resteDe = (piece: Piece) =>
  Number(piece.montantAttendu ?? 0) -
  piece.paiements.reduce(
    (paye, paiement) => paye + Number(paiement.montant),
    0,
  );
const fraisDus = (pieces: Piece[]) =>
  arrondir(
    pieces.reduce((total, piece) => total + Math.max(0, resteDe(piece)), 0),
  );
const payeEnTrop = (pieces: Piece[]) =>
  arrondir(
    pieces.reduce((total, piece) => total + Math.max(0, -resteDe(piece)), 0),
  );

/**
 * Les étudiants d'une année, et la fiche de chacun : sa classe, son matricule,
 * ce qu'il doit, ses pièces, sa carte et son code d'accès. Rien n'y est saisi :
 * tout vient des dossiers.
 */
@Injectable()
export class EtudiantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly structure: StructureService,
  ) {}

  private ligne(
    inscription: InscriptionLue,
    scolarite: { lignes: LigneDue[]; resteTotal: number } | null,
    maintenant: Date,
  ) {
    const enRetard = (scolarite?.lignes ?? []).filter(
      (ligne) =>
        ligne.reste > 0 && ligne.dateLimite && ligne.dateLimite < maintenant,
    );
    const du = arrondir(
      enRetard.reduce((total, ligne) => total + ligne.reste, 0),
    );
    const inscriptionDue = fraisDus(inscription.elementsDossier);
    const { classe } = inscription;
    return {
      inscriptionId: inscription.id,
      niveau: inscription.niveau,
      filiere: inscription.filiereRef?.nom ?? inscription.filiere,
      filiereConnue: inscription.filiereId !== null,
      pole: inscription.filiereRef?.pole ?? null,
      classe: classe
        ? { id: classe.id, nom: this.structure.nomClasse(classe) }
        : null,
      statut: inscription.statut,
      dateInscription: inscription.dateInscription,
      bourse:
        inscription.demandeBourse?.typeBourse?.nom ??
        (inscription.viaBourse ? 'Boursier' : null),
      piecesManquantes: piecesManquantes(inscription.elementsDossier),
      carte: inscription.cartes.length > 0,
      // Ce qu'il doit aujourd'hui, et sur toute l'année.
      argent: scolarite
        ? {
            inscription: inscriptionDue,
            scolarite: du,
            aujourdhui: arrondir(inscriptionDue + du),
            annee: arrondir(inscriptionDue + scolarite.resteTotal),
            echeancesEnRetard: enRetard.length,
            enTrop: payeEnTrop(inscription.elementsDossier),
          }
        : null,
    };
  }

  async liste(query: { annee?: string }, acteur: Acteur) {
    // Un étudiant qui vient de solder ses frais reçoit son matricule avant l'affichage.
    await attribuerMatricules(this.prisma);
    const inscrites = await this.prisma.inscription.findMany({
      distinct: ['anneeScolaire'],
      select: { anneeScolaire: true },
      orderBy: { anneeScolaire: 'desc' },
    });
    const annees = inscrites.map((item) => item.anneeScolaire);
    const demandee = query.annee?.trim();
    const courante = (await this.structure.anneeCourante())?.libelle ?? null;
    // Sans précision : l'année en cours, sinon la dernière où l'on a inscrit.
    const annee =
      demandee ||
      (courante && annees.includes(courante) ? courante : annees[0]) ||
      courante;
    if (!annee) return { annee: null, annees: [], etudiants: [] };

    const voitArgent = LECTEURS_ARGENT.some((droit) => peut(acteur, droit));
    const maintenant = new Date();
    const [inscriptions, situations] = await Promise.all([
      this.prisma.inscription.findMany({
        where: { anneeScolaire: annee },
        select: {
          ...champsInscription(maintenant),
          personne: {
            select: {
              id: true,
              nom: true,
              prenom: true,
              sexe: true,
              matricule: true,
              telephone: true,
              tuteurTelephone: true,
              ville: true,
              photoUrl: true,
              compteEtudiant: COMPTE,
            },
          },
        },
        orderBy: [
          { personne: { nom: 'asc' } },
          { personne: { prenom: 'asc' } },
          { id: 'asc' },
        ],
      }),
      voitArgent ? situationsScolarite(this.prisma) : Promise.resolve([]),
    ]);
    const scolarite = new Map(
      situations.map((situation) => [situation.inscriptionId, situation]),
    );
    const sansScolarite = voitArgent ? { lignes: [], resteTotal: 0 } : null;
    return {
      annee,
      annees: annees.includes(annee) ? annees : [annee, ...annees],
      etudiants: inscriptions.map(({ personne, ...inscription }) => ({
        personneId: personne.id,
        nom: personne.nom,
        prenom: personne.prenom,
        sexe: personne.sexe,
        matricule: personne.matricule,
        telephone: personne.telephone,
        tuteurTelephone: personne.tuteurTelephone,
        ville: personne.ville,
        photo: Boolean(personne.photoUrl),
        acces: accesDe(personne.compteEtudiant, maintenant),
        ...this.ligne(
          inscription,
          scolarite.get(inscription.id) ?? sansScolarite,
          maintenant,
        ),
      })),
    };
  }

  // Une fiche s'ouvre par la personne, ou par l'un de ses dossiers.
  private async personneDe(id: string) {
    const [personne, inscription, demande] = await Promise.all([
      this.prisma.personne.findUnique({ where: { id }, select: { id: true } }),
      this.prisma.inscription.findUnique({
        where: { id },
        select: { personneId: true },
      }),
      this.prisma.demandeBourse.findUnique({
        where: { id },
        select: { personneId: true },
      }),
    ]);
    const trouvee =
      personne?.id ?? inscription?.personneId ?? demande?.personneId;
    if (!trouvee)
      throw new NotFoundException(
        "Cette fiche n'existe plus : elle a peut-être été supprimée",
      );
    return trouvee;
  }

  /** Tout ce qu'il faut savoir d'une personne, étudiante ou candidate. */
  async fiche(id: string, acteur: Acteur) {
    const personneId = await this.personneDe(id);
    const siennes = await this.prisma.inscription.findMany({
      where: { personneId },
      select: { id: true, statut: true },
    });
    await attribuerMatricules(
      this.prisma,
      siennes.map((inscription) => inscription.id),
    );
    const voitArgent = LECTEURS_ARGENT.some((droit) => peut(acteur, droit));
    const voitDemandes = LECTEURS_DEMANDES.some((droit) => peut(acteur, droit));
    const maintenant = new Date();
    const [personne, situations] = await Promise.all([
      this.prisma.personne.findUniqueOrThrow({
        where: { id: personneId },
        select: {
          id: true,
          nom: true,
          prenom: true,
          sexe: true,
          matricule: true,
          telephone: true,
          quartier: true,
          ville: true,
          dateNaissance: true,
          lieuNaissance: true,
          tuteurNom: true,
          tuteurPrenom: true,
          tuteurTelephone: true,
          dateEnregistrement: true,
          photoUrl: true,
          modifieLe: true,
          compteEtudiant: COMPTE,
          inscriptions: {
            select: champsInscription(maintenant),
            orderBy: { dateInscription: 'desc' },
          },
          demandesBourse: {
            select: {
              id: true,
              statut: true,
              niveauDemande: true,
              filiereSouhaitee: true,
              filiereSecondaireSouhaitee: true,
              ecoleOrigine: true,
              dateDepot: true,
              dateEntretien: true,
              equipeEntretien: true,
              dateDecision: true,
              typeBourse: {
                select: { id: true, nom: true, tauxReduction: true },
              },
              inscriptions: { select: { id: true } },
              elementsDossier: PIECES,
              _count: { select: { paiements: true } },
            },
            orderBy: { dateDepot: 'desc' },
          },
          prospect: {
            select: {
              id: true,
              statutRelance: true,
              filiereSouhaitee: true,
              intention: true,
              sourceConnaissance: true,
            },
          },
        },
      }),
      voitArgent
        ? Promise.all(
            siennes
              .filter((inscription) => inscription.statut !== 'ABANDONNEE')
              .map((inscription) =>
                situationScolarite(this.prisma, inscription.id),
              ),
          )
        : Promise.resolve([]),
    ]);
    const {
      compteEtudiant,
      inscriptions,
      demandesBourse,
      prospect,
      ...identite
    } = personne;
    const scolariteDe = (inscriptionId: string) => {
      if (!voitArgent) return null;
      const situation = situations.find(
        (item) => item?.inscriptionId === inscriptionId,
      );
      return {
        lignes: situation
          ? [...situation.mensualites, ...situation.annexes]
          : [],
        resteTotal: situation?.resteTotal ?? 0,
      };
    };
    return {
      personne: identite,
      acces: accesDe(compteEtudiant, maintenant),
      inscriptions: inscriptions.map((inscription) => ({
        ...this.ligne(inscription, scolariteDe(inscription.id), maintenant),
        annee: inscription.anneeScolaire,
        viaBourse: inscription.viaBourse,
        demandeBourseId: inscription.demandeBourseId,
        // Pourquoi il n'a pas encore de matricule, quand il n'en a pas.
        manqueMatricule: identite.matricule
          ? []
          : ceQuiManqueAuMatricule({
              ...inscription,
              elementsDossier: inscription.elementsDossier.filter(
                (piece) =>
                  piece.montantAttendu !== null &&
                  piece.elementRequis.categorie === 'FRAIS',
              ),
            }),
      })),
      demandes: voitDemandes
        ? demandesBourse.map(({ elementsDossier, _count, ...demande }) => ({
            ...demande,
            // Les frais dépendent du niveau : une fois de l'argent reçu, il ne change plus.
            niveauFige: _count.paiements > 0,
            inscriptions: demande.inscriptions.map(
              (inscription) => inscription.id,
            ),
            piecesManquantes: piecesManquantes(elementsDossier),
            frais:
              voitArgent || peut(acteur, 'view:scholarships')
                ? fraisDus(elementsDossier)
                : null,
          }))
        : [],
      prospect,
    };
  }
}
