import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '../../generated/prisma/client';
import { Acteur, peut } from '../common/acteur';
import { nomsDeCeuxQui } from '../common/comptes';
import { isUniqueConstraintViolation } from '../common/prisma-errors';
import {
  choix,
  estDansLeFutur,
  parseDate,
  parseEntier,
  parseNombre,
  texteOptionnel,
  texteRequis,
} from '../common/saisie';
import { PrismaService } from '../prisma/prisma.service';
import {
  bornesDuMois,
  CATEGORIES_EMPLOYE,
  calculerBulletin,
  echeanceDue,
  salaireFixeDuMois,
  joursDeConge,
  MODES_PAIEMENT,
  MODES_RUBRIQUE,
  RubriqueCalcul,
  TYPES_RUBRIQUE,
  heuresAPayer,
} from './rh.rules';
import { RhService } from './rh.service';

type Body = Record<string, unknown>;

// Rubriques proposées à la première utilisation. Les taux sont des valeurs de
// départ : ils doivent être confirmés avec le comptable de l'établissement.
const RUBRIQUES_INITIALES = [
  ['TRANSPORT', 'Prime de transport', 'GAIN', 'FIXE', 0, null, false, null, 10],
  [
    'RESPONSABILITE',
    'Prime de responsabilité',
    'GAIN',
    'FIXE',
    0,
    null,
    false,
    null,
    20,
  ],
  [
    'HEURES_SUP',
    'Heures supplémentaires',
    'GAIN',
    'VARIABLE',
    0,
    null,
    true,
    null,
    30,
  ],
  [
    'PRIME',
    'Prime exceptionnelle',
    'GAIN',
    'VARIABLE',
    0,
    null,
    true,
    null,
    40,
  ],
  [
    'CNSS',
    'CNSS pensions (part salariale)',
    'RETENUE',
    'POURCENTAGE_BRUT',
    4,
    1200000,
    true,
    '431',
    50,
  ],
  [
    'IMPOT',
    'Impôt sur le revenu retenu à la source',
    'RETENUE',
    'VARIABLE',
    0,
    null,
    true,
    '447',
    60,
  ],
  [
    'AVANCE',
    'Avance sur salaire',
    'RETENUE',
    'VARIABLE',
    0,
    null,
    true,
    '421',
    70,
  ],
  [
    'CNSS_PENSION',
    'CNSS pensions (part patronale)',
    'PATRONALE',
    'POURCENTAGE_BRUT',
    8,
    1200000,
    true,
    '431',
    80,
  ],
  [
    'CNSS_FAMILLE',
    'CNSS prestations familiales',
    'PATRONALE',
    'POURCENTAGE_BRUT',
    10.03,
    600000,
    true,
    '431',
    81,
  ],
  [
    'CNSS_ACCIDENT',
    'CNSS accidents du travail',
    'PATRONALE',
    'POURCENTAGE_BRUT',
    2.25,
    600000,
    true,
    '431',
    82,
  ],
] as const;

@Injectable()
export class PaieService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rh: RhService,
  ) {}

  // ---------- Rubriques ----------

  async rubriques() {
    if ((await this.prisma.rubriquePaie.count()) === 0)
      await this.prisma.rubriquePaie.createMany({
        data: RUBRIQUES_INITIALES.map(
          ([
            code,
            libelle,
            type,
            mode,
            valeur,
            plafond,
            appliqueATous,
            compteNumero,
            ordre,
          ]) => ({
            code,
            libelle,
            type,
            mode,
            valeur,
            plafond,
            // Cotisations et primes fixes : salariés seulement (pas les
            // vacataires, payés à la séance) ; montants du mois : tous.
            categories: !appliqueATous
              ? []
              : CATEGORIES_EMPLOYE.filter(
                  (item) =>
                    mode === 'VARIABLE' || item !== 'ENSEIGNANT_VACATAIRE',
                ),
            compteNumero,
            ordre,
          }),
        ),
        skipDuplicates: true,
      });
    return this.prisma.rubriquePaie.findMany({
      orderBy: [{ ordre: 'asc' }, { code: 'asc' }],
      // Employés qui ont une valeur propre pour la rubrique.
      include: {
        employes: {
          include: {
            employe: {
              select: {
                id: true,
                nom: true,
                prenom: true,
                matricule: true,
                categorie: true,
                statut: true,
              },
            },
          },
        },
      },
    });
  }

  private rubriqueData(body: Body, creation: boolean) {
    const data: Record<string, unknown> = {};
    if (creation || body.libelle !== undefined)
      data.libelle = texteRequis(body.libelle, 'Le nom', 2, 120);
    if (creation || body.type !== undefined)
      data.type = choix(body.type, TYPES_RUBRIQUE, 'Le type');
    if (creation || body.mode !== undefined)
      data.mode = choix(body.mode, MODES_RUBRIQUE, 'Le mode de calcul');
    if (creation || body.valeur !== undefined)
      data.valeur = parseNombre(body.valeur ?? 0, 'La valeur');
    if (body.plafond !== undefined)
      data.plafond =
        body.plafond === null || body.plafond === ''
          ? null
          : parseNombre(body.plafond, 'Le maximum', 1);
    if (body.categories !== undefined) {
      if (!Array.isArray(body.categories))
        throw new BadRequestException(
          'Les catégories concernées doivent être une liste',
        );
      data.categories = [
        ...new Set(
          body.categories.map((item) =>
            choix(item, CATEGORIES_EMPLOYE, 'La catégorie'),
          ),
        ),
      ];
    }
    if (body.compteNumero !== undefined)
      data.compteNumero = texteOptionnel(body.compteNumero, 12);
    if (body.ordre !== undefined)
      data.ordre = parseEntier(body.ordre, "L'ordre", 0, 999);
    if (body.actif !== undefined) data.actif = body.actif === true;
    return data;
  }

  async createRubrique(body: Body) {
    const code = texteRequis(body.code, 'Le code', 2, 24)
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '_');
    if (['BASE', 'VACATION', 'ABSENCE'].includes(code))
      throw new BadRequestException(
        'Ce nom sert déjà au calcul automatique : choisissez-en un autre',
      );
    try {
      return await this.prisma.rubriquePaie.create({
        data: {
          ...(this.rubriqueData(body, true) as {
            libelle: string;
            type: string;
            mode: string;
          }),
          code,
        },
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException(
          'Une prime ou une retenue porte déjà ce nom',
        );
      throw error;
    }
  }

  async updateRubrique(id: string, body: Body) {
    const rubrique = await this.prisma.rubriquePaie.findUnique({
      where: { id },
    });
    if (!rubrique)
      throw new NotFoundException("Cette prime ou cette retenue n'existe plus");
    return this.prisma.rubriquePaie.update({
      where: { id },
      data: this.rubriqueData(body, false),
    });
  }

  // Valeur propre à un employé pour une rubrique ; vide pour la retirer.
  async definirRubriqueEmploye(employeId: string, body: Body) {
    const rubriqueId = texteRequis(body.rubriqueId, 'La prime ou la retenue');
    const [employe, rubrique] = await Promise.all([
      this.prisma.employe.findUnique({ where: { id: employeId } }),
      this.prisma.rubriquePaie.findUnique({ where: { id: rubriqueId } }),
    ]);
    if (!employe)
      throw new NotFoundException(
        "Cette personne n'est plus dans la liste du personnel",
      );
    if (!rubrique)
      throw new NotFoundException("Cette prime ou cette retenue n'existe plus");
    const cle = { employeId_rubriqueId: { employeId, rubriqueId } };
    if (
      body.valeur === null ||
      body.valeur === undefined ||
      body.valeur === ''
    ) {
      await this.prisma.employeRubrique.deleteMany({
        where: { employeId, rubriqueId },
      });
    } else {
      const valeur = parseNombre(body.valeur, 'La valeur');
      await this.prisma.employeRubrique.upsert({
        where: cle,
        create: { employeId, rubriqueId, valeur },
        update: { valeur },
      });
    }
    return this.rh.employe(employeId);
  }

  // ---------- Calcul ----------

  private async calculer(periodeId: string) {
    const periode = await this.prisma.periodePaie.findUniqueOrThrow({
      where: { id: periodeId },
      include: { bulletins: true },
    });
    const mois = bornesDuMois(periode.annee, periode.mois);
    const avancees = periode.echeancesAvancees as string[];
    // Les heures de cours que cette paie verse.
    const versees: string[] = [];
    const [parametres, rubriques, employes] = await Promise.all([
      this.rh.parametres(),
      this.rubriques(),
      this.prisma.employe.findMany({
        where: {
          dateEmbauche: { lte: mois.fin },
          OR: [{ dateSortie: null }, { dateSortie: { gte: mois.debut } }],
        },
        include: {
          rubriques: true,
          contrats: {
            where: { dateDebut: { lte: mois.fin } },
            orderBy: { dateDebut: 'desc' },
          },
          absences: {
            where: {
              justifiee: false,
              date: { gte: mois.debut, lte: mois.fin },
            },
          },
          conges: {
            where: {
              type: 'SANS_SOLDE',
              statut: 'APPROUVE',
              dateDebut: { lte: mois.fin },
              dateFin: { gte: mois.debut },
            },
          },
          // Toutes les heures tenues et pas encore réglées, mois antérieurs
          // compris ; celles qu'un calcul précédent de cette paie a déjà prises
          // se recomptent.
          seances: {
            where: {
              date: { lte: mois.fin },
              OR: [{ periodePaieId: null }, { periodePaieId: periodeId }],
            },
            select: {
              id: true,
              date: true,
              heureDebut: true,
              dureeMinutes: true,
            },
          },
        },
      }),
    ]);
    const actives = rubriques.filter((rubrique) => rubrique.actif);
    const conserves = new Set<string>();

    for (const employe of employes) {
      // Contrats qui couvrent au moins un jour du mois.
      const contrats = employe.contrats.filter(
        (item) => !item.dateFin || item.dateFin >= mois.debut,
      );
      if (!contrats.length) continue;
      // Salaire fixe : chaque mois de contrat (du jour de début au même jour le
      // mois suivant) est payé en entier, dans la paie du mois où il se termine.
      const salaire = salaireFixeDuMois(
        employe.contrats.map((item) => ({
          dateDebut: item.dateDebut,
          dateFin: item.dateFin,
          salaireBase: Number(item.salaireBase),
        })),
        periode.annee,
        periode.mois,
      );
      const contrat = contrats[0];
      // Les heures ne sont versées qu'à l'échéance du contrat, ou plus tôt si
      // la RH l'a demandé pour cette paie. Chaque séance est payée au tarif du
      // contrat en vigueur le jour où elle a été tenue.
      const du =
        Number(contrat.tauxHoraire) > 0 &&
        (echeanceDue(contrat, periode.annee, periode.mois) ||
          avancees.includes(employe.id));
      const heures = du
        ? heuresAPayer(employe.seances, employe.contrats, contrat)
        : { heures: 0, montant: 0, ids: [] };
      const heuresVacation = heures.heures;
      const tauxHoraire =
        heuresVacation > 0
          ? Math.round((heures.montant / heuresVacation) * 100) / 100
          : Number(contrat.tauxHoraire);
      versees.push(...heures.ids);
      const joursAbsence =
        employe.absences.reduce(
          (total, absence) => total + Number(absence.jours),
          0,
        ) +
        employe.conges.reduce(
          (total, conge) =>
            total +
            joursDeConge(
              conge.dateDebut > mois.debut ? conge.dateDebut : mois.debut,
              conge.dateFin < mois.fin ? conge.dateFin : mois.fin,
            ),
          0,
        );
      const applicables: RubriqueCalcul[] = actives.flatMap((rubrique) => {
        const propre = employe.rubriques.find(
          (item) => item.rubriqueId === rubrique.id,
        );
        // Une valeur propre s'applique toujours ; sinon, la catégorie décide.
        if (!propre && !rubrique.categories.includes(employe.categorie))
          return [];
        return [
          {
            code: rubrique.code,
            libelle: rubrique.libelle,
            type: rubrique.type,
            mode: rubrique.mode,
            // Une rubrique variable sans valeur propre vaut zéro tant qu'elle n'est pas saisie.
            valeur: propre
              ? Number(propre.valeur)
              : rubrique.mode === 'VARIABLE'
                ? 0
                : Number(rubrique.valeur),
            plafond:
              rubrique.plafond === null ? null : Number(rubrique.plafond),
            compteNumero: rubrique.compteNumero,
            ordre: rubrique.ordre,
          },
        ];
      });
      const existant = periode.bulletins.find(
        (bulletin) => bulletin.employeId === employe.id,
      );
      const ajustements = (existant?.ajustements ?? {}) as Record<
        string,
        number
      >;
      const calcul = calculerBulletin({
        salaireBase: Number(contrat.salaireBase),
        prorata:
          Number(contrat.salaireBase) > 0
            ? salaire / Number(contrat.salaireBase)
            : 0,
        tauxHoraire,
        heuresVacation,
        joursAbsence,
        joursOuvresMois: parametres.joursOuvresMois,
        rubriques: applicables,
        ajustements,
      });
      // Rien à payer ce mois : pas de bulletin (vacataire sans heures, par exemple).
      if (calcul.brut === 0 && !calcul.lignes.length) continue;
      conserves.add(employe.id);
      const data = {
        categorie: employe.categorie,
        fonction: employe.fonction,
        salaireBase: calcul.salaireBase,
        heuresVacation,
        tauxHoraire,
        joursAbsence,
        brut: calcul.brut,
        totalRetenues: calcul.totalRetenues,
        net: calcul.net,
        chargesPatronales: calcul.chargesPatronales,
        lignes: calcul.lignes as unknown as Prisma.InputJsonArray,
      };
      // Rien n'a changé depuis la dernière fois : le bulletin reste tel quel.
      if (
        existant &&
        Object.entries(data).every(([cle, valeur]) => {
          const avant = existant[cle as keyof typeof existant];
          return typeof valeur === 'number'
            ? Number(avant) === valeur
            : isDeepStrictEqual(avant, valeur);
        })
      )
        continue;
      await this.prisma.bulletinPaie.upsert({
        where: {
          periodeId_employeId: { periodeId, employeId: employe.id },
        },
        create: {
          ...data,
          periodeId,
          employeId: employe.id,
          numero: `BP-${periode.annee}${String(periode.mois).padStart(2, '0')}-${employe.matricule}`,
          ajustements,
        },
        update: data,
      });
    }
    await this.prisma.bulletinPaie.deleteMany({
      where: { periodeId, employeId: { notIn: [...conserves] } },
    });
    // Les heures versées ici ne le seront pas une deuxième fois ; celles que ce
    // calcul ne retient plus redeviennent à payer.
    await this.prisma.seanceCours.updateMany({
      where: { periodePaieId: periodeId, id: { notIn: versees } },
      data: { periodePaieId: null },
    });
    if (versees.length)
      await this.prisma.seanceCours.updateMany({
        where: { id: { in: versees }, periodePaieId: null },
        data: { periodePaieId: periodeId },
      });
  }

  // ---------- Périodes ----------

  periodes() {
    return this.prisma.periodePaie.findMany({
      orderBy: [{ annee: 'desc' }, { mois: 'desc' }],
      include: {
        _count: { select: { bulletins: true } },
        bulletins: {
          select: { brut: true, net: true, chargesPatronales: true },
        },
      },
    });
  }

  // Une paie en préparation suit les contrats, les heures et les absences : elle
  // se remet à jour chaque fois qu'on l'ouvre, sans rien demander à personne.
  async ouvrir(id: string) {
    const periode = await this.prisma.periodePaie.findUnique({
      where: { id },
      select: { statut: true },
    });
    if (periode?.statut === 'OUVERTE') await this.calculer(id);
    return this.periode(id);
  }

  async periode(id: string) {
    const periode = await this.prisma.periodePaie.findUnique({
      where: { id },
      include: {
        bulletins: {
          include: {
            employe: {
              select: {
                id: true,
                matricule: true,
                nom: true,
                prenom: true,
                modePaiement: true,
                coordonneesPaiement: true,
                numeroCnss: true,
                dateEmbauche: true,
              },
            },
          },
          orderBy: [
            { employe: { nom: 'asc' } },
            { employe: { prenom: 'asc' } },
          ],
        },
      },
    });
    if (!periode) throw new NotFoundException("Cette paie n'existe plus");
    const total = (
      cle: 'brut' | 'totalRetenues' | 'net' | 'chargesPatronales',
    ) =>
      periode.bulletins.reduce(
        (somme, bulletin) => somme + Number(bulletin[cle]),
        0,
      );
    // Employés actifs sans contrat : ils n'apparaissent sur aucun bulletin.
    const mois = bornesDuMois(periode.annee, periode.mois);
    const sansContrat = await this.prisma.employe.findMany({
      where: {
        statut: 'ACTIF',
        dateEmbauche: { lte: mois.fin },
        contrats: {
          none: {
            dateDebut: { lte: mois.fin },
            OR: [{ dateFin: null }, { dateFin: { gte: mois.debut } }],
          },
        },
      },
      select: { id: true, nom: true, prenom: true, matricule: true },
    });
    // Enseignants payés à la séance dont l'échéance ne tombe pas ce mois : leurs
    // heures s'accumulent, et la RH peut choisir de les verser dans cette paie.
    const avancees = periode.echeancesAvancees as string[];
    const aRegler = {
      date: { lte: mois.fin },
      OR: [{ periodePaieId: null }, { periodePaieId: id }],
    };
    const horaires = await this.prisma.employe.findMany({
      where: {
        contrats: { some: { tauxHoraire: { gt: 0 } } },
        seances: { some: aRegler },
      },
      select: {
        id: true,
        nom: true,
        prenom: true,
        matricule: true,
        contrats: {
          where: { dateDebut: { lte: mois.fin } },
          orderBy: { dateDebut: 'desc' },
        },
        seances: {
          where: aRegler,
          select: {
            id: true,
            date: true,
            heureDebut: true,
            dureeMinutes: true,
          },
          orderBy: { date: 'asc' },
        },
      },
      orderBy: [{ nom: 'asc' }, { prenom: 'asc' }],
    });
    const echeances = horaires.flatMap(({ contrats, seances, ...employe }) => {
      const contrat = contrats.find(
        (item) => !item.dateFin || item.dateFin >= mois.debut,
      );
      if (!contrat || Number(contrat.tauxHoraire) <= 0) return [];
      // Échéance normale ce mois : ses heures sont déjà sur son bulletin.
      if (echeanceDue(contrat, periode.annee, periode.mois)) return [];
      const du = heuresAPayer(seances, contrats, contrat);
      return [
        {
          employe,
          periodicitePaie: contrat.periodicitePaie,
          heures: du.heures,
          montant: du.montant,
          depuis: seances[0].date,
          // Versé dans cette paie à la demande de la RH.
          avancee: avancees.includes(employe.id),
        },
      ];
    });
    // Celui qui prépare ne valide pas : l'écran dit qui peut le faire.
    const validateurs =
      periode.statut === 'OUVERTE'
        ? await nomsDeCeuxQui(
            this.prisma,
            (compte) =>
              compte.id !== periode.prepareParId &&
              peut(compte, 'edit:payroll-approval'),
          )
        : [];
    return {
      ...periode,
      echeances,
      validateurs,
      totaux: {
        brut: total('brut'),
        retenues: total('totalRetenues'),
        net: total('net'),
        chargesPatronales: total('chargesPatronales'),
        coutTotal: total('brut') + total('chargesPatronales'),
      },
      // Ce qui empêche quelqu'un d'être bien payé, avec de quoi le corriger.
      aVerifier: [
        ...periode.bulletins
          .filter((bulletin) => Number(bulletin.net) < 0)
          .map(({ id: bulletinId, employe }) => ({
            type: 'NET_NEGATIF' as const,
            bulletinId,
            employe: {
              id: employe.id,
              nom: employe.nom,
              prenom: employe.prenom,
            },
          })),
        ...sansContrat.map(({ id: employeId, nom, prenom }) => ({
          type: 'SANS_CONTRAT' as const,
          bulletinId: null,
          employe: { id: employeId, nom, prenom },
        })),
      ],
    };
  }

  async createPeriode(body: Body, acteur: Acteur) {
    const annee = parseEntier(body.annee, "L'année", 2020, 2100);
    const mois = parseEntier(body.mois, 'Le mois', 1, 12);
    // On ne prépare pas la paie d'un mois qui n'a pas commencé.
    if (estDansLeFutur(bornesDuMois(annee, mois).debut))
      throw new BadRequestException(
        "Ce mois n'a pas encore commencé : sa paie ne peut pas être préparée",
      );
    let periode: { id: string };
    try {
      periode = await this.prisma.periodePaie.create({
        data: {
          annee,
          mois,
          prepareParId: acteur.id,
          prepareParNom: acteur.nom,
        },
      });
    } catch (error) {
      if (isUniqueConstraintViolation(error))
        throw new ConflictException('La paie de ce mois est déjà préparée');
      throw error;
    }
    await this.calculer(periode.id);
    return this.periode(periode.id);
  }

  // Verser dans cette paie les heures d'un enseignant avant son échéance (fin
  // de semestre, départ, accord particulier), ou revenir sur ce choix.
  async avancerEcheance(id: string, body: Body) {
    const periode = await this.ouverte(id);
    const employeId = texteRequis(body.employeId, 'Le professeur');
    const avancees = new Set(periode.echeancesAvancees as string[]);
    if (body.payer === false) avancees.delete(employeId);
    else avancees.add(employeId);
    await this.prisma.periodePaie.update({
      where: { id },
      data: { echeancesAvancees: [...avancees] },
    });
    await this.calculer(id);
    return this.periode(id);
  }

  private async ouverte(id: string) {
    const periode = await this.prisma.periodePaie.findUnique({ where: { id } });
    if (!periode) throw new NotFoundException("Cette paie n'existe plus");
    if (periode.statut !== 'OUVERTE')
      throw new ConflictException(
        'Cette paie est validée : elle ne se modifie plus',
      );
    return periode;
  }

  async recalculer(id: string) {
    await this.ouverte(id);
    await this.calculer(id);
    return this.periode(id);
  }

  async ajuster(bulletinId: string, body: Body) {
    const bulletin = await this.prisma.bulletinPaie.findUnique({
      where: { id: bulletinId },
    });
    if (!bulletin)
      throw new NotFoundException("Cette fiche de paie n'existe plus");
    await this.ouverte(bulletin.periodeId);
    const variables = new Set(
      (await this.rubriques())
        .filter((rubrique) => rubrique.actif && rubrique.mode === 'VARIABLE')
        .map((rubrique) => rubrique.code),
    );
    const saisis = (body.ajustements ?? {}) as Record<string, unknown>;
    const ajustements: Record<string, number> = {};
    for (const [code, valeur] of Object.entries(saisis)) {
      if (!variables.has(code))
        throw new BadRequestException(
          `« ${code} » est compté tout seul : il ne s'écrit pas chaque mois`,
        );
      if (valeur === null || valeur === '' || valeur === undefined) continue;
      const montant = parseNombre(valeur, `Le montant de ${code}`);
      if (montant > 0) ajustements[code] = montant;
    }
    await this.prisma.bulletinPaie.update({
      where: { id: bulletinId },
      data: { ajustements },
    });
    await this.calculer(bulletin.periodeId);
    return this.periode(bulletin.periodeId);
  }

  // Celui qui prépare la paie ne la valide pas lui-même.
  async valider(id: string, acteur: Acteur) {
    const periode = await this.ouverte(id);
    if (periode.prepareParId === acteur.id)
      throw new ForbiddenException(
        "Vous avez préparé cette paie : c'est à une autre personne de la valider",
      );
    await this.calculer(id);
    const detail = await this.periode(id);
    if (!detail.bulletins.length)
      throw new ConflictException("Personne n'est à payer ce mois-ci");
    const negatifs = detail.aVerifier.filter(
      (point) => point.type === 'NET_NEGATIF',
    );
    if (negatifs.length)
      throw new ConflictException(
        `Les retenues dépassent le salaire de ${negatifs.map(({ employe }) => `${employe.prenom} ${employe.nom}`).join(', ')} : corrigez-les avant de valider`,
      );
    await this.prisma.periodePaie.update({
      where: { id },
      data: {
        statut: 'VALIDEE',
        valideParId: acteur.id,
        valideParNom: acteur.nom,
        dateValidation: new Date(),
      },
    });
    return this.periode(id);
  }

  async rouvrir(id: string, body: Body) {
    const periode = await this.prisma.periodePaie.findUnique({ where: { id } });
    if (!periode) throw new NotFoundException("Cette paie n'existe plus");
    if (periode.statut !== 'VALIDEE')
      throw new ConflictException(
        periode.statut === 'PAYEE'
          ? 'Cette paie est déjà versée : elle ne se corrige plus'
          : "Cette paie n'est pas encore validée",
      );
    // La raison est conservée dans l'historique des actions.
    texteRequis(body.motif, 'La raison de la correction', 10, 500);
    await this.prisma.periodePaie.update({
      where: { id },
      data: {
        statut: 'OUVERTE',
        valideParId: null,
        valideParNom: null,
        dateValidation: null,
      },
    });
    return this.periode(id);
  }

  async payer(id: string, body: Body, acteur: Acteur) {
    const periode = await this.prisma.periodePaie.findUnique({ where: { id } });
    if (!periode) throw new NotFoundException("Cette paie n'existe plus");
    if (periode.statut !== 'VALIDEE')
      throw new ConflictException(
        periode.statut === 'PAYEE'
          ? 'Cette paie est déjà versée'
          : 'Cette paie doit être validée avant de verser les salaires',
      );
    const datePaiement = parseDate(body.datePaiement, 'La date du versement');
    if (estDansLeFutur(datePaiement))
      throw new BadRequestException(
        'Notez le versement le jour où il est fait, pas avant',
      );
    await this.prisma.periodePaie.update({
      where: { id },
      data: {
        statut: 'PAYEE',
        payeParId: acteur.id,
        payeParNom: acteur.nom,
        datePaiement,
        modePaiement: choix(
          body.modePaiement,
          MODES_PAIEMENT,
          'Le mode de versement',
        ),
      },
    });
    return this.periode(id);
  }

  async bulletin(id: string) {
    const bulletin = await this.prisma.bulletinPaie.findUnique({
      where: { id },
      include: { employe: true, periode: true },
    });
    if (!bulletin)
      throw new NotFoundException("Cette fiche de paie n'existe plus");
    return bulletin;
  }
}
