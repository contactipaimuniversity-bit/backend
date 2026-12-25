import { recettes } from '../common/recettes';
import { Injectable } from '@nestjs/common';
import { decrireLignes, type Fiche } from '../audit/cibles';
import {
  codesDonnes,
  phraseDesCodes,
  RUBRIQUES,
  type Rubrique,
} from '../audit/phrases';
import { requiredPermissionForRequest } from '../auth/access-control';
import { Acteur, peut } from '../common/acteur';
import {
  assurerTousLesEcheanciers,
  retardsScolarite,
  resteTotalScolarite,
} from '../frais-scolarite/frais-scolarite.situation';
import { PrismaService } from '../prisma/prisma.service';
import { anneeDesEtudiants } from '../common/annee-etudiants';
import {
  DEMANDE_INCOMPLETE,
  inscriptionIncomplete,
  PIECE_MANQUANTE,
} from '../common/pieces';
import { PeriodeRapportDto } from './dto/periode-rapport.dto';
import { bornesLocales, douzeMois, jourLocal } from './suivi-finances.rules';

type Modification = { champ: string; avant: unknown; apres: unknown };

// Ce que règle un paiement, avec les mots du reçu.
const SORTES: Record<string, string> = {
  FRAIS_DEPOT: 'Frais de dépôt',
  FRAIS_INSCRIPTION: "Frais d'inscription",
  ECHEANCE_BOURSE: 'Scolarité',
  MENSUALITE: 'Scolarité',
  FRAIS_ANNEXE: 'Autre frais',
};
const MOUVEMENTS: Record<string, string> = {
  REMBOURSEMENT: "Argent rendu à l'étudiant",
  REPORT: 'Argent payé en trop gardé pour un autre frais',
  ANNULATION: 'Paiement annulé',
};
// Rien n'entre dans la caisse : l'argent change de frais, ou il en sort.
const SANS_ENTREE = ['REPORT', 'REMBOURSEMENT'] as const;
const faitEntrer = (type: string) =>
  !(SANS_ENTREE as readonly string[]).includes(type);

// Ce qui a été écrit ou changé ne se montre qu'à ceux qui peuvent ouvrir
// l'écran où cela s'est fait : le salaire d'un contrat, par exemple.
function voitLeDetail(acteur: Acteur, chemin: string | null) {
  if (acteur.role === 'admin') return true;
  const droits = chemin
    ? requiredPermissionForRequest(`${chemin}/detail`, 'GET')
    : null;
  return Boolean(droits?.some((droit) => peut(acteur, droit)));
}

@Injectable()
export class RapportsService {
  constructor(private readonly prisma: PrismaService) {}

  async recouvrement(query: {
    type?: string;
    statut?: string;
    anneeScolaire?: string;
    q?: string;
    page?: string;
    limit?: string;
  }) {
    await assurerTousLesEcheanciers(this.prisma);
    const [demandes, inscriptions, annees] = await Promise.all([
      this.prisma.demandeBourse.findMany({
        select: {
          id: true,
          dateDepot: true,
          statut: true,
          niveauDemande: true,
          filiereSouhaitee: true,
          personne: {
            select: {
              nom: true,
              prenom: true,
              telephone: true,
              matricule: true,
            },
          },
          inscriptions: {
            select: {
              anneeScolaire: true,
              paiements: {
                where: { echeanceId: { not: null } },
                select: { montant: true, typePaiement: true },
              },
            },
            orderBy: { dateInscription: 'desc' },
          },
          typeBourse: {
            select: { echeances: { select: { montantAttendu: true } } },
          },
          elementsDossier: {
            select: {
              montantAttendu: true,
              paiements: {
                select: { montant: true, typePaiement: true },
              },
            },
          },
          paiements: {
            where: { elementDossierId: null },
            select: { montant: true, typePaiement: true },
          },
        },
      }),
      this.prisma.inscription.findMany({
        select: {
          id: true,
          dateInscription: true,
          statut: true,
          anneeScolaire: true,
          niveau: true,
          filiere: true,
          lignesScolarite: { select: { montant: true } },
          personne: {
            select: {
              nom: true,
              prenom: true,
              telephone: true,
              matricule: true,
            },
          },
          elementsDossier: {
            select: {
              montantAttendu: true,
              paiements: {
                select: { montant: true, typePaiement: true },
              },
            },
          },
          paiements: {
            where: { elementDossierId: null, echeanceId: null },
            select: { montant: true, typePaiement: true },
          },
        },
      }),
      this.prisma.inscription.findMany({
        select: { anneeScolaire: true },
        distinct: ['anneeScolaire'],
        orderBy: { anneeScolaire: 'desc' },
      }),
    ]);

    type PaiementRecouvrement = { montant: unknown; typePaiement: string };
    const preparer = (
      type: 'BOURSE' | 'INSCRIPTION',
      dossier: {
        id: string;
        date: Date;
        statutDossier: string;
        anneeScolaire: string | null;
        niveau: string;
        filiere: string;
        montantsAttendusSupplementaires?: unknown[];
        paiementsSupplementaires?: PaiementRecouvrement[];
        personne: {
          nom: string;
          prenom: string;
          telephone: string | null;
          matricule: string | null;
        };
        elementsDossier: Array<{
          montantAttendu: unknown;
          paiements: PaiementRecouvrement[];
        }>;
        paiements: PaiementRecouvrement[];
      },
    ) => {
      const paiementsElements = dossier.elementsDossier.flatMap(
        (element) => element.paiements,
      );
      const tousPaiements = [...paiementsElements, ...dossier.paiements];
      const montantAttendu = this.roundMoney(
        dossier.elementsDossier.reduce(
          (total, element) => total + Number(element.montantAttendu ?? 0),
          0,
        ) +
          (dossier.montantsAttendusSupplementaires ?? []).reduce<number>(
            (total, montant) => total + Number(montant ?? 0),
            0,
          ),
      );
      const paiements = dossier.paiementsSupplementaires ?? [];
      const montantPaye = this.roundMoney(
        [...tousPaiements, ...paiements].reduce(
          (total, paiement) => total + Number(paiement.montant),
          0,
        ),
      );
      const encaisse = this.roundMoney(
        [...tousPaiements, ...paiements]
          .filter((paiement) => paiement.typePaiement !== 'REPORT')
          .reduce((total, paiement) => total + Number(paiement.montant), 0),
      );
      const resteAPayer = this.roundMoney(
        Math.max(0, montantAttendu - montantPaye),
      );
      const etat =
        resteAPayer === 0 ? 'PAYE' : montantPaye > 0 ? 'DETTE' : 'IMPAYE';
      return {
        id: dossier.id,
        type,
        date: dossier.date,
        statutDossier: dossier.statutDossier,
        anneeScolaire: dossier.anneeScolaire,
        niveau: dossier.niveau,
        filiere: dossier.filiere,
        personne: dossier.personne,
        montantAttendu: this.money(montantAttendu),
        montantPaye: this.money(montantPaye),
        encaisse: this.money(encaisse),
        resteAPayer: this.money(resteAPayer),
        etat,
      };
    };

    const lignes = [
      ...demandes.map((demande) =>
        preparer('BOURSE', {
          id: demande.id,
          date: demande.dateDepot,
          statutDossier: demande.statut,
          anneeScolaire: demande.inscriptions[0]?.anneeScolaire ?? null,
          niveau: demande.niveauDemande,
          filiere: demande.filiereSouhaitee,
          personne: demande.personne,
          elementsDossier: demande.elementsDossier,
          paiements: demande.paiements,
          montantsAttendusSupplementaires:
            demande.statut === 'ACCEPTEE'
              ? (demande.typeBourse?.echeances ?? []).map(
                  (echeance) => echeance.montantAttendu,
                )
              : [],
          paiementsSupplementaires: demande.inscriptions.flatMap(
            (inscription) => inscription.paiements,
          ),
        }),
      ),
      ...inscriptions.map((inscription) =>
        preparer('INSCRIPTION', {
          id: inscription.id,
          date: inscription.dateInscription,
          statutDossier: inscription.statut,
          anneeScolaire: inscription.anneeScolaire,
          niveau: inscription.niveau,
          filiere: inscription.filiere,
          // Les mois et frais annexes dus ; leurs versements sont dans « paiements ».
          montantsAttendusSupplementaires: inscription.lignesScolarite.map(
            (ligne) => ligne.montant,
          ),
          personne: inscription.personne,
          elementsDossier: inscription.elementsDossier,
          paiements: inscription.paiements,
        }),
      ),
    ];

    const texte = query.q?.trim().toLocaleLowerCase('fr-FR');
    const type =
      query.type === 'BOURSE' || query.type === 'INSCRIPTION'
        ? query.type
        : null;
    const statut = ['PAYE', 'DETTE', 'IMPAYE'].includes(query.statut ?? '')
      ? query.statut
      : null;
    const filtres = lignes
      .filter(
        (ligne) =>
          Number(ligne.montantAttendu) > 0 || Number(ligne.montantPaye) !== 0,
      )
      .filter((ligne) => !type || ligne.type === type)
      .filter((ligne) => !statut || ligne.etat === statut)
      .filter(
        (ligne) =>
          !query.anneeScolaire || ligne.anneeScolaire === query.anneeScolaire,
      )
      .filter(
        (ligne) =>
          !texte ||
          [
            ligne.personne.nom,
            ligne.personne.prenom,
            ligne.personne.telephone,
            ligne.personne.matricule,
            ligne.filiere,
            ligne.niveau,
          ]
            .filter(Boolean)
            .some((valeur) =>
              valeur!.toLocaleLowerCase('fr-FR').includes(texte),
            ),
      )
      .sort((a, b) => a.personne.nom.localeCompare(b.personne.nom, 'fr'));

    const somme = (
      liste: typeof filtres,
      cle: 'montantAttendu' | 'montantPaye' | 'encaisse' | 'resteAPayer',
    ) =>
      this.money(liste.reduce((total, ligne) => total + Number(ligne[cle]), 0));
    const resume = (liste: typeof filtres) => ({
      dossiers: liste.length,
      attendu: somme(liste, 'montantAttendu'),
      paye: somme(liste, 'montantPaye'),
      encaisse: somme(liste, 'encaisse'),
      resteAPayer: somme(liste, 'resteAPayer'),
    });
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));
    return {
      data: filtres.slice((page - 1) * limit, page * limit),
      meta: {
        page,
        limit,
        total: filtres.length,
        totalPages: Math.max(1, Math.ceil(filtres.length / limit)),
      },
      totaux: resume(filtres),
      parType: {
        bourses: resume(filtres.filter((ligne) => ligne.type === 'BOURSE')),
        inscriptions: resume(
          filtres.filter((ligne) => ligne.type === 'INSCRIPTION'),
        ),
      },
      anneesScolaires: annees.map((annee) => annee.anneeScolaire),
    };
  }

  async dossiersIncomplets() {
    const annee = await anneeDesEtudiants(this.prisma);
    const [demandes, inscriptions] = await Promise.all([
      this.prisma.demandeBourse.findMany({
        where: DEMANDE_INCOMPLETE,
        include: {
          personne: true,
          elementsDossier: {
            where: PIECE_MANQUANTE,
            include: { elementRequis: true },
          },
        },
        orderBy: { dateDepot: 'asc' },
      }),
      this.prisma.inscription.findMany({
        where: inscriptionIncomplete(annee),
        include: {
          personne: true,
          elementsDossier: {
            where: PIECE_MANQUANTE,
            include: { elementRequis: true },
          },
        },
        orderBy: { dateInscription: 'asc' },
      }),
    ]);

    return {
      total: demandes.length + inscriptions.length,
      dossiers: [
        ...demandes.map((demande) => ({
          dossierType: 'demande-bourse',
          dossierId: demande.id,
          personne: demande.personne,
          dossier: demande,
          elementsManquants: demande.elementsDossier,
        })),
        ...inscriptions.map((inscription) => ({
          dossierType: 'inscription',
          dossierId: inscription.id,
          personne: inscription.personne,
          dossier: inscription,
          elementsManquants: inscription.elementsDossier,
        })),
      ],
    };
  }

  // Échéances dépassées et non soldées, d'après l'échéancier de chaque étudiant.
  async paiementsEnRetard() {
    const retards = await retardsScolarite(this.prisma);
    const personnes = await this.prisma.inscription.findMany({
      where: { id: { in: retards.map((retard) => retard.inscriptionId) } },
      select: { id: true, personne: true },
    });
    const personneDe = new Map(
      personnes.map((item) => [item.id, item.personne]),
    );
    const groupes = new Map<
      string,
      {
        libelle: string;
        dateEcheance: Date | null;
        regime: string;
        attendu: number;
        paye: number;
        dossiers: Array<{
          inscriptionId: string;
          personne: unknown;
          montantPaye: string;
          resteAPayer: string;
        }>;
      }
    >();
    for (const retard of retards)
      for (const ligne of retard.echues) {
        const regime = retard.regime.split(' · ')[0];
        const cle = `${ligne.libelle}|${ligne.dateLimite?.getTime()}|${regime}`;
        const groupe = groupes.get(cle) ?? {
          libelle: ligne.libelle,
          dateEcheance: ligne.dateLimite,
          regime,
          attendu: 0,
          paye: 0,
          dossiers: [],
        };
        groupe.attendu += ligne.montant;
        groupe.paye += ligne.paye;
        groupe.dossiers.push({
          inscriptionId: retard.inscriptionId,
          personne: personneDe.get(retard.inscriptionId),
          montantPaye: this.money(ligne.paye),
          resteAPayer: this.money(ligne.reste),
        });
        groupes.set(cle, groupe);
      }
    const echeances = [...groupes.values()]
      .sort(
        (first, second) =>
          (first.dateEcheance?.getTime() ?? 0) -
          (second.dateEcheance?.getTime() ?? 0),
      )
      .map((groupe) => ({
        echeance: {
          libelle: groupe.libelle,
          dateEcheance: groupe.dateEcheance,
          typeBourse: { nom: groupe.regime },
        },
        montantAttendu: this.money(groupe.attendu),
        montantPaye: this.money(groupe.paye),
        resteAPayer: this.money(groupe.attendu - groupe.paye),
        dossiers: groupe.dossiers,
      }));
    return { total: echeances.length, echeances };
  }

  async synthese() {
    const resteScolarite = await resteTotalScolarite(this.prisma);
    const [
      prospectsActifs,
      demandesEnCours,
      inscriptions,
      paiements,
      demandesDates,
      inscriptionsDates,
      obligations,
    ] = await Promise.all([
      this.prisma.prospect.count({
        where: { statutRelance: { in: ['A_RELANCER', 'RELANCE'] } },
      }),
      this.prisma.demandeBourse.count({
        where: {
          statut: {
            in: ['EN_ATTENTE', 'ENTRETIEN_PROGRAMME', 'EN_DELIBERATION'],
          },
        },
      }),
      this.prisma.inscription.findMany({
        select: {
          id: true,
          demandeBourseId: true,
          demandeBourse: {
            select: { typeBourse: { select: { id: true, nom: true } } },
          },
        },
      }),
      // L'argent rendu à un étudiant se dit à part : il ne se retire pas d'ici.
      this.prisma.paiement.aggregate({
        where: { typePaiement: { not: 'REMBOURSEMENT' } },
        _sum: { montant: true },
      }),
      this.prisma.demandeBourse.findMany({ select: { dateDepot: true } }),
      this.prisma.inscription.findMany({ select: { dateInscription: true } }),
      this.prisma.elementDossier.findMany({
        select: {
          montantAttendu: true,
          demandeBourseId: true,
          inscriptionId: true,
          paiements: { select: { montant: true } },
        },
      }),
    ]);

    const resteBourses = obligations
      .filter((element) => element.demandeBourseId)
      .reduce(
        (total, element) =>
          total +
          Math.max(
            0,
            Number(element.montantAttendu ?? 0) -
              element.paiements.reduce(
                (sum, payment) => sum + Number(payment.montant),
                0,
              ),
          ),
        0,
      );
    const resteInscriptions = obligations
      .filter((element) => element.inscriptionId)
      .reduce(
        (total, element) =>
          total +
          Math.max(
            0,
            Number(element.montantAttendu ?? 0) -
              element.paiements.reduce(
                (sum, payment) => sum + Number(payment.montant),
                0,
              ),
          ),
        0,
      );
    const now = new Date();
    const tendance = Array.from({ length: 6 }, (_, index) => {
      const date = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + index, 1),
      );
      const next = new Date(
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1),
      );
      const inMonth = (value: Date) => value >= date && value < next;
      return {
        label: new Intl.DateTimeFormat('fr-FR', {
          month: 'short',
          timeZone: 'UTC',
        }).format(date),
        demandes: demandesDates.filter((item) => inMonth(item.dateDepot))
          .length,
        inscriptions: inscriptionsDates.filter((item) =>
          inMonth(item.dateInscription),
        ).length,
      };
    });

    const inscriptionsParType = new Map<
      string,
      {
        typeBourseId: string | null;
        typeBourse: string;
        total: number;
        inscrits: number;
        acceptesEnAttente: number;
      }
    >();

    for (const inscription of inscriptions) {
      const typeBourse = inscription.demandeBourse?.typeBourse;
      const key = typeBourse?.id ?? 'DIRECTE';
      const existing = inscriptionsParType.get(key);
      if (existing) {
        existing.total += 1;
        existing.inscrits += 1;
      } else {
        inscriptionsParType.set(key, {
          typeBourseId: typeBourse?.id ?? null,
          typeBourse: typeBourse?.nom ?? 'INSCRIPTION_DIRECTE',
          total: 1,
          inscrits: 1,
          acceptesEnAttente: 0,
        });
      }
    }

    const demandesDejaInscrites = new Set(
      inscriptions.flatMap((inscription) =>
        inscription.demandeBourseId ? [inscription.demandeBourseId] : [],
      ),
    );
    const demandesAcceptees = await this.prisma.demandeBourse.findMany({
      where: { statut: 'ACCEPTEE', typeBourseId: { not: null } },
      select: {
        id: true,
        typeBourseId: true,
        typeBourse: { select: { id: true, nom: true } },
      },
    });
    for (const demande of demandesAcceptees) {
      if (demandesDejaInscrites.has(demande.id) || !demande.typeBourse)
        continue;
      const existing = inscriptionsParType.get(demande.typeBourse.id);
      if (existing) {
        existing.acceptesEnAttente += 1;
      } else {
        inscriptionsParType.set(demande.typeBourse.id, {
          typeBourseId: demande.typeBourse.id,
          typeBourse: demande.typeBourse.nom,
          total: 0,
          inscrits: 0,
          acceptesEnAttente: 1,
        });
      }
    }

    // Effectif = personnes distinctes : quelqu'un qui a une demande de bourse puis
    // une inscription (ou plusieurs dossiers) n'est compté qu'une seule fois.
    const effectifsTotal = await this.prisma.personne.count({
      where: {
        OR: [{ demandesBourse: { some: {} } }, { inscriptions: { some: {} } }],
      },
    });

    return {
      ...(await this.etudiantsDeLAnnee()),
      prospectsActifs,
      demandesEnCours,
      demandesTotal: demandesDates.length,
      effectifsTotal,
      inscriptionsTotal: inscriptions.length,
      inscriptionsParType: Array.from(inscriptionsParType.values()).sort(
        (first, second) => first.typeBourse.localeCompare(second.typeBourse),
      ),
      totalEncaisse: this.money(Number(paiements._sum.montant ?? 0)),
      resteBourses: this.money(resteBourses),
      resteInscriptions: this.money(resteInscriptions),
      resteScolarite: this.money(resteScolarite),
      totalResteARecouvrer: this.money(
        resteBourses + resteInscriptions + resteScolarite,
      ),
      tendance,
    };
  }

  // Les étudiants de l'année en cours, sans ceux qui sont partis : le nombre
  // que l'école annonce, et leur bourse.
  private async etudiantsDeLAnnee() {
    const annee = await anneeDesEtudiants(this.prisma);
    if (!annee) return { annee, etudiants: 0, parBourse: [] };
    const presents = await this.prisma.inscription.findMany({
      where: { anneeScolaire: annee, statut: { not: 'ABANDONNEE' } },
      select: {
        personneId: true,
        demandeBourse: { select: { typeBourse: { select: { nom: true } } } },
      },
    });
    const parBourse = new Map<string, number>();
    for (const { demandeBourse } of presents) {
      const nom = demandeBourse?.typeBourse?.nom ?? 'Sans bourse';
      parBourse.set(nom, (parBourse.get(nom) ?? 0) + 1);
    }
    return {
      annee,
      etudiants: new Set(presents.map((item) => item.personneId)).size,
      parBourse: [...parBourse]
        .map(([nom, nombre]) => ({ nom, nombre }))
        .sort((premiere, seconde) => seconde.nombre - premiere.nombre),
    };
  }

  // Vue d'ensemble d'un utilisateur : uniquement les cartes attribuées à son poste.
  async syntheseVisible(acteur: Acteur) {
    const voit = (zone: string) => peut(acteur, `view:dashboard-${zone}`);
    const personne = { select: { nom: true, prenom: true } };
    const [synthese, dernieresDemandes, dernieresInscriptions] =
      await Promise.all([
        this.synthese(),
        voit('recent-applications')
          ? this.prisma.demandeBourse.findMany({
              take: 5,
              orderBy: { dateDepot: 'desc' },
              select: {
                id: true,
                filiereSouhaitee: true,
                statut: true,
                dateDepot: true,
                personne,
              },
            })
          : undefined,
        voit('recent-enrollments')
          ? this.prisma.inscription.findMany({
              take: 4,
              orderBy: { dateInscription: 'desc' },
              select: {
                id: true,
                filiere: true,
                anneeScolaire: true,
                dateInscription: true,
                personne,
              },
            })
          : undefined,
      ]);
    return {
      ...(voit('people') || voit('enrollments')
        ? { annee: synthese.annee, etudiants: synthese.etudiants }
        : {}),
      ...(voit('scholarship-types') ? { parBourse: synthese.parBourse } : {}),
      ...(voit('trend') ? { tendance: synthese.tendance } : {}),
      ...(voit('prospects')
        ? { prospectsActifs: synthese.prospectsActifs }
        : {}),
      ...(voit('applications')
        ? { demandesTotal: synthese.demandesTotal }
        : {}),
      ...(voit('applications-open')
        ? { demandesEnCours: synthese.demandesEnCours }
        : {}),
      ...(voit('people') ? { effectifsTotal: synthese.effectifsTotal } : {}),
      ...(voit('enrollments')
        ? { inscriptionsTotal: synthese.inscriptionsTotal }
        : {}),
      ...(voit('collected') ? { totalEncaisse: synthese.totalEncaisse } : {}),
      ...(voit('receivables')
        ? {
            resteBourses: synthese.resteBourses,
            resteInscriptions: synthese.resteInscriptions,
            resteScolarite: synthese.resteScolarite,
            totalResteARecouvrer: synthese.totalResteARecouvrer,
          }
        : {}),
      ...(voit('scholarship-types')
        ? { inscriptionsParType: synthese.inscriptionsParType }
        : {}),
      ...(dernieresDemandes ? { dernieresDemandes } : {}),
      ...(dernieresInscriptions ? { dernieresInscriptions } : {}),
    };
  }

  async aFaireVisible(acteur: Acteur) {
    const voit = (zone: string) => peut(acteur, `view:dashboard-${zone}`);
    const { relances, entretiens, incomplets, impayes } = await this.aFaire();
    return {
      ...(voit('followups') ? { relances } : {}),
      ...(voit('interviews') ? { entretiens } : {}),
      ...(voit('incomplete') ? { incomplets } : {}),
      ...(voit('unpaid') ? { impayes } : {}),
    };
  }

  // Liste de travail de l'accueil : ce qui demande une action aujourd'hui.
  async aFaire() {
    const LIMIT = 5;
    const now = new Date();
    const debutJour = new Date(now);
    debutJour.setHours(0, 0, 0, 0);
    const finJour = new Date(debutJour);
    finJour.setDate(finJour.getDate() + 1);
    const finSemaine = new Date(debutJour);
    finSemaine.setDate(finSemaine.getDate() + 7);
    const annee = await anneeDesEtudiants(this.prisma);

    const [prospects, entretiens, demandes, inscriptions, obligations] =
      await Promise.all([
        this.prisma.prospect.findMany({
          where: { statutRelance: { in: ['A_RELANCER', 'RELANCE'] } },
          include: {
            personne: true,
            relances: { orderBy: [{ date: 'desc' }, { id: 'desc' }], take: 1 },
          },
        }),
        this.prisma.demandeBourse.findMany({
          where: {
            statut: 'ENTRETIEN_PROGRAMME',
            dateEntretien: { gte: debutJour, lt: finSemaine },
          },
          include: { personne: true },
          orderBy: { dateEntretien: 'asc' },
        }),
        this.prisma.demandeBourse.findMany({
          where: DEMANDE_INCOMPLETE,
          select: {
            id: true,
            dateDepot: true,
            personne: true,
            _count: {
              select: { elementsDossier: { where: PIECE_MANQUANTE } },
            },
          },
          orderBy: { dateDepot: 'asc' },
        }),
        this.prisma.inscription.findMany({
          where: inscriptionIncomplete(annee),
          select: {
            id: true,
            dateInscription: true,
            personne: true,
            _count: {
              select: { elementsDossier: { where: PIECE_MANQUANTE } },
            },
          },
          orderBy: { dateInscription: 'asc' },
        }),
        this.prisma.elementDossier.findMany({
          where: { montantAttendu: { not: null } },
          select: {
            montantAttendu: true,
            paiements: { select: { montant: true } },
            demandeBourse: {
              select: { id: true, statut: true, personne: true },
            },
            inscription: { select: { id: true, statut: true, personne: true } },
          },
        }),
      ]);

    // Un prospect est à relancer s'il n'a jamais été relancé ou si la date de
    // rappel convenue lors du dernier échange est arrivée.
    const relances = prospects
      .map((prospect) => {
        const derniere = prospect.relances[0];
        const rappel = derniere?.dateProchaineRelance ?? null;
        return { prospect, derniere, rappel };
      })
      .filter(({ prospect, rappel }) =>
        rappel ? rappel < finJour : prospect.statutRelance === 'A_RELANCER',
      )
      .sort(
        (first, second) =>
          (
            first.rappel ?? first.prospect.personne.dateEnregistrement
          ).getTime() -
          (
            second.rappel ?? second.prospect.personne.dateEnregistrement
          ).getTime(),
      );

    const incomplets = [
      ...demandes.map((demande) => ({
        dossierType: 'demande-bourse' as const,
        dossierId: demande.id,
        personne: demande.personne,
        date: demande.dateDepot,
        manquants: demande._count.elementsDossier,
      })),
      ...inscriptions.map((inscription) => ({
        dossierType: 'inscription' as const,
        dossierId: inscription.id,
        personne: inscription.personne,
        date: inscription.dateInscription,
        manquants: inscription._count.elementsDossier,
      })),
    ].sort((first, second) => first.date.getTime() - second.date.getTime());

    const restes = new Map<
      string,
      {
        dossierType: 'demande-bourse' | 'inscription';
        dossierId: string;
        personne: (typeof demandes)[number]['personne'];
        reste: number;
      }
    >();
    for (const obligation of obligations) {
      const dossier = obligation.demandeBourse ?? obligation.inscription;
      if (!dossier) continue;
      if (dossier.statut === 'REFUSEE' || dossier.statut === 'ABANDONNEE')
        continue;
      const reste =
        Number(obligation.montantAttendu ?? 0) -
        obligation.paiements.reduce(
          (total, paiement) => total + Number(paiement.montant),
          0,
        );
      if (reste <= 0) continue;
      const existing = restes.get(dossier.id);
      if (existing) existing.reste += reste;
      else
        restes.set(dossier.id, {
          dossierType: obligation.demandeBourse
            ? 'demande-bourse'
            : 'inscription',
          dossierId: dossier.id,
          personne: dossier.personne,
          reste,
        });
    }
    const retardsMois = await retardsScolarite(this.prisma);
    if (retardsMois.length) {
      const personnes = await this.prisma.inscription.findMany({
        where: { id: { in: retardsMois.map((item) => item.inscriptionId) } },
        select: { id: true, personne: true },
      });
      for (const retard of retardsMois) {
        const personne = personnes.find(
          (item) => item.id === retard.inscriptionId,
        )?.personne;
        if (!personne) continue;
        const existing = restes.get(retard.inscriptionId);
        if (existing) existing.reste += retard.resteEchu;
        else
          restes.set(retard.inscriptionId, {
            dossierType: 'inscription',
            dossierId: retard.inscriptionId,
            personne,
            reste: retard.resteEchu,
          });
      }
    }
    const impayes = [...restes.values()].sort(
      (first, second) => second.reste - first.reste,
    );

    return {
      relances: {
        total: relances.length,
        items: relances
          .slice(0, LIMIT)
          .map(({ prospect, derniere, rappel }) => ({
            id: prospect.id,
            personne: prospect.personne,
            filiere: prospect.filiereSouhaitee,
            rappel,
            dernierEchange: derniere?.date ?? null,
          })),
      },
      entretiens: {
        total: entretiens.length,
        items: entretiens.slice(0, LIMIT).map((demande) => ({
          dossierType: 'demande-bourse' as const,
          dossierId: demande.id,
          personne: demande.personne,
          date: demande.dateEntretien,
          equipe: demande.equipeEntretien,
        })),
      },
      incomplets: {
        total: incomplets.length,
        demandes: demandes.length,
        etudiants: inscriptions.length,
        items: incomplets.slice(0, LIMIT),
      },
      impayes: {
        total: impayes.length,
        montant: this.money(
          impayes.reduce((total, item) => total + item.reste, 0),
        ),
        items: impayes
          .slice(0, LIMIT)
          .map((item) => ({ ...item, reste: this.money(item.reste) })),
      },
    };
  }

  // Ce qui s'est passé entre deux jours : l'argent reçu, les inscrits, les
  // demandes et les personnes intéressées, avec les noms derrière les nombres.
  async activitePeriode(periode: PeriodeRapportDto) {
    const interval = bornesLocales(periode.dateDebut, periode.dateFin);
    const personne = { select: { id: true, nom: true, prenom: true } };
    // Douze mois pour comparer, jusqu'au dernier mois demandé.
    const mois = douzeMois(periode.dateFin);
    const [paiements, demandes, inscriptions, prospects, anciens] =
      await Promise.all([
        this.prisma.paiement.findMany({
          where: { datePaiement: interval },
          select: {
            id: true,
            datePaiement: true,
            typePaiement: true,
            montant: true,
            saisiParNom: true,
            demandeBourseId: true,
            annulation: { select: { id: true } },
            annulePaiement: {
              select: { id: true, typePaiement: true, saisiParNom: true },
            },
            demandeBourse: { select: { personne } },
            inscription: { select: { personne } },
          },
          orderBy: { datePaiement: 'asc' },
        }),
        this.prisma.demandeBourse.findMany({
          where: { dateDepot: interval },
          select: {
            id: true,
            dateDepot: true,
            filiereSouhaitee: true,
            statut: true,
            personne,
          },
          orderBy: { dateDepot: 'asc' },
        }),
        this.prisma.inscription.findMany({
          where: { dateInscription: interval },
          select: {
            id: true,
            dateInscription: true,
            filiere: true,
            niveau: true,
            statut: true,
            personne,
          },
          orderBy: { dateInscription: 'asc' },
        }),
        this.prisma.prospect.findMany({
          where: { personne: { is: { dateEnregistrement: interval } } },
          select: {
            id: true,
            filiereSouhaitee: true,
            statutRelance: true,
            personne: {
              select: { ...personne.select, dateEnregistrement: true },
            },
          },
          orderBy: { personne: { dateEnregistrement: 'asc' } },
        }),
        this.prisma.paiement.findMany({
          where: {
            datePaiement: { gte: mois.debut, lt: mois.fin },
            typePaiement: { notIn: [...SANS_ENTREE] },
          },
          select: { datePaiement: true, montant: true },
        }),
      ]);

    // Même règle que « Argent entré et sorti » : un trop-perçu déplacé ne fait
    // rien entrer, un paiement annulé se retire, l'argent rendu est une sortie.
    const entrees = recettes(
      paiements.filter((item) => faitEntrer(item.typePaiement)),
    );
    const vrais = entrees.filter((item) => !item.retrait);
    const retraits = entrees.filter((item) => item.retrait);
    const somme = (liste: Array<{ montant: unknown }>) =>
      this.roundMoney(
        liste.reduce((total, item) => total + Number(item.montant), 0),
      );
    const parSorte = new Map<string, { montant: number; nombre: number }>();
    for (const item of entrees) {
      const sorte = SORTES[item.typePaiement] ?? 'Autre frais';
      const groupe = parSorte.get(sorte) ?? { montant: 0, nombre: 0 };
      groupe.montant = this.roundMoney(groupe.montant + Number(item.montant));
      if (!item.retrait) groupe.nombre += 1;
      parSorte.set(sorte, groupe);
    }
    const parMois = mois.liste.map((cle) => ({
      mois: cle,
      montant: somme(
        anciens.filter((item) => jourLocal(item.datePaiement).startsWith(cle)),
      ),
    }));
    const premier = parMois.findIndex((item) => item.montant !== 0);

    return {
      periode: { dateDebut: periode.dateDebut, dateFin: periode.dateFin },
      synthese: {
        nombrePaiements: vrais.length,
        montantEncaisse: this.money(somme(entrees)),
        // Des paiements d'avant, annulés pendant la période : ils la font baisser.
        annulesDAvant: retraits.length,
        montantAnnuleDAvant: this.money(Math.abs(somme(retraits))),
        montantRendu: this.money(
          Math.abs(
            somme(
              paiements.filter((item) => item.typePaiement === 'REMBOURSEMENT'),
            ),
          ),
        ),
        nouvellesDemandes: demandes.length,
        nouvellesInscriptions: inscriptions.length,
        nouveauxProspects: prospects.length,
      },
      parSorte: [...parSorte]
        .map(([sorte, groupe]) => ({ sorte, ...groupe }))
        .sort((premiere, seconde) => seconde.montant - premiere.montant),
      // Les mois d'avant l'arrivée du logiciel n'apprennent rien.
      parMois: premier < 0 ? [] : parMois.slice(premier),
      paiements: paiements.map((item) => ({
        id: item.id,
        date: item.datePaiement,
        personne: item.demandeBourse?.personne ?? item.inscription?.personne,
        type: item.typePaiement,
        annule: Boolean(item.annulation),
        parNom: item.saisiParNom,
        dossier: item.demandeBourseId ? 'Demande de bourse' : 'Inscription',
        montant: this.money(Number(item.montant)),
      })),
      demandes: demandes.map((item) => ({
        id: item.id,
        date: item.dateDepot,
        personne: item.personne,
        filiere: item.filiereSouhaitee,
        statut: item.statut,
      })),
      inscriptions: inscriptions.map((item) => ({
        id: item.id,
        date: item.dateInscription,
        personne: item.personne,
        filiere: `${item.filiere} ${item.niveau}`,
        statut: item.statut,
      })),
      prospects: prospects.map((item) => ({
        id: item.id,
        date: item.personne.dateEnregistrement,
        personne: item.personne,
        filiere: item.filiereSouhaitee,
        statut: item.statutRelance,
      })),
    };
  }

  /**
   * Tout ce qui a été fait dans la journée, une ligne par chose faite : la même
   * action répétée sur la même fiche ne s'écrit qu'une fois.
   */
  async activiteJournee(date: string, acteur: Acteur) {
    const interval = bornesLocales(date);
    const [report, journal, candidatures] = await Promise.all([
      this.activitePeriode({ dateDebut: date, dateFin: date }),
      this.prisma.journalActivite.findMany({
        // Ouvrir le logiciel n'est pas une action ; les refus relèvent de l'historique.
        where: {
          date: interval,
          ressource: { not: 'session' },
          OR: [{ statutHttp: null }, { statutHttp: { lt: 400 } }],
        },
        orderBy: { date: 'desc' },
      }),
      this.prisma.candidaturePersonnel.findMany({
        where: { dateDepot: interval },
        select: {
          id: true,
          nom: true,
          prenom: true,
          fonction: true,
          dateDepot: true,
        },
        orderBy: { dateDepot: 'desc' },
      }),
    ]);

    type Ligne = {
      id: string;
      date: Date;
      action: string;
      nom: string | null;
      detail: string | null;
      utilisateur: string | null;
      categorie: Rubrique;
      montant: number | null;
      fiche: Fiche | null;
      /** Combien de fois la même chose a été faite sur la même fiche. */
      fois: number;
      // Valeurs modifiées, saisies ou supprimées, pour ceux qui y ont droit.
      modifications: Modification[];
      valeurs: unknown;
      supprime: unknown;
    };
    const lignes = new Map<string, Ligne>();
    // Les codes d'une classe partent par petits paquets : une seule ligne, avec
    // le nombre de personnes qui ont reçu le leur.
    const codes = new Map<string, Set<string>>();
    const dites = await decrireLignes(this.prisma, journal);
    // Du plus récent au plus ancien : la première rencontrée est la dernière faite.
    for (const evenement of journal) {
      const { phrase, rubrique, cible, sujet } = dites.get(evenement)!;
      const servis = codesDonnes(evenement);
      const cle = servis.length
        ? `${evenement.utilisateurId}|codes`
        : `${evenement.utilisateurId}|${phrase}|${cible ? `${cible.genre}:${cible.id}` : (sujet.nom ?? '')}`;
      const permis = voitLeDetail(acteur, evenement.chemin);
      const modifications = permis
        ? ((evenement.modifications ?? []) as Modification[])
        : [];
      const deja = lignes.get(cle);
      if (servis.length) {
        const tous = new Set([...(codes.get(cle) ?? []), ...servis]);
        codes.set(cle, tous);
        if (deja && tous.size > 1)
          Object.assign(deja, {
            action: phraseDesCodes([...tous]),
            nom: null,
            detail: null,
            fiche: null,
          });
        if (deja) continue;
      }
      if (deja) {
        deja.fois += 1;
        for (const { champ, avant, apres } of modifications) {
          const connue = deja.modifications.find(
            (item) => item.champ === champ,
          );
          if (connue) connue.avant = avant;
          else deja.modifications.push({ champ, avant, apres });
        }
        continue;
      }
      const donnees = (evenement.donnees ?? {}) as {
        envoye?: unknown;
        supprime?: unknown;
      };
      lignes.set(cle, {
        id: evenement.id,
        date: evenement.date,
        action: phrase,
        nom: sujet.nom,
        detail: sujet.detail,
        utilisateur: evenement.utilisateurNom,
        categorie: rubrique,
        montant: sujet.montant,
        fiche: sujet.fiche,
        fois: 1,
        modifications: modifications.map((item) => ({ ...item })),
        valeurs: permis ? (donnees.envoye ?? null) : null,
        supprime: permis ? (donnees.supprime ?? null) : null,
      });
    }

    // Ce qui est entré sans passer par le journal (reprise d'anciens dossiers,
    // paiement réparti sur plusieurs frais) apparaît quand même.
    const connus = new Set(
      journal.flatMap((evenement) =>
        evenement.entiteId ? [evenement.entiteId] : [],
      ),
    );
    const ajouter = (
      ligne: Pick<Ligne, 'id' | 'date' | 'action' | 'nom' | 'categorie'> &
        Partial<Ligne>,
    ) => {
      if (!connus.has(ligne.id))
        lignes.set(`${ligne.categorie}|${ligne.id}`, {
          detail: null,
          utilisateur: null,
          montant: null,
          fiche: null,
          fois: 1,
          modifications: [],
          valeurs: null,
          supprime: null,
          ...ligne,
        });
    };
    const nomDe = (personne?: { nom: string; prenom: string } | null) =>
      personne ? `${personne.prenom} ${personne.nom}` : null;
    const ficheDe = (personne?: { id: string } | null): Fiche | null =>
      personne ? { genre: 'personne', id: personne.id } : null;
    for (const item of report.paiements)
      ajouter({
        id: item.id,
        date: item.date,
        action: MOUVEMENTS[item.type] ?? 'Paiement encaissé',
        nom: nomDe(item.personne),
        detail: SORTES[item.type] ?? null,
        utilisateur: item.parNom,
        categorie: 'Paiements',
        montant: Math.abs(Number(item.montant)),
        fiche: ficheDe(item.personne),
      });
    for (const item of report.demandes)
      ajouter({
        id: item.id,
        date: item.date,
        action: 'Demande de bourse enregistrée',
        nom: nomDe(item.personne),
        detail: item.filiere,
        categorie: 'Candidats',
        fiche: ficheDe(item.personne),
      });
    for (const item of report.inscriptions)
      ajouter({
        id: item.id,
        date: item.date,
        action: 'Étudiant inscrit',
        nom: nomDe(item.personne),
        detail: item.filiere,
        categorie: 'Étudiants',
        fiche: ficheDe(item.personne),
      });
    for (const item of report.prospects)
      ajouter({
        id: item.id,
        date: item.date,
        action: 'Personne intéressée ajoutée',
        nom: nomDe(item.personne),
        detail: item.filiere,
        categorie: 'Candidats',
        fiche: ficheDe(item.personne),
      });
    for (const item of candidatures)
      ajouter({
        id: item.id,
        date: item.dateDepot,
        action: 'Candidature à un poste enregistrée',
        nom: nomDe(item),
        detail: item.fonction,
        categorie: 'Personnel',
      });

    const activites = [...lignes.values()].sort(
      (premiere, seconde) => seconde.date.getTime() - premiere.date.getTime(),
    );
    return {
      date,
      total: activites.length,
      // Le jour en une phrase : l'argent reçu, les nouveaux étudiants.
      chiffres: report.synthese,
      // Dans l'ordre du menu, sans les sujets où rien ne s'est passé.
      parCategorie: Object.fromEntries(
        RUBRIQUES.map((rubrique) => [
          rubrique,
          activites.filter((item) => item.categorie === rubrique).length,
        ]).filter(([, nombre]) => nombre),
      ) as Record<string, number>,
      activites,
    };
  }

  private roundMoney(value: number): number {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  private money(value: number): string {
    return this.roundMoney(value).toFixed(2);
  }
}
