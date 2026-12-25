import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { peut, type Acteur } from '../common/acteur';
import { FinancesService } from '../depenses/finances.service';
import { lireSituationsScolarite } from '../frais-scolarite/frais-scolarite.situation';
import { ressemblance } from '../common/recherche';
import { PrismaService } from '../prisma/prisma.service';
import { SuiviFinancesService } from '../rapports/suivi-finances.service';
import { bornesLocales, jourLocal } from '../rapports/suivi-finances.rules';
import { anneeAcademiqueCourante, date, nomClasse } from './assistant.outils';
import {
  ModeleLangage,
  type Choix,
  type Periode,
  type Referentiels,
  type Suite,
} from './assistant.modele';
import {
  chercherEtudiants,
  droitsManquants,
  memeLibelle,
} from './assistant.recherche';
import {
  aUnMotInconnu,
  etudesCitees,
  moisCite,
  normaliser,
  peutPoser,
  questionDirecte,
  questionsVisibles,
  rechercher,
  reformulationFidele,
  relire,
  seDetache,
  type Lecture,
  type Trouvaille,
} from './assistant.rules';
import {
  DESCRIPTIONS_DOMAINES,
  DOMAINES,
  type Contexte,
  type Etudes,
  type Question,
  type Reponse,
} from './assistant.types';
import { CATALOGUE } from './catalogue';
import { lirePeriodeTexte } from './assistant.periode';
import { ECRANS } from './ecrans';
import { RechercheVecteurs } from './assistant.vecteurs';

// Similarité (cosinus) mesurée sur des demandes réelles et hors sujet : les
// vraies questions dépassent 0,865, « bonjour » ou « une blague » restent dessous.
const SEUIL_SENS_REPONSE = 0.865;
const SEUIL_SENS_SUGGESTION = 0.85;

export type Option = { valeur: string; libelle: string };

// Ce que l'écran reçoit d'une question : jamais sa fonction de calcul.
const fiche = (question: Question) => ({
  id: question.id,
  domaine: question.domaine,
  question: question.question,
  parametre: question.parametre ?? null,
  ecran: question.ecran
    ? { libelle: ECRANS[question.ecran], chemin: question.ecran }
    : null,
});

// Une liste vide n'apprend rien : on le dit avec des mots.
// « 0 étudiant n'a pas de carte » devient « Personne pour l'instant ».
const siVide = (question: string, reponse: Reponse): Reponse => {
  if (reponse.liste?.lignes.length) return reponse;
  const sansListe = { ...reponse, liste: undefined };
  const { texte } = reponse;
  if (!/(^|\s)0 /.test(texte)) return sansListe;
  const debut = /^0 /.test(texte) ? '' : /^([^,:]*[,:] )0 /.exec(texte)?.[1];
  // Une réponse qui compte aussi autre chose garde ses nombres.
  const queDesZeros =
    debut !== undefined &&
    (texte.slice(debut.length).match(/\d+/g) ?? []).every(
      (nombre) => Number(nombre) === 0,
    );
  if (!queDesZeros && (!reponse.liste || /^combien/i.test(question)))
    return sansListe;
  const qui = /^(qui|à qui)\b/i.test(question);
  if (debut)
    return {
      ...sansListe,
      texte: `${debut}${qui ? 'personne' : "il n'y en a pas"}.`,
    };
  return {
    ...sansListe,
    texte: `${qui ? 'Personne' : "Il n'y en a pas"} pour l'instant.`,
  };
};

const enPhrase = (reponse: Reponse): Reponse => ({
  ...reponse,
  texte: reponse.texte.charAt(0).toUpperCase() + reponse.texte.slice(1),
});

// On dit toujours de qui l'on parle : « En L1, 12 étudiants… », ou que la
// réponse vaut pour toute l'école quand elle ne sait pas se limiter.
function pourQui(
  { etudes: limitee, parametre, question }: Question,
  etudes: Etudes | null,
  reponse: Reponse,
): Reponse {
  if (!etudes) return reponse;
  const { texte } = reponse;
  if (limitee)
    return {
      ...reponse,
      texte: `En ${etudes.libelle}, ${texte.charAt(0).toLowerCase()}${texte.slice(1)}`,
    };
  return parametre || /chaque|par (niveau|classe|filière)/.test(question)
    ? reponse
    : {
        ...reponse,
        texte: `${texte} C'est pour toute l'école, pas seulement ${etudes.libelle}.`,
      };
}

const refus = (sujet?: string) =>
  `Votre poste ne permet pas de voir ça${sujet ? ` (${sujet})` : ''}. Demandez à la personne qui s'en occupe.`;

@Injectable()
export class AssistantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly suivi: SuiviFinancesService,
    private readonly finances: FinancesService,
    private readonly modele: ModeleLangage,
    private readonly vecteurs: RechercheVecteurs,
  ) {}

  async catalogue(acteur: Acteur) {
    const employe = await this.prisma.employe.findUnique({
      where: { utilisateurId: acteur.id },
      select: { categorie: true },
    });
    const visibles = questionsVisibles(acteur, CATALOGUE).filter(
      ({ pour }) =>
        !pour ||
        (pour === 'employe'
          ? Boolean(employe)
          : employe?.categorie.startsWith('ENSEIGNANT')),
    );
    return {
      total: CATALOGUE.length,
      modele: this.modele.disponible,
      questions: visibles.map(fiche),
    };
  }

  // La question demandée, si elle existe et que l'utilisateur peut la poser.
  private question(acteur: Acteur, id: string) {
    const question = CATALOGUE.find((item) => item.id === id);
    if (!question) throw new NotFoundException("Cette question n'existe plus.");
    if (!peutPoser(acteur, question)) throw new ForbiddenException(refus());
    return question;
  }

  private async contexte(
    acteur: Acteur,
    parametre: string | null,
    periode: Periode | null = null,
    etudes: Etudes | null = null,
  ): Promise<Contexte> {
    const employe = await this.prisma.employe.findUnique({
      where: { utilisateurId: acteur.id },
      select: { id: true, categorie: true },
    });
    // Comme l'écran Enseignement : sans rôle de scolarité, un enseignant ne voit que ses cours.
    const restreint =
      !peut(acteur, 'view:academics') &&
      !peut(acteur, 'view:deliberations') &&
      Boolean(employe?.categorie.startsWith('ENSEIGNANT'));
    return {
      prisma: this.prisma,
      acteur,
      maintenant: new Date(),
      parametre,
      enseignantId: restreint ? employe!.id : null,
      employeId: employe?.id ?? null,
      periode: periode
        ? { ...bornesLocales(periode.du, periode.au), libelle: periode.libelle }
        : null,
      etudes,
      situations: () => lireSituationsScolarite(this.prisma),
      suivi: this.suivi,
      finances: this.finances,
    };
  }

  // Les choix possibles pour le paramètre d'une question (classe, mois…).
  async options(acteur: Acteur, id: string): Promise<Option[]> {
    const question = this.question(acteur, id);
    const contexte = await this.contexte(acteur, null);
    switch (question.parametre?.type) {
      case 'classe': {
        const annee = await anneeAcademiqueCourante(contexte);
        if (!annee) return [];
        const classes = await this.prisma.classe.findMany({
          where: {
            anneeAcademiqueId: annee.id,
            ...(contexte.enseignantId
              ? { cours: { some: { enseignantId: contexte.enseignantId } } }
              : {}),
          },
          include: { filiere: { select: { code: true } } },
          orderBy: [
            { filiere: { code: 'asc' } },
            { niveau: 'asc' },
            { groupe: 'asc' },
          ],
        });
        return classes.map((classe) => ({
          valeur: classe.id,
          libelle: nomClasse(classe),
        }));
      }
      case 'mois': {
        const mois = await this.prisma.moisScolarite.findMany({
          orderBy: { dateLimite: 'asc' },
        });
        return mois.map((item) => ({
          valeur: item.id,
          libelle: `${item.libelle} ${item.anneeScolaire} (avant le ${date(item.dateLimite)})`,
        }));
      }
      case 'filiere': {
        const filieres = await this.prisma.filiere.findMany({
          where: { actif: true },
          orderBy: { nom: 'asc' },
        });
        return filieres.map((item) => ({ valeur: item.id, libelle: item.nom }));
      }
      default:
        return [];
    }
  }

  async repondre(
    acteur: Acteur,
    id: string,
    parametre?: string | null,
    periode: Periode | null = null,
    echeance = Date.now() + 10000,
    etudes: Etudes | null = null,
  ) {
    const question = this.question(acteur, id);
    const valeur = parametre?.trim().slice(0, 80) || null;
    const retenue = question.periode ? periode : null;
    const contexte = await this.contexte(acteur, valeur, retenue, etudes);
    const reponse = pourQui(
      question,
      etudes,
      enPhrase(siVide(question.question, await question.repondre(contexte))),
    );
    return {
      question: fiche(question),
      parametre: valeur,
      periode: retenue?.libelle ?? null,
      reponse,
      formulation: await this.formuler(question, reponse, echeance),
    };
  }

  // Une question touchée parmi celles que l'assistant proposait : la période, le
  // nom ou la classe déjà écrits dans la demande sont repris.
  async repondreDemande(acteur: Acteur, id: string, demande: string) {
    const question = this.question(acteur, id);
    const texte = demande.trim().slice(0, 400);
    const type = question.parametre?.type;
    const lecture = await this.lire(acteur, texte);
    const parametre = !type
      ? null
      : type === 'nom'
        ? lecture.nom
        : await this.choixCite(acteur, question, null, lecture.phrase);
    if (type && !parametre && !question.parametre?.facultatif)
      return { question: fiche(question), besoinParametre: true };
    return this.repondre(
      acteur,
      id,
      parametre,
      lirePeriodeTexte(lecture.phrase, jourLocal(new Date())),
      undefined,
      await this.etudes(lecture.phrase),
    );
  }

  // La classe, la filière ou le mois à payer que cite la demande.
  private async choixCite(
    acteur: Acteur,
    question: Question,
    valeur: string | null,
    phrase: string,
  ) {
    const trouve = trouverOption(
      await this.options(acteur, question.id),
      valeur,
      phrase,
    );
    if (trouve || question.parametre?.type !== 'mois') return trouve;
    const calendrier = await this.prisma.moisScolarite.findMany();
    return moisCite(phrase, calendrier, new Date())?.id ?? null;
  }

  // « Cette année », « depuis la rentrée » : l'année scolaire, jusqu'à aujourd'hui.
  private async anneeCitee(
    phrase: string,
    contexte: Contexte,
  ): Promise<Periode | null> {
    if (
      !/ (?:cette annee|annee scolaire|annee en cours|(?:depuis )?la rentree) /.test(
        ` ${normaliser(phrase)} `,
      )
    )
      return null;
    const annee = await anneeAcademiqueCourante(contexte);
    return annee
      ? {
          du: jourLocal(annee.dateDebut),
          au: jourLocal(new Date()),
          libelle: `depuis la rentrée ${annee.libelle}`,
        }
      : null;
  }

  // Le niveau et la filière cités dans la demande : « en GL L1 ».
  private async etudes(phrase: string) {
    const [niveaux, filieres] = await Promise.all([
      this.prisma.niveau.findMany({
        where: { actif: true },
        select: { code: true, libelle: true },
      }),
      this.prisma.filiere.findMany({
        where: { actif: true },
        select: { id: true, code: true, nom: true },
      }),
    ]);
    return etudesCitees(phrase, niveaux, filieres);
  }

  // La reformulation n'est gardée que fidèle aux chiffres ; jamais pour une
  // question sur une personne nommée, dont le nom ne doit pas sortir.
  private async formuler(
    question: Pick<Question, 'question' | 'parametre'>,
    reponse: Reponse,
    echeance: number,
  ) {
    // La reformulation n'attend pas : sans assez de temps, la réponse part telle quelle.
    if (
      !this.modele.disponible ||
      question.parametre?.type === 'nom' ||
      echeance - Date.now() < 2500
    )
      return null;
    const texte = await this.modele.formuler(question, reponse, echeance);
    return texte && reformulationFidele(reponse, texte) ? texte : null;
  }

  // Les libellés réels (classes, filières, niveaux, mois) que le modèle peut
  // recopier ; relus toutes les cinq minutes.
  private referentielsLus: { valeur: Referentiels; jusqua: number } | null =
    null;
  private async referentiels(contexte: Contexte): Promise<Referentiels> {
    if (this.referentielsLus && this.referentielsLus.jusqua > Date.now())
      return this.referentielsLus.valeur;
    const annee = await anneeAcademiqueCourante(contexte);
    const [classes, filieres, niveaux, mois] = await Promise.all([
      annee
        ? this.prisma.classe.findMany({
            where: { anneeAcademiqueId: annee.id },
            include: { filiere: { select: { code: true } } },
          })
        : Promise.resolve([]),
      this.prisma.filiere.findMany({
        where: { actif: true },
        select: { code: true, nom: true },
      }),
      this.prisma.niveau.findMany({
        where: { actif: true },
        orderBy: [{ cycle: 'asc' }, { rang: 'asc' }],
        select: { code: true, libelle: true },
      }),
      this.prisma.moisScolarite.findMany({
        where: annee ? { anneeScolaire: annee.libelle } : {},
        orderBy: { dateLimite: 'asc' },
        select: { libelle: true, anneeScolaire: true },
      }),
    ]);
    const valeur: Referentiels = {
      classes: classes.map(nomClasse).sort().slice(0, 80),
      filieres: filieres
        .map((filiere) => `${filiere.code} (${filiere.nom})`)
        .slice(0, 60),
      niveaux: niveaux.map((niveau) => `${niveau.code} (${niveau.libelle})`),
      mois: mois.map((item) => `${item.libelle} ${item.anneeScolaire}`),
    };
    this.referentielsLus = { valeur, jusqua: Date.now() + 5 * 60 * 1000 };
    return valeur;
  }

  // La demande relue : mots mal écrits corrigés, et le nom d'un étudiant ou
  // d'un employé quand il y en a un (« Ngolo Elise a-t-elle payé… »). Les noms ne
  // sont lus que s'ils servent : un mot inconnu, et le droit d'interroger sur
  // quelqu'un.
  private async lire(acteur: Acteur, texte: string): Promise<Lecture> {
    if (
      !aUnMotInconnu(texte, CATALOGUE) ||
      !CATALOGUE.some(
        (question) =>
          question.parametre?.type === 'nom' && peutPoser(acteur, question),
      )
    )
      return relire(texte, CATALOGUE, []);
    const noms = { nom: true, prenom: true } as const;
    const [personnes, employes] = await Promise.all([
      this.prisma.personne.findMany({ select: noms }),
      this.prisma.employe.findMany({ select: noms }),
    ]);
    return relire(texte, CATALOGUE, [
      ...personnes,
      ...employes.map((employe) => ({ ...employe, employe: true })),
    ]);
  }

  // « Cite-les », « lesquels ? » juste après un chiffre : la question qui
  // donne les noms derrière ce chiffre, sans modèle de langage.
  private detailDemande(acteur: Acteur, texte: string, suite: Suite | null) {
    if (!suite || texte.length > 60) return null;
    const phrase = ` ${normaliser(texte)} `;
    if (
      !/ (cite|citer|cites|liste|lister|listes|donne|donner|montre|affiche|nomme|nommer|detaille|detail|lesquels|lesquelles|lesquel) | qui sont | leurs? noms? | quels? sont /.test(
        phrase,
      )
    )
      return null;
    const precedente = CATALOGUE.find((question) =>
      suite.traitement.includes(`« ${question.question} »`),
    );
    const details = (precedente?.details ?? [])
      .map((id) => CATALOGUE.find((question) => question.id === id))
      .filter(
        (question): question is Question =>
          Boolean(question) && peutPoser(acteur, question!),
      );
    if (!details.length) return null;
    return {
      retenue: details[0],
      refusee: undefined,
      periode: null,
      nom: null,
      proches: details,
    };
  }

  // La question au sens le plus proche, quand le modèle de langage ne répond
  // pas. Les mots exacts départagent les questions de sens voisin ; une
  // période citée (« en novembre ») fait préférer une question qui en accepte.
  private async parLeSens(acteur: Acteur, { phrase: texte, nom }: Lecture) {
    // Modèle pas encore chargé (ou désactivé) : la recherche par mots, sans rien lire.
    if (!this.vecteurs.pret) return null;
    // Une période citée oriente vers les questions qui en acceptent une
    // (formulées « sur une période ») plutôt que vers « ce mois-ci ».
    const periode = lirePeriodeTexte(texte, jourLocal(new Date()));
    // Un nom propre éloigne la demande de toutes les questions : il est mis de
    // côté (il servira de paramètre) et remplacé par « l'étudiant ».
    const sansNom = nom
      ? texte
          .split(/\s+/)
          .filter((mot) => !nom.split(' ').includes(normaliser(mot)))
          .join(' ')
          .replace(/^/, "l'étudiant ")
      : texte;
    const classees = await this.vecteurs.proches(
      periode ? `${sansNom} sur une période` : sansNom,
      CATALOGUE,
      12,
    );
    if (!classees?.length) return null;
    const mots = new Map(
      rechercher(texte, CATALOGUE, 60).map((item) => [
        item.question.id,
        item.score,
      ]),
    );
    const notees = classees
      .map((item) => ({
        ...item,
        note: item.score + 0.004 * Math.min(mots.get(item.question.id) ?? 0, 8),
      }))
      .sort((premier, second) => second.note - premier.note);
    let meilleure = notees[0];
    if (periode && !meilleure.question.periode)
      meilleure =
        notees
          .slice(0, 6)
          .find(
            (item) =>
              item.question.periode && item.note >= meilleure.note - 0.02,
          ) ?? meilleure;
    const assezProche = meilleure.score >= SEUIL_SENS_REPONSE;
    return {
      retenue:
        assezProche && peutPoser(acteur, meilleure.question)
          ? meilleure.question
          : undefined,
      refusee:
        assezProche && !peutPoser(acteur, meilleure.question)
          ? meilleure.question
          : undefined,
      periode,
      nom,
      proches: notees
        .filter(
          (item) =>
            item.score >= SEUIL_SENS_SUGGESTION &&
            peutPoser(acteur, item.question),
        )
        .map((item) => item.question),
    };
  }

  // Une demande écrite librement : le modèle la comprend (fautes, mots du
  // quotidien, suite de l'échange) et la traduit en une question du catalogue
  // ou en critères de recherche ; le serveur vérifie les droits et calcule.
  // Sans modèle, la recherche par mots prend le relais.
  async demander(acteur: Acteur, texteBrut: string, suiteBrute?: string) {
    const echeance = Date.now() + BUDGET_MS;
    const texte = texteBrut.trim().slice(0, 400);
    if (texte.length < 2)
      return {
        trouve: false,
        message: 'Écrivez votre question, avec vos propres mots.',
        suggestions: [],
      };
    const suite = lireSuite(suiteBrute);
    const visibles = questionsVisibles(acteur, CATALOGUE);
    // Lu seulement s'il sert : une demande refusée ne lit rien de la base.
    let lu: Contexte | null = null;
    const contexte = async () => (lu ??= await this.contexte(acteur, null));

    let comprise = texte;
    let choix: Choix | null = null;
    // La demande la plus courante se reconnaît seule ; un nom cité mène ailleurs.
    let relue: Lecture | null = null;
    const lire = async () => (relue ??= await this.lire(acteur, texte));
    let directe = questionDirecte(
      relire(texte, CATALOGUE, []).phrase,
      CATALOGUE,
    );
    if (directe && (await lire()).nom) directe = null;
    if (this.modele.disponible && !directe) {
      const comprehension = await this.modele.comprendre(
        texte,
        DOMAINES.map((nom) => ({
          nom,
          description: DESCRIPTIONS_DOMAINES[nom],
        })),
        suite,
        echeance,
      );
      if (comprehension) comprise = comprehension.demande;
      // Le modèle choisit parmi les questions des domaines compris, permises
      // ou non : une demande hors des droits du poste est ainsi reconnue, et
      // refusée poliment plutôt que rapprochée à tort d'une question permise.
      const domaines = comprehension?.domaines.length
        ? comprehension.domaines
        : domainesProches(`${texte} ${comprise}`);
      const candidates = CATALOGUE.filter((question) =>
        domaines.includes(question.domaine),
      );
      choix = await this.modele.choisir(comprise, candidates, {
        suite,
        referentiels: await this.referentiels(await contexte()),
        aujourdhui: jourLocal(new Date()),
        recherche: true,
        echeance,
      });
    }
    // Le modèle comprend seul les fautes ; sans lui, la demande est relue d'abord.
    const lecture: Lecture = choix
      ? { phrase: texte, nom: null, employe: false }
      : await lire();
    // Sans modèle de langage : la recherche par le sens (embeddings locaux).
    const sens =
      choix || directe
        ? null
        : (this.detailDemande(acteur, lecture.phrase, suite) ??
          (await this.parLeSens(acteur, lecture)));
    const source = choix ? 'modele' : sens ? 'sens' : 'recherche';
    // Une période citée (« en novembre ») va d'abord aux questions qui en acceptent une.
    const periodeLue = lirePeriodeTexte(lecture.phrase, jourLocal(new Date()));
    // Un nom cité va à celles qui demandent un nom : d'étudiant ou d'employé.
    const duNom = ({ parametre }: Question) =>
      parametre?.type !== 'nom' || !lecture.nom
        ? 0
        : (lecture.employe ? /employé/ : /étudiant/).test(parametre.libelle)
          ? 1.5
          : -1.5;
    const avecPeriode = (trouvaille: Trouvaille<Question>) => ({
      ...trouvaille,
      score:
        trouvaille.score +
        duNom(trouvaille.question) +
        (periodeLue && trouvaille.question.periode ? 1 : 0),
    });
    const proches = rechercher(
      comprise === texte ? lecture.phrase : `${texte} ${comprise}`,
      visibles,
      20,
    )
      .map(avecPeriode)
      .sort((premier, second) => second.score - premier.score)
      .slice(0, 6);

    // Des critères de recherche sur les étudiants.
    if (choix?.recherche) {
      const manque = droitsManquants({ acteur }, choix.recherche);
      if (manque)
        return {
          trouve: false,
          source,
          refus: true,
          message: refus(manque),
          suggestions: [],
        };
      const reponse = await chercherEtudiants(
        await contexte(),
        choix.recherche,
      );
      return {
        trouve: true,
        source,
        question: FICHE_RECHERCHE,
        parametre: null,
        periode: null,
        reponse,
        formulation: null,
        comprise,
        suggestions: [],
        suite: {
          demande: comprise,
          traitement: `recherche d’étudiants ${JSON.stringify(choix.recherche)}`,
        },
      };
    }

    let retenue: Question | undefined;
    let refusee: Question | undefined;
    if (directe) {
      if (peutPoser(acteur, directe)) retenue = directe;
      else refusee = directe;
    } else if (choix) {
      const choisie = CATALOGUE.find((question) => question.id === choix.id);
      if (choisie && peutPoser(acteur, choisie)) retenue = choisie;
      else refusee = choisie;
    } else if (sens) {
      retenue = sens.retenue;
      refusee = sens.refusee;
    } else {
      // Sans modèle : une question interdite qui correspond mieux que toute
      // question permise signale, elle aussi, un domaine fermé.
      const interdite = rechercher(
        lecture.phrase,
        CATALOGUE.filter((question) => !peutPoser(acteur, question)),
        20,
      )
        .map(avecPeriode)
        .sort((premier, second) => second.score - premier.score)[0];
      if (
        interdite &&
        interdite.part >= 0.65 &&
        interdite.score > (proches[0]?.score ?? 0)
      )
        refusee = interdite.question;
      else if (seDetache(proches)) retenue = proches[0].question;
    }
    const suggestions = (sens?.proches ?? proches.map((item) => item.question))
      .map((question) => fiche(question))
      .filter((item) => item.id !== retenue?.id)
      .slice(0, 5);

    if (!retenue) {
      if (refusee)
        return {
          trouve: false,
          source,
          refus: true,
          message: refus(refusee.domaine),
          suggestions,
        };
      return {
        trouve: false,
        source,
        message: suggestions.length
          ? "Je n'ai pas bien compris. Vouliez-vous demander :"
          : "Je n'ai pas compris. Essayez avec d'autres mots, ou regardez toutes les questions possibles.",
        suggestions,
      };
    }

    // Le paramètre trouvé dans la demande : un nom se cherche tel quel, une
    // classe, une filière ou un mois doit correspondre à l'un des choix permis.
    let parametre: string | null = null;
    const type = retenue.parametre?.type;
    if (type === 'nom') parametre = choix?.parametre ?? (await lire()).nom;
    else if (type)
      parametre = await this.choixCite(
        acteur,
        retenue,
        choix?.parametre ?? null,
        `${lecture.phrase} ${comprise}`,
      );
    if (type && !parametre && !retenue.parametre?.facultatif)
      return {
        trouve: true,
        source,
        question: fiche(retenue),
        besoinParametre: true,
        comprise,
        suggestions,
      };
    const resultat = await this.repondre(
      acteur,
      retenue.id,
      parametre,
      choix
        ? (choix.periode ?? null)
        : (sens?.periode ??
            periodeLue ??
            (retenue.periode
              ? await this.anneeCitee(lecture.phrase, await contexte())
              : null)),
      echeance,
      await this.etudes(lecture.phrase),
    );
    return {
      trouve: true,
      source,
      ...resultat,
      comprise,
      suggestions,
      suite: {
        demande: comprise,
        traitement: `question « ${retenue.question} »${resultat.periode ? `, période ${resultat.periode}` : ''}${parametre && type !== 'nom' ? `, ${retenue.parametre?.libelle.toLowerCase()} choisie` : ''}`,
      },
    };
  }
}

// Une question libre a vingt-deux secondes en tout : l'écran attend quarante.
const BUDGET_MS = 22000;

const FICHE_RECHERCHE = {
  id: 'recherche-etudiants',
  domaine: 'Étudiants',
  question: 'Recherche d’étudiants',
  parametre: null,
  ecran: { libelle: 'Tous les étudiants', chemin: '/academique/etudiants' },
};

// L'échange précédent, renvoyé par l'écran : du texte, jamais une autorisation.
function lireSuite(brut?: string): Suite | null {
  if (!brut) return null;
  try {
    const lu = JSON.parse(brut.slice(0, 1500)) as Record<string, unknown>;
    return typeof lu.demande === 'string' && typeof lu.traitement === 'string'
      ? {
          demande: lu.demande.slice(0, 400),
          traitement: lu.traitement.slice(0, 700),
        }
      : null;
  } catch {
    return null;
  }
}

// Sans domaine reconnu par le modèle : ceux des questions les plus proches.
function domainesProches(texte: string): string[] {
  const domaines = rechercher(texte, CATALOGUE, 20).map(
    (trouvaille) => trouvaille.question.domaine as string,
  );
  const uniques = [...new Set(domaines)].slice(0, 3);
  return uniques.length ? uniques : ["L'école en bref", 'Étudiants'];
}

// Le choix (classe, filière, mois) qui correspond à la valeur comprise.
function trouverOption(
  options: Option[],
  valeur: string | null,
  texte: string,
): string | null {
  const cherche = valeur ? normaliser(valeur) : null;
  if (cherche) {
    const trouvee =
      options.find((option) => normaliser(option.libelle) === cherche) ??
      options.find((option) =>
        normaliser(option.libelle).startsWith(cherche),
      ) ??
      options.find((option) => memeLibelle(valeur!, option.libelle));
    if (trouvee) return trouvee.valeur;
  }
  const phrase = normaliser(texte);
  const ecrite = options.find((option) =>
    phrase.includes(normaliser(option.libelle)),
  );
  if (ecrite) return ecrite.valeur;
  // Mal écrite : le choix dont tous les mots se retrouvent à peu près.
  const [proche, suivante] = options
    .map((option) => ({ option, note: ressemblance(option.libelle, texte) }))
    .filter(({ note }) => note >= 2)
    .sort((premier, second) => second.note - premier.note);
  return proche && proche.note > (suivante?.note ?? 0)
    ? proche.option.valeur
    : null;
}
