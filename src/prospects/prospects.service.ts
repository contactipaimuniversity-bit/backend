import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateProspectDto } from './dto/create-prospect.dto';
import { CreateProspectRelanceDto } from './dto/create-prospect-relance.dto';
import { CreateThemeDto } from './dto/create-theme.dto';
import { SearchProspectsDto } from './dto/search-prospects.dto';
import { UpdateProspectDto } from './dto/update-prospect.dto';
import { parseDateOrder } from '../common/date-order';
import {
  parRessemblance,
  PERSONNE_CHERCHEE,
  rechercheSouple,
  textesPersonne,
} from '../common/recherche';
import { Personne } from '../../generated/prisma/client';
import { aChoisir, aRemplir, dateFausse } from '../common/champs';

const STATUTS_RELANCE = [
  'A_RELANCER',
  'RELANCE',
  'CONVERTI',
  'ABANDONNE',
] as const;

type StatutRelanceValue = (typeof STATUTS_RELANCE)[number];

@Injectable()
export class ProspectsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    createDto: CreateProspectDto,
    creeParId: string,
    dateSaisie?: Date,
  ) {
    const statutRelance = this.parseStatut(
      createDto.statutRelance || 'A_RELANCER',
    );
    const telephone = this.optionalString(createDto.telephone);
    const nom = this.optionalString(createDto.nom);
    const prenom = this.optionalString(createDto.prenom);

    const prospect = await this.prisma.$transaction(async (transaction) => {
      let personne: Personne | null;

      if (createDto.personneId) {
        personne = await transaction.personne.findUnique({
          where: { id: createDto.personneId },
        });

        if (!personne) {
          throw new NotFoundException("Cette personne n'existe plus");
        }
      } else {
        if (!nom || !prenom) {
          throw new BadRequestException('Écrivez le nom et le prénom');
        }

        personne = telephone
          ? await transaction.personne.findFirst({
              where: { telephone },
            })
          : await transaction.personne.findFirst({
              where: {
                nom: { equals: nom, mode: 'insensitive' },
                prenom: { equals: prenom, mode: 'insensitive' },
              },
            });

        if (!personne) {
          personne = await transaction.personne.create({
            data: {
              nom,
              prenom,
              telephone,
              quartier: this.optionalString(createDto.quartier),
              dateNaissance: this.optionalDate(
                createDto.dateNaissance,
                'dateNaissance',
              ),
              lieuNaissance: this.optionalString(createDto.lieuNaissance),
              tuteurNom: this.optionalString(createDto.tuteurNom),
              tuteurPrenom: this.optionalString(createDto.tuteurPrenom),
              tuteurTelephone: this.optionalString(createDto.tuteurTelephone),
              creePar: { connect: { id: creeParId } },
              ...(dateSaisie ? { dateEnregistrement: dateSaisie } : {}),
            },
          });
        }
      }

      const existingProspect = await transaction.prospect.findUnique({
        where: { personneId: personne.id },
      });

      if (existingProspect) {
        throw new ConflictException(
          'Cette personne est déjà dans la liste des personnes intéressées',
        );
      }

      return transaction.prospect.create({
        data: {
          personneId: personne.id,
          filiereSouhaitee: this.optionalString(createDto.filiereSouhaitee),
          intention: this.optionalString(createDto.intention),
          sourceConnaissance: this.optionalString(createDto.sourceConnaissance),
          statutRelance,
        },
        include: {
          personne: true,
          themes: true,
        },
      });
    });

    return prospect;
  }

  async findAll(search: SearchProspectsDto) {
    const page = this.parsePagination(search.page, 1);
    const limit = this.parsePagination(search.limit, 20, 100);
    const query = this.optionalString(search.q);
    const ordreDate = parseDateOrder(search.ordreDate);
    const where: {
      statutRelance?: StatutRelanceValue;
      id?: { in: string[] };
    } = {};

    if (search.statutRelance) {
      where.statutRelance = this.parseStatut(search.statutRelance);
    }
    // La personne, la filière ou ce qu'elle a dit, même mal écrits.
    const trouves = query
      ? rechercheSouple(
          (
            await this.prisma.prospect.findMany({
              where,
              select: {
                id: true,
                filiereSouhaitee: true,
                intention: true,
                personne: { select: PERSONNE_CHERCHEE },
              },
            })
          ).map((prospect) => ({
            id: prospect.id,
            textes: [
              ...textesPersonne(prospect.personne),
              prospect.filiereSouhaitee,
              { ferme: prospect.intention },
            ],
          })),
          query,
          { voisins: true },
        )
      : null;
    if (trouves) where.id = { in: trouves };
    const choisies = trouves?.slice((page - 1) * limit, page * limit);

    const [total, lignes] = await this.prisma.$transaction([
      this.prisma.prospect.count({ where }),
      this.prisma.prospect.findMany({
        where: choisies ? { id: { in: choisies } } : where,
        include: {
          personne: true,
          themes: true,
          relances: {
            orderBy: [{ date: 'desc' }, { id: 'desc' }],
            take: 1,
          },
        },
        orderBy: [
          { personne: { dateEnregistrement: ordreDate } },
          { id: ordreDate },
        ],
        ...(choisies ? {} : { skip: (page - 1) * limit, take: limit }),
      }),
    ]);

    return {
      data: choisies
        ? parRessemblance(lignes, choisies, ({ id }) => id)
        : lignes,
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
      throw new BadRequestException("Cette page de la liste n'existe pas");
    }
    return Math.min(parsed, maximum);
  }

  findToRelance() {
    return this.prisma.prospect.findMany({
      where: { statutRelance: 'A_RELANCER' },
      include: {
        personne: true,
        themes: true,
        relances: {
          orderBy: [{ date: 'desc' }, { id: 'desc' }],
          take: 1,
        },
      },
      orderBy: [{ personne: { dateEnregistrement: 'desc' } }, { id: 'desc' }],
    });
  }

  async findOne(id: string) {
    const prospect = await this.prisma.prospect.findUnique({
      where: { id },
      include: {
        personne: true,
        themes: { orderBy: { date: 'asc' } },
        relances: { orderBy: [{ date: 'desc' }, { id: 'desc' }] },
      },
    });

    if (!prospect) {
      throw new NotFoundException("Cette personne n'est plus dans la liste");
    }

    return prospect;
  }

  async findRelances(id: string) {
    await this.ensureExists(id);

    return this.prisma.prospectRelance.findMany({
      where: { prospectId: id },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
    });
  }

  async createRelance(
    id: string,
    createDto: CreateProspectRelanceDto,
    utilisateurId: string,
    dateSaisie?: Date,
  ) {
    const commentaire = this.requiredString(
      createDto.commentaire,
      'commentaire',
    );
    if (commentaire.length > 3000) {
      throw new BadRequestException("C'est trop long : 3 000 lettres au plus");
    }

    const intention = this.optionalString(createDto.intention);
    const dateProchaineRelance = this.optionalDate(
      createDto.dateProchaineRelance,
      'dateProchaineRelance',
    );

    return this.prisma.$transaction(async (transaction) => {
      const prospect = await transaction.prospect.findUnique({
        where: { id },
        select: { id: true, statutRelance: true },
      });
      if (!prospect) {
        throw new NotFoundException("Cette personne n'est plus dans la liste");
      }

      const utilisateur = await transaction.utilisateur.findUnique({
        where: { id: utilisateurId },
        select: { id: true, nom: true, prenom: true },
      });
      const statutRelance = createDto.statutRelance
        ? this.parseStatut(createDto.statutRelance)
        : prospect.statutRelance;
      const utilisateurNom =
        [utilisateur?.prenom, utilisateur?.nom].filter(Boolean).join(' ') ||
        utilisateurId;

      const relance = await transaction.prospectRelance.create({
        data: {
          prospectId: id,
          utilisateurId: utilisateur?.id ?? null,
          utilisateurNom,
          commentaire,
          intention,
          statutRelance,
          dateProchaineRelance,
          ...(dateSaisie ? { date: dateSaisie } : {}),
        },
      });

      await transaction.prospect.update({
        where: { id },
        data: {
          statutRelance,
          // Une relance sans intention ne doit pas effacer celle du prospect.
          ...(createDto.intention !== undefined ? { intention } : {}),
        },
      });

      return relance;
    });
  }

  async update(id: string, updateDto: UpdateProspectDto) {
    const data: {
      filiereSouhaitee?: string | null;
      intention?: string | null;
      sourceConnaissance?: string | null;
      statutRelance?: StatutRelanceValue;
    } = {};
    const personneData: Record<string, unknown> = {};

    if (updateDto.filiereSouhaitee !== undefined) {
      data.filiereSouhaitee = this.optionalString(updateDto.filiereSouhaitee);
    }
    if (updateDto.intention !== undefined) {
      data.intention = this.optionalString(updateDto.intention);
    }
    if (updateDto.sourceConnaissance !== undefined) {
      data.sourceConnaissance = this.optionalString(
        updateDto.sourceConnaissance,
      );
    }
    if (updateDto.statutRelance !== undefined) {
      data.statutRelance = this.parseStatut(updateDto.statutRelance);
    }
    if (updateDto.nom !== undefined) {
      personneData.nom = this.requiredString(updateDto.nom, 'nom');
    }
    if (updateDto.prenom !== undefined) {
      personneData.prenom = this.requiredString(updateDto.prenom, 'prenom');
    }
    if (updateDto.telephone !== undefined) {
      personneData.telephone = this.optionalString(updateDto.telephone);
    }
    if (updateDto.quartier !== undefined) {
      personneData.quartier = this.optionalString(updateDto.quartier);
    }
    if (updateDto.dateNaissance !== undefined) {
      personneData.dateNaissance = this.optionalDate(
        updateDto.dateNaissance,
        'dateNaissance',
      );
    }
    if (updateDto.lieuNaissance !== undefined) {
      personneData.lieuNaissance = this.optionalString(updateDto.lieuNaissance);
    }
    if (updateDto.tuteurNom !== undefined) {
      personneData.tuteurNom = this.optionalString(updateDto.tuteurNom);
    }
    if (updateDto.tuteurPrenom !== undefined) {
      personneData.tuteurPrenom = this.optionalString(updateDto.tuteurPrenom);
    }
    if (updateDto.tuteurTelephone !== undefined) {
      personneData.tuteurTelephone = this.optionalString(
        updateDto.tuteurTelephone,
      );
    }

    if (
      Object.keys(data).length === 0 &&
      Object.keys(personneData).length === 0
    ) {
      throw new BadRequestException("Rien n'a changé");
    }

    return this.prisma.$transaction(async (transaction) => {
      const prospect = await transaction.prospect.findUnique({
        where: { id },
        select: { id: true, personneId: true },
      });
      if (!prospect) {
        throw new NotFoundException("Cette personne n'est plus dans la liste");
      }
      if (Object.keys(personneData).length > 0) {
        await transaction.personne.update({
          where: { id: prospect.personneId },
          data: personneData,
        });
      }
      if (Object.keys(data).length > 0) {
        await transaction.prospect.update({ where: { id }, data });
      }
      return transaction.prospect.findUnique({
        where: { id },
        include: { personne: true, themes: true },
      });
    });
  }

  async addTheme(id: string, createDto: CreateThemeDto) {
    await this.ensureExists(id);
    const theme = this.requiredString(createDto.theme, 'theme');

    return this.prisma.themeDiscussion.create({
      data: {
        prospectId: id,
        theme,
      },
    });
  }

  async findThemes(id: string) {
    await this.ensureExists(id);

    return this.prisma.themeDiscussion.findMany({
      where: { prospectId: id },
      orderBy: { date: 'asc' },
    });
  }

  private async ensureExists(id: string): Promise<void> {
    const exists = await this.prisma.prospect.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!exists) {
      throw new NotFoundException("Cette personne n'est plus dans la liste");
    }
  }

  private parseStatut(value: string): StatutRelanceValue {
    const normalized = value.trim().toUpperCase();

    if (!STATUTS_RELANCE.includes(normalized as StatutRelanceValue)) {
      throw aChoisir('statutRelance');
    }

    return normalized as StatutRelanceValue;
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
