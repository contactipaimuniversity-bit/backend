import { BadRequestException, Injectable } from '@nestjs/common';
import type { Fiche } from '../audit/cibles';
import type { Acteur } from '../common/acteur';
import { duMois } from '../common/heure-locale';
import { parseDate, parseNombre } from '../common/saisie';
import { PAIEMENTS_COMPTES } from '../depenses/depenses.rules';
import { situationsScolarite } from '../frais-scolarite/frais-scolarite.situation';
import { PrismaService } from '../prisma/prisma.service';
import {
  bornesLocales,
  moisASuivre,
  statutMensualite,
} from './suivi-finances.rules';

type Operation = {
  id: string;
  date: Date;
  sens: 'ENTREE' | 'SORTIE';
  // Pour quoi : « Scolarité », « Polo », « Loyer »… Sert aussi aux totaux.
  nature: string;
  libelle: string;
  detail: string | null;
  // Où étudie la personne qui a payé : « L1 Génie logiciel ».
  classe?: string;
  mode: string | null;
  reference: string | null;
  parNom: string | null;
  // Une annulation diminue les entrées : son montant est négatif.
  montant: number;
  // Encaissement que la chargée des finances n'a pas encore confirmé.
  aConfirmer: boolean;
  // Argent que les finances déclarent ne pas avoir reçu de la caisse.
  nonRecu: boolean;
  // Où voir le détail : l'étudiant, la dépense ou la paie.
  fiche: Fiche | null;
  // Écrite à la main : elle s'annule là où on la lit.
  aLaMain: boolean;
};

const NATURES: Record<string, string> = {
  FRAIS_DEPOT: 'Frais de dépôt',
  FRAIS_INSCRIPTION: 'Inscription',
  ECHEANCE_BOURSE: 'Scolarité',
  MENSUALITE: 'Scolarité',
  FRAIS_ANNEXE: 'Autre frais',
  REMBOURSEMENT: 'Argent rendu',
  ANNULATION: 'Paiement annulé',
};

// Où une écriture a fait bouger l'argent, d'après le compte touché.
const MODE_DU_COMPTE: Array<[debut: string, mode: string]> = [
  ['57', 'ESPECES'],
  ['55', 'MOBILE_MONEY'],
  ['52', 'BANQUE'],
];

const SOLDE_DEPART = 'unique';
const arrondir = (montant: number) => Math.round(montant * 100) / 100;

@Injectable()
export class SuiviFinancesService {
  constructor(private readonly prisma: PrismaService) {}

  // Les opérations d'argent d'une période ; en espèces seulement pour la caisse.
  private async operations(gte: Date, lt: Date, especes: boolean) {
    const pendant = { gte, lt };
    const [paiements, decaissements, paies, manuelles] = await Promise.all([
      this.prisma.paiement.findMany({
        // Un report déplace un versement entre deux obligations : rien n'entre ni ne sort.
        where: { datePaiement: pendant, typePaiement: { not: 'REPORT' } },
        include: {
          demandeBourse: {
            select: {
              filiereSouhaitee: true,
              personne: { select: { id: true, nom: true, prenom: true } },
            },
          },
          inscription: {
            select: {
              niveau: true,
              filiere: true,
              personne: { select: { id: true, nom: true, prenom: true } },
            },
          },
          ligneScolarite: { select: { libelle: true } },
          annulePaiement: { select: { modePaiement: true } },
          annulation: { select: { id: true } },
        },
      }),
      this.prisma.decaissement.findMany({
        where: { datePaiement: pendant, ...PAIEMENTS_COMPTES },
        include: {
          depense: {
            select: {
              objet: true,
              categorie: { select: { nom: true } },
              fournisseur: { select: { nom: true } },
            },
          },
        },
      }),
      this.prisma.periodePaie.findMany({
        where: { statut: 'PAYEE', datePaiement: pendant },
        include: { bulletins: { select: { net: true } } },
      }),
      // Opérations saisies par le comptable (apport, frais bancaires...) : seuls
      // les mouvements de caisse, de banque ou de mobile money comptent.
      this.prisma.ecritureComptable.findMany({
        where: {
          date: pendant,
          sourceType: 'MANUELLE',
          statut: 'VALIDEE',
          extourneParId: null,
          lignes: { some: { compte: { classe: 5 } } },
        },
        include: {
          lignes: {
            where: { compte: { classe: 5 } },
            include: { compte: { select: { numero: true } } },
          },
        },
      }),
    ]);

    const operations: Operation[] = [
      ...paiements.map((paiement): Operation => {
        const personne =
          paiement.inscription?.personne ?? paiement.demandeBourse?.personne;
        const sortie = paiement.typePaiement === 'REMBOURSEMENT';
        const montant = Number(paiement.montant);
        return {
          id: paiement.id,
          date: paiement.datePaiement,
          sens: sortie ? 'SORTIE' : 'ENTREE',
          // « Polo », « Badge »… : un autre frais dit son nom.
          nature:
            (paiement.typePaiement === 'FRAIS_ANNEXE' &&
              paiement.ligneScolarite?.libelle) ||
            (NATURES[paiement.typePaiement] ?? paiement.typePaiement),
          libelle: personne
            ? `${personne.nom} ${personne.prenom}`
            : 'Personne non précisée',
          detail:
            [
              paiement.typePaiement !== 'FRAIS_ANNEXE' &&
                paiement.ligneScolarite?.libelle,
              paiement.motif,
            ]
              .filter(Boolean)
              .join(' · ') || null,
          classe: paiement.inscription
            ? `${paiement.inscription.niveau} ${paiement.inscription.filiere}`
            : paiement.demandeBourse
              ? `Bourse · ${paiement.demandeBourse.filiereSouhaitee}`
              : undefined,
          // Les premiers encaissements n'ont pas de mode : ils sont en espèces.
          mode:
            paiement.modePaiement ??
            paiement.annulePaiement?.modePaiement ??
            'ESPECES',
          reference: paiement.numeroRecu,
          parNom: paiement.saisiParNom,
          montant: sortie ? Math.abs(montant) : montant,
          aConfirmer:
            !sortie &&
            paiement.typePaiement !== 'ANNULATION' &&
            !paiement.annulation &&
            paiement.statutRemise === 'EN_ATTENTE',
          nonRecu: !paiement.annulation && paiement.statutRemise === 'NON_RECU',
          fiche: personne ? { genre: 'personne', id: personne.id } : null,
          aLaMain: false,
        };
      }),
      ...decaissements.map((item): Operation => ({
        id: item.id,
        date: item.datePaiement,
        sens: 'SORTIE',
        nature: item.depense.categorie.nom,
        libelle: item.depense.objet,
        detail: item.depense.fournisseur?.nom ?? null,
        mode: item.mode,
        reference: item.numero,
        parNom: item.payeParNom,
        montant: Number(item.montant),
        aConfirmer: false,
        nonRecu: false,
        fiche: { genre: 'depense', id: item.depenseId },
        aLaMain: false,
      })),
      ...paies.map((paie): Operation => ({
        id: paie.id,
        date: paie.datePaiement ?? gte,
        sens: 'SORTIE',
        nature: 'Salaires',
        libelle: `Salaires ${duMois(paie.annee, paie.mois)}`,
        detail: `${paie.bulletins.length} ${paie.bulletins.length > 1 ? 'employés' : 'employé'}`,
        mode: paie.modePaiement,
        reference: `PAIE-${paie.annee}-${String(paie.mois).padStart(2, '0')}`,
        parNom: paie.payeParNom,
        montant: paie.bulletins.reduce(
          (total, bulletin) => total + Number(bulletin.net),
          0,
        ),
        aConfirmer: false,
        nonRecu: false,
        fiche: { genre: 'paie', id: paie.id },
        aLaMain: false,
      })),
      ...manuelles.flatMap((ecriture): Operation[] => {
        // Un virement de la caisse vers la banque ne change pas le total.
        const net = arrondir(
          ecriture.lignes
            // La caisse, ce sont les comptes 57 ; le reste est banque ou mobile money.
            .filter((ligne) => !especes || ligne.compte.numero.startsWith('57'))
            .reduce(
              (total, ligne) =>
                total + Number(ligne.debit) - Number(ligne.credit),
              0,
            ),
        );
        if (!net) return [];
        const modes = new Set(
          ecriture.lignes.map(
            ({ compte }) =>
              MODE_DU_COMPTE.find(([debut]) =>
                compte.numero.startsWith(debut),
              )?.[1] ?? null,
          ),
        );
        return [
          {
            id: ecriture.id,
            date: ecriture.date,
            sens: net > 0 ? 'ENTREE' : 'SORTIE',
            nature: net > 0 ? 'Autre entrée' : 'Autre sortie',
            libelle: ecriture.libelle,
            detail: null,
            mode: especes ? 'ESPECES' : modes.size === 1 ? [...modes][0] : null,
            reference: ecriture.reference,
            parNom: ecriture.creeParNom,
            montant: Math.abs(net),
            aConfirmer: false,
            nonRecu: false,
            fiche: null,
            aLaMain: true,
          },
        ];
      }),
    ]
      .filter((item) => !especes || item.mode === 'ESPECES')
      .sort(
        (premier, second) =>
          premier.date.getTime() - second.date.getTime() ||
          premier.id.localeCompare(second.id),
      );
    return operations;
  }

  // Le report : l'argent au début de la période, à partir du solde de départ.
  private async report(gte: Date, especes: boolean) {
    const depart = await this.prisma.soldeDepart.findUnique({
      where: { id: SOLDE_DEPART },
    });
    if (!depart || depart.date > gte) return { depart, report: null };
    const avant = await this.operations(depart.date, gte, especes);
    const initial =
      Number(depart.caisse) + (especes ? 0 : Number(depart.autres));
    return {
      depart,
      report: arrondir(
        avant.reduce(
          (total, item) =>
            total + (item.sens === 'ENTREE' ? item.montant : -item.montant),
          initial,
        ),
      ),
    };
  }

  // Tout l'argent qui entre et qui sort, au même endroit et dans l'ordre.
  async journal(query: { debut?: string; fin?: string; especes?: string }) {
    const { gte, lt } = bornesLocales(query.debut, query.fin);
    const especes = query.especes === '1';
    const [operations, { depart, report }, demandes] = await Promise.all([
      this.operations(gte, lt, especes),
      this.report(gte, especes),
      // Dépenses demandées mais pas encore payées : elles ne sont pas au journal.
      this.prisma.depense.findMany({
        where: {
          statut: {
            in: [
              'SOUMISE',
              'VALIDATION_FINALE',
              'VALIDEE',
              'RECEPTIONNEE',
              'FACTUREE',
              'PAYEE_PARTIELLEMENT',
            ],
          },
        },
        select: {
          id: true,
          numero: true,
          objet: true,
          statut: true,
          montant: true,
          montantFacture: true,
          initiateurNom: true,
          dateCreation: true,
          dateSoumission: true,
          categorie: { select: { nom: true, livraisonRequise: true } },
          decaissements: { select: { montant: true } },
        },
        orderBy: { dateCreation: 'asc' },
      }),
    ]);

    // Ce qui reste à payer d'une dépense : la facture (ou la demande) moins ce qui est déjà réglé.
    const reste = (item: (typeof demandes)[number]) =>
      arrondir(
        Number(item.montantFacture ?? item.montant) -
          item.decaissements.reduce(
            (paye, decaissement) => paye + Number(decaissement.montant),
            0,
          ),
      );
    const somme = (liste: Operation[]) =>
      arrondir(liste.reduce((total, item) => total + item.montant, 0));
    const entrees = operations.filter((item) => item.sens === 'ENTREE');
    const sorties = operations.filter((item) => item.sens === 'SORTIE');
    const parNature = new Map<
      string,
      { nature: string; sens: string; total: number }
    >();
    for (const item of operations) {
      const cle = `${item.sens}|${item.nature}`;
      const groupe = parNature.get(cle) ?? {
        nature: item.nature,
        sens: item.sens,
        total: 0,
      };
      groupe.total = arrondir(groupe.total + item.montant);
      parNature.set(cle, groupe);
    }
    return {
      operations,
      totalEntrees: somme(entrees),
      totalSorties: somme(sorties),
      solde: arrondir(somme(entrees) - somme(sorties)),
      // Vide tant que le solde de départ n'est pas saisi, ou pour une période d'avant.
      report,
      soldeFin:
        report === null
          ? null
          : arrondir(report + somme(entrees) - somme(sorties)),
      depart: depart
        ? {
            date: depart.date,
            caisse: Number(depart.caisse),
            autres: Number(depart.autres),
            saisiParNom: depart.saisiParNom,
          }
        : null,
      aConfirmer: somme(entrees.filter((item) => item.aConfirmer)),
      depensesNonPayees: {
        nombre: demandes.length,
        aValider: demandes.filter((item) =>
          ['SOUMISE', 'VALIDATION_FINALE'].includes(item.statut),
        ).length,
        montant: arrondir(
          demandes.reduce((total, item) => total + reste(item), 0),
        ),
        // Pour les montrer d'un clic : qui les a demandées, où elles en sont.
        liste: demandes.map((item) => ({
          id: item.id,
          numero: item.numero,
          objet: item.objet,
          statut: item.statut,
          categorie: item.categorie.nom,
          livraisonRequise: item.categorie.livraisonRequise,
          demandeParNom: item.initiateurNom,
          date: item.dateSoumission ?? item.dateCreation,
          montant: Number(item.montantFacture ?? item.montant),
          reste: reste(item),
        })),
      },
      parNature: [...parNature.values()].sort(
        (premier, second) => second.total - premier.total,
      ),
    };
  }

  // L'argent au départ, le matin d'un jour : en caisse, et en banque ou mobile money.
  async enregistrerDepart(
    body: { date?: unknown; caisse?: unknown; autres?: unknown },
    acteur: Acteur,
  ) {
    const jour = parseDate(body.date, 'La date').toISOString().slice(0, 10);
    const data = {
      date: bornesLocales(jour).gte,
      caisse: parseNombre(body.caisse ?? 0, "L'argent en caisse"),
      autres: parseNombre(
        body.autres ?? 0,
        "L'argent en banque et mobile money",
      ),
      saisiParNom: acteur.nom,
    };
    await this.prisma.soldeDepart.upsert({
      where: { id: SOLDE_DEPART },
      create: { id: SOLDE_DEPART, ...data },
      update: data,
    });
    return { ok: true };
  }

  // Qui est à jour (vert) et qui ne l'est pas (rouge) pour un mois de scolarité.
  // Le mois est celui du calendrier : novembre se paie avant le 5 décembre.
  async mensualites(query: { mois?: string }) {
    const maintenant = new Date();
    const calendrier = await this.prisma.moisScolarite.findMany({
      orderBy: { dateLimite: 'asc' },
    });
    const choisi = query.mois
      ? calendrier.find((item) => item.id === query.mois)
      : moisASuivre(calendrier, maintenant);
    if (query.mois && !choisi)
      throw new BadRequestException("Ce mois n'est pas un mois à payer");
    if (!choisi)
      return {
        mois: null,
        calendrier: [],
        depasse: false,
        payes: 0,
        nonPayes: 0,
        rienAPayer: 0,
        resteTotal: 0,
        etudiants: [],
      };

    const situations = new Map(
      (await situationsScolarite(this.prisma)).map((item) => [
        item.inscriptionId,
        item,
      ]),
    );
    const inscriptions = await this.prisma.inscription.findMany({
      where: {
        statut: { not: 'ABANDONNEE' },
        anneeScolaire: choisi.anneeScolaire,
      },
      select: {
        id: true,
        niveau: true,
        filiere: true,
        filiereRef: {
          select: { pole: { select: { nom: true, ordre: true } } },
        },
        personne: {
          select: {
            id: true,
            nom: true,
            prenom: true,
            matricule: true,
            telephone: true,
            tuteurTelephone: true,
          },
        },
      },
      orderBy: [{ personne: { nom: 'asc' } }, { personne: { prenom: 'asc' } }],
    });
    const etudiants = inscriptions.map(({ personne, ...inscription }) => {
      // Ce mois et ceux d'avant : un retard plus ancien compte aussi.
      const dues = (situations.get(inscription.id)?.lignes ?? []).filter(
        (ligne) =>
          ligne.type === 'MENSUALITE' &&
          ligne.dateLimite !== null &&
          ligne.dateLimite <= choisi.dateLimite,
      );
      const attendu = arrondir(
        dues.reduce((total, ligne) => total + ligne.montant, 0),
      );
      const reste = arrondir(
        dues.reduce((total, ligne) => total + ligne.reste, 0),
      );
      return {
        inscriptionId: inscription.id,
        niveau: inscription.niveau,
        filiere: inscription.filiere,
        pole: inscription.filiereRef?.pole?.nom ?? null,
        poleOrdre: inscription.filiereRef?.pole?.ordre ?? null,
        personne,
        attendu,
        paye: arrondir(attendu - reste),
        reste,
        moisNonSoldes: dues
          .filter((ligne) => ligne.reste > 0)
          .map((ligne) => ligne.libelle),
        statut: statutMensualite(attendu, reste),
      };
    });
    const compter = (...statuts: string[]) =>
      etudiants.filter((item) => statuts.includes(item.statut)).length;
    return {
      mois: choisi,
      calendrier: calendrier.filter(
        (item) => item.anneeScolaire === choisi.anneeScolaire,
      ),
      depasse: choisi.dateLimite <= maintenant,
      payes: compter('PAYE'),
      nonPayes: compter('NON_PAYE', 'PARTIEL'),
      rienAPayer: compter('RIEN_A_PAYER'),
      resteTotal: arrondir(
        etudiants.reduce((total, item) => total + item.reste, 0),
      ),
      etudiants,
    };
  }
}
