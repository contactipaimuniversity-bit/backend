/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';

// Circuit complet d'une dépense sur une base dédiée. Le test ne tourne que si
// E2E_DATABASE_URL désigne une base vide et migrée : il y écrit des données.
// Lancement : npm run test:depenses (crée puis supprime une base jetable).
const databaseUrl = process.env.E2E_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

type Body = Record<string, any>;

suite('Circuit de dépense (e2e)', () => {
  let app: INestApplication<App>;
  const tokens: Record<string, string> = {};
  const pdf = Buffer.from('%PDF-1.4 test');

  const api = (user: string) => {
    const server = app.getHttpServer();
    const auth = (test: request.Test) =>
      test.set('Authorization', `Bearer ${tokens[user]}`);
    return {
      get: (path: string) => auth(request(server).get(path)),
      post: (path: string, body?: Body) =>
        auth(request(server).post(path)).send(body ?? {}),
      patch: (path: string, body: Body) =>
        auth(request(server).patch(path)).send(body),
      put: (path: string, body: Body) =>
        auth(request(server).put(path)).send(body),
      upload: (path: string, fields: Record<string, string>, file = true) => {
        let test = auth(request(server).post(path));
        for (const [key, value] of Object.entries(fields))
          test = test.field(key, value);
        return file
          ? test.attach('fichier', pdf, {
              filename: 'piece.pdf',
              contentType: 'application/pdf',
            })
          : test;
      },
    };
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.JWT_SECRET = 'e2e-secret';
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { JwtService } = require('@nestjs/jwt');
    const { AppModule } = require('../src/app.module');
    const { CloudinaryService } = require('../src/fichiers/cloudinary.service');
    const { PrismaService } = require('../src/prisma/prisma.service');
    /* eslint-enable @typescript-eslint/no-require-imports */

    let uploads = 0;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CloudinaryService)
      .useValue({
        verifier: (file: unknown, label: string) => {
          if (!file) throw new Error(`${label} manquant`);
          return file;
        },
        envoyer: () =>
          Promise.resolve({
            url: `https://example.test/${++uploads}.pdf`,
            publicId: `test/${uploads}`,
            typeRessource: 'image',
            taille: pdf.length,
            nom: 'piece.pdf',
          }),
        supprimer: () => Promise.resolve(),
      })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();

    const prisma = app.get(PrismaService);
    const jwt = app.get(JwtService);
    const users: Record<string, string[]> = {
      demandeur: ['view:expenses', 'edit:expenses'],
      autreDemandeur: ['view:expenses', 'edit:expenses'],
      // Possède les deux niveaux : sert à vérifier qu'il ne peut pas enchaîner.
      valideur1: [
        'view:expense-approval',
        'edit:expense-approval',
        'view:expense-final-approval',
        'edit:expense-final-approval',
        'view:expense-payment',
        'edit:expense-payment',
      ],
      valideur2: ['view:expense-final-approval', 'edit:expense-final-approval'],
      comptable: ['view:expense-payment', 'edit:expense-payment'],
      gestionnaire: ['view:finance-settings', 'edit:finance-settings'],
      // La responsable des finances : elle accepte, elle paie et tient les comptes.
      finances: [
        'view:expenses',
        'edit:expenses',
        'view:expense-approval',
        'edit:expense-approval',
        'view:expense-payment',
        'edit:expense-payment',
        'view:accounting',
        'edit:accounting',
      ],
      // Demande et valide : ne doit jamais se voir proposer ses propres demandes.
      chefService: [
        'view:expenses',
        'edit:expenses',
        'view:expense-approval',
        'edit:expense-approval',
      ],
    };
    for (const [nom, permissions] of Object.entries(users)) {
      const user = await prisma.utilisateur.create({
        data: {
          nom,
          email: `${nom}@e2e.test`,
          motDePasse: 'x',
          role: 'employe',
          permissions,
        },
      });
      tokens[nom] = await jwt.signAsync({ sub: user.id, nom });
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  let categorieId: string;
  let fournisseurId: string;
  let depenseId: string;

  const demande = (prixUnitaire: string) => ({
    objet: 'Achat de chaises',
    justification: 'Équiper la nouvelle salle de cours du bâtiment B',
    categorieId,
    fournisseurId,
    lignes: [
      { designation: 'Chaise', quantite: '20', prixUnitaire },
      { designation: 'Livraison', quantite: '1', prixUnitaire: '100000' },
    ],
  });

  it('prépare les règles, un exercice et un budget', async () => {
    const regles = await api('gestionnaire').get('/finances/parametres');
    expect(regles.body).toMatchObject({
      seuilDoubleValidation: '500000',
      budgetBloquant: true,
    });
    // Tient les finances : qui donne son accord et paie.
    expect(regles.body.qui).toMatchObject({
      finances: ['finances', 'valideur1'],
      paiement: ['comptable', 'finances', 'valideur1'],
    });
    const categories = await api('demandeur').get('/finances/categories');
    categorieId = (categories.body as Body[]).find(
      (item) => item.livraisonRequise,
    )!.id;
    // Chaque catégorie affiche le compte de charge réellement utilisé.
    const fournitures = (categories.body as Body[]).find((item) =>
      /fourniture/i.test(item.nom),
    )!;
    expect(fournitures).toMatchObject({
      compteNumero: null,
      compteApplique: '6047',
    });
    // Seul un compte de charge (6) ou d'immobilisation (2) du plan est accepté.
    const choisir = (compteNumero: string) =>
      api('gestionnaire').patch(`/finances/categories/${fournitures.id}`, {
        compteNumero,
      });
    await choisir('999999').expect(400);
    await choisir('571').expect(400);
    await choisir('6047').expect(200);
    const relues = await api('demandeur').get('/finances/categories');
    expect(
      (relues.body as Body[]).find((item) => item.id === fournitures.id),
    ).toMatchObject({ compteNumero: '6047', compteApplique: '6047' });

    await api('demandeur')
      .patch('/finances/parametres', { budgetBloquant: false })
      .expect(403);

    const annee = new Date().getFullYear();
    const exercice = await api('gestionnaire')
      .post('/finances/exercices', {
        libelle: String(annee),
        dateDebut: `${annee}-01-01`,
        dateFin: `${annee}-12-31`,
      })
      .expect(201);
    await api('gestionnaire')
      .post('/finances/exercices', {
        libelle: 'Chevauchement',
        dateDebut: `${annee}-06-01`,
        dateFin: `${annee + 1}-05-31`,
      })
      .expect(409);
    await api('gestionnaire')
      .put('/finances/budget', {
        exerciceId: exercice.body.id,
        categorieId,
        montant: '1000000',
      })
      .expect(200);

    const fournisseur = await api('demandeur')
      .post('/finances/fournisseurs', { nom: 'Mobilier Pro' })
      .expect(201);
    fournisseurId = fournisseur.body.id;
  });

  it('refuse la soumission sans lettre de demande ni devis', async () => {
    const created = await api('demandeur')
      .post('/depenses', demande('25000'))
      .expect(201);
    depenseId = created.body.id;
    expect(created.body).toMatchObject({
      statut: 'BROUILLON',
      montant: '600000',
    });
    expect(created.body.numero).toMatch(/^DA-\d{4}-0001$/);
    // L'écran sait d'avance ce qui manque pour envoyer la demande.
    expect(
      created.body.manques.map((manque: Body) => manque.quoi as string),
    ).toEqual(['DEVIS', 'LETTRE']);

    const refus = await api('demandeur')
      .post(`/depenses/${depenseId}/soumettre`)
      .expect(400);
    expect(refus.body.message).toMatch(/lettre de demande/);

    await api('demandeur')
      .upload(`/depenses/${depenseId}/pieces`, { type: 'LETTRE_DEMANDE' })
      .expect(201);
    await api('demandeur')
      .upload(`/depenses/${depenseId}/pieces`, { type: 'DEVIS' })
      .expect(201);
  });

  it('cache la demande aux autres demandeurs et la réserve à son auteur', async () => {
    await api('autreDemandeur').get(`/depenses/${depenseId}`).expect(403);
    await api('autreDemandeur')
      .post(`/depenses/${depenseId}/soumettre`)
      .expect(403);
    const liste = await api('autreDemandeur').get('/depenses');
    expect(liste.body.data).toHaveLength(0);
  });

  it('exige une double validation au-delà du seuil, par deux personnes', async () => {
    const soumise = await api('demandeur')
      .post(`/depenses/${depenseId}/soumettre`)
      .expect(201);
    expect(soumise.body).toMatchObject({ statut: 'SOUMISE', niveauxRequis: 2 });
    // La demande dit qui peut donner son accord, jamais son auteur.
    expect(soumise.body.manques).toEqual([]);
    expect(soumise.body.etape).toBe('ACCORD');
    expect(soumise.body.attend).toEqual([
      'chefService',
      'finances',
      'valideur1',
    ]);

    // Une demande soumise est figée.
    await api('demandeur')
      .patch(`/depenses/${depenseId}`, demande('1'))
      .expect(409);
    // Ni le demandeur ni un simple comptable ne valident.
    await api('demandeur').post(`/depenses/${depenseId}/valider`).expect(403);
    await api('comptable').post(`/depenses/${depenseId}/valider`).expect(403);
    // La validation finale n'intervient pas avant la première.
    await api('valideur2').post(`/depenses/${depenseId}/valider`).expect(403);

    // Il faut encore un accord : l'argent ne sort pas maintenant.
    await api('valideur1')
      .post(`/depenses/${depenseId}/valider`, {
        mode: 'ESPECES',
        datePaiement: new Date().toISOString(),
      })
      .expect(409);
    const premiere = await api('valideur1')
      .post(`/depenses/${depenseId}/valider`)
      .expect(201);
    expect(premiere.body.actions.validerPaie).toBe(false);
    expect(premiere.body.statut).toBe('VALIDATION_FINALE');
    expect(premiere.body.attend).toEqual(['valideur2']);
    expect(premiere.body.numeroBonCommande).toBeNull();

    const meme = await api('valideur1')
      .post(`/depenses/${depenseId}/valider`)
      .expect(403);
    expect(meme.body.message).toMatch(/autre personne/);

    const finale = await api('valideur2')
      .post(`/depenses/${depenseId}/valider`)
      .expect(201);
    expect(finale.body.statut).toBe('VALIDEE');
    expect(finale.body.numeroBonCommande).toMatch(/^BC-\d{4}-0001$/);
    // Une livraison est prévue, mais on nomme d'abord qui peut déjà payer :
    // ceux qui ont les deux droits, l'accord et le paiement.
    expect(finale.body).toMatchObject({
      etape: 'PAIEMENT',
      attend: ['finances', 'valideur1'],
    });
  });

  it('liste plusieurs états à la fois, et à chacun ce qui le concerne', async () => {
    const liste = await api('comptable')
      .get('/depenses?vue=toutes&statut=SOUMISE,VALIDEE')
      .expect(200);
    expect(liste.body.data.map((item: Body) => item.id as string)).toEqual([
      depenseId,
    ]);
    const vide = await api('comptable').get(
      '/depenses?vue=toutes&statut=PAYEE,REJETEE',
    );
    expect(vide.body.data).toHaveLength(0);
    // La personne qui a demandé suit la sienne ; une autre n'en voit rien.
    const sienne = await api('demandeur').get('/depenses/a-executer');
    expect(sienne.body.map((item: Body) => item.id as string)).toEqual([
      depenseId,
    ]);
    const autre = await api('autreDemandeur').get('/depenses/a-executer');
    expect(autre.body).toEqual([]);
  });

  it('bloque une demande qui dépasse le budget restant', async () => {
    // 1 000 000 de budget, 600 000 engagés : 500 000 de plus ne passent pas.
    const seconde = await api('autreDemandeur')
      .post('/depenses', demande('20000'))
      .expect(201);
    const id = seconde.body.id as string;
    await api('autreDemandeur')
      .upload(`/depenses/${id}/pieces`, { type: 'LETTRE_DEMANDE' })
      .expect(201);
    await api('autreDemandeur')
      .upload(`/depenses/${id}/pieces`, { type: 'DEVIS' })
      .expect(201);
    const avant = await api('autreDemandeur').get(`/depenses/${id}`);
    expect(avant.body.manques).toMatchObject([
      { quoi: 'BUDGET', budget: { disponible: '400000.00' } },
    ]);
    const budget = await api('autreDemandeur').get('/finances/budget');
    expect(budget.body.bloquant).toBe(true);
    expect(budget.body.gestionnaires.length).toBeGreaterThan(0);
    const refus = await api('autreDemandeur')
      .post(`/depenses/${id}/soumettre`)
      .expect(400);
    expect(refus.body.message).toMatch(/Il ne reste que/);

    // Sous le seuil et dans le budget : une seule validation, puis rejet motivé.
    await api('autreDemandeur')
      .patch(`/depenses/${id}`, {
        ...demande('5000'),
        lignes: [
          { designation: 'Chaise', quantite: '20', prixUnitaire: '5000' },
        ],
      })
      .expect(200);
    const soumise = await api('autreDemandeur')
      .post(`/depenses/${id}/soumettre`)
      .expect(201);
    expect(soumise.body.niveauxRequis).toBe(1);
    await api('valideur1').post(`/depenses/${id}/rejeter`, {}).expect(400);
    const rejetee = await api('valideur1')
      .post(`/depenses/${id}/rejeter`, {
        motif: 'Devis trop ancien, à refaire',
      })
      .expect(201);
    expect(rejetee.body.statut).toBe('REJETEE');
    const reprise = await api('autreDemandeur')
      .post(`/depenses/${id}/reprendre`)
      .expect(201);
    expect(reprise.body).toMatchObject({
      statut: 'BROUILLON',
      validation1ParId: null,
    });
    const annulee = await api('autreDemandeur')
      .post(`/depenses/${id}/annuler`, { motif: 'Besoin finalement abandonné' })
      .expect(201);
    expect(annulee.body.statut).toBe('ANNULEE');
  });

  it('enchaîne livraison, facture et paiement sans jamais dépasser', async () => {
    const path = `/depenses/${depenseId}`;
    // Pas de facture tant que la livraison n'est pas constatée.
    const tropTot = await api('comptable')
      .upload(`${path}/facture`, {
        numeroFacture: 'F-1',
        dateFacture: new Date().toISOString(),
        montantFacture: '600000',
      })
      .expect(403);
    expect(tropTot.body.message).toMatch(/livraison/);

    // Livraison non conforme : consignée, la dépense n'avance pas.
    const refusee = await api('demandeur')
      .upload(`${path}/reception`, {
        numeroBonLivraison: 'BL-1',
        dateReception: new Date().toISOString(),
        conforme: 'false',
        commentaire: 'Cinq chaises cassées à la livraison',
      })
      .expect(201);
    expect(refusee.body).toMatchObject({
      statut: 'VALIDEE',
      receptionConforme: false,
    });
    const recue = await api('comptable')
      .upload(`${path}/reception`, {
        numeroBonLivraison: 'BL-2',
        dateReception: new Date().toISOString(),
        conforme: 'true',
      })
      .expect(201);
    expect(recue.body.statut).toBe('RECEPTIONNEE');

    // La facture ne dépasse pas le montant validé.
    await api('comptable')
      .upload(`${path}/facture`, {
        numeroFacture: 'F-1',
        dateFacture: new Date().toISOString(),
        montantFacture: '700000',
      })
      .expect(400);
    const facturee = await api('comptable')
      .upload(`${path}/facture`, {
        numeroFacture: 'F-1',
        dateFacture: new Date().toISOString(),
        montantFacture: '580000',
      })
      .expect(201);
    expect(facturee.body).toMatchObject({
      statut: 'FACTUREE',
      resteAPayer: '580000.00',
    });

    const paiement = (montant: string, mode = 'ESPECES', reference = '') => ({
      montant,
      mode,
      reference,
      datePaiement: new Date().toISOString(),
    });
    // Donner son accord ne donne pas le droit de payer.
    await api('chefService')
      .upload(`${path}/decaissements`, paiement('100000'), false)
      .expect(403);
    // Un virement sans référence est refusé.
    await api('comptable')
      .upload(`${path}/decaissements`, paiement('100000', 'VIREMENT'), false)
      .expect(400);

    const partiel = await api('comptable')
      .upload(`${path}/decaissements`, paiement('300000'), false)
      .expect(201);
    expect(partiel.body.statut).toBe('PAYEE_PARTIELLEMENT');
    await api('comptable')
      .upload(`${path}/decaissements`, paiement('300000'), false)
      .expect(400);
    const solde = await api('comptable')
      .upload(
        `${path}/decaissements`,
        paiement('280000', 'VIREMENT', 'VIR-889'),
      )
      .expect(201);
    expect(solde.body).toMatchObject({
      statut: 'PAYEE',
      totalPaye: '580000.00',
      resteAPayer: '0.00',
    });
    expect(solde.body.decaissements).toHaveLength(2);
    expect(solde.body.decaissements[1].numero).toMatch(/^DEC-\d{4}-0002$/);
    expect(solde.body.historique.length).toBeGreaterThanOrEqual(8);

    // Une fois payée, seule la responsable des finances peut encore l'annuler.
    for (const autre of ['valideur2', 'chefService', 'demandeur'])
      await api(autre)
        .post(`${path}/annuler`, { motif: 'Tentative après paiement' })
        .expect(403);
  });

  it('reflète la dépense dans le suivi budgétaire', async () => {
    const budget = await api('gestionnaire').get('/finances/budget');
    const ligne = (budget.body.lignes as Body[]).find(
      (item) => item.categorieId === categorieId,
    );
    expect(ligne).toMatchObject({
      budget: '1000000.00',
      reserve: '0.00',
      engage: '0.00',
      paye: '580000.00',
      disponible: '420000.00',
      taux: 58,
    });
    // Le budget ne descend pas sous ce qui est déjà consommé.
    await api('gestionnaire')
      .put('/finances/budget', {
        exerciceId: budget.body.exercice.id,
        categorieId,
        montant: '500000',
      })
      .expect(409);
  });

  it('ne compte pas ses propres demandes parmi celles à valider', async () => {
    const created = await api('chefService')
      .post('/depenses', demande('1'))
      .expect(201);
    const path = `/depenses/${created.body.id}`;
    await api('chefService')
      .upload(`${path}/pieces`, { type: 'LETTRE_DEMANDE' })
      .expect(201);
    await api('chefService')
      .upload(`${path}/pieces`, { type: 'DEVIS' })
      .expect(201);
    const brouillon = await api('chefService').get('/depenses/compteurs');
    expect(brouillon.body).toMatchObject({ brouillons: 1, aValider: 0 });

    await api('chefService').post(`${path}/soumettre`).expect(201);
    // Son propre état de besoin n'apparaît pas dans son travail à faire...
    const chef = await api('chefService').get('/depenses/compteurs');
    expect(chef.body).toMatchObject({ brouillons: 0, aValider: 0 });
    await api('chefService').post(`${path}/valider`).expect(403);
    // ... mais bien dans celui d'un autre valideur.
    const autre = await api('valideur1').get('/depenses/compteurs');
    expect(autre.body.aValider).toBe(1);
  });

  // Le livre des comptes d'un jour, et la caisse telle que la comptabilité la voit.
  const jour = (recul = 0) =>
    new Date(Date.now() - recul * 86_400_000).toISOString().slice(0, 10);
  const livre = async (date: string) =>
    (
      await api('finances')
        .get(`/rapports/journal-operations?debut=${date}&fin=${date}`)
        .expect(200)
    ).body as Body;
  const caisse = async () => {
    const { body } = await api('finances')
      .get('/comptabilite/balance')
      .expect(200);
    const compte = (numero: string) => {
      const ligne = (body.lignes as Body[]).find(
        (item) => item.numero === numero,
      );
      return ligne ? ligne.soldeDebiteur - ligne.soldeCrediteur : 0;
    };
    expect(body.totaux.debit).toBeCloseTo(body.totaux.credit, 2);
    return { caisse: compte('571'), fournisseurs: compte('401') };
  };
  const envoyer = async (qui: string, prix: string) => {
    const created = await api(qui).post('/depenses', demande(prix)).expect(201);
    const path = `/depenses/${created.body.id}`;
    for (const type of ['LETTRE_DEMANDE', 'DEVIS'])
      await api(qui).upload(`${path}/pieces`, { type }).expect(201);
    await api(qui).post(`${path}/soumettre`).expect(201);
    return path;
  };

  it("sort l'argent dès que la responsable des finances valide", async () => {
    const path = await envoyer('demandeur', '10');
    const vue = await api('finances').get(path).expect(200);
    expect(vue.body.actions).toMatchObject({
      valider: true,
      validerPaie: true,
      annuler: true,
    });
    const avant = await caisse();
    const paiement = { mode: 'ESPECES', datePaiement: jour(2) };
    // Un mode de paiement inconnu, ou une date à venir, ne valide rien.
    await api('finances')
      .upload(`${path}/valider`, { ...paiement, mode: 'TROC' }, false)
      .expect(400);
    await api('finances')
      .upload(`${path}/valider`, { ...paiement, datePaiement: jour(-5) }, false)
      .expect(400);
    const payee = await api('finances')
      .upload(`${path}/valider`, paiement)
      .expect(201);
    expect(payee.body).toMatchObject({
      statut: 'PAYEE',
      validation1ParNom: 'finances',
      numeroBonCommande: null,
      totalPaye: '100200.00',
      resteAPayer: '0.00',
    });
    expect(payee.body.pieces).toContainEqual(
      expect.objectContaining({ type: 'PREUVE_PAIEMENT' }),
    );
    await api('finances').upload(`${path}/valider`, paiement).expect(403);
    // Elle est au livre le jour dit, avec son nom, et sortie de la caisse.
    const { operations } = await livre(jour(2));
    expect(operations).toMatchObject([
      {
        sens: 'SORTIE',
        libelle: 'Achat de chaises',
        montant: 100200,
        mode: 'ESPECES',
        fiche: { genre: 'depense', id: payee.body.id },
      },
    ]);
    const apres = await caisse();
    expect(apres.caisse).toBe(avant.caisse - 100200);
    expect(apres.fournisseurs).toBe(avant.fournisseurs);
  });

  it('laisse la responsable des finances valider ses propres demandes', async () => {
    const avant = await api('finances').get('/depenses/compteurs');
    const path = await envoyer('finances', '5');
    const apres = await api('finances').get('/depenses/compteurs');
    expect(apres.body.aValider).toBe((avant.body.aValider as number) + 1);
    const payee = await api('finances')
      .post(`${path}/valider`, { mode: 'ESPECES', datePaiement: jour() })
      .expect(201);
    expect(payee.body.statut).toBe('PAYEE');
  });

  it("paie directement une dépense qu'une autre personne a acceptée", async () => {
    const path = await envoyer('autreDemandeur', '2');
    const acceptee = await api('chefService')
      .post(`${path}/valider`)
      .expect(201);
    expect(acceptee.body).toMatchObject({
      statut: 'VALIDEE',
      actions: { validerPaie: false, payer: false },
    });
    // Ni bon de livraison ni facture à fournir d'abord.
    const payee = await api('finances')
      .upload(
        `${path}/decaissements`,
        {
          montant: '100040',
          mode: 'MOBILE_MONEY',
          reference: 'MM-1',
          datePaiement: jour(),
        },
        false,
      )
      .expect(201);
    expect(payee.body.statut).toBe('PAYEE');
  });

  it('note une dépense déjà payée sans attendre, puis la retire partout', async () => {
    const categories = await api('finances').get('/finances/categories');
    // Rien n'est prévu pour le loyer : la dépense déjà faite passe quand même.
    const loyer = (categories.body as Body[]).find((item) =>
      /loyer/i.test(item.nom),
    )!;
    const depense = {
      objet: 'Loyer du mois',
      categorieId: loyer.id as string,
      montant: '150000',
      mode: 'ESPECES',
      datePaiement: jour(3),
    };
    const noter = (qui: string, valeurs: Body = {}) =>
      api(qui).upload(
        '/depenses/deja-payee',
        { ...depense, ...valeurs },
        false,
      );
    for (const autre of ['demandeur', 'chefService', 'comptable', 'valideur2'])
      await noter(autre).expect(403);
    await noter('finances', { objet: '' }).expect(400);
    await noter('finances', { montant: '0' }).expect(400);
    await noter('finances', { mode: 'VIREMENT' }).expect(400);
    await noter('finances', { datePaiement: jour(-5) }).expect(400);
    await noter('finances', { categorieId: 'inconnue' }).expect(400);

    const avant = await caisse();
    const { body: notee } = await noter('finances').expect(201);
    expect(notee).toMatchObject({
      statut: 'PAYEE',
      montant: '150000',
      initiateurNom: 'finances',
      validation1ParId: null,
      horsBudget: false,
      actions: { annuler: true, valider: false, payer: false },
    });
    expect(notee.decaissements[0]).toMatchObject({ montant: '150000' });
    const ecrit = await livre(jour(3));
    expect(ecrit.operations).toMatchObject([
      { libelle: 'Loyer du mois', nature: loyer.nom, montant: 150000 },
    ]);
    expect(ecrit.totalSorties).toBe(150000);
    expect((await caisse()).caisse).toBe(avant.caisse - 150000);

    // Notée par erreur : elle quitte le livre et les comptes, sa fiche reste.
    const path = `/depenses/${notee.id}/annuler`;
    await api('chefService')
      .post(path, { motif: 'Je ne devrais pas pouvoir' })
      .expect(403);
    await api('finances').post(path, { motif: 'Erreur' }).expect(400);
    const annulee = await api('finances')
      .post(path, { motif: 'Notée deux fois par erreur' })
      .expect(201);
    expect(annulee.body).toMatchObject({
      statut: 'ANNULEE',
      motifAnnulation: 'Notée deux fois par erreur',
    });
    expect((await livre(jour(3))).operations).toEqual([]);
    expect(await caisse()).toEqual(avant);
    await api('finances')
      .post(path, { motif: 'Une deuxième fois, pour voir' })
      .expect(403);
  });

  it("ajoute une autre entrée d'argent au livre, puis l'annule", async () => {
    const entree = {
      libelle: "Don d'un parent",
      montant: '75000',
      date: jour(4),
      mode: 'ESPECES',
    };
    const ajouter = (qui: string, valeurs: Body = {}) =>
      api(qui).post('/comptabilite/entrees', { ...entree, ...valeurs });
    await ajouter('comptable').expect(403);
    await ajouter('finances', { libelle: 'x' }).expect(400);
    await ajouter('finances', { montant: '-5' }).expect(400);
    await ajouter('finances', { mode: '' }).expect(400);
    await ajouter('finances', { date: jour(-5) }).expect(400);

    const avant = await caisse();
    const { body: ajoutee } = await ajouter('finances').expect(201);
    expect(ajoutee).toMatchObject({ statut: 'VALIDEE', journal: 'CA' });
    const { operations, totalEntrees } = await livre(jour(4));
    expect(operations).toMatchObject([
      {
        id: ajoutee.id,
        sens: 'ENTREE',
        nature: 'Autre entrée',
        libelle: "Don d'un parent",
        mode: 'ESPECES',
        montant: 75000,
        aLaMain: true,
      },
    ]);
    expect(totalEntrees).toBe(75000);
    expect((await caisse()).caisse).toBe(avant.caisse + 75000);
    // De l'argent à rendre est une dette, pas une recette.
    const { body: pret } = await ajouter('finances', {
      libelle: 'Avance à rendre',
      mode: 'CHEQUE',
      date: jour(5),
      aRendre: true,
    }).expect(201);
    expect(
      pret.lignes.map((ligne: Body) => ligne.compte.numero as string).sort(),
    ).toEqual(['162', '521']);
    expect((await livre(jour(5))).operations[0]).toMatchObject({
      mode: 'BANQUE',
    });

    await api('finances')
      .post(`/comptabilite/ecritures/${ajoutee.id}/extourner`, {
        motif: 'Écrite deux fois',
      })
      .expect(201);
    expect((await livre(jour(4))).operations).toEqual([]);
    expect((await caisse()).caisse).toBe(avant.caisse);
  });

  it("ouvre l'année suivante avec les montants prévus cette année", async () => {
    const cetteAnnee = await api('gestionnaire').get('/finances/budget');
    const fin = new Date(cetteAnnee.body.exercice.dateFin as string);
    const annee = fin.getUTCFullYear() + 2;
    const cree = await api('gestionnaire')
      .post('/finances/exercices', {
        libelle: `${annee}`,
        dateDebut: `${annee}-01-01`,
        dateFin: `${annee}-12-31`,
        reprendre: true,
      })
      .expect(201);
    const suivant = await api('gestionnaire').get(
      `/finances/budget?exerciceId=${cree.body.id}`,
    );
    expect(suivant.body.totaux.budget).toBe(cetteAnnee.body.totaux.budget);
    expect(suivant.body.totaux.paye).toBe('0.00');
  });
});
