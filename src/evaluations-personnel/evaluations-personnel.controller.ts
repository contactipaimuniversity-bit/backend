import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { acteurDe } from '../common/acteur';
import { EvaluationsPersonnelService } from './evaluations-personnel.service';

type Corps = Record<string, unknown>;

// Fiches de poste et d'objectifs, campagnes et notes du responsable.
@Controller('evaluations-personnel')
@UseGuards(JwtAuthGuard)
export class EvaluationsPersonnelController {
  constructor(private readonly service: EvaluationsPersonnelService) {}

  @Get('fiches')
  fiches() {
    return this.service.fiches();
  }

  @Post('fiches/initialiser')
  initialiser(@Req() request: AuthenticatedRequest) {
    return this.service.initialiser(acteurDe(request));
  }

  @Post('fiches')
  creerFiche(@Body() body: Corps, @Req() request: AuthenticatedRequest) {
    return this.service.creerFiche(body, acteurDe(request));
  }

  @Patch('fiches/:id')
  modifierFiche(
    @Param('id') id: string,
    @Body() body: Corps,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.service.modifierFiche(id, body, acteurDe(request));
  }

  @Delete('fiches/:id')
  supprimerFiche(
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.service.supprimerFiche(id, acteurDe(request));
  }

  @Get('campagnes')
  campagnes() {
    return this.service.campagnes();
  }

  @Post('campagnes')
  ouvrir(@Body() body: Corps, @Req() request: AuthenticatedRequest) {
    return this.service.ouvrir(body, acteurDe(request));
  }

  @Patch('campagnes/:id')
  modifierDates(@Param('id') id: string, @Body() body: Corps) {
    return this.service.modifierDates(id, body);
  }

  @Post('campagnes/:id/completer')
  completer(@Param('id') id: string) {
    return this.service.completer(id);
  }

  @Post('campagnes/:id/cloturer')
  cloturer(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.service.cloturer(id, acteurDe(request));
  }

  @Post('campagnes/:id/rouvrir')
  rouvrir(@Param('id') id: string) {
    return this.service.rouvrir(id);
  }

  @Get('campagnes/:id/evaluations')
  evaluationsDe(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.service.evaluationsDe(id, acteurDe(request));
  }

  @Get('evaluations/:id')
  evaluation(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.service.evaluation(id, acteurDe(request));
  }

  @Put('evaluations/:id/grille')
  modifierGrille(
    @Param('id') id: string,
    @Body() body: Corps,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.service.modifierGrille(id, body, acteurDe(request));
  }

  @Put('evaluations/:id/responsable')
  noterResponsable(
    @Param('id') id: string,
    @Body() body: Corps,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.service.noterResponsable(id, body, acteurDe(request));
  }

  @Put('evaluations/:id/fiche-papier')
  saisirPourEmploye(
    @Param('id') id: string,
    @Body() body: Corps,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.service.saisirPourEmploye(id, body, acteurDe(request));
  }
}

// Ouvert à tout utilisateur connecté : chacun n'y voit que sa propre fiche.
@Controller('mon-evaluation')
@UseGuards(JwtAuthGuard)
export class MonEvaluationController {
  constructor(private readonly service: EvaluationsPersonnelService) {}

  @Get()
  miennes(@Req() request: AuthenticatedRequest) {
    return this.service.miennes(acteurDe(request));
  }

  @Put(':id')
  mAutoEvaluer(
    @Param('id') id: string,
    @Body() body: Corps,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.service.mAutoEvaluer(id, body, acteurDe(request));
  }
}
