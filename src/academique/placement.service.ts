import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  classeConseillee,
  ClasseAChoisir,
  classerClasses,
  estComplete,
} from './placement.rules';
import { StructureService } from './structure.service';

type Dossier = {
  anneeScolaire: string;
  niveau: string;
  filiereId: string | null;
};

type ClasseOuverte = ClasseAChoisir & {
  annee: string;
  niveau: string;
  filiereId: string;
  poleId: string | null;
};

/** Pourquoi un étudiant attend encore sa classe. */
export type CodeAttente =
  'FILIERE' | 'ANNEE' | 'COMPLETE' | 'AUCUNE_CLASSE' | 'AUTRE';

const messageDe = (erreur: unknown) =>
  erreur instanceof Error ? erreur.message : 'mise en classe impossible';

// Mettre un inscrit dans sa classe sans passer par la structure académique :
// le système propose la classe, et place d'un coup tous ceux qui attendent.
@Injectable()
export class PlacementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly structure: StructureService,
  ) {}

  // Toutes les classes des années encore ouvertes, avec leur remplissage.
  private async classesOuvertes(filtre: {
    anneeScolaire?: string;
    niveau?: string;
  }): Promise<ClasseOuverte[]> {
    const classes = await this.prisma.classe.findMany({
      where: {
        ...(filtre.niveau ? { niveau: filtre.niveau } : {}),
        anneeAcademique: {
          statut: { not: 'CLOTUREE' },
          ...(filtre.anneeScolaire ? { libelle: filtre.anneeScolaire } : {}),
        },
      },
      select: {
        id: true,
        niveau: true,
        groupe: true,
        capacite: true,
        filiereId: true,
        filiere: { select: { code: true, troncCommun: true, poleId: true } },
        anneeAcademique: { select: { libelle: true } },
        _count: { select: { inscriptions: true, cours: true } },
      },
    });
    return classes.map((classe) => ({
      id: classe.id,
      nom: this.structure.nomClasse(classe),
      troncCommun: classe.filiere.troncCommun,
      effectif: classe._count.inscriptions,
      capacite: classe.capacite,
      cours: classe._count.cours,
      annee: classe.anneeAcademique.libelle,
      niveau: classe.niveau,
      filiereId: classe.filiereId,
      poleId: classe.filiere.poleId,
    }));
  }

  // Celles qui conviennent à un dossier : sa filière, ou le tronc commun de son pôle.
  private possibles(
    classes: ClasseOuverte[],
    dossier: Dossier,
    poleId: string | null,
  ) {
    return classes.filter(
      (classe) =>
        classe.annee === dossier.anneeScolaire &&
        classe.niveau === dossier.niveau &&
        (classe.troncCommun
          ? poleId !== null && classe.poleId === poleId
          : classe.filiereId === dossier.filiereId),
    );
  }

  private async poleDe(filiereId: string | null) {
    if (!filiereId) return null;
    const filiere = await this.prisma.filiere.findUnique({
      where: { id: filiereId },
      select: { poleId: true },
    });
    return filiere?.poleId ?? null;
  }

  // Les classes proposées pendant l'inscription, la plus indiquée en premier.
  async proposer(query: {
    anneeScolaire?: string;
    niveau?: string;
    filiereId?: string;
  }) {
    const anneeScolaire = query.anneeScolaire?.trim();
    const niveau = query.niveau?.trim();
    const filiereId = query.filiereId?.trim();
    if (!anneeScolaire || !niveau || !filiereId)
      throw new BadRequestException(
        "Choisissez l'année, le niveau et la filière",
      );
    const possibles = this.possibles(
      await this.classesOuvertes({ anneeScolaire, niveau }),
      { anneeScolaire, niveau, filiereId },
      await this.poleDe(filiereId),
    );
    const conseillee = classeConseillee(possibles)?.id ?? null;
    return classerClasses(possibles).map((classe) => ({
      id: classe.id,
      nom: classe.nom,
      troncCommun: classe.troncCommun,
      effectif: classe.effectif,
      capacite: classe.capacite,
      cours: classe.cours,
      complete: estComplete(classe),
      conseillee: classe.id === conseillee,
    }));
  }

  // Place les étudiants indiqués, ou tous ceux qui attendent une classe. Ceux
  // qu'on ne peut pas placer restent dans la liste, avec la raison en clair.
  async placer(inscriptionIds?: string[]) {
    const dossiers = await this.prisma.inscription.findMany({
      where: {
        classeId: null,
        statut: { not: 'ABANDONNEE' },
        ...(inscriptionIds ? { id: { in: inscriptionIds } } : {}),
      },
      select: {
        id: true,
        anneeScolaire: true,
        niveau: true,
        filiere: true,
        filiereId: true,
        filiereRef: { select: { nom: true, poleId: true } },
        personne: { select: { nom: true, prenom: true } },
      },
      orderBy: [{ personne: { nom: 'asc' } }, { personne: { prenom: 'asc' } }],
    });
    const classes = await this.classesOuvertes({});
    const annees = new Set(
      (
        await this.prisma.anneeAcademique.findMany({
          where: { statut: { not: 'CLOTUREE' } },
          select: { libelle: true },
        })
      ).map((annee) => annee.libelle),
    );
    const places: Array<{
      inscriptionId: string;
      nom: string;
      classe: string;
    }> = [];
    const restants: Array<{
      inscriptionId: string;
      nom: string;
      raison: string;
      code: CodeAttente;
    }> = [];
    const parClasse = new Map<string, typeof dossiers>();
    for (const dossier of dossiers) {
      const nom = `${dossier.personne.prenom} ${dossier.personne.nom}`;
      // Le remplissage est tenu à jour au fur et à mesure, sans relire la base.
      const possibles = this.possibles(
        classes,
        dossier,
        dossier.filiereRef?.poleId ?? null,
      );
      const choisie = dossier.filiereId ? classeConseillee(possibles) : null;
      if (!choisie) {
        restants.push({
          inscriptionId: dossier.id,
          nom,
          ...this.raisonDe(dossier, possibles, annees),
        });
        continue;
      }
      choisie.effectif += 1;
      parClasse.set(choisie.id, [
        ...(parClasse.get(choisie.id) ?? []),
        dossier,
      ]);
    }
    for (const [classeId, siens] of parClasse) {
      const nomClasse =
        classes.find((classe) => classe.id === classeId)?.nom ?? '';
      const nomDe = (dossier: (typeof dossiers)[number]) =>
        `${dossier.personne.prenom} ${dossier.personne.nom}`;
      try {
        // Même circuit que la mise en classe à la main : mêmes contrôles.
        await this.structure.affecter(classeId, {
          inscriptionIds: siens.map((dossier) => dossier.id),
        });
        places.push(
          ...siens.map((dossier) => ({
            inscriptionId: dossier.id,
            nom: nomDe(dossier),
            classe: nomClasse,
          })),
        );
      } catch (erreur) {
        restants.push(
          ...siens.map((dossier) => ({
            inscriptionId: dossier.id,
            nom: nomDe(dossier),
            raison: messageDe(erreur),
            code: 'AUTRE' as const,
          })),
        );
      }
    }
    return { places, restants };
  }

  // La raison en clair, et son code : l'écran propose le bouton qui la règle.
  private raisonDe(
    dossier: Dossier & { filiere: string; filiereRef: { nom: string } | null },
    possibles: ClasseOuverte[],
    annees: Set<string>,
  ): { raison: string; code: CodeAttente } {
    if (!dossier.filiereId)
      return {
        code: 'FILIERE',
        raison: `la filière « ${dossier.filiere} » n'est pas dans la liste des filières de l'école : choisissez-la dans son dossier`,
      };
    if (!annees.has(dossier.anneeScolaire))
      return {
        code: 'ANNEE',
        raison: `l'année ${dossier.anneeScolaire} n'est pas ouverte`,
      };
    const filiere = dossier.filiereRef?.nom ?? dossier.filiere;
    return possibles.length
      ? {
          code: 'COMPLETE',
          raison: `la classe de ${filiere} ${dossier.niveau} est complète`,
        }
      : {
          code: 'AUCUNE_CLASSE',
          raison: `aucune classe de ${filiere} ${dossier.niveau} n'est créée pour ${dossier.anneeScolaire}`,
        };
  }

  // Corriger l'année, le niveau ou la filière d'un étudiant déjà en classe. Tant
  // qu'il n'a ni note ni absence, il sort de sa classe et rejoint aussitôt celle
  // qui convient ; sinon la classe garde son parcours et le refus l'explique.
  async reclasser(inscriptionId: string, corriger: () => Promise<unknown>) {
    const { classeId } = await this.sortirDeClasse(inscriptionId);
    if (!classeId) {
      await corriger();
      return null;
    }
    try {
      await corriger();
    } catch (erreur) {
      await this.structure.affecter(classeId, {
        inscriptionIds: [inscriptionId],
      });
      throw erreur;
    }
    return this.apresInscription(inscriptionId, 'auto');
  }

  // Supprimer une inscription faite par erreur : elle quitte d'abord sa classe,
  // et y revient si la suppression est refusée.
  async supprimer<T>(inscriptionId: string, supprimer: () => Promise<T>) {
    const { classeId } = await this.sortirDeClasse(inscriptionId);
    try {
      return await supprimer();
    } catch (erreur) {
      if (classeId)
        await this.structure.affecter(classeId, {
          inscriptionIds: [inscriptionId],
        });
      throw erreur;
    }
  }

  private async sortirDeClasse(inscriptionId: string) {
    const inscription = await this.prisma.inscription.findUnique({
      where: { id: inscriptionId },
      select: { classeId: true },
    });
    const classeId = inscription?.classeId ?? null;
    if (classeId) await this.structure.retirer(classeId, inscriptionId);
    return { classeId };
  }

  // Juste après une inscription : « auto » laisse le système choisir, sinon la
  // classe demandée. Un refus ne perd jamais l'inscription : il est expliqué.
  async apresInscription(inscriptionId: string, choix: string) {
    if (choix === 'auto') {
      const { places, restants } = await this.placer([inscriptionId]);
      return {
        classe: places[0]?.classe ?? null,
        raison: restants[0]?.raison ?? null,
        code: restants[0]?.code ?? null,
      };
    }
    try {
      await this.structure.affecter(choix, { inscriptionIds: [inscriptionId] });
      const classe = await this.structure.classeOuverte(choix);
      return {
        classe: this.structure.nomClasse(classe),
        raison: null,
        code: null,
      };
    } catch (erreur) {
      return {
        classe: null,
        raison: messageDe(erreur),
        code: 'AUTRE' as const,
      };
    }
  }
}
