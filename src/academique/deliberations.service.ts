import { situationScolarite } from '../frais-scolarite/frais-scolarite.situation';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { Acteur } from '../common/acteur';
import { parRessemblance, personnesCorrespondantes } from '../common/recherche';
import {
  estDansLeFutur,
  parseDate,
  parseNombre,
  texteOptionnel,
  texteRequis,
} from '../common/saisie';
import { InscriptionsService } from '../inscriptions/inscriptions.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  arrondi,
  classer,
  mention,
  resultatAnnuel,
  resultatMatiere,
  resultatSemestre,
  resultatUE,
} from './academique.rules';
import { niveauSuivant } from './niveaux';
import { StructureService } from './structure.service';

type Body = Record<string, unknown>;

type Ligne = {
  inscriptionId: string;
  personne: {
    id: string;
    nom: string;
    prenom: string;
    matricule: string | null;
    sexe?: string | null;
  };
  moyenne: number | null;
  creditsAcquis: number;
  creditsTotal: number;
  rang: number | null;
  mention: string | null;
  decision: string;
  detail: Record<string, unknown>;
};

type MatiereCredit = {
  code: string;
  nom: string;
  coefficient: number;
  moyenne: number | null;
};
type UniteDetail = {
  code: string;
  nom: string;
  credits: number;
  moyenne: number | null;
  validee: boolean;
  // Année où l'unité a été acquise, quand elle l'était avant cette classe.
  acquise?: string | null;
  matieres: MatiereCredit[];
};
type Tentative = {
  date: string;
  session: string | null;
  notes: Array<{ code: string; nom: string; note: number }>;
  moyenne: number | null;
  validee: boolean;
  saisiParNom: string;
  saisiLe: string;
};

// Ce qui empêche encore de valider des résultats, avec de quoi aller le régler.
type Manque = {
  quoi:
    'MATIERES' | 'ETUDIANTS' | 'DEVOIR' | 'NOTES' | 'VALIDATION' | 'SEMESTRE';
  texte: string;
  coursId?: string;
  evaluationId?: string;
  semestre?: number;
};
const textes = (manques: Manque[]) => manques.map((manque) => manque.texte);

// Résultats d'une classe, délibérations, bulletins et passage en année supérieure.
@Injectable()
export class DeliberationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly structure: StructureService,
    private readonly inscriptions: InscriptionsService,
  ) {}

  private verifierSemestre(value: string | number): number {
    const semestre = Number(value);
    if (![0, 1, 2].includes(semestre))
      throw new BadRequestException(
        "Période inconnue : choisissez un semestre ou l'année entière",
      );
    return semestre;
  }

  private etudiants(classeId: string) {
    return this.prisma.inscription.findMany({
      where: { classeId, statut: { not: 'ABANDONNEE' } },
      include: { personne: true },
      orderBy: [{ personne: { nom: 'asc' } }, { personne: { prenom: 'asc' } }],
    });
  }

  // Résultats de semestre clôturés de ces étudiants dans une autre classe de la
  // même année : un étudiant qui a changé de classe (fin d'un tronc commun) les y
  // a gardés, et ils comptent là où il est maintenant.
  private async semestresAilleurs(
    classe: { id: string; anneeAcademiqueId: string },
    inscriptionIds: string[],
  ) {
    if (!inscriptionIds.length) return [];
    return this.prisma.resultatDeliberation.findMany({
      where: {
        inscriptionId: { in: inscriptionIds },
        deliberation: {
          semestre: { in: [1, 2] },
          statut: 'CLOTUREE',
          classeId: { not: classe.id },
          classe: { anneeAcademiqueId: classe.anneeAcademiqueId },
        },
      },
      include: { deliberation: { select: { semestre: true } } },
    });
  }

  // Semestres qui portent réellement des matières dans la maquette de la classe.
  private async semestresActifs(classeId: string): Promise<number[]> {
    await this.structure.synchroniserCours(classeId);
    const cours = await this.prisma.cours.findMany({
      where: { classeId, matiere: { actif: true } },
      select: { matiere: { select: { ue: { select: { semestre: true } } } } },
    });
    return [...new Set(cours.map((item) => item.matiere.ue.semestre))].sort();
  }

  // ---------- Calcul ----------

  private async calculSemestre(classeId: string, semestre: number) {
    await this.structure.synchroniserCours(classeId);
    const classe = await this.prisma.classe.findUniqueOrThrow({
      where: { id: classeId },
      select: {
        id: true,
        filiereId: true,
        niveau: true,
        anneeAcademiqueId: true,
      },
    });
    const [regles, membres, acquises, cours] = await Promise.all([
      this.structure.regles(),
      this.etudiants(classeId),
      this.structure.unitesAcquises(classe),
      this.prisma.cours.findMany({
        where: { classeId, matiere: { actif: true, ue: { semestre } } },
        include: {
          matiere: { include: { ue: true } },
          evaluations: { include: { notes: true } },
        },
        orderBy: [
          { matiere: { ue: { ordre: 'asc' } } },
          { matiere: { ue: { code: 'asc' } } },
          { matiere: { code: 'asc' } },
        ],
      }),
    ]);
    // Arrivés en cours d'année, déjà délibérés pour ce semestre dans leur ancienne classe.
    const ailleurs = new Set(
      (
        await this.semestresAilleurs(
          classe,
          membres.map((item) => item.id),
        )
      )
        .filter((item) => item.deliberation.semestre === semestre)
        .map((item) => item.inscriptionId),
    );
    const etudiants = membres.filter((item) => !ailleurs.has(item.id));
    const manques: Manque[] = [];
    if (!cours.length)
      manques.push({
        quoi: 'MATIERES',
        texte: `Cette classe n'a pas de matière au semestre ${semestre}`,
      });
    if (!etudiants.length)
      manques.push({
        quoi: 'ETUDIANTS',
        texte: "Cette classe n'a pas d'étudiant",
      });
    for (const item of cours) {
      // Qui a déjà acquis l'unité ne repasse pas la matière.
      const attendus = etudiants.filter(
        (etudiant) =>
          !acquises.get(etudiant.personneId)?.has(item.matiere.ue.code),
      );
      if (etudiants.length && !attendus.length) continue;
      if (!item.evaluations.length)
        manques.push({
          quoi: 'DEVOIR',
          texte: `${item.matiere.nom} : aucun devoir ni examen`,
          coursId: item.id,
        });
      for (const evaluation of item.evaluations) {
        const notes = new Set(
          evaluation.notes
            .filter((note) => note.absent || note.valeur !== null)
            .map((note) => note.inscriptionId),
        );
        const sansNote =
          evaluation.type === 'RATTRAPAGE'
            ? []
            : attendus.filter((etudiant) => !notes.has(etudiant.id));
        const lien = { coursId: item.id, evaluationId: evaluation.id };
        const nom = `${item.matiere.nom}, ${evaluation.libelle}`;
        if (sansNote.length || !notes.size)
          manques.push({
            quoi: 'NOTES',
            texte: !notes.size
              ? `${nom} : aucune note`
              : sansNote.length > 1
                ? `${nom} : ${sansNote.length} notes manquent`
                : `${nom} : il manque la note de ${sansNote[0].personne.prenom} ${sansNote[0].personne.nom}`,
            ...lien,
          });
        else if (evaluation.statut !== 'VALIDEE')
          manques.push({
            quoi: 'VALIDATION',
            texte: `${nom} : toutes les notes sont là`,
            ...lien,
          });
      }
    }
    const unites = [
      ...new Map(
        cours.map((item) => [item.matiere.ueId, item.matiere.ue]),
      ).values(),
    ];

    const lignes = etudiants.map((inscription) => {
      const conservees = acquises.get(inscription.personneId);
      const detailUnites = unites.map((unite) => {
        // Unité validée une année précédente : le redoublant la garde, sans la repasser.
        const conservee = conservees?.get(unite.code);
        if (conservee)
          return {
            code: unite.code,
            nom: unite.nom,
            credits: unite.credits,
            moyenne: conservee.moyenne ?? regles.moyenneValidation,
            validee: true,
            eliminatoire: false,
            acquise: conservee.annee,
            matieres: cours
              .filter((item) => item.matiere.ueId === unite.id)
              .map((item) => ({
                code: item.matiere.code,
                nom: item.matiere.nom,
                coefficient: Number(item.matiere.coefficient),
                controle: null,
                examen: null,
                rattrapage: null,
                moyenne: null,
                complet: true,
              })),
          };
        const matieres = cours
          .filter((item) => item.matiere.ueId === unite.id)
          .map((item) => {
            const resultat = resultatMatiere(
              item.evaluations.map((evaluation) => {
                const note = evaluation.notes.find(
                  (candidate) => candidate.inscriptionId === inscription.id,
                );
                return {
                  type: evaluation.type,
                  bareme: Number(evaluation.bareme),
                  valeur: note?.valeur == null ? null : Number(note.valeur),
                  absent: note?.absent ?? false,
                };
              }),
              regles,
            );
            return {
              code: item.matiere.code,
              nom: item.matiere.nom,
              coefficient: Number(item.matiere.coefficient),
              ...resultat,
            };
          });
        return {
          code: unite.code,
          nom: unite.nom,
          credits: unite.credits,
          ...resultatUE(matieres, regles),
          matieres,
        };
      });
      const bilan = resultatSemestre(detailUnites, regles);
      return {
        inscriptionId: inscription.id,
        personne: inscription.personne,
        moyenne: bilan.moyenne,
        creditsAcquis: bilan.creditsAcquis,
        creditsTotal: bilan.creditsTotal,
        mention: bilan.valide
          ? mention(bilan.moyenne, regles.moyenneValidation)
          : null,
        decision: !bilan.complet
          ? 'INCOMPLET'
          : bilan.valide
            ? 'VALIDE'
            : 'NON_VALIDE',
        detail: { unites: detailUnites, eliminatoire: bilan.eliminatoire },
      };
    });
    const incomplets = lignes.filter((ligne) => ligne.decision === 'INCOMPLET');
    if (incomplets.length && cours.length && !manques.length)
      manques.push({
        quoi: 'NOTES',
        texte:
          incomplets.length > 1
            ? `Il manque des notes pour ${incomplets.length} étudiants`
            : `Il manque des notes pour ${incomplets[0].personne.prenom} ${incomplets[0].personne.nom}`,
      });
    return { manques, lignes: classer(lignes) as Ligne[] };
  }

  private async calculAnnuel(classeId: string, dernierNiveau: boolean) {
    const classe = await this.prisma.classe.findUniqueOrThrow({
      where: { id: classeId },
      select: { id: true, anneeAcademiqueId: true },
    });
    const [regles, etudiants, actifs, deliberations] = await Promise.all([
      this.structure.regles(),
      this.etudiants(classeId),
      this.semestresActifs(classeId),
      this.prisma.deliberation.findMany({
        where: { classeId, semestre: { in: [1, 2] }, statut: 'CLOTUREE' },
        include: { resultats: true },
      }),
    ]);
    const ailleurs = await this.semestresAilleurs(
      classe,
      etudiants.map((item) => item.id),
    );
    const resultatDe = (inscriptionId: string, semestre: number) =>
      deliberations
        .find((item) => item.semestre === semestre)
        ?.resultats.find((item) => item.inscriptionId === inscriptionId) ??
      ailleurs.find(
        (item) =>
          item.inscriptionId === inscriptionId &&
          item.deliberation.semestre === semestre,
      );
    // Les semestres de la maquette, plus ceux suivis dans une classe quittée
    // (le semestre 1 d'un tronc commun quand la filière n'a que le semestre 2).
    const semestresAnnee = [
      ...new Set([
        ...actifs,
        ...ailleurs.map((item) => item.deliberation.semestre),
      ]),
    ].sort();
    const manques: Manque[] = [];
    if (!actifs.length)
      manques.push({
        quoi: 'MATIERES',
        texte: "Cette classe n'a pas encore de matières",
      });
    // Un semestre manque s'il n'est délibéré ni ici ni, pour un étudiant
    // arrivé en cours d'année, dans son ancienne classe.
    for (const semestre of semestresAnnee)
      if (
        !deliberations.some((item) => item.semestre === semestre) &&
        etudiants.some((item) => !resultatDe(item.id, semestre))
      )
        manques.push({
          quoi: 'SEMESTRE',
          texte: `Les résultats du semestre ${semestre} ne sont pas encore validés`,
          semestre,
        });
    const lignes = etudiants.map((inscription) => {
      const semestres = semestresAnnee.map((semestre) => {
        const deliberation = deliberations.find(
          (item) => item.semestre === semestre,
        );
        const resultat = resultatDe(inscription.id, semestre);
        // Étudiant absent d'une délibération : aucun crédit pour ce semestre.
        const creditsTotal =
          resultat?.creditsTotal ??
          deliberation?.resultats[0]?.creditsTotal ??
          0;
        return {
          semestre,
          moyenne: resultat?.moyenne == null ? null : Number(resultat.moyenne),
          creditsAcquis: resultat?.creditsAcquis ?? 0,
          creditsTotal,
          decision: resultat?.decision ?? 'NON_DELIBERE',
          eliminatoire:
            (resultat?.detail as { eliminatoire?: boolean } | undefined)
              ?.eliminatoire === true,
        };
      });
      const bilan = resultatAnnuel(semestres, regles, dernierNiveau);
      return {
        inscriptionId: inscription.id,
        personne: inscription.personne,
        moyenne: bilan.moyenne,
        creditsAcquis: bilan.creditsAcquis,
        creditsTotal: bilan.creditsTotal,
        mention:
          bilan.decision === 'ADMIS'
            ? mention(bilan.moyenne, regles.moyenneValidation)
            : null,
        decision: bilan.decision,
        detail: { semestres },
      };
    });
    return { manques, lignes: classer(lignes) as Ligne[] };
  }

  private synthese(lignes: Ligne[]) {
    const moyennes = lignes
      .map((ligne) => ligne.moyenne)
      .filter((value): value is number => value !== null);
    const reussis = lignes.filter((ligne) =>
      ['VALIDE', 'ADMIS', 'ADMIS_AVEC_DETTES'].includes(ligne.decision),
    ).length;
    return {
      effectif: lignes.length,
      reussis,
      taux: lignes.length ? Math.round((reussis / lignes.length) * 100) : null,
      moyenneClasse: moyennes.length
        ? arrondi(
            moyennes.reduce((total, value) => total + value, 0) /
              moyennes.length,
          )
        : null,
      plusForte: moyennes.length ? Math.max(...moyennes) : null,
      plusFaible: moyennes.length ? Math.min(...moyennes) : null,
    };
  }

  // ---------- Lecture ----------

  async tableau(anneeId?: string) {
    const { annee, classes } = await this.structure.classes(anneeId);
    const lignes = await Promise.all(
      classes.map(async (classe) => ({
        id: classe.id,
        nom: classe.nom,
        niveau: classe.niveau,
        filiere: classe.filiere.nom,
        effectif: classe.effectif,
        semestres: await this.semestresActifs(classe.id),
        deliberations: classe.deliberations,
      })),
    );
    // Combien de matières ont encore des notes à finir : l'écran sait ainsi
    // quelles classes sont prêtes.
    const cours = await this.prisma.cours.findMany({
      where: {
        classeId: { in: lignes.map((ligne) => ligne.id) },
        matiere: { actif: true },
      },
      select: {
        classeId: true,
        matiere: { select: { ue: { select: { semestre: true } } } },
        evaluations: { select: { statut: true } },
      },
    });
    return {
      annee,
      annees: await this.structure.annees(),
      classes: lignes.map((ligne) => ({
        ...ligne,
        aFinir: ligne.semestres.map((semestre) => ({
          semestre,
          matieres: cours.filter(
            (item) =>
              item.classeId === ligne.id &&
              item.matiere.ue.semestre === semestre &&
              (!item.evaluations.length ||
                item.evaluations.some(
                  (evaluation) => evaluation.statut !== 'VALIDEE',
                )),
          ).length,
        })),
      })),
    };
  }

  async resultats(classeId: string, rawSemestre: string | number) {
    const semestre = this.verifierSemestre(rawSemestre);
    const classe = await this.structure.classe(classeId);
    const deliberation = await this.prisma.deliberation.findUnique({
      where: { classeId_semestre: { classeId, semestre } },
      include: {
        resultats: {
          include: { inscription: { include: { personne: true } } },
          orderBy: [{ rang: 'asc' }],
        },
      },
    });
    const entete = {
      classe: {
        id: classe.id,
        nom: classe.nom,
        niveau: classe.niveau,
        filiere: classe.filiere.nom,
        filiereId: classe.filiereId,
        annee: classe.anneeAcademique.libelle,
        anneeId: classe.anneeAcademiqueId,
        anneeCloturee: classe.anneeAcademique.statut === 'CLOTUREE',
        // Le diplôme ne se remet qu'à la fin du dernier niveau.
        finDeCycle: await this.structure.finDeCycle(classe),
      },
      semestre,
      semestres: await this.semestresActifs(classeId),
    };
    if (deliberation?.statut === 'CLOTUREE') {
      const { avecAnnee, rattrapage } = await this.reouverture(
        classeId,
        semestre,
      );
      // Résultats figés : ils ne bougent plus, même si la maquette change.
      const lignes: Ligne[] = deliberation.resultats.map((resultat) => ({
        inscriptionId: resultat.inscriptionId,
        personne: resultat.inscription.personne,
        moyenne: resultat.moyenne === null ? null : Number(resultat.moyenne),
        creditsAcquis: resultat.creditsAcquis,
        creditsTotal: resultat.creditsTotal,
        rang: resultat.rang,
        mention: resultat.mention,
        decision: resultat.decision,
        detail: resultat.detail as Record<string, unknown>,
      }));
      return {
        ...entete,
        statut: 'CLOTUREE',
        // Rouvrir ce semestre rouvre aussi l'année ; un rattrapage noté depuis l'empêche.
        anneeValidee: avecAnnee,
        rattrapageNote: rattrapage,
        deliberation: { ...deliberation, resultats: undefined },
        problemes: [],
        manques: [],
        resultats: lignes,
        synthese: this.synthese(lignes),
      };
    }
    const [{ manques, lignes }, dernierJury] = await Promise.all([
      semestre === 0
        ? this.calculAnnuel(classeId, entete.classe.finDeCycle)
        : this.calculSemestre(classeId, semestre),
      // Le même jury suit souvent plusieurs classes : on le propose d'avance.
      this.prisma.deliberation.findFirst({
        where: { statut: 'CLOTUREE', president: { not: null } },
        orderBy: { dateCloture: 'desc' },
        select: { president: true, membres: true },
      }),
    ]);
    return {
      ...entete,
      statut: 'OUVERTE',
      deliberation: null,
      dernierJury,
      problemes: textes(manques),
      manques,
      resultats: lignes,
      synthese: this.synthese(lignes),
    };
  }

  // ---------- Décisions ----------

  async cloturer(
    classeId: string,
    rawSemestre: string | number,
    body: Body,
    acteur: Acteur,
  ) {
    const semestre = this.verifierSemestre(rawSemestre);
    const classe = await this.structure.classeOuverte(classeId);
    const existante = await this.prisma.deliberation.findUnique({
      where: { classeId_semestre: { classeId, semestre } },
    });
    if (existante?.statut === 'CLOTUREE')
      throw new ConflictException('Ces résultats sont déjà validés');
    const president = texteRequis(
      body.president,
      'Le président du jury',
      3,
      160,
    );
    const { manques, lignes } =
      semestre === 0
        ? await this.calculAnnuel(
            classeId,
            await this.structure.finDeCycle(classe),
          )
        : await this.calculSemestre(classeId, semestre);
    // À la délibération annuelle, chaque unité devient acquise ou à rattraper.
    const credits =
      semestre === 0 && !manques.length
        ? await this.creditsAnnuels(classe, lignes)
        : [];
    // On ne délibère que sur des résultats complets et des notes verrouillées.
    if (manques.length)
      throw new ConflictException(
        `Il manque encore : ${textes(manques).slice(0, 6).join(' ; ')}${manques.length > 6 ? ` ; et ${manques.length - 6} autres choses` : ''}.`,
      );
    const meta = {
      statut: 'CLOTUREE',
      president,
      membres: texteOptionnel(body.membres, 600),
      observations: texteOptionnel(body.observations, 1000),
      clotureParId: acteur.id,
      clotureParNom: acteur.nom,
      dateCloture: new Date(),
    };
    await this.prisma.$transaction(async (transaction) => {
      const deliberation = await transaction.deliberation.upsert({
        where: { classeId_semestre: { classeId, semestre } },
        create: { classeId, semestre, ouverteParNom: acteur.nom, ...meta },
        update: meta,
      });
      await transaction.resultatDeliberation.deleteMany({
        where: { deliberationId: deliberation.id },
      });
      await transaction.resultatDeliberation.createMany({
        data: lignes.map((ligne) => ({
          deliberationId: deliberation.id,
          inscriptionId: ligne.inscriptionId,
          moyenne: ligne.moyenne,
          creditsAcquis: ligne.creditsAcquis,
          creditsTotal: ligne.creditsTotal,
          rang: ligne.rang,
          mention: ligne.mention,
          decision: ligne.decision,
          detail: ligne.detail as Prisma.InputJsonObject,
        })),
      });
      await transaction.creditUE.deleteMany({
        where: { deliberationId: deliberation.id },
      });
      await transaction.creditUE.createMany({
        data: credits.map((credit) => ({
          ...credit,
          deliberationId: deliberation.id,
        })),
      });
    });
    return this.resultats(classeId, semestre);
  }

  // Sort de chaque unité à l'issue de l'année. Acquise : validée, ou compensée
  // par la moyenne du semestre ou de l'année. À rattraper : non acquise par un
  // étudiant admis avec dettes. L'ajourné garde ses unités acquises et refait
  // les autres ; une unité déjà acquise auparavant n'est pas recomptée.
  private async creditsAnnuels(
    classe: {
      id: string;
      filiereId: string;
      niveau: string;
      anneeAcademique: { libelle: string };
      filiere?: { troncCommun: boolean };
    },
    lignes: Ligne[],
  ) {
    // En tronc commun, chaque étudiant garde sa filière : ses crédits y sont comptés.
    const filiereDe = classe.filiere?.troncCommun
      ? new Map(
          (
            await this.prisma.inscription.findMany({
              where: { id: { in: lignes.map((ligne) => ligne.inscriptionId) } },
              select: { id: true, filiereId: true },
            })
          ).map((item) => [item.id, item.filiereId]),
        )
      : null;
    const semestres = await this.prisma.deliberation.findMany({
      where: {
        classeId: classe.id,
        semestre: { in: [1, 2] },
        statut: 'CLOTUREE',
      },
      include: { resultats: true },
    });
    const ailleurs = await this.semestresAilleurs(
      {
        id: classe.id,
        anneeAcademiqueId: (
          await this.prisma.classe.findUniqueOrThrow({
            where: { id: classe.id },
            select: { anneeAcademiqueId: true },
          })
        ).anneeAcademiqueId,
      },
      lignes.map((ligne) => ligne.inscriptionId),
    );
    const credits: Array<
      Omit<Prisma.CreditUECreateManyInput, 'deliberationId'>
    > = [];
    for (const ligne of lignes) {
      const anneeAcquise =
        ligne.creditsTotal > 0 && ligne.creditsAcquis === ligne.creditsTotal;
      // Chaque semestre, là où l'étudiant a été délibéré (ici, ou dans la classe quittée).
      const sources = [1, 2].flatMap((numero) => {
        const resultat =
          semestres
            .find((item) => item.semestre === numero)
            ?.resultats.find(
              (item) => item.inscriptionId === ligne.inscriptionId,
            ) ??
          ailleurs.find(
            (item) =>
              item.inscriptionId === ligne.inscriptionId &&
              item.deliberation.semestre === numero,
          );
        return resultat ? [{ semestre: numero, resultat }] : [];
      });
      for (const { semestre: numeroSemestre, resultat } of sources) {
        const semestreAcquis = resultat.creditsAcquis === resultat.creditsTotal;
        const unites =
          (resultat.detail as { unites?: UniteDetail[] }).unites ?? [];
        for (const unite of unites) {
          if (unite.acquise) continue;
          const acquise = unite.validee || semestreAcquis || anneeAcquise;
          if (!acquise && ligne.decision !== 'ADMIS_AVEC_DETTES') continue;
          credits.push({
            personneId: ligne.personne.id,
            inscriptionId: ligne.inscriptionId,
            filiereId: filiereDe?.get(ligne.inscriptionId) ?? classe.filiereId,
            niveau: classe.niveau,
            annee: classe.anneeAcademique.libelle,
            semestre: numeroSemestre,
            code: unite.code,
            nom: unite.nom,
            credits: unite.credits,
            moyenne: unite.moyenne,
            statut: acquise ? 'ACQUISE' : 'DETTE',
            mode: !acquise ? null : unite.validee ? 'VALIDEE' : 'COMPENSEE',
            matieres: unite.matieres.map((matiere) => ({
              code: matiere.code,
              nom: matiere.nom,
              coefficient: matiere.coefficient,
              moyenne: matiere.moyenne,
            })),
            dateAcquisition: acquise ? new Date() : null,
          });
        }
      }
    }
    return credits;
  }

  /** Ce qui se rouvre avec ces résultats (l'année s'appuie sur ses semestres) et ce qui l'empêche. */
  private async reouverture(classeId: string, semestre: number) {
    const cibles = await this.prisma.deliberation.findMany({
      where: {
        classeId,
        statut: 'CLOTUREE',
        semestre: { in: [semestre, 0] },
      },
      select: { id: true, semestre: true },
    });
    const ids = cibles.map((item) => item.id);
    const credits = await this.prisma.creditUE.findMany({
      where: { deliberationId: { in: ids } },
      select: { mode: true, tentatives: true },
    });
    return {
      ids,
      valides: cibles.some((item) => item.semestre === semestre),
      avecAnnee: semestre !== 0 && cibles.some((item) => item.semestre === 0),
      rattrapage: credits.some(
        (credit) =>
          credit.mode === 'RATTRAPAGE' ||
          (credit.tentatives as unknown[]).length > 0,
      ),
    };
  }

  async rouvrir(classeId: string, rawSemestre: string | number, body: Body) {
    const semestre = this.verifierSemestre(rawSemestre);
    await this.structure.classeOuverte(classeId);
    // Le motif est conservé dans le journal d'audit.
    texteRequis(body.motif, 'La raison', 10, 500);
    const { ids, valides, avecAnnee, rattrapage } = await this.reouverture(
      classeId,
      semestre,
    );
    if (!valides)
      throw new ConflictException('Ces résultats ne sont pas encore validés');
    if (avecAnnee && body.avecAnnee !== true)
      throw new ConflictException(
        "Les résultats de l'année sont déjà validés avec ce semestre : il faut les rouvrir aussi",
      );
    // Un rattrapage déjà passé s'appuie sur cette délibération : on ne l'efface pas.
    if (rattrapage)
      throw new ConflictException(
        'Un étudiant a déjà passé un rattrapage après ces résultats : ils ne peuvent plus être rouverts',
      );
    await this.prisma.$transaction([
      this.prisma.creditUE.deleteMany({
        where: { deliberationId: { in: ids } },
      }),
      this.prisma.resultatDeliberation.deleteMany({
        where: { deliberationId: { in: ids } },
      }),
      this.prisma.deliberation.updateMany({
        where: { id: { in: ids } },
        data: {
          statut: 'OUVERTE',
          clotureParId: null,
          clotureParNom: null,
          dateCloture: null,
        },
      }),
    ]);
    return this.resultats(classeId, semestre);
  }

  // ---------- Bulletins ----------

  // Raison pour laquelle le bulletin est retenu, ou null.
  private async retenue(inscriptionId: string): Promise<string | null> {
    const regles = await this.structure.regles();
    if (!regles.blocageImpayes) return null;
    const finance = await this.inscriptions.findFinance(inscriptionId);
    const scolarite = await situationScolarite(this.prisma, inscriptionId);
    const maintenant = new Date();
    const moisEchus = [
      ...(scolarite?.mensualites ?? []),
      ...(scolarite?.annexes ?? []),
    ]
      .filter((ligne) => ligne.dateLimite && ligne.dateLimite < maintenant)
      .reduce((total, ligne) => total + ligne.reste, 0);
    const reste =
      finance.obligations.reduce(
        (total, obligation) => total + Number(obligation.resteAPayer),
        0,
      ) + moisEchus;
    return reste > 0
      ? `Bulletin retenu : ${reste.toLocaleString('fr-FR')} F restent à payer sur la scolarité`
      : null;
  }

  private async absencesDuSemestre(inscriptionId: string, semestre: number) {
    const absences = await this.prisma.absenceEtudiant.findMany({
      where: {
        inscriptionId,
        ...(semestre
          ? { seance: { cours: { matiere: { ue: { semestre } } } } }
          : {}),
      },
      select: { justifiee: true, seance: { select: { dureeMinutes: true } } },
    });
    const heures = (liste: typeof absences) =>
      Math.round(
        (liste.reduce((total, item) => total + item.seance.dureeMinutes, 0) /
          60) *
          10,
      ) / 10;
    return {
      total: heures(absences),
      injustifiees: heures(absences.filter((item) => !item.justifiee)),
    };
  }

  async bulletin(inscriptionId: string, rawSemestre: string | number) {
    const semestre = this.verifierSemestre(rawSemestre);
    const inscription = await this.prisma.inscription.findUnique({
      where: { id: inscriptionId },
      include: {
        personne: true,
        classe: { include: { filiere: true, anneeAcademique: true } },
      },
    });
    if (!inscription?.classe)
      throw new NotFoundException("Cet étudiant n'est dans aucune classe");
    // Sa classe actuelle, ou celle qu'il a quittée en cours d'année et où ce
    // semestre a été délibéré (fin d'un tronc commun).
    const ici = await this.prisma.deliberation.findUnique({
      where: {
        classeId_semestre: { classeId: inscription.classe.id, semestre },
      },
      include: {
        resultats: true,
        classe: { include: { filiere: true, anneeAcademique: true } },
      },
    });
    const deliberation =
      (ici?.resultats.some((item) => item.inscriptionId === inscriptionId)
        ? ici
        : null) ??
      (await this.prisma.deliberation.findFirst({
        where: {
          semestre,
          statut: 'CLOTUREE',
          resultats: { some: { inscriptionId } },
          classe: { anneeAcademiqueId: inscription.classe.anneeAcademiqueId },
        },
        include: {
          resultats: true,
          classe: { include: { filiere: true, anneeAcademique: true } },
        },
      })) ??
      ici;
    if (deliberation?.statut !== 'CLOTUREE')
      throw new ConflictException(
        "Le bulletin s'imprime une fois les résultats validés",
      );
    const resultat = deliberation.resultats.find(
      (item) => item.inscriptionId === inscriptionId,
    );
    if (!resultat)
      throw new NotFoundException(
        "Cet étudiant n'a pas de résultat pour cette période",
      );
    const retenue = await this.retenue(inscriptionId);
    if (retenue) throw new ForbiddenException(retenue);
    const lignes = deliberation.resultats.map((item) => ({
      inscriptionId: item.inscriptionId,
      personne: inscription.personne,
      moyenne: item.moyenne === null ? null : Number(item.moyenne),
      creditsAcquis: item.creditsAcquis,
      creditsTotal: item.creditsTotal,
      rang: item.rang,
      mention: item.mention,
      decision: item.decision,
      detail: {},
    }));
    return {
      etudiant: inscription.personne,
      inscriptionId,
      classe: {
        nom: this.structure.nomClasse(deliberation.classe),
        niveau: deliberation.classe.niveau,
        filiere: deliberation.classe.filiere.nom,
        annee: deliberation.classe.anneeAcademique.libelle,
      },
      semestre,
      resultat: {
        moyenne: resultat.moyenne === null ? null : Number(resultat.moyenne),
        creditsAcquis: resultat.creditsAcquis,
        creditsTotal: resultat.creditsTotal,
        rang: resultat.rang,
        mention: resultat.mention,
        decision: resultat.decision,
        detail: resultat.detail,
      },
      classeStats: this.synthese(lignes),
      absences: await this.absencesDuSemestre(inscriptionId, semestre),
      deliberation: {
        president: deliberation.president,
        dateCloture: deliberation.dateCloture,
      },
    };
  }

  // Tous les bulletins d'une classe ; ceux qui sont retenus sont signalés, pas livrés.
  async bulletins(classeId: string, rawSemestre: string | number) {
    const semestre = this.verifierSemestre(rawSemestre);
    const etudiants = await this.etudiants(classeId);
    const bulletins: Array<Record<string, unknown>> = [];
    for (const inscription of etudiants) {
      try {
        bulletins.push(await this.bulletin(inscription.id, semestre));
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
        bulletins.push({
          inscriptionId: inscription.id,
          etudiant: inscription.personne,
          retenu: error.message,
        });
      }
    }
    return bulletins;
  }

  // ---------- Passage en année supérieure ----------

  private async contextePassage(classeId: string) {
    const classe = await this.structure.classe(classeId);
    const deliberation = await this.prisma.deliberation.findUnique({
      where: { classeId_semestre: { classeId, semestre: 0 } },
      include: { resultats: true, credits: true },
    });
    if (deliberation?.statut !== 'CLOTUREE')
      throw new ConflictException("Validez d'abord les résultats de l'année");
    const debut = Number(classe.anneeAcademique.libelle.slice(0, 4));
    const suivante = `${debut + 1}-${debut + 2}`;
    const annee = await this.prisma.anneeAcademique.findUnique({
      where: { libelle: suivante },
    });
    const dejaInscrits = new Set(
      (
        await this.prisma.inscription.findMany({
          where: {
            anneeScolaire: suivante,
            personneId: {
              in: classe.inscriptions.map((item) => item.personneId),
            },
          },
          select: { personneId: true },
        })
      ).map((item) => item.personneId),
    );
    // Niveau suivant du cycle ; aucun quand la filière se termine ici.
    const suivant =
      niveauSuivant(
        await this.structure.niveaux(),
        classe.niveau,
        classe.filiere.niveauFinal,
      )?.code ?? null;
    return { classe, deliberation, suivante, annee, dejaInscrits, suivant };
  }

  async passage(classeId: string) {
    const { classe, deliberation, suivante, annee, dejaInscrits, suivant } =
      await this.contextePassage(classeId);
    return {
      anneeSuivante: suivante,
      anneeSuivanteOuverte: Boolean(annee && annee.statut !== 'CLOTUREE'),
      etudiants: classe.inscriptions
        .filter((inscription) => inscription.statut !== 'ABANDONNEE')
        .map((inscription) => {
          const resultat = deliberation.resultats.find(
            (item) => item.inscriptionId === inscription.id,
          );
          const admis =
            resultat?.decision === 'ADMIS' ||
            resultat?.decision === 'ADMIS_AVEC_DETTES';
          const credits = deliberation.credits.filter(
            (credit) => credit.inscriptionId === inscription.id,
          );
          const total = (statut: string) =>
            credits
              .filter((credit) => credit.statut === statut)
              .reduce((somme, credit) => somme + credit.credits, 0);
          return {
            inscriptionId: inscription.id,
            personne: inscription.personne,
            decision: resultat?.decision ?? 'NON_DELIBERE',
            // Admis en dernière année : fin de cycle, pas de réinscription.
            niveauSuivant: !resultat ? null : admis ? suivant : classe.niveau,
            dejaInscrit: dejaInscrits.has(inscription.personneId),
            // Sa propre filière : celle de la classe, sauf en tronc commun.
            filiere: inscription.filiere,
            filiereId: inscription.filiereId,
            // Admis avec dettes : crédits à repasser. Ajourné : crédits qu'il garde.
            creditsARattraper: total('DETTE'),
            creditsConserves: admis ? 0 : total('ACQUISE'),
          };
        }),
    };
  }

  async reinscrire(classeId: string, body: Body, acteur: Acteur) {
    const { suivante, annee } = await this.contextePassage(classeId);
    if (!annee || annee.statut === 'CLOTUREE')
      throw new ConflictException(
        `L'année ${suivante} n'existe pas encore : ajoutez-la dans « Réglages », « Années scolaires »`,
      );
    const choisis = new Set(
      Array.isArray(body.inscriptionIds)
        ? body.inscriptionIds.filter(
            (id): id is string => typeof id === 'string',
          )
        : [],
    );
    if (!choisis.size)
      throw new BadRequestException('Choisissez au moins un étudiant');
    const { etudiants } = await this.passage(classeId);
    let creees = 0;
    const ignorees: Array<{ nom: string; raison: string }> = [];
    for (const etudiant of etudiants) {
      if (!choisis.has(etudiant.inscriptionId)) continue;
      const nom = `${etudiant.personne.prenom} ${etudiant.personne.nom}`;
      if (etudiant.dejaInscrit) {
        ignorees.push({ nom, raison: `déjà inscrit pour ${suivante}` });
        continue;
      }
      if (!etudiant.niveauSuivant) {
        ignorees.push({
          nom,
          raison: 'études terminées, ou résultats pas encore validés',
        });
        continue;
      }
      // Passe par le circuit normal d'inscription : pièces et frais du niveau sont créés.
      await this.inscriptions.create(
        {
          personneId: etudiant.personne.id,
          anneeScolaire: suivante,
          niveau: etudiant.niveauSuivant,
          filiere: etudiant.filiere,
          filiereId: etudiant.filiereId ?? undefined,
        },
        acteur.id,
      );
      creees += 1;
    }
    return { creees, ignorees, anneeSuivante: suivante };
  }

  // ---------- Crédits à rattraper ----------

  // Unités dues par les étudiants admis avec dettes, et celles déjà rattrapées.
  async dettes(query: { statut?: string; q?: string }) {
    const recherche = query.q?.trim();
    const trouves = recherche
      ? await personnesCorrespondantes(this.prisma, recherche)
      : [];
    const [credits, filieres, regles] = await Promise.all([
      this.prisma.creditUE.findMany({
        where: {
          ...(query.statut === 'RATTRAPEES'
            ? { mode: 'RATTRAPAGE' }
            : query.statut === 'TOUTES'
              ? { OR: [{ statut: 'DETTE' }, { mode: 'RATTRAPAGE' }] }
              : { statut: 'DETTE' }),
          ...(recherche
            ? {
                personneId: { in: trouves },
              }
            : {}),
        },
        include: {
          personne: {
            select: { id: true, nom: true, prenom: true, matricule: true },
          },
        },
        orderBy: [
          { personne: { nom: 'asc' } },
          { personne: { prenom: 'asc' } },
          { semestre: 'asc' },
          { code: 'asc' },
        ],
        take: 500,
      }),
      this.prisma.filiere.findMany({ select: { id: true, nom: true } }),
      this.structure.regles(),
    ]);
    const noms = new Map(filieres.map((filiere) => [filiere.id, filiere.nom]));
    return {
      moyenneValidation: regles.moyenneValidation,
      dettes: credits.map((credit) => ({
        ...credit,
        moyenne: credit.moyenne === null ? null : Number(credit.moyenne),
        filiere: noms.get(credit.filiereId) ?? '',
      })),
    };
  }

  // Résultat d'une épreuve de rattrapage : une note par matière repassée. Une
  // note ne remplace l'ancienne que si elle est meilleure ; l'unité est acquise
  // dès que sa moyenne atteint le seuil de validation.
  async rattraper(id: string, body: Body, acteur: Acteur) {
    const credit = await this.prisma.creditUE.findUnique({ where: { id } });
    if (!credit)
      throw new NotFoundException("Cette unité à rattraper n'existe plus");
    if (credit.statut !== 'DETTE')
      throw new ConflictException('Cette unité est déjà rattrapée');
    const date = parseDate(body.date, "La date de l'épreuve");
    if (estDansLeFutur(date))
      throw new BadRequestException(
        "La date du rattrapage n'est pas encore passée",
      );
    const regles = await this.structure.regles();
    const saisies = Array.isArray(body.notes) ? (body.notes as Body[]) : [];
    const notes: Tentative['notes'] = [];
    const matieres = (credit.matieres as MatiereCredit[]).map((matiere) => {
      const saisie = saisies.find((item) => item?.code === matiere.code);
      if (
        saisie?.note === undefined ||
        saisie.note === null ||
        saisie.note === ''
      )
        return matiere;
      const note = parseNombre(saisie.note, `La note de ${matiere.nom}`, 0, 20);
      notes.push({ code: matiere.code, nom: matiere.nom, note });
      return { ...matiere, moyenne: Math.max(note, matiere.moyenne ?? 0) };
    });
    if (!notes.length)
      throw new BadRequestException('Mettez au moins une note');
    const bilan = resultatUE(matieres, regles);
    const tentative: Tentative = {
      date: date.toISOString(),
      session: texteOptionnel(body.session, 120),
      notes,
      moyenne: bilan.moyenne,
      validee: bilan.validee,
      saisiParNom: acteur.nom,
      saisiLe: new Date().toISOString(),
    };
    return this.prisma.creditUE.update({
      where: { id },
      data: {
        matieres,
        moyenne: bilan.moyenne,
        tentatives: [...(credit.tentatives as Tentative[]), tentative],
        ...(bilan.validee
          ? { statut: 'ACQUISE', mode: 'RATTRAPAGE', dateAcquisition: date }
          : {}),
      },
    });
  }

  // ---------- Relevé annuel, attestation de réussite et diplôme ----------

  // Tout ce que portent les documents de fin d'année d'un étudiant : notes des
  // deux semestres, résultat annuel, crédits restant dus, et s'il est diplômé.
  async releve(inscriptionId: string) {
    const inscription = await this.prisma.inscription.findUnique({
      where: { id: inscriptionId },
      include: {
        personne: true,
        classe: { include: { filiere: true, anneeAcademique: true } },
      },
    });
    if (!inscription?.classe)
      throw new NotFoundException("Cet étudiant n'est dans aucune classe");
    const classe = inscription.classe;
    const deliberations = await this.prisma.deliberation.findMany({
      where: { classeId: classe.id, statut: 'CLOTUREE' },
      include: { resultats: true },
      orderBy: { semestre: 'asc' },
    });
    const annuelle = deliberations.find((item) => item.semestre === 0);
    const annuel = annuelle?.resultats.find(
      (item) => item.inscriptionId === inscriptionId,
    );
    if (!annuelle || !annuel)
      throw new ConflictException(
        "Le relevé s'imprime une fois les résultats de l'année validés",
      );
    const retenue = await this.retenue(inscriptionId);
    if (retenue) throw new ForbiddenException(retenue);
    // Semestres délibérés dans une classe quittée en cours d'année.
    const semestresQuittes = await this.prisma.deliberation.findMany({
      where: {
        semestre: { in: [1, 2] },
        statut: 'CLOTUREE',
        classeId: { not: classe.id },
        resultats: { some: { inscriptionId } },
        classe: { anneeAcademiqueId: classe.anneeAcademiqueId },
      },
      include: { resultats: { where: { inscriptionId } } },
    });
    const [credits, niveaux, finDeCycle] = await Promise.all([
      // Toutes les unités de l'étudiant dans la filière, tous niveaux confondus.
      this.prisma.creditUE.findMany({
        where: {
          personneId: inscription.personneId,
          // En tronc commun, l'étudiant garde sa filière : ses unités y sont.
          filiereId: inscription.filiereId ?? classe.filiereId,
        },
        orderBy: [{ niveau: 'asc' }, { semestre: 'asc' }, { code: 'asc' }],
      }),
      this.structure.niveaux(),
      this.structure.finDeCycle(classe),
    ]);
    const sort = new Map(
      credits
        .filter((credit) => credit.inscriptionId === inscriptionId)
        .map((credit) => [credit.code, credit]),
    );
    const dettes = credits
      .filter((credit) => credit.statut === 'DETTE')
      .map((credit) => ({
        niveau: credit.niveau,
        annee: credit.annee,
        code: credit.code,
        nom: credit.nom,
        credits: credit.credits,
      }));
    return {
      etudiant: inscription.personne,
      inscriptionId,
      classe: {
        nom: this.structure.nomClasse(classe),
        niveau: classe.niveau,
        filiere: classe.filiere.nom,
        annee: classe.anneeAcademique.libelle,
      },
      semestres: [1, 2]
        .map(
          (numero) =>
            deliberations.find((item) => item.semestre === numero) ??
            semestresQuittes.find((item) => item.semestre === numero),
        )
        .flatMap((deliberation) => {
          if (!deliberation) return [];
          const resultat = deliberation.resultats.find(
            (item) => item.inscriptionId === inscriptionId,
          );
          if (!resultat) return [];
          const unites =
            (resultat.detail as { unites?: UniteDetail[] }).unites ?? [];
          return [
            {
              semestre: deliberation.semestre,
              moyenne:
                resultat.moyenne === null ? null : Number(resultat.moyenne),
              creditsAcquis: resultat.creditsAcquis,
              creditsTotal: resultat.creditsTotal,
              decision: resultat.decision,
              unites: unites.map((unite) => ({
                ...unite,
                // ACQUISE, DETTE, ou NON_ACQUISE (à refaire en redoublant).
                statut: unite.acquise
                  ? 'ACQUISE'
                  : (sort.get(unite.code)?.statut ?? 'NON_ACQUISE'),
                mode: unite.acquise
                  ? 'ANTERIEURE'
                  : (sort.get(unite.code)?.mode ?? null),
              })),
            },
          ];
        }),
      resultat: {
        moyenne: annuel.moyenne === null ? null : Number(annuel.moyenne),
        creditsAcquis: annuel.creditsAcquis,
        creditsTotal: annuel.creditsTotal,
        rang: annuel.rang,
        mention: annuel.mention,
        decision: annuel.decision,
      },
      effectif: annuelle.resultats.length,
      dettes,
      finDeCycle,
      diplome:
        niveaux.find((niveau) => niveau.code === classe.niveau)?.diplome ??
        null,
      // Le diplôme suppose l'année finale validée et plus aucun crédit dû.
      diplomable: finDeCycle && annuel.decision === 'ADMIS' && !dettes.length,
      absences: await this.absencesDuSemestre(inscriptionId, 0),
      deliberation: {
        president: annuelle.president,
        dateCloture: annuelle.dateCloture,
      },
    };
  }

  // Relevés de toute une classe ; ceux qui sont retenus sont signalés, pas livrés.
  async releves(classeId: string) {
    const etudiants = await this.etudiants(classeId);
    const releves: Array<Record<string, unknown>> = [];
    for (const inscription of etudiants) {
      try {
        releves.push(await this.releve(inscription.id));
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
        releves.push({
          inscriptionId: inscription.id,
          etudiant: inscription.personne,
          retenu: error.message,
        });
      }
    }
    return releves;
  }

  // ---------- Parcours d'un étudiant ----------

  // Étudiants (personnes affectées à une classe) par nom, prénom ou matricule.
  async rechercherEtudiants(q?: string) {
    if (!(q ?? '').trim()) return [];
    const trouves = await personnesCorrespondantes(this.prisma, q ?? '', {
      voisins: true,
    });
    const personnes = await this.prisma.personne.findMany({
      where: {
        OR: [
          { matricule: { not: null } },
          { inscriptions: { some: { classeId: { not: null } } } },
        ],
        id: { in: trouves },
      },
      select: {
        id: true,
        nom: true,
        prenom: true,
        matricule: true,
        inscriptions: {
          where: { classeId: { not: null } },
          select: {
            classe: { include: { filiere: true, anneeAcademique: true } },
          },
          orderBy: { dateInscription: 'desc' },
          take: 1,
        },
      },
    });
    // Le nom le plus ressemblant d'abord.
    const rangees = parRessemblance(personnes, trouves, ({ id }) => id);
    return rangees.slice(0, 8).map(({ inscriptions, ...personne }) => {
      const classe = inscriptions[0]?.classe;
      return {
        ...personne,
        classe: classe
          ? {
              nom: this.structure.nomClasse(classe),
              annee: classe.anneeAcademique.libelle,
            }
          : null,
      };
    });
  }

  // Tout le cursus d'un étudiant : une ligne par année, avec la classe, les
  // résultats des délibérations clôturées, les absences et les crédits.
  async parcours(personneId: string) {
    const personne = await this.prisma.personne.findUnique({
      where: { id: personneId },
      select: {
        id: true,
        nom: true,
        prenom: true,
        matricule: true,
        sexe: true,
        telephone: true,
        dateNaissance: true,
        lieuNaissance: true,
      },
    });
    if (!personne) throw new NotFoundException('Étudiant introuvable');
    const [inscriptions, credits] = await Promise.all([
      this.prisma.inscription.findMany({
        where: { personneId },
        include: {
          classe: { include: { filiere: true, anneeAcademique: true } },
          historiqueClasses: {
            include: { classe: { include: { filiere: true } } },
            orderBy: { du: 'asc' },
          },
          resultats: {
            where: { deliberation: { statut: 'CLOTUREE' } },
            include: {
              deliberation: {
                select: {
                  semestre: true,
                  _count: { select: { resultats: true } },
                },
              },
            },
          },
        },
        orderBy: [{ anneeScolaire: 'asc' }, { dateInscription: 'asc' }],
      }),
      this.prisma.creditUE.findMany({
        where: { personneId },
        orderBy: [{ annee: 'asc' }, { semestre: 'asc' }, { code: 'asc' }],
      }),
    ]);
    const annees = await Promise.all(
      inscriptions.map(async (inscription) => {
        const classe = inscription.classe;
        const sort = new Map(
          credits
            .filter((credit) => credit.inscriptionId === inscription.id)
            .map((credit) => [credit.code, credit]),
        );
        const annuel = inscription.resultats.find(
          (item) => item.deliberation.semestre === 0,
        );
        return {
          inscriptionId: inscription.id,
          annee: classe?.anneeAcademique.libelle ?? inscription.anneeScolaire,
          niveau: classe?.niveau ?? inscription.niveau,
          // Sa propre filière (en tronc commun, ce n'est pas celle de la classe).
          filiere: inscription.filiere,
          statut: inscription.statut,
          classe: classe
            ? { id: classe.id, nom: this.structure.nomClasse(classe) }
            : null,
          // Les classes suivies cette année, dans l'ordre (tronc commun, puis filière).
          historique: inscription.historiqueClasses.map((passage) => ({
            classe: {
              id: passage.classe.id,
              nom: this.structure.nomClasse(passage.classe),
              troncCommun: passage.classe.filiere.troncCommun,
            },
            du: passage.du,
            au: passage.au,
            motif: passage.motif,
            parNom: passage.parNom,
          })),
          semestres: inscription.resultats
            .filter((item) => item.deliberation.semestre !== 0)
            .sort((a, b) => a.deliberation.semestre - b.deliberation.semestre)
            .map((resultat) => ({
              semestre: resultat.deliberation.semestre,
              moyenne:
                resultat.moyenne === null ? null : Number(resultat.moyenne),
              creditsAcquis: resultat.creditsAcquis,
              creditsTotal: resultat.creditsTotal,
              decision: resultat.decision,
              unites: (
                (resultat.detail as { unites?: UniteDetail[] }).unites ?? []
              ).map((unite) => ({
                ...unite,
                // Avant la délibération annuelle, seul le semestre fait foi.
                statut: unite.acquise
                  ? 'ACQUISE'
                  : (sort.get(unite.code)?.statut ??
                    (unite.validee ? 'ACQUISE' : 'NON_ACQUISE')),
                mode: unite.acquise
                  ? 'ANTERIEURE'
                  : (sort.get(unite.code)?.mode ?? null),
              })),
            })),
          resultat: annuel
            ? {
                moyenne:
                  annuel.moyenne === null ? null : Number(annuel.moyenne),
                creditsAcquis: annuel.creditsAcquis,
                creditsTotal: annuel.creditsTotal,
                rang: annuel.rang,
                mention: annuel.mention,
                decision: annuel.decision,
                effectif: annuel.deliberation._count.resultats,
              }
            : null,
          absences: classe
            ? await this.absencesDuSemestre(inscription.id, 0)
            : { total: 0, injustifiees: 0 },
          // Scolarité impayée : les documents de cette année ne sont pas remis.
          retenue: classe ? await this.retenue(inscription.id) : null,
        };
      }),
    );
    // Une unité acquise puis reprise en redoublant ne compte qu'une fois.
    const acquises = new Map(
      credits
        .filter((credit) => credit.statut === 'ACQUISE')
        .map((credit) => [
          `${credit.filiereId}:${credit.niveau}:${credit.code}`,
          credit.credits,
        ]),
    );
    return {
      etudiant: personne,
      annees,
      credits: {
        acquis: [...acquises.values()].reduce((a, b) => a + b, 0),
        dettes: credits
          .filter((credit) => credit.statut === 'DETTE')
          .map((credit) => ({
            niveau: credit.niveau,
            annee: credit.annee,
            code: credit.code,
            nom: credit.nom,
            credits: credit.credits,
          })),
      },
    };
  }
}
