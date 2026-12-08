import type { Prisma } from '../../../generated/prisma/client';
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
} from './aides';

// Caisse : encaissements d'une période citée librement, découpés de toutes les
// façons utiles (mode, type, caissier, filière, niveau, heure, jour…).

const ECRAN = { libelle: 'Paiements', chemin: '/paiements' };
const ECRAN_RAPPORTS = { libelle: 'Rapports', chemin: '/rapports' };

// Les versements d'une période : seuls les encaissements font entrer de l'argent.
async function versements(contexte: Contexte, bornes: Bornes | null) {
  return contexte.prisma.paiement.findMany({
    where: {
      typePaiement: { in: [...ENCAISSEMENTS] },
      ...(bornes ? { datePaiement: bornes } : {}),
    },
    select: {
      id: true,
      montant: true,
      typePaiement: true,
      modePaiement: true,
      saisiParNom: true,
      datePaiement: true,
      enregistreLe: true,
      numeroRecu: true,
      statutRemise: true,
      annulation: { select: { id: true } },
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
// Un versement neutralisé par une annulation ne compte pas.
const valides = (lignes: Versement[]) =>
  lignes.filter((ligne) => !ligne.annulation);

// Un encaissement découpé selon un critère, sur la période demandée.
function parCritere(
  id: string,
  question: string,
  motsCles: string[],
  colonne: string,
  cle: (versement: Versement) => string | null | undefined,
  defaut: 'jour' | 'semaine' | 'mois' | 'annee' = 'mois',
): Question {
  return {
    id,
    domaine: 'Caisse et paiements',
    question,
    motsCles,
    droits: D.paiements,
    periode: true,
    ecran: ECRAN,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, defaut);
      const lignes = valides(await versements(contexte, bornes));
      const total = somme(lignes.map((ligne) => ligne.montant));
      const groupes = totauxPar(lignes, cle, (ligne) => ligne.montant);
      return {
        texte: `${quand}, ${montant(total)} encaissés en ${pluriel(lignes.length, 'versement')}${groupes.length ? `, répartis en ${pluriel(groupes.length, colonne.toLowerCase())}` : ''}.`,
        liste: liste(
          [colonne, 'Montant', 'Versements', 'Part'],
          groupes.map(([libelleGroupe, montantGroupe, nombre]) => [
            libelleGroupe,
            montant(montantGroupe),
            nb(nombre),
            pourcent(montantGroupe, total),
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
    domaine: 'Caisse et paiements',
    question,
    motsCles,
    droits: D.paiements,
    periode: true,
    ecran: ECRAN,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = valides(await versements(contexte, bornes)).filter(
        (ligne) => ligne.typePaiement === type,
      );
      const total = somme(lignes.map((ligne) => ligne.montant));
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'versement')} de type « ${libelle(type)} » pour ${montant(total)}.`,
        chiffres: [
          { libelle: 'Total', valeur: montant(total) },
          { libelle: 'Versements', valeur: nb(lignes.length) },
          {
            libelle: 'Montant moyen',
            valeur: montant(
              moyenne(lignes.map((ligne) => Number(ligne.montant))) ?? 0,
            ),
          },
        ],
        liste: liste(
          ['Date', 'Payé par', 'Montant', 'Mode', 'Reçu'],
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
    domaine: 'Caisse et paiements',
    question,
    motsCles,
    droits: D.paiements,
    periode: true,
    ecran: ECRAN,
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
        texte: `${quand}, ${pluriel(lignes.length, `ligne « ${libelle(type).toLowerCase()} »`, `lignes « ${libelle(type).toLowerCase()} »`)}${type === 'REPORT' ? '' : `, pour ${montant(Math.abs(somme(lignes.map((ligne) => ligne.montant))))}`}.`,
        liste: liste(
          ['Date', 'Étudiant', 'Montant', 'Motif', 'Par'],
          lignes.map((ligne) => [
            date(ligne.datePaiement),
            nom(ligne.inscription?.personne),
            montant(ligne.montant),
            ligne.motif ?? '—',
            ligne.saisiParNom ?? '—',
          ]),
        ),
      };
    },
  };
}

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
    'Sur une période donnée, combien a-t-on encaissé par mode de paiement ?',
    [
      'mode',
      'espèces',
      'mobile money',
      'momo',
      'airtel',
      'virement',
      'chèque',
      'cash',
    ],
    'Mode',
    (ligne) => libelle(ligne.modePaiement),
  ),
  parCritere(
    'encaisse-par-type-periode',
    'Combien a-t-on encaissé sur une période, par type de paiement ?',
    ['type', 'encaissé', 'recette', 'entrées', 'période', 'semaine', 'mois'],
    'Type',
    (ligne) => libelle(ligne.typePaiement),
  ),
  parCritere(
    'encaisse-par-caissier-periode',
    'Combien chaque caissier a-t-il encaissé sur une période ?',
    ['caissier', 'caissière', 'agent', 'qui a encaissé', 'saisi par'],
    'Caissier',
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
        : 'Candidats boursiers (avant inscription)',
  ),
  parCritere(
    'encaisse-par-niveau',
    'Combien a-t-on encaissé par niveau (L1, L2…) ?',
    ['niveau', 'L1', 'L2', 'L3', 'première année', 'recette'],
    'Niveau',
    (ligne) => ligne.inscription?.niveau ?? 'Candidats boursiers',
  ),
  parCritere(
    'encaisse-bourse-directe',
    'Combien ont payé les boursiers et les inscrits en direct ?',
    ['boursiers', 'direct', 'directe', 'bourse', 'comparaison', 'recette'],
    'Mode d’inscription',
    (ligne) =>
      ligne.inscription
        ? ligne.inscription.viaBourse
          ? 'Boursiers'
          : 'Inscrits en direct'
        : 'Candidats boursiers (frais de dépôt)',
  ),
  parCritere(
    'encaisse-par-jour-periode',
    'Combien a-t-on encaissé chaque jour sur une période ?',
    ['jour par jour', 'chaque jour', 'quotidien', 'journalier', 'détail'],
    'Jour',
    (ligne) => date(ligne.datePaiement),
    'semaine',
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
    domaine: 'Caisse et paiements',
    question: 'À quelles heures la caisse reçoit-elle le plus de monde ?',
    motsCles: ['heure', 'affluence', 'pointe', 'monde', 'file', 'rush'],
    droits: D.paiements,
    periode: true,
    ecran: ECRAN,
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
          ? `${quand}, l'heure la plus chargée est ${pointe[0]} (${pluriel(pointe[2], 'versement')} sur ${nb(lignes.length)}).`
          : `${quand}, aucun versement.`,
        liste: liste(
          ['Tranche horaire', 'Versements', 'Part'],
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
    'Combien de frais de dépôt de bourse a-t-on encaissés ?',
    ['frais de dépôt', 'dépôt', 'dossier de bourse', 'candidature'],
  ),
  parType(
    'mensualites-encaissees',
    'MENSUALITE',
    'Combien de mensualités de scolarité a-t-on encaissées ?',
    ['mensualité', 'scolarité', 'mois', 'frais de scolarité', 'pension'],
  ),
  parType(
    'echeances-bourse-encaissees',
    'ECHEANCE_BOURSE',
    'Combien les boursiers ont-ils versé pour leurs échéances de bourse ?',
    ['échéance', 'bourse', 'boursier', 'tranche'],
  ),
  parType(
    'frais-annexes-encaisses',
    'FRAIS_ANNEXE',
    'Combien a-t-on encaissé pour les frais annexes (polo, badge…) ?',
    ['frais annexe', 'polo', 'badge', 'tenue', 'tee-shirt', 'sortie'],
  ),
  corrections(
    'annulations-periode',
    'ANNULATION',
    'Quels encaissements ont été annulés sur une période, et pourquoi ?',
    ['annulation', 'annulé', 'erreur de saisie', 'corrigé'],
  ),
  corrections(
    'remboursements-periode',
    'REMBOURSEMENT',
    'Quels remboursements a-t-on faits, et à qui ?',
    ['remboursement', 'rembourser', 'trop-perçu', 'rendu'],
  ),
  corrections(
    'reports-periode',
    'REPORT',
    'Quels trop-perçus ont été reportés sur une autre obligation ?',
    ['report', 'reporté', 'trop-perçu', 'déplacé'],
  ),
  {
    id: 'plus-gros-versements',
    domaine: 'Caisse et paiements',
    question: 'Quels sont les plus gros versements reçus ?',
    motsCles: [
      'plus gros',
      'plus grand',
      'montant élevé',
      'gros paiement',
      'top',
    ],
    droits: D.paiements,
    periode: true,
    ecran: ECRAN,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = valides(await versements(contexte, bornes)).sort(
        (a, b) => Number(b.montant) - Number(a.montant),
      );
      return {
        texte: `${quand}, les ${nb(Math.min(15, lignes.length))} plus gros versements sur ${nb(lignes.length)}.`,
        liste: liste(
          ['Montant', 'Payé par', 'Type', 'Date', 'Caissier'],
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
    domaine: 'Caisse et paiements',
    question:
      'Qui a payé sur une période, et par quel mode (espèces, mobile money, chèque, virement) ?',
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
    ],
    droits: D.paiements,
    periode: true,
    ecran: ECRAN,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'jour');
      // Rangés par mode, puis par date : « par mobile money » se lit d'un bloc.
      const lignes = valides(await versements(contexte, bornes)).sort(
        (a, b) =>
          libelle(a.modePaiement).localeCompare(libelle(b.modePaiement)) ||
          a.datePaiement.getTime() - b.datePaiement.getTime(),
      );
      const total = somme(lignes.map((ligne) => ligne.montant));
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'versement')} pour ${montant(total)}.`,
        liste: liste(
          ['Mode', 'Payé par', 'Montant', 'Type', 'Date', 'Reçu'],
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
    domaine: 'Caisse et paiements',
    question: 'Quel est le montant moyen d’un versement, par type ?',
    motsCles: ['moyen', 'moyenne', 'panier', 'montant moyen', 'typique'],
    droits: D.paiements,
    periode: true,
    ecran: ECRAN,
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
        texte: `${quand}, un versement vaut en moyenne ${montant(lignes.length ? total / lignes.length : 0)} (${pluriel(lignes.length, 'versement')}).`,
        liste: liste(
          ['Type', 'Montant moyen', 'Versements'],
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
    domaine: 'Caisse et paiements',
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
    ecran: ECRAN_RAPPORTS,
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
      const a = somme(valides(courant).map((ligne) => ligne.montant));
      const b = somme(valides(precedent).map((ligne) => ligne.montant));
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
    domaine: 'Caisse et paiements',
    question: 'Combien d’étudiants différents ont payé quelque chose ?',
    motsCles: [
      'étudiants différents',
      'payeurs',
      'combien ont payé',
      'nombre de personnes',
    ],
    droits: D.paiements,
    periode: true,
    ecran: ECRAN,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = valides(await versements(contexte, bornes));
      const payeurs = new Set(lignes.map(payeur));
      return {
        texte: `${quand}, ${pluriel(payeurs.size, 'personne différente a', 'personnes différentes ont')} payé, en ${pluriel(lignes.length, 'versement')}.`,
      };
    },
  },
  {
    id: 'versements-repetes',
    domaine: 'Caisse et paiements',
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
    ecran: ECRAN,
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
          ['Payé par', 'Versements', 'Total'],
          groupes
            .sort((a, b) => b[2] - a[2])
            .map(([qui, total, nombre]) => [qui, nb(nombre), montant(total)]),
        ),
      };
    },
  },
  {
    id: 'saisies-hors-ligne',
    domaine: 'Caisse et paiements',
    question:
      'Quels paiements ont été saisis hors connexion puis envoyés plus tard ?',
    motsCles: [
      'hors ligne',
      'hors connexion',
      'sans internet',
      'synchronisé',
      'en retard',
    ],
    droits: D.paiements,
    periode: true,
    ecran: ECRAN,
    async repondre(contexte) {
      const { bornes, quand } = await periodeDe(contexte, 'mois');
      const lignes = (await versements(contexte, bornes)).filter(
        (ligne) =>
          ligne.enregistreLe.getTime() - ligne.datePaiement.getTime() >
          60 * 60 * 1000,
      );
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'versement est arrivé', 'versements sont arrivés')} au serveur plus d'une heure après leur saisie.`,
        liste: liste(
          [
            'Saisi le',
            'Reçu par le serveur',
            'Payé par',
            'Montant',
            'Caissier',
          ],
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
    domaine: 'Caisse et paiements',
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
    ecran: {
      libelle: 'Validation des remises',
      chemin: '/paiements/validation',
    },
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
        texte: `${montant(somme(lignes.map((ligne) => ligne.montant)))} attendent d'être remis, chez ${pluriel(groupes.length, 'caissier')}.`,
        liste: liste(
          ['Caissier', 'À remettre', 'Versements', 'Plus ancien'],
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
    domaine: 'Caisse et paiements',
    question: 'Combien de remises d’argent ont été validées, et par qui ?',
    motsCles: [
      'remise validée',
      'validation',
      'chargée des finances',
      'reçu l’argent',
    ],
    droits: D.remises,
    periode: true,
    ecran: {
      libelle: 'Validation des remises',
      chemin: '/paiements/validation',
    },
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
        texte: `${quand}, ${pluriel(lignes.length, 'encaissement validé', 'encaissements validés')} à la remise, pour ${montant(somme(lignes.map((ligne) => ligne.montant)))}.`,
        liste: liste(
          ['Validé par', 'Montant', 'Encaissements'],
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
    domaine: 'Caisse et paiements',
    question:
      'Combien de reçus ont été émis, et quels sont les derniers numéros ?',
    motsCles: ['reçu', 'reçus', 'numéro de reçu', 'quittance', 'RC'],
    droits: D.paiements,
    periode: true,
    ecran: ECRAN,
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
        texte: `${quand}, ${pluriel(lignes.length, 'reçu émis', 'reçus émis')}.`,
        liste: liste(
          ['Reçu', 'Date', 'Montant', 'Caissier'],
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
    domaine: 'Caisse et paiements',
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
    ecran: ECRAN,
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
            ? `Le reçu ${lignes[0].numeroRecu} : ${montant(lignes[0].montant)}, ${libelle(lignes[0].typePaiement).toLowerCase()}, le ${date(lignes[0].datePaiement)}${lignes[0].annulation ? ' — ce versement a été annulé' : ''}.`
            : `${pluriel(lignes.length, 'reçu correspond', 'reçus correspondent')}.`,
        liste: liste(
          ['Reçu', 'Payé par', 'Montant', 'Type', 'Date', 'Caissier'],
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
    domaine: 'Caisse et paiements',
    question: 'Quand un étudiant a-t-il fait son dernier paiement ?',
    motsCles: [
      'dernier paiement',
      'dernière fois',
      'quand a payé',
      'date de paiement',
    ],
    droits: D.paiements,
    parametre: { type: 'nom', libelle: "Nom ou matricule de l'étudiant" },
    ecran: ECRAN,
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
        : { texte: `${nom(personnes[0])} n'a encore fait aucun versement.` };
    },
  },
  {
    id: 'inscrits-sans-aucun-paiement',
    domaine: 'Caisse et paiements',
    question: 'Quels inscrits de cette année n’ont encore rien payé du tout ?',
    motsCles: [
      'rien payé',
      'aucun paiement',
      'jamais payé',
      'zéro',
      'pas un franc',
    ],
    droits: D.paiements,
    ecran: { libelle: 'Inscriptions', chemin: '/inscriptions' },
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
        orderBy: { personne: { nom: 'asc' } },
      });
      return {
        texte: `${pluriel(lignes.length, 'inscrit n’a', 'inscrits n’ont')} encore rien payé en ${annee}.`,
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
    domaine: 'Caisse et paiements',
    question: 'Y a-t-il des paiements saisis en dehors des heures de travail ?',
    motsCles: [
      'nuit',
      'week-end',
      'dimanche',
      'heures de travail',
      'anormal',
      'contrôle',
    ],
    droits: D.remises,
    periode: true,
    ecran: ECRAN,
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
        const local = new Date(ligne.enregistreLe.getTime() + 60 * 60 * 1000);
        const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
        return local.getUTCDay() === 0 || minutes < debut - 60 || minutes > fin;
      });
      return {
        texte: `${quand}, ${pluriel(lignes.length, 'versement saisi', 'versements saisis')} le dimanche ou en dehors des heures de travail (avec une marge).`,
        liste: liste(
          ['Saisi le', 'Payé par', 'Montant', 'Caissier'],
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
