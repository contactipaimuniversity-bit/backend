import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Acteur } from '../common/acteur';
import { PrismaService } from '../prisma/prisma.service';

const CONTENU_MAX = 4000;
const texte = (value: unknown) =>
  typeof value === 'string' ? value.trim() : '';

// Suggestions de l'équipe sur un écran : chacun en dépose, l'administrateur les lit.
@Injectable()
export class SuggestionsService {
  constructor(private readonly prisma: PrismaService) {}

  creer(body: Record<string, unknown>, acteur: Acteur) {
    const contenu = texte(body.contenu);
    if (!contenu) throw new BadRequestException('Écrivez votre message.');
    if (contenu.length > CONTENU_MAX)
      throw new BadRequestException(
        `Votre message est trop long (${CONTENU_MAX} lettres au plus).`,
      );
    const page = texte(body.page).slice(0, 300) || '/';
    const ecran = texte(body.ecran).slice(0, 120) || page;
    return this.prisma.suggestion.create({
      data: {
        page,
        ecran,
        contenu,
        auteurId: acteur.id,
        auteurNom: acteur.nom,
      },
      select: { id: true, creeLe: true },
    });
  }

  async liste() {
    const [data, nonLues] = await Promise.all([
      this.prisma.suggestion.findMany({
        orderBy: { creeLe: 'desc' },
        take: 500,
      }),
      this.prisma.suggestion.count({ where: { lueLe: null } }),
    ]);
    return { data, nonLues };
  }

  // Ouvrir une suggestion la marque comme lue (la première lecture est conservée).
  async marquerLue(id: string) {
    const suggestion = await this.prisma.suggestion.findUnique({
      where: { id },
    });
    if (!suggestion) throw new NotFoundException("Ce message n'existe plus.");
    if (suggestion.lueLe) return suggestion;
    return this.prisma.suggestion.update({
      where: { id },
      data: { lueLe: new Date() },
    });
  }
}
