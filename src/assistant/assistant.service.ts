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
import { anneeAcademiqueCourante, date, nomClasse } from './assistant.outils';
import { ModeleLangage } from './assistant.modele';
import {
  normaliser,
  peutPoser,
  questionsVisibles,
  rechercher,
  reformulationFidele,
} from './assistant.rules';
import type { Contexte, Question, Reponse } from './assistant.types';
import { CATALOGUE } from './catalogue';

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

  async repondre(acteur: Acteur, id: string, parametre?: string | null) {
    const question = this.question(acteur, id);
    const valeur = parametre?.trim().slice(0, 80) || null;
    const contexte = await this.contexte(acteur, valeur);
    const reponse = await question.repondre(contexte);
    return {
      question: fiche(question),
      parametre: valeur,
      reponse,
      formulation: await this.formuler(question, reponse),
    };
  }

  // La reformulation n'est gardée que fidèle aux chiffres ; jamais pour une
  // question sur une personne nommée, dont le nom ne doit pas sortir.
  private async formuler(question: Question, reponse: Reponse) {
    if (!this.modele.disponible || question.parametre?.type === 'nom')
      return null;
    const texte = await this.modele.formuler(question, reponse);
    return texte && reformulationFidele(reponse, texte) ? texte : null;
  }

  // Une demande en texte libre : le modèle (ou, à défaut, la recherche par mots)
  // reconnaît la question du catalogue, puis le serveur vérifie les droits et y
  // répond. Le modèle ne voit que les intitulés, jamais de données.
  async demander(acteur: Acteur, texteBrut: string) {
    const texte = texteBrut.trim().slice(0, 300);
    if (texte.length < 3)
      return {
        trouve: false,
        message: 'Écrivez votre question en quelques mots.',
        suggestions: [],
      };
    const visibles = questionsVisibles(acteur, CATALOGUE);
    const proches = rechercher(texte, visibles);
    // Le modèle choisit dans tout le catalogue : une demande qui relève d'un
    // domaine fermé à ce poste est ainsi reconnue, et refusée poliment plutôt
    // que rapprochée à tort d'une question permise.
    const choix = this.modele.disponible
      ? await this.modele.choisir(texte, CATALOGUE)
      : null;
    const source = choix ? 'modele' : 'recherche';
    let retenue: Question | undefined;
    let refusee: Question | undefined;
    if (choix) {
      const choisie = CATALOGUE.find((question) => question.id === choix.id);
      if (choisie && peutPoser(acteur, choisie)) retenue = choisie;
      else refusee = choisie;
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
    const suggestions = proches
      .map((trouvaille) => fiche(trouvaille.question))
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
          ? 'Je ne suis pas certain de la question. Choisissez parmi celles-ci :'
          : "Je n'ai trouvé aucune question correspondante dans le catalogue. Essayez d'autres mots, ou parcourez les questions par domaine.",
        suggestions,
      };
    }

    // Le paramètre trouvé dans la demande : un nom se cherche tel quel, une
    // classe ou un mois doit correspondre à l'un des choix permis.
    let parametre: string | null = null;
    const type = retenue.parametre?.type;
    if (type === 'nom') parametre = choix?.parametre ?? null;
    else if (type) {
      const options = await this.options(acteur, retenue.id);
      const cherche = normaliser(choix?.parametre ?? texte);
      parametre =
        options.find((option) => normaliser(option.libelle) === cherche)
          ?.valeur ??
        options.find((option) => cherche.includes(normaliser(option.libelle)))
          ?.valeur ??
        null;
    }
    if (type && !parametre && !retenue.parametre?.facultatif)
      return {
        trouve: true,
        source,
        question: fiche(retenue),
        besoinParametre: true,
        suggestions,
      };
    return {
      trouve: true,
      source,
      ...(await this.repondre(acteur, retenue.id, parametre)),
      suggestions,
    };
  }
}
