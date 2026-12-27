/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { App } from 'supertest/types';

// Chaîne complète : scolarité, notes, délibérations, personnel, paie,
// comptabilité, archivage et sauvegarde, avec leurs interconnexions.
// Lancement : npm run test:gestion (crée puis supprime une base jetable).
const databaseUrl = process.env.E2E_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;

type Body = Record<string, any>;

suite('Gestion académique, RH, paie et comptabilité (e2e)', () => {
  let app: INestApplication<App>;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const pdf = Buffer.from('%PDF-1.4 test');
  const dossierSauvegardes = mkdtempSync(join(tmpdir(), 'ipaim-e2e-'));

  const maintenant = new Date();
  const annee = maintenant.getUTCFullYear();
  const jour = maintenant.toISOString().slice(0, 10);
  // Une séance s'émarge sur un créneau du même jour de la semaine ; le
  // dimanche, hors emploi du temps, elle passe comme séance exceptionnelle.
  const jourSemaine = maintenant.getUTCDay() || 1;
  const horsCreneau = maintenant.getUTCDay() === 0;
  const debutMois = `${jour.slice(0, 8)}01`;
  const libelleAnnee = `${annee}-${annee + 1}`;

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
      delete: (path: string, body?: Body) =>
        auth(request(server).delete(path)).send(body ?? {}),
      upload: (path: string, fields: Record<string, string>) => {
        let test = auth(request(server).post(path));
        for (const [key, value] of Object.entries(fields))
          test = test.field(key, value);
        return test.attach('fichier', pdf, {
          filename: 'piece.pdf',
          contentType: 'application/pdf',
        });
      },
    };
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = databaseUrl;
    process.env.JWT_SECRET = 'e2e-secret';
    process.env.BACKUP_AUTO = 'false';
    process.env.BACKUP_DIR = dossierSauvegardes;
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
    const droits = (...zones: string[]) =>
      zones.flatMap((zone) => [`view:${zone}`, `edit:${zone}`]);
    const users: Record<string, { role?: string; permissions: string[] }> = {
      scolarite: {
        permissions: droits(
          'academics',
          'teaching',
          'grades',
          'deliberations',
          'enrollments',
          'references',
          'payments',
          'academic-stats',
        ),
      },
      // Enseignant : séances et notes de ses propres cours uniquement.
      prof: { permissions: droits('teaching', 'grades') },
      rh: { permissions: droits('hr') },
      rh2: { permissions: droits('hr') },
      paie: { permissions: droits('payroll', 'payroll-approval') },
      valideurPaie: { permissions: droits('payroll', 'payroll-approval') },
      comptable: { permissions: droits('accounting') },
      // Agent d'accueil : il scanne les cartes, et rien d'autre.
      accueil: { permissions: ['view:card-scan'] },
      // Chargée des finances : elle valide la remise de l'argent, sans encaisser.
      finances: { permissions: droits('payment-validation') },
      // Encaisse et valide : ne doit jamais valider sa propre caisse.
      chefFinances: { permissions: droits('payments', 'payment-validation') },
      gestionnaire: { permissions: droits('finance-settings') },
      admin: { role: 'admin', permissions: [] },
    };
    for (const [nom, { role, permissions }] of Object.entries(users)) {
      const user = await prisma.utilisateur.create({
        data: {
          nom,
          email: `${nom}@e2e.test`,
          motDePasse: 'x',
          role: role ?? 'employe',
          permissions,
        },
      });
      ids[nom] = user.id;
      tokens[nom] = await jwt.signAsync({ sub: user.id, nom });
    }
  });

  afterAll(async () => {
    await app?.close();
    rmSync(dossierSauvegardes, { recursive: true, force: true });
  });

  // ---------- Personnel ----------

  it('embauche le personnel, avec contrats et règles de congé', async () => {
    const enseignant = await api('rh')
      .post('/rh/employes', {
        nom: 'Mabiala',
        prenom: 'Paul',
        categorie: 'ENSEIGNANT_VACATAIRE',
        fonction: 'Enseignant de mathématiques',
        dateEmbauche: '2020-01-01',
      })
      .expect(201);
    ids.enseignant = enseignant.body.id;
    expect(enseignant.body.matricule).toBe('EMP-0001');
    // Le compte du professeur est rattaché à sa fiche : il ne verra que ses cours.
    await api('rh')
      .patch(`/rh/employes/${ids.enseignant}`, { utilisateurId: ids.prof })
      .expect(200);
    // Un contrat de vacation précise son taux horaire.
    await api('rh')
      .post(`/rh/employes/${ids.enseignant}/contrats`, {
        type: 'VACATION',
        dateDebut: '2020-01-01',
      })
      .expect(400);
    await api('rh')
      .post(`/rh/employes/${ids.enseignant}/contrats`, {
        type: 'VACATION',
        dateDebut: '2020-01-01',
        tauxHoraire: 5000,
      })
      .expect(201);

    const secretaire = await api('rh')
      .post('/rh/employes', {
        nom: 'Ngoma',
        prenom: 'Alice',
        categorie: 'ADMINISTRATIF',
        fonction: 'Secrétaire',
        dateEmbauche: '2020-01-01',
      })
      .expect(201);
    ids.secretaire = secretaire.body.id;
    await api('rh')
      .patch(`/rh/employes/${ids.secretaire}`, { utilisateurId: ids.rh })
      .expect(200);
    // Un CDD a obligatoirement une date de fin.
    await api('rh')
      .post(`/rh/employes/${ids.secretaire}/contrats`, {
        type: 'CDD',
        dateDebut: '2020-01-01',
        salaireBase: 260000,
      })
      .expect(400);
    const contrat = await api('rh')
      .post(`/rh/employes/${ids.secretaire}/contrats`, {
        type: 'CDI',
        dateDebut: '2020-01-01',
        salaireBase: 260000,
      })
      .expect(201);
    expect(contrat.body.contrats).toHaveLength(1);

    // Congé d'un jour, un mercredi à venir.
    const mercredi = new Date(maintenant);
    mercredi.setUTCDate(
      mercredi.getUTCDate() + ((10 - mercredi.getUTCDay()) % 7) + 7,
    );
    const dateConge = mercredi.toISOString().slice(0, 10);
    const demande = await api('rh')
      .post(`/rh/employes/${ids.secretaire}/conges`, {
        type: 'ANNUEL',
        dateDebut: dateConge,
        dateFin: dateConge,
      })
      .expect(201);
    const conge = demande.body.conges[0];
    expect(conge).toMatchObject({ statut: 'DEMANDE', jours: 1 });
    // Un second congé sur la même période est refusé.
    await api('rh')
      .post(`/rh/employes/${ids.secretaire}/conges`, {
        type: 'PERMISSION',
        dateDebut: dateConge,
        dateFin: dateConge,
        motif: 'Rendez-vous',
      })
      .expect(409);
    // Personne ne s'accorde son propre congé.
    await api('rh')
      .post(`/rh/conges/${conge.id}/decision`, { approuve: true })
      .expect(403);
    const decide = await api('rh2')
      .post(`/rh/conges/${conge.id}/decision`, { approuve: true })
      .expect(201);
    expect(decide.body.soldeConges.pris).toBe(1);

    // Deux jours d'absence injustifiée ce mois-ci : ils seront retenus sur la paie.
    await api('rh')
      .post(`/rh/employes/${ids.secretaire}/absences`, {
        date: debutMois,
        jours: 2,
      })
      .expect(201);
  });

  // ---------- Structure académique ----------

  it('monte la structure : année, filière, classe, maquette', async () => {
    const anneeAcademique = await api('scolarite')
      .post('/academique/annees', {
        libelle: libelleAnnee,
        dateDebut: `${annee}-01-01`,
        dateFin: `${annee + 1}-12-31`,
      })
      .expect(201);
    ids.annee = anneeAcademique.body.id;
    await api('scolarite')
      .post('/academique/annees', {
        libelle: '2026-2028',
        dateDebut: '2026-09-01',
        dateFin: '2027-07-31',
      })
      .expect(400);
    const filiere = await api('scolarite')
      .post('/academique/filieres', { code: 'info', nom: 'Informatique' })
      .expect(201);
    ids.filiere = filiere.body.id;
    expect(filiere.body.code).toBe('INFO');

    const unite = (semestre: number, code: string, credits: number) =>
      api('scolarite')
        .post('/academique/unites', {
          filiereId: ids.filiere,
          niveau: 'L1',
          semestre,
          code,
          nom: `Unité ${code}`,
          credits,
        })
        .expect(201);
    const matiere = (ueId: string, code: string, coefficient: number) =>
      api('scolarite')
        .post('/academique/matieres', {
          ueId,
          code,
          nom: `Matière ${code}`,
          coefficient,
          volumeHoraire: 30,
        })
        .expect(201);
    const ue1 = await unite(1, 'UE1', 20);
    const ue2 = await unite(1, 'UE2', 10);
    const ue3 = await unite(2, 'UE3', 30);
    await matiere(ue1.body.id, 'MATH', 3);
    await matiere(ue1.body.id, 'ALGO', 1);
    await matiere(ue2.body.id, 'ANG', 1);
    await matiere(ue3.body.id, 'PROJ', 1);
    const maquette = await api('scolarite').get(
      `/academique/maquette?filiereId=${ids.filiere}&niveau=L1`,
    );
    expect(maquette.body.credits).toEqual([
      { semestre: 1, total: 30 },
      { semestre: 2, total: 30 },
    ]);

    const classe = await api('scolarite')
      .post('/academique/classes', {
        anneeAcademiqueId: ids.annee,
        filiereId: ids.filiere,
        niveau: 'L1',
      })
      .expect(201);
    ids.classe = classe.body.id;
    // Un enseignant ne modifie pas la structure.
    await api('prof')
      .post('/academique/filieres', { code: 'X1', nom: 'Interdit' })
      .expect(403);
  });

  it('inscrit, encaisse et affecte les étudiants en classe', async () => {
    await api('scolarite')
      .post('/elements-requis', {
        nom: "Frais d'inscription",
        categorie: 'FRAIS',
        contexte: 'INSCRIPTION_DIRECTE',
        niveauApplicable: 'PREMIERE_ANNEE',
        montantAttendu: 50000,
      })
      .expect(201);
    for (const [cle, nom, filiere] of [
      ['a', 'Akouala', 'Informatique'],
      ['b', 'Bemba', ' informatique '],
      ['c', 'Compaore', 'INFO'],
    ]) {
      const inscription = await api('scolarite')
        .post('/inscriptions', {
          nouvellePersonne: { nom, prenom: 'Etu' },
          anneeScolaire: libelleAnnee,
          niveau: 'L1',
          filiere,
        })
        .expect(201);
      ids[cle] = inscription.body.id;
    }
    // L'étudiant A règle ses frais : la comptabilité le constatera toute seule.
    const finance = await api('scolarite').get(
      `/inscriptions/${ids.a}/finance`,
    );
    await api('scolarite')
      .post('/paiements', {
        inscriptionId: ids.a,
        elementDossierId: finance.body.obligations[0].id,
        montant: 50000,
        typePaiement: 'FRAIS_INSCRIPTION',
      })
      .expect(201);

    // Les filières saisies à la main sont rapprochées de la filière de la classe.
    const candidats = await api('scolarite').get(
      `/academique/classes/${ids.classe}/candidats`,
    );
    expect(candidats.body).toHaveLength(3);
    expect(candidats.body.every((item: Body) => item.correspond)).toBe(true);
    await api('scolarite')
      .post(`/academique/classes/${ids.classe}/affectations`, {
        inscriptionIds: [ids.a, ids.b, ids.c],
      })
      .expect(201);
    const classe = await api('scolarite').get(
      `/academique/classes/${ids.classe}`,
    );
    // Seul A a payé ses frais d'inscription : lui seul a un matricule.
    const matricules = Object.fromEntries(
      classe.body.inscriptions.map((item: Body) => [
        item.id,
        item.personne.matricule,
      ]),
    );
    expect(matricules[ids.a]).toMatch(/^\d{2}INFO000\d$/);
    expect(matricules[ids.b]).toBeNull();
    expect(matricules[ids.c]).toBeNull();
    // Déjà en classe : une seconde affectation est refusée.
    await api('scolarite')
      .post(`/academique/classes/${ids.classe}/affectations`, {
        inscriptionIds: [ids.a],
      })
      .expect(409);
    // Un étudiant en classe ne se supprime plus.
    await api('scolarite')
      .delete(`/inscriptions/${ids.c}`, { motif: 'Tentative de suppression' })
      .expect(409);
    // Ni son niveau ni son année ne changent tant qu'il est en classe...
    const niveau = await api('scolarite')
      .patch(`/inscriptions/${ids.c}`, { niveau: 'L2' })
      .expect(409);
    expect(niveau.body.message).toMatch(/déjà dans une classe/);
    await api('scolarite')
      .patch(`/inscriptions/${ids.c}`, { anneeScolaire: '2099-2100' })
      .expect(409);
    // ... mais la même valeur, ou le statut, se modifient librement.
    await api('scolarite')
      .patch(`/inscriptions/${ids.c}`, {
        niveau: 'L1',
        anneeScolaire: libelleAnnee,
        statut: 'EN_COURS',
      })
      .expect(200);
  });

  it('affecte les cours et détecte les conflits d’emploi du temps', async () => {
    const cours = await api('scolarite').get(
      `/academique/cours?classeId=${ids.classe}`,
    );
    expect(cours.body).toHaveLength(4);
    for (const item of cours.body as Body[]) ids[item.matiere.code] = item.id;
    // Le projet du second semestre reste sans enseignant attitré.
    for (const code of ['MATH', 'ALGO', 'ANG'])
      await api('scolarite')
        .patch(`/academique/cours/${ids[code]}`, {
          enseignantId: ids.enseignant,
        })
        .expect(200);
    // La secrétaire n'est pas enseignante.
    await api('scolarite')
      .patch(`/academique/cours/${ids.PROJ}`, { enseignantId: ids.secretaire })
      .expect(400);

    const salle = await api('scolarite')
      .post('/academique/salles', { nom: 'Salle A', capacite: 40 })
      .expect(201);
    const creneau = (code: string, heureDebut: string, heureFin: string) =>
      api('scolarite').post('/academique/creneaux', {
        coursId: ids[code],
        jour: jourSemaine,
        heureDebut,
        heureFin,
        salleId: salle.body.id,
      });
    await creneau('MATH', '08:00', '10:00').expect(201);
    const conflit = await creneau('ALGO', '09:00', '11:00').expect(409);
    expect(conflit.body.message).toMatch(/a déjà/);
    await creneau('ALGO', '10:00', '12:00').expect(201);
    await creneau('ANG', '12:00', '11:00').expect(400);

    // Les heures déjà prises, pour ne proposer que des heures libres.
    const prises = await api('scolarite')
      .get(`/academique/creneaux/occupes?classeId=${ids.classe}`)
      .expect(200);
    expect(
      prises.body.map((item: Body) => [item.heureDebut, item.matiere]),
    ).toEqual([
      ['08:00', 'Matière MATH'],
      ['10:00', 'Matière ALGO'],
    ]);
    // Un cours change d'heure sans être refait, mais pas sur un autre cours.
    ids.creneauALGO = prises.body[1].id;
    const deplacer = (heureDebut: string, heureFin: string) =>
      api('scolarite').patch(`/academique/creneaux/${ids.creneauALGO}`, {
        heureDebut,
        heureFin,
      });
    await deplacer('09:00', '11:00').expect(409);
    await deplacer('13:00', '15:00').expect(200);
    await deplacer('10:00', '12:00').expect(200);

    // Les matières sans professeur se complètent sur place ; un professeur n'y voit rien.
    const sansProfesseur = async (user: string) =>
      (
        await api(user).get('/academique/tableau-de-bord').expect(200)
      ).body.aCompleter.matieresSansProfesseur.map(
        (item: Body) => item.matiere,
      );
    expect(await sansProfesseur('scolarite')).toEqual(['Matière PROJ']);
    expect(await sansProfesseur('prof')).toEqual([]);

    // L'enseignant ne voit que ses trois cours.
    const mesCours = await api('prof').get('/academique/cours');
    expect(mesCours.body).toHaveLength(3);
  });

  it('tient le cahier de textes et suit l’assiduité', async () => {
    const seance = (user: string, code: string, date: string) =>
      api(user).post('/scolarite/seances', {
        coursId: ids[code],
        date,
        heureDebut: '08:00',
        dureeMinutes: 120,
        contenu: 'Chapitre 1 : ensembles et applications',
        absents: [{ inscriptionId: ids.c }],
        horsCreneau,
      });
    const demain = new Date(maintenant.getTime() + 2 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    await seance('prof', 'MATH', demain).expect(400);
    const commencees = async () =>
      (
        await api('scolarite').get(
          `/academique/maquette?filiereId=${ids.filiere}&niveau=L1`,
        )
      ).body.unites
        .flatMap((unite: Body) => unite.matieres)
        .filter((matiere: Body) => matiere.commencee)
        .map((matiere: Body) => matiere.code);
    expect(await commencees()).toEqual([]);
    const premiere = await seance('prof', 'MATH', jour).expect(201);
    ids.seance = premiere.body.id;
    // Une matière commencée ne se retire plus : l'écran le sait d'avance.
    expect(await commencees()).toEqual(['MATH']);
    await seance('prof', 'MATH', jour).expect(409);
    // Un cours qui n'est pas le sien lui est fermé.
    await seance('prof', 'PROJ', jour).expect(403);
    // Sans enseignant affecté, pas de séance.
    await seance('scolarite', 'PROJ', jour).expect(400);
    // Sans contenu, pas de séance : le cahier de textes est obligatoire.
    await api('prof')
      .post('/scolarite/seances', {
        coursId: ids.ALGO,
        date: jour,
        heureDebut: '10:00',
        dureeMinutes: 60,
        contenu: '',
      })
      .expect(400);

    const assiduite = await api('scolarite').get(
      `/scolarite/assiduite/${ids.classe}`,
    );
    expect(assiduite.body.heuresTenues).toBe(2);
    const etudiantC = assiduite.body.etudiants.find(
      (item: Body) => item.inscriptionId === ids.c,
    );
    expect(etudiantC).toMatchObject({
      heuresInjustifiees: 2,
      taux: 100,
      alerte: true,
    });
  });

  // ---------- Notes et délibérations ----------

  const evaluation = async (user: string, code: string, type: string) => {
    const created = await api(user)
      .post('/notes/evaluations', {
        coursId: ids[code],
        type,
        libelle: `${type} ${code}`,
      })
      .expect(201);
    return created.body.id as string;
  };
  const noter = (user: string, id: string, a: number, b: number, c: number) =>
    api(user).put(`/notes/evaluations/${id}/notes`, {
      notes: [
        { inscriptionId: ids.a, valeur: a },
        { inscriptionId: ids.b, valeur: b },
        { inscriptionId: ids.c, valeur: c },
      ],
    });

  it('saisit les notes, les verrouille et délibère le premier semestre', async () => {
    const controle = await evaluation('prof', 'MATH', 'CONTROLE');
    const examen = await evaluation('prof', 'MATH', 'EXAMEN');
    // Un seul examen par matière, et pas de rattrapage avant l'examen validé.
    await api('prof')
      .post('/notes/evaluations', {
        coursId: ids.MATH,
        type: 'EXAMEN',
        libelle: 'Second examen',
      })
      .expect(409);
    await api('prof')
      .post('/notes/evaluations', {
        coursId: ids.MATH,
        type: 'RATTRAPAGE',
        libelle: 'Rattrapage',
      })
      .expect(409);
    await noter('prof', controle, 16, 10, 6).expect(200);
    // Une note ne dépasse pas le barème.
    await noter('prof', examen, 21, 8, 4).expect(400);
    await api('prof')
      .put(`/notes/evaluations/${examen}/notes`, {
        notes: [
          { inscriptionId: ids.a, valeur: 14 },
          { inscriptionId: ids.b, valeur: 8 },
        ],
      })
      .expect(200);
    // L'enseignant saisit, il ne valide pas.
    await api('prof')
      .post(`/notes/evaluations/${controle}/valider`)
      .expect(403);
    await api('scolarite')
      .post(`/notes/evaluations/${controle}/valider`)
      .expect(201);
    // Validation refusée tant qu'une note manque.
    const manque = await api('scolarite')
      .post(`/notes/evaluations/${examen}/valider`)
      .expect(409);
    expect(manque.body.message).toMatch(/Il manque la note d'un étudiant/);
    await noter('prof', examen, 14, 8, 4).expect(200);
    await api('scolarite')
      .post(`/notes/evaluations/${examen}/valider`)
      .expect(201);
    // Une fois validées, les notes sont verrouillées.
    await noter('prof', examen, 20, 20, 20).expect(409);

    const grille = await api('prof').get(`/notes/cours/${ids.MATH}`);
    expect(grille.body.etudiants.map((item: Body) => item.moyenne)).toEqual([
      14.8, 8.8, 4.8,
    ]);

    // Délibération impossible tant que tout n'est pas noté et validé.
    const tropTot = await api('scolarite')
      .post(`/deliberations/classes/${ids.classe}/semestres/1/cloturer`, {
        president: 'Pr Okemba',
      })
      .expect(409);
    expect(tropTot.body.message).toMatch(/aucun devoir ni examen/);

    for (const [code, a, b, c] of [
      ['ALGO', 12, 14, 5],
      ['ANG', 15, 9, 12],
    ] as const) {
      const id = await evaluation('scolarite', code, 'EXAMEN');
      await noter('scolarite', id, a, b, c).expect(200);
      await api('scolarite')
        .post(`/notes/evaluations/${id}/valider`)
        .expect(201);
    }

    const cloture = await api('scolarite')
      .post(`/deliberations/classes/${ids.classe}/semestres/1/cloturer`, {
        president: 'Pr Okemba',
        membres: 'M. Mabiala, Mme Ngoma',
      })
      .expect(201);
    const resultat = (cle: string) =>
      cloture.body.resultats.find(
        (item: Body) => item.inscriptionId === ids[cle],
      );
    expect(resultat('a')).toMatchObject({
      moyenne: 14.4,
      creditsAcquis: 30,
      rang: 1,
      mention: 'Bien',
      decision: 'VALIDE',
    });
    // Sous la moyenne : seuls les crédits de l'unité validée sont acquis.
    expect(resultat('b')).toMatchObject({
      moyenne: 9.73,
      creditsAcquis: 20,
      rang: 2,
      decision: 'NON_VALIDE',
    });
    expect(resultat('c')).toMatchObject({ creditsAcquis: 10, rang: 3 });
    expect(cloture.body.synthese).toMatchObject({ effectif: 3, reussis: 1 });

    // Le jury du premier semestre est proposé d'avance pour la suite.
    const second = await api('scolarite').get(
      `/deliberations/classes/${ids.classe}/semestres/2`,
    );
    expect(second.body.dernierJury).toEqual({
      president: 'Pr Okemba',
      membres: 'M. Mabiala, Mme Ngoma',
    });
    expect(second.body.manques.length).toBeGreaterThan(0);

    // Semestre délibéré : plus aucune évaluation ni note.
    await api('prof')
      .post('/notes/evaluations', {
        coursId: ids.MATH,
        type: 'CONTROLE',
        libelle: 'Trop tard',
      })
      .expect(409);
  });

  it('retient le bulletin d’un étudiant qui n’a pas soldé sa scolarité', async () => {
    await api('scolarite')
      .patch('/academique/parametres', { blocageImpayes: true })
      .expect(200);
    const bulletin = await api('scolarite')
      .get(`/deliberations/bulletins/${ids.a}/1`)
      .expect(200);
    expect(bulletin.body.resultat.detail.unites).toHaveLength(2);
    expect(bulletin.body.absences).toEqual({ total: 0, injustifiees: 0 });
    const retenu = await api('scolarite')
      .get(`/deliberations/bulletins/${ids.b}/1`)
      .expect(403);
    expect(retenu.body.message).toMatch(/Bulletin retenu : 50.000 F/);
    const tous = await api('scolarite').get(
      `/deliberations/classes/${ids.classe}/semestres/1/bulletins`,
    );
    expect(tous.body.filter((item: Body) => item.retenu)).toHaveLength(2);
  });

  it('délibère l’année, décide du passage et prépare les réinscriptions', async () => {
    const projet = await evaluation('scolarite', 'PROJ', 'EXAMEN');
    await noter('scolarite', projet, 12, 13, 6).expect(200);
    await api('scolarite')
      .post(`/notes/evaluations/${projet}/valider`)
      .expect(201);
    // Copies anonymes : le correcteur ne voit que des numéros, la table reste à la scolarité.
    const anonyme = await evaluation('scolarite', 'PROJ', 'RATTRAPAGE');
    await api('prof')
      .post(`/notes/evaluations/${anonyme}/anonymat`)
      .expect(403);
    await api('scolarite')
      .post(`/notes/evaluations/${anonyme}/anonymat`)
      .expect(201);
    await noter('scolarite', anonyme, 10, 10, 10).expect(409);
    const copies = await api('scolarite').get(
      `/notes/evaluations/${anonyme}/copies`,
    );
    expect(copies.body.copies).toHaveLength(3);
    expect(JSON.stringify(copies.body)).not.toMatch(/Akouala|inscriptionId/);
    const table = await api('scolarite').get(
      `/notes/evaluations/${anonyme}/correspondance`,
    );
    const numeroDeC = table.body.lignes.find(
      (ligne: Body) => ligne.nom === 'Compaore',
    ).numero;
    // Chaque étudiant a son code de fiche, propre à l'épreuve ; le correcteur
    // voit les codes, jamais la table qui les relie aux noms.
    const codes = table.body.lignes.map((ligne: Body) => ligne.code);
    expect(new Set(codes).size).toBe(3);
    // La scolarité note les absents par leur nom ; le correcteur voit « copie
    // absente » en face du code, sans savoir de qui il s'agit.
    await api('prof')
      .put(`/notes/evaluations/${anonyme}/absents`, { inscriptionIds: [ids.c] })
      .expect(403);
    const appel = await api('scolarite')
      .put(`/notes/evaluations/${anonyme}/absents`, { inscriptionIds: [ids.c] })
      .expect(200);
    expect(
      appel.body.etudiants.filter((etudiant: Body) => etudiant.absent),
    ).toHaveLength(1);
    const codeDeC = table.body.lignes.find(
      (ligne: Body) => ligne.nom === 'Compaore',
    ).code;
    const apresAppel = await api('scolarite').get(
      `/notes/evaluations/${anonyme}/copies`,
    );
    expect(
      apresAppel.body.copies.find((copie: Body) => copie.code === codeDeC)
        .absent,
    ).toBe(true);
    await api('scolarite')
      .put(`/notes/evaluations/${anonyme}/absents`, { inscriptionIds: [] })
      .expect(200);
    // Tableau de bord du jour : cours prévus et évaluations en attente.
    const tableau = await api('scolarite')
      .get('/academique/tableau-de-bord')
      .expect(200);
    expect(tableau.body.cours.total).toBe(tableau.body.cours.lignes.length);
    expect(Array.isArray(tableau.body.evaluations.aValider)).toBe(true);
    // La fin du premier semestre se situe à l'intérieur de l'année.
    await api('scolarite')
      .patch(`/academique/annees/${ids.annee}`, {
        finSemestre1: `${annee + 2}-01-01`,
      })
      .expect(400);
    for (const code of codes) expect(code).toMatch(/^IPAIM-\d{3}[A-HJ-NPR-Z]$/);
    expect(copies.body.copies.map((copie: Body) => copie.code).sort()).toEqual(
      [...codes].sort(),
    );
    await api('prof')
      .get(`/notes/evaluations/${anonyme}/correspondance`)
      .expect(403);
    const codeDeA = table.body.lignes.find(
      (ligne: Body) => ligne.nom !== 'Compaore',
    ).code;
    await api('scolarite')
      .put(`/notes/evaluations/${anonyme}/copies`, {
        notes: [{ code: 'IPAIM-000I', valeur: 10 }],
      })
      .expect(400);
    const parCode = await api('scolarite')
      .put(`/notes/evaluations/${anonyme}/copies`, {
        notes: [{ code: codeDeA.toLowerCase(), valeur: 11 }],
      })
      .expect(200);
    expect(
      parCode.body.copies.find((copie: Body) => copie.code === codeDeA).valeur,
    ).toBe(11);
    await api('scolarite')
      .put(`/notes/evaluations/${anonyme}/copies`, {
        notes: [{ code: codeDeA, valeur: null }],
      })
      .expect(200);
    // Anonymat obligatoire : plus aucune note ne se saisit au nom d'un étudiant.
    await api('scolarite')
      .patch('/academique/parametres', { anonymatObligatoire: true })
      .expect(200);
    const nominatif = await evaluation('scolarite', 'PROJ', 'CONTROLE');
    const refusNominatif = await noter(
      'scolarite',
      nominatif,
      10,
      10,
      10,
    ).expect(409);
    expect(refusNominatif.body.message).toMatch(/sans voir les noms/);
    await api('scolarite')
      .patch('/academique/parametres', { anonymatObligatoire: false })
      .expect(200);
    await api('scolarite')
      .delete(`/notes/evaluations/${nominatif}`)
      .expect(200);
    await api('scolarite')
      .put(`/notes/evaluations/${anonyme}/copies`, {
        notes: [{ numero: 999, valeur: 10 }],
      })
      .expect(400);
    await api('scolarite')
      .put(`/notes/evaluations/${anonyme}/copies`, {
        notes: [{ numero: numeroDeC, valeur: 5 }],
      })
      .expect(200);
    // Tant que l'anonymat n'est pas levé, la grille ne montre pas la note.
    const masquee = await api('scolarite').get(`/notes/cours/${ids.PROJ}`);
    const noteDeC = masquee.body.etudiants
      .find((item: Body) => item.inscriptionId === ids.c)
      .notes.find((item: Body) => item.evaluationId === anonyme);
    expect(noteDeC).toMatchObject({ valeur: null, masquee: true });
    // La validation lève l'anonymat ; un rattrapage moins bon ne change pas la moyenne.
    await api('scolarite')
      .post(`/notes/evaluations/${anonyme}/valider`)
      .expect(201);
    const levee = await api('scolarite').get(`/notes/cours/${ids.PROJ}`);
    expect(
      levee.body.etudiants.find((item: Body) => item.inscriptionId === ids.c),
    ).toMatchObject({ rattrapage: 5, moyenne: 6 });

    const cloturer = (semestre: number) =>
      api('scolarite').post(
        `/deliberations/classes/${ids.classe}/semestres/${semestre}/cloturer`,
        { president: 'Pr Okemba' },
      );
    // L'annuelle attend la clôture des deux semestres.
    await cloturer(0).expect(409);
    await cloturer(2).expect(201);
    await api('scolarite')
      .patch('/academique/parametres', { compensationAnnuelle: false })
      .expect(200);
    const annuelle = await cloturer(0).expect(201);
    const decision = (cle: string) =>
      annuelle.body.resultats.find(
        (item: Body) => item.inscriptionId === ids[cle],
      ).decision;
    expect([decision('a'), decision('b'), decision('c')]).toEqual([
      'ADMIS',
      'ADMIS_AVEC_DETTES',
      'AJOURNE',
    ]);
    // L'année s'appuie sur le semestre : les deux se rouvrent ensemble, et seulement si on l'a dit.
    const rouvrir = (corps: Body) =>
      api('scolarite').post(
        `/deliberations/classes/${ids.classe}/semestres/1/rouvrir`,
        { motif: 'Erreur de saisie à corriger', ...corps },
      );
    await rouvrir({}).expect(409);
    const semestreValide = await api('scolarite').get(
      `/deliberations/classes/${ids.classe}/semestres/1`,
    );
    expect(semestreValide.body.anneeValidee).toBe(true);
    const deuxRouverts = await rouvrir({ avecAnnee: true }).expect(201);
    expect(deuxRouverts.body.statut).toBe('OUVERTE');
    const anneeRouverte = await api('scolarite').get(
      `/deliberations/classes/${ids.classe}/semestres/0`,
    );
    expect(anneeRouverte.body.statut).toBe('OUVERTE');
    await cloturer(1).expect(201);
    const revalidee = await cloturer(0).expect(201);
    expect(
      revalidee.body.resultats.map((item: Body) => item.decision).sort(),
    ).toEqual(
      annuelle.body.resultats.map((item: Body) => item.decision).sort(),
    );

    // Le passage exige que l'année suivante soit ouverte.
    const tous = { inscriptionIds: [ids.a, ids.b, ids.c] };
    await api('scolarite')
      .post(`/deliberations/classes/${ids.classe}/reinscriptions`, tous)
      .expect(409);
    await api('scolarite')
      .post('/academique/annees', {
        libelle: `${annee + 1}-${annee + 2}`,
        dateDebut: `${annee + 1}-09-01`,
        dateFin: `${annee + 2}-08-31`,
      })
      .expect(201);
    const passage = await api('scolarite').get(
      `/deliberations/classes/${ids.classe}/passage`,
    );
    expect(
      passage.body.etudiants.map((item: Body) => item.niveauSuivant),
    ).toEqual(['L2', 'L2', 'L1']);
    const reinscriptions = await api('scolarite')
      .post(`/deliberations/classes/${ids.classe}/reinscriptions`, tous)
      .expect(201);
    expect(reinscriptions.body).toMatchObject({ creees: 3, ignorees: [] });
    // Relancer ne crée pas de doublon.
    const encore = await api('scolarite')
      .post(`/deliberations/classes/${ids.classe}/reinscriptions`, tous)
      .expect(201);
    expect(encore.body.creees).toBe(0);
  });

  // ---------- Crédits, redoublement, documents, calendrier ----------

  it('suit les crédits à rattraper et délivre les documents de fin d’année', async () => {
    // B passe avec une unité à repasser ; C, ajourné, garde celle qu'il a validée.
    const dettes = await api('scolarite')
      .get('/deliberations/dettes')
      .expect(200);
    expect(dettes.body.dettes).toHaveLength(1);
    const dette = dettes.body.dettes[0];
    expect(dette).toMatchObject({
      code: 'UE2',
      credits: 10,
      statut: 'DETTE',
      niveau: 'L1',
      filiere: 'Informatique',
      personne: { nom: 'Bemba' },
    });
    const passage = await api('scolarite').get(
      `/deliberations/classes/${ids.classe}/passage`,
    );
    expect(
      passage.body.etudiants.map((item: Body) => [
        item.creditsARattraper,
        item.creditsConserves,
      ]),
    ).toEqual([
      [0, 0],
      [10, 0],
      [0, 10],
    ]);

    const rattraper = (user: string, note: number) =>
      api(user).post(`/deliberations/dettes/${dette.id}/rattrapage`, {
        date: jour,
        session: 'Session de septembre',
        notes: [{ code: 'ANG', note }],
      });
    await rattraper('prof', 15).expect(403);
    // Une note moins bonne que l'ancienne ne change rien : la dette reste due.
    const rate = await rattraper('scolarite', 8).expect(201);
    expect(rate.body).toMatchObject({ statut: 'DETTE' });
    expect(rate.body.tentatives).toHaveLength(1);
    const acquise = await rattraper('scolarite', 13).expect(201);
    expect(acquise.body).toMatchObject({
      statut: 'ACQUISE',
      mode: 'RATTRAPAGE',
    });
    expect(Number(acquise.body.moyenne)).toBe(13);
    await rattraper('scolarite', 14).expect(409);
    const restantes = await api('scolarite').get('/deliberations/dettes');
    expect(restantes.body.dettes).toHaveLength(0);
    const rattrapees = await api('scolarite').get(
      '/deliberations/dettes?statut=RATTRAPEES',
    );
    expect(rattrapees.body.dettes).toHaveLength(1);
    // Un rattrapage passé s'appuie sur la délibération : elle ne se rouvre plus.
    const rouverte = await api('scolarite')
      .post(`/deliberations/classes/${ids.classe}/semestres/0/rouvrir`, {
        motif: 'Tentative après rattrapage',
      })
      .expect(409);
    expect(rouverte.body.message).toMatch(/rattrapage/);
    // L'écran le sait d'avance : il ne propose pas de les rouvrir.
    const figes = await api('scolarite').get(
      `/deliberations/classes/${ids.classe}/semestres/0`,
    );
    expect(figes.body.rattrapageNote).toBe(true);

    // Relevé annuel : les deux semestres, le résultat, et ce qui reste dû.
    const releve = await api('scolarite')
      .get(`/deliberations/releves/${ids.a}`)
      .expect(200);
    expect(releve.body).toMatchObject({
      finDeCycle: false,
      diplomable: false,
      dettes: [],
      effectif: 3,
      resultat: { decision: 'ADMIS', creditsAcquis: 60 },
    });
    expect(releve.body.semestres).toHaveLength(2);
    expect(releve.body.semestres[0].unites[0]).toMatchObject({
      code: 'UE1',
      statut: 'ACQUISE',
    });
    // Scolarité non soldée : le relevé est retenu comme le bulletin.
    await api('scolarite').get(`/deliberations/releves/${ids.b}`).expect(403);
    const tous = await api('scolarite').get(
      `/deliberations/classes/${ids.classe}/releves`,
    );
    expect(tous.body.filter((item: Body) => item.retenu)).toHaveLength(2);
  });

  it('date les maquettes par année et dispense le redoublant des unités acquises', async () => {
    const annees = await api('scolarite').get('/academique/annees');
    ids.annee2 = annees.body.find(
      (item: Body) => item.libelle === `${annee + 1}-${annee + 2}`,
    ).id;
    // La nouvelle année est repartie des maquettes de la précédente.
    const maquette = (anneeId: string) =>
      api('scolarite').get(
        `/academique/maquette?filiereId=${ids.filiere}&niveau=L1&anneeId=${anneeId}`,
      );
    const suivante = await maquette(ids.annee2);
    expect(suivante.body.unites).toHaveLength(3);
    const ue1 = suivante.body.unites.find((item: Body) => item.code === 'UE1');
    expect(ue1.matieres).toHaveLength(2);
    // La modifier ne touche pas celle de l'année d'avant.
    await api('scolarite')
      .patch(`/academique/unites/${ue1.id}`, { nom: 'Unité UE1 revue' })
      .expect(200);
    const origine = await maquette(ids.annee);
    expect(
      origine.body.unites.find((item: Body) => item.code === 'UE1').nom,
    ).toBe('Unité UE1');

    const classe = await api('scolarite')
      .post('/academique/classes', {
        anneeAcademiqueId: ids.annee2,
        filiereId: ids.filiere,
        niveau: 'L1',
      })
      .expect(201);
    ids.classe2 = classe.body.id;
    // C redouble : sa réinscription porte déjà la filière du référentiel.
    const candidats = await api('scolarite').get(
      `/academique/classes/${ids.classe2}/candidats`,
    );
    expect(candidats.body).toHaveLength(1);
    expect(candidats.body[0]).toMatchObject({
      correspond: true,
      personne: { nom: 'Compaore' },
    });
    ids.c2 = candidats.body[0].id;
    await api('scolarite')
      .post(`/academique/classes/${ids.classe2}/affectations`, {
        inscriptionIds: [ids.c2],
      })
      .expect(201);
    const cours = await api('scolarite').get(
      `/academique/cours?classeId=${ids.classe2}`,
    );
    for (const item of cours.body) ids[`${item.matiere.code}2`] = item.id;

    // L'unité d'anglais est acquise depuis l'an dernier : rien à noter pour lui.
    const anglais = await api('scolarite').get(`/notes/cours/${ids.ANG2}`);
    expect(anglais.body.etudiants[0].dispense).toBe(true);
    const maths = await api('scolarite').get(`/notes/cours/${ids.MATH2}`);
    expect(maths.body.etudiants[0].dispense).toBe(false);
    const examen = async (code: string, valeur?: number) => {
      const created = await api('scolarite')
        .post('/notes/evaluations', {
          coursId: ids[`${code}2`],
          type: 'EXAMEN',
          libelle: `Examen ${code}`,
        })
        .expect(201);
      if (valeur !== undefined)
        await api('scolarite')
          .put(`/notes/evaluations/${created.body.id}/notes`, {
            notes: [{ inscriptionId: ids.c2, valeur }],
          })
          .expect(200);
      await api('scolarite')
        .post(`/notes/evaluations/${created.body.id}/valider`)
        .expect(201);
    };
    await examen('MATH', 14);
    await examen('ALGO', 10);
    // Validée sans note : le seul étudiant de la classe en est dispensé.
    await examen('ANG');
    const semestre = await api('scolarite')
      .get(`/deliberations/classes/${ids.classe2}/semestres/1`)
      .expect(200);
    expect(semestre.body.problemes).toEqual([]);
    const ligne = semestre.body.resultats[0];
    expect(
      ligne.detail.unites.find((item: Body) => item.code === 'UE2'),
    ).toMatchObject({ validee: true, acquise: libelleAnnee, moyenne: 12 });
    expect(ligne).toMatchObject({
      decision: 'VALIDE',
      creditsAcquis: 30,
      moyenne: 12.67,
    });
  });

  it('tient le calendrier des épreuves et refuse les conflits', async () => {
    const salles = await api('scolarite').get('/academique/salles');
    const date = `${annee + 1}-11-10`;
    const epreuve = (libelle: string, heureDebut?: string, heureFin?: string) =>
      api('scolarite').post('/notes/evaluations', {
        coursId: ids.PROJ2,
        type: 'CONTROLE',
        libelle,
        date,
        heureDebut,
        heureFin,
        salleId: salles.body[0].id,
        surveillant: 'M. Mabiala',
      });
    await epreuve('Devoir 1', '08:00', '10:00').expect(201);
    // Une heure sans l'autre ne veut rien dire.
    await epreuve('Devoir bancal', '08:00').expect(400);
    const conflit = await epreuve('Devoir 2', '09:00', '11:00').expect(409);
    expect(conflit.body.message).toMatch(/La classe a déjà « Devoir 1 »/);
    const second = await epreuve('Devoir 2', '10:00', '12:00').expect(201);
    // Déplacer une épreuve repasse par le même contrôle.
    await api('scolarite')
      .patch(`/notes/evaluations/${second.body.id}`, { heureDebut: '09:30' })
      .expect(409);
    const calendrier = await api('scolarite')
      .get(`/notes/calendrier?anneeId=${ids.annee2}`)
      .expect(200);
    expect(calendrier.body.sansDate).toBe(3);
    expect(
      calendrier.body.epreuves.map((item: Body) => [
        item.libelle,
        item.heureDebut,
        item.salle,
        item.conflits.length,
      ]),
    ).toEqual([
      ['Devoir 1', '08:00', 'Salle A', 0],
      ['Devoir 2', '10:00', 'Salle A', 0],
    ]);
    await api('rh').get('/notes/calendrier').expect(403);
  });

  it('ouvre de nouveaux niveaux, copie et importe des maquettes, rapproche les filières', async () => {
    const niveaux = await api('scolarite').get('/academique/niveaux');
    expect(niveaux.body.map((item: Body) => item.code)).toEqual(['L1', 'L2']);
    const troisieme = {
      code: 'l3',
      libelle: 'Troisième année',
      cycle: 'Licence',
      rang: 3,
      diplome: 'Licence',
    };
    await api('prof').post('/academique/niveaux', troisieme).expect(403);
    const l3 = await api('scolarite')
      .post('/academique/niveaux', troisieme)
      .expect(201);
    expect(l3.body.code).toBe('L3');
    // Deux niveaux ne partagent pas le même rang d'un cycle.
    await api('scolarite')
      .post('/academique/niveaux', { ...troisieme, code: 'LX' })
      .expect(409);
    // Un niveau qui a des classes cette année le dit, et ne se ferme pas.
    const connus = await api('scolarite').get('/academique/niveaux');
    const niveauDe = (code: string) =>
      connus.body.find((item: Body) => item.code === code);
    expect(niveauDe('L1').classes).toBeGreaterThan(0);
    expect(niveauDe('L3').classes).toBe(0);
    await api('scolarite')
      .patch(`/academique/niveaux/${niveauDe('L1').id}`, { actif: false })
      .expect(409);

    // Le nouveau niveau s'inscrit ; un niveau inconnu est refusé.
    const inscrire = (niveau: string, filiere: string) =>
      api('scolarite').post('/inscriptions', {
        nouvellePersonne: { nom: `Etudiant ${niveau}`, prenom: 'Test' },
        anneeScolaire: `${annee + 1}-${annee + 2}`,
        niveau,
        filiere,
      });
    await inscrire('M9', 'Informatique').expect(400);
    const liee = await inscrire('L3', ' informatique ').expect(201);
    expect(liee.body).toMatchObject({
      niveau: 'L3',
      filiere: 'Informatique',
      filiereId: ids.filiere,
    });
    // Une faute de frappe reste un texte libre, proposé au rapprochement.
    const fautive = await inscrire('L3', 'Informatiqe').expect(201);
    expect(fautive.body.filiereId).toBeNull();
    const aRapprocher = await api('scolarite').get(
      '/academique/filieres/rapprochement',
    );
    expect(aRapprocher.body).toEqual([
      {
        texte: 'Informatiqe',
        inscriptions: 1,
        suggestion: { id: ids.filiere, nom: 'Informatique' },
      },
    ]);
    const rapprochement = await api('scolarite')
      .post('/academique/filieres/rapprochement', {
        texte: 'Informatiqe',
        filiereId: ids.filiere,
      })
      .expect(201);
    expect(rapprochement.body.rapprochees).toBe(1);
    const reste = await api('scolarite').get(
      '/academique/filieres/rapprochement',
    );
    expect(reste.body).toEqual([]);

    // Une filière courte s'arrête avant la fin du cycle.
    const courte = await api('scolarite')
      .patch(`/academique/filieres/${ids.filiere}`, { niveauFinal: 'L2' })
      .expect(200);
    expect(courte.body.niveauFinal).toBe('L2');
    await api('scolarite')
      .patch(`/academique/filieres/${ids.filiere}`, { niveauFinal: 'Z9' })
      .expect(400);

    // Tronc commun : une unité copiée vers une autre filière, sur deux niveaux.
    const reseaux = await api('scolarite')
      .post('/academique/filieres', { code: 'RES', nom: 'Réseaux' })
      .expect(201);
    const copier = () =>
      api('scolarite')
        .post('/academique/maquette/copier', {
          source: {
            anneeId: ids.annee2,
            filiereId: ids.filiere,
            niveau: 'L1',
          },
          cibles: [
            { filiereId: reseaux.body.id, niveau: 'L1' },
            { filiereId: reseaux.body.id, niveau: 'L3' },
          ],
          unites: ['UE1'],
        })
        .expect(201);
    expect((await copier()).body).toMatchObject({
      maquettes: 2,
      unites: 2,
      matieres: 4,
    });
    // Recopier n'écrase ni ne double rien.
    expect((await copier()).body).toMatchObject({
      unites: 0,
      matieres: 0,
      dejaPresentes: 2,
    });

    const importer = (lignes: Body[]) =>
      api('scolarite').post('/academique/maquette/importer', {
        anneeAcademiqueId: ids.annee2,
        filiereId: reseaux.body.id,
        niveau: 'L2',
        lignes,
      });
    const unite = {
      semestre: 1,
      codeUnite: 'UEA',
      nomUnite: 'Bases des réseaux',
      credits: 30,
    };
    const refuse = await importer([
      { ...unite, codeMatiere: 'M1', nomMatiere: 'Matière 1' },
      { ...unite, codeUnite: 'UEB', semestre: 3 },
    ]).expect(400);
    expect(refuse.body.message).toBe('Ligne 2. Le semestre : écrivez 1 ou 2');
    // Le numéro est celui de la ligne dans la feuille Excel, quand il est connu.
    const enDouble = await importer([
      { ...unite, numero: 6, codeMatiere: 'M1', nomMatiere: 'Matière 1' },
      { ...unite, numero: 9, codeMatiere: 'M1', nomMatiere: 'Matière 1' },
    ]).expect(400);
    expect(enDouble.body.message).toBe(
      'Ligne 9. La matière « Matière 1 » est écrite deux fois dans « Bases des réseaux »',
    );
    const importe = await importer([
      {
        ...unite,
        codeMatiere: 'M1',
        nomMatiere: 'Matière 1',
        coefficient: '2,5',
        volumeHoraire: 40,
      },
      { codeUnite: 'UEA', codeMatiere: 'M2', nomMatiere: 'Matière 2' },
    ]).expect(201);
    expect(importe.body).toMatchObject({ unites: 1, matieres: 2 });
    const maquettes = await api('scolarite').get(
      `/academique/maquettes?anneeId=${ids.annee2}`,
    );
    expect(maquettes.body.maquettes).toEqual(
      expect.arrayContaining([
        { filiereId: reseaux.body.id, niveau: 'L2', unites: 1, credits: 30 },
        { filiereId: reseaux.body.id, niveau: 'L3', unites: 1, credits: 20 },
      ]),
    );
  });

  // ---------- Paie ----------

  it('calcule la paie à partir des contrats, des heures de cours et des absences', async () => {
    const mois = maintenant.getUTCMonth() + 1;
    const periode = await api('paie')
      .post('/paie/periodes', { annee, mois })
      .expect(201);
    ids.periode = periode.body.id;
    await api('paie').post('/paie/periodes', { annee, mois }).expect(409);
    const bulletin = (employe: string) =>
      periode.body.bulletins.find(
        (item: Body) => item.employeId === ids[employe],
      );
    // 260 000 moins deux jours d'absence ; CNSS salariale de 4 %.
    expect(bulletin('secretaire')).toMatchObject({
      brut: '240000',
      totalRetenues: '9600',
      net: '230400',
      chargesPatronales: '48672',
    });
    // Vacataire : deux heures de cours déclarées au cahier de textes, payées
    // à la séance, sans CNSS ni charges patronales.
    expect(bulletin('enseignant')).toMatchObject({
      heuresVacation: '2',
      brut: '10000',
      totalRetenues: '0',
      net: '10000',
      chargesPatronales: '0',
    });
    expect(periode.body.totaux).toMatchObject({
      brut: 250000,
      net: 240400,
      coutTotal: 298672,
    });

    // Une avance saisie à la main diminue le net, puis est retirée.
    const avance = await api('paie')
      .patch(`/paie/bulletins/${bulletin('secretaire').id}`, {
        ajustements: { AVANCE: 30000 },
      })
      .expect(200);
    expect(avance.body.totaux.net).toBe(210400);
    await api('paie')
      .patch(`/paie/bulletins/${bulletin('secretaire').id}`, {
        ajustements: { INCONNUE: 5 },
      })
      .expect(400);
    await api('paie')
      .patch(`/paie/bulletins/${bulletin('secretaire').id}`, {
        ajustements: {},
      })
      .expect(200);

    // Celui qui prépare ne valide pas.
    const soi = await api('paie')
      .post(`/paie/periodes/${ids.periode}/valider`)
      .expect(403);
    expect(soi.body.message).toMatch(/préparé cette paie/);
    await api('rh').post(`/paie/periodes/${ids.periode}/valider`).expect(403);
    const validee = await api('valideurPaie')
      .post(`/paie/periodes/${ids.periode}/valider`)
      .expect(201);
    expect(validee.body.statut).toBe('VALIDEE');
  });

  it('fige les heures et les absences d’un mois dont la paie est validée', async () => {
    await api('prof')
      .post('/scolarite/seances', {
        coursId: ids.ALGO,
        date: jour,
        heureDebut: '10:00',
        dureeMinutes: 120,
        contenu: 'Introduction aux algorithmes',
        horsCreneau,
      })
      .expect(409);
    await api('rh')
      .post(`/rh/employes/${ids.secretaire}/absences`, { date: jour, jours: 1 })
      .expect(409);
    const presences = await api('rh')
      .get(`/rh/pointage/personnel?date=${jour}`)
      .expect(200);
    expect(
      presences.body.lignes.find(
        (item: Body) => item.employe.id === ids.secretaire,
      ).paieFaite,
    ).toBe(true);
    await api('paie')
      .post(`/paie/periodes/${ids.periode}/recalculer`)
      .expect(409);

    // L'appel d'un cours payé se corrige encore ; ses heures, non.
    const seance = `/scolarite/seances/${ids.seance}`;
    const corrige = await api('prof')
      .patch(seance, {
        dureeMinutes: 120,
        absents: [{ inscriptionId: ids.a }],
      })
      .expect(200);
    expect(corrige.body.absences).toHaveLength(1);
    await api('prof')
      .patch(seance, { absents: [{ inscriptionId: ids.c }] })
      .expect(200);
    await api('scolarite').patch(seance, { dureeMinutes: 60 }).expect(409);
    await api('scolarite').delete(seance).expect(409);
    const jourDit = `/rh/pointage/enseignants?date=${jour}`;
    const feuille = await api('scolarite').get(jourDit).expect(200);
    const ligne = (corps: Body, id: string) =>
      [...corps.lignes, ...corps.exceptionnelles].find((item: Body) =>
        [item.id, item.seance?.id, item.creneauId].includes(id),
      );
    expect(ligne(feuille.body, ids.seance).heuresFigees).toBe(true);
    if (horsCreneau) return;

    // Un cours oublié : l'administration note sa présence, l'appel se fait ensuite.
    const duJour = await api('prof')
      .get('/enseignant/cours-du-jour')
      .expect(200);
    if (duJour.body.date.slice(0, 10) === jour)
      expect(
        duJour.body.cours.map((item: Body) => Boolean(item.presenceAttendue)),
      ).toEqual([false, true]);
    const creneauId = ids.creneauALGO;
    const venu = await api('scolarite')
      .post('/rh/pointage/enseignants/presence', { creneauId, date: jour })
      .expect(201);
    expect(ligne(venu.body, creneauId)).toMatchObject({
      etat: 'PRESENT',
      heuresFigees: false,
    });
    await api('scolarite')
      .delete(`/rh/pointage/enseignants/${creneauId}?date=${jour}`)
      .expect(200);
  });

  it('retrouve les bulletins de paie depuis la fiche de l’agent', async () => {
    const fiche = await api('rh')
      .get(`/rh/employes/${ids.secretaire}`)
      .expect(200);
    const [dernier] = fiche.body.bulletins as Body[];
    expect(dernier).toMatchObject({
      brut: '240000',
      totalRetenues: '9600',
      net: '230400',
      periode: { mois: maintenant.getUTCMonth() + 1, statut: 'VALIDEE' },
    });
    // Le bulletin complet, tel qu'il s'imprime.
    const complet = await api('paie')
      .get(`/paie/bulletins/${dernier.id}`)
      .expect(200);
    expect(complet.body.numero).toBe(dernier.numero);
    expect(complet.body.employe.id).toBe(ids.secretaire);
    expect(complet.body.periode.annee).toBe(annee);
    expect((complet.body.lignes as Body[]).length).toBeGreaterThan(0);
  });

  // ---------- Comptabilité ----------

  const ecritures = async () =>
    (await api('comptable').get('/comptabilite/journal?limit=100')).body
      .data as Body[];

  it('génère les écritures depuis la gestion, sans doublon, et suit une réouverture', async () => {
    const premieres = await ecritures();
    const encaissement = premieres.find(
      (item) => item.sourceType === 'PAIEMENT',
    )!;
    expect(
      encaissement.lignes.map((ligne: Body) => [
        ligne.compte.numero,
        Number(ligne.debit),
        Number(ligne.credit),
      ]),
    ).toEqual([
      ['571', 50000, 0],
      ['7062', 0, 50000],
    ]);
    expect(premieres.filter((item) => item.sourceType === 'PAIE')).toHaveLength(
      1,
    );
    // Une seconde consultation ne recrée rien.
    expect(await ecritures()).toHaveLength(premieres.length);

    // Paie rouverte : son écriture est contre-passée, pas effacée.
    await api('valideurPaie')
      .post(`/paie/periodes/${ids.periode}/rouvrir`, {
        motif: 'Vérification avant versement',
      })
      .expect(201);
    const apres = await ecritures();
    expect(apres.filter((item) => item.sourceType === 'EXTOURNE')).toHaveLength(
      1,
    );
    expect(
      apres.find((item) => item.sourceType === 'PAIE')!.extourneParId,
    ).toBeTruthy();

    await api('valideurPaie')
      .post(`/paie/periodes/${ids.periode}/valider`)
      .expect(201);
    await api('paie')
      .post(`/paie/periodes/${ids.periode}/payer`, {
        datePaiement: jour,
        modePaiement: 'VIREMENT',
      })
      .expect(201);
    // Une paie versée ne se rouvre plus.
    await api('valideurPaie')
      .post(`/paie/periodes/${ids.periode}/rouvrir`, {
        motif: 'Tentative après versement',
      })
      .expect(409);

    const balance = await api('comptable').get('/comptabilite/balance');
    expect(balance.body.totaux.debit).toBe(balance.body.totaux.credit);
    const etats = await api('comptable').get('/comptabilite/etats');
    expect(etats.body.resultat).toMatchObject({
      totalProduits: 50000,
      totalCharges: 298672,
      resultat: -248672,
    });
    expect(etats.body.tresorerie).toMatchObject({
      caisse: 50000,
      banque: -240400,
      dettesPersonnel: 0,
      dettesSociales: 58272,
    });
    expect(etats.body.bilan.totalActif).toBe(etats.body.bilan.totalPassif);

    const grandLivre = await api('comptable').get(
      '/comptabilite/grand-livre?compte=661',
    );
    expect(grandLivre.body.solde).toBe(250000);
  });

  it('encadre les écritures manuelles : équilibre, validation, extourne', async () => {
    const saisie = (credit: number) =>
      api('comptable').post('/comptabilite/ecritures', {
        journal: 'OD',
        date: jour,
        libelle: 'Don reçu en espèces',
        lignes: [
          { compte: '571', debit: 1000 },
          { compte: '758', credit },
        ],
      });
    const desequilibre = await saisie(900).expect(400);
    expect(desequilibre.body.message).toMatch(/doivent être égaux/);
    const brouillon = await saisie(1000).expect(201);
    expect(brouillon.body.statut).toBe('BROUILLON');
    // Un brouillon ne compte pas dans les états.
    const avant = await api('comptable').get('/comptabilite/etats');
    expect(avant.body.tresorerie.caisse).toBe(50000);
    await api('comptable')
      .post(`/comptabilite/ecritures/${brouillon.body.id}/valider`)
      .expect(201);
    // Validée, elle est définitive : ni suppression, ni modification.
    await api('comptable')
      .delete(`/comptabilite/ecritures/${brouillon.body.id}`)
      .expect(409);
    await api('comptable')
      .post(`/comptabilite/ecritures/${brouillon.body.id}/extourner`, {
        motif: 'Saisie en double',
      })
      .expect(201);
    const apres = await api('comptable').get('/comptabilite/etats');
    expect(apres.body.tresorerie.caisse).toBe(50000);
    // Une écriture issue de la gestion ne se contre-passe pas à la main.
    const automatique = (await ecritures()).find(
      (item) => item.sourceType === 'PAIEMENT',
    )!;
    await api('comptable')
      .post(`/comptabilite/ecritures/${automatique.id}/extourner`, {
        motif: 'Tentative manuelle',
      })
      .expect(403);
    await api('rh').get('/comptabilite/journal').expect(403);
  });

  it('impute la paie sur le budget de sa catégorie', async () => {
    const categories = await api('rh').get('/finances/categories');
    const salaires = (categories.body as Body[]).find((item) =>
      /Salaires/.test(item.nom),
    )!;
    await api('rh')
      .patch('/rh/parametres', { categoriePaieId: salaires.id })
      .expect(200);
    await api('gestionnaire')
      .post('/finances/exercices', {
        libelle: String(annee),
        dateDebut: `${annee}-01-01`,
        dateFin: `${annee}-12-31`,
      })
      .expect(201);
    const budget = await api('gestionnaire').get('/finances/budget');
    const ligne = (budget.body.lignes as Body[]).find(
      (item) => item.categorieId === salaires.id,
    );
    expect(ligne).toMatchObject({ paye: '298672.00', engage: '0.00' });
    // Les encaissements de l'exercice apparaissent en face des dépenses.
    expect(budget.body.totaux.recettes).toBe('50000.00');
  });

  // ---------- Statistiques, archivage, clôture ----------

  it('produit les statistiques académiques', async () => {
    const stats = await api('scolarite').get(
      `/deliberations/statistiques?anneeId=${ids.annee}`,
    );
    expect(stats.body.effectifs).toMatchObject({
      inscrits: 3,
      actifs: 3,
      enClasse: 3,
    });
    expect(stats.body.effectifs.parFiliere).toEqual([
      { libelle: 'Informatique', total: 3 },
    ]);
    expect(stats.body.reussite[0].annuel).toMatchObject({
      effectif: 3,
      reussis: 2,
      taux: 66.7,
      admisAvecDettes: 1,
      ajournes: 1,
    });
    expect(stats.body.enseignement).toMatchObject({
      cours: 4,
      coursSansEnseignant: 1,
      heuresPrevues: 120,
      heuresFaites: 2,
    });
    expect(stats.body.evolution).toHaveLength(2);
    expect(stats.body.effectifs.parPole).toEqual([
      { libelle: 'Sans pôle', total: 3 },
    ]);
    expect(stats.body.reussiteParPole).toEqual([
      { pole: 'Sans pôle', effectif: 3, reussis: 2, taux: 66.7 },
    ]);
    // La dette de l'année a été rattrapée.
    expect(stats.body.dettes).toEqual({ etudiants: 0, unites: 0, credits: 0 });
    await api('rh').get('/deliberations/statistiques').expect(403);
  });

  it('archive les pièces numérisées selon les droits du dossier', async () => {
    const ajout = await api('scolarite')
      .upload(`/documents/INSCRIPTION/${ids.a}`, {
        categorie: 'Acte de naissance',
      })
      .expect(201);
    expect(ajout.body).toHaveLength(1);
    await api('comptable').get(`/documents/INSCRIPTION/${ids.a}`).expect(403);
    await api('scolarite')
      .upload(`/documents/EMPLOYE/${ids.secretaire}`, { categorie: 'Contrat' })
      .expect(403);
    await api('rh')
      .upload(`/documents/EMPLOYE/${ids.secretaire}`, { categorie: 'Contrat' })
      .expect(201);
    // Le retrait d'une pièce archivée est motivé.
    await api('scolarite').delete(`/documents/${ajout.body[0].id}`).expect(400);
    const retrait = await api('scolarite')
      .delete(`/documents/${ajout.body[0].id}`, {
        motif: 'Mauvais document numérisé',
      })
      .expect(200);
    expect(retrait.body).toHaveLength(0);
  });

  // ---------- Présences du personnel et paie à l'échéance ----------

  it('émarge sur le créneau, paie les heures à l’échéance et pointe le personnel', async () => {
    // Le mois précédent, pour une paie encore libre.
    const precedent = new Date(
      Date.UTC(maintenant.getUTCFullYear(), maintenant.getUTCMonth() - 1, 15),
    );
    if (precedent.getUTCFullYear() !== annee) return;
    if (precedent.getUTCDay() === 0) precedent.setUTCDate(16);
    const mois = precedent.getUTCMonth() + 1;
    const date = precedent.toISOString().slice(0, 10);
    const debutMois = `${date.slice(0, 8)}01`;

    // Tarif négocié : 2 400 F pour 1 h 30, payé tous les trois mois.
    const vacataire = await api('rh')
      .post('/rh/employes', {
        nom: 'Tarif',
        prenom: 'Negocie',
        categorie: 'ENSEIGNANT_VACATAIRE',
        fonction: "Enseignant d'anglais",
        dateEmbauche: '2020-01-01',
      })
      .expect(201);
    const contrat = await api('rh')
      .post(`/rh/employes/${vacataire.body.id}/contrats`, {
        type: 'VACATION',
        dateDebut: debutMois,
        tarifMontant: 2400,
        tarifMinutes: 90,
        periodicitePaie: 'TRIMESTRIEL',
      })
      .expect(201);
    expect(contrat.body.contrats[0]).toMatchObject({
      tauxHoraire: '1600',
      tarifMontant: '2400',
      tarifMinutes: 90,
      periodicitePaie: 'TRIMESTRIEL',
    });
    await api('scolarite')
      .patch(`/academique/cours/${ids.ANG}`, {
        enseignantId: vacataire.body.id,
      })
      .expect(200);
    const creneau = await api('scolarite')
      .post('/academique/creneaux', {
        coursId: ids.ANG,
        jour: precedent.getUTCDay(),
        heureDebut: '14:00',
        heureFin: '15:30',
      })
      .expect(201);

    // Une séance ne s'émarge pas en dehors de son créneau.
    const seance = (heureDebut: string, extra: Body = {}) =>
      api('scolarite').post('/scolarite/seances', {
        coursId: ids.ANG,
        date,
        heureDebut,
        dureeMinutes: 90,
        contenu: 'Unit 1 : introductions',
        ...extra,
      });
    const refus = await seance('13:00').expect(400);
    expect(refus.body.message).toMatch(/n'est pas prévu/);

    // Émargement par la scolarité, sur le créneau du jour uniquement.
    const feuille = await api('scolarite').get(
      `/rh/pointage/enseignants?date=${date}`,
    );
    const ligne = (corps: Body) =>
      corps.lignes.find((item: Body) => item.creneauId === creneau.body.id);
    expect(ligne(feuille.body).etat).toBe('A_POINTER');
    const lendemain = new Date(precedent.getTime() + 86_400_000)
      .toISOString()
      .slice(0, 10);
    await api('scolarite')
      .post('/rh/pointage/enseignants/presence', {
        creneauId: creneau.body.id,
        date: lendemain,
      })
      .expect(400);
    const absent = await api('scolarite')
      .post('/rh/pointage/enseignants/absence', {
        creneauId: creneau.body.id,
        date,
      })
      .expect(201);
    expect(ligne(absent.body).etat).toBe('ABSENT');
    const present = await api('scolarite')
      .post('/rh/pointage/enseignants/presence', {
        creneauId: creneau.body.id,
        date,
      })
      .expect(201);
    expect(ligne(present.body)).toMatchObject({
      etat: 'PRESENT',
      absence: null,
      seance: { dureeMinutes: 90, cahierRempli: false },
    });
    await api('scolarite')
      .post('/rh/pointage/enseignants/absence', {
        creneauId: creneau.body.id,
        date,
      })
      .expect(409);
    // La déclaration complète la séance émargée, sans la doubler.
    await seance('14:00').expect(201);
    const complete = await api('scolarite').get(
      `/rh/pointage/enseignants?date=${date}`,
    );
    expect(ligne(complete.body).seance.cahierRempli).toBe(true);
    await seance('14:00').expect(409);

    // Paie du mois : l'échéance trimestrielle n'est pas tombée.
    const periode = await api('paie')
      .post('/paie/periodes', { annee, mois })
      .expect(201);
    const bulletin = (corps: Body) =>
      corps.bulletins.find(
        (item: Body) => item.employeId === vacataire.body.id,
      );
    expect(bulletin(periode.body)).toBeUndefined();
    expect(
      periode.body.echeances.find(
        (item: Body) => item.employe.id === vacataire.body.id,
      ),
    ).toMatchObject({
      periodicitePaie: 'TRIMESTRIEL',
      heures: 1.5,
      montant: 2400,
      avancee: false,
    });
    // La RH décide de verser ces heures dans cette paie, puis se ravise.
    const avancee = await api('paie')
      .post(`/paie/periodes/${periode.body.id}/echeances`, {
        employeId: vacataire.body.id,
      })
      .expect(201);
    expect(bulletin(avancee.body)).toMatchObject({
      heuresVacation: '1.5',
      tauxHoraire: '1600',
      brut: '2400',
    });
    const remise = await api('paie')
      .post(`/paie/periodes/${periode.body.id}/echeances`, {
        employeId: vacataire.body.id,
        payer: false,
      })
      .expect(201);
    expect(bulletin(remise.body)).toBeUndefined();

    // Pointage d'un administratif : retard au-delà de la tolérance.
    const pointage = await api('rh')
      .put(`/rh/pointage/personnel/${ids.secretaire}`, {
        date,
        heureArrivee: '08:30',
        heureDepart: '15:00',
      })
      .expect(200);
    expect(
      pointage.body.lignes.find(
        (item: Body) => item.employe.id === ids.secretaire,
      ),
    ).toMatchObject({
      etat: 'PRESENT',
      retardMinutes: 30,
      departAnticipeMinutes: 60,
    });
    // Un enseignant émarge par créneau, pas à la journée.
    await api('rh')
      .put(`/rh/pointage/personnel/${vacataire.body.id}`, {
        date,
        heureArrivee: '08:00',
      })
      .expect(400);

    // Augmentation : un avenant, l'ancien salaire reste dans l'historique.
    const fiche = await api('rh').get(`/rh/employes/${ids.secretaire}`);
    const actif = fiche.body.contrats.find(
      (item: Body) => item.statut === 'ACTIF',
    );
    const augmente = await api('rh')
      .post(`/rh/contrats/${actif.id}/augmentation`, {
        dateEffet: jour,
        salaireBase: 300000,
        motif: 'Ancienneté',
      })
      .expect(201);
    expect(augmente.body.contrats[0]).toMatchObject({
      statut: 'ACTIF',
      salaireBase: '300000',
    });
    expect(augmente.body.contrats[1].motifFin).toMatch(/Révision/);
  });

  // ---------- Formulaire public des futurs étudiants ----------

  it('réunit un pôle en tronc commun et partage un cours entre plusieurs classes', async () => {
    const pole = await api('admin')
      .post('/academique/poles', { nom: 'Pôle du tronc commun' })
      .expect(201);
    const filiere = async (code: string, nom: string, extra: Body = {}) =>
      (
        await api('admin')
          .post('/academique/filieres', {
            code,
            nom,
            poleId: pole.body.id,
            ...extra,
          })
          .expect(201)
      ).body.id as string;
    const filiereA = await filiere('TCFA', 'Filière commune A');
    await filiere('TCFB', 'Filière commune B');
    // Un tronc commun appartient forcément à un pôle.
    await api('admin')
      .post('/academique/filieres', {
        code: 'TCX',
        nom: 'Tronc sans pôle',
        troncCommun: true,
      })
      .expect(400);
    const tronc = await filiere('TC-TST', 'Tronc commun test', {
      troncCommun: true,
    });
    const tronc2 = await filiere('TC-TS2', 'Tronc commun deux', {
      troncCommun: true,
    });
    // Même matière dans les deux maquettes de tronc commun.
    for (const filiereId of [tronc, tronc2]) {
      const ue = await api('admin')
        .post('/academique/unites', {
          filiereId,
          niveau: 'L1',
          semestre: 1,
          code: 'TCU1',
          nom: 'Unité transversale',
          credits: 30,
        })
        .expect(201);
      await api('admin')
        .post('/academique/matieres', {
          ueId: ue.body.id,
          code: 'ANGC',
          nom: 'Anglais commun',
          coefficient: 1,
          volumeHoraire: 30,
        })
        .expect(201);
    }
    const classe = async (filiereId: string) =>
      (
        await api('admin')
          .post('/academique/classes', {
            anneeAcademiqueId: ids.annee,
            filiereId,
            niveau: 'L1',
          })
          .expect(201)
      ).body.id as string;
    const classeTronc = await classe(tronc);
    const classeTronc2 = await classe(tronc2);

    // Les étudiants des filières du pôle sont proposés ; chacun garde sa filière.
    const inscrire = async (nom: string, nomFiliere: string) =>
      (
        await api('admin')
          .post('/inscriptions', {
            nouvellePersonne: { nom, prenom: 'Tronc' },
            anneeScolaire: libelleAnnee,
            niveau: 'L1',
            filiere: nomFiliere,
          })
          .expect(201)
      ).body.id as string;
    const etudiantA = await inscrire('Commun-A', 'Filière commune A');
    const etudiantB = await inscrire('Commun-B', 'Filière commune B');
    const candidats = (
      await api('admin')
        .get(`/academique/classes/${classeTronc}/candidats`)
        .expect(200)
    ).body as Body[];
    expect(
      candidats.filter((item) => [etudiantA, etudiantB].includes(item.id)),
    ).toEqual([
      expect.objectContaining({ correspond: true }),
      expect.objectContaining({ correspond: true }),
    ]);
    expect(candidats.find((item) => item.id === etudiantA)!.filiere).toBe(
      'Filière commune A',
    );
    await api('admin')
      .post(`/academique/classes/${classeTronc}/affectations`, {
        inscriptionIds: [etudiantA, etudiantB],
      })
      .expect(201);
    const apres = (await api('admin').get(`/inscriptions/${etudiantA}`)).body;
    expect(apres).toMatchObject({
      classeId: classeTronc,
      filiereId: filiereA,
      filiere: 'Filière commune A',
    });
    // Un tronc commun n'a pas de tarif : il n'apparaît pas dans la grille.
    const parametres = (
      await api('admin').get('/frais-scolarite/parametres').expect(200)
    ).body;
    expect(parametres.filieres.some((item: Body) => item.id === tronc)).toBe(
      false,
    );

    // Cours commun : un créneau, un enseignant, plusieurs classes.
    const coursDe = async (classeId: string) =>
      (
        (
          await api('admin')
            .get(`/academique/cours?classeId=${classeId}`)
            .expect(200)
        ).body as Body[]
      ).find((item) => item.matiere.code === 'ANGC')!.id as string;
    const cours1 = await coursDe(classeTronc);
    const cours2 = await coursDe(classeTronc2);
    const communs = (
      await api('admin').get(`/academique/cours/${cours1}/communs`).expect(200)
    ).body as Body[];
    expect(communs.map((item) => item.id)).toContain(cours2);
    const prof = await api('rh')
      .post('/rh/employes', {
        nom: 'Commun',
        prenom: 'Prof',
        categorie: 'ENSEIGNANT_VACATAIRE',
        fonction: 'Enseignant',
        dateEmbauche: '2020-01-01',
      })
      .expect(201);
    await api('admin')
      .patch(`/academique/cours/${cours1}`, { enseignantId: prof.body.id })
      .expect(200);

    const veille = new Date();
    veille.setUTCDate(veille.getUTCDate() - 1);
    if (veille.getUTCDay() === 0) veille.setUTCDate(veille.getUTCDate() - 1);
    const jour = veille.getUTCDay();
    const creneau = await api('admin')
      .post('/academique/creneaux', {
        coursId: cours1,
        jour,
        heureDebut: '18:00',
        heureFin: '19:30',
        coursLies: [cours2],
      })
      .expect(201);
    // Sans le lien, la même heure serait un conflit pour l'enseignant.
    const conflit = await api('admin')
      .post('/academique/creneaux', {
        coursId: cours2,
        jour,
        heureDebut: '18:30',
        heureFin: '19:00',
      })
      .expect(409);
    expect(conflit.body.message).toMatch(/professeur/i);
    const grille = (
      await api('admin')
        .get(`/academique/emploi-du-temps?classeId=${classeTronc2}`)
        .expect(200)
    ).body as Body[];
    expect(grille[0]).toMatchObject({
      heureDebut: '18:00',
      communAvec: ['TC-TST L1'],
      cours: { enseignant: { id: prof.body.id } },
    });

    // Émargé une fois pour toutes ses classes, compté une fois pour l'enseignant.
    const date = veille.toISOString().slice(0, 10);
    if (veille.getUTCFullYear() === annee) {
      const feuille = await api('scolarite')
        .post('/rh/pointage/enseignants/presence', {
          creneauId: creneau.body.id,
          date,
        })
        .expect(201);
      const lignes = (feuille.body.lignes as Body[]).filter(
        (item) => item.heureDebut === '18:00',
      );
      expect(lignes).toHaveLength(1);
      expect(lignes[0]).toMatchObject({
        commun: true,
        classe: 'TC-TS2 L1 · TC-TST L1',
        etat: 'PRESENT',
      });
      const recap = (
        await api('scolarite')
          .get(
            `/rh/pointage/enseignants/recapitulatif?annee=${veille.getUTCFullYear()}&mois=${veille.getUTCMonth() + 1}`,
          )
          .expect(200)
      ).body;
      expect(
        recap.lignes.find((item: Body) => item.employe.id === prof.body.id),
      ).toMatchObject({ seances: 1, heuresFaites: 1.5 });
      await api('scolarite')
        .delete(`/rh/pointage/enseignants/${creneau.body.id}?date=${date}`)
        .expect(200);
    }

    // Retirer un cours commun le retire pour toutes ses classes.
    await api('admin')
      .delete(`/academique/creneaux/${creneau.body.id}`)
      .expect(200);
    expect(
      (
        await api('admin')
          .get(`/academique/emploi-du-temps?classeId=${classeTronc2}`)
          .expect(200)
      ).body,
    ).toHaveLength(0);
    // Sortis de la classe, ils retrouvent leur filière intacte (et l'année reste clôturable).
    for (const etudiant of [etudiantA, etudiantB])
      await api('admin')
        .delete(`/academique/classes/${classeTronc}/affectations/${etudiant}`)
        .expect(200);
    expect(
      (await api('admin').get(`/inscriptions/${etudiantA}`)).body.filiereId,
    ).toBe(filiereA);
  });

  it('répartit un tronc commun dans les filières en gardant le semestre déjà délibéré', async () => {
    const pole = await api('admin')
      .post('/academique/poles', { nom: 'Pôle à répartir' })
      .expect(201);
    const filiere = async (code: string, nom: string, extra: Body = {}) =>
      (
        await api('admin')
          .post('/academique/filieres', {
            code,
            nom,
            poleId: pole.body.id,
            ...extra,
          })
          .expect(201)
      ).body.id as string;
    const filiereA = await filiere('REPA', 'Filière répartie A');
    await filiere('REPB', 'Filière répartie B');
    const tronc = await filiere('TC-REP', 'Tronc commun réparti', {
      troncCommun: true,
    });
    const maquette = async (
      filiereId: string,
      semestre: number,
      code: string,
      matiere: string,
    ) => {
      const ue = await api('admin')
        .post('/academique/unites', {
          filiereId,
          niveau: 'L1',
          semestre,
          code,
          nom: `Unité ${code}`,
          credits: 30,
        })
        .expect(201);
      await api('admin')
        .post('/academique/matieres', {
          ueId: ue.body.id,
          code: matiere,
          nom: `Matière ${matiere}`,
          coefficient: 1,
          volumeHoraire: 30,
        })
        .expect(201);
    };
    // Le tronc commun porte le semestre 1 ; la filière A, le semestre 2.
    await maquette(tronc, 1, 'RU1', 'RM1');
    await maquette(filiereA, 2, 'RU2', 'RM2');
    const classeTronc = (
      await api('admin')
        .post('/academique/classes', {
          anneeAcademiqueId: ids.annee,
          filiereId: tronc,
          niveau: 'L1',
        })
        .expect(201)
    ).body.id as string;
    const inscrire = async (nom: string, nomFiliere: string) =>
      (
        await api('admin')
          .post('/inscriptions', {
            nouvellePersonne: { nom, prenom: 'Reparti' },
            anneeScolaire: libelleAnnee,
            niveau: 'L1',
            filiere: nomFiliere,
          })
          .expect(201)
      ).body as Body;
    const etudiantA = await inscrire('Reparti-A', 'Filière répartie A');
    const etudiantB = await inscrire('Reparti-B', 'Filière répartie B');
    await api('admin')
      .post(`/academique/classes/${classeTronc}/affectations`, {
        inscriptionIds: [etudiantA.id, etudiantB.id],
      })
      .expect(201);

    // Notes du semestre 1, dans le tronc commun.
    const noter = async (classeId: string, code: string, notes: Body[]) => {
      const coursId = (
        (
          await api('admin')
            .get(`/academique/cours?classeId=${classeId}`)
            .expect(200)
        ).body as Body[]
      ).find((item) => item.matiere.code === code)!.id;
      const evaluation = await api('admin')
        .post('/notes/evaluations', {
          coursId,
          type: 'EXAMEN',
          libelle: `Examen ${code}`,
        })
        .expect(201);
      await api('admin')
        .put(`/notes/evaluations/${evaluation.body.id}/notes`, { notes })
        .expect(200);
      await api('admin')
        .post(`/notes/evaluations/${evaluation.body.id}/valider`)
        .expect(201);
    };
    await noter(classeTronc, 'RM1', [
      { inscriptionId: etudiantA.id, valeur: 14 },
      { inscriptionId: etudiantB.id, valeur: 9 },
    ]);

    // Pas de départ tant que le semestre noté n'est pas délibéré.
    let repartition = (
      await api('admin')
        .get(`/academique/classes/${classeTronc}/repartition`)
        .expect(200)
    ).body;
    const ligneA = () =>
      repartition.etudiants.find(
        (item: Body) => item.inscriptionId === etudiantA.id,
      );
    expect(ligneA().bloque).toMatch(/semestre 1/);
    await api('admin')
      .post(`/academique/classes/${classeTronc}/repartition`, {
        inscriptionIds: [etudiantA.id],
      })
      .expect(201)
      .expect((reponse) => expect(reponse.body.deplaces).toBe(0));
    await api('admin')
      .post(`/deliberations/classes/${classeTronc}/semestres/1/cloturer`, {
        president: 'Jury du tronc commun',
      })
      .expect(201);

    // Chacun vers la classe de sa filière, créée au besoin ; B reste.
    repartition = (
      await api('admin')
        .get(`/academique/classes/${classeTronc}/repartition`)
        .expect(200)
    ).body;
    expect(ligneA()).toMatchObject({
      filiere: 'Filière répartie A',
      bloque: null,
      destination: { nom: 'REPA L1', creee: true },
    });
    const reparti = await api('admin')
      .post(`/academique/classes/${classeTronc}/repartition`, {
        inscriptionIds: [etudiantA.id],
      })
      .expect(201);
    expect(reparti.body).toMatchObject({ deplaces: 1, ignores: [] });
    const apres = (await api('admin').get(`/inscriptions/${etudiantA.id}`))
      .body;
    expect(apres.filiereId).toBe(filiereA);
    expect(apres.classeId).not.toBe(classeTronc);
    const classeA = apres.classeId as string;

    // Le parcours retrace les deux classes, avec le motif du changement.
    const parcours = (
      await api('admin')
        .get(`/deliberations/etudiants/${apres.personneId}/parcours`)
        .expect(200)
    ).body;
    const annee = parcours.annees.find(
      (item: Body) => item.inscriptionId === etudiantA.id,
    );
    expect(annee.historique.map((item: Body) => item.classe.nom)).toEqual([
      'TC-REP L1',
      'REPA L1',
    ]);
    expect(annee.historique[0].au).toBeTruthy();
    expect(annee.historique[1]).toMatchObject({
      au: null,
      motif: 'Fin du tronc commun TC-REP L1',
    });
    // Seules sa filière et le tronc commun de son pôle lui sont proposés.
    const possibles = (
      await api('admin')
        .get(`/academique/inscriptions/${etudiantA.id}/classes-possibles`)
        .expect(200)
    ).body;
    expect(possibles.classes.map((item: Body) => item.nom)).toEqual([
      'TC-REP L1',
    ]);
    await api('admin')
      .post(`/academique/inscriptions/${etudiantA.id}/changer-classe`, {
        classeId: ids.classe,
      })
      .expect(400);

    // Semestre 2 dans la classe de sa filière.
    await noter(classeA, 'RM2', [{ inscriptionId: etudiantA.id, valeur: 12 }]);
    await api('admin')
      .post(`/deliberations/classes/${classeA}/semestres/2/cloturer`, {
        president: 'Jury de la filière',
      })
      .expect(201);
    // Son bulletin du semestre 1 est retrouvé dans le tronc commun (ici retenu
    // pour scolarité non soldée : la recherche a donc abouti).
    const bulletin = await api('admin')
      .get(`/deliberations/bulletins/${etudiantA.id}/1`)
      .expect(403);
    expect(bulletin.body.message).toMatch(/scolarit/i);
    const suivi = (
      await api('admin')
        .get(`/deliberations/etudiants/${apres.personneId}/parcours`)
        .expect(200)
    ).body.annees.find((item: Body) => item.inscriptionId === etudiantA.id);
    expect(suivi.semestres.map((item: Body) => item.semestre)).toEqual([1, 2]);
    // L'année réunit le semestre 1 (tronc commun) et le semestre 2 (filière).
    const annuel = await api('admin')
      .post(`/deliberations/classes/${classeA}/semestres/0/cloturer`, {
        president: 'Jury de la filière',
      })
      .expect(201);
    const resultatA = annuel.body.resultats.find(
      (item: Body) => item.inscriptionId === etudiantA.id,
    );
    expect(
      resultatA.detail.semestres.map((item: Body) => item.semestre),
    ).toEqual([1, 2]);
    expect(resultatA.creditsTotal).toBe(60);
    // B est resté au tronc commun : son année s'y délibère.
    await api('admin')
      .post(`/deliberations/classes/${classeTronc}/semestres/0/cloturer`, {
        president: 'Jury du tronc commun',
      })
      .expect(201);
  });

  it('reçoit les lycéens par le formulaire public, sans rien exposer', async () => {
    const serveur = app.getHttpServer();
    const options = await request(serveur)
      .get('/enregistrements/options')
      .expect(200);
    expect(options.body.classes).toContain('Terminale');
    const fiche = {
      nom: 'Ngoma',
      prenom: 'Grâce-Divine',
      sexe: 'F',
      dateNaissance: `${annee - 18}-03-14`,
      ecole: 'Lycée Savorgnan de Brazza',
      classe: 'Terminale',
      serie: 'D',
      tuteurNom: 'Ngoma',
      tuteurPrenom: 'Paul',
      tuteurTelephone: '06 600 11 22',
      filiereSouhaitee: 'Génie civil',
    };
    const envoyer = (corps: Body) =>
      request(serveur).post('/enregistrements').send(corps);
    // Sans connexion : l'envoi est accepté et ne renvoie aucune donnée.
    const recu = await envoyer(fiche).expect(200);
    expect(recu.body).toEqual({ enregistre: true });
    // Saisie invalide ou hostile : refusée.
    const refus = await envoyer({
      ...fiche,
      nom: '<script>alert(1)</script>',
    }).expect(400);
    expect(refus.body.message).toMatch(/n'est pas accepté/);
    // Robot qui remplit le champ caché : réponse normale, rien d'enregistré.
    await envoyer({ ...fiche, prenom: 'Robot', site: 'http://spam' }).expect(
      200,
    );
    // Le même élève qui renvoie le formulaire ne crée pas de doublon.
    await envoyer({ ...fiche, serie: 'C' }).expect(200);
    await envoyer({
      ...fiche,
      prenom: 'Junior',
      sexe: 'M',
      filiereSouhaitee: 'Informatique de gestion',
    }).expect(200);
    // Une classe entière passe depuis la même adresse ; au-delà de quarante
    // envois en dix minutes, l'origine est freinée.
    for (let envoi = 5; envoi < 40; envoi += 1)
      await envoyer({ ...fiche, site: 'http://spam' }).expect(200);
    await envoyer(fiche).expect(429);

    // La liste est réservée à l'administration.
    await request(serveur).get('/futurs-etudiants').expect(401);
    await api('prof').get('/futurs-etudiants').expect(403);
    const liste = await api('admin').get('/futurs-etudiants').expect(200);
    expect(liste.body.meta.total).toBe(2);
    const grace = liste.body.data.find(
      (item: Body) => item.prenom === 'Grâce-Divine',
    );
    expect(grace).toMatchObject({
      nom: 'NGOMA',
      serie: 'C',
      tuteurTelephone: '066001122',
      contacte: false,
    });
    expect(grace.origine).toBeUndefined();
    const synthese = await api('admin')
      .get('/futurs-etudiants/synthese')
      .expect(200);
    expect(synthese.body).toMatchObject({ total: 2, filles: 1, aContacter: 2 });
    const contacte = await api('admin')
      .patch(`/futurs-etudiants/${grace.id}`, { contacte: true })
      .expect(200);
    expect(contacte.body.contacte).toBe(true);
    await api('admin').delete(`/futurs-etudiants/${grace.id}`).expect(200);
    // Un envoi public n'entre pas dans le journal d'audit.
    const journal = await api('admin').get('/audit/actions?limit=200');
    expect(JSON.stringify(journal.body)).not.toMatch(/enregistrements/);
  });

  it('clôture l’année académique et la rend définitive', async () => {
    const annees = await api('scolarite').get('/academique/annees');
    expect(
      annees.body.find((item: Body) => item.id === ids.annee).resultatsAttendus,
    ).toBe(0);
    await api('scolarite')
      .patch(`/academique/annees/${ids.annee}`, { statut: 'CLOTUREE' })
      .expect(200);
    await api('scolarite')
      .post('/academique/creneaux', {
        coursId: ids.ANG,
        jour: 3,
        heureDebut: '08:00',
        heureFin: '10:00',
      })
      .expect(409);
    await api('scolarite')
      .post(`/deliberations/classes/${ids.classe}/semestres/0/rouvrir`, {
        motif: 'Tentative après clôture',
      })
      .expect(409);
  });

  // ---------- Sauvegarde ----------

  it('sauvegarde la base et vérifie qu’elle se restaure à l’identique', async () => {
    await api('comptable').post('/sauvegardes').expect(403);
    const sauvegarde = await api('admin').post('/sauvegardes').expect(201);
    expect(sauvegarde.body).toMatchObject({
      statut: 'REUSSIE',
      declenchement: 'MANUEL',
    });
    expect(sauvegarde.body.lignes).toBeGreaterThan(100);
    const test = await api('admin')
      .post(`/sauvegardes/${sauvegarde.body.id}/test`)
      .expect(201);
    expect(test.body.resultat).toMatch(/Restauration réussie/);
    expect(test.body.reussi).toBe(true);
    const liste = await api('admin').get('/sauvegardes');
    expect(liste.body).toMatchObject({ enRetard: false });
    expect(liste.body.sauvegardes[0]).toMatchObject({ disponible: true });
    expect(liste.body.dernierTest.resultat).toMatch(/Restauration réussie/);
    const fichier = await api('admin')
      .get(`/sauvegardes/${sauvegarde.body.id}/fichier`)
      .expect(200);
    expect(fichier.headers['content-type']).toMatch(/gzip/);
  });

  // ---------- Saisies faites hors ligne ----------

  it('reprend l’heure et l’identifiant d’une saisie faite hors ligne', async () => {
    const saisie = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const demande = await api('admin')
      .post('/demandes-bourse', {
        nouvellePersonne: { nom: 'Horsligne', prenom: 'Etu' },
        niveauDemande: 'PREMIERE_ANNEE',
        filiereSouhaitee: 'Informatique',
      })
      .set('X-Saisie-Le', saisie)
      .expect(201);
    expect(demande.body.dateDepot).toBe(saisie);

    // Deux versements identiques saisis hors ligne : deux paiements distincts.
    const versement = {
      demandeBourseId: demande.body.id,
      montant: 5000,
      typePaiement: 'FRAIS_DEPOT',
    };
    const premier = '0b5f6c1e-8a0d-4c8e-9d57-3f1a2b4c5d6e';
    const second = '7c9e2d3f-1b4a-4e6f-8a7b-9c0d1e2f3a4b';
    for (const identifiant of [premier, second]) {
      const paiement = await api('admin')
        .post('/paiements', versement)
        .set('X-Saisie-Le', saisie)
        .set('X-Identifiant-Local', identifiant)
        .expect(201);
      // Le reçu remis hors ligne garde sa référence et sa date.
      expect(paiement.body).toMatchObject({
        id: identifiant,
        datePaiement: saisie,
      });
    }
    // Un renvoi du même enregistrement ne l'encaisse pas une seconde fois.
    await api('admin')
      .post('/paiements', versement)
      .set('X-Identifiant-Local', premier)
      .expect(201);
    const paiements = await api('admin').get(
      `/demandes-bourse/${demande.body.id}/paiements`,
    );
    expect(paiements.body).toHaveLength(2);

    // Une date invraisemblable est ignorée : le serveur garde son heure.
    const futur = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const enLigne = await api('admin')
      .post('/paiements', versement)
      .set('X-Saisie-Le', futur)
      .expect(201);
    expect(enLigne.body.datePaiement).not.toBe(futur);
  });

  it('refuse une modification hors ligne sur une fiche changée entre-temps', async () => {
    const personne = await api('admin')
      .post('/personnes', {
        nom: 'Conflit',
        prenom: 'Test',
        dateNaissance: '2005-03-04',
        telephone: '07 00 00 00 99',
      })
      .expect(201);
    const id = personne.body.id as string;
    // La version connue de l'appareil figure dans les listes qu'il télécharge.
    const liste = await api('admin').get('/personnes?q=Conflit');
    const connue = liste.body.data[0].modifieLe as string;
    expect(connue).toBeTruthy();

    // Un collègue modifie la fiche en ligne.
    const collegue = await api('admin')
      .patch(`/personnes/${id}`, { quartier: 'Centre' })
      .expect(200);
    await api('admin')
      .patch(`/personnes/${id}`, { quartier: 'Hors ligne' })
      .set('X-Version-Connue', connue)
      .expect(409);
    // À partir de la version à jour, la modification passe.
    await api('admin')
      .patch(`/personnes/${id}`, { quartier: 'Hors ligne' })
      .set('X-Version-Connue', collegue.body.modifieLe)
      .expect(200);
  });

  it('signale les personnes semblables sans confondre les homonymes', async () => {
    const doublons = (query: string) =>
      api('admin').get(`/personnes/doublons?nom=conflit&prenom=TEST${query}`);
    const semblable = await doublons('&dateNaissance=2005-03-04');
    expect(semblable.body).toHaveLength(1);
    // Même nom, autre date de naissance et autre téléphone : un homonyme.
    const homonyme = await doublons(
      '&dateNaissance=2001-01-01&telephone=0611111111',
    );
    expect(homonyme.body).toHaveLength(0);
    // Le téléphone seul suffit à rapprocher, espaces ignorés.
    expect((await doublons('&telephone=0700000099')).body).toHaveLength(1);
    expect(
      (await doublons(`&exclure=${semblable.body[0].id}`)).body,
    ).toHaveLength(0);
    // Un agent sans accès aux personnes ni aux dossiers n'interroge pas ce fichier.
    await api('rh').get('/personnes/doublons?nom=a&prenom=b').expect(403);
  });

  it('indique les dossiers modifiés depuis le dernier téléchargement', async () => {
    const complet = await api('admin').get('/synchronisation/changements');
    expect(complet.body.complet).toBe(true);

    const depuis = complet.body.horodatage as string;
    const calme = await api('admin').get(
      `/synchronisation/changements?depuis=${encodeURIComponent(depuis)}`,
    );
    expect(calme.body).toMatchObject({ complet: false, inscriptions: [] });

    // Un paiement suffit à signaler son dossier, même daté d'une saisie passée.
    const finance = await api('admin').get(`/inscriptions/${ids.b}/finance`);
    await api('admin')
      .post('/paiements', {
        inscriptionId: ids.b,
        elementDossierId: finance.body.obligations[0].id,
        montant: 1000,
        typePaiement: 'FRAIS_INSCRIPTION',
      })
      .set('X-Saisie-Le', new Date(Date.now() - 86_400_000).toISOString())
      .expect(201);
    const apres = await api('admin').get(
      `/synchronisation/changements?depuis=${encodeURIComponent(depuis)}`,
    );
    expect(apres.body.inscriptions).toEqual([ids.b]);
    // Sans droit sur les dossiers, la liste reste vide.
    const rh = await api('rh').get(
      `/synchronisation/changements?depuis=${encodeURIComponent(depuis)}`,
    );
    expect(rh.body.inscriptions).toEqual([]);
  });

  it('annule un paiement saisi par erreur sans rien effacer', async () => {
    const finance = async () =>
      (await api('admin').get(`/inscriptions/${ids.b}/finance`)).body
        .obligations[0] as Body;
    const avant = await finance();
    const paiement = await api('admin')
      .post('/paiements', {
        inscriptionId: ids.b,
        elementDossierId: avant.id,
        montant: 2000,
        typePaiement: 'FRAIS_INSCRIPTION',
      })
      .expect(201);
    const annulation = `/paiements/${paiement.body.id}/annulation`;

    // Encaisser ne donne pas le droit d'annuler, et un motif est exigé.
    await api('scolarite')
      .post(annulation, { motif: 'Mauvais étudiant' })
      .expect(403);
    await api('admin').post(annulation, { motif: 'non' }).expect(400);

    const annule = await api('admin')
      .post(annulation, { motif: 'Saisi sur le mauvais étudiant' })
      .expect(201);
    expect(annule.body).toMatchObject({
      typePaiement: 'ANNULATION',
      annulePaiementId: paiement.body.id,
      motif: 'Saisi sur le mauvais étudiant',
    });
    expect(Number(annule.body.montant)).toBe(-2000);
    // Une seule annulation par paiement, et une annulation ne s'annule pas.
    await api('admin')
      .post(annulation, { motif: 'Seconde tentative' })
      .expect(409);
    await api('admin')
      .post(`/paiements/${annule.body.id}/annulation`, {
        motif: 'Annuler une annulation',
      })
      .expect(400);

    // Le reste à payer revient à sa valeur, le journal garde les deux lignes.
    expect((await finance()).resteAPayer).toBe(avant.resteAPayer);
    const journal = (await api('admin').get('/paiements')).body as Body[];
    expect(journal.find((item) => item.id === paiement.body.id)).toMatchObject({
      annule: true,
    });

    // La comptabilité contre-passe l'encaissement sur le même produit.
    const reference = (annule.body.id as string).slice(0, 8).toUpperCase();
    const ecriture = (
      await api('comptable').get('/comptabilite/journal?limit=100')
    ).body.data.find((item: Body) => item.reference === reference) as Body;
    expect(
      ecriture.lignes.map((ligne: Body) => [
        ligne.compte.numero,
        Number(ligne.debit),
        Number(ligne.credit),
      ]),
    ).toEqual([
      ['7062', 2000, 0],
      ['571', 0, 2000],
    ]);
  });

  it('encaisse avec un mode de paiement, un caissier et un numéro de reçu suivi', async () => {
    const obligation = (
      await api('admin').get(`/inscriptions/${ids.b}/finance`)
    ).body.obligations[0] as Body;
    const verser = (modePaiement?: string) =>
      api('scolarite').post('/paiements', {
        inscriptionId: ids.b,
        elementDossierId: obligation.id,
        montant: 500,
        typePaiement: 'FRAIS_INSCRIPTION',
        modePaiement,
      });
    await verser('TROC').expect(400);
    const mobile = await verser('MOBILE_MONEY').expect(201);
    const especes = await verser().expect(201);

    const journal = (await api('admin').get('/paiements')).body as Body[];
    const ligne = (id: string) => journal.find((item) => item.id === id)!;
    expect(ligne(mobile.body.id)).toMatchObject({
      modePaiement: 'MOBILE_MONEY',
      saisiParNom: 'scolarite',
    });
    expect(ligne(especes.body.id).modePaiement).toBe('ESPECES');
    // Deux reçus consécutifs portent deux numéros qui se suivent.
    const rang = (id: string) =>
      Number((ligne(id).numeroRecu as string).split('-').pop());
    expect(ligne(mobile.body.id).numeroRecu).toMatch(/^RC-\d{4}-\d{6}$/);
    expect(rang(especes.body.id)).toBe(rang(mobile.body.id) + 1);

    // La recherche rapide retrouve un reçu par son numéro, sans renvoyer tout le journal.
    const numero = ligne(mobile.body.id).numeroRecu as string;
    const trouves = (
      await api('scolarite').get(
        `/paiements?q=${encodeURIComponent(numero.toLowerCase())}&limit=5`,
      )
    ).body as Body[];
    expect(trouves.map((item) => item.id)).toEqual([mobile.body.id]);
    const parNom = (
      await api('scolarite').get(
        `/paiements?q=${encodeURIComponent(ligne(mobile.body.id).personne.nom as string)}&limit=2`,
      )
    ).body as Body[];
    expect(parNom.length).toBeGreaterThan(0);
    expect(parNom.length).toBeLessThanOrEqual(2);

    // Le mobile money n'entre pas dans la caisse.
    const reference = (mobile.body.id as string).slice(0, 8).toUpperCase();
    const ecriture = (
      await api('comptable').get('/comptabilite/journal?limit=100')
    ).body.data.find((item: Body) => item.reference === reference) as Body;
    expect(ecriture.journal).toBe('MM');
    expect(ecriture.lignes[0].compte.numero).toBe('552');

    // Deux versements simultanés ne dépassent jamais le reste à payer.
    const reste = Number(
      (await api('admin').get(`/inscriptions/${ids.b}/finance`)).body
        .obligations[0].resteAPayer,
    );
    const simultanes = await Promise.all(
      [1, 2].map(() =>
        api('admin').post('/paiements', {
          inscriptionId: ids.b,
          elementDossierId: obligation.id,
          montant: reste,
          typePaiement: 'FRAIS_INSCRIPTION',
        }),
      ),
    );
    expect(simultanes.map((reponse) => reponse.status).sort()).toEqual([
      201, 400,
    ]);
  });

  it('ferme un exercice sans y laisser entrer d’écriture après coup', async () => {
    const demande = await api('admin')
      .post('/demandes-bourse', {
        nouvellePersonne: { nom: 'Cloture', prenom: 'Etu' },
        niveauDemande: 'PREMIERE_ANNEE',
        filiereSouhaitee: 'Informatique',
      })
      .expect(201);
    const verser = async (montant: number) =>
      (
        (
          await api('admin')
            .post('/paiements', {
              demandeBourseId: demande.body.id,
              montant,
              typePaiement: 'FRAIS_DEPOT',
            })
            .expect(201)
        ).body.id as string
      )
        .slice(0, 8)
        .toUpperCase();
    const ecritureDe = async (reference: string) =>
      (
        await api('comptable').get('/comptabilite/journal?limit=100')
      ).body.data.find((item: Body) => item.reference === reference) as Body;
    const exercice = (
      (await api('gestionnaire').get('/finances/exercices')).body as Body[]
    ).find(
      (item) =>
        new Date(item.dateDebut) <= new Date() &&
        new Date(item.dateFin) >= new Date(),
    )!;

    expect(exercice.depensesEnCours).toBe(0);

    // Encaissé avant la clôture, pas encore passé en comptabilité : la clôture l'y fait entrer.
    const avant = await verser(700);
    await api('gestionnaire')
      .patch(`/finances/exercices/${exercice.id}`, { cloture: true })
      .expect(200);
    const dansExercice = await ecritureDe(avant);
    expect(dansExercice.libelle).not.toContain('année de budget terminée');
    expect(dansExercice.exerciceId).toBe(exercice.id);

    // Encaissé après : l'écriture existe, mais plus dans l'exercice fermé.
    const apres = await ecritureDe(await verser(800));
    expect(apres.libelle).toContain('année de budget terminée');
    expect(apres.exerciceId).toBeNull();

    await api('gestionnaire')
      .patch(`/finances/exercices/${exercice.id}`, { cloture: false })
      .expect(200);
  });

  it('organise les filières en pôles, sans rien figer', async () => {
    const pole = await api('scolarite')
      .post('/academique/poles', { nom: 'Pôle Santé', description: 'Essai' })
      .expect(201);
    await api('scolarite')
      .post('/academique/poles', { nom: 'pôle santé' })
      .expect(409);
    const filiere = await api('scolarite')
      .post('/academique/filieres', {
        code: 'SI',
        nom: 'Soins infirmiers',
        poleId: pole.body.id,
      })
      .expect(201);
    expect(filiere.body.pole.nom).toBe('Pôle Santé');
    await api('scolarite')
      .post('/academique/filieres', {
        code: 'XX',
        nom: 'Sans pôle',
        poleId: 'inconnu',
      })
      .expect(404);
    // Sans droit sur la structure, on ne touche à rien.
    await api('rh').post('/academique/poles', { nom: 'Interdit' }).expect(403);

    // L'organisation de départ se charge une fois, puis ne recrée rien.
    const premier = await api('scolarite')
      .post('/academique/poles/structure-type', {})
      .expect(201);
    expect(premier.body.poles).toBe(4);
    const second = await api('scolarite')
      .post('/academique/poles/structure-type', {})
      .expect(201);
    expect(second.body).toEqual({ poles: 0, filieres: 0, rattachees: 0 });
    const poles = (await api('scolarite').get('/academique/poles'))
      .body as Body[];
    const industriel = poles.find((item) => item.nom === 'Pôle Industriel')!;
    expect(industriel.filieres).toHaveLength(7);
    expect(
      poles.reduce((total, item) => total + item.filieres.length, 0),
    ).toBeGreaterThanOrEqual(33);

    // Tout reste modifiable : renommer un pôle, déplacer ou détacher une filière.
    await api('scolarite')
      .patch(`/academique/poles/${pole.body.id}`, {
        nom: 'Pôle Santé et Social',
      })
      .expect(200);
    const deplacee = await api('scolarite')
      .patch(`/academique/filieres/${filiere.body.id}`, {
        poleId: industriel.id,
      })
      .expect(200);
    expect(deplacee.body.pole.nom).toBe('Pôle Industriel');
    const detachee = await api('scolarite')
      .patch(`/academique/filieres/${filiere.body.id}`, { poleId: null })
      .expect(200);
    expect(detachee.body.pole).toBeNull();
  });

  it('corrige le niveau, les filières et l’école d’une demande de bourse', async () => {
    const releve = await api('admin')
      .post('/elements-requis', {
        nom: 'Relevé de notes de première année',
        categorie: 'DOCUMENT',
        contexte: 'BOURSE',
        niveauApplicable: 'DEUXIEME_ANNEE',
      })
      .expect(201);
    const demande = await api('admin')
      .post('/demandes-bourse', {
        nouvellePersonne: { nom: 'Correction', prenom: 'Etu' },
        niveauDemande: 'PREMIERE_ANNEE',
        filiereSouhaitee: 'Informatique',
      })
      .expect(201);
    const path = `/demandes-bourse/${demande.body.id}/informations`;
    const pieces = (corps: Body) =>
      (corps.elementsDossier as Body[]).map((item) => item.elementRequisId);
    expect(pieces(demande.body)).not.toContain(releve.body.id);

    // Sans le droit sur les bourses, rien ne se modifie.
    await api('scolarite')
      .patch(path, { filiereSouhaitee: 'Génie civil' })
      .expect(403);
    await api('admin').patch(path, {}).expect(400);
    await api('admin').patch(path, { filiereSouhaitee: '  ' }).expect(400);

    const corrigee = await api('admin')
      .patch(path, {
        niveauDemande: 'DEUXIEME_ANNEE',
        filiereSouhaitee: 'Génie civil',
        filiereSecondaireSouhaitee: 'Informatique',
        ecoleOrigine: 'Lycée Savorgnan',
      })
      .expect(200);
    expect(corrigee.body).toMatchObject({
      niveauDemande: 'DEUXIEME_ANNEE',
      filiereSouhaitee: 'Génie civil',
      filiereSecondaireSouhaitee: 'Informatique',
      ecoleOrigine: 'Lycée Savorgnan',
    });
    // Le nouveau niveau apporte ses propres pièces.
    expect(pieces(corrigee.body)).toContain(releve.body.id);

    // Une demande de bourse ne reçoit que des frais de dépôt (compte 7061) :
    // des « frais d'inscription » y fausseraient la comptabilité (7062).
    const nature = await api('admin')
      .post('/paiements', {
        demandeBourseId: demande.body.id,
        montant: 1000,
        typePaiement: 'FRAIS_INSCRIPTION',
      })
      .expect(400);
    expect(nature.body.message).toMatch(/frais de dépôt/i);
    // Une fois de l'argent reçu, le niveau est figé ; le reste se corrige encore.
    await api('admin')
      .post('/paiements', {
        demandeBourseId: demande.body.id,
        montant: 1000,
        typePaiement: 'FRAIS_DEPOT',
      })
      .expect(201);
    const fige = await api('admin')
      .patch(path, { niveauDemande: 'PREMIERE_ANNEE' })
      .expect(409);
    expect(fige.body.message).toMatch(/niveau ne peut plus changer/);
    await api('admin')
      .patch(path, { ecoleOrigine: null, niveauDemande: 'DEUXIEME_ANNEE' })
      .expect(200);
  });

  it('édite les cartes d’étudiant et ne reconnaît que les siennes au contrôle', async () => {
    const editer = (inscriptionIds: string[], renouveler = false) =>
      api('scolarite').post('/cartes', { inscriptionIds, renouveler });
    // B solde ses frais d'inscription : il reçoit son matricule, donc sa carte.
    const financeB = await api('scolarite').get(
      `/inscriptions/${ids.b}/finance`,
    );
    for (const obligation of financeB.body.obligations)
      if (
        obligation.categorie === 'FRAIS' &&
        Number(obligation.resteAPayer) > 0
      )
        await api('scolarite')
          .post('/paiements', {
            inscriptionId: ids.b,
            elementDossierId: obligation.id,
            montant: obligation.resteAPayer,
            typePaiement: 'FRAIS_INSCRIPTION',
          })
          .expect(201);
    const cartes = (await editer([ids.a, ids.b]).expect(201)).body
      .cartes as Body[];
    expect(cartes).toHaveLength(2);
    const carteA = cartes.find((item) => item.inscriptionId === ids.a)!;
    expect(carteA.jeton).toMatch(/^IPAIM:C1:[A-Z2-7]{24}$/);
    expect(carteA.personne.matricule).toMatch(/^\d{2}INFO000\d$/);
    expect(carteA.annee).toBe(libelleAnnee);
    // Réimprimer ne change pas la carte ; le QR code reste le même.
    const reimprimee = (await editer([ids.a]).expect(201)).body
      .cartes as Body[];
    expect(reimprimee[0].jeton).toBe(carteA.jeton);

    // L'agent d'accueil scanne, mais n'édite ni ne consulte les cartes.
    const scan = (code: string) =>
      api('accueil').get(`/cartes/scan?code=${encodeURIComponent(code)}`);
    const valide = await scan(carteA.jeton.toLowerCase()).expect(200);
    expect(valide.body).toMatchObject({
      verdict: 'VALIDE',
      personne: { matricule: carteA.personne.matricule },
      inscription: { id: ids.a },
    });
    expect(typeof valide.body.resteDu).toBe('number');
    await api('accueil')
      .post('/cartes', { inscriptionIds: [ids.a] })
      .expect(403);
    await api('accueil').get(`/cartes?inscriptionId=${ids.a}`).expect(403);
    await api('prof').get(`/cartes/scan?code=${carteA.jeton}`).expect(403);

    // Un code qui n'est pas à nous, ou un jeton inventé, ne passe pas.
    await scan('https://exemple.com/carte/123').expect(400);
    await scan(`IPAIM:C1:${'A'.repeat(24)}`).expect(404);

    // Carte perdue : la nouvelle remplace l'ancienne, qui ne vaut plus rien.
    const nouvelle = (
      (await editer([ids.a], true).expect(201)).body.cartes as Body[]
    )[0];
    expect(nouvelle.jeton).not.toBe(carteA.jeton);
    expect((await scan(carteA.jeton).expect(200)).body.verdict).toBe(
      'DESACTIVEE',
    );
    expect((await scan(nouvelle.jeton).expect(200)).body.verdict).toBe(
      'VALIDE',
    );
    const historique = (
      await api('scolarite').get(`/cartes?inscriptionId=${ids.a}`).expect(200)
    ).body as Body[];
    expect(historique.map((item) => item.active)).toEqual([true, false]);

    // Désactivation à la main, avec un motif.
    await api('scolarite')
      .post(`/cartes/${nouvelle.carteId}/desactivation`, {})
      .expect(400);
    await api('scolarite')
      .post(`/cartes/${nouvelle.carteId}/desactivation`, {
        motif: 'Carte volée',
      })
      .expect(201);
    expect((await scan(nouvelle.jeton).expect(200)).body).toMatchObject({
      verdict: 'DESACTIVEE',
      carte: { motifDesactivation: 'Carte volée' },
    });
    await api('scolarite')
      .post(`/cartes/${nouvelle.carteId}/desactivation`, { motif: 'Encore' })
      .expect(409);

    // Pas de matricule, pas de carte.
    const sansClasse = await api('scolarite')
      .post('/inscriptions', {
        nouvellePersonne: { nom: 'Sanscarte', prenom: 'Etu' },
        anneeScolaire: libelleAnnee,
        niveau: 'L1',
        filiere: 'Informatique',
      })
      .expect(201);
    const refus = await editer([sansClasse.body.id]).expect(409);
    expect(refus.body.message).toMatch(/pas encore de matricule/);
    expect(refus.body.message).toMatch(/frais d'inscription/);
    // Dans une liste, les autres ont leur carte ; l'absent est nommé, avec ce qui manque.
    const partiel = (await editer([ids.a, sansClasse.body.id]).expect(201))
      .body as { cartes: Body[]; sansCarte: Body[] };
    expect(partiel.cartes.map((item) => item.inscriptionId)).toEqual([ids.a]);
    expect(partiel.sansCarte).toEqual([
      {
        inscriptionId: sansClasse.body.id,
        nom: 'Etu Sanscarte',
        raison: expect.stringMatching(/^pas encore de matricule : /),
      },
    ]);

    // Filière saisie à la main, frais soldés : le matricule attend que la
    // filière soit rattachée au référentiel, et vient avec le rattachement.
    const libre = await api('scolarite')
      .post('/inscriptions', {
        nouvellePersonne: { nom: 'Librefiliere', prenom: 'Etu' },
        anneeScolaire: libelleAnnee,
        niveau: 'L1',
        filiere: 'Informatique de test',
      })
      .expect(201);
    expect(libre.body.filiereId).toBeNull();
    const financeLibre = await api('scolarite').get(
      `/inscriptions/${libre.body.id}/finance`,
    );
    const fraisLibre = (financeLibre.body.obligations as Body[]).filter(
      (obligation) =>
        obligation.categorie === 'FRAIS' && Number(obligation.resteAPayer) > 0,
    );
    expect(fraisLibre.length).toBeGreaterThan(0);
    for (const obligation of fraisLibre)
      await api('scolarite')
        .post('/paiements', {
          inscriptionId: libre.body.id,
          elementDossierId: obligation.id,
          montant: obligation.resteAPayer,
          typePaiement: 'FRAIS_INSCRIPTION',
        })
        .expect(201);
    const attente = await editer([libre.body.id]).expect(409);
    expect(attente.body.message).toMatch(
      /filière « Informatique de test » à choisir dans la liste/,
    );
    expect(attente.body.message).not.toMatch(/reste/);
    await api('scolarite')
      .post('/academique/filieres/rapprochement', {
        texte: 'Informatique de test',
        filiereId: ids.filiere,
      })
      .expect(201);
    const carteLibre = (
      (await editer([libre.body.id]).expect(201)).body.cartes as Body[]
    )[0];
    expect(carteLibre.personne.matricule).toMatch(/^\d{2}INFO\d{4}$/);
  });

  it('fait valider la remise des encaissements par la chargée des finances', async () => {
    const aujourdHui = new Date(Date.now() + 3600_000)
      .toISOString()
      .slice(0, 10);
    const demande = await api('admin')
      .post('/demandes-bourse', {
        nouvellePersonne: { nom: 'Remise', prenom: 'Etu' },
        niveauDemande: 'PREMIERE_ANNEE',
        filiereSouhaitee: 'Informatique',
      })
      .expect(201);
    const encaisser = (qui: string, montant: number, modePaiement?: string) =>
      api(qui)
        .post('/paiements', {
          demandeBourseId: demande.body.id,
          montant,
          typePaiement: 'FRAIS_DEPOT',
          modePaiement,
        })
        .expect(201)
        .then((reponse) => reponse.body.id as string);
    const especes = await encaisser('scolarite', 3000, 'ESPECES');
    const mobile = await encaisser('scolarite', 2000, 'MOBILE_MONEY');
    const lister = (filtres: string) =>
      api('finances')
        .get(`/paiements/remises?du=${aujourdHui}&au=${aujourdHui}${filtres}`)
        .expect(200);

    // Tout encaissement attend d'abord sa validation.
    const caisse = (await lister('&caissier=scolarite')).body;
    const ligne = (id: string, liste = caisse.lignes as Body[]) =>
      liste.find((item) => item.id === id);
    expect(ligne(especes)).toMatchObject({
      statutRemise: 'EN_ATTENTE',
      montant: 3000,
      caissier: 'scolarite',
    });
    expect(ligne(mobile)).toMatchObject({
      statutRemise: 'EN_ATTENTE',
      modePaiement: 'MOBILE_MONEY',
    });
    expect(caisse.synthese.enAttente.montant).toBeGreaterThanOrEqual(5000);
    expect(caisse.parCaissier).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          caissier: 'scolarite',
          jour: aujourdHui,
          mode: 'ESPECES',
        }),
      ]),
    );
    // Les filtres : seulement les espèces, seulement ce qui reste à valider.
    const enEspeces = (await lister('&caissier=scolarite&mode=ESPECES')).body
      .lignes as Body[];
    expect(ligne(especes, enEspeces)).toBeDefined();
    expect(ligne(mobile, enEspeces)).toBeUndefined();
    expect(
      (await api('finances').get('/paiements/remises/compteur').expect(200))
        .body.enAttente,
    ).toBeGreaterThanOrEqual(2);

    // La caisse ne voit ni ne valide la remise.
    await api('scolarite').get('/paiements/remises').expect(403);
    await api('scolarite')
      .post('/paiements/remises', { ids: [especes], statut: 'VALIDE' })
      .expect(403);

    // La chargée des finances valide ce qu'elle a reçu, signale ce qui manque.
    const valide = await api('finances')
      .post('/paiements/remises', { ids: [especes], statut: 'VALIDE' })
      .expect(201);
    expect(valide.body).toEqual({ traites: 1, statut: 'VALIDE' });
    await api('finances')
      .post('/paiements/remises', { ids: [mobile], statut: 'NON_RECU' })
      .expect(400);
    await api('finances')
      .post('/paiements/remises', {
        ids: [mobile],
        statut: 'NON_RECU',
        motif: 'Transfert introuvable sur le téléphone',
      })
      .expect(201);
    const apres = (await lister('&caissier=scolarite')).body;
    expect(ligne(especes, apres.lignes)).toMatchObject({
      statutRemise: 'VALIDE',
      remiseTraiteeParNom: 'finances',
    });
    expect(ligne(mobile, apres.lignes)).toMatchObject({
      statutRemise: 'NON_RECU',
      remiseMotif: 'Transfert introuvable sur le téléphone',
    });
    expect(
      (
        (await lister('&caissier=scolarite&statut=VALIDE')).body
          .lignes as Body[]
      ).every((item) => item.statutRemise === 'VALIDE'),
    ).toBe(true);
    // Revenir en arrière demande un motif.
    await api('finances')
      .post('/paiements/remises', { ids: [especes], statut: 'EN_ATTENTE' })
      .expect(400);
    await api('finances')
      .post('/paiements/remises', {
        ids: [especes],
        statut: 'EN_ATTENTE',
        motif: 'Validé par erreur',
      })
      .expect(201);

    // Personne ne valide sa propre caisse, même avec les deux droits.
    const compter = async (qui: string) =>
      (await api(qui).get('/paiements/remises/compteur').expect(200)).body
        .montant as number;
    const avant = [await compter('chefFinances'), await compter('finances')];
    const sien = await encaisser('chefFinances', 1500);
    expect([await compter('chefFinances'), await compter('finances')]).toEqual([
      avant[0],
      avant[1] + 1500,
    ]);
    const sesRemises = (
      await api('chefFinances')
        .get(`/paiements/remises?du=${aujourdHui}&au=${aujourdHui}`)
        .expect(200)
    ).body.lignes as Body[];
    expect(ligne(sien, sesRemises)).toMatchObject({ aMoi: true });
    expect(ligne(mobile, sesRemises)).toMatchObject({ aMoi: false });
    const refus = await api('chefFinances')
      .post('/paiements/remises', { ids: [sien], statut: 'VALIDE' })
      .expect(409);
    expect(refus.body.message).toMatch(/reçu cet argent vous-même/);
    // Un encaissement annulé a été rendu : plus rien à remettre.
    await api('admin')
      .post(`/paiements/${sien}/annulation`, { motif: 'Saisi par erreur' })
      .expect(201);
    await api('finances')
      .post('/paiements/remises', { ids: [sien], statut: 'VALIDE' })
      .expect(409);
    // Une annulation n'est pas un encaissement.
    const annulation = (
      (await api('admin').get('/paiements')).body as Body[]
    ).find((item) => item.annulePaiementId === sien)!;
    await api('finances')
      .post('/paiements/remises', { ids: [annulation.id], statut: 'VALIDE' })
      .expect(409);
  });

  it('gère la scolarité : tarifs, bourses, faveurs, frais annexes et perte de bourse', async () => {
    const anneeScolarite = '2031-2032';
    const inscrire = async (nom: string, extra: Body = {}) =>
      (
        await api('admin')
          .post('/inscriptions', {
            nouvellePersonne: { nom, prenom: 'Sco' },
            anneeScolaire: anneeScolarite,
            niveau: 'L1',
            filiere: 'Informatique',
            ...extra,
          })
          .expect(201)
      ).body.id as string;
    const plan = async (id: string) =>
      (
        await api('admin')
          .get(`/frais-scolarite/inscriptions/${id}`)
          .expect(200)
      ).body;

    await api('admin')
      .post('/academique/annees', {
        libelle: anneeScolarite,
        dateDebut: '2031-09-01',
        dateFin: '2032-07-31',
      })
      .expect(201);
    // Deux mois déjà passés, deux à venir : le retard se voit tout de suite.
    const passe = (mois: number) => {
      const date = new Date();
      date.setUTCMonth(date.getUTCMonth() + mois);
      return date.toISOString().slice(0, 10);
    };
    await api('admin')
      .put('/frais-scolarite/calendrier', {
        anneeScolaire: anneeScolarite,
        mois: [
          { libelle: 'Octobre', dateLimite: passe(-2) },
          { libelle: 'Novembre', dateLimite: passe(-1) },
          { libelle: 'Décembre', dateLimite: passe(1) },
          { libelle: 'Janvier', dateLimite: passe(2) },
        ],
      })
      .expect(200);
    await api('admin')
      .put('/frais-scolarite/tarifs', {
        tarifs: [
          { niveau: 'L1', filiereId: null, montantMensuel: 30000 },
          { niveau: 'L1', filiereId: ids.filiere, montantMensuel: 35000 },
        ],
      })
      .expect(200);

    // Inscrit direct : tous les mois au prix de sa filière.
    const direct = await inscrire('Direct');
    let situation = await plan(direct);
    expect(situation.regime).toBe('Prix ordinaire');
    expect(situation.mensualites.map((ligne: Body) => ligne.montant)).toEqual([
      35000, 35000, 35000, 35000,
    ]);

    // Le versement solde les mois dans l'ordre, sans dépasser le reste.
    await api('admin')
      .post('/paiements', {
        inscriptionId: direct,
        montant: 40000,
        typePaiement: 'MENSUALITE',
      })
      .expect(201);
    situation = await plan(direct);
    expect(situation.mensualites.map((ligne: Body) => ligne.reste)).toEqual([
      0, 30000, 35000, 35000,
    ]);
    await api('admin')
      .post('/paiements', {
        inscriptionId: direct,
        montant: 200000,
        typePaiement: 'MENSUALITE',
      })
      .expect(400);
    const nonAffectes = await api('admin').get('/paiements/non-affectes');
    expect(
      nonAffectes.body.some((item: Body) => item.dossierId === direct),
    ).toBe(false);

    // Une faveur individuelle : payer deux mois, sous le déjà versé c'est refusé.
    await api('admin')
      .post(`/frais-scolarite/inscriptions/${direct}/nombre-mois`, {
        nombre: 2,
      })
      .expect(201);
    situation = await plan(direct);
    expect(situation.mensualites).toHaveLength(2);
    expect(situation.personnalise).toBe(true);
    await api('admin')
      .post(`/frais-scolarite/inscriptions/${direct}/reinitialiser`)
      .expect(201);
    expect((await plan(direct)).mensualites).toHaveLength(4);

    const autre = await inscrire('Reduit');
    await api('admin')
      .post(`/frais-scolarite/inscriptions/${autre}/reduction`, { taux: 20 })
      .expect(201);
    expect((await plan(autre)).mensualites[0].montant).toBe(28000);
    // Une annulation remet le mois à payer.
    const verse = await api('admin')
      .post('/paiements', {
        inscriptionId: autre,
        montant: 28000,
        typePaiement: 'MENSUALITE',
      })
      .expect(201);
    expect((await plan(autre)).mensualites[0].reste).toBe(0);
    await api('admin')
      .post(`/paiements/${verse.body.id}/annulation`, {
        motif: 'Saisie de test',
      })
      .expect(201);
    expect((await plan(autre)).mensualites[0].reste).toBe(28000);

    // Frais annexe : dû par le groupe, ou ajouté à une seule personne.
    const polo = await api('admin')
      .post('/frais-scolarite/annexes', {
        nom: 'Polo',
        montant: 5000,
        anneeScolaire: anneeScolarite,
        cible: 'GROUPE',
        niveau: 'L1',
      })
      .expect(201);
    expect(polo.body.etudiants).toBe(2);
    situation = await plan(direct);
    expect(situation.annexes[0].libelle).toBe('Polo');
    await api('admin')
      .post('/paiements', {
        inscriptionId: direct,
        ligneScolariteId: situation.annexes[0].id,
        montant: 6000,
        typePaiement: 'FRAIS_ANNEXE',
      })
      .expect(400);
    await api('admin')
      .post('/paiements', {
        inscriptionId: direct,
        ligneScolariteId: situation.annexes[0].id,
        montant: 5000,
        typePaiement: 'FRAIS_ANNEXE',
      })
      .expect(201);
    expect((await plan(direct)).annexes[0].reste).toBe(0);
    const badge = await api('admin')
      .post('/frais-scolarite/annexes', {
        nom: 'Badge',
        montant: 2000,
        anneeScolaire: anneeScolarite,
        cible: 'A_LA_DEMANDE',
      })
      .expect(201);
    expect(badge.body.etudiants).toBe(0);
    await api('admin')
      .post(`/frais-scolarite/inscriptions/${autre}/annexes`, {
        fraisAnnexeId: badge.body.id,
      })
      .expect(201);
    expect((await plan(autre)).annexes).toHaveLength(2);

    // Bourse : quatre mois à dates fixes, ou une réduction, à conserver avec 12.
    const fixe = await api('admin')
      .post('/frais-scolarite/bourses', {
        nom: 'Excellence fixe',
        modeScolarite: 'MOIS_FIXES',
        moyenneMinimale: 12,
        echeances: [
          {
            libelle: 'Tranche 1',
            dateEcheance: passe(1),
            montantAttendu: 50000,
          },
          { libelle: 'Tranche 2', dateEcheance: passe(3), montantAttendu: '' },
        ],
      })
      .expect(201);
    const reduite = await api('admin')
      .post('/frais-scolarite/bourses', {
        nom: 'Excellence reduite',
        modeScolarite: 'REDUCTION',
        tauxReduction: 50,
        reductionSurInscription: true,
        moyenneMinimale: 12,
      })
      .expect(201);
    const boursier = async (nom: string, typeBourseId: string) => {
      const demande = await api('admin')
        .post('/demandes-bourse', {
          nouvellePersonne: { nom, prenom: 'Bou' },
          niveauDemande: 'PREMIERE_ANNEE',
          filiereSouhaitee: 'Informatique',
        })
        .expect(201);
      await api('admin')
        .patch(`/demandes-bourse/${demande.body.id}/decision`, {
          statut: 'ACCEPTEE',
          typeBourseId,
        })
        .expect(200);
      return inscrireViaBourse(demande.body.id);
    };
    const inscrireViaBourse = async (demandeBourseId: string) =>
      (
        await api('admin')
          .post('/inscriptions', {
            viaBourse: true,
            demandeBourseId,
            anneeScolaire: anneeScolarite,
            niveau: 'L1',
            filiere: 'Informatique',
          })
          .expect(201)
      ).body.id as string;
    const boursierFixe = await boursier('Fixe', fixe.body.id);
    situation = await plan(boursierFixe);
    expect(situation.regime).toBe('Bourse Excellence fixe');
    expect(
      situation.mensualites.map((ligne: Body) => [
        ligne.libelle,
        ligne.montant,
      ]),
    ).toEqual([
      ['Tranche 1', 50000],
      ['Tranche 2', 35000],
    ]);
    const boursierReduit = await boursier('Reduit', reduite.body.id);
    situation = await plan(boursierReduit);
    expect(situation.mensualites[0].montant).toBe(17500);
    // La réduction s'applique ici aussi aux frais d'inscription.
    const finance = await api('admin').get(
      `/inscriptions/${boursierReduit}/finance`,
    );
    expect(Number(finance.body.obligations[0].montantAttendu)).toBe(25000);

    // Moyenne insuffisante : l'étudiant apparaît, une personne décide.
    const classe = await api('admin')
      .post('/academique/classes', {
        anneeAcademiqueId: (
          await api('admin').get('/academique/annees')
        ).body.find((item: Body) => item.libelle === anneeScolarite).id,
        filiereId: ids.filiere,
        niveau: 'L1',
      })
      .expect(201);
    const prisma = app.get(
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../src/prisma/prisma.service').PrismaService,
    );
    const deliberation = await prisma.deliberation.create({
      data: {
        classeId: classe.body.id,
        semestre: 1,
        statut: 'CLOTUREE',
        ouverteParNom: 'Test',
        dateCloture: new Date(),
      },
    });
    await prisma.resultatDeliberation.create({
      data: {
        deliberationId: deliberation.id,
        inscriptionId: boursierReduit,
        moyenne: 11,
        creditsAcquis: 0,
        creditsTotal: 30,
        decision: 'AJOURNE',
        detail: {},
      },
    });
    const aConfirmer = await api('admin')
      .get('/frais-scolarite/bourses/a-confirmer')
      .expect(200);
    expect(aConfirmer.body).toHaveLength(1);
    expect(aConfirmer.body[0]).toMatchObject({
      inscriptionId: boursierReduit,
      moyenne: 11,
      moyenneMinimale: 12,
    });
    await api('admin')
      .post('/frais-scolarite/bourses/decision', {
        inscriptionId: boursierReduit,
        deliberationId: deliberation.id,
        decision: 'RETIREE',
      })
      .expect(201);
    situation = await plan(boursierReduit);
    expect(situation.regime).toBe('Prix ordinaire (bourse perdue)');
    // Les mois déjà échus gardent leur prix ; ceux à venir passent au tarif normal.
    expect(situation.mensualites.map((ligne: Body) => ligne.montant)).toEqual([
      17500, 17500, 35000, 35000,
    ]);
    expect(
      (await api('admin').get('/frais-scolarite/bourses/a-confirmer')).body,
    ).toHaveLength(0);

    // Les mois échus remontent dans les retards, et le paramétrage a son droit.
    const retards = await api('admin')
      .get('/rapports/paiements-en-retard')
      .expect(200);
    expect(
      retards.body.echeances.some(
        (item: Body) => item.echeance.libelle === 'Octobre',
      ),
    ).toBe(true);
    await api('comptable').get('/frais-scolarite/parametres').expect(403);
    await api('finances')
      .post(`/frais-scolarite/inscriptions/${direct}/reduction`, { taux: 90 })
      .expect(403);
  });

  it('applique tout de suite le paramétrage aux échéanciers, avec les exceptions accordées', async () => {
    const anneeScolarite = '2031-2032';
    const prisma = app.get(
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../src/prisma/prisma.service').PrismaService,
    );
    const plan = async (id: string) =>
      (
        await api('admin')
          .get(`/frais-scolarite/inscriptions/${id}`)
          .expect(200)
      ).body;
    // Ce qui est en base, sans passer par la lecture qui met à jour.
    const enBase = async (id: string) =>
      (
        await prisma.ligneScolarite.findMany({
          where: { inscriptionId: id, type: 'MENSUALITE' },
          orderBy: { dateLimite: 'asc' },
        })
      ).map((ligne: Body) => [ligne.libelle, Number(ligne.montant)]);
    const tarifs = (filiere: number) =>
      api('admin')
        .put('/frais-scolarite/tarifs', {
          tarifs: [
            { niveau: 'L1', filiereId: null, montantMensuel: 30000 },
            { niveau: 'L1', filiereId: ids.filiere, montantMensuel: filiere },
          ],
        })
        .expect(200);
    const parametres = (
      await api('admin')
        .get(`/frais-scolarite/parametres?annee=${anneeScolarite}`)
        .expect(200)
    ).body;
    const moisActuels = parametres.mois.map((item: Body) => ({
      libelle: item.libelle,
      dateLimite: String(item.dateLimite).slice(0, 10),
    }));

    const id = (
      await api('admin')
        .post('/inscriptions', {
          nouvellePersonne: { nom: 'Regles', prenom: 'Sco' },
          anneeScolaire: anneeScolarite,
          niveau: 'L1',
          filiere: 'Informatique',
        })
        .expect(201)
    ).body.id as string;
    expect((await plan(id)).mensualites).toHaveLength(4);
    // Octobre soldé, Novembre entamé.
    await api('admin')
      .post('/paiements', {
        inscriptionId: id,
        montant: 45000,
        typePaiement: 'MENSUALITE',
      })
      .expect(201);

    // Nouveau tarif : appliqué dès l'enregistrement, à tous les mois ; le versé
    // solde à nouveau les mois du plus ancien au plus récent.
    await tarifs(40000);
    expect(await enBase(id)).toEqual([
      ['Octobre', 40000],
      ['Novembre', 40000],
      ['Décembre', 40000],
      ['Janvier', 40000],
    ]);
    let situation = await plan(id);
    expect(situation.mensualites[0]).toMatchObject({ paye: 40000, reste: 0 });
    expect(situation.mensualites[1]).toMatchObject({
      paye: 5000,
      reste: 35000,
    });

    // Un mois ajouté au calendrier arrive aussitôt sur l'échéancier.
    await api('admin')
      .put('/frais-scolarite/calendrier', {
        anneeScolaire: anneeScolarite,
        mois: [
          ...moisActuels,
          { libelle: 'Février', dateLimite: '2099-02-05' },
        ],
      })
      .expect(200);
    expect((await enBase(id)).map(([libelle]: [string]) => libelle)).toContain(
      'Février',
    );
    await api('admin')
      .put('/frais-scolarite/calendrier', {
        anneeScolaire: anneeScolarite,
        mois: moisActuels,
      })
      .expect(200);
    expect(await enBase(id)).toHaveLength(4);

    // Exception sur un mois : motif obligatoire, auteur retenu.
    const exception = (corps: Body) =>
      api('admin').post(
        `/frais-scolarite/inscriptions/${id}/exceptions`,
        corps,
      );
    await exception({
      mois: 'Décembre',
      mode: 'POURCENTAGE',
      valeur: 50,
    }).expect(400);
    situation = (
      await exception({
        mois: 'Décembre',
        mode: 'POURCENTAGE',
        valeur: 50,
        motif: 'Difficultés familiales',
      }).expect(201)
    ).body;
    const decembre = situation.mensualites.find(
      (ligne: Body) => ligne.libelle === 'Décembre',
    );
    expect(decembre.montant).toBe(20000);
    expect(decembre.exception).toMatchObject({
      mode: 'POURCENTAGE',
      valeur: 50,
      motif: 'Difficultés familiales',
    });
    expect(decembre.exception.parNom).toBeTruthy();
    await exception({
      mois: 'Décembre',
      mode: 'EXONERATION',
      motif: 'Doublon',
    }).expect(409);
    // Un mois soldé ne prend pas d'exception ; un mois entamé ne descend pas sous le versé.
    await exception({
      mois: 'Octobre',
      mode: 'EXONERATION',
      motif: 'x',
    }).expect(400);
    await exception({
      mois: 'Novembre',
      mode: 'MONTANT',
      valeur: 4000,
      motif: 'x',
    }).expect(400);
    await exception({
      mois: 'Novembre',
      mode: 'MONTANT',
      valeur: 90000,
      motif: 'x',
    }).expect(400);
    situation = (
      await exception({
        mois: 'Janvier',
        mode: 'EXONERATION',
        motif: 'Major de promotion',
      }).expect(201)
    ).body;
    expect(situation.mensualites[3]).toMatchObject({ montant: 0, reste: 0 });

    // L'exception survit à un changement de tarif.
    await tarifs(36000);
    expect(await enBase(id)).toEqual([
      ['Octobre', 36000],
      ['Novembre', 36000],
      ['Décembre', 18000],
      ['Janvier', 0],
    ]);

    // Compléter Novembre : le reste exact solde le mois, pas un franc de plus.
    situation = await plan(id);
    await api('admin')
      .post('/paiements', {
        inscriptionId: id,
        montant: situation.mensualites[1].reste + 18000 + 1,
        typePaiement: 'MENSUALITE',
      })
      .expect(400);
    await api('admin')
      .post('/paiements', {
        inscriptionId: id,
        montant: situation.mensualites[1].reste,
        typePaiement: 'MENSUALITE',
      })
      .expect(201);
    situation = await plan(id);
    expect(situation.mensualites[1]).toMatchObject({ reste: 0 });
    expect(situation.resteMensualites).toBe(18000);

    // Retour en arrière : possible tant que rien n'est payé sur la ligne.
    situation = (
      await api('admin')
        .delete(
          `/frais-scolarite/inscriptions/${id}/exceptions/${situation.mensualites[3].exception.id}`,
        )
        .expect(200)
    ).body;
    expect(situation.mensualites[3]).toMatchObject({
      montant: 36000,
      exception: null,
    });

    // Frais d'inscription : réduit puis payé en partie, l'exception reste acquise.
    const frais = situation.fraisInscription[0];
    expect(frais.montant).toBe(50000);
    situation = (
      await exception({
        elementDossierId: frais.id,
        mode: 'POURCENTAGE',
        valeur: 40,
        motif: 'Fratrie inscrite',
      }).expect(201)
    ).body;
    expect(situation.fraisInscription[0]).toMatchObject({
      montant: 30000,
      exception: { motif: 'Fratrie inscrite' },
    });
    const finance = await api('admin')
      .get(`/inscriptions/${id}/finance`)
      .expect(200);
    expect(
      Number(
        finance.body.obligations.find((item: Body) => item.id === frais.id)
          .montantAttendu,
      ),
    ).toBe(30000);
    await api('admin')
      .post('/paiements', {
        inscriptionId: id,
        elementDossierId: frais.id,
        montant: 10000,
        typePaiement: 'FRAIS_INSCRIPTION',
      })
      .expect(201);
    await api('admin')
      .delete(
        `/frais-scolarite/inscriptions/${id}/exceptions/${situation.fraisInscription[0].exception.id}`,
      )
      .expect(400);

    // Une bourse changée après l'inscription s'applique aussi tout de suite.
    const types = (await api('admin').get('/types-bourse').expect(200)).body;
    const typeDe = (nom: string) =>
      types.find((item: Body) => item.nom === nom).id;
    const demande = await api('admin')
      .post('/demandes-bourse', {
        nouvellePersonne: { nom: 'Change', prenom: 'Bou' },
        niveauDemande: 'PREMIERE_ANNEE',
        filiereSouhaitee: 'Informatique',
      })
      .expect(201);
    await api('admin')
      .patch(`/demandes-bourse/${demande.body.id}/decision`, {
        statut: 'ACCEPTEE',
        typeBourseId: typeDe('Excellence fixe'),
      })
      .expect(200);
    const boursier = (
      await api('admin')
        .post('/inscriptions', {
          viaBourse: true,
          demandeBourseId: demande.body.id,
          anneeScolaire: anneeScolarite,
          niveau: 'L1',
          filiere: 'Informatique',
        })
        .expect(201)
    ).body.id as string;
    expect((await plan(boursier)).mensualites).toHaveLength(2);
    await api('admin')
      .patch(`/demandes-bourse/${demande.body.id}/decision`, {
        statut: 'ACCEPTEE',
        typeBourseId: typeDe('Excellence reduite'),
      })
      .expect(200);
    situation = await plan(boursier);
    expect(situation.regime).toBe('Bourse Excellence reduite');
    expect(situation.mensualites.map((ligne: Body) => ligne.montant)).toEqual([
      18000, 18000, 18000, 18000,
    ]);

    await api('finances')
      .post(`/frais-scolarite/inscriptions/${id}/exceptions`, {
        mois: 'Janvier',
        mode: 'EXONERATION',
        motif: 'x',
      })
      .expect(403);
    await tarifs(35000);
  });

  it('donne le matricule au paiement des frais d’inscription et imprime la liste filtrée des inscrits', async () => {
    const anneeScolarite = '2031-2032';
    const inscrire = async (nom: string) =>
      (
        await api('admin')
          .post('/inscriptions', {
            nouvellePersonne: { nom, prenom: 'Liste' },
            anneeScolaire: anneeScolarite,
            niveau: 'L1',
            filiere: 'Informatique',
          })
          .expect(201)
      ).body.id as string;
    const matricule = async (id: string) =>
      (await api('admin').get(`/inscriptions/${id}`).expect(200)).body.personne
        .matricule as string | null;
    const liste = async (filtres: Record<string, string>) =>
      (
        (
          await api('admin')
            .get(`/inscriptions/liste?${new URLSearchParams(filtres)}`)
            .expect(200)
        ).body as Body[]
      ).map((item) => item.id);
    const fraisDe = async (id: string) =>
      (
        await api('admin').get(`/inscriptions/${id}/finance`).expect(200)
      ).body.obligations.filter(
        (item: Body) =>
          item.categorie === 'FRAIS' && Number(item.montantAttendu) > 0,
      );

    // Inscrit sans avoir payé : pas de matricule.
    const paye = await inscrire('Payeur');
    expect(await matricule(paye)).toBeNull();
    expect(
      await liste({
        anneeScolaire: anneeScolarite,
        fraisInscription: 'NON_PAYES',
      }),
    ).toContain(paye);
    expect(await liste({ matricule: 'SANS' })).toContain(paye);

    // Un paiement partiel ne suffit pas ; le solde donne le matricule.
    const [frais] = await fraisDe(paye);
    await api('admin')
      .post('/paiements', {
        inscriptionId: paye,
        elementDossierId: frais.id,
        montant: 10000,
        typePaiement: 'FRAIS_INSCRIPTION',
      })
      .expect(201);
    expect(await matricule(paye)).toBeNull();
    for (const reste of await fraisDe(paye))
      if (Number(reste.resteAPayer) > 0)
        await api('admin')
          .post('/paiements', {
            inscriptionId: paye,
            elementDossierId: reste.id,
            montant: reste.resteAPayer,
            typePaiement: 'FRAIS_INSCRIPTION',
          })
          .expect(201);
    expect(await matricule(paye)).toMatch(/^31INFO\d{4}$/);
    expect(
      await liste({ anneeScolaire: anneeScolarite, fraisInscription: 'PAYES' }),
    ).toContain(paye);
    expect(await liste({ matricule: 'AVEC' })).toContain(paye);

    // Une exonération des frais compte comme payée.
    const exonere = await inscrire('Exonere');
    for (const element of await fraisDe(exonere))
      await api('admin')
        .post(`/frais-scolarite/inscriptions/${exonere}/exceptions`, {
          elementDossierId: element.id,
          mode: 'EXONERATION',
          motif: 'Enfant du personnel',
        })
        .expect(201);
    expect(await matricule(exonere)).toMatch(/^31INFO\d{4}$/);
    expect(await matricule(exonere)).not.toBe(await matricule(paye));

    // La liste par pôle suit le pôle de la filière.
    const filieres = (await api('admin').get('/academique/filieres')).body;
    const avant = filieres.find((item: Body) => item.id === ids.filiere).poleId;
    const pole = await api('admin')
      .post('/academique/poles', { nom: 'Pôle de la liste' })
      .expect(201);
    await api('admin')
      .patch(`/academique/filieres/${ids.filiere}`, { poleId: pole.body.id })
      .expect(200);
    const duPole = await liste({ poleId: pole.body.id });
    expect(duPole).toEqual(expect.arrayContaining([paye, exonere]));
    expect(await liste({ poleId: 'aucun' })).not.toContain(paye);
    const lignes = (
      await api('admin')
        .get(`/inscriptions/liste?poleId=${pole.body.id}`)
        .expect(200)
    ).body as Body[];
    expect(lignes.find((item) => item.id === paye)).toMatchObject({
      pole: 'Pôle de la liste',
      fraisInscriptionPayes: true,
      personne: { nom: 'Payeur' },
    });
    await api('admin')
      .patch(`/academique/filieres/${ids.filiere}`, { poleId: avant ?? null })
      .expect(200);

    // Un abandon sort de la liste, sauf si on le demande.
    await api('admin')
      .patch(`/inscriptions/${exonere}`, { statut: 'ABANDONNEE' })
      .expect(200);
    expect(await liste({ anneeScolaire: anneeScolarite })).not.toContain(
      exonere,
    );
    expect(await liste({ statut: 'ABANDONNEE' })).toContain(exonere);
    await api('admin').get('/inscriptions/liste?statut=PERDU').expect(400);
  });

  it('donne en un appel le même solde que la fiche de chaque inscription', async () => {
    const soldes = await api('admin').get('/inscriptions/soldes').expect(200);
    expect(soldes.body.length).toBeGreaterThan(0);
    for (const solde of soldes.body.slice(0, 5)) {
      const fiche = await api('admin')
        .get(`/inscriptions/${solde.inscriptionId}/finance`)
        .expect(200);
      expect(Number(solde.montantAttenduCumule)).toBe(
        Number(fiche.body.totalAttendu),
      );
      expect(Number(solde.montantPayeCumule)).toBe(
        Number(fiche.body.totalPaye),
      );
    }
    await api('rh').get('/inscriptions/soldes').expect(403);
  });

  it('liste les boursiers par type de bourse, inscrits ou non, avec leur téléphone', async () => {
    const type = await api('admin')
      .post('/types-bourse', { nom: 'Bourse liste', fraisInscription: 0 })
      .expect(201);
    const accepter = async (nom: string, telephone?: string) => {
      const demande = await api('admin')
        .post('/demandes-bourse', {
          nouvellePersonne: { nom, prenom: 'Liste', telephone },
          niveauDemande: 'PREMIERE_ANNEE',
          filiereSouhaitee: 'Informatique',
        })
        .expect(201);
      await api('admin')
        .patch(`/demandes-bourse/${demande.body.id}/decision`, {
          statut: 'ACCEPTEE',
          typeBourseId: type.body.id,
        })
        .expect(200);
      return demande.body.id as string;
    };
    const inscrit = await accepter('Inscrit', '066000001');
    await accepter('Attente');
    await api('admin')
      .post('/inscriptions', {
        viaBourse: true,
        demandeBourseId: inscrit,
        anneeScolaire: libelleAnnee,
        niveau: 'L1',
        filiere: 'Informatique',
      })
      .expect(201);
    const liste = async (filtres: string) =>
      (
        await api('admin')
          .get(
            `/demandes-bourse/boursiers?typeBourseId=${type.body.id}${filtres}`,
          )
          .expect(200)
      ).body;

    const tous = await liste('');
    expect(tous.map((item: Body) => item.personne.nom)).toEqual([
      'Attente',
      'Inscrit',
    ]);
    expect(tous[0].inscription).toBeNull();
    const inscrits = await liste('&inscription=INSCRITS');
    expect(inscrits).toHaveLength(1);
    expect(inscrits[0].personne.telephone).toBe('066000001');
    expect(inscrits[0].inscription.anneeScolaire).toBe(libelleAnnee);
    expect(inscrits[0].typeBourse).toBe('Bourse liste');
    const attente = await liste('&inscription=NON_INSCRITS');
    expect(attente.map((item: Body) => item.personne.nom)).toEqual(['Attente']);
    // Une inscription abandonnée reste une inscription : il ne repasse pas « sans inscription ».
    await api('admin')
      .patch(`/inscriptions/${inscrits[0].inscription.id}`, {
        statut: 'ABANDONNEE',
      })
      .expect(200);
    const apres = await liste('&inscription=INSCRITS');
    expect(apres[0].inscription.statut).toBe('ABANDONNEE');
    // Un autre type de bourse ne les montre pas, et le droit reste exigé.
    const autres = await api('admin')
      .get('/demandes-bourse/boursiers?typeBourseId=aucun')
      .expect(200);
    expect(autres.body).toEqual([]);
    await api('rh').get('/demandes-bourse/boursiers').expect(403);
  });

  it('ne donne à chacun que les cartes de la Vue d’ensemble attribuées à son poste', async () => {
    const compte = await api('admin')
      .post('/utilisateurs', {
        nom: 'Cartes',
        email: 'cartes@e2e.test',
        motDePasse: 'Cartes1234!',
        permissions: [
          'view:dashboard-prospects',
          'view:dashboard-unpaid',
          'view:dashboard-recent-enrollments',
        ],
      })
      .expect(201);
    const connexion = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'cartes@e2e.test', motDePasse: 'Cartes1234!' })
      .expect(201);
    tokens.cartes = connexion.body.access_token;

    const chiffres = await api('cartes').get('/rapports/synthese').expect(200);
    expect(Object.keys(chiffres.body).sort()).toEqual([
      'dernieresInscriptions',
      'prospectsActifs',
    ]);
    expect(chiffres.body.dernieresInscriptions.length).toBeLessThanOrEqual(4);
    const travail = await api('cartes').get('/rapports/a-faire').expect(200);
    expect(Object.keys(travail.body)).toEqual(['impayes']);
    // Le résumé de la journée est une rubrique à part.
    await api('cartes')
      .get(`/rapports/activite-journee?date=${jour}`)
      .expect(403);

    await api('admin')
      .patch(`/utilisateurs/${compte.body.id}/acces`, {
        posteId: null,
        permissions: ['view:daily-summary'],
      })
      .expect(200);
    await api('cartes')
      .get(`/rapports/activite-journee?date=${jour}`)
      .expect(200);
    await api('cartes').get('/rapports/synthese').expect(403);
    await api('cartes').get('/rapports/a-faire').expect(403);

    // L'administrateur voit tout, et l'ancien droit n'existe plus.
    const tout = await api('admin').get('/rapports/synthese').expect(200);
    expect(tout.body.totalEncaisse).toBeDefined();
    expect(tout.body.tendance).toHaveLength(6);
    await api('admin')
      .post('/utilisateurs/postes', {
        nom: 'Ancien droit',
        permissions: ['view:dashboard'],
      })
      .expect(400);
  });

  it('répercute un poste modifié sur ses titulaires et garde leurs droits individuels', async () => {
    const poste = await api('admin')
      .post('/utilisateurs/postes', {
        nom: 'Caisse',
        permissions: ['edit:payments'],
      })
      .expect(201);
    const titulaire = await api('admin')
      .post('/utilisateurs', {
        nom: 'Caissier',
        email: 'caissier@e2e.test',
        motDePasse: 'Caissier123!',
        posteId: poste.body.id,
      })
      .expect(201);
    expect(titulaire.body.permissions.sort()).toEqual([
      'edit:payments',
      'view:payments',
    ]);
    await api('admin')
      .patch(`/utilisateurs/${titulaire.body.id}/acces`, {
        posteId: poste.body.id,
        permissions: [...titulaire.body.permissions, 'view:reports'],
      })
      .expect(200);

    const modifie = await api('admin')
      .patch(`/utilisateurs/postes/${poste.body.id}`, {
        nom: 'Caisse',
        permissions: ['view:payments', 'view:prospects'],
      })
      .expect(200);
    expect(modifie.body.utilisateursMisAJour).toBe(1);

    // La session suit sans nouvelle connexion, et voit ses droits à jour.
    const connexion = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'caissier@e2e.test', motDePasse: 'Caissier123!' })
      .expect(201);
    tokens.caissier = connexion.body.access_token;
    const moi = await api('caissier').get('/auth/me').expect(200);
    expect(moi.body.permissions.sort()).toEqual([
      'view:payments',
      'view:prospects',
      'view:reports',
    ]);
    expect(moi.body.motDePasse).toBeUndefined();

    // Le caissier retrouve le dossier à encaisser, sans pouvoir le modifier.
    await api('caissier').get('/inscriptions').expect(200);
    await api('caissier').get('/demandes-bourse').expect(200);
    await api('caissier').post('/inscriptions', {}).expect(403);
    await api('caissier').post('/paiements', {}).expect(403);
  });

  it('retrouve une personne sans taper son nom exactement', async () => {
    const inscription = await api('admin')
      .post('/inscriptions', {
        nouvellePersonne: {
          nom: 'Dingazou',
          prenom: 'Dominique Gérard',
          telephone: '06 612 34 57',
        },
        anneeScolaire: '2033-2034',
        niveau: 'L1',
        filiere: 'Informatique',
      })
      .expect(201);
    const demande = await api('admin')
      .post('/demandes-bourse', {
        nouvellePersonne: { nom: 'Nkounkoulou', prenom: 'Chancelle' },
        niveauDemande: 'PREMIERE_ANNEE',
        filiereSouhaitee: 'Informatique',
      })
      .expect(201);
    const trouve = async (chemin: string, q: string) =>
      (
        (
          await api('admin')
            .get(`${chemin}?q=${encodeURIComponent(q)}`)
            .expect(200)
        ).body.data as Body[]
      ).map((item) => item.id);

    // Ordre des mots, accents, début de mot, faute de frappe, téléphone.
    for (const q of [
      'dominique dingazou',
      'DINGAZOU Dominique',
      'gerard',
      'dingaz',
      'dominik dingazou',
      'dingazu',
      'dinguasou domiik',
      'domnique dingazo',
      '066123457',
    ])
      expect(await trouve('/inscriptions', q)).toContain(inscription.body.id);
    for (const q of ['chancelle nkounkoulou', 'nkunkoulou', 'chancel'])
      expect(await trouve('/demandes-bourse', q)).toContain(demande.body.id);
    expect(await trouve('/personnes', 'dominik dingazou')).toContain(
      inscription.body.personneId,
    );
    // Rien de trop éloigné, et les autres filtres restent appliqués.
    expect(await trouve('/inscriptions', 'kouassi')).toEqual([]);
    expect(
      (
        await api('admin')
          .get('/inscriptions?q=dingazou&anneeScolaire=1999-2000')
          .expect(200)
      ).body.data,
    ).toEqual([]);
    // Personnel : prénom et nom dans le désordre, avec une faute.
    expect(
      (
        (await api('rh').get('/rh/employes?q=paul mabiala').expect(200)).body
          .data as Body[]
      ).map((item) => item.id),
    ).toContain(ids.enseignant);
    expect(
      (
        (await api('rh').get('/rh/employes?q=mabyala').expect(200)).body
          .data as Body[]
      ).map((item) => item.id),
    ).toContain(ids.enseignant);
  });

  it('applique chaque rubrique aux catégories choisies et aux valeurs propres', async () => {
    const rubrique = await api('paie')
      .post('/paie/rubriques', {
        code: 'PRIME_CAT',
        libelle: 'Prime des administratifs',
        type: 'GAIN',
        mode: 'FIXE',
        valeur: 5000,
        categories: ['ADMINISTRATIF'],
      })
      .expect(201);
    expect(rubrique.body.categories).toEqual(['ADMINISTRATIF']);
    await api('paie')
      .patch(`/paie/rubriques/${rubrique.body.id}`, { categories: ['CHEF'] })
      .expect(400);
    // Le vacataire n'est pas dans la catégorie, mais reçoit une valeur propre.
    await api('paie')
      .put(`/paie/employes/${ids.enseignant}/rubriques`, {
        rubriqueId: rubrique.body.id,
        valeur: 7000,
      })
      .expect(200);
    const liste = await api('paie').get('/paie/rubriques').expect(200);
    const enregistree = (liste.body as Body[]).find(
      (item) => item.code === 'PRIME_CAT',
    )!;
    expect(enregistree.employes).toHaveLength(1);
    expect(enregistree.employes[0].employe.id).toBe(ids.enseignant);
    // La CNSS est réservée aux salariés.
    expect(
      (liste.body as Body[]).find((item) => item.code === 'CNSS')!.categories,
    ).not.toContain('ENSEIGNANT_VACATAIRE');

    // Paie d'un mois sans autre paie (le mois précédent est déjà pris) : la
    // prime suit la catégorie et la valeur propre.
    const precedent = new Date(
      Date.UTC(annee, maintenant.getUTCMonth() - 3, 1),
    );
    const periode = await api('paie')
      .post('/paie/periodes', {
        annee: precedent.getUTCFullYear(),
        mois: precedent.getUTCMonth() + 1,
      })
      .expect(201);
    const prime = (employe: string) =>
      (
        (periode.body.bulletins as Body[]).find(
          (item) => item.employeId === ids[employe],
        )?.lignes as Body[]
      ).find((ligne) => ligne.code === 'PRIME_CAT')?.montant;
    expect(prime('secretaire')).toBe(5000);
    expect(prime('enseignant')).toBe(7000);
  });

  it('gère le carrousel de la vitrine et ne publie que les diapositives actives', async () => {
    const serveur = app.getHttpServer();
    // Sans connexion : la vitrine lit la liste publique, avec les trois
    // diapositives de départ (sans image), que l'on retire pour la suite.
    const depart = await request(serveur)
      .get('/vitrine/diapositives')
      .expect(200);
    expect(depart.body).toHaveLength(3);
    expect(depart.body.every((item: Body) => item.image === null)).toBe(true);
    for (const item of depart.body as Body[])
      await api('admin')
        .delete(`/vitrine/gestion/diapositives/${item.id}`)
        .expect(200);
    await request(serveur).get('/vitrine/gestion/diapositives').expect(401);
    // Un poste sans le droit « Site vitrine » ne gère pas le carrousel.
    await api('rh').get('/vitrine/gestion/diapositives').expect(403);

    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const ajouter = (champs: Record<string, string>, image = true) => {
      let requete = request(serveur)
        .post('/vitrine/gestion/diapositives')
        .set('Authorization', `Bearer ${tokens.admin}`);
      for (const [cle, valeur] of Object.entries(champs))
        requete = requete.field(cle, valeur);
      return image
        ? requete.attach('image', png, {
            filename: 'campus.png',
            contentType: 'image/png',
          })
        : requete;
    };
    // L'image est obligatoire, et le bouton a besoin d'un lien valable.
    await ajouter({ titre: 'Sans image' }, false).expect(400);
    await ajouter({
      titre: 'Lien douteux',
      boutonLibelle: 'Voir',
      boutonLien: 'javascript:alert(1)',
    }).expect(400);

    const premiere = await ajouter({
      surtitre: 'Rentrée 2026-2027',
      titre: 'Innover. Former. Transformer.',
      texte: 'BTS et Licences professionnalisantes.',
      boutonLibelle: 'Je me pré-inscris',
      boutonLien: '/enregistrements',
    }).expect(201);
    expect(premiere.body).toHaveLength(1);
    const seconde = await ajouter({ titre: 'Bourse locale 2026-2027' }).expect(
      201,
    );
    const [a, b] = seconde.body as Body[];
    expect(b.ordre).toBeGreaterThan(a.ordre);

    // Le public ne voit ni l'auteur ni l'adresse d'hébergement de l'image.
    const publiques = await request(serveur)
      .get('/vitrine/diapositives')
      .expect(200);
    expect(publiques.body.map((item: Body) => item.titre)).toEqual([
      'Innover. Former. Transformer.',
      'Bourse locale 2026-2027',
    ]);
    expect(publiques.body[0].image).toMatch(
      new RegExp(`^/vitrine/diapositives/${a.id}/image\\?v=\\d+$`),
    );
    expect(publiques.body[0].creeParNom).toBeUndefined();
    expect(publiques.body[0].imageUrl).toBeUndefined();

    // Nouvel ordre, puis une diapositive masquée disparaît du site.
    await api('admin')
      .post('/vitrine/gestion/ordre', { ids: [b.id] })
      .expect(400);
    await api('admin')
      .post('/vitrine/gestion/ordre', { ids: [b.id, a.id] })
      .expect(201);
    await request(serveur)
      .patch(`/vitrine/gestion/diapositives/${a.id}`)
      .set('Authorization', `Bearer ${tokens.admin}`)
      .field('actif', 'false')
      .field('titre', 'Innover. Former. Transformer.')
      .expect(200);
    const apres = await request(serveur)
      .get('/vitrine/diapositives')
      .expect(200);
    expect(apres.body.map((item: Body) => item.id)).toEqual([b.id]);

    await api('admin')
      .delete(`/vitrine/gestion/diapositives/${b.id}`)
      .expect(200);
    const fin = await api('admin')
      .get('/vitrine/gestion/diapositives')
      .expect(200);
    expect(fin.body.map((item: Body) => item.id)).toEqual([a.id]);
  });

  it('publie les actualités et les questions fréquentes de la vitrine', async () => {
    const serveur = app.getHttpServer();
    // Contenu de départ : quatorze actualités, la plus récente à la une, et cinq
    // questions (celles qui parlaient de Pointe-Noire ont été retirées).
    const depart = await request(serveur)
      .get('/vitrine/actualites')
      .expect(200);
    expect(depart.body).toHaveLength(14);
    expect(
      (depart.body as Body[]).some((item) =>
        /Pointe-Noire/.test(`${item.titre} ${item.resume}`),
      ),
    ).toBe(false);
    expect(depart.body[0].aLaUne).toBe(true);
    expect(depart.body[0].creeParNom).toBeUndefined();
    const questions = await request(serveur)
      .get('/vitrine/questions')
      .expect(200);
    expect(questions.body).toHaveLength(5);
    await api('rh').get('/vitrine/gestion/actualites').expect(403);

    // Une actualité sans image, puis une autre mise à la une : une seule le reste.
    await api('admin')
      .post('/vitrine/gestion/actualites', {
        titre: 'Sans date',
        categorie: 'Test',
        resume: 'Résumé',
      })
      .expect(400);
    const ajout = await api('admin')
      .post('/vitrine/gestion/actualites', {
        titre: 'Journée portes ouvertes',
        categorie: 'Événement',
        resume: 'Visite des locaux et rencontre avec les enseignants.',
        datePublication: '2026-12-05',
        aLaUne: true,
        lienLibelle: 'Je viens',
        lien: '/enregistrements',
      })
      .expect(201);
    const nouvelle = (ajout.body as Body[]).find(
      (item) => item.titre === 'Journée portes ouvertes',
    )!;
    expect(nouvelle.image).toBeNull();
    expect((ajout.body as Body[]).filter((item) => item.aLaUne)).toHaveLength(
      1,
    );
    const publiques = await request(serveur)
      .get('/vitrine/actualites')
      .expect(200);
    expect(publiques.body[0].titre).toBe('Journée portes ouvertes');

    // Masquée, elle disparaît du site ; supprimée, de la liste.
    await api('admin')
      .patch(`/vitrine/gestion/actualites/${nouvelle.id}`, { actif: false })
      .expect(200);
    const sansElle = await request(serveur)
      .get('/vitrine/actualites')
      .expect(200);
    expect(sansElle.body.some((item: Body) => item.id === nouvelle.id)).toBe(
      false,
    );
    await api('admin')
      .delete(`/vitrine/gestion/actualites/${nouvelle.id}`)
      .expect(200);

    // Questions : ajout, ordre complet exigé, masquage.
    await api('admin')
      .post('/vitrine/gestion/questions', { question: 'Sans réponse ?' })
      .expect(400);
    const liste = await api('admin')
      .post('/vitrine/gestion/questions', {
        question: 'Y a-t-il des cours du soir ?',
        reponse: 'Renseignez-vous auprès du service d’information.',
      })
      .expect(201);
    const ids = (liste.body as Body[]).map((item) => item.id as string);
    expect(ids).toHaveLength(6);
    await api('admin')
      .post('/vitrine/gestion/questions/ordre', { ids: ids.slice(1) })
      .expect(400);
    const reordonnees = await api('admin')
      .post('/vitrine/gestion/questions/ordre', {
        ids: [ids[5], ...ids.slice(0, 5)],
      })
      .expect(201);
    expect(reordonnees.body[0].question).toBe('Y a-t-il des cours du soir ?');
    await api('admin')
      .patch(`/vitrine/gestion/questions/${ids[5]}`, { actif: false })
      .expect(200);
    const visibles = await request(serveur)
      .get('/vitrine/questions')
      .expect(200);
    expect(visibles.body).toHaveLength(5);
  });

  it('évalue le personnel : fiches, campagne, auto-évaluation et note du responsable', async () => {
    const admin = api('admin');
    const base = '/evaluations-personnel';
    // Sans le droit, rien ; « mon évaluation » reste ouverte à chacun.
    await api('accueil').get(base).expect(403);
    await api('accueil').get('/mon-evaluation').expect(200);

    // Deux employés du personnel : l'un a un compte, l'autre non.
    const embaucher = async (nom: string) =>
      (
        await admin
          .post('/rh/employes', {
            nom,
            prenom: 'Test',
            categorie: 'ADMINISTRATIF',
            fonction: 'Agent',
            dateEmbauche: jour,
          })
          .expect(201)
      ).body.id as string;
    const avecCompte = await embaucher('Evalue');
    const sansCompte = await embaucher('Papier');
    await admin
      .patch(`/rh/employes/${avecCompte}`, { utilisateurId: ids.accueil })
      .expect(200);

    // La liste est celle du personnel : ni vacataire, ni personne inventée.
    const { body: depart } = await admin.get(base).expect(200);
    const employes = await app
      .get(
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('../src/prisma/prisma.service').PrismaService,
      )
      .employe.count({
        where: {
          statut: 'ACTIF',
          categorie: { not: 'ENSEIGNANT_VACATAIRE' },
        },
      });
    expect(depart.personnel).toHaveLength(employes);

    const fin = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    const campagne = { periode: 'FIN_ANNEE', dateDebut: jour, dateFin: fin };
    // Sans aucune fiche remplie, il n'y a rien à évaluer.
    await admin.post(`${base}/campagnes`, campagne).expect(400);
    const fiche = `${base}/fiches/${avecCompte}`;
    const rubrique = (titre: string, texte: string) => [
      { titre, lignes: [{ texte }] },
    ];
    await admin
      .patch(fiche, {
        poste: rubrique('Missions', 'Accueillir'),
        objectifs: rubrique('Objectifs', 'Zéro attente'),
      })
      .expect(200);
    await admin.patch(fiche, { modele: 'inconnu' }).expect(400);
    await admin
      .patch(`${base}/fiches/absent`, { modele: 'secretaire-comptable' })
      .expect(404);

    const { body: ouverte } = await admin
      .post(`${base}/campagnes`, campagne)
      .expect(201);
    expect(ouverte.campagnes[0].etat).toBe('EN_COURS');
    expect(ouverte.campagnes[0].evaluations).toHaveLength(1);
    await admin.post(`${base}/campagnes`, campagne).expect(409);
    const evaluation = ouverte.campagnes[0].evaluations[0];
    const chemin = `${base}/evaluations/${evaluation.id}`;

    // Une fiche remplie après l'ouverture rejoint la campagne toute seule ; le
    // modèle ne remplit que ce qui est vide.
    const { body: complete } = await admin
      .patch(`${base}/fiches/${sansCompte}`, { modele: 'secretaire-comptable' })
      .expect(200);
    expect(complete.campagnes[0].evaluations).toHaveLength(2);
    const { body: ajoutee } = await admin
      .patch(fiche, { competences: rubrique('Savoir-être', 'Ponctualité') })
      .expect(200);
    const moi = ajoutee.personnel.find(
      (item: Body) => item.employeId === avecCompte,
    );
    expect([moi.titulaire, moi.compteLie]).toEqual(['Test Evalue', true]);
    const { body: detail } = await admin.get(chemin).expect(200);
    const questions = detail.grille.flatMap((item: Body) => item.lignes);
    expect(questions).toHaveLength(3);
    const notes = (note: number, liste: Body[] = questions) =>
      Object.fromEntries(
        liste.map((item) => [item.id, { note, commentaire: 'ok' }]),
      );

    // Le responsable attend l'auto-évaluation, et ne la lit qu'une fois envoyée.
    await admin
      .put(`${chemin}/responsable`, { notes: notes(3), terminer: true })
      .expect(403);
    await admin
      .put(`${chemin}/fiche-papier`, { notes: notes(5), terminer: true })
      .expect(403);
    const mienne = `/mon-evaluation/${evaluation.id}`;
    await api('prof')
      .put(mienne, { notes: notes(5) })
      .expect(403);
    await api('accueil')
      .put(mienne, { notes: notes(11) })
      .expect(400);
    await api('accueil')
      .put(mienne, { notes: notes(5, [questions[0]]) })
      .expect(200);
    const { body: brouillon } = await admin.get(chemin).expect(200);
    expect(brouillon.notesEmploye).toEqual({});
    await api('accueil')
      .put(mienne, { notes: notes(5, [questions[0]]), terminer: true })
      .expect(400);
    await api('accueil')
      .put(mienne, { notes: notes(5), terminer: true })
      .expect(200);
    await api('accueil')
      .put(mienne, { notes: notes(9) })
      .expect(403);

    // Une question ajoutée à sa fiche lui est redemandée, sans perdre ses notes.
    await admin
      .patch(fiche, {
        objectifs: [
          ...moi.objectifs,
          ...rubrique('En plus', 'Question ajoutée'),
        ],
      })
      .expect(200);
    const rouverte = (await api('accueil').get('/mon-evaluation').expect(200))
      .body.evaluations[0];
    expect(rouverte.employeLe).toBeNull();
    expect(rouverte.notesEmploye[questions[0].id].note).toBe(5);
    const toutes = rouverte.grille.flatMap((item: Body) => item.lignes);
    expect(toutes).toHaveLength(4);
    await api('accueil')
      .put(mienne, { notes: notes(5, toutes), terminer: true })
      .expect(200);

    // La note du responsable reste cachée tant qu'elle n'est pas terminée.
    await admin
      .put(`${chemin}/responsable`, { notes: notes(3, toutes) })
      .expect(200);
    const enCours = await api('accueil').get('/mon-evaluation').expect(200);
    expect(enCours.body.evaluations[0].notesResponsable).toEqual({});
    await admin
      .put(`${chemin}/responsable`, {
        notes: notes(3, toutes),
        commentaire: 'Peut mieux faire',
        terminer: true,
      })
      .expect(200);
    const rendue = await api('accueil').get('/mon-evaluation').expect(200);
    expect(
      rendue.body.evaluations[0].notesResponsable[questions[0].id].note,
    ).toBe(3);

    // Terminée, elle ne bouge plus quand la fiche change.
    const { body: apres } = await admin
      .patch(fiche, { objectifs: [] })
      .expect(200);
    const resume = apres.campagnes[0].evaluations.find(
      (item: Body) => item.id === evaluation.id,
    );
    expect([resume.moyenneEmploye, resume.moyenneResponsable]).toEqual([5, 3]);
    expect((await admin.get(chemin).expect(200)).body.grille).toHaveLength(4);

    // Personne sans compte : le responsable recopie sa fiche papier.
    const papier = apres.campagnes[0].evaluations.find(
      (item: Body) => item.employeId === sansCompte,
    );
    await admin
      .put(`${base}/evaluations/${papier.id}/fiche-papier`, { notes: {} })
      .expect(200);
    await admin
      .post(`${base}/campagnes/${apres.campagnes[0].id}/cloturer`)
      .expect(201);
    await admin
      .put(`${chemin}/responsable`, { notes: notes(8, toutes) })
      .expect(403);
  });

  it('réunit les entrées et les sorties, et classe les étudiants à jour ou non', async () => {
    const admin = api('admin');
    const prisma = app.get(
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../src/prisma/prisma.service').PrismaService,
    );
    const { body: journal } = await admin
      .get(
        `/rapports/journal-operations?debut=${annee - 1}-01-01&fin=${annee + 1}-12-31`,
      )
      .expect(200);
    const sorte = (nature: string) =>
      journal.operations.filter((item: Body) => item.nature === nature);
    expect(sorte('Inscription').length).toBeGreaterThan(0);
    expect(sorte('Salaires').length).toBeGreaterThan(0);
    // Le nom et « pour quoi » d'abord ; la classe se lit à part.
    expect(sorte('Inscription')[0].classe).toMatch(/^(L|M|B)/);
    expect(sorte('Salaires')[0].classe).toBeUndefined();
    const paiements = await prisma.paiement.findMany({
      where: { typePaiement: { notIn: ['REPORT', 'REMBOURSEMENT'] } },
    });
    const manuelles = sorte('Autre entrée')
      .filter((item: Body) => item.sens === 'ENTREE')
      .reduce((total: number, item: Body) => total + item.montant, 0);
    const attendu = paiements.reduce(
      (total: number, item: Body) => total + Number(item.montant),
      0,
    );
    expect(journal.totalEntrees).toBeCloseTo(attendu + manuelles, 2);
    expect(journal.solde).toBeCloseTo(
      journal.totalEntrees - journal.totalSorties,
      2,
    );
    expect(journal.depensesNonPayees.liste).toHaveLength(
      journal.depensesNonPayees.nombre,
    );
    // Report : l'argent au départ, plus ce qui est entré, moins ce qui est sorti.
    expect(journal.report).toBeNull();
    const debut = `${annee - 1}-01-01`;
    await api('finances')
      .put('/rapports/journal-operations/solde-depart', {
        date: debut,
        caisse: 1,
      })
      .expect(403);
    await admin
      .put('/rapports/journal-operations/solde-depart', {
        date: debut,
        caisse: 100000,
        autres: 50000,
      })
      .expect(200);
    const periode = `debut=${annee + 1}-12-31&fin=${annee + 1}-12-31`;
    const { body: plusTard } = await admin
      .get(`/rapports/journal-operations?${periode}`)
      .expect(200);
    expect(plusTard.report).toBeCloseTo(150000 + journal.solde, 2);
    const { body: caisse } = await admin
      .get(`/rapports/journal-operations?${periode}&especes=1`)
      .expect(200);
    const { body: tout } = await admin
      .get(
        `/rapports/journal-operations?debut=${annee - 1}-01-01&fin=${annee + 1}-12-31&especes=1`,
      )
      .expect(200);
    expect(tout.operations.every((item: Body) => item.mode === 'ESPECES')).toBe(
      true,
    );
    expect(tout.report).toBe(100000);
    expect(caisse.report).toBeCloseTo(100000 + tout.solde, 2);
    expect(tout.soldeFin).toBeCloseTo(caisse.report, 2);
    await api('accueil').get('/rapports/journal-operations').expect(403);
    await api('comptable').get('/rapports/journal-operations').expect(200);
    await admin.get('/rapports/journal-operations?debut=hier').expect(400);

    const mois = await prisma.moisScolarite.findFirst({
      orderBy: { dateLimite: 'desc' },
    });
    const { body: suivi } = await admin
      .get(`/rapports/mensualites?mois=${mois.id}`)
      .expect(200);
    expect(suivi.mois.libelle).toBe(mois.libelle);
    expect(suivi.payes + suivi.nonPayes + suivi.rienAPayer).toBe(
      suivi.etudiants.length,
    );
    expect(journal.depensesNonPayees.nombre).toBeGreaterThanOrEqual(0);
    for (const etudiant of suivi.etudiants as Body[])
      expect(etudiant.statut === 'PAYE').toBe(
        etudiant.attendu > 0 && etudiant.reste === 0,
      );
    await admin.get('/rapports/mensualites?mois=demain').expect(400);

    // Les montants dus aux enseignants ne se montrent qu'à la RH et à la paie.
    const recap = '/rh/pointage/enseignants/recapitulatif';
    const { body: vuRh } = await api('rh').get(recap).expect(200);
    const { body: vuScolarite } = await api('scolarite').get(recap).expect(200);
    expect(vuRh.lignes.length).toBeGreaterThan(0);
    for (const ligne of vuRh.lignes as Body[])
      expect(ligne.paie).not.toBeNull();
    for (const ligne of vuScolarite.lignes as Body[])
      expect(ligne.paie).toBeNull();
    const avecHeures = vuRh.lignes.find((item: Body) => item.seances > 0);
    if (avecHeures) {
      const { body: feuille } = await api('rh')
        .get(
          `/rh/pointage/enseignants/fiche?employeId=${avecHeures.employe.id}`,
        )
        .expect(200);
      expect(feuille.heures).toBeCloseTo(avecHeures.heuresFaites, 0);
    }
  });

  // ---------- Commencer et finir au même endroit ----------

  it('embauche avec le contrat dans la même fenêtre, ou n’enregistre rien', async () => {
    const embaucher = (nom: string, contrat: Body) =>
      api('rh').post('/rh/employes', {
        nom,
        prenom: 'Enune',
        categorie: 'ADMINISTRATIF',
        fonction: 'Agent',
        dateEmbauche: jour,
        contrat,
      });
    // Un CDD sans date de fin : ni contrat, ni fiche à moitié remplie.
    await embaucher('Moitie', {
      type: 'CDD',
      dateDebut: jour,
      salaireBase: 100000,
    }).expect(400);
    const cherche = async (user: string, q: string) =>
      (await api(user).get(`/rh/employes?q=${q}`).expect(200)).body
        .data as Body[];
    expect(await cherche('rh', 'Moitie')).toEqual([]);
    const { body: agent } = await embaucher('Contratfois', {
      type: 'CDI',
      dateDebut: jour,
      salaireBase: 100000,
    }).expect(201);
    const { body: fiche } = await api('rh')
      .get(`/rh/employes/${agent.id}`)
      .expect(200);
    expect(fiche.contrats).toHaveLength(1);
    expect(fiche.contrats[0]).toMatchObject({
      type: 'CDI',
      statut: 'ACTIF',
      salaireBase: '100000',
    });
    // La scolarité lit cette liste pour choisir un professeur : sans les salaires.
    expect(JSON.stringify(await cherche('rh', 'Contratfois'))).toContain(
      '100000',
    );
    expect(
      JSON.stringify(await cherche('scolarite', 'Contratfois')),
    ).not.toContain('100000');
  });

  it('remet une demande supprimée avec la fiche de la personne et son argent', async () => {
    const admin = api('admin');
    const { body: demande } = await admin
      .post('/demandes-bourse', {
        nouvellePersonne: {
          nom: 'Corbeille',
          prenom: 'Etu',
          ville: 'Oyo',
          sexe: 'F',
        },
        niveauDemande: 'PREMIERE_ANNEE',
        filiereSouhaitee: 'Informatique',
      })
      .expect(201);
    await admin
      .post('/paiements', {
        demandeBourseId: demande.id,
        montant: 700,
        typePaiement: 'FRAIS_DEPOT',
        modePaiement: 'MOBILE_MONEY',
      })
      .expect(201);
    const personne = `/etudiants/${demande.personneId}`;
    const { body: avant } = await admin.get(personne).expect(200);
    // De l'argent reçu : son niveau ne change plus, la fenêtre le dit d'avance.
    expect(avant.demandes[0].niveauFige).toBe(true);

    const motif = { motif: 'Essai de suppression' };
    await admin.delete(`/demandes-bourse/${demande.id}`, motif).expect(200);
    await admin.delete(`/personnes/${demande.personneId}`, motif).expect(200);
    await admin.get(personne).expect(404);
    const { body: corbeille } = await admin.get('/corbeille').expect(200);
    const element = (corbeille.data ?? corbeille).find(
      (item: Body) =>
        item.type === 'DEMANDE_BOURSE' && item.libelle.includes('Corbeille'),
    );
    // Sa fiche est aussi dans la corbeille : elle revient en même temps.
    const { body: detail } = await admin
      .get(`/corbeille/${element.id}`)
      .expect(200);
    expect(detail.impossible).toBeNull();
    expect(detail.avec).toHaveLength(1);
    await admin.post(`/corbeille/${element.id}/restaurer`).expect(201);
    const { body: apres } = await admin.get(personne).expect(200);
    expect(apres.personne).toMatchObject({ ville: 'Oyo', sexe: 'F' });
    expect(apres.demandes).toHaveLength(1);
    const { body: paiements } = await admin
      .get(`/demandes-bourse/${demande.id}/paiements`)
      .expect(200);
    expect(paiements).toHaveLength(1);
    expect(paiements[0]).toMatchObject({
      montant: '700',
      modePaiement: 'MOBILE_MONEY',
    });
  });

  it('donne un code d’accès sans remplacer celui déjà remis', async () => {
    const { body: etudiants } = await api('admin')
      .get(`/etudiants?annee=${libelleAnnee}`)
      .expect(200);
    const personneIds = (etudiants.etudiants as Body[])
      .filter((item) => item.matricule && item.acces !== 'ACTIF')
      .slice(0, 12)
      .map((item) => item.personneId as string);
    expect(personneIds.length).toBeGreaterThan(0);
    const donner = async (extra: Body = {}) =>
      (
        await api('admin')
          .post('/comptes-etudiants/codes', { personneIds, ...extra })
          .expect(200)
      ).body;
    await donner({ remplacerCodesEnCours: true });
    const encore = await donner();
    expect(encore.fiches).toEqual([]);
    expect(encore.codesConserves).toHaveLength(personneIds.length);
    const nouveaux = await donner({ remplacerCodesEnCours: true });
    expect(nouveaux.fiches).toHaveLength(personneIds.length);
    expect(
      new Set(nouveaux.fiches.map((item: Body) => item.codeActivation)).size,
    ).toBe(personneIds.length);
  });

  it('laisse l’école choisir les formations en ligne de l’application étudiant', async () => {
    const admin = api('admin');
    const serveur = app.getHttpServer();
    const titres = (liste: Body[]) => liste.map((item) => item.titre);
    const cours = {
      titre: 'Notions de base sur les réseaux',
      organisme: 'Cisco',
      remarque: '22 heures',
      lien: 'www.netacad.com/fr/courses/networking-basics',
    };
    // Les six cours de départ ; sans le droit « Site internet », rien.
    const { body: depart } = await admin.get('/formations').expect(200);
    expect(depart).toHaveLength(6);
    expect(depart[0].organisme).toBe('Microsoft');
    await api('rh').get('/formations').expect(403);
    await api('rh').post('/formations', cours).expect(403);

    // Une adresse sans son début se complète ; la nouvelle vient à la fin.
    const { body: ajoutee } = await admin
      .post('/formations', cours)
      .expect(201);
    expect(ajoutee).toHaveLength(7);
    expect(ajoutee[6]).toMatchObject({
      ...cours,
      lien: `https://${cours.lien}`,
    });
    const id = ajoutee[6].id as string;

    // Ni deux fois le même cours, ni une adresse qui n'est pas une page internet.
    const refus: Array<[Body, RegExp]> = [
      [{}, /déjà dans la liste/],
      [{ lien: 'javascript:alert(1)' }, /page internet/],
      [{ lien: 'mon cours' }, /page internet/],
      [{ lien: 'https://nom:secret@exemple.org/cours' }, /page internet/],
      [{ lien: '' }, /À remplir : l'adresse du cours/],
      [{ lien: 'exemple.org/autre', titre: ' ' }, /À remplir : le titre/],
    ];
    for (const [champs, message] of refus) {
      const { body } = await admin
        .post('/formations', { ...cours, ...champs })
        .expect(400);
      expect(body.message).toMatch(message);
    }

    // Corriger un mot garde le reste, et la place choisie déplace les autres.
    const { body: rangee } = await admin
      .patch(`/formations/${id}`, { remarque: '', place: 1 })
      .expect(200);
    expect(rangee[0]).toMatchObject({ id, titre: cours.titre, remarque: null });
    expect(titres(rangee).slice(1)).toEqual(titres(depart));

    // L'étudiant lit la même liste, dans le même ordre, et ne peut pas y toucher.
    const { body: etudiants } = await admin
      .get(`/etudiants?annee=${libelleAnnee}`)
      .expect(200);
    const etudiant = (etudiants.etudiants as Body[]).find(
      (item) => item.matricule && item.acces !== 'ACTIF',
    )!;
    const { body: codes } = await admin
      .post('/comptes-etudiants/codes', {
        personneIds: [etudiant.personneId],
        remplacerCodesEnCours: true,
      })
      .expect(200);
    const { body: session } = await request(serveur)
      .post('/etudiant/auth/activation')
      .send({
        matricule: etudiant.matricule,
        code: codes.fiches[0].codeActivation,
        motDePasse: 'mot-de-passe-essai',
      })
      .expect(200);
    const jeton = `Bearer ${session.access_token}`;
    const { body: vues } = await request(serveur)
      .get('/etudiant/moi/formations')
      .set('Authorization', jeton)
      .expect(200);
    expect(vues).toEqual(rangee);
    await request(serveur).get('/etudiant/moi/formations').expect(401);
    await request(serveur)
      .delete(`/formations/${id}`)
      .set('Authorization', jeton)
      .expect(401);

    const { body: reste } = await admin.delete(`/formations/${id}`).expect(200);
    expect(titres(reste)).toEqual(titres(depart));
    await admin.patch(`/formations/${id}`, { titre: 'Retirée' }).expect(404);
  });

  it('répond aux questions posées avec les mots de tous les jours', async () => {
    const demander = async (question: string, user = 'admin') =>
      (
        await api(user)
          .get(`/assistant/demander?texte=${encodeURIComponent(question)}`)
          .expect(200)
      ).body as Body;
    for (const question of [
      'combien novembre nous a fait encaisser',
      "qui n'a pas payé novembre en L1",
      'combien on a payé de salaires en novembre',
      'comment ajouter un étudiant',
    ])
      expect([question, (await demander(question)).trouve]).toEqual([
        question,
        true,
      ]);
    // Sans le droit de voir l'argent, l'assistant n'en dit rien.
    expect(
      JSON.stringify(await demander("combien d'argent encaissé", 'accueil')),
    ).not.toMatch(/\d F/);
  });

  it('annonce combien de personnes attendent la note de leur responsable', async () => {
    const base = '/evaluations-personnel';
    const { body: liste } = await api('admin').get(base).expect(200);
    // De quoi choisir ses questions, et se reconnaître dans la liste.
    expect(liste.modeles.length).toBeGreaterThan(5);
    const evalue = liste.personnel.find(
      (item: Body) => item.titulaire === 'Test Evalue',
    );
    expect(evalue).toMatchObject({ nomListe: 'Evalue Test', moi: false });
    const { body: compteur } = await api('admin')
      .get(`${base}/compteur`)
      .expect(200);
    expect(compteur.aNoter).toBeGreaterThanOrEqual(0);
    await api('accueil').get(`${base}/compteur`).expect(403);
    const { body: mienne } = await api('accueil')
      .get('/mon-evaluation')
      .expect(200);
    expect(mienne.relie).toBe(true);
    const { body: etranger } = await api('comptable')
      .get('/mon-evaluation')
      .expect(200);
    expect(etranger).toMatchObject({ relie: false, evaluations: [] });
  });
});
