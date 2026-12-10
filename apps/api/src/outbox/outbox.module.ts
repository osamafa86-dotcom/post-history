import { Module } from '@nestjs/common';
import { MetricsModule } from '../metrics/server-metrics';
import { InboxOutboxPublisher, OUTBOX_PUBLISHER, OutboxDispatcher } from './outbox.dispatcher';

@Module({
  imports: [MetricsModule],
  providers: [{ provide: OUTBOX_PUBLISHER, useClass: InboxOutboxPublisher }, OutboxDispatcher],
  exports: [OutboxDispatcher],
})
export class OutboxModule {}
