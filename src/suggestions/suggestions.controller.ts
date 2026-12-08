import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request';
import { AdminGuard } from '../auth/guards/admin.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { acteurDe } from '../common/acteur';
import { SuggestionsService } from './suggestions.service';

// Tout membre connecté peut déposer une suggestion ; seul l'administrateur les lit.
@Controller('suggestions')
@UseGuards(JwtAuthGuard)
export class SuggestionsController {
  constructor(private readonly suggestions: SuggestionsService) {}

  @Post()
  creer(
    @Body() body: Record<string, unknown>,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.suggestions.creer(body, acteurDe(request));
  }

  @Get()
  @UseGuards(AdminGuard)
  liste() {
    return this.suggestions.liste();
  }

  @Patch(':id/lue')
  @UseGuards(AdminGuard)
  marquerLue(@Param('id') id: string) {
    return this.suggestions.marquerLue(id);
  }
}
