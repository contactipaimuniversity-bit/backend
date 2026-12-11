import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { peut, type Acteur } from '../common/acteur';
import { FinancesService } from '../depenses/finances.service';
import { lireSituationsScolarite } from '../frais-scolarite/frais-scolarite.situation';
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
  normaliser,
  peutPoser,
  questionsVisibles,
  rechercher,
  reformulationFidele,
} from './assistant.rules';
import {
  DESCRIPTIONS_DOMAINES,
  DOMAINES,
  type Contexte,
  type Question,
  type Reponse,
} from './assistant.types';
import { CATALOGUE } from './catalogue';
import { lirePeriodeTexte } from './assistant.periode';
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
  ecran: question.ecran ?? null,
});

const REFUS =
  'Cette question ne fait pas partie des fonctionnalités attribuées à votre poste. Adressez-vous à la personne qui en a la charge ou à un administrateur.';

@Injectable()
export class AssistantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly suivi: SuiviFinancesService,
    private readonly finances: FinancesService,
    private readonly modele: ModeleLangage,
    private readonly vecteurs: RechercheVecteurs,
  ) {}

  catalogue(acteur: Acteur) {
    const visibles = questionsVisibles(acteur, CATALOGUE);
    return {
      total: CATALOGUE.length,
      modele: this.modele.disponible,
      questions: visibles.map(fiche),
    };
  }

  // La question demandée, si elle existe et que l'utilisateur peut la poser.
  private question(acteur: Acteur, id: string) {
    const question = CATALOGUE.find((item) => item.id === id);
    if (!question)
      throw new NotFoundException(
        "Cette question n'existe pas dans le catalogue.",
      );
    if (!peutPoser(acteur, question)) throw new ForbiddenException(REFUS);
    return question;
  }

  private async contexte(
    acteur: Acteur,
    parametre: string | null,
    periode: Periode | null = null,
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
  ) {
    const question = this.question(acteur, id);
    const valeur = parametre?.trim().slice(0, 80) || null;
    const retenue = question.periode ? periode : null;
    const contexte = await this.contexte(acteur, valeur, retenue);
    const reponse = await question.repondre(contexte);
    return {
      question: fiche(question),
      parametre: valeur,
      periode: retenue?.libelle ?? null,
      reponse,
      formulation: await this.formuler(question, reponse, echeance),
    };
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

  // Sans modèle de langage : les mots de la demande qui sont le nom ou le
  // prénom d'une personne enregistrée (« Ngolo Elise a-t-elle payé… »).
  private async nomDansTexte(texte: string): Promise<string | null> {
    const mots = [
      ...new Set(
        normaliser(texte)
          .split(' ')
          .filter((mot) => mot.length >= 3),
      ),
    ].slice(0, 12);
    if (!mots.length) return null;
    const personnes = await this.prisma.personne.findMany({
      where: {
        OR: mots.flatMap((mot) => [
          { nom: { equals: mot, mode: 'insensitive' as const } },
          mot.length >= 4
            ? { prenom: { startsWith: mot, mode: 'insensitive' as const } }
            : { prenom: { equals: mot, mode: 'insensitive' as const } },
        ]),
      },
      select: { nom: true, prenom: true },
      take: 60,
    });
    // La personne qui reprend le plus de mots de la demande ; seuls ses mots servent.
    let meilleurs: string[] = [];
    for (const personne of personnes) {
      const siens = [
        ...normaliser(personne.nom).split(' '),
        ...normaliser(personne.prenom).split(' '),
      ];
      const repris = mots.filter((mot) =>
        siens.some(
          (sien) => sien === mot || (mot.length >= 4 && sien.startsWith(mot)),
        ),
      );
      if (repris.length > meilleurs.length) meilleurs = repris;
    }
    return meilleurs.length ? meilleurs.join(' ') : null;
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
  private async parLeSens(acteur: Acteur, texte: string) {
    // Modèle pas encore chargé (ou désactivé) : la recherche par mots, sans rien lire.
    if (!this.vecteurs.pret) return null;
    // Une période citée oriente vers les questions qui en acceptent une
    // (formulées « sur une période ») plutôt que vers « ce mois-ci ».
    const periode = lirePeriodeTexte(texte, jourLocal(new Date()));
    // Un nom propre éloigne la demande de toutes les questions : il est mis de
    // côté (il servira de paramètre) et remplacé par « l'étudiant ».
    const nom = await this.nomDansTexte(texte);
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
    if (this.modele.disponible) {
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
    // Sans modèle de langage : la recherche par le sens (embeddings locaux).
    const sens = choix
      ? null
      : (this.detailDemande(acteur, texte, suite) ??
        (await this.parLeSens(acteur, texte)));
    const source = choix ? 'modele' : sens ? 'sens' : 'recherche';
    const proches = rechercher(
      comprise === texte ? texte : `${texte} ${comprise}`,
      visibles,
    );

    // Des critères de recherche sur les étudiants.
    if (choix?.recherche) {
      const manque = droitsManquants({ acteur }, choix.recherche);
      if (manque)
        return {
          trouve: false,
          source,
          refus: true,
          message: `${REFUS} (domaine : ${manque})`,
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
    if (choix) {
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
        texte,
        CATALOGUE.filter((question) => !peutPoser(acteur, question)),
        1,
      )[0];
      if (interdite && interdite.score > (proches[0]?.score ?? 0))
        refusee = interdite.question;
      else if (
        proches[0] &&
        (proches.length === 1 || proches[0].score > proches[1].score)
      )
        retenue = proches[0].question;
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
          message: `${REFUS} (domaine : ${refusee.domaine})`,
          suggestions,
        };
      return {
        trouve: false,
        source,
        message: suggestions.length
          ? "Je n'ai pas bien compris. Vouliez-vous dire l'une de ces questions ?"
          : "Je n'ai pas compris cette demande, ou elle sort de ce que l'assistant sait calculer. Reformulez-la autrement, ou parcourez les questions par domaine.",
        suggestions,
      };
    }

    // Le paramètre trouvé dans la demande : un nom se cherche tel quel, une
    // classe, une filière ou un mois doit correspondre à l'un des choix permis.
    let parametre: string | null = null;
    const type = retenue.parametre?.type;
    if (type === 'nom')
      parametre =
        choix?.parametre ?? sens?.nom ?? (await this.nomDansTexte(texte));
    else if (type)
      parametre = trouverOption(
        await this.options(acteur, retenue.id),
        choix?.parametre ?? null,
        `${texte} ${comprise}`,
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
      choix?.periode ?? sens?.periode ?? null,
      echeance,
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
  domaine: 'Inscriptions',
  question: 'Recherche d’étudiants',
  parametre: null,
  ecran: { libelle: 'Inscriptions', chemin: '/inscriptions' },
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
  return uniques.length ? uniques : ['Pilotage', 'Inscriptions'];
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
  return (
    options.find((option) => phrase.includes(normaliser(option.libelle)))
      ?.valeur ?? null
  );
}
