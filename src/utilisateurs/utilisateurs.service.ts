import {
  ConflictException,
  ForbiddenException,
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { CloudinaryService } from '../fichiers/cloudinary.service';
import type { FichierRecu } from '../fichiers/cloudinary.service';
import { CreateUtilisateurDto } from './dto/create-utilisateur.dto';
import { UpdateProfilDto } from './dto/update-profil.dto';
import {
  requiredDeletionReason,
  toTrashSnapshot,
} from '../corbeille/corbeille.utils';
import { isAccessPermission } from '../auth/access-control';
import {
  isRecordNotFound,
  isUniqueConstraintViolation,
} from '../common/prisma-errors';

const ROLES = ['admin', 'employe'] as const;

@Injectable()
export class UtilisateursService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryService,
  ) {}

  async create(createDto: CreateUtilisateurDto) {
    const nom = createDto.nom?.trim();
    const email = createDto.email?.trim().toLowerCase();
    const motDePasse = createDto.motDePasse;
    const prenom = createDto.prenom?.trim() || null;
    const role = createDto.role?.trim().toLowerCase() || 'employe';
    if (!ROLES.includes(role as (typeof ROLES)[number])) {
      throw new BadRequestException(
        'Choisissez entre employé et administrateur',
      );
    }

    if (!nom || !email || !motDePasse) {
      throw new BadRequestException(
        "Écrivez le nom, l'adresse email et le mot de passe",
      );
    }
    this.verifierMotDePasse(motDePasse);

    const poste = createDto.posteId
      ? await this.prisma.poste.findUnique({ where: { id: createDto.posteId } })
      : null;
    if (createDto.posteId && !poste)
      throw new BadRequestException("Ce poste n'existe plus");
    const permissions = this.validPermissions(
      createDto.permissions ?? poste?.permissions ?? [],
    );
    const empreinte = await bcrypt.hash(motDePasse, 12);

    try {
      return await this.prisma.$transaction(async (transaction) => {
        const utilisateur = await transaction.utilisateur.create({
          data: {
            nom,
            prenom,
            email,
            motDePasse: empreinte,
            role,
            posteId: poste?.id,
            permissions,
          },
          select: {
            id: true,
            nom: true,
            prenom: true,
            email: true,
            role: true,
            posteId: true,
            permissions: true,
            photoUrl: true,
            poste: { select: { id: true, nom: true } },
          },
        });
        // Le compte d'un employé se relie tout de suite à sa fiche.
        if (createDto.employeId) {
          const { count } = await transaction.employe.updateMany({
            where: { id: createDto.employeId, utilisateurId: null },
            data: { utilisateurId: utilisateur.id },
          });
          if (!count)
            throw new ConflictException('Cette personne a déjà un compte');
        }
        return utilisateur;
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        throw new ConflictException(
          'Cette adresse email sert déjà à un autre compte',
        );
      }

      throw error;
    }
  }

  private verifierMotDePasse(motDePasse: string) {
    if (motDePasse.length < 8)
      throw new BadRequestException(
        'Le mot de passe doit avoir au moins 8 caractères',
      );
  }

  // Un collègue a oublié son mot de passe : l'administrateur lui en donne un
  // nouveau. Un administrateur, lui, ne change que le sien, dans « Mon compte ».
  async changerMotDePasse(id: string, motDePasse: unknown) {
    if (typeof motDePasse !== 'string' || !motDePasse)
      throw new BadRequestException('Écrivez le nouveau mot de passe');
    this.verifierMotDePasse(motDePasse);
    const utilisateur = await this.prisma.utilisateur.findUnique({
      where: { id },
      select: { role: true },
    });
    if (!utilisateur) throw new NotFoundException("Ce compte n'existe plus");
    if (utilisateur.role === 'admin')
      throw new ForbiddenException(
        'Un administrateur change lui-même son mot de passe, dans « Mon compte »',
      );
    return this.prisma.utilisateur.update({
      where: { id },
      // Les empreintes et visages activés avant ne doivent plus ouvrir ce compte.
      data: {
        motDePasse: await bcrypt.hash(motDePasse, 12),
        empreintes: { deleteMany: {} },
      },
      select: { id: true, nom: true, prenom: true, email: true },
    });
  }

  findAll() {
    return this.prisma.utilisateur.findMany({
      select: {
        id: true,
        nom: true,
        prenom: true,
        email: true,
        role: true,
        posteId: true,
        permissions: true,
        photoUrl: true,
        poste: { select: { id: true, nom: true } },
      },
      orderBy: { nom: 'asc' },
    });
  }

  listPostes() {
    return this.prisma.poste.findMany({
      orderBy: { nom: 'asc' },
      include: { _count: { select: { utilisateurs: true } } },
    });
  }

  async createPoste(nom: string, rawPermissions: string[]) {
    const normalizedNom = nom?.trim();
    if (!normalizedNom)
      throw new BadRequestException('Écrivez le nom du poste');
    try {
      return await this.prisma.poste.create({
        data: {
          nom: normalizedNom,
          permissions: this.validPermissions(rawPermissions),
        },
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException('Un poste porte déjà ce nom');
      throw error;
    }
  }

  /** Un poste que personne n'occupe peut disparaître ; il ne porte rien d'autre. */
  async supprimerPoste(id: string) {
    const poste = await this.prisma.poste.findUnique({
      where: { id },
      include: { _count: { select: { utilisateurs: true } } },
    });
    if (!poste) throw new NotFoundException("Ce poste n'existe plus");
    if (poste._count.utilisateurs)
      throw new ConflictException(
        "Des personnes ont encore ce poste. Donnez-leur d'abord un autre poste.",
      );
    await this.prisma.poste.delete({ where: { id } });
    return { id, nom: poste.nom };
  }

  async updatePoste(id: string, nom: string, rawPermissions: string[]) {
    const normalizedNom = nom?.trim();
    if (!normalizedNom)
      throw new BadRequestException('Écrivez le nom du poste');
    const permissions = this.validPermissions(rawPermissions);
    try {
      return await this.prisma.$transaction(async (transaction) => {
        const avant = await transaction.poste.findUnique({
          where: { id },
          select: { permissions: true },
        });
        if (!avant) throw new NotFoundException("Ce poste n'existe plus");
        const poste = await transaction.poste.update({
          where: { id },
          data: { nom: normalizedNom, permissions },
        });
        // Seul l'écart s'applique aux titulaires : leurs droits individuels restent.
        const ajoutes = permissions.filter(
          (permission) => !avant.permissions.includes(permission),
        );
        const retires = avant.permissions.filter(
          (permission) => !permissions.includes(permission),
        );
        const titulaires = await transaction.utilisateur.findMany({
          where: { posteId: id },
          select: { id: true, permissions: true },
        });
        for (const titulaire of titulaires)
          await transaction.utilisateur.update({
            where: { id: titulaire.id },
            data: {
              permissions: this.validPermissions([
                ...titulaire.permissions.filter(
                  (permission) => !retires.includes(permission),
                ),
                ...ajoutes,
              ]),
            },
          });
        return { ...poste, utilisateursMisAJour: titulaires.length };
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException('Un poste porte déjà ce nom');
      if (isRecordNotFound(error))
        throw new NotFoundException("Ce poste n'existe plus");
      throw error;
    }
  }

  async updateAccess(
    id: string,
    posteId: string | null,
    rawPermissions: string[],
  ) {
    const utilisateur = await this.prisma.utilisateur.findUnique({
      where: { id },
    });
    if (!utilisateur) throw new NotFoundException("Ce compte n'existe plus");
    const poste = posteId
      ? await this.prisma.poste.findUnique({ where: { id: posteId } })
      : null;
    if (posteId && !poste)
      throw new BadRequestException("Ce poste n'existe plus");
    return this.prisma.utilisateur.update({
      where: { id },
      data: {
        posteId: poste?.id ?? null,
        permissions: this.validPermissions(rawPermissions),
      },
      select: {
        id: true,
        nom: true,
        prenom: true,
        email: true,
        role: true,
        posteId: true,
        permissions: true,
        photoUrl: true,
        poste: { select: { id: true, nom: true } },
      },
    });
  }

  private validPermissions(permissions: string[]) {
    if (
      !Array.isArray(permissions) ||
      permissions.some((permission) => !isAccessPermission(permission))
    )
      throw new BadRequestException(
        "Un des droits choisis n'existe plus : actualisez la page",
      );
    const normalized = new Set(permissions);
    for (const permission of normalized) {
      if (permission.startsWith('edit:'))
        normalized.add(`view:${permission.slice(5)}`);
    }
    return [...normalized];
  }

  // ---------- Photo de profil ----------

  private profil(
    id: string,
    data: { photoUrl: string | null; photoPublicId: string | null },
  ) {
    return this.prisma.utilisateur.update({
      where: { id },
      data,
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
  }

  async definirPhoto(id: string, fichier: FichierRecu | undefined) {
    const utilisateur = await this.prisma.utilisateur.findUnique({
      where: { id },
      select: { photoPublicId: true },
    });
    if (!utilisateur) throw new NotFoundException("Ce compte n'existe plus");
    const recu = this.cloudinary.verifier(fichier, 'Photo');
    if (!recu.mimetype.startsWith('image/'))
      throw new BadRequestException('Choisissez une photo (JPG, PNG ou WEBP)');
    const heberge = await this.cloudinary.envoyer(
      recu,
      `ipaim/utilisateurs/${id}`,
    );
    const resultat = await this.profil(id, {
      photoUrl: heberge.url,
      photoPublicId: heberge.publicId,
    });
    if (utilisateur.photoPublicId)
      void this.cloudinary.supprimer(utilisateur.photoPublicId, 'image');
    return resultat;
  }

  async lirePhoto(id: string) {
    const utilisateur = await this.prisma.utilisateur.findUnique({
      where: { id },
      select: { photoUrl: true, photoPublicId: true },
    });
    if (!utilisateur?.photoUrl || !utilisateur.photoPublicId)
      throw new NotFoundException('Aucune photo pour cet utilisateur');
    const format =
      /\.(jpe?g|png|webp)$/i.exec(utilisateur.photoUrl)?.[1] ?? 'jpg';
    return this.cloudinary.telechargerImage(
      utilisateur.photoPublicId,
      format.toLowerCase(),
    );
  }

  async retirerPhoto(id: string) {
    const utilisateur = await this.prisma.utilisateur.findUnique({
      where: { id },
      select: { photoPublicId: true },
    });
    if (!utilisateur) throw new NotFoundException("Ce compte n'existe plus");
    const resultat = await this.profil(id, {
      photoUrl: null,
      photoPublicId: null,
    });
    if (utilisateur.photoPublicId)
      void this.cloudinary.supprimer(utilisateur.photoPublicId, 'image');
    return resultat;
  }

  async updateProfile(id: string, dto: UpdateProfilDto) {
    const current = await this.prisma.utilisateur.findUnique({ where: { id } });
    if (!current) throw new NotFoundException("Ce compte n'existe plus");
    const nom = dto.nom?.trim();
    const prenom = dto.prenom?.trim() || null;
    const email = dto.email?.trim().toLowerCase();
    if (!nom || !email)
      throw new BadRequestException('Écrivez votre nom et votre adresse email');
    if (dto.nouveauMotDePasse !== undefined) {
      if (
        !dto.ancienMotDePasse ||
        !(await bcrypt.compare(dto.ancienMotDePasse, current.motDePasse))
      )
        throw new BadRequestException(
          "Le mot de passe actuel n'est pas le bon : réessayez",
        );
      if (dto.nouveauMotDePasse.length < 8)
        throw new BadRequestException(
          'Le nouveau mot de passe doit avoir au moins 8 caractères',
        );
    }
    try {
      return await this.prisma.utilisateur.update({
        where: { id },
        data: {
          nom,
          prenom,
          email,
          ...(dto.nouveauMotDePasse
            ? {
                motDePasse: await bcrypt.hash(dto.nouveauMotDePasse, 12),
                empreintes: { deleteMany: {} },
              }
            : {}),
        },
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
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException(
          'Cette adresse email sert déjà à un autre compte',
        );
      throw error;
    }
  }

  async remove(id: string, rawReason: string, deletedById: string) {
    const motif = requiredDeletionReason(rawReason);
    if (id === deletedById) {
      throw new BadRequestException(
        'Vous ne pouvez pas supprimer votre propre compte',
      );
    }
    return this.prisma.$transaction(async (transaction) => {
      const utilisateur = await transaction.utilisateur.findUnique({
        where: { id },
        select: {
          id: true,
          nom: true,
          prenom: true,
          email: true,
          role: true,
          motDePasse: true,
          posteId: true,
          permissions: true,
          photoUrl: true,
          photoPublicId: true,
        },
      });
      if (!utilisateur) throw new NotFoundException("Ce compte n'existe plus");
      if (utilisateur.role === 'admin') {
        throw new ForbiddenException(
          'Le compte d’un administrateur ne se supprime pas',
        );
      }
      const employe = await transaction.employe.findUnique({
        where: { utilisateurId: id },
        select: { id: true },
      });
      const author = await transaction.utilisateur.findUnique({
        where: { id: deletedById },
        select: { id: true, nom: true, prenom: true },
      });
      await transaction.elementCorbeille.create({
        data: {
          type: 'UTILISATEUR',
          entiteId: id,
          libelle: `${utilisateur.nom} · ${utilisateur.email}`,
          motif,
          supprimeParId: author?.id ?? deletedById,
          supprimeParNom:
            [author?.prenom, author?.nom].filter(Boolean).join(' ') ||
            'Utilisateur inconnu',
          donnees: toTrashSnapshot({
            ...utilisateur,
            employeId: employe?.id ?? null,
          }),
        },
      });
      await transaction.personne.updateMany({
        where: { creeParId: id },
        data: { creeParId: null },
      });
      await transaction.idempotencyRecord.deleteMany({ where: { userId: id } });
      await transaction.utilisateur.delete({ where: { id } });
      return {
        id,
        nom: utilisateur.nom,
        email: utilisateur.email,
        role: utilisateur.role,
      };
    });
  }
}
