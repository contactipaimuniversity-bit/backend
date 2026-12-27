import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto } from './dto/login.dto';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async login(loginDto: LoginDto) {
    const email = loginDto.email?.trim().toLowerCase();
    const motDePasse = loginDto.motDePasse;

    if (!email || !motDePasse) {
      throw new UnauthorizedException(
        "L'adresse email ou le mot de passe n'est pas bon",
      );
    }

    const utilisateur = await this.prisma.utilisateur.findUnique({
      where: { email },
      include: { poste: { select: { id: true, nom: true } } },
    });

    if (
      !utilisateur ||
      !(await bcrypt.compare(motDePasse, utilisateur.motDePasse))
    ) {
      throw new UnauthorizedException(
        "L'adresse email ou le mot de passe n'est pas bon",
      );
    }

    return this.ouvrir(utilisateur);
  }

  /** Ouvre la connexion de quelqu'un déjà reconnu (mot de passe, empreinte ou visage). */
  async ouvrir(
    utilisateur: Prisma.UtilisateurGetPayload<{
      include: { poste: { select: { id: true; nom: true } } };
    }>,
  ) {
    const payload = {
      sub: utilisateur.id,
      email: utilisateur.email,
      nom: utilisateur.nom,
      prenom: utilisateur.prenom,
      role: utilisateur.role,
      posteId: utilisateur.posteId,
      poste: utilisateur.poste
        ? { id: utilisateur.poste.id, nom: utilisateur.poste.nom }
        : null,
      permissions: utilisateur.permissions,
    };

    return {
      access_token: await this.jwtService.signAsync(payload),
      utilisateur: {
        id: utilisateur.id,
        nom: utilisateur.nom,
        prenom: utilisateur.prenom,
        email: utilisateur.email,
        role: utilisateur.role,
        posteId: utilisateur.posteId,
        poste: utilisateur.poste,
        permissions: utilisateur.permissions,
        photoUrl: utilisateur.photoUrl,
      },
    };
  }

  async profil(id: string) {
    const utilisateur = await this.prisma.utilisateur.findUnique({
      where: { id },
      select: {
        id: true,
        nom: true,
        prenom: true,
        email: true,
        role: true,
        posteId: true,
        poste: { select: { id: true, nom: true } },
        permissions: true,
        photoUrl: true,
      },
    });
    if (!utilisateur)
      throw new UnauthorizedException("Ce compte n'existe plus");
    return utilisateur;
  }
}
