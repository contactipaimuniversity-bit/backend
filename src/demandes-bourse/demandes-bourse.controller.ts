import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { acteurDe, peut } from '../common/acteur';
import { dateSaisieLocale } from '../common/saisie-locale';
import { MotifSuppressionDto } from '../corbeille/dto/motif-suppression.dto';
import { CreateDemandeBourseDto } from './dto/create-demande-bourse.dto';
import { SearchDemandesBourseDto } from './dto/search-demandes-bourse.dto';
import { UpdateDecisionDto } from './dto/update-decision.dto';
import { UpdateElementDossierDto } from './dto/update-element-dossier.dto';
import { UpdateEntretienDto } from './dto/update-entretien.dto';
import { UpdateDemandeBourseDto } from './dto/update-demande-bourse.dto';
import { DemandesBourseService } from './demandes-bourse.service';

@Controller('demandes-bourse')
@UseGuards(JwtAuthGuard)
export class DemandesBourseController {
  constructor(private readonly demandesBourseService: DemandesBourseService) {}

  @Post()
  create(
    @Body() createDto: CreateDemandeBourseDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.demandesBourseService.create(
      createDto,
      request.user.sub,
      dateSaisieLocale(request),
      peut(acteurDe(request), 'edit:tuition-adjustments'),
    );
  }

  @Get()
  findAll(@Query() search: SearchDemandesBourseDto) {
    return this.demandesBourseService.findAll(search);
  }

  // Avant les routes :id : ce mot ne doit pas être lu comme un identifiant.
  @Get('boursiers')
  boursiers(
    @Query('typeBourseId') typeBourseId?: string,
    @Query('inscription') inscription?: string,
  ) {
    return this.demandesBourseService.boursiers(typeBourseId, inscription);
  }

  @Get('en-attente/export')
  exportEnAttente(@Query('typeBourseId') typeBourseId?: string) {
    return this.demandesBourseService.exportEnAttente(typeBourseId);
  }

  @Delete(':id')
  remove(
    @Param('id') id: string,
    @Body() body: MotifSuppressionDto,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.demandesBourseService.remove(id, body.motif, request.user.sub);
  }

  @Get(':id/elements')
  findElements(@Param('id') id: string) {
    return this.demandesBourseService.findElements(id);
  }

  @Get(':id/finance')
  findFinance(@Param('id') id: string) {
    return this.demandesBourseService.findFinance(id);
  }

  @Post(':id/exceptions')
  rendreGratuit(
    @Param('id') id: string,
    @Body() body: { elementDossierId?: unknown; motif?: unknown },
    @Req() request: AuthenticatedRequest,
  ) {
    return this.demandesBourseService.rendreGratuit(
      id,
      body,
      acteurDe(request).nom,
    );
  }

  @Delete(':id/exceptions/:exceptionId')
  retirerGratuit(
    @Param('id') id: string,
    @Param('exceptionId') exceptionId: string,
  ) {
    return this.demandesBourseService.retirerGratuit(id, exceptionId);
  }

  @Patch(':id/elements/:elementRequisId')
  updateElement(
    @Param('id') id: string,
    @Param('elementRequisId') elementRequisId: string,
    @Body() updateDto: UpdateElementDossierDto,
  ) {
    return this.demandesBourseService.updateElement(
      id,
      elementRequisId,
      updateDto,
    );
  }

  @Patch(':id/decision')
  updateDecision(
    @Param('id') id: string,
    @Body() updateDto: UpdateDecisionDto,
  ) {
    return this.demandesBourseService.updateDecision(id, updateDto);
  }

  @Patch(':id/informations')
  updateInformations(
    @Param('id') id: string,
    @Body() updateDto: UpdateDemandeBourseDto,
  ) {
    return this.demandesBourseService.updateInformations(id, updateDto);
  }

  @Patch(':id')
  updateEntretien(
    @Param('id') id: string,
    @Body() updateDto: UpdateEntretienDto,
  ) {
    return this.demandesBourseService.updateEntretien(id, updateDto);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.demandesBourseService.findOne(id);
  }
}
