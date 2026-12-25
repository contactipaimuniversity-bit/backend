import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { parseEntier, texteOptionnel, texteRequis } from '../common/saisie';
import { PrismaService } from '../prisma/prisma.service';

type Corps = Record<string, unknown>;

// Les cours en ligne que l'étudiant trouve dans son application : donnés par
// d'autres (Microsoft, Cisco...), choisis par l'école, dans l'ordre qu'elle veut.
@Injectable()
export class FormationsService {
  constructor(private readonly prisma: PrismaService) {}

  /** La même liste pour l'étudiant et pour la gestion. */
  liste() {
    return this.prisma.formationEnLigne.findMany({
      orderBy: [{ ordre: 'asc' }, { creeLe: 'asc' }],
      select: {
        id: true,
        titre: true,
        organisme: true,
        remarque: true,
        lien: true,
      },
    });
  }

  // L'étudiant ouvre cette adresse d'un toucher : rien d'autre qu'une page web.
  // « www.site.org/cours » suffit, le début se complète tout seul.
  private lien(valeur: unknown): string {
    const saisi = texteRequis(valeur, "L'adresse du cours", 1, 500);
    const complet = /^[a-z][a-z\d+.-]*:/i.test(saisi)
      ? saisi
      : `https://${saisi}`;
    const adresse = URL.canParse(complet) ? new URL(complet) : null;
    if (
      !adresse ||
      !['https:', 'http:'].includes(adresse.protocol) ||
      !adresse.hostname.includes('.') ||
      adresse.username
    )
      throw new BadRequestException(
        "Cette adresse n'est pas celle d'une page internet. Ouvrez le cours, puis copiez l'adresse écrite en haut.",
      );
    return adresse.href;
  }

  private async champs(body: Corps, id?: string) {
    const lien = this.lien(body.lien);
    const double = await this.prisma.formationEnLigne.findFirst({
      where: { lien, id: { not: id } },
      select: { titre: true },
    });
    if (double)
      throw new BadRequestException(
        `Ce cours est déjà dans la liste : « ${double.titre} ».`,
      );
    return {
      titre: texteRequis(body.titre, 'Le titre', 1, 90),
      organisme: texteRequis(body.organisme, 'Qui donne le cours', 1, 40),
      remarque: texteOptionnel(body.remarque, 40),
      lien,
    };
  }

  private async existante(id: string) {
    const formation = await this.prisma.formationEnLigne.findUnique({
      where: { id },
    });
    if (!formation)
      throw new NotFoundException("Cette formation n'est plus dans la liste.");
    return formation;
  }

  async creer(body: Corps) {
    const data = await this.champs(body);
    const { _max } = await this.prisma.formationEnLigne.aggregate({
      _max: { ordre: true },
    });
    await this.prisma.formationEnLigne.create({
      data: { ...data, ordre: (_max.ordre ?? 0) + 1 },
    });
    return this.liste();
  }

  async modifier(id: string, body: Corps) {
    const avant = await this.existante(id);
    const data = await this.champs({ ...avant, ...body }, id);
    const place =
      body.place === undefined
        ? null
        : parseEntier(body.place, 'La place', 1, 1000);
    await this.prisma.formationEnLigne.update({ where: { id }, data });
    if (place) await this.ranger(id, place);
    return this.liste();
  }

  /** Met la formation à cette place ; les autres gardent leur ordre. */
  private async ranger(id: string, place: number) {
    const ids = (await this.liste())
      .map((formation) => formation.id)
      .filter((autre) => autre !== id);
    ids.splice(place - 1, 0, id);
    await this.prisma.$transaction(
      ids.map((item, index) =>
        this.prisma.formationEnLigne.update({
          where: { id: item },
          data: { ordre: index + 1 },
        }),
      ),
    );
  }

  async supprimer(id: string) {
    await this.existante(id);
    await this.prisma.formationEnLigne.delete({ where: { id } });
    return this.liste();
  }
}
