import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { acteurDe } from '../common/acteur';
import { EtudiantsService } from './etudiants.service';

@Controller('etudiants')
@UseGuards(JwtAuthGuard)
export class EtudiantsController {
  constructor(private readonly etudiants: EtudiantsService) {}

  // Tous les étudiants d'une année, l'année en cours si elle n'est pas précisée.
  @Get()
  liste(
    @Query() query: { annee?: string },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.etudiants.liste(query, acteurDe(request));
  }

  // La fiche d'une personne, ouverte par elle ou par l'un de ses dossiers.
  @Get(':id')
  fiche(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.etudiants.fiche(id, acteurDe(request));
  }
}
