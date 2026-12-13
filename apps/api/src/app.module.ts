import { type DynamicModule, type INestApplication, Module, RequestMethod } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import type { Logger } from 'pino';
import { addressAllowed, APP_CONFIG, type AppConfig, blockListOf, sandboxBootWarning } from './config/config';
import { internalOnly } from './common/internal-only';
import { EtagInterceptor } from './common/preconditions';
import { ErrorFilter } from './common/error.filter';
import { LOGGER, requestLogging } from './common/logger';
import { DatabaseModule } from './database/database.module';
import { RedisModule } from './common/redis.module';
import { HealthController } from './health/health.controller';
import { IdempotencyInterceptor } from './idempotency/idempotency.interceptor';
import { IdentityModule } from './identity/identity.module';
import { OutboxModule } from './outbox/outbox.module';
import { UploadsModule } from './uploads/uploads.module';
import { FormsModule } from './forms/forms.module';
import { MaterialsModule } from './materials/materials.module';
import { CommerceModule } from './commerce/commerce.module';
import { NotificationsModule } from './notifications/notifications.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { EventsModule } from './events/events.module';
import { PushDevicesModule } from './push-devices/push-devices.module';
import { VerificationModule } from './verification/verification.module';
import { AttestationModule } from './attestation/attestation.module';
import { MediaModule } from './media/media.module';
import { PushModule } from './push/push.module';
import { PermissionsModule } from './permissions/permissions.module';
import { SettingsModule } from './settings/settings.module';
import { AssignmentsModule } from './assignments/assignments.module';
import { TagsModule } from './tags/tags.module';
import { PlacesModule } from './places/places.controller';
import { ProductionsModule } from './productions/productions.module';
import { RetentionModule } from './retention/retention.worker';
import { MetricsModule, requestMetrics, ServerMetrics } from './metrics/server-metrics';

@Module({})
export class AppModule {
  static forRoot(config: AppConfig, logger: Logger): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [DatabaseModule, RedisModule, MetricsModule, IdentityModule, OutboxModule, UploadsModule, FormsModule, MaterialsModule, NotificationsModule, EventsModule, PushDevicesModule, VerificationModule, PermissionsModule, MediaModule, AttestationModule, PushModule, DashboardModule, SettingsModule, CommerceModule, AssignmentsModule, TagsModule, PlacesModule, RetentionModule, ProductionsModule],
      controllers: [HealthController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: LOGGER, useValue: logger },
        { provide: APP_FILTER, useClass: ErrorFilter },
        { provide: APP_INTERCEPTOR, useClass: EtagInterceptor },
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
      ],
      exports: [APP_CONFIG, LOGGER],
    };
  }
}

/** إعداد مشترك بين التشغيل والاختبارات: البادئة /v1، والاستثناءات خارجها، وسجل الطلبات. */
export function configureApp(app: INestApplication, config: AppConfig, logger: Logger): void {
  const express = app.getHttpAdapter().getInstance() as { disable(name: string): void; set(name: string, value: unknown): void };
  express.disable('x-powered-by');
  // لا ETag تلقائي ضعيف: ETag الوحيد هو row_version للمادة (If-Match، عقد v0.1)، فلا يخلط العميل بينهما
  express.set('etag', false);
  // X-Forwarded-For يُقبل من الوكلاء الموثوقين وحدهم (نطاقات Cloudflare)؛ وإلا req.ip = عنوان المقبس
  express.set('trust proxy', config.TRUSTED_PROXY_CIDRS.length > 0 ? config.TRUSTED_PROXY_CIDRS : false);
  // مقاييس الطلبات والخادم إلى المجمّع المستضاف ذاتيًا حين يُضبط عنوانه (ADR 0027)
  const metrics = app.get(ServerMetrics);
  app.use(requestMetrics(metrics));
  metrics.start();
  const sandbox = sandboxBootWarning(config);
  if (sandbox) logger.warn(sandbox);
  // معرّف الترابط الوارد يُقبل من المصادر الداخلية وحدها: شبكة /internal وعنوان الـBFF (ADR 0027)
  const correlationSources = blockListOf([...config.INTERNAL_ALLOWED_CIDRS, ...config.BFF_SOURCE_ADDRESSES]);
  app.use(requestLogging(logger, (address) => addressAllowed(correlationSources, address)));
  // كل استجابة من /v1 لا تُخزَّن في ذاكرة مؤقتة (متصفح أو وكيل أو حافة): فيها بيانات مصادَق عليها أو رموز
  app.use('/v1', (_req: unknown, res: { setHeader(name: string, value: string): void }, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/internal', internalOnly(blockListOf(config.INTERNAL_ALLOWED_CIDRS), config.INTERNAL_SOURCE_PATHS));
  app.setGlobalPrefix('v1', {
    exclude: [
      { path: 'health', method: RequestMethod.GET },
      { path: 'internal/tusd-hooks/:hook_token', method: RequestMethod.POST },
      { path: 'internal/media/sessions/:id', method: RequestMethod.GET },
      { path: 'payments/webhooks/:provider', method: RequestMethod.POST },
      { path: 'sandbox/checkout/:ref', method: RequestMethod.GET },
      { path: 'sandbox/checkout/:ref/:outcome', method: RequestMethod.POST },
      { path: 'sandbox/refunds/:ref/succeeded', method: RequestMethod.POST },
      { path: 'internal/ingest/session-status', method: RequestMethod.GET },
      { path: 'internal/media/sessions/:id/verification', method: RequestMethod.POST },
      { path: 'internal/media/files/:file_id', method: RequestMethod.GET },
      { path: 'internal/media/files/:file_id/derivatives', method: RequestMethod.POST },
      { path: 'internal/media/files/:file_id/alignment', method: RequestMethod.PUT },
      { path: 'internal/media/renders/:render_id', method: RequestMethod.GET },
      { path: 'internal/media/renders/:render_id/start', method: RequestMethod.POST },
      { path: 'internal/media/renders/:render_id/failure', method: RequestMethod.POST },
      { path: 'internal/media/files/:file_id/understanding', method: RequestMethod.POST },
      { path: 'internal/media/productions/:production_id', method: RequestMethod.GET },
      { path: 'internal/media/productions/:production_id/start', method: RequestMethod.POST },
      { path: 'internal/media/productions/:production_id/failure', method: RequestMethod.POST },
      { path: 'internal/media/productions/:production_id/completion', method: RequestMethod.POST },
    ],
  });
  app.enableShutdownHooks();
}
