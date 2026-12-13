import { Module } from '@nestjs/common';
import { ProductionsModule } from '../productions/productions.module';
import { VerificationModule } from '../verification/verification.module';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

@Module({
  imports: [VerificationModule, ProductionsModule],
  controllers: [MediaController],
  providers: [MediaService],
})
export class MediaModule {}
