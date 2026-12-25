import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCandidaturePersonnelDto } from './dto/create-candidature-personnel.dto';
import { SearchCandidaturesPersonnelDto } from './dto/search-candidatures-personnel.dto';
import { UpdateCandidaturePersonnelDto } from './dto/update-candidature-personnel.dto';
import { UpdateElementPersonnelDto } from './dto/update-element-personnel.dto';
import { parseDateOrder } from '../common/date-order';
import { rechercheSouple } from '../common/recherche';
import { aChoisir, aRemplir } from '../common/champs';

const STATUTS = [
  'DEPOSE',
  'ENTRETIEN_PROGRAMME',
  'ENTRETIEN_REALISE',
  'RETENU',
  'REFUSE',
] as const;
const ELEMENT_STATUTS = ['ATTENDU', 'FOURNI', 'MANQUANT'] as const;
type Statut = (typeof STATUTS)[number];

@Injectable()
export class CandidaturesPersonnelService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateCandidaturePersonnelDto, dateSaisie?: Date) {
    const nom = this.required(dto.nom, 'nom');
    const prenom = this.required(dto.prenom, 'prenom');
    const diplome = this.required(dto.diplome, 'diplome');
    const fonction = this.required(dto.fonction, 'fonction');
    const dateNaissance = this.date(dto.dateNaissance);
    const elements = (dto.elements ?? []).map((item) =>
      this.required(item, 'element'),
    );
    return this.prisma.candidaturePersonnel.create({
      data: {
        nom,
        prenom,
        diplome,
        fonction,
        quartier: this.optional(dto.quartier),
        dateNaissance,
        elementsDossier: {
          create: elements.map((nomElement) => ({ nom: nomElement })),
        },
        ...(dateSaisie ? { dateDepot: dateSaisie } : {}),
      },
      include: { elementsDossier: true },
    });
  }

  async findAll(search: SearchCandidaturesPersonnelDto) {
    const page = this.pagination(search.page, 1);
    const limit = this.pagination(search.limit, 20, 100);
    const ordreDate = parseDateOrder(search.ordreDate);
    const query = this.optional(search.q);
    const where: { statut?: Statut; id?: { in: string[] } } = {};
    if (search.statut)
      where.statut = this.parse(search.statut, STATUTS, 'statut');
    if (query) {
      // Le candidat, le poste, le diplôme ou le quartier, même mal écrits.
      where.id = {
        in: rechercheSouple(
          (
            await this.prisma.candidaturePersonnel.findMany({
              select: {
                id: true,
                nom: true,
                prenom: true,
                fonction: true,
                diplome: true,
                quartier: true,
              },
            })
          ).map(({ id, nom, prenom, ...champs }) => ({
            id,
            textes: [`${prenom} ${nom}`, ...Object.values(champs)],
          })),
          query,
        ),
      };
    }
    const [total, data] = await this.prisma.$transaction([
      this.prisma.candidaturePersonnel.count({ where }),
      this.prisma.candidaturePersonnel.findMany({
        where,
        include: { elementsDossier: true },
        orderBy: [{ dateDepot: ordreDate }, { id: ordreDate }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async update(id: string, dto: UpdateCandidaturePersonnelDto) {
    await this.exists(id);
    const statut = dto.statut
      ? this.parse(dto.statut, STATUTS, 'statut')
      : undefined;
    const dateEntretien =
      dto.dateEntretien === undefined
        ? undefined
        : this.date(dto.dateEntretien);
    const dateNaissance =
      dto.dateNaissance === undefined
        ? undefined
        : this.date(dto.dateNaissance);
    return this.prisma.candidaturePersonnel.update({
      where: { id },
      data: {
        nom: dto.nom === undefined ? undefined : this.required(dto.nom, 'nom'),
        prenom:
          dto.prenom === undefined
            ? undefined
            : this.required(dto.prenom, 'prenom'),
        diplome:
          dto.diplome === undefined
            ? undefined
            : this.required(dto.diplome, 'diplome'),
        fonction:
          dto.fonction === undefined
            ? undefined
            : this.required(dto.fonction, 'fonction'),
        quartier:
          dto.quartier === undefined ? undefined : this.optional(dto.quartier),
        dateNaissance,
        statut,
        dateEntretien,
        equipeEntretien:
          dto.equipeEntretien === undefined
            ? undefined
            : this.optional(dto.equipeEntretien),
        remarques:
          dto.remarques === undefined
            ? undefined
            : this.optional(dto.remarques),
      },
      include: { elementsDossier: true },
    });
  }

  async updateElement(
    id: string,
    elementId: string,
    dto: UpdateElementPersonnelDto,
  ) {
    await this.exists(id);
    const statut = this.parse(dto.statut, ELEMENT_STATUTS, 'statut');
    const element = await this.prisma.elementPersonnel.findFirst({
      where: { id: elementId, candidaturePersonnelId: id },
    });
    if (!element) throw new NotFoundException("Cette pièce n'existe plus");
    return this.prisma.elementPersonnel.update({
      where: { id: elementId },
      data: { statut, dateFourniture: statut === 'FOURNI' ? new Date() : null },
    });
  }

  private async exists(id: string) {
    const item = await this.prisma.candidaturePersonnel.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!item) throw new NotFoundException("Cette candidature n'existe plus");
  }

  private required(value: string | undefined, field: string) {
    const normalized = value?.trim();
    if (!normalized) throw aRemplir(field);
    return normalized;
  }

  private optional(value: string | null | undefined) {
    if (value === null || value === undefined) return null;
    const normalized = value.trim();
    return normalized || null;
  }

  private date(value: string | null | undefined) {
    if (!value) return null;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime()))
      throw new BadRequestException(
        "La date n'est pas bonne : choisissez-la de nouveau",
      );
    return parsed;
  }

  private pagination(
    value: string | undefined,
    fallback: number,
    maximum = 1000,
  ) {
    const parsed = Number(value ?? fallback);
    if (!Number.isInteger(parsed) || parsed < 1)
      throw new BadRequestException("Cette page de la liste n'existe pas");
    return Math.min(parsed, maximum);
  }

  private parse<const T extends readonly string[]>(
    value: string,
    values: T,
    field: string,
  ): T[number] {
    const normalized = value.trim().toUpperCase();
    if (!values.includes(normalized)) throw aChoisir(field);
    return normalized;
  }
}
