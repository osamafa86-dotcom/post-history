import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { LOGGER } from '../common/logger';
import { DB, type Database } from '../database/database.module';
import { lockMaterial } from '../materials/material-store';
import { insertDraft, ProductionsService } from './productions.service';
import { type ProductionTemplate, productionStateFailures, sensitivityFlagged, TEMPLATES } from './policy';

// أصلان في كل دورة على الأكثر: التجميع سريع، لكن القراءة من التخزين لا تحجز الدورة طويلًا
const BATCH = 2;

export interface SweepResult {
  created: number;
  failed: number;
  /** ما تغيّر بعد الاستعلام فلم يُنتج (وسم، رفض، فهم بطل) */
  skipped: number;
}

/**
 * المسودة الآلية بلا طلب (ADR 0127): كنس دوري يلتقط كل أصل فيديو متحقق انتهى فهمه (اللقطات جاهزة) ومادته مقبولة أو قيد الإنتاج، أو
 * عاجلة لم تُرفض، وحقوقها غير محظورة ولا مسحوبة، وغير موسومة بالحساسية («لم تُحدَّد» تُنتج)، ولا مسودة آلية له بعد في القالب. فيغطي
 * الحافتين معًا (فهم بعد القبول وقبول بعد الفهم) بلا خطّاف في الانتقالات. مسودة واحدة لكل (أصل، قالب) بالفهرس
 * production_drafts_auto_key، فتكرار الدورة أو تعدد نسخ الخادم لا يكرر المسودة ولا حدثها. ما لم يصلح للتجميع يُدرج فاشلًا فلا يُعاد كنسه.
 */
@Injectable()
export class ProductionsWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<unknown> | undefined;
  private stopped = false;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly productions: ProductionsService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.PRODUCTION_DRAFTS_ENABLED && this.config.PRODUCTION_AUTO_ENABLED) this.schedule();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  /** الأصول المستحقة بترتيب العاجل أولًا ثم أقدم فهم، زوجًا (أصل، قالب) لكل صف. */
  async candidates(limit = BATCH): Promise<Array<{ materialId: string; fileId: string; template: ProductionTemplate }>> {
    const c = this.config;
    const templates = `{${c.PRODUCTION_AUTO_TEMPLATES.join(',')}}`;
    const { rows } = await this.db.execute<{ material_id: string; file_id: string; template: ProductionTemplate }>(sql`
      SELECT f.material_id, f.id AS file_id, t.template
        FROM material_understandings u
        JOIN material_files f ON f.id = u.file_id
        JOIN materials m ON m.id = f.material_id
       CROSS JOIN unnest(${templates}::text[]) AS t(template)
       WHERE u.shots_state = 'ready'
         AND f.kind = 'original' AND f.state = 'verified' AND f.media_check IS NULL
         AND f.duration_ms IS NOT NULL AND f.duration_ms <= ${c.PRODUCTION_MAX_SOURCE_MS}
         AND jsonb_typeof(f.technical -> 'video_codec') = 'string'
         AND NOT EXISTS (SELECT 1 FROM material_files n
                          WHERE n.material_id = f.material_id AND n.kind = 'original' AND n.state = 'verified'
                            AND (n.verified_at, n.id) > (f.verified_at, f.id))
         AND EXISTS (SELECT 1 FROM material_files s WHERE s.derived_from_id = f.id AND s.kind = 'shots' AND s.state = 'verified')
         AND (m.editorial_state IN ('accepted', 'in_production') OR (m.priority = 'urgent' AND m.editorial_state <> 'rejected'))
         AND m.rights_state NOT IN ('blocked', 'withdrawn')
         AND m.sensitivity_minors IS NOT TRUE AND m.sensitivity_injured IS NOT TRUE AND m.sensitivity_graphic IS NOT TRUE
         AND NOT EXISTS (SELECT 1 FROM production_drafts d
                          WHERE d.source_file_id = f.id AND d.template = t.template AND d.trigger = 'auto')
       ORDER BY (m.priority = 'urgent') DESC, u.completed_at, f.id, t.template
       LIMIT ${limit}`);
    return rows.map((r) => ({ materialId: r.material_id, fileId: r.file_id, template: r.template }));
  }

  /** دورة واحدة: يعيد ما أُدرج منها جاهزًا للإنتاج وما أُدرج فاشلًا. والمسودات مطفأة لا يُكتب شيء. */
  async sweep(): Promise<SweepResult> {
    const result: SweepResult = { created: 0, failed: 0, skipped: 0 };
    if (!this.config.PRODUCTION_DRAFTS_ENABLED) return result;
    for (const c of await this.candidates()) {
      const spec = {
        template: c.template,
        targetDurationMs: TEMPLATES[c.template].autoS * 1000,
        trigger: 'auto' as const,
        requestedBy: null,
        regenerateOf: null,
        warningCard: false,
      };
      const row = await this.db.transaction(async (tx) => {
        // الشروط كما هي ساعة الكتابة بقفل صف المادة: ما تغيّر بعد الاستعلام (وسمٌ بالحساسية، رفض، حجب) لا يُنتج
        const m = await lockMaterial(tx, c.materialId);
        if (!m || sensitivityFlagged(m) || productionStateFailures(m).length > 0) return undefined;
        const prepared = await this.productions.prepare(tx, m, spec);
        if (prepared.blocked || prepared.sourceFileId !== c.fileId) return undefined;
        return insertDraft(tx, m, prepared, spec);
      });
      if (!row) {
        result.skipped += 1;
        continue;
      }
      if (row.state === 'failed') result.failed += 1;
      else result.created += 1;
    }
    if (result.created + result.failed > 0) this.logger.info(result, 'production sweep');
    return result;
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.sweep()
        .catch((err: unknown) => this.logger.warn({ err_name: (err as Error)?.name }, 'production sweep failed'))
        .finally(() => this.schedule());
    }, this.config.PRODUCTION_AUTO_INTERVAL_S * 1000);
    this.timer.unref();
  }
}
