import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import {
  EvaluationsPersonnelController,
  MonEvaluationController,
} from './evaluations-personnel.controller';
import { EvaluationsPersonnelService } from './evaluations-personnel.service';

@Module({
  imports: [AuthModule],
  controllers: [EvaluationsPersonnelController, MonEvaluationController],
  providers: [EvaluationsPersonnelService],
})
export class EvaluationsPersonnelModule {}
