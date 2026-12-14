import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/authenticated-request';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { acteurDe } from '../common/acteur';
import { CartesPersonnelService } from './cartes-personnel.service';

type Body = Record<string, unknown>;

// Cartes professionnelles du personnel et pointage par scan.
@Controller('rh')
@UseGuards(JwtAuthGuard)
export class CartesPersonnelController {
  constructor(private readonly cartes: CartesPersonnelService) {}

  @Post('cartes')
  generer(@Body() body: Body, @Req() request: AuthenticatedRequest) {
    return this.cartes.generer(body, acteurDe(request));
  }

  @Get('cartes')
  liste(@Query('employeId') employeId?: string) {
    return this.cartes.liste(employeId);
  }

  @Post('cartes/:id/desactivation')
  desactiver(@Param('id') id: string, @Body() body: Body) {
    return this.cartes.desactiver(id, body);
  }

  @Post('pointage/scan')
  scanner(@Body() body: Body, @Req() request: AuthenticatedRequest) {
    return this.cartes.scanner(body, acteurDe(request));
  }
}
