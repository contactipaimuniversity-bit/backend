import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
  Req,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { acteurDe } from '../common/acteur';
import { EnseignantService } from './enseignant.service';

type Body = Record<string, unknown>;

// L'application des enseignants (PWA /enseignant).
@Controller('enseignant')
@UseGuards(JwtAuthGuard)
export class EnseignantController {
  constructor(private readonly enseignant: EnseignantService) {}

  @Get('cours-du-jour')
  coursDuJour(@Req() request: AuthenticatedRequest) {
    return this.enseignant.coursDuJour(acteurDe(request));
  }

  @Get('cours/:creneauId/liste')
  liste(
    @Param('creneauId') creneauId: string,
    @Req() request: AuthenticatedRequest,
    @Query('date') date?: string,
  ) {
    return this.enseignant.liste(creneauId, acteurDe(request), date);
  }

  @Get('photos/:personneId')
  @Header('Cache-Control', 'private, max-age=86400')
  async photo(
    @Param('personneId') personneId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    const { contenu, type } = await this.enseignant.photo(
      personneId,
      acteurDe(request),
    );
    return new StreamableFile(contenu, { type });
  }

  @Post('appel')
  envoyerAppel(@Body() body: Body, @Req() request: AuthenticatedRequest) {
    return this.enseignant.envoyerAppel(body, acteurDe(request));
  }
}
