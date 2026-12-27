import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import type { AuthenticatedRequest } from './authenticated-request';
import { LoginDto } from './dto/login.dto';
import { EmpreinteService } from './empreinte.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly empreintes: EmpreinteService,
  ) {}

  @Post('login')
  login(@Body() loginDto: LoginDto) {
    return this.authService.login(loginDto);
  }

  // Droits actuels de la session : l'écran les suit sans nouvelle connexion.
  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@Req() request: AuthenticatedRequest) {
    return this.authService.profil(request.user.sub);
  }

  // Entrer avec son empreinte ou son visage, sans mot de passe.
  @Post('empreinte/question')
  question() {
    return this.empreintes.question();
  }

  @Post('empreinte/entrer')
  entrer(@Body() dto: Parameters<EmpreinteService['entrer']>[0]) {
    return this.empreintes.entrer(dto ?? {});
  }

  @Get('empreinte')
  @UseGuards(JwtAuthGuard)
  listerEmpreintes(@Req() request: AuthenticatedRequest) {
    return this.empreintes.lister(request.user.sub);
  }

  @Post('empreinte/preparer')
  @UseGuards(JwtAuthGuard)
  preparerEmpreinte(
    @Req() request: AuthenticatedRequest,
    @Body('motDePasse') motDePasse: unknown,
  ) {
    return this.empreintes.preparer(request.user.sub, motDePasse);
  }

  @Post('empreinte')
  @UseGuards(JwtAuthGuard)
  activerEmpreinte(
    @Req() request: AuthenticatedRequest,
    @Body() dto: Parameters<EmpreinteService['activer']>[1],
  ) {
    return this.empreintes.activer(request.user.sub, dto ?? {});
  }

  @Delete('empreinte/:id')
  @UseGuards(JwtAuthGuard)
  retirerEmpreinte(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return this.empreintes.retirer(request.user.sub, id);
  }
}
