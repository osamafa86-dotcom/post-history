import { and, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { staffWorkName, workNameFor } from '../common/design-fields';
import type { Executor } from '../database/database.module';
import { materialFiles, materialUnderstandings, productionDrafts } from '../database/schema/schema';
import type { components } from '../generated/api';
import type { Principal } from '../identity/principal';
import { iso } from '../materials/material-store';
import type { ProductionEdl } from './assembly';

export type ProductionDraftDto = components['schemas']['ProductionDraft'];
export type ProductionDraftDetailDto = components['schemas']['ProductionDraftDetail'];
export type ProductionUnderstandingDto = components['schemas']['ProductionUnderstanding'];
export type DraftRow = typeof productionDrafts.$inferSelect;
export type DraftView = DraftRow & { requestedByName: string | null; decidedByName: string | null };

/** الصف مع اسمي العمل لمن طلب ومن قرر (ADR 0035)، بشرط الطاقم نفسه في `staffWorkName`. */
export const draftSelection = {
  ...getTableColumns(productionDrafts),
  requestedByName: staffWorkName(sql`${productionDrafts.requestedBy}`),
  decidedByName: staffWorkName(sql`${productionDrafts.decidedBy}`),
};

export async function readDraft(executor: Executor, materialId: string, productionId: string): Promise<DraftView | undefined> {
  const [row] = await executor
    .select(draftSelection)
    .from(productionDrafts)
    .where(and(eq(productionDrafts.id, productionId), eq(productionDrafts.materialId, materialId)));
  return row as DraftView | undefined;
}

export async function listDrafts(executor: Executor, materialId: string, limit: number): Promise<DraftView[]> {
  return (await executor
    .select(draftSelection)
    .from(productionDrafts)
    .where(eq(productionDrafts.materialId, materialId))
    .orderBy(desc(productionDrafts.requestedAt), desc(productionDrafts.id))
    .limit(limit)) as DraftView[];
}

/** الأصل المتحقق الأحدث للمادة (واحد لكل مادة، ADR 0081) بما تلزمه شروط المصدر. */
export async function latestOriginal(executor: Executor, materialId: string) {
  const [f] = await executor
    .select({
      id: materialFiles.id,
      durationMs: materialFiles.durationMs,
      startPtsUs: materialFiles.startPtsUs,
      technical: materialFiles.technical,
      mediaCheck: materialFiles.mediaCheck,
    })
    .from(materialFiles)
    .where(and(eq(materialFiles.materialId, materialId), eq(materialFiles.kind, 'original'), eq(materialFiles.state, 'verified')))
    .orderBy(desc(materialFiles.verifiedAt), desc(materialFiles.id))
    .limit(1);
  return f;
}
export type OriginalRow = NonNullable<Awaited<ReturnType<typeof latestOriginal>>>;

/** أصل فيه مسار صورة ومدة معروفة، ولم يجد العامل محتواه تالفًا (`media_check`). */
export function isVideoOriginal(f: OriginalRow | undefined): f is OriginalRow & { durationMs: number } {
  return Boolean(f && f.durationMs !== null && f.durationMs > 0 && f.mediaCheck === null && typeof (f.technical as Record<string, unknown> | null)?.video_codec === 'string');
}

export interface DerivedObject {
  id: string;
  storageKey: string;
  sha256: string;
}

/** صف الفهم ومشتقّا التفريغ واللقطات المسجّلان للأصل (الأحدث إن تعددا). */
export async function understandingOf(executor: Executor, sourceFileId: string) {
  const [u] = await executor.select().from(materialUnderstandings).where(eq(materialUnderstandings.fileId, sourceFileId));
  const files = await executor
    .select({ id: materialFiles.id, kind: materialFiles.kind, storageKey: materialFiles.storageKey, sha256: materialFiles.sha256 })
    .from(materialFiles)
    .where(and(eq(materialFiles.derivedFromId, sourceFileId), eq(materialFiles.state, 'verified'), inArray(materialFiles.kind, ['transcript', 'shots'])))
    .orderBy(desc(materialFiles.createdAt), desc(materialFiles.id));
  const pick = (kind: string): DerivedObject | undefined => {
    const f = files.find((x) => x.kind === kind && x.storageKey && x.sha256);
    return f ? { id: f.id, storageKey: f.storageKey!, sha256: f.sha256!.toString('hex') } : undefined;
  };
  return { row: u, transcript: pick('transcript'), shots: pick('shots') };
}
export type Understanding = Awaited<ReturnType<typeof understandingOf>>;

/**
 * حالة الفهم الآلي للأصل كما تعرضها اللوحة: من بلاغ العامل إن وصل، وإلا مما سُجّل من مشتقاته حتى الآن (`pending` لما لم يُسجَّل).
 * `null` حين لا أصل فيديو متحققًا للمادة.
 */
export function understandingDto(source: OriginalRow | undefined, u: Understanding | undefined): ProductionUnderstandingDto | null {
  if (!isVideoOriginal(source) || !u) return null;
  if (u.row) {
    return {
      transcript: u.row.transcriptState as ProductionUnderstandingDto['transcript'],
      shots: u.row.shotsState as ProductionUnderstandingDto['shots'],
    };
  }
  return { transcript: u.transcript ? 'ready' : 'pending', shots: u.shots ? 'ready' : 'pending' };
}

function edlSummary(edl: ProductionEdl): ProductionDraftDto['edl_summary'] {
  return {
    soundbites: edl.clips.filter((c) => c.role === 'soundbite').length,
    b_roll: edl.clips.filter((c) => c.role === 'b_roll').length,
    excluded: edl.excluded.length,
  };
}

/**
 * المسودة كما في العقد. اسما العمل لمن طلب ومن حسم (ADR 0035) لمن يرى أسماء العمل، و`null` لغيره ولمن لا اسم له وللمسودة الآلية
 * (بلا طالب). والجهارة المقيسة للجاهزة وحدها، و`null` قيمها حين لم تُقس (صمت).
 */
export function toDraftDto(p: Principal, d: DraftView): ProductionDraftDto {
  const measured = (v: string | null) => (v === null ? null : Number(v));
  return {
    id: d.id,
    material_id: d.materialId,
    material_version: d.materialVersion,
    source_file_id: d.sourceFileId,
    template: d.template as ProductionDraftDto['template'],
    aspect: d.aspect as ProductionDraftDto['aspect'],
    target_duration_ms: d.targetDurationMs,
    trigger: d.trigger as ProductionDraftDto['trigger'],
    regenerate_of: d.regenerateOf,
    requested_by: d.requestedBy,
    requested_by_name: workNameFor(p, d.requestedByName),
    warning_card: d.warningCard,
    title_text: d.titleText,
    state: d.state as ProductionDraftDto['state'],
    failure_reason: d.failureReason as ProductionDraftDto['failure_reason'],
    review: d.review as ProductionDraftDto['review'],
    decided_by: d.decidedBy,
    decided_by_name: workNameFor(p, d.decidedByName),
    decided_at: iso(d.decidedAt),
    reject_reason: d.rejectReason as ProductionDraftDto['reject_reason'],
    reject_note: d.rejectNote,
    file_id: d.fileId,
    cover_file_id: d.coverFileId,
    produced_file_id: d.producedFileId,
    output_duration_ms: d.outputDurationMs,
    loudness:
      d.state === 'ready' && d.loudnessNormalized !== null
        ? { integrated_lufs: measured(d.loudnessILufs), true_peak_dbtp: measured(d.loudnessTpDbtp), normalized: d.loudnessNormalized }
        : null,
    requested_at: iso(d.requestedAt)!,
    started_at: iso(d.startedAt),
    completed_at: iso(d.completedAt),
    edl_summary: edlSummary(d.edl as ProductionEdl),
  };
}

export function toDraftDetailDto(p: Principal, d: DraftView): ProductionDraftDetailDto {
  return { ...toDraftDto(p, d), edl: d.edl as ProductionDraftDetailDto['edl'] };
}
