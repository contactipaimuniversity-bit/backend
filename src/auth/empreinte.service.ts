import {
  BadRequestException,
  GoneException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';

// Entrer avec son empreinte ou son visage. L'appareil reconnaît la personne et
// signe une question posée par le serveur ; l'empreinte ne quitte pas l'appareil.

/** La question posée à l'appareil, signée par le serveur et valable 5 minutes. */
type Defi = {
  // « typ » : refusé partout comme jeton de connexion (JwtAuthGuard).
  typ: 'defi-empreinte';
  but: 'activer' | 'entrer';
  sub?: string;
  defi: string;
  le: number;
};

const PAS_RECONNU =
  "L'appareil ne vous a pas reconnu. Réessayez, ou entrez votre mot de passe.";
const PLUS_ACTIVE =
  "L'empreinte ou le visage n'est plus activé sur cet appareil. Entrez votre mot de passe.";

/** L'adresse du site : l'appareil n'accepte de répondre qu'à elle. */
function site() {
  const url = new URL(process.env.FRONTEND_URL ?? 'http://localhost:3001');
  return { origine: url.origin, domaine: url.hostname };
}

@Injectable()
export class EmpreinteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly authService: AuthService,
  ) {}

  private signer(contenu: Omit<Defi, 'typ' | 'le'>) {
    const defi: Defi = { ...contenu, typ: 'defi-empreinte', le: Date.now() };
    return this.jwtService.signAsync(defi, { expiresIn: '5m' });
  }

  private async lire(jeton: unknown, but: Defi['but']) {
    try {
      const defi = await this.jwtService.verifyAsync<Defi>(String(jeton));
      if (defi.typ === 'defi-empreinte' && defi.but === but) return defi;
    } catch {
      /* trop vieux ou illisible : même réponse */
    }
    throw new BadRequestException("C'était trop long. Recommencez.");
  }

  /** Le mot de passe est redemandé : une session laissée ouverte ne suffit pas pour ajouter une empreinte. */
  async preparer(utilisateurId: string, motDePasse: unknown) {
    const utilisateur = await this.prisma.utilisateur.findUnique({
      where: { id: utilisateurId },
    });
    if (!utilisateur)
      throw new UnauthorizedException("Ce compte n'existe plus");
    if (
      typeof motDePasse !== 'string' ||
      !(await bcrypt.compare(motDePasse, utilisateur.motDePasse))
    )
      throw new BadRequestException(
        "Le mot de passe n'est pas le bon : réessayez",
      );
    const options = await generateRegistrationOptions({
      rpName: 'IPAIM',
      rpID: site().domaine,
      userID: new TextEncoder().encode(utilisateur.id),
      userName: utilisateur.email,
      userDisplayName: [utilisateur.prenom, utilisateur.nom]
        .filter(Boolean)
        .join(' '),
      attestationType: 'none',
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'discouraged',
        userVerification: 'required',
      },
    });
    return {
      options,
      jeton: await this.signer({
        but: 'activer',
        sub: utilisateur.id,
        defi: options.challenge,
      }),
    };
  }

  async activer(
    utilisateurId: string,
    dto: {
      jeton?: string;
      reponse?: RegistrationResponseJSON;
      cleDonnees?: string;
    },
  ) {
    const defi = await this.lire(dto.jeton, 'activer');
    if (defi.sub !== utilisateurId || !dto.reponse)
      throw new BadRequestException(PAS_RECONNU);
    const { origine, domaine } = site();
    const resultat = await verifyRegistrationResponse({
      response: dto.reponse,
      expectedChallenge: defi.defi,
      expectedOrigin: origine,
      expectedRPID: domaine,
      requireUserVerification: true,
    }).catch(() => null);
    if (!resultat?.verified) throw new BadRequestException(PAS_RECONNU);
    const { id, publicKey, counter } = resultat.registrationInfo.credential;
    const cleDonnees = /^[A-Za-z0-9+/]{43}=$/.test(dto.cleDonnees ?? '')
      ? dto.cleDonnees
      : null;
    await this.prisma.empreinteConnexion.create({
      data: {
        id,
        utilisateurId,
        clePublique: publicKey,
        compteur: counter,
        cleDonnees,
      },
    });
    return { id };
  }

  async question() {
    const options = await generateAuthenticationOptions({
      rpID: site().domaine,
      userVerification: 'required',
    });
    return {
      options,
      jeton: await this.signer({ but: 'entrer', defi: options.challenge }),
    };
  }

  async entrer(dto: { jeton?: string; reponse?: AuthenticationResponseJSON }) {
    const defi = await this.lire(dto.jeton, 'entrer');
    if (typeof dto.reponse?.id !== 'string')
      throw new UnauthorizedException(PAS_RECONNU);
    const empreinte = await this.prisma.empreinteConnexion.findUnique({
      where: { id: dto.reponse.id },
      include: {
        utilisateur: {
          include: { poste: { select: { id: true, nom: true } } },
        },
      },
    });
    if (!empreinte) throw new GoneException(PLUS_ACTIVE);
    const { origine, domaine } = site();
    const resultat = await verifyAuthenticationResponse({
      response: dto.reponse,
      expectedChallenge: defi.defi,
      expectedOrigin: origine,
      expectedRPID: domaine,
      requireUserVerification: true,
      credential: {
        id: empreinte.id,
        publicKey: new Uint8Array(empreinte.clePublique),
        counter: Number(empreinte.compteur),
      },
    }).catch(() => null);
    if (!resultat?.verified) throw new UnauthorizedException(PAS_RECONNU);
    // Une réponse ne sert qu'une fois : la question doit être plus récente que
    // la dernière entrée faite avec cet appareil.
    const { count } = await this.prisma.empreinteConnexion.updateMany({
      where: {
        id: empreinte.id,
        OR: [
          { derniereUtilisation: null },
          { derniereUtilisation: { lt: new Date(defi.le) } },
        ],
      },
      data: {
        compteur: resultat.authenticationInfo.newCounter,
        derniereUtilisation: new Date(),
      },
    });
    if (!count) throw new UnauthorizedException(PAS_RECONNU);
    return {
      ...(await this.authService.ouvrir(empreinte.utilisateur)),
      cleDonnees: empreinte.cleDonnees,
    };
  }

  /** Les appareils encore activés pour ce compte : le site oublie les autres. */
  lister(utilisateurId: string) {
    return this.prisma.empreinteConnexion.findMany({
      where: { utilisateurId },
      select: { id: true },
    });
  }

  async retirer(utilisateurId: string, id: string) {
    await this.prisma.empreinteConnexion.deleteMany({
      where: { id, utilisateurId },
    });
    return { id };
  }
}
