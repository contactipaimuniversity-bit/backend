/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';

// Les frais d'une demande de bourse rendus gratuits : qui peut le faire, ce que
// cela change partout, et comment revenir en arrière.
// Lancement : npm run test:frais-gratuits (crée puis supprime une base jetable).
const databaseUrl = process.env.E2E_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

type Body = Record<string, any>;

// Le frais déjà au catalogue d'une base neuve : 10 000 F, pour tous les niveaux.
const DEPOT = 'Frais de depot de dossier';

suite('Frais de candidature gratuits (e2e)', () => {
  let app: INestApplication<App>;
  const tokens: Record<string, string> = {};
  const motif = 'Enfant du personnel';
  let numero = 0;
  let frais = '';

  const appel =
    (user: string) =>
    (
      methode: 'get' | 'post' | 'patch' | 'delete',
      path: string,
      body: Body = {},
      entetes: Record<string, string> = {},
    ) => {
      const test = request(app.getHttpServer())
        [methode](path)
        .set('Authorization', `Bearer ${tokens[user]}`)
        .set(entetes);
      return methode === 'get' ? test : test.send(body);
    };
  // Accueil : enregistre et encaisse. Secrétaire : accorde aussi les faveurs.
  const accueil = appel('accueil');
  const secretaire = appel('secretaire');
  const admin = appel('admin');

  const saisie = (preparation?: Body): Body => ({
    nouvellePersonne: { nom: `Candidat${++numero}`, prenom: 'Essai' },
    niveauDemande: 'PREMIERE_ANNEE',
    filiereSouhaitee: 'Informatique',
    ...(preparation ? { preparation } : {}),
  });
  const candidat = async () =>
    (await accueil('post', '/demandes-bourse', saisie()).expect(201))
      .body as Body;
  const finance = async (id: string) =>
    (await accueil('get', `/demandes-bourse/${id}/finance`).expect(200))
      .body as Body;
  const ligne = (corps: Body): Body =>
    corps.obligations.find((item: Body) => item.nom === DEPOT);
  const rendreGratuit = (
    id: string,
    elementDossierId: string,
    raison = motif,
  ) =>
    secretaire('post', `/demandes-bourse/${id}/exceptions`, {
      elementDossierId,
      motif: raison,
    });
  const encaisser = (id: string, elementDossierId: string, montant: number) =>
    accueil('post', '/paiements', {
      demandeBourseId: id,
      elementDossierId,
      montant,
      typePaiement: 'FRAIS_DEPOT',
    });
  const pieceRequise = async (corps: Body) =>
    (
      await admin('post', '/elements-requis', {
        categorie: 'FRAIS',
        contexte: 'BOURSE',
        ...corps,
      }).expect(201)
    ).body.id as string;
  const restaurer = async (type: string, entiteId: string) => {
    const { body } = await admin('get', '/corbeille').expect(200);
    const element = (body.data ?? body).find(
      (item: Body) => item.type === type && item.entiteId === entiteId,
    );
    await admin('post', `/corbeille/${element.id}/restaurer`).expect(201);
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.JWT_SECRET = 'e2e-secret';
    process.env.BACKUP_AUTO = 'false';
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { JwtService } = require('@nestjs/jwt');
    const { AppModule } = require('../src/app.module');
    const { PrismaService } = require('../src/prisma/prisma.service');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    const droits = (...zones: string[]) =>
      zones.flatMap((zone) => [`view:${zone}`, `edit:${zone}`]);
    const comptes: Record<string, { role?: string; permissions: string[] }> = {
      accueil: { permissions: droits('scholarships', 'payments') },
      secretaire: {
        permissions: droits('scholarships', 'payments', 'tuition-adjustments'),
      },
      admin: { role: 'admin', permissions: [] },
    };
    for (const [nom, { role = 'employe', permissions }] of Object.entries(
      comptes,
    )) {
      const compte = await app.get(PrismaService).utilisateur.create({
        data: {
          nom,
          email: `${nom}@e2e.test`,
          motDePasse: 'x',
          role,
          permissions,
        },
      });
      tokens[nom] = await app
        .get(JwtService)
        .signAsync({ sub: compte.id, nom });
    }
    const { body: catalogue } = await admin('get', '/elements-requis').expect(
      200,
    );
    frais = catalogue.find((item: Body) => item.nom === DEPOT).id;
  });

  afterAll(() => app?.close());

  it('rend les frais gratuits avec une raison, puis les remet à payer', async () => {
    const { id } = await candidat();
    const { id: element } = ligne(await finance(id));
    const route = `/demandes-bourse/${id}/exceptions`;

    // L'accueil n'a pas ce droit ; sans raison, rien ne se fait.
    await accueil('post', route, { elementDossierId: element, motif }).expect(
      403,
    );
    const sansRaison = await rendreGratuit(id, element, '  ').expect(400);
    expect(sansRaison.body.message).toBe('À remplir : la raison');

    const { body } = await rendreGratuit(id, element).expect(201);
    expect(ligne(body)).toMatchObject({
      montantAttendu: '0.00',
      montantPaye: '0.00',
      resteAPayer: '0.00',
      exception: { montantInitial: 10000, motif, parNom: 'secretaire' },
    });
    // Le téléphone et la tablette lisent les pièces : l'accord y est aussi.
    const pieces = await accueil(
      'get',
      `/demandes-bourse/${id}/elements`,
    ).expect(200);
    expect(
      pieces.body.find((item: Body) => item.id === element).exception,
    ).toMatchObject({ motif, montantInitial: 10000 });

    // Plus rien à payer dans la liste, et la caisse le dit clairement.
    const dossier = async (): Promise<Body> =>
      (
        await accueil('get', '/demandes-bourse?limit=100').expect(200)
      ).body.data.find((item: Body) => item.id === id);
    const liste = async () => (await dossier()).obligationsImpayees;
    expect(await liste()).toEqual([]);
    // Des frais se paient : ce n'est pas une pièce à apporter.
    expect((await dossier()).elementsManquants).not.toContain(DEPOT);
    const refus = await encaisser(id, element, 10000).expect(400);
    expect(refus.body.message).toMatch(/gratuit pour cette personne/);
    await rendreGratuit(id, element).expect(409);

    // Retour en arrière : même droit, même prix qu'avant.
    const accord = `${route}/${ligne(body).exception.id}`;
    await accueil('delete', accord).expect(403);
    const apres = await secretaire('delete', accord).expect(200);
    expect(ligne(apres.body)).toMatchObject({
      montantAttendu: '10000.00',
      resteAPayer: '10000.00',
      exception: null,
    });
    expect(await liste()).toHaveLength(1);
    await secretaire('delete', accord).expect(404);

    // Une fois tout payé, il n'y a plus rien à offrir.
    await encaisser(id, element, 10000).expect(201);
    const paye = await rendreGratuit(id, element).expect(409);
    expect(paye.body.message).toBe('Ces frais sont déjà payés.');
  });

  it('offre seulement le reste quand une partie est déjà payée', async () => {
    const { id } = await candidat();
    const { id: element } = ligne(await finance(id));
    const { body: recu } = await encaisser(id, element, 4000).expect(201);
    const { body } = await rendreGratuit(id, element).expect(201);
    expect(ligne(body)).toMatchObject({
      montantAttendu: '4000.00',
      montantPaye: '4000.00',
      resteAPayer: '0.00',
      exception: { montantInitial: 10000 },
    });

    // Le paiement était une erreur : ce qui redevient dû peut être offert aussi.
    await admin('post', `/paiements/${recu.id}/annulation`, {
      motif: 'Erreur de personne',
    }).expect(201);
    expect(ligne(await finance(id)).resteAPayer).toBe('4000.00');
    const tout = await rendreGratuit(id, element, 'Accord donné').expect(201);
    expect(ligne(tout.body)).toMatchObject({
      montantAttendu: '0.00',
      resteAPayer: '0.00',
      exception: { montantInitial: 10000, motif: 'Accord donné' },
    });
    const { body: apres } = await secretaire(
      'delete',
      `/demandes-bourse/${id}/exceptions/${ligne(tout.body).exception.id}`,
    ).expect(200);
    expect(ligne(apres).montantAttendu).toBe('10000.00');
  });

  it("enregistre une demande déjà gratuite, à l'heure où elle a été saisie", async () => {
    const preparation = { elementId: frais, raisonGratuit: motif };
    const refusee = saisie(preparation);
    await accueil('post', '/demandes-bourse', refusee).expect(403);
    const trouvees = await accueil(
      'get',
      `/demandes-bourse?q=${refusee.nouvellePersonne.nom}`,
    ).expect(200);
    expect(
      trouvees.body.data.filter(
        (item: Body) => item.personne.nom === refusee.nouvellePersonne.nom,
      ),
    ).toEqual([]);

    await secretaire(
      'post',
      '/demandes-bourse',
      saisie({ ...preparation, raisonGratuit: ' ' }),
    ).expect(400);
    // Payer ou ne pas payer : pas les deux.
    await secretaire(
      'post',
      '/demandes-bourse',
      saisie({ ...preparation, montant: 10000, typePaiement: 'FRAIS_DEPOT' }),
    ).expect(400);

    // Saisie sans internet il y a une heure, envoyée maintenant.
    const le = new Date(Date.now() - 3_600_000).toISOString();
    const { body } = await secretaire(
      'post',
      '/demandes-bourse',
      saisie(preparation),
      { 'X-Saisie-Le': le },
    ).expect(201);
    expect(ligne(await finance(body.id))).toMatchObject({
      montantAttendu: '0.00',
      exception: { montantInitial: 10000, motif, parNom: 'secretaire', le },
    });
  });

  it('garde les frais gratuits quand le niveau change', async () => {
    const premiere = await pieceRequise({
      nom: 'Frais de première année',
      niveauApplicable: 'PREMIERE_ANNEE',
      montantAttendu: 5000,
    });
    const deuxieme = await pieceRequise({
      nom: 'Frais de deuxième année',
      niveauApplicable: 'DEUXIEME_ANNEE',
      montantAttendu: 7000,
    });
    const { id } = await candidat();
    const lignes = async (): Promise<Record<string, Body>> =>
      Object.fromEntries(
        (await finance(id)).obligations.map((item: Body) => [item.nom, item]),
      );
    const avant = await lignes();
    await rendreGratuit(id, avant['Frais de première année'].id).expect(201);
    await secretaire('patch', `/demandes-bourse/${id}/informations`, {
      niveauDemande: 'DEUXIEME_ANNEE',
    }).expect(200);
    const apres = await lignes();
    expect(apres['Frais de première année']).toBeUndefined();
    expect(apres['Frais de deuxième année']).toMatchObject({
      montantAttendu: '0.00',
      exception: { montantInitial: 7000, motif, parNom: 'secretaire' },
    });
    // Celui-là n'avait pas été offert : il reste à payer.
    expect(apres[DEPOT]).toMatchObject({
      resteAPayer: '10000.00',
      exception: null,
    });
    for (const element of [premiere, deuxieme])
      await admin('delete', `/elements-requis/${element}`, {
        motif: 'Fin de cet essai',
      }).expect(200);
  });

  it('retrouve les frais gratuits en sortant un dossier de la corbeille', async () => {
    const { id, personneId } = await candidat();
    await rendreGratuit(id, ligne(await finance(id)).id).expect(201);
    const suppression = { motif: 'Essai de suppression' };
    const attendu = {
      montantAttendu: '0.00',
      exception: { montantInitial: 10000, motif, parNom: 'secretaire' },
    };

    await admin('delete', `/demandes-bourse/${id}`, suppression).expect(200);
    await restaurer('DEMANDE_BOURSE', id);
    expect(ligne(await finance(id))).toMatchObject(attendu);

    await admin('delete', `/personnes/${personneId}`, suppression).expect(200);
    await restaurer('PERSONNE', personneId);
    expect(ligne(await finance(id))).toMatchObject(attendu);

    await admin('delete', `/elements-requis/${frais}`, suppression).expect(200);
    expect((await finance(id)).obligations).toEqual([]);
    await restaurer('ELEMENT_REQUIS', frais);
    expect(ligne(await finance(id))).toMatchObject(attendu);
  });

  it("le montre dans l'historique et dans l'assistant", async () => {
    const { id, personne } = await candidat();
    const { body } = await rendreGratuit(
      id,
      ligne(await finance(id)).id,
    ).expect(201);
    const reponse = async (question: string) =>
      JSON.stringify(
        (await admin('get', `/assistant/questions/${question}/reponse`)).body,
      );
    expect(await reponse('exceptions-scolarite')).toContain(personne.nom);
    expect(await reponse('demandes-sans-frais-depot')).not.toContain(
      `${personne.nom} `,
    );
    await secretaire(
      'delete',
      `/demandes-bourse/${id}/exceptions/${ligne(body).exception.id}`,
    ).expect(200);
    expect(await reponse('demandes-sans-frais-depot')).toContain(
      `${personne.nom} `,
    );

    const { body: historique } = await admin(
      'get',
      '/audit/flux?limit=100',
    ).expect(200);
    const texte = JSON.stringify(historique);
    expect(texte).toContain('Frais de dépôt rendus gratuits');
    expect(texte).toContain('Frais de dépôt de nouveau à payer');
    expect(texte).toContain(motif);
  });
});
