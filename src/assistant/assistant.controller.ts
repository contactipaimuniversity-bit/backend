import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { acteurDe } from '../common/acteur';
import { AssistantService } from './assistant.service';

// L'assistant ne fait que lire : toutes ses routes sont des lectures, et les
// droits de chaque question sont vérifiés ici, côté serveur.
@Controller('assistant')
@UseGuards(JwtAuthGuard)
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get()
  catalogue(@Req() request: AuthenticatedRequest) {
    return this.assistant.catalogue(acteurDe(request));
  }

  @Get('demander')
  demander(
    @Query('texte') texte: string | undefined,
    @Query('suite') suite: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.assistant.demander(
      acteurDe(request),
      String(texte ?? ''),
      suite,
    );
  }

  @Get('questions/:id/options')
  options(@Param('id') id: string, @Req() request: AuthenticatedRequest) {
    return this.assistant.options(acteurDe(request), id);
  }

  @Get('questions/:id/reponse')
  repondre(
    @Param('id') id: string,
    @Query('parametre') parametre: string | undefined,
    @Query('demande') demande: string | undefined,
    @Req() request: AuthenticatedRequest,
  ) {
    const acteur = acteurDe(request);
    return demande
      ? this.assistant.repondreDemande(acteur, id, demande)
      : this.assistant.repondre(acteur, id, parametre ?? null);
  }
}
