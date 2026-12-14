import { Module } from '@nestjs/common';
import { AcademiqueModule } from '../academique/academique.module';
import { AuthModule } from '../auth/auth.module';
import { CloudinaryService } from '../fichiers/cloudinary.service';
import { EnseignantController } from './enseignant.controller';
import { EnseignantService } from './enseignant.service';

@Module({
  imports: [AuthModule, AcademiqueModule],
  controllers: [EnseignantController],
  providers: [EnseignantService, CloudinaryService],
})
export class EnseignantModule {}
