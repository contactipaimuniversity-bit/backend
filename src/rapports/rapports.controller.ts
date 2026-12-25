import {
  Body,
  Controller,
  Get,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { acteurDe } from '../common/acteur';
import { RapportsService } from './rapports.service';
import { SuiviFinancesService } from './suivi-finances.service';
import { PeriodeRapportDto } from './dto/periode-rapport.dto';

@Controller('rapports')
@UseGuards(JwtAuthGuard)
export class RapportsController {
  constructor(
    private readonly rapportsService: RapportsService,
    private readonly suivi: SuiviFinancesService,
  ) {}

  // Journal unique : entrées et sorties d'argent d'une période.
  @Get('journal-operations')
  journalOperations(
    @Query() query: { debut?: string; fin?: string; especes?: string },
  ) {
    return this.suivi.journal(query);
  }

  // L'argent au départ, d'où partent les soldes reportés.
  @Put('journal-operations/solde-depart')
  soldeDepart(
    @Body() body: Record<string, unknown>,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.suivi.enregistrerDepart(body, acteurDe(request));
  }

  // Étudiants à jour et non à jour pour un mois.
  @Get('mensualites')
  mensualites(@Query() query: { mois?: string }) {
    return this.suivi.mensualites(query);
  }

  @Get('dossiers-incomplets')
  dossiersIncomplets() {
    return this.rapportsService.dossiersIncomplets();
  }

  @Get('paiements-en-retard')
  paiementsEnRetard() {
    return this.rapportsService.paiementsEnRetard();
  }

  @Get('recouvrement')
  recouvrement(
    @Query()
    query: {
      type?: string;
      statut?: string;
      anneeScolaire?: string;
      q?: string;
      page?: string;
      limit?: string;
    },
  ) {
    return this.rapportsService.recouvrement(query);
  }

  @Get('synthese')
  synthese(@Req() request: AuthenticatedRequest) {
    return this.rapportsService.syntheseVisible(acteurDe(request));
  }

  @Get('a-faire')
  aFaire(@Req() request: AuthenticatedRequest) {
    return this.rapportsService.aFaireVisible(acteurDe(request));
  }

  @Get('activite-periode')
  activitePeriode(@Query() periode: PeriodeRapportDto) {
    return this.rapportsService.activitePeriode(periode);
  }

  @Get('activite-journee')
  activiteJournee(
    @Query('date') date: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.rapportsService.activiteJournee(date, acteurDe(request));
  }
}
