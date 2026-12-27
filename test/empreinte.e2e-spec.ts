/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import bcrypt from 'bcryptjs';
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';

// Entrer avec son empreinte ou son visage : un faux lecteur, de vraies signatures.
// Lancement : npm run test:empreinte (crée puis supprime une base jetable).
const databaseUrl = process.env.E2E_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

const SITE = 'http://localhost:3001';
const b64 = (value: Buffer) => value.toString('base64url');
const sha = (value: Buffer | string) =>
  createHash('sha256').update(value).digest();

/** Un appareil avec lecteur d'empreinte (ou de visage). */
class FauxAppareil {
  private readonly cles = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  private readonly id = randomBytes(32);
  private compteur = 0;

  private client(type: string, challenge: string, origin: string) {
    return Buffer.from(JSON.stringify({ type, challenge, origin }));
  }

  private entete(drapeaux: number) {
    const fin = Buffer.alloc(5);
    fin[0] = drapeaux;
    fin.writeUInt32BE(++this.compteur, 1);
    return Buffer.concat([sha('localhost'), fin]);
  }

  creer(options: { challenge: string }) {
    const jwk = this.cles.publicKey.export({ format: 'jwk' });
    // Clé publique ES256 au format COSE (CBOR).
    const cose = Buffer.concat([
      Buffer.from('a5010203262001215820', 'hex'),
      Buffer.from(jwk.x!, 'base64url'),
      Buffer.from('225820', 'hex'),
      Buffer.from(jwk.y!, 'base64url'),
    ]);
    const donnees = Buffer.concat([
      this.entete(0x45),
      Buffer.alloc(16),
      Buffer.from([0, 32]),
      this.id,
      cose,
    ]);
    const attestation = Buffer.concat([
      Buffer.from(
        'a363666d74646e6f6e656761747453746d74a068617574684461746158',
        'hex',
      ),
      Buffer.from([donnees.length]),
      donnees,
    ]);
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(
          this.client('webauthn.create', options.challenge, SITE),
        ),
        attestationObject: b64(attestation),
      },
    };
  }

  repondre(
    options: { challenge: string },
    { origine = SITE, reconnu = true } = {},
  ) {
    const client = this.client('webauthn.get', options.challenge, origine);
    const donnees = this.entete(reconnu ? 0x05 : 0x01);
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(client),
        authenticatorData: b64(donnees),
        signature: b64(
          sign(
            'sha256',
            Buffer.concat([donnees, sha(client)]),
            this.cles.privateKey,
          ),
        ),
      },
    };
  }
}

suite('Entrer avec son empreinte ou son visage (e2e)', () => {
  let app: INestApplication<App>;
  let jeton = '';
  const cleDonnees = randomBytes(32).toString('base64');
  const compte = {
    email: 'essai@example.test',
    motDePasse: 'mot-de-passe-essai',
  };
  const appareil = new FauxAppareil();

  const post = (path: string, body: object = {}, token = '') => {
    const test = request(app.getHttpServer()).post(path);
    if (token) test.set('Authorization', `Bearer ${token}`);
    return test.send(body);
  };
  const activer = async (cible: FauxAppareil) => {
    const { body } = await post(
      '/auth/empreinte/preparer',
      { motDePasse: compte.motDePasse },
      jeton,
    ).expect(201);
    return post(
      '/auth/empreinte',
      { jeton: body.jeton, reponse: cible.creer(body.options), cleDonnees },
      jeton,
    );
  };
  const question = async () =>
    (await post('/auth/empreinte/question').expect(201)).body;

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.JWT_SECRET = 'e2e-secret';
    process.env.BACKUP_AUTO = 'false';
    process.env.FRONTEND_URL = SITE;
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { AppModule } = require('../src/app.module');
    const { PrismaService } = require('../src/prisma/prisma.service');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    await app.get(PrismaService).utilisateur.create({
      data: {
        nom: 'Essai',
        email: compte.email,
        role: 'agent',
        motDePasse: await bcrypt.hash(compte.motDePasse, 4),
      },
    });
    jeton = (await post('/auth/login', compte).expect(201)).body.access_token;
  });

  afterAll(() => app?.close());

  it("n'active rien sans être connecté, ni avec un mauvais mot de passe", async () => {
    await post('/auth/empreinte/preparer', {
      motDePasse: compte.motDePasse,
    }).expect(401);
    await post(
      '/auth/empreinte/preparer',
      { motDePasse: 'autre' },
      jeton,
    ).expect(400);
  });

  it("refuse un appareil qui n'a rien activé", async () => {
    const q = await question();
    await post('/auth/empreinte/entrer', {
      jeton: q.jeton,
      reponse: appareil.repondre(q.options),
    }).expect(410);
  });

  it("active l'appareil puis ouvre le même compte, avec les mêmes droits", async () => {
    expect((await activer(appareil)).status).toBe(201);
    const q = await question();
    const { body } = await post('/auth/empreinte/entrer', {
      jeton: q.jeton,
      reponse: appareil.repondre(q.options),
    }).expect(201);
    expect(body.utilisateur.email).toBe(compte.email);
    expect(body.cleDonnees).toBe(cleDonnees);
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${body.access_token}`)
      .expect(200);
  });

  it('ne laisse pas une réponse servir deux fois', async () => {
    const q = await question();
    const envoi = { jeton: q.jeton, reponse: appareil.repondre(q.options) };
    await post('/auth/empreinte/entrer', envoi).expect(201);
    await post('/auth/empreinte/entrer', envoi).expect(401);
  });

  it('refuse un autre appareil, un autre site, et une personne non reconnue', async () => {
    const voleur = new FauxAppareil();
    let q = await question();
    const faux = {
      ...voleur.repondre(q.options),
      id: appareil.repondre(q.options).id,
    };
    await post('/auth/empreinte/entrer', {
      jeton: q.jeton,
      reponse: { ...faux, rawId: faux.id },
    }).expect(401);
    q = await question();
    await post('/auth/empreinte/entrer', {
      jeton: q.jeton,
      reponse: appareil.repondre(q.options, {
        origine: 'https://faux-site.test',
      }),
    }).expect(401);
    q = await question();
    await post('/auth/empreinte/entrer', {
      jeton: q.jeton,
      reponse: appareil.repondre(q.options, { reconnu: false }),
    }).expect(401);
  });

  it("la question posée à l'appareil n'ouvre pas le logiciel", async () => {
    const q = await question();
    await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${q.jeton}`)
      .expect(401);
    await post(
      '/auth/empreinte',
      { jeton: q.jeton, reponse: new FauxAppareil().creer(q.options) },
      jeton,
    ).expect(400);
  });

  it("retire l'appareil quand on le demande", async () => {
    const autre = new FauxAppareil();
    const { id } = (await activer(autre)).body;
    await request(app.getHttpServer())
      .delete(`/auth/empreinte/${id}`)
      .set('Authorization', `Bearer ${jeton}`)
      .expect(200);
    const q = await question();
    await post('/auth/empreinte/entrer', {
      jeton: q.jeton,
      reponse: autre.repondre(q.options),
    }).expect(410);
  });

  it('retire tous les appareils quand le mot de passe change', async () => {
    await request(app.getHttpServer())
      .patch('/utilisateurs/me')
      .set('Authorization', `Bearer ${jeton}`)
      .send({
        nom: 'Essai',
        email: compte.email,
        ancienMotDePasse: compte.motDePasse,
        nouveauMotDePasse: 'nouveau-mot-de-passe',
      })
      .expect(200);
    const q = await question();
    await post('/auth/empreinte/entrer', {
      jeton: q.jeton,
      reponse: appareil.repondre(q.options),
    }).expect(410);
  });

  it('garde les entrées au journal, sans la clé ni les jetons', async () => {
    const { PrismaService } = require('../src/prisma/prisma.service'); // eslint-disable-line @typescript-eslint/no-require-imports
    const lignes = await app.get(PrismaService).journalActivite.findMany({
      where: { chemin: { startsWith: '/auth/empreinte' } },
    });
    expect(
      lignes.some(
        (l: { action: string; utilisateurNom: string }) =>
          l.action === 'Connexion' && l.utilisateurNom === 'Essai',
      ),
    ).toBe(true);
    expect(JSON.stringify(lignes)).not.toContain(cleDonnees);
    expect(JSON.stringify(lignes)).not.toContain(compte.motDePasse);
  });
});
