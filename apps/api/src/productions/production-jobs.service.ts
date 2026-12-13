import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { ApiError } from '../common/errors';
import { DB, type Database, type Tx } from '../database/database.module';
import { materialFiles, materialUnderstandings, productionDrafts } from '../database/schema/schema';
import type { components } from '../generated/api';
import { splitTechnical } from '../media/media.service';
import { writeOutboxEvent } from '../outbox/outbox';
import { OBJECT_STORAGE, type ObjectStorage } from '../verification/object-storage';
import { captionCues, parseTranscript, type ProductionEdl, type TranscriptDoc } from './assembly';
import { audit, readObject } from './productions.service';

export type MediaUnderstandingBody = components['schemas']['MediaUnderstanding'];
export type MediaProductionJob = components['schemas']['MediaProductionJob'];
export type MediaProductionFailureBody = components['schemas']['MediaProductionFailure'];
export type MediaProductionCompletionBody = components['schemas']['MediaProductionCompletion'];
export type MediaProductionCompleted = components['schemas']['MediaProductionCompleted'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;
const gone = (what: string) => new ApiError(410, 'media_resource_gone', `The ${what} does not exist.`);
const conflict = (msg: string) => new ApiError(409, 'upload_state_conflict', msg);

/**
 * جانب الخادم من نقاط العاملين للمسودة الآلية (ADR 0127، على نسق نسخ القالب ADR 0091): بلاغ الفهم من عامل الذكاء الاصطناعي، وقراءة
 * المهمة والتقاطها وفشلها واكتمالها من media-render. كل نقطة متساوية الأثر لأن التسليم «مرة على الأقل»، وكل تغيير حالة يكتب حدثه
 * وتدقيقه في معاملته.
 */
@Injectable()
export class ProductionJobsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  /**
   * انتهى فهم الأصل (التفريغ واللقطات وجودتها): صف واحد لكل أصل يُستبدل بالبلاغ الأحدث، و`ai.draft_ready` مرة واحدة للأصل
   * (`job_id` = معرّف الأصل، `route: local`، ADR 0026). لا تجميع هنا: الكنس الدوري يلتقط الأصل حين تستوفي مادته الشروط والمسودات
   * مفعّلة. يعمل والعلم مطفأ، فلا يضيع فهمُ ما وصل قبل تفعيل المسودات.
   */
  async understanding(fileId: string, body: MediaUnderstandingBody): Promise<void> {
    if (!UUID.test(fileId)) throw gone('file');
    await this.db.transaction(async (tx) => {
      const [f] = await tx.select().from(materialFiles).where(eq(materialFiles.id, fileId)).for('share');
      if (!f) throw gone('file');
      if (f.kind !== 'original' || f.state !== 'verified') throw conflict('Understanding is reported for a verified original only.');
      const [row] = await tx
        .insert(materialUnderstandings)
        .values({ fileId, materialId: f.materialId, transcriptState: body.transcript, shotsState: body.shots })
        .onConflictDoUpdate({
          target: materialUnderstandings.fileId,
          set: { transcriptState: body.transcript, shotsState: body.shots, completedAt: sql`now()` },
          // البلاغ نفسه مكررًا لا يغيّر شيئًا ولا يكتب تدقيقًا
          setWhere: sql`(${materialUnderstandings.transcriptState}, ${materialUnderstandings.shotsState}) IS DISTINCT FROM (${body.transcript}, ${body.shots})`,
        })
        .returning({ fileId: materialUnderstandings.fileId });
      if (!row) return;
      await audit(tx, null, 'material.understanding_completed', f.materialId, { material_id: f.materialId, file_id: fileId, result: `${body.transcript}/${body.shots}` });
      await writeOutboxEvent(tx, {
        type: 'ai.draft_ready',
        aggregateType: 'material',
        aggregateId: f.materialId,
        idempotencyKey: `ai.draft_ready:understanding:${fileId}`,
        payload: { material_id: f.materialId, job_id: fileId, route: 'local' },
      });
    });
  }

  /**
   * المهمة كما يحتاجها media-render: قائمة القرارات ولقطتا العنوان والمكان، وسطور الترجمة المحروقة للقصة العمودية محسوبة الآن من
   * التفريغ (لا تُخزَّن في مكان جديد). النصوص تعبر الشبكة الداخلية وحدها ولا تُسجَّل. تفريغٌ تغيّر عن بصمته في القائمة يُفشل المسودة
   * `source_unavailable` (لا تُحرق ترجمة لا تطابق ما اختير)، فتعود المهمة `failed` ويتجاوزها العامل.
   */
  async job(productionId: string): Promise<MediaProductionJob> {
    if (!UUID.test(productionId)) throw gone('production');
    const [d] = await this.db.select().from(productionDrafts).where(eq(productionDrafts.id, productionId));
    if (!d) throw gone('production');
    const edl = d.edl as ProductionEdl | null;
    let captions: MediaProductionJob['captions'] = [];
    let state = d.state;
    if (edl && d.template === 'vertical_story' && !['ready', 'failed'].includes(d.state) && edl.speech_source === 'transcript' && edl.inputs.transcript_file_id) {
      const transcript = await this.transcript(d.materialId, edl);
      if (transcript) captions = captionCues(edl, transcript);
      else state = (await this.fail(productionId, 'source_unavailable')) ?? state;
    }
    return {
      production_id: d.id,
      material_id: d.materialId,
      source_file_id: d.sourceFileId,
      state: state as MediaProductionJob['state'],
      template: d.template as MediaProductionJob['template'],
      aspect: d.aspect as MediaProductionJob['aspect'],
      edl: edl as unknown as MediaProductionJob['edl'],
      title_text: d.titleText,
      location_text: d.locationText,
      warning_card: d.warningCard,
      captions,
      loudness_target_lufs: -14,
      true_peak_max_dbtp: -1,
    };
  }

  /** الالتقاط: requested ← rendering بحدث production.started. الملتقطة تُعاد بلا حدث (إعادة تسليم)، والمنتهية 409. */
  async start(productionId: string): Promise<void> {
    if (!UUID.test(productionId)) throw gone('production');
    await this.db.transaction(async (tx) => {
      const [d] = await tx.select().from(productionDrafts).where(eq(productionDrafts.id, productionId)).for('update');
      if (!d) throw gone('production');
      if (d.state === 'rendering') return;
      if (d.state !== 'requested') throw conflict(`The production is ${d.state}.`);
      await tx.update(productionDrafts).set({ state: 'rendering', startedAt: sql`now()` }).where(eq(productionDrafts.id, d.id));
      const ref = { material_id: d.materialId, production_id: d.id };
      await writeOutboxEvent(tx, {
        type: 'production.started',
        aggregateType: 'material',
        aggregateId: d.materialId,
        idempotencyKey: `production.started:${d.id}`,
        payload: ref,
      });
      await audit(tx, null, 'production_draft.started', d.materialId, ref);
    });
  }

  /** الفشل بسبب مرمّز من requested أو rendering؛ الفاشلة تُعاد بسببها الأول بلا حدث، والجاهزة 409. */
  async failure(productionId: string, body: MediaProductionFailureBody): Promise<void> {
    if (!UUID.test(productionId)) throw gone('production');
    const result = await this.fail(productionId, body.reason);
    if (result === undefined) throw gone('production');
  }

  /**
   * الاكتمال: ملف المسودة وغلافها صفّان مخفيّان مشتقّان من الأصل (`production_draft` و`production_cover`)، والمسودة `ready` بجهارتها
   * المقيسة، وحدث production.completed، في معاملة واحدة. متساوٍ الأثر على المسودة: الملفات نفسها تعيد معرّفاتها، والمختلفة 409.
   * المفتاحان تحت مسار المسودة في حاوية المشتقات، وحجماهما كما في التخزين، وإلا 422.
   */
  async completion(productionId: string, body: MediaProductionCompletionBody): Promise<MediaProductionCompleted> {
    if (!UUID.test(productionId)) throw gone('production');
    return this.db.transaction(async (tx) => {
      const [d] = await tx.select().from(productionDrafts).where(eq(productionDrafts.id, productionId)).for('update');
      if (!d) throw gone('production');
      if (d.fileId) return this.replayCompletion(tx, d, body);
      // العامل يلتقط المسودة قبل أي عمل (start)، والفاشلة نهائية
      if (d.state !== 'rendering') throw conflict(`The production is ${d.state}.`);
      const prefix = `derived/${d.materialId}/${d.sourceFileId}/productions/${d.id}/`;
      const files = [{ path: '/video', f: body.video }, ...(body.cover ? [{ path: '/cover', f: body.cover }] : [])];
      for (const { path, f } of files) {
        if (!f.storage_key.startsWith(prefix) || f.storage_key.includes('..')) throw ApiError.validation({ fields: [`${path}/storage_key`] });
        const head = await this.storage.head(this.config.S3_BUCKET_MEDIA, f.storage_key);
        if (!head || head.size !== f.size_bytes) throw ApiError.validation({ fields: [`${path}/storage_key`, `${path}/size_bytes`] });
      }
      const { columns, json } = splitTechnical(body.video.technical);
      const [video] = await tx
        .insert(materialFiles)
        .values({
          materialId: d.materialId,
          kind: 'production_draft',
          state: 'verified',
          derivedFromId: d.sourceFileId,
          storageKey: body.video.storage_key,
          sizeBytes: body.video.size_bytes,
          sha256: Buffer.from(body.video.sha256, 'hex'),
          mimeType: 'video/mp4',
          verifiedAt: sql`now()` as never,
          ...columns,
          technical: json,
        })
        .returning({ id: materialFiles.id });
      let coverId: string | null = null;
      if (body.cover) {
        const cover = splitTechnical(body.cover.technical);
        const [row] = await tx
          .insert(materialFiles)
          .values({
            materialId: d.materialId,
            kind: 'production_cover',
            state: 'verified',
            derivedFromId: d.sourceFileId,
            storageKey: body.cover.storage_key,
            sizeBytes: body.cover.size_bytes,
            sha256: Buffer.from(body.cover.sha256, 'hex'),
            mimeType: 'image/jpeg',
            verifiedAt: sql`now()` as never,
            ...cover.columns,
            technical: cover.json,
          })
          .returning({ id: materialFiles.id });
        coverId = row!.id;
      }
      const l = body.loudness;
      await tx
        .update(productionDrafts)
        .set({
          state: 'ready',
          fileId: video!.id,
          coverFileId: coverId,
          completedAt: sql`now()`,
          outputDurationMs: columns.durationMs,
          // null حين لم تُقس (صمت)
          loudnessILufs: l.integrated_lufs === null ? null : l.integrated_lufs.toFixed(2),
          loudnessTpDbtp: l.true_peak_dbtp === null ? null : l.true_peak_dbtp.toFixed(2),
          loudnessNormalized: l.normalized,
        })
        .where(eq(productionDrafts.id, d.id));
      const ref = { material_id: d.materialId, production_id: d.id };
      await writeOutboxEvent(tx, {
        type: 'production.completed',
        aggregateType: 'material',
        aggregateId: d.materialId,
        idempotencyKey: `production.completed:${d.id}`,
        payload: { ...ref, file_id: video!.id },
      });
      await audit(tx, null, 'production_draft.ready', d.materialId, { ...ref, file_id: video!.id });
      return { file_id: video!.id, cover_file_id: coverId };
    });
  }

  private async replayCompletion(tx: Tx, d: typeof productionDrafts.$inferSelect, body: MediaProductionCompletionBody) {
    const ids = [d.fileId!, ...(d.coverFileId ? [d.coverFileId] : [])];
    const rows = await tx.select().from(materialFiles).where(inArray(materialFiles.id, ids));
    const same = (id: string | null, f: { storage_key: string; sha256: string } | null) => {
      if (id === null || f === null) return id === null && f === null;
      const r = rows.find((x) => x.id === id);
      return Boolean(r && r.storageKey === f.storage_key && r.sha256?.equals(Buffer.from(f.sha256, 'hex')));
    };
    if (same(d.fileId, body.video) && same(d.coverFileId, body.cover ?? null)) return { file_id: d.fileId!, cover_file_id: d.coverFileId };
    throw conflict('Different files are already registered for this production.');
  }

  /** يُفشل المسودة غير المنتهية بسببها؛ يعيد حالتها بعده (`failed`، أو `ready` إن كانت جاهزة فيرمي)، وundefined إن لم توجد. */
  private async fail(productionId: string, reason: 'source_unavailable' | 'title_overflow' | 'render_failed'): Promise<string | undefined> {
    return this.db.transaction(async (tx) => {
      const [d] = await tx.select().from(productionDrafts).where(eq(productionDrafts.id, productionId)).for('update');
      if (!d) return undefined;
      if (d.state === 'failed') return 'failed';
      if (d.state === 'ready') throw conflict('The production is ready.');
      await tx.update(productionDrafts).set({ state: 'failed', failureReason: reason, completedAt: sql`now()` }).where(eq(productionDrafts.id, d.id));
      const ref = { material_id: d.materialId, production_id: d.id };
      await writeOutboxEvent(tx, {
        type: 'production.failed',
        aggregateType: 'material',
        aggregateId: d.materialId,
        idempotencyKey: `production.failed:${d.id}`,
        payload: { ...ref, failure_reason: reason },
      });
      await audit(tx, null, 'production_draft.failed', d.materialId, { ...ref, reason_code: reason });
      return 'failed';
    });
  }

  /** التفريغ الذي اختيرت منه المقتطفات، إن بقي كما سُجّل بالبصمة نفسها؛ وإلا null. */
  private async transcript(materialId: string, edl: ProductionEdl): Promise<TranscriptDoc | null> {
    const [f] = await this.db
      .select({ storageKey: materialFiles.storageKey, sha256: materialFiles.sha256 })
      .from(materialFiles)
      .where(and(eq(materialFiles.id, edl.inputs.transcript_file_id!), eq(materialFiles.materialId, materialId), eq(materialFiles.kind, 'transcript')));
    if (!f?.storageKey || f.sha256?.toString('hex') !== edl.inputs.transcript_sha256) return null;
    const bytes = await readObject(this.storage, this.config.S3_BUCKET_MEDIA, f.storageKey, MAX_TRANSCRIPT_BYTES);
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== edl.inputs.transcript_sha256) return null;
    try {
      return parseTranscript(bytes);
    } catch {
      return null;
    }
  }
}
