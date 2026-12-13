import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { validateBody } from '../common/contract';
import { constantTimeEqual } from '../common/crypto';
import { ApiError } from '../common/errors';
import { Public } from '../identity/auth.guard';
import type { components } from '../generated/api';
import {
  type MediaAlignmentBody,
  type MediaDerivativeBody,
  type MediaRenderFailureBody,
  type MediaRenderJob,
  MediaService,
  type MediaSessionView,
  type MediaVerificationBody,
  type MediaVerificationResult,
} from './media.service';
import {
  type MediaProductionCompletionBody,
  type MediaProductionFailureBody,
  type MediaProductionJob,
  ProductionJobsService,
  type MediaUnderstandingBody,
} from '../productions/production-jobs.service';

/**
 * نقاط عامل الوسائط (ADR 0006، x-internal في العقد v0.1): خارج /v1 وخارج حارس الجلسات، ومقصورة على INTERNAL_ALLOWED_CIDRS.
 * المصادقة بترويسة `Authorization: Bearer <MEDIA_WORKER_TOKEN>` (منفصل عن رمز tusd)، مقارنة ثابتة الزمن، والترويسة
 * لا تُسجَّل (السجل يحمل المسار والحالة فقط). أي فشل في المصادقة، أو رمز غير مضبوط، = 404 كبقية /internal/*.
 * `AI_WORKER_TOKEN` (عامل الذكاء الاصطناعي) يُقبل على نقطة المشتقات لأنواع AI_DERIVATIVE_KINDS وحدها؛ غيرها = 404. وبلاغ الفهم
 * (ADR 0127) برمزه وحده، لا برمز عامل الوسائط (أقل صلاحية: عامل الوسائط لا يبلّغ فهمًا)، والعلم PRODUCTION_DRAFTS_ENABLED لا يمسّه:
 * يُشغَّل عامل الذكاء الاصطناعي قبل المسودات، فيُحفظ الفهم وحدثه ولا تُجمع مسودة. ونقاط مهمة المسودة خلف العلم: مطفأ = 404.
 */
const AI_DERIVATIVE_KINDS: ReadonlySet<unknown> = new Set(['transcript', 'captions', 'shot_list', 'shots']);

@Controller('internal/media')
export class MediaController {
  constructor(
    private readonly media: MediaService,
    private readonly productions: ProductionJobsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Get('sessions/:id')
  session(@Headers('authorization') auth: string | undefined, @Param('id') id: string): Promise<MediaSessionView> {
    this.authorize(auth);
    return this.media.session(id);
  }

  @Public()
  @Post('sessions/:id/verification')
  @HttpCode(200)
  verify(@Headers('authorization') auth: string | undefined, @Param('id') id: string, @Body() body: unknown): Promise<MediaVerificationResult> {
    this.authorize(auth);
    return this.media.verify(id, validateBody<MediaVerificationBody>('/internal/media/sessions/{upload_session_id}/verification', 'post', body));
  }

  @Public()
  @Get('files/:file_id')
  file(@Headers('authorization') auth: string | undefined, @Param('file_id') fileId: string): Promise<components['schemas']['MediaSourceFile']> {
    this.authorize(auth);
    return this.media.file(fileId);
  }

  @Public()
  @Post('files/:file_id/derivatives')
  @HttpCode(200)
  derive(@Headers('authorization') auth: string | undefined, @Param('file_id') fileId: string, @Body() body: unknown): Promise<{ file_id: string }> {
    const kind = (body as { kind?: unknown } | null)?.kind;
    this.authorize(auth, AI_DERIVATIVE_KINDS.has(kind) ? this.config.AI_WORKER_TOKEN : undefined);
    return this.media.derive(fileId, validateBody<MediaDerivativeBody>('/internal/media/files/{file_id}/derivatives', 'post', body));
  }

  @Public()
  @Put('files/:file_id/alignment')
  @HttpCode(204)
  async alignment(@Headers('authorization') auth: string | undefined, @Param('file_id') fileId: string, @Body() body: unknown): Promise<void> {
    this.authorize(auth);
    await this.media.putAlignment(fileId, validateBody<MediaAlignmentBody>('/internal/media/files/{file_id}/alignment', 'put', body));
  }

  // نسخ قالب «مواد متداولة» (ADR 0091): القراءة والالتقاط والفشل؛ النجاح بتسجيل المشتق circulated_render
  @Public()
  @Get('renders/:render_id')
  render(@Headers('authorization') auth: string | undefined, @Param('render_id') renderId: string): Promise<MediaRenderJob> {
    this.authorize(auth);
    return this.media.render(renderId);
  }

  @Public()
  @Post('renders/:render_id/start')
  @HttpCode(204)
  async startRender(@Headers('authorization') auth: string | undefined, @Param('render_id') renderId: string): Promise<void> {
    this.authorize(auth);
    await this.media.startRender(renderId);
  }

  @Public()
  @Post('renders/:render_id/failure')
  @HttpCode(204)
  async failRender(@Headers('authorization') auth: string | undefined, @Param('render_id') renderId: string, @Body() body: unknown): Promise<void> {
    this.authorize(auth);
    await this.media.failRender(renderId, validateBody<MediaRenderFailureBody>('/internal/media/renders/{render_id}/failure', 'post', body));
  }

  // المسودة الآلية (ADR 0127): بلاغ الفهم من عامل الذكاء الاصطناعي، ومهمة الإنتاج والتقاطها وفشلها واكتمالها من media-render
  @Public()
  @Post('files/:file_id/understanding')
  @HttpCode(204)
  async understanding(@Headers('authorization') auth: string | undefined, @Param('file_id') fileId: string, @Body() body: unknown): Promise<void> {
    this.authorizeAi(auth);
    await this.productions.understanding(fileId, validateBody<MediaUnderstandingBody>('/internal/media/files/{file_id}/understanding', 'post', body));
  }

  @Public()
  @Get('productions/:production_id')
  production(@Headers('authorization') auth: string | undefined, @Param('production_id') productionId: string): Promise<MediaProductionJob> {
    this.authorize(auth);
    this.productionsEnabled();
    return this.productions.job(productionId);
  }

  @Public()
  @Post('productions/:production_id/start')
  @HttpCode(204)
  async startProduction(@Headers('authorization') auth: string | undefined, @Param('production_id') productionId: string): Promise<void> {
    this.authorize(auth);
    this.productionsEnabled();
    await this.productions.start(productionId);
  }

  @Public()
  @Post('productions/:production_id/failure')
  @HttpCode(204)
  async failProduction(@Headers('authorization') auth: string | undefined, @Param('production_id') productionId: string, @Body() body: unknown): Promise<void> {
    this.authorize(auth);
    this.productionsEnabled();
    await this.productions.failure(productionId, validateBody<MediaProductionFailureBody>('/internal/media/productions/{production_id}/failure', 'post', body));
  }

  @Public()
  @Post('productions/:production_id/completion')
  @HttpCode(200)
  completeProduction(
    @Headers('authorization') auth: string | undefined,
    @Param('production_id') productionId: string,
    @Body() body: unknown,
  ): Promise<{ file_id: string; cover_file_id: string | null }> {
    this.authorize(auth);
    this.productionsEnabled();
    return this.productions.completion(productionId, validateBody<MediaProductionCompletionBody>('/internal/media/productions/{production_id}/completion', 'post', body));
  }

  private productionsEnabled(): void {
    if (!this.config.PRODUCTION_DRAFTS_ENABLED) throw ApiError.notFound();
  }

  /** رمز عامل الذكاء الاصطناعي وحده، بمقارنة ثابتة الزمن؛ غير مضبوط أو غير مطابق = 404. */
  private authorizeAi(header: string | undefined): void {
    const expected = this.config.AI_WORKER_TOKEN;
    const presented = /^Bearer (\S+)$/.exec(header ?? '')?.[1] ?? '';
    const ok = constantTimeEqual(presented, expected ?? '');
    if (!(expected && ok)) throw ApiError.notFound();
  }

  private authorize(header: string | undefined, alternate?: string): void {
    const expected = this.config.MEDIA_WORKER_TOKEN;
    const presented = /^Bearer (\S+)$/.exec(header ?? '')?.[1] ?? '';
    // المقارنتان تُحسبان دائمًا (حتى بلا رمز مضبوط) فلا يكشف الزمن شيئًا
    const ok = constantTimeEqual(presented, expected ?? '');
    const okAlternate = constantTimeEqual(presented, alternate ?? '');
    if (!((expected && ok) || (alternate && okAlternate))) throw ApiError.notFound();
  }
}
