import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ComptabiliteService } from '../comptabilite/comptabilite.service';
import { FinancesService } from '../depenses/finances.service';
import { SuiviFinancesService } from '../rapports/suivi-finances.service';
import { AssistantController } from './assistant.controller';
import { ModeleLangage } from './assistant.modele';
import { AssistantService } from './assistant.service';
import { RechercheVecteurs } from './assistant.vecteurs';

@Module({
  imports: [AuthModule],
  controllers: [AssistantController],
  providers: [
    AssistantService,
    ModeleLangage,
    RechercheVecteurs,
    SuiviFinancesService,
    FinancesService,
    ComptabiliteService,
  ],
})
export class AssistantModule {}
