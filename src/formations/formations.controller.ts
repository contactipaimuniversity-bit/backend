import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { FormationsService } from './formations.service';

type Corps = Record<string, unknown>;

// Le choix des formations par l'école ; l'étudiant les lit par /etudiant/moi.
@Controller('formations')
@UseGuards(JwtAuthGuard)
export class FormationsController {
  constructor(private readonly formations: FormationsService) {}

  @Get()
  liste() {
    return this.formations.liste();
  }

  @Post()
  creer(@Body() body: Corps) {
    return this.formations.creer(body ?? {});
  }

  @Patch(':id')
  modifier(@Param('id') id: string, @Body() body: Corps) {
    return this.formations.modifier(id, body ?? {});
  }

  @Delete(':id')
  supprimer(@Param('id') id: string) {
    return this.formations.supprimer(id);
  }
}
