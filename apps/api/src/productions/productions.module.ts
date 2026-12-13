import { Module } from '@nestjs/common';
import { VerificationModule } from '../verification/verification.module';
import { ProductionJobsService } from './production-jobs.service';
import { ProductionsController } from './productions.controller';
import { ProductionsService } from './productions.service';
import { ProductionsWorker } from './productions.worker';

/** المسودة الآلية (ADR 0127): النقاط العامة والكنس الدوري، وخدمة نقاط العاملين التي يوجّه إليها MediaController. */
@Module({
  imports: [VerificationModule],
  controllers: [ProductionsController],
  providers: [ProductionsService, ProductionJobsService, ProductionsWorker],
  exports: [ProductionsService, ProductionJobsService, ProductionsWorker],
})
export class ProductionsModule {}
