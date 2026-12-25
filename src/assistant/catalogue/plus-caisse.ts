import type { Prisma } from '../../../generated/prisma/client';
import { CHAMPS_RECETTE, recettes, recettesPar } from '../../common/recettes';
import {
  ENCAISSEMENTS,
  JOURS,
  anneeScolaireCourante,
  aucunResultat,
  date,
  dateHeure,
  libelle,
  liste,
  montant,
  nb,
  nom,
  personnesTrouvees,
  pluriel,
  plusieursResultats,
  pourcent,
  reponseSansNom,
  somme,
} from '../assistant.outils';
import type { Contexte, Question, Reponse } from '../assistant.types';
import {
  D,
  type Bornes,
  minutesDe,
  moyenne,
  periodeDe,
  totauxPar,
  estPaiement,
  phraseEncaisse,
  phraseRetraits,
} from './aides';

// Caisse : encaissements d'une période citée librement, découpés de toutes les
// façons utiles (mode, type, caissier, filière, niveau, heure, jour…).

// Ce que les étudiants ont payé sur une période, et ce qui y a été annulé.
async function versements(contexte: Contexte, bornes: Bornes | null) {
  return contexte.prisma.paiement.findMany({
    where: {
      typePaiement: { in: [...ENCAISSEMENTS, 'ANNULATION'] },
      ...(bornes ? { datePaiement: bornes } : {}),
    },
    select: {
      ...CHAMPS_RECETTE,
      modePaiement: true,
      datePaiement: true,
      enregistreLe: true,
      numeroRecu: true,
      statutRemise: true,
      inscription: {
        select: {
          niveau: true,
          filiere: true,
          viaBourse: true,
          filiereRef: { select: { nom: true } },
          personne: { select: { nom: true, prenom: true } },
        },
      },
      demandeBourse: {
        select: { personne: { select: { nom: true, prenom: true } } },
      },
    },
    orderBy: { datePaiement: 'asc' },
  });
}
type Versement = Awaited<ReturnType<typeof versements>>[number];
const payeur = (versement: Versement) =>
  nom(versement.inscription?.personne ?? versement.demandeBourse?.personne);
// Les paiements seuls : sans ceux annulés entre-temps, ni les annulations.
const valides = (lignes: Versement[]) => recettes(lignes).filter(estPaiement);

// Un encaissement découpé selon un critère, sur la période demandée.
function parCritere(
  id: string,
  question: string,
  motsCles: string[],
  colonne: string,
  cle: (versement: Versement) => string | null | undefined,
  defaut: 'jour' | 'semaine' | 'mois' | 'annee' = 'mois',
  parDate = false,
): Question {
  return {
    id,
    domaine: 'Paiements',
    question,
    motsCles,
    droits: D.paiements,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, defaut);
      const tout = await versements(contexte, bornes);
      const lignes = recettes(tout);
      const total = somme(lignes.map((ligne) => ligne.montant));
      const groupes = totauxPar(
        parDate ? recettesPar(tout, (ligne) => cle(ligne) ?? '') : lignes,
        cle,
        (ligne) => ligne.montant,
        estPaiement,
      );
      // Un groupe où l'on a surtout annulé est sous zéro : les parts n'ont plus de sens.
      const parts = groupes.every(([, montantGroupe]) => montantGroupe >= 0);
      return {
        texte: phraseEncaisse(quand, lignes),
        liste: liste(
          [colonne, 'Montant', 'Paiements', ...(parts ? ['Part'] : [])],
          groupes.map(([libelleGroupe, montantGroupe, nombre]) => [
            libelleGroupe,
            montant(montantGroupe),
            nb(nombre),
            ...(parts ? [pourcent(montantGroupe, total)] : []),
          ]),
        ),
      };
    },
  };
}

// Ce qui a été encaissé pour un type de paiement, sur la période demandée.
function parType(
  id: string,
  type: (typeof ENCAISSEMENTS)[number],
  question: string,
  motsCles: string[],
): Question {
  return {
    id,
    domaine: 'Paiements',
    question,
    motsCles,
    droits: D.paiements,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const tout = recettes(await versements(contexte, bornes)).filter(
        (ligne) => ligne.typePaiement === type,
      );
      const lignes = tout.filter(estPaiement);
      const total = somme(tout.map((ligne) => ligne.montant));
      if (!tout.length)
        return { texte: `${quand}, rien n'a été encaissé pour cela.` };
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'paiement')} pour ${montant(total)}.${phraseRetraits(tout)}`,
        chiffres: [
          { libelle: 'Total', valeur: montant(total) },
          { libelle: 'Paiements', valeur: nb(lignes.length) },
          {
            libelle: 'Montant moyen',
            valeur: montant(
              moyenne(lignes.map((ligne) => Number(ligne.montant))) ?? 0,
            ),
          },
        ],
        liste: liste(
          ['Date', 'Payé par', 'Montant', 'Payé en', 'Reçu'],
          [...lignes]
            .reverse()
            .map((ligne) => [
              date(ligne.datePaiement),
              payeur(ligne),
              montant(ligne.montant),
              libelle(ligne.modePaiement),
              ligne.numeroRecu ?? '—',
            ]),
        ),
      };
    },
  };
}

// Corrections de caisse (annulations, remboursements, reports) sur une période.
function corrections(
  id: string,
  type: 'ANNULATION' | 'REMBOURSEMENT' | 'REPORT',
  question: string,
  motsCles: string[],
): Question {
  return {
    id,
    domaine: 'Paiements',
    question,
    motsCles,
    droits: D.paiements,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.paiement.findMany({
        where: {
          typePaiement: type,
          ...(bornes ? { datePaiement: bornes } : {}),
        },
        include: {
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
        },
        orderBy: { datePaiement: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, CORRECTIONS[type])}${type === 'REPORT' ? '' : `, pour ${montant(Math.abs(somme(lignes.map((ligne) => ligne.montant))))}`}.`,
        liste: liste(
          ['Date', 'Étudiant', 'Montant', 'Raison', 'Par'],
          lignes.map((ligne) => [
            date(ligne.datePaiement),
            nom(ligne.inscription?.personne),
            montant(Math.abs(Number(ligne.montant))),
            ligne.motif ?? '—',
            ligne.saisiParNom ?? '—',
          ]),
        ),
      };
    },
  };
}

const CORRECTIONS = {
  ANNULATION: 'paiement annulé',
  REMBOURSEMENT: 'somme rendue',
  REPORT: 'somme gardée pour un autre frais',
} as const;

const tranche = (heure: number) =>
  `${String(heure).padStart(2, '0')} h – ${String(heure + 1).padStart(2, '0')} h`;
// Heure de Brazzaville (UTC+1).
const heureLocale = (instant: Date) => (instant.getUTCHours() + 1) % 24;
const jourLocalSemaine = (instant: Date) => {
  const jour = new Date(instant.getTime() + 60 * 60 * 1000).getUTCDay();
  return JOURS[jour === 0 ? 7 : jour];
};

export const QUESTIONS_PLUS_CAISSE: Question[] = [
  parCritere(
    'encaisse-par-mode-periode',
    'Combien a-t-on encaissé sur une période en espèces, en mobile money… ?',
    [
      'mode',
      'espèces',
      'mobile money',
      'momo',
      'airtel',
      'virement',
      'chèque',
      'cash',
      'encaissé en espèces',
      'encaissé en mobile',
    ],
    'Payé en',
    (ligne) => libelle(ligne.modePaiement),
  ),
  parCritere(
    'encaisse-par-type-periode',
    'Combien a-t-on encaissé sur une période, et pour quoi ?',
    [
      'type',
      'encaissé',
      'recette',
      'entrées',
      'période',
      'semaine',
      'mois',
      'encaissé en',
      'encaissé au',
      'encaissé le',
      'encaissé la',
      'encaissé du',
      'encaissé hier',
      'encaissé depuis',
      'encaisser combien',
      'argent reçu en',
    ],
    'Payé pour',
    (ligne) => libelle(ligne.typePaiement),
  ),
  parCritere(
    'encaisse-par-caissier-periode',
    'Combien chaque caissier a-t-il encaissé sur une période ?',
    ['caissier', 'caissière', 'agent', 'qui a encaissé', 'saisi par'],
    'Encaissé par',
    (ligne) => ligne.saisiParNom,
  ),
  parCritere(
    'encaisse-par-filiere',
    'Combien a-t-on encaissé par filière ?',
    ['filière', 'recette', 'encaissé', 'par filière', 'rapporte'],
    'Filière',
    (ligne) =>
      ligne.inscription
        ? (ligne.inscription.filiereRef?.nom ?? ligne.inscription.filiere)
        : 'Candidats à la bourse',
  ),
  parCritere(
    'encaisse-par-niveau',
    'Combien a-t-on encaissé par niveau (L1, L2…) ?',
    ['niveau', 'L1', 'L2', 'L3', 'première année', 'recette'],
    'Niveau',
    (ligne) => ligne.inscription?.niveau ?? 'Candidats à la bourse',
  ),
  parCritere(
    'encaisse-bourse-directe',
    'Combien ont payé les étudiants avec et sans bourse ?',
    ['boursiers', 'direct', 'directe', 'bourse', 'comparaison', 'recette'],
    'Bourse',
    (ligne) =>
      ligne.inscription
        ? ligne.inscription.viaBourse
          ? 'Avec une bourse'
          : 'Sans bourse'
        : 'Candidats à la bourse',
  ),
  parCritere(
    'encaisse-par-jour-periode',
    'Combien a-t-on encaissé chaque jour sur une période ?',
    ['jour par jour', 'chaque jour', 'quotidien', 'journalier', 'détail'],
    'Jour',
    (ligne) => date(ligne.datePaiement),
    'semaine',
    true,
  ),
  parCritere(
    'encaisse-par-jour-semaine',
    'Quels jours de la semaine encaisse-t-on le plus ?',
    ['lundi', 'samedi', 'jour de la semaine', 'affluence', 'jour le plus'],
    'Jour',
    (ligne) => jourLocalSemaine(ligne.enregistreLe),
    'annee',
  ),
  {
    id: 'heures-affluence-caisse',
    domaine: 'Paiements',
    question: 'À quelles heures la caisse reçoit-elle le plus de monde ?',
    motsCles: ['heure', 'affluence', 'pointe', 'monde', 'file', 'rush'],
    droits: D.paiements,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = valides(await versements(contexte, bornes));
      const groupes = totauxPar(
        lignes,
        (ligne) => tranche(heureLocale(ligne.enregistreLe)),
        () => 1,
      ).sort((a, b) => a[0].localeCompare(b[0]));
      const pointe = [...groupes].sort((a, b) => b[2] - a[2])[0];
      return {
        texte: pointe
          ? `${quand}, l'heure la plus chargée est ${pointe[0]} (${pluriel(pointe[2], 'paiement')} sur ${nb(lignes.length)}).`
          : `${quand}, aucun paiement.`,
        liste: liste(
          ['Heure', 'Paiements', 'Part'],
          groupes.map(([heure, , nombre]) => [
            heure,
            nb(nombre),
            pourcent(nombre, lignes.length),
          ]),
        ),
      };
    },
  },
  parType(
    'frais-inscription-encaisses',
    'FRAIS_INSCRIPTION',
    "Combien de frais d'inscription a-t-on encaissés ?",
    ['frais d’inscription', 'inscription', 'droits', 'payé l’inscription'],
  ),
  parType(
    'frais-depot-encaisses',
    'FRAIS_DEPOT',
    'Combien a-t-on encaissé pour les dossiers de bourse ?',
    ['frais de dépôt', 'dépôt', 'dossier de bourse', 'candidature'],
  ),
  parType(
    'mensualites-encaissees',
    'MENSUALITE',
    'Combien a-t-on encaissé pour les mois de scolarité ?',
    ['mensualité', 'scolarité', 'mois', 'frais de scolarité', 'pension'],
  ),
  parType(
    'echeances-bourse-encaissees',
    'ECHEANCE_BOURSE',
    'Combien les boursiers ont-ils payé pour leur bourse ?',
    ['échéance', 'bourse', 'boursier', 'tranche'],
  ),
  parType(
    'frais-annexes-encaisses',
    'FRAIS_ANNEXE',
    'Combien a-t-on encaissé pour les autres frais (polo, badge…) ?',
    ['frais annexe', 'polo', 'badge', 'tenue', 'tee-shirt', 'sortie'],
  ),
  corrections(
    'annulations-periode',
    'ANNULATION',
    'Quels paiements ont été annulés sur une période, et pourquoi ?',
    ['annulation', 'annulé', 'erreur de saisie', 'corrigé'],
  ),
  corrections(
    'remboursements-periode',
    'REMBOURSEMENT',
    "À qui a-t-on rendu de l'argent sur une période ?",
    ['remboursement', 'rembourser', 'trop-perçu', 'rendu'],
  ),
  corrections(
    'reports-periode',
    'REPORT',
    'Quel argent payé en trop a servi à payer autre chose ?',
    ['report', 'reporté', 'trop-perçu', 'déplacé'],
  ),
  {
    id: 'plus-gros-versements',
    domaine: 'Paiements',
    question: 'Quels sont les plus gros paiements reçus ?',
    motsCles: [
      'plus gros',
      'plus grand',
      'montant élevé',
      'gros paiement',
      'top',
      'versements',
    ],
    droits: D.paiements,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = valides(await versements(contexte, bornes)).sort(
        (a, b) => Number(b.montant) - Number(a.montant),
      );
      return {
        texte: `${quand}, les ${nb(Math.min(15, lignes.length))} plus gros paiements sur ${nb(lignes.length)}.`,
        liste: liste(
          ['Montant', 'Payé par', 'Payé pour', 'Date', 'Encaissé par'],
          lignes
            .slice(0, 15)
            .map((ligne) => [
              montant(ligne.montant),
              payeur(ligne),
              libelle(ligne.typePaiement),
              date(ligne.datePaiement),
              ligne.saisiParNom ?? '—',
            ]),
        ),
      };
    },
  },
  {
    id: 'versements-periode',
    domaine: 'Paiements',
    question:
      'Qui a payé sur une période, et comment (espèces, mobile money…) ?',
    motsCles: [
      'qui a payé',
      'liste des paiements',
      'versements',
      'payé hier',
      'payé en espèces',
      'mobile money',
      'momo',
      'chèque',
      'virement',
      'mode',
    ],
    droits: D.paiements,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'jour');
      // Rangés par mode, puis par date : « par mobile money » se lit d'un bloc.
      const tout = recettes(await versements(contexte, bornes));
      const lignes = tout
        .filter(estPaiement)
        .sort(
          (a, b) =>
            libelle(a.modePaiement).localeCompare(libelle(b.modePaiement)) ||
            a.datePaiement.getTime() - b.datePaiement.getTime(),
        );
      const total = somme(tout.map((ligne) => ligne.montant));
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'paiement')} pour ${montant(total)}.${phraseRetraits(tout)}`,
        liste: liste(
          ['Payé en', 'Payé par', 'Montant', 'Payé pour', 'Date', 'Reçu'],
          lignes.map((ligne) => [
            libelle(ligne.modePaiement),
            payeur(ligne),
            montant(ligne.montant),
            libelle(ligne.typePaiement),
            dateHeure(ligne.datePaiement),
            ligne.numeroRecu ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'versement-moyen',
    domaine: 'Paiements',
    question: 'Combien paie-t-on en moyenne à chaque fois ?',
    motsCles: [
      'moyen',
      'moyenne',
      'panier',
      'montant moyen',
      'typique',
      'versement',
      'type',
    ],
    droits: D.paiements,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'annee');
      const lignes = valides(await versements(contexte, bornes));
      const groupes = totauxPar(
        lignes,
        (ligne) => libelle(ligne.typePaiement),
        (ligne) => ligne.montant,
      );
      const total = somme(lignes.map((ligne) => ligne.montant));
      return {
        texte: `${quand}, un paiement est en moyenne de ${montant(lignes.length ? total / lignes.length : 0)} (${pluriel(lignes.length, 'paiement')}).`,
        liste: liste(
          ['Payé pour', 'Montant moyen', 'Paiements'],
          groupes.map(([type, montantType, nombre]) => [
            type,
            montant(montantType / nombre),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'comparaison-mois-precedent',
    domaine: 'Paiements',
    question:
      'Encaisse-t-on plus ou moins que le mois dernier à la même date ?',
    motsCles: [
      'comparaison',
      'mois dernier',
      'précédent',
      'évolution',
      'plus ou moins',
      'progression',
    ],
    droits: D.paiements,
    ecran: '/rapports?vue=activite',
    async repondre(contexte) {
      const jour = new Date(contexte.maintenant.getTime() + 60 * 60 * 1000);
      const annee = jour.getUTCFullYear();
      const mois = jour.getUTCMonth();
      const debutCourant = new Date(Date.UTC(annee, mois, 1) - 60 * 60 * 1000);
      const debutPrecedent = new Date(
        Date.UTC(annee, mois - 1, 1) - 60 * 60 * 1000,
      );
      const memeJourPrecedent = new Date(
        Math.min(
          Date.UTC(annee, mois - 1, jour.getUTCDate() + 1) - 60 * 60 * 1000,
          debutCourant.getTime(),
        ),
      );
      const [courant, precedent] = await Promise.all([
        versements(contexte, { gte: debutCourant, lt: contexte.maintenant }),
        versements(contexte, { gte: debutPrecedent, lt: memeJourPrecedent }),
      ]);
      const a = somme(courant.map((ligne) => ligne.montant));
      const b = somme(precedent.map((ligne) => ligne.montant));
      const ecart = a - b;
      return {
        texte: `Depuis le début du mois : ${montant(a)}, contre ${montant(b)} à la même date le mois dernier, soit ${ecart >= 0 ? 'une hausse' : 'une baisse'} de ${montant(Math.abs(ecart))}${b > 0 ? ` (${pourcent(Math.abs(ecart), b)})` : ''}.`,
        chiffres: [
          { libelle: 'Ce mois-ci', valeur: montant(a) },
          { libelle: 'Mois dernier, même date', valeur: montant(b) },
          { libelle: 'Écart', valeur: montant(ecart) },
        ],
      };
    },
  },
  {
    id: 'payeurs-distincts',
    domaine: 'Paiements',
    question: 'Combien d’étudiants différents ont payé quelque chose ?',
    motsCles: [
      'étudiants différents',
      'payeurs',
      'combien ont payé',
      'nombre de personnes',
    ],
    droits: D.paiements,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = valides(await versements(contexte, bornes));
      const payeurs = new Set(lignes.map(payeur));
      return {
        texte: `${quand}, ${pluriel(payeurs.size, 'personne différente a', 'personnes différentes ont')} payé, en ${pluriel(lignes.length, 'paiement')}.`,
      };
    },
  },
  {
    id: 'versements-repetes',
    domaine: 'Paiements',
    question: 'Quels étudiants ont payé plusieurs fois sur la période ?',
    motsCles: [
      'plusieurs fois',
      'plusieurs versements',
      'payé deux fois',
      'doublon',
      'répété',
    ],
    droits: D.paiements,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const groupes = totauxPar(
        valides(await versements(contexte, bornes)),
        payeur,
        (ligne) => ligne.montant,
      ).filter(([, , nombre]) => nombre > 1);
      return {
        texte: `${quand}, ${pluriel(groupes.length, 'personne a', 'personnes ont')} payé plusieurs fois.`,
        liste: liste(
          ['Payé par', 'Paiements', 'Total'],
          groupes
            .sort((a, b) => b[2] - a[2])
            .map(([qui, total, nombre]) => [qui, nb(nombre), montant(total)]),
        ),
      };
    },
  },
  {
    id: 'saisies-hors-ligne',
    domaine: 'Paiements',
    question: 'Quels paiements ont été notés sans internet, puis envoyés ?',
    motsCles: [
      'hors ligne',
      'hors connexion',
      'sans internet',
      'synchronisé',
      'en retard',
      'saisis',
      'tard',
    ],
    droits: D.paiements,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = (await versements(contexte, bornes)).filter(
        (ligne) =>
          ligne.typePaiement !== 'ANNULATION' &&
          ligne.enregistreLe.getTime() - ligne.datePaiement.getTime() >
            60 * 60 * 1000,
      );
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'paiement noté sans internet a été envoyé', 'paiements notés sans internet ont été envoyés')} plus d'une heure après.`,
        liste: liste(
          ['Noté le', 'Envoyé le', 'Payé par', 'Montant', 'Encaissé par'],
          lignes.map((ligne) => [
            dateHeure(ligne.datePaiement),
            dateHeure(ligne.enregistreLe),
            payeur(ligne),
            montant(ligne.montant),
            ligne.saisiParNom ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'remises-par-caissier',
    domaine: 'Paiements',
    question: 'Combien chaque caissier doit-il encore remettre ?',
    motsCles: [
      'remettre',
      'remise',
      'en attente',
      'caissier',
      'argent en main',
      'à verser',
    ],
    droits: D.remises,
    ecran: '/paiements?vue=caisse',
    async repondre({ prisma }) {
      const lignes = await prisma.paiement.findMany({
        where: {
          statutRemise: 'EN_ATTENTE',
          typePaiement: { in: [...ENCAISSEMENTS] },
          annulation: { is: null },
        },
        select: { montant: true, saisiParNom: true, datePaiement: true },
      });
      const groupes = totauxPar(
        lignes,
        (ligne) => ligne.saisiParNom,
        (ligne) => ligne.montant,
      );
      return {
        texte: `${montant(somme(lignes.map((ligne) => ligne.montant)))} restent à remettre aux finances, par ${pluriel(groupes.length, 'personne')}.`,
        liste: liste(
          ['Encaissé par', 'À remettre', 'Paiements', 'Depuis le'],
          groupes.map(([caissier, total, nombre]) => [
            caissier,
            montant(total),
            nb(nombre),
            date(
              lignes
                .filter(
                  (ligne) =>
                    (ligne.saisiParNom ?? 'Non renseigné') === caissier,
                )
                .reduce<Date | null>(
                  (plus, ligne) =>
                    !plus || ligne.datePaiement < plus
                      ? ligne.datePaiement
                      : plus,
                  null,
                ),
            ),
          ]),
        ),
      };
    },
  },
  {
    id: 'remises-validees-periode',
    domaine: 'Paiements',
    question: "Qui a confirmé l'argent remis par la caisse ?",
    motsCles: [
      'remise validée',
      'validation',
      'chargée des finances',
      'reçu l’argent',
      'remises',
      'validées',
    ],
    droits: D.remises,
    periode: true,
    ecran: '/paiements/validation',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.paiement.findMany({
        where: {
          statutRemise: 'VALIDE',
          ...(bornes ? { remiseTraiteeLe: bornes } : {}),
        },
        select: { montant: true, remiseTraiteeParNom: true },
      });
      const groupes = totauxPar(
        lignes,
        (ligne) => ligne.remiseTraiteeParNom,
        (ligne) => ligne.montant,
      );
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'paiement confirmé', 'paiements confirmés')} par les finances, pour ${montant(somme(lignes.map((ligne) => ligne.montant)))}.`,
        liste: liste(
          ['Confirmé par', 'Montant', 'Paiements'],
          groupes.map(([qui, total, nombre]) => [
            qui,
            montant(total),
            nb(nombre),
          ]),
        ),
      };
    },
  },
  {
    id: 'recus-emis',
    domaine: 'Paiements',
    question:
      'Combien de reçus a-t-on faits, et quels sont les derniers numéros ?',
    motsCles: ['reçu', 'reçus', 'numéro de reçu', 'quittance', 'RC', 'émis'],
    droits: D.paiements,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = await contexte.prisma.paiement.findMany({
        where: {
          numeroRecu: { not: null },
          ...(bornes ? { datePaiement: bornes } : {}),
        },
        select: {
          numeroRecu: true,
          montant: true,
          datePaiement: true,
          saisiParNom: true,
        },
        orderBy: { numeroRecu: 'desc' },
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'reçu fait', 'reçus faits')}.`,
        liste: liste(
          ['Reçu', 'Date', 'Montant', 'Encaissé par'],
          lignes
            .slice(0, 15)
            .map((ligne) => [
              ligne.numeroRecu ?? '—',
              date(ligne.datePaiement),
              montant(ligne.montant),
              ligne.saisiParNom ?? '—',
            ]),
        ),
      };
    },
  },
  {
    id: 'recu-retrouver',
    domaine: 'Paiements',
    question: 'À quoi correspond un numéro de reçu ?',
    motsCles: [
      'numéro de reçu',
      'retrouver un reçu',
      'RC-',
      'quittance',
      'vérifier un reçu',
    ],
    droits: D.paiements,
    parametre: { type: 'nom', libelle: 'Numéro du reçu' },
    ecran: '/paiements?vue=journal',
    async repondre({ prisma, parametre }): Promise<Reponse> {
      const cherche = parametre?.trim() ?? '';
      if (cherche.length < 3)
        return {
          texte: 'Indiquez le numéro du reçu (par exemple RC-2026-000012).',
        };
      const lignes = await prisma.paiement.findMany({
        where: { numeroRecu: { contains: cherche, mode: 'insensitive' } },
        include: {
          inscription: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
          demandeBourse: {
            select: { personne: { select: { nom: true, prenom: true } } },
          },
          annulation: { select: { id: true } },
        },
        take: 5,
      });
      if (!lignes.length) return aucunResultat(cherche);
      return {
        texte:
          lignes.length === 1
            ? `Le reçu ${lignes[0].numeroRecu} : ${montant(lignes[0].montant)}, ${libelle(lignes[0].typePaiement).toLowerCase()}, le ${date(lignes[0].datePaiement)}${lignes[0].annulation ? ' , paiement annulé ensuite' : ''}.`
            : `${pluriel(lignes.length, 'reçu correspond', 'reçus correspondent')}.`,
        liste: liste(
          ['Reçu', 'Payé par', 'Montant', 'Payé pour', 'Date', 'Encaissé par'],
          lignes.map((ligne) => [
            ligne.numeroRecu ?? '—',
            nom(ligne.inscription?.personne ?? ligne.demandeBourse?.personne),
            montant(ligne.montant),
            libelle(ligne.typePaiement),
            date(ligne.datePaiement),
            ligne.saisiParNom ?? '—',
          ]),
        ),
      };
    },
  },
  {
    id: 'paiements-etudiant-periode',
    domaine: 'Paiements',
    question: 'Quand un étudiant a-t-il fait son dernier paiement ?',
    motsCles: [
      'dernier paiement',
      'dernière fois',
      'quand a payé',
      'date de paiement',
    ],
    droits: D.paiements,
    parametre: { type: 'nom', libelle: "Nom ou matricule de l'étudiant" },
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      if (!contexte.parametre) return reponseSansNom;
      const personnes = await personnesTrouvees(contexte);
      if (!personnes?.length) return aucunResultat(contexte.parametre);
      if (personnes.length > 1) return plusieursResultats(personnes);
      const where: Prisma.PaiementWhereInput = {
        OR: [
          { inscription: { personneId: personnes[0].id } },
          { demandeBourse: { personneId: personnes[0].id } },
        ],
        typePaiement: { in: [...ENCAISSEMENTS] },
        annulation: { is: null },
      };
      const dernier = await contexte.prisma.paiement.findFirst({
        where,
        orderBy: { datePaiement: 'desc' },
      });
      return dernier
        ? {
            texte: `${nom(personnes[0])} a payé pour la dernière fois le ${date(dernier.datePaiement)} : ${montant(dernier.montant)} (${libelle(dernier.typePaiement).toLowerCase()}).`,
          }
        : { texte: `${nom(personnes[0])} n'a encore fait aucun paiement.` };
    },
  },
  {
    id: 'inscrits-sans-aucun-paiement',
    domaine: 'Paiements',
    question: "Quels étudiants n'ont encore rien payé cette année ?",
    motsCles: [
      'rien payé',
      'aucun paiement',
      'jamais payé',
      'zéro',
      'pas un franc',
      'inscrits',
    ],
    droits: D.paiements,
    ecran: '/academique/etudiants',
    async repondre(contexte) {
      const annee = await anneeScolaireCourante(contexte);
      if (!annee) return { texte: 'Aucune année scolaire en cours.' };
      const lignes = await contexte.prisma.inscription.findMany({
        where: {
          anneeScolaire: annee,
          statut: { not: 'ABANDONNEE' },
          paiements: {
            none: {
              typePaiement: { in: [...ENCAISSEMENTS] },
              annulation: { is: null },
            },
          },
        },
        include: {
          personne: { select: { nom: true, prenom: true, telephone: true } },
        },
        orderBy: [
          { personne: { nom: 'asc' } },
          { personne: { prenom: 'asc' } },
        ],
      });
      return {
        texte: `${pluriel(lignes.length, 'étudiant n’a', 'étudiants n’ont')} encore rien payé en ${annee}.`,
        liste: liste(
          ['Étudiant', 'Niveau', 'Filière', 'Téléphone', 'Inscrit le'],
          lignes.map((ligne) => [
            nom(ligne.personne),
            ligne.niveau,
            ligne.filiere,
            ligne.personne.telephone ?? '—',
            date(ligne.dateInscription),
          ]),
        ),
      };
    },
  },
  {
    id: 'versements-avant-ouverture',
    domaine: 'Paiements',
    question: 'Y a-t-il des paiements notés en dehors des heures de travail ?',
    motsCles: [
      'nuit',
      'week-end',
      'dimanche',
      'heures de travail',
      'anormal',
      'contrôle',
      'saisis',
    ],
    droits: D.remises,
    periode: true,
    ecran: '/paiements?vue=journal',
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const { heureArrivee, heureDepart } =
        (await contexte.prisma.parametresRH.findFirst()) ?? {
          heureArrivee: '08:00',
          heureDepart: '16:00',
        };
      const debut = minutesDe(heureArrivee) ?? 8 * 60;
      const fin = (minutesDe(heureDepart) ?? 16 * 60) + 120;
      const lignes = (await versements(contexte, bornes)).filter((ligne) => {
        if (ligne.typePaiement === 'ANNULATION') return false;
        const local = new Date(ligne.enregistreLe.getTime() + 60 * 60 * 1000);
        const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
        return local.getUTCDay() === 0 || minutes < debut - 60 || minutes > fin;
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'paiement noté', 'paiements notés')} le dimanche ou en dehors des heures de travail.`,
        liste: liste(
          ['Noté le', 'Payé par', 'Montant', 'Encaissé par'],
          lignes.map((ligne) => [
            dateHeure(ligne.enregistreLe),
            payeur(ligne),
            montant(ligne.montant),
            ligne.saisiParNom ?? '—',
          ]),
        ),
      };
    },
  },
];
