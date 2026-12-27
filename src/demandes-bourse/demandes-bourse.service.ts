import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { arrangementDe } from '../frais-scolarite/frais-scolarite.situation';
import { PrismaService } from '../prisma/prisma.service';
import {
  nomUtilisateur,
  numeroRecu,
  parseModePaiement,
  verrouillerDossier,
} from '../paiements/encaissement';
import { CreateDemandeBourseDto } from './dto/create-demande-bourse.dto';
import { SearchDemandesBourseDto } from './dto/search-demandes-bourse.dto';
import { UpdateDecisionDto } from './dto/update-decision.dto';
import { UpdateElementDossierDto } from './dto/update-element-dossier.dto';
import { UpdateEntretienDto } from './dto/update-entretien.dto';
import { UpdateDemandeBourseDto } from './dto/update-demande-bourse.dto';
import {
  requiredDeletionReason,
  toTrashSnapshot,
} from '../corbeille/corbeille.utils';
import { parseDateOrder } from '../common/date-order';
import {
  parRessemblance,
  PERSONNE_CHERCHEE,
  rechercheSouple,
  textesPersonne,
} from '../common/recherche';
import { refuserSuppressionScolarite } from '../common/scolarite-guard';
import { aChoisir, aRemplir, dateFausse } from '../common/champs';
import { texteRequis } from '../common/saisie';

const NIVEAUX = ['PREMIERE_ANNEE', 'DEUXIEME_ANNEE'] as const;
const STATUTS_DEMANDE = [
  'EN_ATTENTE',
  'ENTRETIEN_PROGRAMME',
  'EN_DELIBERATION',
  'ACCEPTEE',
  'REFUSEE',
] as const;
const STATUTS_ELEMENT = ['ATTENDU', 'FOURNI', 'MANQUANT', 'SUBSTITUE'] as const;

type NiveauValue = (typeof NIVEAUX)[number];
type StatutDemandeValue = (typeof STATUTS_DEMANDE)[number];
type Accord = { motif: string; parNom: string; le?: Date };

const raisonDuGratuit = (value: unknown) =>
  texteRequis(value, 'La raison', 1, 500);

// Ce frais n'est plus demandé : la raison et le nom de qui l'a accordé restent,
// avec le prix d'avant pour pouvoir revenir en arrière.
const fraisGratuit = (prix: Prisma.Decimal | number, accord: Accord) => ({
  create: { mode: 'EXONERATION', montantInitial: prix, ...accord },
});

@Injectable()
export class DemandesBourseService {
  constructor(private readonly prisma: PrismaService) {}

  // dateSaisie : heure réelle d'une saisie faite hors ligne (sinon, maintenant).
  async create(
    createDto: CreateDemandeBourseDto,
    creeParId: string,
    dateSaisie?: Date,
    peutRendreGratuit = false,
  ) {
    const nouvellePersonne = createDto.nouvellePersonne;
    if (nouvellePersonne && createDto.personneId) {
      throw new BadRequestException(
        'Choisissez une personne, ou écrivez son nom et son prénom.',
      );
    }
    const personneId = nouvellePersonne
      ? null
      : this.requiredString(createDto.personneId, 'personneId');
    const nomNouvellePersonne = nouvellePersonne
      ? this.requiredString(nouvellePersonne.nom, 'nom')
      : null;
    const prenomNouvellePersonne = nouvellePersonne
      ? this.requiredString(nouvellePersonne.prenom, 'prenom')
      : null;
    const niveauDemande = this.parseValue(
      createDto.niveauDemande,
      NIVEAUX,
      'niveauDemande',
    );
    const filiereSouhaitee = this.requiredString(
      createDto.filiereSouhaitee,
      'filiereSouhaitee',
    );

    if (personneId) {
      const personne = await this.prisma.personne.findUnique({
        where: { id: personneId },
        select: { id: true },
      });
      if (!personne) {
        throw new NotFoundException("Cette personne n'existe plus.");
      }
    }

    return this.prisma.$transaction(async (transaction) => {
      const catalogue = await transaction.elementRequis.findMany({
        where: this.catalogue(niveauDemande),
      });
      const statuses = createDto.preparation?.statuses ?? {};
      const gratuit = this.prepareFraisGratuit(
        createDto.preparation,
        catalogue,
        peutRendreGratuit,
      );
      const accord = gratuit && {
        motif: gratuit.motif,
        parNom: (await nomUtilisateur(transaction, creeParId)) ?? creeParId,
        ...(dateSaisie ? { le: dateSaisie } : {}),
      };
      const dossierElements = catalogue.map((element) => {
        const requestedStatus = statuses[element.id];
        if (
          requestedStatus !== undefined &&
          typeof requestedStatus !== 'string'
        ) {
          throw new BadRequestException(
            'Dites si la pièce est reçue ou manquante.',
          );
        }
        const statut =
          requestedStatus === undefined
            ? 'ATTENDU'
            : this.parseValue(requestedStatus, STATUTS_ELEMENT, 'statut');
        if (statut === 'SUBSTITUE' && !element.elementSubstitutId) {
          throw new BadRequestException(
            `« ${element.nom} » ne peut pas être remplacé par une autre pièce.`,
          );
        }
        return {
          elementRequisId: element.id,
          montantAttendu: element.montantAttendu,
          statut,
          dateFourniture:
            statut === 'FOURNI' || statut === 'SUBSTITUE'
              ? (dateSaisie ?? new Date())
              : null,
          elementSubstitutUtiliseId:
            statut === 'SUBSTITUE' ? element.elementSubstitutId : null,
          ...(accord && element.id === gratuit.elementId
            ? {
                montantAttendu: 0,
                exception: fraisGratuit(gratuit.prix, accord),
              }
            : {}),
        };
      });
      const preparationPayment = this.prepareInitialPayment(
        createDto.preparation,
        catalogue,
      );
      const resolvedPersonneId = nouvellePersonne
        ? (
            await transaction.personne.create({
              data: {
                nom: nomNouvellePersonne!,
                prenom: prenomNouvellePersonne!,
                telephone: this.optionalString(nouvellePersonne.telephone),
                quartier: this.optionalString(nouvellePersonne.quartier),
                ville: this.optionalString(nouvellePersonne.ville),
                dateNaissance: this.optionalDate(
                  nouvellePersonne.dateNaissance,
                  'dateNaissance',
                ),
                lieuNaissance: this.optionalString(
                  nouvellePersonne.lieuNaissance,
                ),
                tuteurNom: this.optionalString(nouvellePersonne.tuteurNom),
                tuteurPrenom: this.optionalString(
                  nouvellePersonne.tuteurPrenom,
                ),
                tuteurTelephone: this.optionalString(
                  nouvellePersonne.tuteurTelephone,
                ),
                sexe: ['M', 'F'].includes(nouvellePersonne.sexe ?? '')
                  ? nouvellePersonne.sexe
                  : null,
                creeParId,
                ...(dateSaisie ? { dateEnregistrement: dateSaisie } : {}),
              },
              select: { id: true },
            })
          ).id
        : personneId!;
      const demande = await transaction.demandeBourse.create({
        data: {
          personneId: resolvedPersonneId,
          niveauDemande,
          filiereSouhaitee,
          filiereSecondaireSouhaitee: this.optionalString(
            createDto.filiereSecondaireSouhaitee,
          ),
          ecoleOrigine: this.optionalString(createDto.ecoleOrigine),
          elementsDossier: {
            create: dossierElements,
          },
          ...(dateSaisie ? { dateDepot: dateSaisie } : {}),
        },
        include: this.detailInclude(),
      });

      if (preparationPayment) {
        const element = demande.elementsDossier.find(
          (item) => item.elementRequisId === preparationPayment.elementId,
        );
        if (!element) {
          throw new BadRequestException("Cette pièce n'est pas demandée.");
        }
        await transaction.paiement.create({
          data: {
            demandeBourseId: demande.id,
            elementDossierId: element.id,
            montant: preparationPayment.montant,
            typePaiement: preparationPayment.typePaiement,
            modePaiement: parseModePaiement(
              createDto.preparation?.modePaiement,
            ),
            saisiParNom: await nomUtilisateur(transaction, creeParId),
            saisiParId: creeParId,
            numeroRecu: await numeroRecu(transaction),
            ...(dateSaisie ? { datePaiement: dateSaisie } : {}),
          },
        });
        return transaction.demandeBourse.findUnique({
          where: { id: demande.id },
          include: this.detailInclude(),
        });
      }
      return demande;
    });
  }

  // Gratuit dès l'enregistrement : ou bien la personne paie, ou bien elle ne paie pas.
  private prepareFraisGratuit(
    preparation: CreateDemandeBourseDto['preparation'],
    catalogue: Array<{ id: string; montantAttendu: Prisma.Decimal | null }>,
    autorise: boolean,
  ) {
    if (preparation?.raisonGratuit === undefined) return null;
    if (!autorise) {
      throw new ForbiddenException(
        "Vous n'avez pas le droit de rendre ces frais gratuits.",
      );
    }
    const motif = raisonDuGratuit(preparation.raisonGratuit);
    if (preparation.montant) {
      throw new BadRequestException(
        'Ces frais sont gratuits : il ne faut pas noter de paiement.',
      );
    }
    const element = catalogue.find((item) => item.id === preparation.elementId);
    if (!element?.montantAttendu || Number(element.montantAttendu) <= 0) {
      throw new BadRequestException("Ce frais n'a pas de prix.");
    }
    return { elementId: element.id, prix: element.montantAttendu, motif };
  }

  private prepareInitialPayment(
    preparation: CreateDemandeBourseDto['preparation'],
    catalogue: Array<{ id: string; montantAttendu: unknown }>,
  ) {
    const rawAmount = preparation?.montant;
    const value =
      rawAmount === undefined || rawAmount === null
        ? ''
        : String(rawAmount).trim().replace(',', '.');
    if (!value) return null;
    if (!/^\d+(\.\d{1,2})?$/.test(value)) {
      throw new BadRequestException(
        'Écrivez le montant en chiffres, par exemple 25000.',
      );
    }
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Le montant doit être plus grand que 0.');
    }
    if (amount > 99_999_999.99) {
      throw new BadRequestException(
        'Ce montant est trop grand : vérifiez les zéros.',
      );
    }
    const elementId = this.requiredString(preparation?.elementId, 'elementId');
    const element = catalogue.find((item) => item.id === elementId);
    if (
      !element ||
      element.montantAttendu === null ||
      element.montantAttendu === undefined
    ) {
      throw new BadRequestException('Choisissez le frais payé.');
    }
    const expectedAmount = Number(element.montantAttendu);
    if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
      throw new BadRequestException("Ce frais n'a pas de prix.");
    }
    if (amount > expectedAmount) {
      throw new BadRequestException(
        "C'est trop : le paiement dépasse le prix de ce frais.",
      );
    }
    const requestedType = preparation?.typePaiement?.trim().toUpperCase();
    // Une demande de bourse ne se règle qu'en frais de dépôt (compte 7061).
    if (requestedType !== 'FRAIS_DEPOT') {
      throw new BadRequestException(
        'Sur une demande de bourse, on paie seulement les frais de dépôt.',
      );
    }
    const typePaiement = 'FRAIS_DEPOT' as const;
    return {
      elementId,
      montant: amount.toFixed(2),
      typePaiement,
    };
  }

  // Les étudiants qui ont obtenu une bourse, inscrits ou non, avec de quoi les joindre.
  async boursiers(rawTypeBourseId?: string, rawInscription?: string) {
    const typeBourseId = this.optionalString(rawTypeBourseId);
    const demandes = await this.prisma.demandeBourse.findMany({
      where: {
        statut: 'ACCEPTEE',
        typeBourseId: typeBourseId ?? { not: null },
      },
      select: {
        id: true,
        niveauDemande: true,
        filiereSouhaitee: true,
        dateDecision: true,
        typeBourse: { select: { nom: true } },
        personne: {
          select: {
            nom: true,
            prenom: true,
            telephone: true,
            matricule: true,
            quartier: true,
            ville: true,
            tuteurTelephone: true,
          },
        },
        // Inscrit = une inscription liée à la demande (« Inscription via une bourse »),
        // même abandonnée : elle figure dans les inscriptions.
        inscriptions: {
          select: {
            id: true,
            statut: true,
            anneeScolaire: true,
            niveau: true,
            filiere: true,
            dateInscription: true,
          },
          orderBy: { dateInscription: 'desc' },
          take: 1,
        },
      },
      orderBy: [{ personne: { nom: 'asc' } }, { personne: { prenom: 'asc' } }],
    });
    const inscrits = rawInscription === 'INSCRITS';
    const nonInscrits = rawInscription === 'NON_INSCRITS';
    return demandes
      .filter(
        (demande) =>
          (!inscrits && !nonInscrits) ||
          demande.inscriptions.length > 0 === inscrits,
      )
      .map(({ inscriptions, typeBourse, ...demande }) => ({
        ...demande,
        typeBourse: typeBourse?.nom ?? '',
        inscription: inscriptions[0] ?? null,
      }));
  }

  async exportEnAttente(rawTypeBourseId?: string) {
    const typeBourseId = this.optionalString(rawTypeBourseId);
    return this.prisma.demandeBourse.findMany({
      where: {
        statut: 'EN_ATTENTE',
        ...(typeBourseId ? { typeBourseId } : {}),
      },
      include: {
        personne: {
          select: {
            nom: true,
            prenom: true,
            telephone: true,
            quartier: true,
            ville: true,
            dateNaissance: true,
            lieuNaissance: true,
            tuteurNom: true,
            tuteurPrenom: true,
            tuteurTelephone: true,
            matricule: true,
            sexe: true,
          },
        },
        typeBourse: { select: { nom: true } },
        elementsDossier: {
          include: {
            elementRequis: { select: { nom: true } },
            elementSubstitutUtilise: { select: { nom: true } },
            paiements: {
              select: {
                montant: true,
                datePaiement: true,
                typePaiement: true,
                modePaiement: true,
                numeroRecu: true,
              },
              orderBy: { datePaiement: 'asc' },
            },
          },
          orderBy: { elementRequis: { nom: 'asc' } },
        },
        paiements: {
          select: {
            montant: true,
            datePaiement: true,
            typePaiement: true,
            modePaiement: true,
            numeroRecu: true,
          },
          orderBy: { datePaiement: 'asc' },
        },
      },
      orderBy: [{ personne: { nom: 'asc' } }, { personne: { prenom: 'asc' } }],
    });
  }

  async findAll(search: SearchDemandesBourseDto) {
    const page = this.parsePagination(search.page, 1);
    const limit = this.parsePagination(search.limit, 20, 100);
    const ordreDate = parseDateOrder(search.ordreDate);
    const query = search.q?.trim();
    const where: {
      statut?: StatutDemandeValue;
      niveauDemande?: NiveauValue;
      typeBourseId?: string;
      id?: { in: string[] };
    } = {};

    if (search.statut) {
      where.statut = this.parseValue(search.statut, STATUTS_DEMANDE, 'statut');
    }
    if (search.niveauDemande) {
      where.niveauDemande = this.parseValue(
        search.niveauDemande,
        NIVEAUX,
        'niveauDemande',
      );
    }

    const typeBourseId = this.optionalString(search.typeBourseId);
    if (typeBourseId) {
      where.typeBourseId = typeBourseId;
    }

    // La personne, la filière ou l'école d'avant, même mal écrites.
    const trouves = query
      ? rechercheSouple(
          (
            await this.prisma.demandeBourse.findMany({
              where,
              select: {
                id: true,
                filiereSouhaitee: true,
                ecoleOrigine: true,
                personne: { select: PERSONNE_CHERCHEE },
              },
              orderBy: { dateDepot: 'desc' },
            })
          ).map((demande) => ({
            id: demande.id,
            textes: [
              ...textesPersonne(demande.personne),
              demande.filiereSouhaitee,
              { ferme: demande.ecoleOrigine },
            ],
          })),
          query,
          { voisins: true },
        )
      : null;
    if (trouves) where.id = { in: trouves };
    const choisies = trouves?.slice((page - 1) * limit, page * limit);

    const [total, lignes] = await this.prisma.$transaction([
      this.prisma.demandeBourse.count({ where }),
      this.prisma.demandeBourse.findMany({
        where: choisies ? { id: { in: choisies } } : where,
        include: {
          personne: true,
          typeBourse: true,
          // Une bourse accordée sans inscription : il reste à inscrire la personne.
          inscriptions: { select: { id: true } },
          elementsDossier: {
            select: {
              statut: true,
              montantAttendu: true,
              paiements: { select: { montant: true } },
              elementRequis: { select: { nom: true, categorie: true } },
            },
          },
        },
        orderBy: [{ dateDepot: ordreDate }, { id: ordreDate }],
        ...(choisies ? {} : { skip: (page - 1) * limit, take: limit }),
      }),
    ]);
    const data = choisies
      ? parRessemblance(lignes, choisies, ({ id }) => id)
      : lignes;

    return {
      data: data.map((demande) => ({
        ...demande,
        elementsManquants: demande.elementsDossier
          .filter(
            (element) =>
              element.elementRequis.categorie !== 'FRAIS' &&
              element.statut !== 'FOURNI' &&
              element.statut !== 'SUBSTITUE',
          )
          .map((element) => element.elementRequis.nom),
        obligationsImpayees: demande.elementsDossier.flatMap((element) => {
          if (element.montantAttendu === null) return [];
          const reste =
            Number(element.montantAttendu) -
            element.paiements.reduce(
              (total, paiement) => total + Number(paiement.montant),
              0,
            );
          return reste > 0
            ? [{ nom: element.elementRequis.nom, reste: this.money(reste) }]
            : [];
        }),
        dossierComplet: demande.elementsDossier.every((element) => {
          const documentComplet =
            element.statut === 'FOURNI' || element.statut === 'SUBSTITUE';
          const reste =
            element.montantAttendu === null
              ? 0
              : Number(element.montantAttendu) -
                element.paiements.reduce(
                  (total, paiement) => total + Number(paiement.montant),
                  0,
                );
          return documentComplet && reste <= 0;
        }),
      })),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  private parsePagination(
    value: string | undefined,
    fallback: number,
    maximum = 1000,
  ): number {
    const parsed = Number(value ?? fallback);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new BadRequestException("Cette page de la liste n'existe pas.");
    }
    return Math.min(parsed, maximum);
  }

  async findOne(id: string) {
    const demande = await this.prisma.demandeBourse.findUnique({
      where: { id },
      include: this.detailInclude(),
    });

    if (!demande) {
      throw new NotFoundException("Cette demande de bourse n'existe plus.");
    }

    return demande;
  }

  async remove(id: string, rawReason: string, deletedById: string) {
    const motif = requiredDeletionReason(rawReason);
    return this.prisma.$transaction(async (transaction) => {
      const demande = await transaction.demandeBourse.findUnique({
        where: { id },
        include: {
          personne: true,
          typeBourse: { include: { echeances: true } },
          inscriptions: {
            include: {
              personne: true,
              lignesScolarite: true,
              exceptionsScolarite: true,
              cartes: true,
              elementsDossier: {
                include: {
                  elementRequis: true,
                  elementSubstitutUtilise: true,
                  paiements: { include: { echeance: true } },
                },
              },
              paiements: { include: { echeance: true } },
            },
          },
          elementsDossier: {
            include: {
              elementRequis: true,
              elementSubstitutUtilise: true,
              exception: true,
              paiements: { include: { echeance: true } },
            },
          },
          paiements: {
            include: {
              echeance: true,
              elementDossier: { include: { elementRequis: true } },
            },
          },
        },
      });
      if (!demande) {
        throw new NotFoundException("Cette demande de bourse n'existe plus.");
      }

      await refuserSuppressionScolarite(transaction, { demandeBourseId: id });
      const inscriptionIds = (
        await transaction.inscription.findMany({
          where: { demandeBourseId: id },
          select: { id: true },
        })
      ).map((inscription) => inscription.id);
      const dossiers = await transaction.elementDossier.findMany({
        where: {
          OR: [
            { demandeBourseId: id },
            { inscriptionId: { in: inscriptionIds } },
          ],
        },
        select: { id: true },
      });
      const elementIds = dossiers.map((element) => element.id);

      const author = await transaction.utilisateur.findUnique({
        where: { id: deletedById },
        select: { id: true, nom: true, prenom: true },
      });
      await transaction.elementCorbeille.create({
        data: {
          type: 'DEMANDE_BOURSE',
          entiteId: id,
          libelle: `${demande.personne.prenom} ${demande.personne.nom} · ${demande.filiereSouhaitee}`,
          motif,
          supprimeParId: author?.id ?? deletedById,
          supprimeParNom:
            [author?.prenom, author?.nom].filter(Boolean).join(' ') ||
            'Utilisateur inconnu',
          donnees: toTrashSnapshot(demande),
        },
      });

      await transaction.paiement.deleteMany({
        where: {
          OR: [
            { demandeBourseId: id },
            { inscriptionId: { in: inscriptionIds } },
            { elementDossierId: { in: elementIds } },
          ],
        },
      });
      await transaction.elementDossier.deleteMany({
        where: {
          OR: [
            { demandeBourseId: id },
            { inscriptionId: { in: inscriptionIds } },
          ],
        },
      });
      await transaction.inscription.deleteMany({
        where: { id: { in: inscriptionIds } },
      });
      await transaction.demandeBourse.delete({ where: { id } });
      return { id };
    });
  }

  // Pièces et frais exigés d'une demande de bourse, selon son niveau.
  private catalogue(niveau: NiveauValue) {
    return {
      contexte: { in: ['BOURSE' as const, 'TOUS' as const] },
      niveauApplicable:
        niveau === 'PREMIERE_ANNEE'
          ? { in: ['PREMIERE_ANNEE' as const, 'TOUS' as const] }
          : {
              in: [
                'DEUXIEME_ANNEE' as const,
                'DEUXIEME_ANNEE_PLUS' as const,
                'TOUS' as const,
              ],
            },
    };
  }

  // Corrige le dossier lui-même : niveau, filières, école d'origine.
  async updateInformations(id: string, updateDto: UpdateDemandeBourseDto) {
    const current = await this.prisma.demandeBourse.findUnique({
      where: { id },
      select: { niveauDemande: true, _count: { select: { paiements: true } } },
    });
    if (!current) {
      throw new NotFoundException("Cette demande de bourse n'existe plus.");
    }
    const data: {
      niveauDemande?: NiveauValue;
      filiereSouhaitee?: string;
      filiereSecondaireSouhaitee?: string | null;
      ecoleOrigine?: string | null;
    } = {};
    if (updateDto.filiereSouhaitee !== undefined) {
      data.filiereSouhaitee = this.requiredString(
        updateDto.filiereSouhaitee,
        'filiereSouhaitee',
      );
    }
    if (updateDto.filiereSecondaireSouhaitee !== undefined) {
      data.filiereSecondaireSouhaitee = this.optionalString(
        updateDto.filiereSecondaireSouhaitee,
      );
    }
    if (updateDto.ecoleOrigine !== undefined) {
      data.ecoleOrigine = this.optionalString(updateDto.ecoleOrigine);
    }
    if (updateDto.niveauDemande !== undefined) {
      const niveau = this.parseValue(
        updateDto.niveauDemande,
        NIVEAUX,
        'niveauDemande',
      );
      if (niveau !== current.niveauDemande) {
        // Les frais dépendent du niveau : une fois de l'argent reçu, on ne les change plus.
        if (current._count.paiements > 0) {
          throw new ConflictException(
            'Des paiements sont déjà notés : le niveau ne peut plus changer.',
          );
        }
        data.niveauDemande = niveau;
      }
    }
    if (Object.keys(data).length === 0) {
      throw new BadRequestException("Rien n'a changé.");
    }

    return this.prisma.$transaction(async (transaction) => {
      await transaction.demandeBourse.update({ where: { id }, data });
      if (data.niveauDemande) {
        // Nouveau niveau, nouvelles pièces : on garde celles qui restent exigées
        // (avec leur statut), on retire les autres et on ajoute les nouvelles.
        const catalogue = await transaction.elementRequis.findMany({
          where: this.catalogue(data.niveauDemande),
        });
        const exiges = new Set(catalogue.map((element) => element.id));
        const existants = await transaction.elementDossier.findMany({
          where: { demandeBourseId: id },
          select: { id: true, elementRequisId: true, exception: true },
        });
        const retires = existants.filter(
          (element) => !exiges.has(element.elementRequisId),
        );
        await transaction.elementDossier.deleteMany({
          where: { id: { in: retires.map((element) => element.id) } },
        });
        const presents = new Set(
          existants.map((element) => element.elementRequisId),
        );
        await transaction.elementDossier.createMany({
          data: catalogue
            .filter((element) => !presents.has(element.id))
            .map((element) => ({
              demandeBourseId: id,
              elementRequisId: element.id,
              montantAttendu: element.montantAttendu,
              statut: 'ATTENDU' as const,
            })),
        });
        // Une personne qui ne payait pas ne paie pas non plus les frais de l'autre niveau.
        const accord = retires.find((element) => element.exception)?.exception;
        if (accord) {
          const { motif, parNom, le } = accord;
          const frais = await transaction.elementDossier.findMany({
            where: {
              demandeBourseId: id,
              elementRequisId: { notIn: [...presents] },
              montantAttendu: { gt: 0 },
            },
            select: { id: true, montantAttendu: true },
          });
          for (const element of frais)
            await transaction.elementDossier.update({
              where: { id: element.id },
              data: {
                montantAttendu: 0,
                exception: fraisGratuit(element.montantAttendu!, {
                  motif,
                  parNom,
                  le,
                }),
              },
            });
        }
      }
      return transaction.demandeBourse.findUniqueOrThrow({
        where: { id },
        include: this.detailInclude(),
      });
    });
  }

  async updateEntretien(id: string, updateDto: UpdateEntretienDto) {
    const current = await this.prisma.demandeBourse.findUnique({
      where: { id },
      select: { statut: true, dateEntretien: true },
    });
    if (!current) {
      throw new NotFoundException("Cette demande de bourse n'existe plus.");
    }
    if (current.statut === 'ACCEPTEE' || current.statut === 'REFUSEE') {
      throw new ConflictException(
        "La réponse est déjà donnée : l'entretien ne peut plus changer après la décision.",
      );
    }
    const data: {
      dateEntretien?: Date | null;
      equipeEntretien?: string | null;
    } = {};

    if (updateDto.dateEntretien !== undefined) {
      data.dateEntretien = this.optionalDate(
        updateDto.dateEntretien,
        'dateEntretien',
      );
    }
    if (updateDto.equipeEntretien !== undefined) {
      data.equipeEntretien = this.optionalString(updateDto.equipeEntretien);
    }

    if (Object.keys(data).length === 0) {
      throw new BadRequestException("Rien n'a changé.");
    }

    const dateEntretien =
      data.dateEntretien !== undefined
        ? data.dateEntretien
        : current.dateEntretien;
    const statut =
      current.statut === 'EN_DELIBERATION'
        ? current.statut
        : dateEntretien
          ? 'ENTRETIEN_PROGRAMME'
          : 'EN_ATTENTE';

    return this.prisma.demandeBourse.update({
      where: { id },
      data: {
        ...data,
        statut,
      },
      include: this.detailInclude(),
    });
  }

  async updateDecision(id: string, updateDto: UpdateDecisionDto) {
    await this.ensureExists(id);
    const statut = this.parseValue(
      updateDto.statut,
      ['EN_DELIBERATION', 'ACCEPTEE', 'REFUSEE'] as const,
      'statut',
    );
    const typeBourseId = this.optionalString(updateDto.typeBourseId);
    if (statut === 'ACCEPTEE' && !typeBourseId) {
      throw new BadRequestException('Choisissez la bourse donnée.');
    }
    if (typeBourseId) {
      const typeBourse = await this.prisma.typeBourse.findUnique({
        where: { id: typeBourseId },
        select: { id: true },
      });
      if (!typeBourse) {
        throw new NotFoundException("Cette bourse n'existe plus.");
      }
    }

    return this.prisma.demandeBourse.update({
      where: { id },
      data: {
        ...(typeBourseId !== null ? { typeBourseId } : {}),
        statut,
        dateDecision:
          statut === 'ACCEPTEE' || statut === 'REFUSEE' ? new Date() : null,
      },
      include: this.detailInclude(),
    });
  }

  async findElements(id: string) {
    await this.ensureExists(id);

    const elements = await this.prisma.elementDossier.findMany({
      where: { demandeBourseId: id },
      include: {
        elementRequis: { include: { elementSubstitut: true } },
        elementSubstitutUtilise: true,
        exception: true,
        paiements: { select: { montant: true } },
      },
      orderBy: { elementRequis: { nom: 'asc' } },
    });
    return elements.map((element) => ({
      ...element,
      exception: arrangementDe(element.exception),
    }));
  }

  async findFinance(id: string) {
    const demande = await this.prisma.demandeBourse.findUnique({
      where: { id },
      select: {
        id: true,
        elementsDossier: {
          include: {
            elementRequis: true,
            exception: true,
            paiements: { orderBy: { datePaiement: 'desc' } },
          },
          orderBy: { elementRequis: { nom: 'asc' } },
        },
        paiements: {
          where: { elementDossierId: null, echeanceId: null },
          include: { echeance: true },
          orderBy: { datePaiement: 'desc' },
        },
      },
    });
    if (!demande) {
      throw new NotFoundException("Cette demande de bourse n'existe plus.");
    }
    const obligations = demande.elementsDossier.map((element) => {
      const montantAttendu = Number(element.montantAttendu ?? 0);
      const montantPaye = element.paiements.reduce(
        (total, paiement) => total + Number(paiement.montant),
        0,
      );
      return {
        id: element.id,
        nom: element.elementRequis.nom,
        categorie: element.elementRequis.categorie,
        statut: element.statut,
        montantAttendu: this.money(montantAttendu),
        montantPaye: this.money(montantPaye),
        resteAPayer: this.money(Math.max(0, montantAttendu - montantPaye)),
        exception: arrangementDe(element.exception),
        paiements: element.paiements,
      };
    });
    const paiementsNonAffectes = demande.paiements;
    const montantPayeNonAffecte = paiementsNonAffectes.reduce(
      (total, paiement) => total + Number(paiement.montant),
      0,
    );
    return {
      demandeId: id,
      obligations,
      paiementsNonAffectes,
      montantPayeNonAffecte: this.money(montantPayeNonAffecte),
      totalAttendu: this.money(
        obligations.reduce(
          (total, item) => total + Number(item.montantAttendu),
          0,
        ),
      ),
      totalPaye: this.money(
        obligations.reduce(
          (total, item) => total + Number(item.montantPaye),
          0,
        ) + montantPayeNonAffecte,
      ),
    };
  }

  // On ne demande plus ces frais à la personne. Ce qu'elle a déjà payé reste
  // payé : c'est le reste qui devient gratuit.
  async rendreGratuit(
    id: string,
    body: { elementDossierId?: unknown; motif?: unknown },
    auteur: string,
  ) {
    const elementDossierId = texteRequis(body.elementDossierId, 'Le frais');
    const motif = raisonDuGratuit(body.motif);
    await this.prisma.$transaction(async (transaction) => {
      // Un paiement et un accord donnés en même temps passent l'un après l'autre.
      await verrouillerDossier(transaction, id);
      const frais = await transaction.elementDossier.findFirst({
        where: { id: elementDossierId, demandeBourseId: id },
        include: { exception: true, paiements: { select: { montant: true } } },
      });
      if (!frais?.montantAttendu) {
        throw new NotFoundException(
          "Ce frais n'existe plus. Rouvrez la fiche de la personne.",
        );
      }
      const paye = frais.paiements.reduce(
        (total, paiement) => total + Number(paiement.montant),
        0,
      );
      if (paye >= Number(frais.montantAttendu)) {
        throw new ConflictException(
          frais.exception
            ? 'Ces frais sont déjà gratuits.'
            : 'Ces frais sont déjà payés.',
        );
      }
      const accord = { motif, parNom: auteur, le: new Date() };
      await transaction.elementDossier.update({
        where: { id: frais.id },
        data: {
          montantAttendu: this.money(paye),
          // Un paiement annulé a pu laisser un reste sur des frais déjà offerts :
          // leur prix d'avant ne change pas.
          exception: frais.exception
            ? { update: accord }
            : fraisGratuit(frais.montantAttendu, accord),
        },
      });
    });
    return this.findFinance(id);
  }

  // Les frais sont de nouveau à payer, au prix d'avant.
  async retirerGratuit(id: string, exceptionId: string) {
    await this.prisma.$transaction(async (transaction) => {
      await verrouillerDossier(transaction, id);
      const exception = await transaction.exceptionScolarite.findFirst({
        where: { id: exceptionId, elementDossier: { demandeBourseId: id } },
      });
      if (!exception?.elementDossierId) {
        throw new NotFoundException('Ces frais sont déjà de nouveau à payer.');
      }
      await transaction.exceptionScolarite.delete({
        where: { id: exception.id },
      });
      await transaction.elementDossier.update({
        where: { id: exception.elementDossierId },
        data: { montantAttendu: exception.montantInitial },
      });
    });
    return this.findFinance(id);
  }

  async updateElement(
    demandeId: string,
    elementRequisId: string,
    updateDto: UpdateElementDossierDto,
  ) {
    const statut = this.parseValue(updateDto.statut, STATUTS_ELEMENT, 'statut');
    const element = await this.prisma.elementDossier.findFirst({
      where: { demandeBourseId: demandeId, elementRequisId },
      include: { elementRequis: true },
    });

    if (!element) {
      throw new NotFoundException("Cette pièce n'existe plus.");
    }

    let elementSubstitutUtiliseId: string | null = null;
    if (statut === 'SUBSTITUE') {
      const substituteId = this.requiredString(
        updateDto.elementSubstitutUtiliseId,
        'elementSubstitutUtiliseId',
      );
      if (element.elementRequis.elementSubstitutId !== substituteId) {
        throw new BadRequestException(
          'Cette pièce ne peut pas être remplacée par celle-là.',
        );
      }
      elementSubstitutUtiliseId = substituteId;
    }

    return this.prisma.elementDossier.update({
      where: { id: element.id },
      data: {
        statut,
        dateFourniture:
          statut === 'FOURNI' || statut === 'SUBSTITUE' ? new Date() : null,
        elementSubstitutUtiliseId,
      },
      include: {
        elementRequis: { include: { elementSubstitut: true } },
        elementSubstitutUtilise: true,
      },
    });
  }

  private detailInclude() {
    return {
      personne: true,
      typeBourse: true,
      inscriptions: {
        select: { id: true, filiere: true, anneeScolaire: true },
        orderBy: { dateInscription: 'desc' as const },
      },
      elementsDossier: {
        include: {
          elementRequis: { include: { elementSubstitut: true } },
          elementSubstitutUtilise: true,
        },
        orderBy: { elementRequis: { nom: 'asc' as const } },
      },
      paiements: {
        include: { echeance: true },
        orderBy: { datePaiement: 'desc' as const },
      },
    } as const;
  }

  private async ensureExists(id: string): Promise<void> {
    const exists = await this.prisma.demandeBourse.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!exists) {
      throw new NotFoundException("Cette demande de bourse n'existe plus.");
    }
  }

  private parseValue<const T extends readonly string[]>(
    value: string | undefined,
    allowed: T,
    field: string,
  ): T[number] {
    const normalized = value?.trim().toUpperCase();
    if (!normalized || !allowed.includes(normalized)) {
      throw aChoisir(field);
    }
    return normalized;
  }

  private requiredString(value: string | undefined, field: string): string {
    const normalized = value?.trim();
    if (!normalized) {
      throw aRemplir(field);
    }
    return normalized;
  }

  private optionalString(value: string | null | undefined): string | null {
    if (value === null || value === undefined) {
      return null;
    }
    const normalized = value.trim();
    return normalized || null;
  }

  private money(value: number): string {
    return (Math.round((value + Number.EPSILON) * 100) / 100).toFixed(2);
  }

  private optionalDate(
    value: string | null | undefined,
    field: string,
  ): Date | null {
    if (value === null || value === undefined || value.trim() === '') {
      return null;
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw dateFausse(field);
    }
    return date;
  }
}
