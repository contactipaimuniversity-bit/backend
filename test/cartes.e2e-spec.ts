/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';

// Cartes professionnelles, pointage par scan à l'accueil et appel des
// enseignants par scan des cartes d'étudiant (application /enseignant).
// Lancement : node test/run-e2e.js cartes (crée puis supprime une base jetable).
const databaseUrl = process.env.E2E_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

type Body = Record<string, any>;

suite('Cartes, pointage par scan et appel des enseignants (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: any;
  let local: { jour: Date; heure: string };
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const hhmm = (total: number) =>
    `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  const toMinutes = (heure: string) =>
    Number(heure.slice(0, 2)) * 60 + Number(heure.slice(3));

  const api = (user: string) => {
    const server = app.getHttpServer();
    const auth = (test: request.Test) =>
      test.set('Authorization', `Bearer ${tokens[user]}`);
    return {
      get: (path: string) => auth(request(server).get(path)),
      post: (path: string, body?: Body) =>
        auth(request(server).post(path)).send(body ?? {}),
    };
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.JWT_SECRET = 'e2e-secret';
    process.env.BACKUP_AUTO = 'false';
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { JwtService } = require('@nestjs/jwt');
    const { AppModule } = require('../src/app.module');
    const { PrismaService } = require('../src/prisma/prisma.service');
    const { maintenantLocal } = require('../src/common/heure-locale');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    local = maintenantLocal();
    const jwt = app.get(JwtService);
    const droits = (...zones: string[]) =>
      zones.flatMap((zone) => [`view:${zone}`, `edit:${zone}`]);
    const users: Record<string, string[]> = {
      scolarite: droits('academics', 'teaching', 'enrollments'),
      rh: droits('hr'),
      prof: droits('teaching', 'grades'),
      autreProf: droits('teaching', 'grades'),
      accueil: ['view:card-scan'],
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
      ids[nom] = user.id;
      tokens[nom] = await jwt.signAsync({ sub: user.id, nom });
    }

    // Structure minimale : une année qui couvre aujourd'hui, une classe, un cours
    // dont le créneau a commencé il y a 20 minutes.
    const annee = await prisma.anneeAcademique.create({
      data: {
        libelle: 'E2E-ANNEE',
        dateDebut: new Date(local.jour.getTime() - 60 * 86_400_000),
        dateFin: new Date(local.jour.getTime() + 200 * 86_400_000),
      },
    });
    const filiere = await prisma.filiere.create({
      data: { code: 'INFO', nom: 'Informatique' },
    });
    const classe = await prisma.classe.create({
      data: {
        anneeAcademiqueId: annee.id,
        filiereId: filiere.id,
        niveau: 'L1',
      },
    });
    const ue = await prisma.uniteEnseignement.create({
      data: {
        filiereId: filiere.id,
        niveau: 'L1',
        semestre: 1,
        code: 'UE1',
        nom: 'Fondamentaux',
        credits: 6,
      },
    });
    const matiere = await prisma.matiere.create({
      data: { ueId: ue.id, code: 'MATH', nom: 'Mathématiques' },
    });
    const enseignant = await prisma.employe.create({
      data: {
        matricule: 'EMP-0001',
        nom: 'Mabiala',
        prenom: 'Paul',
        categorie: 'ENSEIGNANT_VACATAIRE',
        fonction: 'Enseignant de mathématiques',
        dateEmbauche: new Date('2020-01-01'),
        utilisateurId: ids.prof,
      },
    });
    ids.enseignant = enseignant.id;
    const secretaire = await prisma.employe.create({
      data: {
        matricule: 'EMP-0002',
        nom: 'Nzaou',
        prenom: 'Claire',
        categorie: 'ADMINISTRATIF',
        fonction: 'Secrétaire',
        dateEmbauche: new Date('2020-01-01'),
      },
    });
    ids.secretaire = secretaire.id;
    const autre = await prisma.employe.create({
      data: {
        matricule: 'EMP-0003',
        nom: 'Okemba',
        prenom: 'Jean',
        categorie: 'ENSEIGNANT_PERMANENT',
        fonction: 'Enseignant',
        dateEmbauche: new Date('2020-01-01'),
        utilisateurId: ids.autreProf,
      },
    });
    ids.autre = autre.id;
    const cours = await prisma.cours.create({
      data: {
        classeId: classe.id,
        matiereId: matiere.id,
        enseignantId: enseignant.id,
      },
    });
    ids.cours = cours.id;
    const maintenant = toMinutes(local.heure);
    const creneau = await prisma.creneau.create({
      data: {
        coursId: cours.id,
        jour: local.jour.getUTCDay(),
        heureDebut: hhmm(Math.max(0, maintenant - 20)),
        heureFin: hhmm(Math.min(23 * 60 + 59, maintenant + 70)),
      },
    });
    ids.creneau = creneau.id;
    for (const [cle, nom, prenom, matricule] of [
      ['a', 'Ngolo', 'Elise', '26INFO0001'],
      ['b', 'Bassoumba', 'Marc', '26INFO0002'],
      ['c', 'Kibangou', 'Anne', null],
    ] as const) {
      const personne = await prisma.personne.create({
        data: { nom, prenom, matricule },
      });
      ids[`personne_${cle}`] = personne.id;
      const inscription = await prisma.inscription.create({
        data: {
          personneId: personne.id,
          anneeScolaire: 'E2E-ANNEE',
          niveau: 'L1',
          filiere: 'Informatique',
          classeId: classe.id,
        },
      });
      ids[cle] = inscription.id;
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  // Le créneau « en cours » n'existe qu'entre 00:20 et 22:50, heure de Brazzaville.
  const horsHoraire = () => {
    const minute = toMinutes(local.heure);
    return minute < 20 || minute > 22 * 60 + 50;
  };

  it('édite les cartes professionnelles et ne les confond pas avec celles des étudiants', async () => {
    const editer = (employeIds: string[], renouveler = false) =>
      api('rh').post('/rh/cartes', { employeIds, renouveler });
    const cartes = (await editer([ids.enseignant, ids.secretaire]).expect(201))
      .body as Body[];
    expect(cartes).toHaveLength(2);
    for (const carte of cartes) {
      expect(carte.jeton).toMatch(/^IPAIM:P1:[A-Z2-7]{24}$/);
      ids[`carte_${carte.employe.id}`] = carte.jeton;
      ids[`carteId_${carte.employe.id}`] = carte.carteId;
    }
    // Réimprimer garde le même QR code ; seule la RH édite.
    const encore = (await editer([ids.enseignant]).expect(201)).body as Body[];
    expect(encore[0].jeton).toBe(ids[`carte_${ids.enseignant}`]);
    await api('prof')
      .post('/rh/cartes', { employeIds: [ids.enseignant] })
      .expect(403);
    await api('accueil')
      .post('/rh/pointage/scan', { code: encore[0].jeton })
      .expect(403);

    // Une carte d'étudiant ne pointe pas le personnel.
    const etudiant = (
      await api('scolarite')
        .post('/cartes', { inscriptionIds: [ids.a] })
        .expect(201)
    ).body.cartes as Body[];
    await api('rh')
      .post('/rh/pointage/scan', { code: etudiant[0].jeton })
      .expect(400);
    await api('rh')
      .post('/rh/pointage/scan', { code: `IPAIM:P1:${'A'.repeat(24)}` })
      .expect(404);

    // Carte perdue : la nouvelle remplace l'ancienne, qui est refusée au pointage.
    const autreCarte = (await editer([ids.autre]).expect(201)).body as Body[];
    const remplacee = (await editer([ids.autre], true).expect(201))
      .body as Body[];
    expect(remplacee[0].jeton).not.toBe(autreCarte[0].jeton);
    const refus = await api('rh')
      .post('/rh/pointage/scan', { code: autreCarte[0].jeton })
      .expect(201);
    expect(refus.body.verdict).toBe('DESACTIVEE');
    const historique = (
      await api('rh').get(`/rh/cartes?employeId=${ids.autre}`).expect(200)
    ).body as Body[];
    expect(historique.map((item) => item.active)).toEqual([true, false]);
  });

  it('pointe l’arrivée puis le départ du personnel administratif', async () => {
    const scan = () =>
      api('rh')
        .post('/rh/pointage/scan', { code: ids[`carte_${ids.secretaire}`] })
        .expect(201);
    const arrivee = (await scan()).body;
    expect(arrivee).toMatchObject({
      verdict: 'ARRIVEE',
      heureArrivee: expect.stringMatching(/^\d\d:\d\d$/),
      employe: { matricule: 'EMP-0002' },
    });
    // Scannée deux fois de suite : rien ne change.
    expect((await scan()).body.verdict).toBe('DEJA');
    // Plus tard dans la journée : le départ.
    await prisma.pointagePersonnel.updateMany({
      where: { employeId: ids.secretaire },
      data: { heureArrivee: '00:00' },
    });
    const depart = (await scan()).body;
    expect(depart).toMatchObject({ verdict: 'DEPART', heureArrivee: '00:00' });
    const pointage = await prisma.pointagePersonnel.findFirst({
      where: { employeId: ids.secretaire },
    });
    expect(pointage.heureDepart).toBe(depart.heureDepart);
  });

  it('émarge le cours en cours quand l’enseignant passe sa carte', async () => {
    if (horsHoraire()) return;
    const scan = () =>
      api('scolarite')
        .post('/rh/pointage/scan', { code: ids[`carte_${ids.enseignant}`] })
        .expect(201);
    const arrivee = (await scan()).body;
    expect(arrivee).toMatchObject({
      verdict: 'ARRIVEE',
      cours: { matiere: 'Mathématiques', classe: 'INFO L1' },
      heureArrivee: expect.stringMatching(/^\d\d:\d\d$/),
    });
    expect(arrivee.retardMinutes).toBeGreaterThanOrEqual(20);
    expect((await scan()).body.verdict).toBe('DEJA');
    const seance = await prisma.seanceCours.findFirst({
      where: { coursId: ids.cours },
    });
    expect(seance).toMatchObject({
      heureArrivee: expect.stringMatching(/^\d\d:\d\d$/),
      contenu: expect.stringMatching(/./),
    });
    // Plus tard : le départ, payé jusqu'à l'heure de sortie.
    await prisma.seanceCours.update({
      where: { id: seance.id },
      data: { heureArrivee: seance.heureDebut },
    });
    const depart = (await scan()).body;
    expect(depart).toMatchObject({
      verdict: 'DEPART',
      heureDepart: expect.stringMatching(/^\d\d:\d\d$/),
    });
    const apres = await prisma.seanceCours.findUnique({
      where: { id: seance.id },
    });
    expect(apres.dureeMinutes).toBeGreaterThanOrEqual(20);
    // Un enseignant sans cours à cette heure n'émarge rien.
    const autre = (await api('rh').get(`/rh/cartes?employeId=${ids.autre}`))
      .body as Body[];
    expect(autre.length).toBe(2);
  });

  it('fait l’appel par scan dans l’application des enseignants', async () => {
    if (horsHoraire()) return;
    // Seul un compte rattaché à une fiche d'enseignant entre dans l'application.
    await api('rh').get('/enseignant/cours-du-jour').expect(403);
    const jour = (
      await api('prof').get('/enseignant/cours-du-jour').expect(200)
    ).body;
    expect(jour.enseignant.matricule).toBe('EMP-0001');
    expect(jour.cours).toHaveLength(1);
    expect(jour.cours[0]).toMatchObject({
      creneauId: ids.creneau,
      matiere: 'Mathématiques',
      appelFait: false,
    });
    expect(
      (await api('autreProf').get('/enseignant/cours-du-jour').expect(200)).body
        .cours,
    ).toHaveLength(0);
    await api('autreProf')
      .get(`/enseignant/cours/${ids.creneau}/liste`)
      .expect(404);

    // La liste porte l'empreinte des cartes valides, jamais le jeton lui-même.
    const carteA = (
      await api('scolarite').get(`/cartes?inscriptionId=${ids.a}`).expect(200)
    ).body as Body[];
    expect(carteA).toHaveLength(1);
    const jeton = (
      await prisma.carteEtudiant.findUnique({ where: { id: carteA[0].id } })
    ).jeton;
    const liste = (
      await api('prof')
        .get(`/enseignant/cours/${ids.creneau}/liste`)
        .expect(200)
    ).body;
    expect(liste.etudiants.map((item: Body) => item.nom)).toEqual([
      'Bassoumba',
      'Kibangou',
      'Ngolo',
    ]);
    const a = liste.etudiants.find(
      (item: Body) => item.inscriptionId === ids.a,
    );
    expect(a.cartes).toEqual([
      createHash('sha256').update(jeton).digest('hex'),
    ]);
    expect(JSON.stringify(liste)).not.toContain(jeton);
    expect(
      liste.etudiants.find((item: Body) => item.inscriptionId === ids.c).cartes,
    ).toEqual([]);
    expect(liste.envoye).toBeNull();
    await api('prof').get(`/enseignant/photos/${ids.personne_a}`).expect(404);

    // Le cahier de textes est obligatoire.
    const appel = (body: Body) =>
      api('prof').post('/enseignant/appel', {
        creneauId: ids.creneau,
        ...body,
      });
    await appel({ contenu: '', presents: [ids.a] }).expect(400);
    const envoi = await appel({
      contenu: 'Chapitre 1 : ensembles',
      presents: [ids.a],
      retards: [{ inscriptionId: ids.b, minutes: 20 }],
    }).expect(201);
    expect(envoi.body).toEqual({ envoye: true, absents: 1, retards: 1 });

    // La séance émargée au scan reçoit le cahier et l'appel.
    const seances = await prisma.seanceCours.findMany({
      where: { coursId: ids.cours },
      include: { absences: true, retards: true },
    });
    expect(seances).toHaveLength(1);
    expect(seances[0].contenu).toBe('Chapitre 1 : ensembles');
    expect(seances[0].absences.map((item: Body) => item.inscriptionId)).toEqual(
      [ids.c],
    );
    expect(seances[0].retards).toMatchObject([
      { inscriptionId: ids.b, minutes: 20 },
    ]);
    const apres = (
      await api('prof')
        .get(`/enseignant/cours/${ids.creneau}/liste`)
        .expect(200)
    ).body;
    expect(apres.envoye).toMatchObject({
      contenu: 'Chapitre 1 : ensembles',
      absents: [ids.c],
    });
    expect(
      (await api('prof').get('/enseignant/cours-du-jour')).body.cours[0]
        .appelFait,
    ).toBe(true);
    // Un second envoi ne remplace pas le premier.
    await appel({ contenu: 'Autre chose', presents: [] }).expect(409);
    // Le professeur corrige le sien : l'excuse déjà notée reste à l'étudiant.
    await prisma.absenceEtudiant.updateMany({
      where: { seanceId: seances[0].id, inscriptionId: ids.c },
      data: { justifiee: true, motif: 'Malade' },
    });
    const correction = await appel({
      contenu: 'Chapitre 1 : ensembles, exercices 1 à 4',
      presents: [ids.b],
      correction: true,
    }).expect(201);
    expect(correction.body).toEqual({ envoye: true, absents: 2, retards: 0 });
    const corrigee = await prisma.seanceCours.findUnique({
      where: { id: seances[0].id },
      include: { absences: true, retards: true },
    });
    expect(corrigee.contenu).toBe('Chapitre 1 : ensembles, exercices 1 à 4');
    expect(corrigee.retards).toHaveLength(0);
    expect(
      corrigee.absences.find((item: Body) => item.inscriptionId === ids.c),
    ).toMatchObject({ justifiee: true, motif: 'Malade' });
    expect(
      (await api('prof').get('/enseignant/cours-du-jour')).body.cours[0],
    ).toMatchObject({ creneaux: [ids.creneau], absents: 2, retards: 0 });

    // Un appel resté sur le téléphone part encore les jours suivants, mais pas
    // pour un jour à venir ni pour un jour où le cours n'a pas lieu.
    const jourDe = (decalage: number) =>
      new Date(Date.parse(jour.date) + decalage * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
    const listeDu = (decalage: number) =>
      api('prof').get(
        `/enseignant/cours/${ids.creneau}/liste?date=${jourDe(decalage)}`,
      );
    await listeDu(7).expect(400);
    await listeDu(-1).expect(400);
    await listeDu(-21).expect(400);
    expect((await listeDu(-7).expect(200)).body.envoye).toBeNull();
    expect((await listeDu(0).expect(200)).body.precedent).toBeNull();
  });
});
