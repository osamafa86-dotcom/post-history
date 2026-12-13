import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, count, eq, inArray, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { ApiError } from '../common/errors';
import { LOGGER } from '../common/logger';
import { DB, type Database, type Executor, type Tx } from '../database/database.module';
import { auditLog, materialFiles, materialUnderstandings, productionDrafts } from '../database/schema/schema';
import type { components } from '../generated/api';
import type { Principal } from '../identity/principal';
import { findScoped, type MaterialRow } from '../materials/material-store';
import { renderLocation } from '../materials/renders.service';
import { DERIVED_KIND_UNIQUE } from '../media/media.service';
import { writeOutboxEvent } from '../outbox/outbox';
import { OBJECT_STORAGE, type ObjectStorage } from '../verification/object-storage';
import { AssemblyInputError, assemble, parseShots, parseTranscript, type ProductionEdl, type ShotsDoc, type TranscriptDoc } from './assembly';
import {
  approvalFailures,
  canReviewDrafts,
  MAX_UNFINISHED,
  productionNotAllowed,
  productionStateConflict,
  productionStateFailures,
  type ProductionTemplate,
  sensitivityFlagged,
  TEMPLATES,
  titleSnapshot,
  UNFINISHED,
} from './policy';
import {
  type DerivedObject,
  type DraftRow,
  isVideoOriginal,
  latestOriginal,
  listDrafts,
  type ProductionDraftDetailDto,
  type ProductionDraftDto,
  type ProductionUnderstandingDto,
  readDraft,
  toDraftDetailDto,
  toDraftDto,
  understandingDto,
  understandingOf,
} from './store';

type DraftRequest = components['schemas']['ProductionDraftRequest'];
type Decision = components['schemas']['ProductionDecision'];
type FailureReason = 'no_usable_footage' | 'title_overflow';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// ملفّا الفهم صغيران (توقيت الكلمات وقائمة اللقطات)؛ ما يتجاوز الحد لا يُقرأ إلى الذاكرة
const MAX_INPUT_BYTES = 16 * 1024 * 1024;

/** ما بلغه التحضير: شروط فاشلة (409)، أو مسودة تُدرج بقائمة قراراتها، فاشلةً من فورها إن كان لفشلها سبب. */
export type Prepared =
  | { blocked: string[]; extra: Record<string, unknown> }
  | { blocked: null; sourceFileId: string; edl: ProductionEdl; failure: FailureReason | null; titleText: string; locationText: string | null };

export interface DraftSpec {
  template: ProductionTemplate;
  targetDurationMs: number;
  trigger: 'auto' | 'on_demand';
  requestedBy: string | null;
  regenerateOf: string | null;
  warningCard: boolean;
}

/** ملف الفهم المسجّل لم يعد كما سُجّل: مفقود، أو أكبر من المعقول، أو بصمته غير بصمته. (ومخالفة مخططه `AssemblyInputError`.) */
class InputUnusable extends Error {
  override name = 'InputUnusable';
}

/**
 * المسودة الآلية (ADR 0127): التحضير (قراءة ملفّي الفهم والتحقق من بصمتيهما ثم التجميع الحتمي) والطلب والقائمة والقرار. كل كتابة في
 * معاملة واحدة مع حدثها في Outbox وسطر التدقيق؛ الأحداث معرّفات وحدها، والعنوان والمكان والتفريغ لا تدخل حدثًا ولا تدقيقًا ولا إشعارًا.
 */
@Injectable()
export class ProductionsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async list(p: Principal, materialId: string, limit = 20): Promise<{ items: ProductionDraftDto[]; understanding: ProductionUnderstandingDto | null }> {
    const m = await findScoped(this.db, p, materialId);
    if (!m || !canReviewDrafts(p, m)) throw ApiError.notFound();
    const items = await listDrafts(this.db, materialId, limit);
    const source = await latestOriginal(this.db, materialId);
    const u = isVideoOriginal(source) ? await understandingOf(this.db, source.id) : undefined;
    return { items: items.map((d) => toDraftDto(p, d)), understanding: understandingDto(source, u) };
  }

  async get(p: Principal, materialId: string, productionId: string): Promise<ProductionDraftDetailDto> {
    const m = UUID.test(productionId) ? await findScoped(this.db, p, materialId) : undefined;
    if (!m || !canReviewDrafts(p, m)) throw ApiError.notFound();
    const d = await readDraft(this.db, materialId, productionId);
    if (!d) throw ApiError.notFound();
    return toDraftDetailDto(p, d);
  }

  /**
   * «أنتج مسودة» و«أعد الإنتاج»: القراءة والتجميع قبل المعاملة (ملفان صغيران)، ثم في معاملة واحدة بقفل صف المادة إعادة فحص الشروط
   * وحدّ المسودات غير المنتهية، فالصف وحدثه وسطر تدقيقه. الحساسية لا تمنع الطلب: الموسومة تبدأ مسودتها ببطاقة التحذير.
   */
  async request(p: Principal, materialId: string, body: DraftRequest): Promise<ProductionDraftDto> {
    const template = TEMPLATES[body.template];
    if (body.target_duration_s < template.minS || body.target_duration_s > template.maxS) throw ApiError.validation({ fields: ['/target_duration_s'] });
    const first = await findScoped(this.db, p, materialId);
    if (!first || !canReviewDrafts(p, first)) throw ApiError.notFound();
    if (body.regenerate_of !== undefined) {
      const [of] = await this.db
        .select({ id: productionDrafts.id })
        .from(productionDrafts)
        .where(and(eq(productionDrafts.id, body.regenerate_of), eq(productionDrafts.materialId, materialId)));
      if (!of) throw ApiError.validation({ fields: ['/regenerate_of'] });
    }
    const spec: DraftSpec = {
      template: body.template,
      targetDurationMs: body.target_duration_s * 1000,
      trigger: 'on_demand',
      requestedBy: p.userId,
      regenerateOf: body.regenerate_of ?? null,
      warningCard: sensitivityFlagged(first),
    };
    const prepared = await this.prepare(this.db, first, spec);
    if (prepared.blocked) throw productionNotAllowed(prepared.blocked, prepared.extra);

    return this.db.transaction(async (tx) => {
      // قفل صف المادة يسلسل الطلبات المتزامنة عليها، فيرى العدّ بعده كل مسودة ثُبّتت قبله
      const m = await findScoped(tx, p, materialId, { forUpdate: true });
      if (!m || !canReviewDrafts(p, m)) throw ApiError.notFound();
      const failed = productionStateFailures(m);
      if (failed.length > 0) throw productionNotAllowed(failed);
      const [{ n }] = (await tx
        .select({ n: count() })
        .from(productionDrafts)
        .where(and(eq(productionDrafts.materialId, materialId), inArray(productionDrafts.state, [...UNFINISHED])))) as [{ n: number }];
      if (n >= MAX_UNFINISHED) throw new ApiError(409, 'production_limit_reached', 'This material already has the maximum number of drafts in progress.');
      // الحساسية كما هي ساعة الكتابة: وسمٌ وصل بعد التحضير يضيف البطاقة (التجميع حسب مكانها مسبقًا فيعاد)
      const warningCard = sensitivityFlagged(m);
      const ready = warningCard === spec.warningCard ? prepared : await this.prepare(tx, m, { ...spec, warningCard });
      if (ready.blocked) throw productionNotAllowed(ready.blocked, ready.extra);
      const row = await insertDraft(tx, m, ready, { ...spec, warningCard });
      return toDraftDto(p, (await readDraft(tx, materialId, row!.id))!);
    });
  }

  /**
   * الاعتماد: المسودة الجاهزة غير المقضيّ فيها تصير النسخة المُنتَجة للمادة (ADR 0104): صف `produced` بمفتاح ملف المسودة وبصمته (لا
   * نسخ)، مشتقٌّ منه، ولا انتقال تحريري ولا إصدار جديد. الرفض بسبب مرمّز، وملاحظته على المسودة وحدها لا في حدث ولا تدقيق.
   * القرار نفسه مكررًا يعيد المسودة كما هي؛ والمخالف لما قُضي `409 production_state_conflict`.
   */
  async decide(p: Principal, materialId: string, productionId: string, body: Decision): Promise<ProductionDraftDetailDto> {
    // الاعتماد بلا سبب ولا ملاحظة، والرفض بسببه (ProductionDecision في العقد)
    const misplaced = body.decision === 'approve' ? (['reason', 'note'] as const).filter((k) => body[k] !== undefined) : body.reason === undefined ? ['reason'] : [];
    if (misplaced.length > 0) throw ApiError.validation({ fields: misplaced.map((k) => `/${k}`) });
    if (!UUID.test(productionId)) throw ApiError.notFound();
    return this.db.transaction(async (tx) => {
      const m = await findScoped(tx, p, materialId, { forUpdate: true });
      if (!m || !canReviewDrafts(p, m)) throw ApiError.notFound();
      const [d] = await tx
        .select()
        .from(productionDrafts)
        .where(and(eq(productionDrafts.id, productionId), eq(productionDrafts.materialId, materialId)))
        .for('update');
      if (!d) throw ApiError.notFound();
      const want = body.decision === 'approve' ? 'approved' : 'rejected';
      if (d.review !== 'pending') {
        if (d.review === want) return toDraftDetailDto(p, (await readDraft(tx, materialId, productionId))!);
        throw productionStateConflict(`The draft is already ${d.review}.`);
      }
      if (d.state !== 'ready') throw productionStateConflict(`The draft is ${d.state}.`);
      if (body.decision === 'approve') await approve(tx, p, m, d);
      else await reject(tx, p, d, body);
      return toDraftDetailDto(p, (await readDraft(tx, materialId, productionId))!);
    });
  }

  /**
   * شروط المصدر والفهم والمادة، ثم قراءة `transcript.json` و`shots.json` من حاوية المشتقات ومطابقة بصمتيهما بما سُجّل، ثم التجميع
   * الحتمي. ملف فهم لم يعد كما سُجّل يُبطل حالته في صف الفهم (بتدقيق): اللقطات فشرط `understanding` لا يتحقق بعدها فلا يُعاد
   * كنسه، والتفريغ فتُجمع المسودة من طاقة الصوت بلا ترجمة. الفشل النهائي بعد التجميع سببٌ (`no_usable_footage` و`title_overflow`)
   * يُدرج صفًّا فاشلًا لا يُعاد كنسه؛ وعطل التخزين العابر يرمي فيُعاد لاحقًا.
   */
  async prepare(executor: Executor, m: MaterialRow, spec: Pick<DraftSpec, 'template' | 'targetDurationMs' | 'warningCard'>): Promise<Prepared> {
    const failed: string[] = [];
    const max = this.config.PRODUCTION_MAX_SOURCE_MS;
    const source = await latestOriginal(executor, m.id);
    const video = isVideoOriginal(source);
    const tooLong = video && source.durationMs > max;
    const u = video && !tooLong ? await understandingOf(executor, source.id) : undefined;
    if (!video || tooLong) failed.push('source');
    else if (u?.row?.shotsState !== 'ready' || !u.shots) failed.push('understanding');
    failed.push(...productionStateFailures(m));
    if (failed.length > 0) return { blocked: failed, extra: tooLong ? { max_source_duration_ms: max } : {} };
    const original = source!;
    const understood = u!;

    let shots: ShotsDoc;
    try {
      shots = parseShots(await this.readVerified(understood.shots!));
    } catch (err) {
      if (!unusable(err)) throw err;
      await this.invalidate(m.id, original.id, 'shots');
      return { blocked: ['understanding'], extra: {} };
    }
    let transcript: { fileId: string; sha256: string; doc: TranscriptDoc } | null = null;
    if (understood.row!.transcriptState === 'ready' && understood.transcript) {
      try {
        transcript = { ...ids(understood.transcript), doc: parseTranscript(await this.readVerified(understood.transcript)) };
      } catch (err) {
        if (!unusable(err)) throw err;
        await this.invalidate(m.id, original.id, 'transcript');
      }
    }

    const title = titleSnapshot(m.title);
    const locationText = renderLocation(m.city, m.governorate);
    const edl = assemble({
      template: spec.template,
      targetDurationMs: spec.targetDurationMs,
      warningCard: spec.warningCard,
      hasLocation: locationText !== null,
      source: { fileId: original.id, durationMs: original.durationMs!, startPtsUs: Number(original.startPtsUs ?? 0) },
      transcript,
      shots: { ...ids(understood.shots!), doc: shots },
    });
    // لا مقطع بعد الاستبعاد: لا شيء يُنتج؛ والعنوان الذي لا يتسع للشريط لا يُرسل إلى العامل
    const failure = edl.clips.length === 0 ? 'no_usable_footage' : title.fits ? null : 'title_overflow';
    return { blocked: null, sourceFileId: original.id, edl, failure, titleText: title.text, locationText };
  }

  /**
   * يُبطل حالة ملف فهم لم يعد صالحًا (`failed`) في معاملة قصيرة، مع سطر تدقيق بالمعرّفات وحدها. السجل اسم الخطأ لا رسالته: قد تحمل
   * من نص التفريغ.
   */
  private async invalidate(materialId: string, fileId: string, which: 'shots' | 'transcript'): Promise<void> {
    this.logger.warn({ material_id: materialId, source_file_id: fileId, input: which }, 'understanding input unusable');
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(materialUnderstandings)
        .set(which === 'shots' ? { shotsState: 'failed' } : { transcriptState: 'failed' })
        .where(and(eq(materialUnderstandings.fileId, fileId), eq(which === 'shots' ? materialUnderstandings.shotsState : materialUnderstandings.transcriptState, 'ready')))
        .returning({ fileId: materialUnderstandings.fileId });
      if (row) await audit(tx, null, 'material.understanding_invalidated', materialId, { material_id: materialId, file_id: fileId, result: which });
    });
  }

  /** بايتات كائن من حاوية المشتقات بعد مطابقة حجمه المعقول وبصمته المسجّلة. */
  private async readVerified(o: DerivedObject): Promise<Buffer> {
    const bytes = await readObject(this.storage, this.config.S3_BUCKET_MEDIA, o.storageKey, MAX_INPUT_BYTES);
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== o.sha256) throw new InputUnusable('missing, oversized or sha256 mismatch');
    return bytes;
  }
}

/** الكائن كاملًا ما لم يتجاوز `max` بايت؛ الغائب أو الأكبر null. عطل التخزين العابر يرمي. */
export async function readObject(storage: ObjectStorage, bucket: string, key: string, max: number): Promise<Buffer | null> {
  const head = await storage.head(bucket, key);
  if (!head || head.size > max) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of await storage.read(bucket, key)) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += b.length;
    if (size > max) return null;
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}

/** ملف فهم لا يُستعمل: تغيّر عمّا سُجّل، أو خالف مخططه في العقد. */
const unusable = (err: unknown): boolean => err instanceof InputUnusable || err instanceof AssemblyInputError;

const ids = (o: DerivedObject) => ({ fileId: o.id, sha256: o.sha256 });

/**
 * يُدرج المسودة مع حدثها وتدقيقها في المعاملة الجارية. المسودة الآلية متساوية الأثر على (الأصل، القالب) بالفهرس
 * production_drafts_auto_key: المكررة لا تُدرج ولا تكتب حدثًا، ويعاد undefined. الفاشلة عند التحضير لا تدخل طابور الإنتاج
 * (`production.failed` لا `production.requested`).
 */
export async function insertDraft(tx: Tx, m: MaterialRow, prepared: Extract<Prepared, { blocked: null }>, spec: DraftSpec): Promise<DraftRow | undefined> {
  const failed = prepared.failure !== null;
  const insert = tx.insert(productionDrafts).values({
    materialId: m.id,
    materialVersion: m.version,
    sourceFileId: prepared.sourceFileId,
    template: spec.template,
    aspect: TEMPLATES[spec.template].aspect,
    targetDurationMs: spec.targetDurationMs,
    trigger: spec.trigger,
    regenerateOf: spec.regenerateOf,
    requestedBy: spec.requestedBy,
    warningCard: spec.warningCard,
    titleText: prepared.titleText,
    locationText: prepared.locationText,
    edl: prepared.edl,
    rulesVersion: prepared.edl.rules_version,
    state: failed ? 'failed' : 'requested',
    failureReason: prepared.failure,
    completedAt: failed ? sql`now()` : null,
  } as typeof productionDrafts.$inferInsert);
  const [row] =
    spec.trigger === 'auto'
      ? await insert.onConflictDoNothing({ target: [productionDrafts.sourceFileId, productionDrafts.template], where: sql`trigger = 'auto'` }).returning()
      : await insert.returning();
  if (!row) return undefined;
  const ref = { material_id: m.id, production_id: row.id };
  await audit(tx, spec.requestedBy, 'production_draft.requested', m.id, { ...ref, template: spec.template, trigger: spec.trigger });
  if (failed) {
    await writeOutboxEvent(tx, {
      type: 'production.failed',
      aggregateType: 'material',
      aggregateId: m.id,
      idempotencyKey: `production.failed:${row.id}`,
      actorId: spec.requestedBy,
      payload: { ...ref, failure_reason: prepared.failure! },
    });
    await audit(tx, spec.requestedBy, 'production_draft.failed', m.id, { ...ref, reason_code: prepared.failure! });
  } else {
    await writeOutboxEvent(tx, {
      type: 'production.requested',
      aggregateType: 'material',
      aggregateId: m.id,
      idempotencyKey: `production.requested:${row.id}`,
      actorId: spec.requestedBy,
      payload: { ...ref, source_file_id: prepared.sourceFileId, trigger: spec.trigger, ...(spec.requestedBy ? { requested_by: spec.requestedBy } : {}) },
    });
  }
  return row;
}

async function approve(tx: Tx, p: Principal, m: MaterialRow, d: DraftRow): Promise<void> {
  const failed = approvalFailures(m, d.warningCard);
  if (failed.length > 0) throw productionNotAllowed(failed);
  const [video] = await tx.select().from(materialFiles).where(eq(materialFiles.id, d.fileId!));
  if (!video?.storageKey) throw productionStateConflict('The draft file is missing.');
  const [created] = await tx
    .insert(materialFiles)
    .values({
      materialId: m.id,
      kind: 'produced',
      state: 'verified',
      derivedFromId: video.id,
      storageKey: video.storageKey,
      sizeBytes: video.sizeBytes,
      sha256: video.sha256,
      mimeType: video.mimeType,
      verifiedAt: sql`now()` as never,
      durationMs: video.durationMs,
      startPtsUs: video.startPtsUs,
      width: video.width,
      height: video.height,
      technical: video.technical,
    })
    .onConflictDoNothing({ target: [materialFiles.derivedFromId, materialFiles.kind], where: DERIVED_KIND_UNIQUE })
    .returning({ id: materialFiles.id });
  const producedId =
    created?.id ??
    (await tx.select({ id: materialFiles.id }).from(materialFiles).where(and(eq(materialFiles.derivedFromId, video.id), eq(materialFiles.kind, 'produced'))))[0]!.id;
  await tx
    .update(productionDrafts)
    .set({ review: 'approved', decidedBy: p.userId, decidedAt: sql`now()`, producedFileId: producedId })
    .where(eq(productionDrafts.id, d.id));
  const ref = { material_id: m.id, production_id: d.id };
  await writeOutboxEvent(tx, {
    type: 'production.decided',
    aggregateType: 'material',
    aggregateId: m.id,
    idempotencyKey: `production.decided:${d.id}`,
    actorId: p.userId,
    payload: { ...ref, decision: 'approve', file_id: producedId },
  });
  await audit(tx, p.userId, 'production_draft.approved', m.id, { ...ref, file_id: producedId });
}

async function reject(tx: Tx, p: Principal, d: DraftRow, body: Decision): Promise<void> {
  await tx
    .update(productionDrafts)
    .set({ review: 'rejected', decidedBy: p.userId, decidedAt: sql`now()`, rejectReason: body.reason!, rejectNote: body.note ?? null })
    .where(eq(productionDrafts.id, d.id));
  const ref = { material_id: d.materialId, production_id: d.id };
  await writeOutboxEvent(tx, {
    type: 'production.decided',
    aggregateType: 'material',
    aggregateId: d.materialId,
    idempotencyKey: `production.decided:${d.id}`,
    actorId: p.userId,
    payload: { ...ref, decision: 'reject', reason_code: body.reason! },
  });
  await audit(tx, p.userId, 'production_draft.rejected', d.materialId, { ...ref, reason_code: body.reason! });
}

/** سطر تدقيق على المادة (سجلها): معرّفات ورموز وحدها، لا عنوان ولا مكان ولا ملاحظة. */
export async function audit(tx: Tx, actorId: string | null, action: string, materialId: string, details: Record<string, unknown>): Promise<void> {
  await tx.insert(auditLog).values({ actorId, action, targetType: 'material', targetId: materialId, details, hash: Buffer.alloc(32) });
}
