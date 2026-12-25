import { Module } from '@nestjs/common';
import { PlacementService } from '../academique/placement.service';
import { StructureService } from '../academique/structure.service';
import { AuthModule } from '../auth/auth.module';
import { EtudiantsController } from './etudiants.controller';
import { EtudiantsService } from './etudiants.service';
import { InscriptionsController } from './inscriptions.controller';
import { InscriptionsService } from './inscriptions.service';

@Module({
  imports: [AuthModule],
  controllers: [InscriptionsController, EtudiantsController],
  providers: [
    InscriptionsService,
    EtudiantsService,
    // Un inscrit rejoint sa classe par le même circuit que la structure académique.
    StructureService,
    PlacementService,
  ],
})
export class InscriptionsModule {}
