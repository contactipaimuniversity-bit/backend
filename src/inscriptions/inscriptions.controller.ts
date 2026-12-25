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
import { PlacementService } from '../academique/placement.service';
import type { AuthenticatedRequest } from '../auth/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { dateSaisieLocale } from '../common/saisie-locale';
import { MotifSuppressionDto } from '../corbeille/dto/motif-suppression.dto';
import { CreateInscriptionDto } from './dto/create-inscription.dto';
import { SearchInscriptionsDto } from './dto/search-inscriptions.dto';
import { UpdateInscriptionElementDto } from './dto/update-inscription-element.dto';
import { UpdateInscriptionDto } from './dto/update-inscription.dto';
import { InscriptionsService } from './inscriptions.service';

@Controller('inscriptions')
@UseGuards(JwtAuthGuard)
export class InscriptionsController {
  constructor(
    private readonly inscriptionsService: InscriptionsService,
    private readonly placement: PlacementService,
  ) {}

  // Avec « classeId » (une classe, ou « auto »), l'étudiant rejoint aussitôt sa
  // classe : « classement » dit laquelle, ou pourquoi il attend encore.
  @Post()
  async create(
    @Body() createDto: CreateInscriptionDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const inscription = await this.inscriptionsService.create(
      createDto,
      request.user.sub,
      dateSaisieLocale(request),
    );
    const choix = createDto.classeId?.trim();
    if (!choix || !inscription) return inscription;
    const classement = await this.placement.apresInscription(
      inscription.id,
      choix,
    );
    return {
      ...(await this.inscriptionsService.findOne(inscription.id)),
      classement,
    };
  }

  // Les classes d'un niveau et d'une filière, la plus indiquée en premier.
  @Get('classes')
  classes(
    @Query()
    query: {
      anneeScolaire?: string;
      niveau?: string;
      filiereId?: string;
    },
  ) {
    return this.placement.proposer(query);
  }

  // Met en classe les étudiants indiqués, ou tous ceux qui n'en ont pas.
  @Post('mise-en-classe')
  mettreEnClasse(@Body() body: { inscriptionIds?: unknown }) {
    const ids = Array.isArray(body?.inscriptionIds)
      ? body.inscriptionIds.filter((id): id is string => typeof id === 'string')
      : undefined;
    return this.placement.placer(ids);
  }

  @Get()
  findAll(@Query() search: SearchInscriptionsDto) {
    return this.inscriptionsService.findAll(search);
  }

  // Liste à imprimer, sans pagination, avec ses filtres (avant les routes :id).
  @Get('liste')
  liste(@Query() filtres: Record<string, string | undefined>) {
    return this.inscriptionsService.liste(filtres);
  }

  // Avant les routes :id : ce mot ne doit pas être lu comme un identifiant.
  @Get('soldes')
  soldes() {
    return this.inscriptionsService.soldes();
  }

  @Delete(':id')
  remove(
    @Param('id') id: string,
    @Body() body: MotifSuppressionDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const supprimer = () =>
      this.inscriptionsService.remove(id, body.motif, request.user.sub);
    return body.sortirDeClasse === true
      ? this.placement.supprimer(id, supprimer)
      : supprimer();
  }

  @Get(':id/elements')
  findElements(@Param('id') id: string) {
    return this.inscriptionsService.findElements(id);
  }

  @Get(':id/finance')
  findFinance(@Param('id') id: string) {
    return this.inscriptionsService.findFinance(id);
  }

  @Patch(':id/elements/:elementRequisId')
  updateElement(
    @Param('id') id: string,
    @Param('elementRequisId') elementRequisId: string,
    @Body() updateDto: UpdateInscriptionElementDto,
  ) {
    return this.inscriptionsService.updateElement(
      id,
      elementRequisId,
      updateDto,
    );
  }

  // Avec « reclasser », un étudiant déjà en classe change aussi de classe.
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() updateDto: UpdateInscriptionDto,
  ) {
    const corriger = () => this.inscriptionsService.update(id, updateDto);
    const changeDeClasse =
      updateDto.anneeScolaire ?? updateDto.niveau ?? updateDto.filiere;
    if (updateDto.reclasser !== true || changeDeClasse === undefined)
      return corriger();
    const classement = await this.placement.reclasser(id, corriger);
    return { ...(await this.inscriptionsService.findOne(id)), classement };
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.inscriptionsService.findOne(id);
  }
}
