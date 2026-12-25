import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Acteur, peut } from '../common/acteur';
import { isUniqueConstraintViolation } from '../common/prisma-errors';
import {
  pageRangee,
  parRessemblance,
  rechercheSouple,
} from '../common/recherche';
import {
  choix,
  dateOptionnelle,
  estDansLeFutur,
  meta,
  minutes,
  pagination,
  parseDate,
  parseEntier,
  parseHeure,
  parseNombre,
  texteOptionnel,
  texteRequis,
} from '../common/saisie';
import { PrismaService } from '../prisma/prisma.service';
import {
  CATEGORIES_EMPLOYE,
  congesAcquis,
  joursDeConge,
  MODES_PAIEMENT,
  PERIODICITES_PAIE,
  tauxHoraireDuTarif,
  TYPES_CONGE,
  TYPES_CONTRAT,
} from './rh.rules';

const PARAMETRES_ID = 'rh';
const JOUR_MS = 24 * 60 * 60 * 1000;
type Body = Record<string, unknown>;

@Injectable()
export class RhService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------- Paramètres ----------

  parametres() {
    return this.prisma.parametresRH.upsert({
      where: { id: PARAMETRES_ID },
      create: { id: PARAMETRES_ID },
      update: {},
    });
  }

  async updateParametres(body: Body) {
    await this.parametres();
    const data: Record<string, unknown> = {};
    if (body.joursCongeAnnuel !== undefined)
      data.joursCongeAnnuel = parseEntier(
        body.joursCongeAnnuel,
        'Les jours de congé annuel',
        0,
        60,
      );
    if (body.joursOuvresMois !== undefined)
      data.joursOuvresMois = parseEntier(
        body.joursOuvresMois,
        'Les jours ouvrés du mois',
        20,
        31,
      );
    if (body.heureArrivee !== undefined)
      data.heureArrivee = parseHeure(body.heureArrivee, "L'heure d'arrivée");
    if (body.heureDepart !== undefined)
      data.heureDepart = parseHeure(body.heureDepart, "L'heure de départ");
    if (body.toleranceRetard !== undefined)
      data.toleranceRetard = parseEntier(
        body.toleranceRetard,
        'La tolérance de retard',
        0,
        120,
      );
    if (
      typeof data.heureArrivee === 'string' &&
      typeof data.heureDepart === 'string' &&
      minutes(data.heureDepart) <= minutes(data.heureArrivee)
    )
      throw new BadRequestException(
        "L'heure de départ doit être après l'heure d'arrivée",
      );
    if (body.categoriePaieId !== undefined) {
      const id =
        typeof body.categoriePaieId === 'string' && body.categoriePaieId
          ? body.categoriePaieId
          : null;
      if (
        id &&
        !(await this.prisma.categorieDepense.findUnique({ where: { id } }))
      )
        throw new BadRequestException(
          "Cette catégorie de dépense n'existe plus",
        );
      data.categoriePaieId = id;
    }
    return this.prisma.parametresRH.update({
      where: { id: PARAMETRES_ID },
      data,
    });
  }

  // ---------- Employés ----------

  private employeData(body: Body, creation: boolean) {
    const data: Record<string, unknown> = {};
    const texte = (cle: string, libelle: string, min: number, max: number) => {
      if (creation || body[cle] !== undefined)
        data[cle] = texteRequis(body[cle], libelle, min, max);
    };
    const optionnel = (cle: string, max: number) => {
      if (body[cle] !== undefined) data[cle] = texteOptionnel(body[cle], max);
    };
    texte('nom', 'Le nom', 1, 120);
    texte('prenom', 'Le prénom', 1, 120);
    texte('fonction', 'La fonction', 2, 160);
    if (creation || body.categorie !== undefined)
      data.categorie = choix(
        body.categorie,
        CATEGORIES_EMPLOYE,
        'La catégorie',
      );
    if (creation || body.dateEmbauche !== undefined) {
      const dateEmbauche = parseDate(body.dateEmbauche, "La date d'embauche");
      if (estDansLeFutur(new Date(dateEmbauche.getTime() - 90 * JOUR_MS)))
        throw new BadRequestException(
          "Vérifiez la date d'embauche : elle est trop loin",
        );
      data.dateEmbauche = dateEmbauche;
    }
    if (body.sexe !== undefined)
      data.sexe = body.sexe ? choix(body.sexe, ['M', 'F'], 'Le sexe') : null;
    if (body.dateNaissance !== undefined)
      data.dateNaissance = dateOptionnelle(
        body.dateNaissance,
        'La date de naissance',
      );
    if (body.modePaiement !== undefined)
      data.modePaiement = choix(
        body.modePaiement,
        MODES_PAIEMENT,
        'Le mode de paiement',
      );
    optionnel('telephone', 40);
    optionnel('email', 160);
    optionnel('adresse', 300);
    optionnel('service', 120);
    optionnel('numeroCnss', 60);
    optionnel('coordonneesPaiement', 160);
    return data;
  }

  private async matricule(
    transaction: Parameters<Parameters<PrismaService['$transaction']>[0]>[0],
  ) {
    const sequence = await transaction.sequenceNumero.upsert({
      where: { cle: 'EMP' },
      create: { cle: 'EMP', valeur: 1 },
      update: { valeur: { increment: 1 } },
    });
    return `EMP-${String(sequence.valeur).padStart(4, '0')}`;
  }

  async createEmploye(body: Body, acteur: Acteur) {
    const data = this.employeData(body, true);
    // Le contrat rempli dans la même fenêtre : la fiche et lui s'enregistrent
    // ensemble, ou rien ne s'enregistre.
    const contrat =
      body.contrat && typeof body.contrat === 'object'
        ? this.contratData(body.contrat as Body, data.dateEmbauche as Date)
        : null;
    const candidatureId =
      typeof body.candidatureId === 'string' && body.candidatureId
        ? body.candidatureId
        : null;
    if (candidatureId) {
      // Un dossier de recrutement n'aboutit à une embauche que s'il a été retenu.
      const candidature = await this.prisma.candidaturePersonnel.findUnique({
        where: { id: candidatureId },
      });
      if (!candidature)
        throw new NotFoundException("Cette candidature n'existe plus");
      if (candidature.statut !== 'RETENU')
        throw new ConflictException(
          "Cette personne n'a pas encore été retenue : prenez d'abord la décision dans sa candidature",
        );
    }
    try {
      return await this.prisma.$transaction(async (transaction) => {
        const employe = await transaction.employe.create({
          data: {
            ...(data as {
              nom: string;
              prenom: string;
              fonction: string;
              categorie: string;
              dateEmbauche: Date;
            }),
            candidatureId,
            matricule: await this.matricule(transaction),
          },
        });
        if (contrat)
          await transaction.contrat.create({
            data: { ...contrat, employeId: employe.id, creeParNom: acteur.nom },
          });
        return employe;
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException(
          'Cette personne a déjà été embauchée à partir de cette candidature',
        );
      throw error;
    }
  }

  async updateEmploye(id: string, body: Body) {
    await this.exiger(id);
    const data = this.employeData(body, false);
    if (body.utilisateurId !== undefined) {
      const utilisateurId =
        typeof body.utilisateurId === 'string' && body.utilisateurId
          ? body.utilisateurId
          : null;
      if (
        utilisateurId &&
        !(await this.prisma.utilisateur.findUnique({
          where: { id: utilisateurId },
        }))
      )
        throw new BadRequestException("Ce compte n'existe plus");
      data.utilisateurId = utilisateurId;
    }
    try {
      await this.prisma.employe.update({ where: { id }, data });
      // La fiche complète (contrats, congés, absences…), comme les autres actions :
      // l'écran la réaffiche telle quelle après l'enregistrement.
      return await this.employe(id);
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException(
          'Ce compte sert déjà à un autre employé : choisissez-en un autre',
        );
      throw error;
    }
  }

  private async exiger(id: string) {
    const employe = await this.prisma.employe.findUnique({ where: { id } });
    if (!employe)
      throw new NotFoundException(
        "Cette personne n'est plus dans la liste du personnel",
      );
    return employe;
  }

  async employes(
    query: {
      q?: string;
      categorie?: string;
      statut?: string;
      page?: string;
      limit?: string;
    },
    acteur: Acteur,
  ) {
    const { page, limit, skip } = pagination(query, 50);
    const q = query.q?.trim();
    // Les salaires ne se montrent qu'à ceux qui tiennent le personnel ou la paie ;
    // la scolarité lit cette liste pour choisir un professeur.
    const voitLaPaye = peut(acteur, 'view:hr') || peut(acteur, 'view:payroll');
    const maintenant = new Date();
    // Le nom, le matricule, le téléphone, le travail ou le service, même mal écrits.
    const trouves = q
      ? rechercheSouple(
          (
            await this.prisma.employe.findMany({
              select: {
                id: true,
                nom: true,
                prenom: true,
                matricule: true,
                telephone: true,
                fonction: true,
                service: true,
              },
              orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
            })
          ).map((item) => ({
            id: item.id,
            textes: [
              `${item.prenom} ${item.nom}`,
              item.matricule,
              item.telephone,
              item.fonction,
              item.service,
            ],
          })),
          q,
          { voisins: true },
        )
      : null;
    const where = {
      ...(query.categorie === 'ENSEIGNANT'
        ? { categorie: { startsWith: 'ENSEIGNANT' } }
        : query.categorie
          ? { categorie: query.categorie }
          : {}),
      ...(query.statut ? { statut: query.statut } : {}),
      ...(trouves ? { id: { in: trouves } } : {}),
    };
    const choisis =
      trouves &&
      pageRangee(
        await this.prisma.employe.findMany({ where, select: { id: true } }),
        trouves,
        skip,
        limit,
      );
    const [total, data] = await Promise.all([
      this.prisma.employe.count({ where }),
      this.prisma.employe.findMany({
        where: choisis ? { id: { in: choisis } } : where,
        include: voitLaPaye
          ? {
              contrats: { where: { statut: 'ACTIF' }, take: 1 },
              // Ce que la liste signale : une demande à décider, un congé en cours.
              conges: {
                where: {
                  OR: [
                    { statut: 'DEMANDE' },
                    {
                      statut: 'APPROUVE',
                      dateDebut: { lte: maintenant },
                      dateFin: { gte: maintenant },
                    },
                  ],
                },
                select: { id: true, statut: true, type: true, dateFin: true },
              },
            }
          : undefined,
        orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
        ...(choisis ? {} : { skip, take: limit }),
      }),
    ]);
    return {
      data: choisis ? parRessemblance(data, choisis, ({ id }) => id) : data,
      meta: meta(page, limit, total),
    };
  }

  async employe(id: string) {
    const employe = await this.prisma.employe.findUnique({
      where: { id },
      include: {
        contrats: { orderBy: { dateDebut: 'desc' } },
        conges: { orderBy: { dateDebut: 'desc' }, take: 50 },
        absences: { orderBy: { date: 'desc' }, take: 50 },
        rubriques: { include: { rubrique: true } },
        // Trois ans d'historique, du plus récent au plus ancien.
        bulletins: {
          include: { periode: true },
          orderBy: [
            { periode: { annee: 'desc' } },
            { periode: { mois: 'desc' } },
          ],
          take: 36,
        },
        cours: {
          where: {
            classe: { anneeAcademique: { statut: { not: 'CLOTUREE' } } },
          },
          include: {
            matiere: true,
            classe: { include: { filiere: true } },
            // Créneaux hebdomadaires : base de l'estimation du salaire mensuel.
            creneaux: { select: { heureDebut: true, heureFin: true } },
          },
        },
      },
    });
    if (!employe)
      throw new NotFoundException(
        "Cette personne n'est plus dans la liste du personnel",
      );
    const utilisateur = employe.utilisateurId
      ? await this.prisma.utilisateur.findUnique({
          where: { id: employe.utilisateurId },
          select: { id: true, nom: true, prenom: true, email: true },
        })
      : null;
    return {
      ...employe,
      utilisateur,
      soldeConges: await this.soldeConges(employe),
    };
  }

  // Départ de l'école : le contrat en cours se termine et la personne n'est plus payée ensuite.
  async sortie(id: string, body: Body) {
    const employe = await this.exiger(id);
    if (employe.statut === 'SORTI')
      throw new ConflictException("Cette personne a déjà quitté l'école");
    const dateSortie = parseDate(body.dateSortie, 'La date de départ');
    if (dateSortie < employe.dateEmbauche)
      throw new BadRequestException(
        "La date de départ est avant la date d'embauche",
      );
    const motifSortie = texteRequis(body.motif, 'La raison du départ', 5, 300);
    await this.prisma.$transaction([
      this.prisma.contrat.updateMany({
        where: { employeId: id, statut: 'ACTIF' },
        data: { statut: 'TERMINE', dateFin: dateSortie, motifFin: motifSortie },
      }),
      this.prisma.employe.update({
        where: { id },
        data: { statut: 'SORTI', dateSortie, motifSortie },
      }),
    ]);
    return this.employe(id);
  }

  async reintegrer(id: string) {
    const employe = await this.exiger(id);
    if (employe.statut !== 'SORTI')
      throw new ConflictException("Cette personne n'a pas quitté l'école");
    await this.prisma.employe.update({
      where: { id },
      data: { statut: 'ACTIF', dateSortie: null, motifSortie: null },
    });
    return this.employe(id);
  }

  // ---------- Contrats ----------

  // Ce que dit un contrat, vérifié avant de l'écrire.
  private contratData(body: Body, dateEmbauche: Date) {
    const type = choix(body.type, TYPES_CONTRAT, 'Le type de contrat');
    const dateDebut = parseDate(body.dateDebut, 'La date de début');
    const dateFin = dateOptionnelle(body.dateFin, 'La date de fin');
    if (dateDebut < dateEmbauche)
      throw new BadRequestException(
        "Le contrat ne peut pas commencer avant la date d'embauche",
      );
    if (['CDD', 'STAGE'].includes(type) && !dateFin)
      throw new BadRequestException(
        type === 'STAGE'
          ? 'Mettez la date de fin du stage'
          : 'Mettez la date de fin du contrat',
      );
    if (dateFin && dateFin <= dateDebut)
      throw new BadRequestException(
        'La date de fin doit être après la date de début',
      );
    const salaireBase = parseNombre(body.salaireBase || 0, 'Le salaire');
    // Tarif négocié « tel montant pour telle durée » ; à défaut, un taux horaire.
    const tarifMinutes = parseEntier(
      body.tarifMinutes || 60,
      'La durée du tarif',
      15,
      480,
    );
    const tarifMontant = parseNombre(
      body.tarifMontant || body.tauxHoraire || 0,
      "Le prix de l'heure de cours",
    );
    const tauxHoraire = tauxHoraireDuTarif(tarifMontant, tarifMinutes);
    const periodicitePaie = choix(
      body.periodicitePaie ?? 'MENSUEL',
      PERIODICITES_PAIE,
      'Le rythme de paiement',
    );
    if (type === 'VACATION' && tauxHoraire <= 0)
      throw new BadRequestException(
        "Écrivez combien l'école paie, et pour combien de temps de cours",
      );
    if (type !== 'VACATION' && type !== 'STAGE' && salaireBase <= 0)
      throw new BadRequestException('Écrivez le salaire du mois');
    return {
      type,
      dateDebut,
      dateFin,
      salaireBase,
      tauxHoraire,
      tarifMontant,
      tarifMinutes,
      periodicitePaie,
    };
  }

  async createContrat(
    employeId: string,
    body: Body,
    acteur: Acteur,
    motifFinPrecedent = 'Remplacé par un nouveau contrat',
  ) {
    const employe = await this.exiger(employeId);
    if (employe.statut === 'SORTI')
      throw new ConflictException(
        "Cette personne a quitté l'école : notez d'abord son retour, puis faites son contrat",
      );
    const contrat = this.contratData(body, employe.dateEmbauche);
    await this.prisma.$transaction(async (transaction) => {
      // Un seul contrat actif : le nouveau met fin au précédent la veille.
      const precedent = await transaction.contrat.findFirst({
        where: { employeId, statut: 'ACTIF' },
      });
      if (precedent) {
        if (contrat.dateDebut <= precedent.dateDebut)
          throw new ConflictException(
            `Le nouveau contrat doit commencer après le ${precedent.dateDebut.toLocaleDateString('fr-FR', { timeZone: 'UTC' })}, début du contrat en cours`,
          );
        await transaction.contrat.update({
          where: { id: precedent.id },
          data: {
            statut: 'TERMINE',
            dateFin: new Date(contrat.dateDebut.getTime() - JOUR_MS),
            motifFin: motifFinPrecedent,
          },
        });
      }
      await transaction.contrat.create({
        data: { ...contrat, employeId, creeParNom: acteur.nom },
      });
    });
    return this.employe(employeId);
  }

  // Augmentation (ou révision) : un avenant reprend le contrat en cours avec la
  // nouvelle rémunération à la date d'effet ; l'ancien reste dans l'historique.
  async augmenter(id: string, body: Body, acteur: Acteur) {
    const contrat = await this.prisma.contrat.findUnique({ where: { id } });
    if (!contrat) throw new NotFoundException("Ce contrat n'existe plus");
    if (contrat.statut !== 'ACTIF')
      throw new ConflictException('Ce contrat est terminé');
    const motif = texteRequis(body.motif, 'La raison du changement', 5, 200);
    const salaireBase =
      body.salaireBase === undefined || body.salaireBase === ''
        ? Number(contrat.salaireBase)
        : parseNombre(body.salaireBase, 'Le nouveau salaire');
    const tarifMontant =
      body.tarifMontant === undefined || body.tarifMontant === ''
        ? Number(contrat.tarifMontant)
        : parseNombre(body.tarifMontant, 'Le nouveau prix');
    const tarifMinutes =
      body.tarifMinutes === undefined || body.tarifMinutes === ''
        ? contrat.tarifMinutes
        : parseEntier(body.tarifMinutes, 'La durée du tarif', 15, 480);
    if (
      salaireBase === Number(contrat.salaireBase) &&
      tauxHoraireDuTarif(tarifMontant, tarifMinutes) ===
        Number(contrat.tauxHoraire)
    )
      throw new BadRequestException(
        "C'est déjà ce que gagne cette personne : changez le montant",
      );
    return this.createContrat(
      contrat.employeId,
      {
        type: contrat.type,
        dateDebut: body.dateEffet,
        dateFin: contrat.dateFin?.toISOString() ?? null,
        salaireBase,
        tarifMontant,
        tarifMinutes,
        periodicitePaie: contrat.periodicitePaie,
      },
      acteur,
      `Révision de la rémunération : ${motif}`,
    );
  }

  async terminerContrat(id: string, body: Body) {
    const contrat = await this.prisma.contrat.findUnique({ where: { id } });
    if (!contrat) throw new NotFoundException("Ce contrat n'existe plus");
    if (contrat.statut !== 'ACTIF')
      throw new ConflictException('Ce contrat est déjà terminé');
    const dateFin = parseDate(body.dateFin, 'La date de fin');
    if (dateFin < contrat.dateDebut)
      throw new BadRequestException(
        'La date de fin est avant le début du contrat',
      );
    await this.prisma.contrat.update({
      where: { id },
      data: {
        statut: 'TERMINE',
        dateFin,
        motifFin: texteRequis(
          body.motif,
          'La raison de la fin du contrat',
          5,
          300,
        ),
      },
    });
    return this.employe(contrat.employeId);
  }

  // ---------- Congés ----------

  private async soldeConges(employe: { id: string; dateEmbauche: Date }) {
    const parametres = await this.parametres();
    const maintenant = new Date();
    const debutAnnee = new Date(Date.UTC(maintenant.getUTCFullYear(), 0, 1));
    const conges = await this.prisma.conge.findMany({
      where: {
        employeId: employe.id,
        type: 'ANNUEL',
        statut: { in: ['DEMANDE', 'APPROUVE'] },
        dateDebut: { gte: debutAnnee },
      },
      select: { jours: true, statut: true },
    });
    const somme = (statut: string) =>
      conges
        .filter((conge) => conge.statut === statut)
        .reduce((total, conge) => total + conge.jours, 0);
    const acquis = congesAcquis(
      employe.dateEmbauche,
      maintenant,
      parametres.joursCongeAnnuel,
    );
    return {
      acquis,
      pris: somme('APPROUVE'),
      enAttente: somme('DEMANDE'),
      disponible: acquis - somme('APPROUVE') - somme('DEMANDE'),
    };
  }

  async demanderConge(employeId: string, body: Body, acteur: Acteur) {
    const employe = await this.exiger(employeId);
    if (employe.statut !== 'ACTIF')
      throw new ConflictException("Cette personne ne travaille plus à l'école");
    const type = choix(body.type, TYPES_CONGE, 'Le type de congé');
    const dateDebut = parseDate(body.dateDebut, 'La date de début');
    const dateFin = parseDate(body.dateFin, 'La date de fin');
    if (dateFin < dateDebut)
      throw new BadRequestException(
        'Le dernier jour du congé est avant le premier',
      );
    const jours = joursDeConge(dateDebut, dateFin);
    if (jours === 0)
      throw new BadRequestException(
        "Il n'y a aucun jour de travail entre ces deux dates",
      );
    const chevauchement = await this.prisma.conge.findFirst({
      where: {
        employeId,
        statut: { in: ['DEMANDE', 'APPROUVE'] },
        dateDebut: { lte: dateFin },
        dateFin: { gte: dateDebut },
      },
    });
    if (chevauchement)
      throw new ConflictException(
        `Cette personne a déjà un congé du ${chevauchement.dateDebut.toLocaleDateString('fr-FR', { timeZone: 'UTC' })} au ${chevauchement.dateFin.toLocaleDateString('fr-FR', { timeZone: 'UTC' })}`,
      );
    if (type === 'ANNUEL') {
      const solde = await this.soldeConges(employe);
      if (jours > solde.disponible)
        throw new ConflictException(
          `Il lui reste ${Math.max(0, solde.disponible)} ${solde.disponible > 1 ? 'jours' : 'jour'} de congé et la demande en compte ${jours}. Raccourcissez-la, ou choisissez « Sans salaire » pour les autres jours.`,
        );
    }
    await this.prisma.conge.create({
      data: {
        employeId,
        type,
        dateDebut,
        dateFin,
        jours,
        motif:
          type === 'ANNUEL'
            ? texteOptionnel(body.motif, 300)
            : texteRequis(body.motif, 'La raison du congé', 3, 300),
        demandeParId: acteur.id,
        demandeParNom: acteur.nom,
      },
    });
    return this.employe(employeId);
  }

  async deciderConge(id: string, body: Body, acteur: Acteur) {
    const conge = await this.prisma.conge.findUnique({
      where: { id },
      include: { employe: true },
    });
    if (!conge) throw new NotFoundException("Ce congé n'existe plus");
    if (conge.statut !== 'DEMANDE')
      throw new ConflictException('Ce congé a déjà reçu une décision');
    // Personne ne s'accorde son propre congé.
    if (conge.employe.utilisateurId === acteur.id)
      throw new ForbiddenException(
        "C'est votre propre congé : une autre personne doit l'accepter ou le refuser",
      );
    const approuve = body.approuve === true;
    await this.prisma.conge.update({
      where: { id },
      data: {
        statut: approuve ? 'APPROUVE' : 'REFUSE',
        decideParId: acteur.id,
        decideParNom: acteur.nom,
        dateDecision: new Date(),
        commentaireDecision: approuve
          ? texteOptionnel(body.commentaire, 300)
          : texteRequis(body.commentaire, 'La raison du refus', 5, 300),
      },
    });
    return this.employe(conge.employeId);
  }

  async annulerConge(id: string, acteur: Acteur) {
    const conge = await this.prisma.conge.findUnique({ where: { id } });
    if (!conge) throw new NotFoundException("Ce congé n'existe plus");
    if (!['DEMANDE', 'APPROUVE'].includes(conge.statut))
      throw new ConflictException('Ce congé ne peut plus être annulé');
    if (conge.type === 'SANS_SOLDE' && conge.statut === 'APPROUVE')
      await this.refuserSiPaieValidee(conge.employeId, conge.dateDebut);
    await this.prisma.conge.update({
      where: { id },
      data: {
        statut: 'ANNULE',
        decideParId: acteur.id,
        decideParNom: acteur.nom,
        dateDecision: new Date(),
      },
    });
    return this.employe(conge.employeId);
  }

  congesEnAttente() {
    return this.prisma.conge.findMany({
      where: { statut: 'DEMANDE' },
      include: { employe: true },
      orderBy: { dateDemande: 'asc' },
    });
  }

  // ---------- Absences ----------

  // Les absences d'un mois dont la paie est validée ont déjà servi au calcul.
  private async refuserSiPaieValidee(employeId: string, date: Date) {
    const periode = await this.prisma.periodePaie.findUnique({
      where: {
        annee_mois: {
          annee: date.getUTCFullYear(),
          mois: date.getUTCMonth() + 1,
        },
      },
      include: { bulletins: { where: { employeId } } },
    });
    if (periode && periode.statut !== 'OUVERTE' && periode.bulletins.length)
      throw new ConflictException(
        'La paie de ce mois est déjà validée pour cette personne : ses absences et ses congés ne peuvent plus changer',
      );
  }

  async createAbsence(employeId: string, body: Body, acteur: Acteur) {
    const employe = await this.exiger(employeId);
    if (employe.statut === 'SORTI')
      throw new ConflictException("Cette personne a quitté l'école");
    const date = parseDate(body.date, "La date de l'absence");
    if (estDansLeFutur(date))
      throw new BadRequestException(
        "Ce jour n'est pas encore arrivé : pour une absence prévue, notez un congé",
      );
    await this.refuserSiPaieValidee(employeId, date);
    const justifiee = body.justifiee === true;
    await this.prisma.absencePersonnel.create({
      data: {
        employeId,
        date,
        jours: parseNombre(body.jours ?? 1, "La durée de l'absence", 0.5, 31),
        justifiee,
        motif: justifiee
          ? texteRequis(body.motif, "La raison de l'absence", 3, 300)
          : texteOptionnel(body.motif, 300),
        saisieParNom: acteur.nom,
      },
    });
    return this.employe(employeId);
  }

  async removeAbsence(id: string) {
    const absence = await this.prisma.absencePersonnel.findUnique({
      where: { id },
    });
    if (!absence) throw new NotFoundException("Cette absence n'existe plus");
    await this.refuserSiPaieValidee(absence.employeId, absence.date);
    await this.prisma.absencePersonnel.delete({ where: { id } });
    return this.employe(absence.employeId);
  }

  // ---------- Vue d'ensemble ----------

  async tableauDeBord() {
    const maintenant = new Date();
    const dans30Jours = new Date(maintenant.getTime() + 30 * JOUR_MS);
    const [employes, contratsExpirant, congesEnAttente, enConge, sansContrat] =
      await Promise.all([
        this.prisma.employe.groupBy({
          by: ['categorie'],
          where: { statut: 'ACTIF' },
          _count: { _all: true },
        }),
        this.prisma.contrat.findMany({
          where: {
            statut: 'ACTIF',
            dateFin: { not: null, lte: dans30Jours },
          },
          include: { employe: true },
          orderBy: { dateFin: 'asc' },
        }),
        this.prisma.conge.count({ where: { statut: 'DEMANDE' } }),
        this.prisma.conge.findMany({
          where: {
            statut: 'APPROUVE',
            dateDebut: { lte: maintenant },
            dateFin: { gte: maintenant },
          },
          include: { employe: true },
        }),
        this.prisma.employe.count({
          where: { statut: 'ACTIF', contrats: { none: { statut: 'ACTIF' } } },
        }),
      ]);
    return {
      effectif: employes.reduce((total, item) => total + item._count._all, 0),
      parCategorie: employes.map((item) => ({
        categorie: item.categorie,
        total: item._count._all,
      })),
      // Contrats à renouveler ou à clore dans les 30 jours.
      contratsExpirant,
      congesEnAttente,
      enConge,
      sansContrat,
    };
  }
}
