import { BadRequestException, Injectable } from '@nestjs/common';
import { situationsScolarite } from '../frais-scolarite/frais-scolarite.situation';
import { PrismaService } from '../prisma/prisma.service';
import {
  bornesLocales,
  jourLocal,
  moisASuivre,
  moisSuivant,
  statutMensualite,
} from './suivi-finances.rules';

type Operation = {
  id: string;
  date: Date;
  sens: 'ENTREE' | 'SORTIE';
  nature: string;
  libelle: string;
  detail: string | null;
  mode: string | null;
  reference: string | null;
  parNom: string | null;
  // Une annulation diminue les entrées : son montant est négatif.
  montant: number;
  // Encaissement que la chargée des finances n'a pas encore confirmé.
  aConfirmer: boolean;
};

const NATURES: Record<string, string> = {
  FRAIS_DEPOT: 'Frais de dépôt',
  FRAIS_INSCRIPTION: 'Inscription',
  ECHEANCE_BOURSE: 'Scolarité',
  MENSUALITE: 'Scolarité',
  FRAIS_ANNEXE: 'Frais annexe',
  REMBOURSEMENT: 'Remboursement',
  ANNULATION: "Annulation d'encaissement",
};

const arrondir = (montant: number) => Math.round(montant * 100) / 100;

@Injectable()
export class SuiviFinancesService {
  constructor(private readonly prisma: PrismaService) {}

  // Tout l'argent qui entre et qui sort, au même endroit et dans l'ordre.
  async journal(query: { debut?: string; fin?: string }) {
    const { gte, lt } = bornesLocales(query.debut, query.fin);
    const pendant = { gte, lt };
    const [paiements, decaissements, paies, manuelles] = await Promise.all([
      this.prisma.paiement.findMany({
        // Un report déplace un versement entre deux obligations : rien n'entre ni ne sort.
        where: { datePaiement: pendant, typePaiement: { not: 'REPORT' } },
        include: {
          demandeBourse: {
            select: {
              filiereSouhaitee: true,
              personne: { select: { nom: true, prenom: true } },
            },
          },
          inscription: {
            select: {
              niveau: true,
              filiere: true,
              personne: { select: { nom: true, prenom: true } },
            },
          },
          ligneScolarite: { select: { libelle: true } },
          annulePaiement: { select: { modePaiement: true } },
        },
      }),
      this.prisma.decaissement.findMany({
        where: { datePaiement: pendant },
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
          lignes: { where: { compte: { classe: 5 } } },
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
          nature: NATURES[paiement.typePaiement] ?? paiement.typePaiement,
          libelle: personne
            ? `${personne.nom} ${personne.prenom}`
            : 'Payeur inconnu',
          detail:
            [
              paiement.ligneScolarite?.libelle,
              paiement.inscription
                ? `${paiement.inscription.niveau} ${paiement.inscription.filiere}`
                : paiement.demandeBourse
                  ? `Bourse · ${paiement.demandeBourse.filiereSouhaitee}`
                  : null,
              paiement.motif,
            ]
              .filter(Boolean)
              .join(' · ') || null,
          mode:
            paiement.modePaiement ??
            paiement.annulePaiement?.modePaiement ??
            null,
          reference: paiement.numeroRecu,
          parNom: paiement.saisiParNom,
          montant: sortie ? Math.abs(montant) : montant,
          aConfirmer:
            !sortie &&
            paiement.typePaiement !== 'ANNULATION' &&
            paiement.statutRemise !== 'VALIDE',
        };
      }),
      ...decaissements.map((item): Operation => ({
        id: item.id,
        date: item.datePaiement,
        sens: 'SORTIE',
        nature: 'Dépense',
        libelle: item.depense.objet,
        detail:
          [item.depense.categorie.nom, item.depense.fournisseur?.nom]
            .filter(Boolean)
            .join(' · ') || null,
        mode: item.mode,
        reference: item.numero,
        parNom: item.payeParNom,
        montant: Number(item.montant),
        aConfirmer: false,
      })),
      ...paies.map((paie): Operation => ({
        id: paie.id,
        date: paie.datePaiement ?? gte,
        sens: 'SORTIE',
        nature: 'Salaires',
        libelle: `Salaires ${String(paie.mois).padStart(2, '0')}/${paie.annee}`,
        detail: `${paie.bulletins.length} bulletin(s)`,
        mode: paie.modePaiement,
        reference: `PAIE-${paie.annee}-${String(paie.mois).padStart(2, '0')}`,
        parNom: paie.payeParNom,
        montant: paie.bulletins.reduce(
          (total, bulletin) => total + Number(bulletin.net),
          0,
        ),
        aConfirmer: false,
      })),
      ...manuelles.flatMap((ecriture): Operation[] => {
        // Un virement de la caisse vers la banque ne change pas le total.
        const net = arrondir(
          ecriture.lignes.reduce(
            (total, ligne) =>
              total + Number(ligne.debit) - Number(ligne.credit),
            0,
          ),
        );
        if (!net) return [];
        return [
          {
            id: ecriture.id,
            date: ecriture.date,
            sens: net > 0 ? 'ENTREE' : 'SORTIE',
            nature: 'Opération comptable',
            libelle: ecriture.libelle,
            detail: ecriture.numero,
            mode: null,
            reference: ecriture.reference,
            parNom: ecriture.creeParNom,
            montant: Math.abs(net),
            aConfirmer: false,
          },
        ];
      }),
    ].sort(
      (premier, second) =>
        premier.date.getTime() - second.date.getTime() ||
        premier.id.localeCompare(second.id),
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
      aConfirmer: somme(entrees.filter((item) => item.aConfirmer)),
      parNature: [...parNature.values()].sort(
        (premier, second) => second.total - premier.total,
      ),
    };
  }

  // Qui est à jour (vert) et qui ne l'est pas (rouge) pour un mois de scolarité.
  async mensualites(query: { mois?: string }) {
    const maintenant = new Date();
    const mois = query.mois ?? moisASuivre(maintenant);
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(mois))
      throw new BadRequestException('Le mois est attendu au format AAAA-MM');
    // Tout ce qui est à payer jusqu'à la fin de ce mois, retards compris.
    const limite = bornesLocales(`${moisSuivant(mois)}-01`, undefined).gte;
    const [annee, numero] = mois.split('-').map(Number);
    const debutAnnee = numero >= 9 ? annee : annee - 1;
    const anneeScolaire = `${debutAnnee}-${debutAnnee + 1}`;

    const situations = new Map(
      (await situationsScolarite(this.prisma)).map((item) => [
        item.inscriptionId,
        item,
      ]),
    );
    const inscriptions = await this.prisma.inscription.findMany({
      where: { statut: { not: 'ABANDONNEE' }, anneeScolaire },
      select: {
        id: true,
        niveau: true,
        filiere: true,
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
    let dateLimite: Date | null = null;
    const etudiants = inscriptions.map(({ personne, ...inscription }) => {
      const lignes = (situations.get(inscription.id)?.lignes ?? []).filter(
        (ligne) => ligne.type === 'MENSUALITE',
      );
      const dues = lignes.filter(
        (ligne) => ligne.dateLimite !== null && ligne.dateLimite < limite,
      );
      const derniere = dues.reduce<Date | null>(
        (date, ligne) =>
          ligne.dateLimite && (!date || ligne.dateLimite > date)
            ? ligne.dateLimite
            : date,
        null,
      );
      if (derniere && (!dateLimite || derniere > dateLimite))
        dateLimite = derniere;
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
        personne,
        attendu,
        paye: arrondir(attendu - reste),
        reste,
        moisNonSoldes: dues
          .filter((ligne) => ligne.reste > 0)
          .map((ligne) => ligne.libelle),
        statut: statutMensualite(lignes.length, attendu, reste),
      };
    });
    const compter = (...statuts: string[]) =>
      etudiants.filter((item) => statuts.includes(item.statut)).length;
    return {
      mois,
      anneeScolaire,
      dateLimite: dateLimite as Date | null,
      // Le jour limite compte encore : le retard commence le lendemain.
      depasse:
        dateLimite !== null && jourLocal(maintenant) > jourLocal(dateLimite),
      payes: compter('PAYE'),
      nonPayes: compter('NON_PAYE', 'PARTIEL'),
      partiels: compter('PARTIEL'),
      sansEcheance: compter('SANS_ECHEANCE', 'RIEN_A_PAYER'),
      resteTotal: arrondir(
        etudiants.reduce((total, item) => total + item.reste, 0),
      ),
      etudiants,
    };
  }
}
