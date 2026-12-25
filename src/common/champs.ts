import { BadRequestException } from '@nestjs/common';

// Un renseignement qui manque se dit avec le mot écrit à l'écran, jamais avec
// le nom du champ.

const CHAMPS: Record<string, string> = {
  anneeScolaire: "l'année scolaire",
  categorie: 'la catégorie',
  commentaire: 'ce qui a été dit',
  contexte: 'pour qui',
  dateEcheance: 'la date limite',
  dateEntretien: "la date de l'entretien",
  dateNaissance: 'la date de naissance',
  dateProchaineRelance: 'la date du prochain appel',
  diplome: 'le diplôme',
  element: 'la pièce',
  elementId: 'le frais payé',
  elementSubstitutUtiliseId: 'la pièce donnée à la place',
  filiere: 'la filière',
  filiereSouhaitee: 'la filière demandée',
  fonction: 'le travail demandé',
  fraisInscription: "les frais d'inscription",
  libelle: 'le nom du mois',
  montantAttendu: 'le montant',
  niveau: 'le niveau',
  niveauApplicable: 'le niveau',
  niveauDemande: 'le niveau',
  nom: 'le nom',
  ordre: "l'ordre du mois",
  personneId: 'la personne',
  prenom: 'le prénom',
  statut: "où en est l'étudiant",
  statutPiece: 'reçue ou non',
  statutRelance: "où en est l'échange",
  tauxReduction: 'la réduction',
  theme: 'le sujet',
};

export const nomDuChamp = (champ: string): string => CHAMPS[champ] ?? champ;

/** « Le nom » au milieu d'une phrase : « À remplir : le nom ». */
export const minuscule = (texte: string): string =>
  texte.charAt(0).toLowerCase() + texte.slice(1);

export const aRemplir = (champ: string): BadRequestException =>
  new BadRequestException(`À remplir : ${minuscule(nomDuChamp(champ))}`);

export const aChoisir = (champ: string): BadRequestException =>
  new BadRequestException(
    `À choisir dans la liste : ${minuscule(nomDuChamp(champ))}`,
  );

export const dateFausse = (champ: string): BadRequestException =>
  new BadRequestException(
    `Cette date n'est pas bonne : ${minuscule(nomDuChamp(champ))}`,
  );
