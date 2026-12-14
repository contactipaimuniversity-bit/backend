import { CartesPersonnelController } from './cartes-personnel.controller';
import { CartesPersonnelService } from './cartes-personnel.service';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PaieService } from './paie.service';
import { PointageController } from './pointage.controller';
import { PointageService } from './pointage.service';
import { PaieController, RhController } from './rh.controller';
import { RhService } from './rh.service';

@Module({
  imports: [AuthModule],
  controllers: [
    RhController,
    PaieController,
    PointageController,
    CartesPersonnelController,
  ],
  providers: [RhService, PaieService, PointageService, CartesPersonnelService],
})
export class RhModule {}
