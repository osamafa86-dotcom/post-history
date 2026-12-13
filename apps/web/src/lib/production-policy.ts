import type { Material, ProductionDecision, ProductionDraft, ProductionDraftRequest, ProductionRejectReason, ProductionTemplate, ProductionUnderstanding, RoleName } from "./types";
import { dateTime, uuid } from "./query";
import { veiled } from "./sensitivity";
import { workName } from "./work-name";
import { renderPollMs, titleLinePattern } from "./render-policy";

/**
 * المسودة الآلية (ADR 0127، الخطة «الإنتاج الذاتي للمواد»): ما يقرّره الويب قبل الطلب وبعده. تجميع آلي بقواعد ثابتة من الأصل، مسودة حتى
 * يعتمدها منتج، فلا قص ولا ترتيب ولا خط زمني في الويب («لا محرر»): اعتماد أو رفض بسبب أو إعادة إنتاج بقالب ومدة. القيم من العقد، واختبار
 * التطابق (`contract-drift.test.ts`) يقارنها به.
 */
export const productionRoles = ["supervisor", "producer", "editor_in_chief"] as const satisfies readonly RoleName[];
/**
 * كلام المقتطفات من التفريغ لأدوار تعديل المادة من أدوار المراجعة وحدها (threat-model §9.1، قرار المنسّق 2026-12-12): المشرف ورئيس التحرير.
 * المنتج يراجع المسودة ولا يقرأ التفريغ؛ والخادم هو الحكم (رابط التفريغ `404` لغيرهم).
 */
export const speechRoles = ["supervisor", "editor_in_chief"] as const satisfies readonly RoleName[];
export const productionTemplates = ["news_report", "vertical_story"] as const satisfies readonly ProductionTemplate[];
export const templateAspect = { news_report: "horizontal", vertical_story: "vertical" } as const satisfies Record<ProductionTemplate, ProductionDraft["aspect"]>;
/** المدة المستهدفة بالثواني لكل قالب، تشمل المقدمة والخاتمة وبطاقة التحذير؛ والحوار يُفتح على وسطها. */
export const durationBounds = { news_report: { min: 60, max: 120, initial: 90 }, vertical_story: { min: 30, max: 60, initial: 45 } } as const satisfies Record<ProductionTemplate, { min: number; max: number; initial: number }>;
export const productionStates = ["requested", "rendering", "ready", "failed"] as const satisfies readonly ProductionDraft["state"][];
export const productionReviews = ["pending", "approved", "rejected"] as const satisfies readonly ProductionDraft["review"][];
export const productionFailures = ["source_unavailable", "no_usable_footage", "title_overflow", "render_failed"] as const;
export const productionTriggers = ["auto", "on_demand"] as const satisfies readonly ProductionDraft["trigger"][];
export const rejectReasons = ["wrong_selection", "poor_quality", "captions_wrong", "duration", "sensitive_content", "title_or_location", "other"] as const satisfies readonly ProductionRejectReason[];
export const noteMax = 500, titleMax = 80;
/** المسودات غير المنتهية (`requested` أو `rendering`) لكل مادة؛ الرابعة `409 production_limit_reached`. */
export const productionLimit = 3;
/** الشروط الفاشلة في `details.failed` لردّ `409 production_not_allowed` على الطلب والقرار. */
export const productionConditions = ["source", "understanding", "editorial_state", "rights_state", "warning_card"] as const;
export type ProductionCondition = (typeof productionConditions)[number];
export const understandingTranscript = ["ready", "no_audio", "failed", "disabled", "pending"] as const satisfies readonly ProductionUnderstanding["transcript"][];
export const understandingShots = ["ready", "failed", "pending"] as const satisfies readonly ProductionUnderstanding["shots"][];
/** رموز قائمة القص المغلقة في `production-edl.json`؛ رمز لا تعرفه الواجهة يُعرض بكلمة عامة ولا يُسقط سطره. */
export const clipRoles = ["soundbite", "b_roll"] as const;
export const clipReasons = ["soundbite_whole", "voiced_range", "shortest_soundbite", "best_remaining_shot", "chronological", "merged"] as const;
export const exclusionReasons = ["silence", "shaky", "blurry", "overexposed", "underexposed", "repeated_shot", "repeated_take", "false_start", "too_short", "poor_visual", "over_budget"] as const;
export const speechSources = ["transcript", "audio_energy"] as const;
export const edlNotes = ["short_source", "no_speech", "no_shot_boundaries", "soundbite_over_body", "quality_unknown", "no_audio_signal"] as const;
/** الاستطلاع كإيقاع نسخ القالب: ما دامت مسودة في الطابور أو قيد الإنتاج، أو الفهم الآلي جارٍ. */
export const productionPollMs = renderPollMs;

export type ClipRole = (typeof clipRoles)[number];
export type ClipReason = (typeof clipReasons)[number];
export type ExclusionReason = (typeof exclusionReasons)[number];
export type SpeechSource = (typeof speechSources)[number];
/** قائمة القص كما تصل المتصفح: ما يُعرض وحده، بلا معرّفات ملفات ولا بصمات ولا نص (الكلام في مسار مستقل لأدوار التعديل). */
export type SafeClip = { index: number; role: ClipRole; in_ms: number; out_ms: number; at_ms: number; reasons: ClipReason[]; quality_note: boolean };
export type SafeExclusion = { in_ms: number; out_ms: number; reason: ExclusionReason | null };
export type SafeEdl = {
  template: ProductionTemplate; speech_source: SpeechSource; target_duration_ms: number; duration_ms: number | null; source_duration_ms: number | null;
  clips: SafeClip[]; excluded: SafeExclusion[]; warning_card: boolean; captions: boolean; loudness_target_lufs: number | null; notes: (typeof edlNotes)[number][];
};
/** المسودة كما يمرّرها الـBFF: لقطة العنوان `null` حين يغيب الحقل من ردّ الخادم. */
export type SafeDraft = Omit<ProductionDraft, "title_text"> & { title_text: string | null };
export type SafeDetail = SafeDraft & { edl: SafeEdl | null };
export type DraftList = { items: SafeDraft[]; understanding: ProductionUnderstanding | null };

const listed = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);
const time = (value: unknown) => typeof value === "string" && dateTime.test(value) && Number.isFinite(Date.parse(value));
const id = (value: unknown) => typeof value === "string" && uuid.test(value);
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value);
/** قيمة اختيارية: `null` إن غابت، وقيمتها إن صحّت، و`undefined` إن خالفت العقد فيُسقط الصفّ. */
const optional = <T>(value: unknown, test: (v: unknown) => boolean) => (value === null || value === undefined ? null : test(value) ? value as T : undefined);
const forbidden = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;
const codePoints = (value: string) => Array.from(value).length;
const text = (max: number) => (value: unknown) => typeof value === "string" && codePoints(value) >= 1 && codePoints(value) <= max && !forbidden.test(value);

/** صفّ المسودة بقائمة بيضاء؛ وما خالف العقد يُسقط الصفّ كله (فشل مغلق). الأسماء والعنوان حقول اختيارية: غيابها لا يُسقطه. */
export function safeDraft(item: ProductionDraft): SafeDraft | null {
  const value = item as Partial<ProductionDraft> & Record<string, unknown>;
  const ids = { regenerate_of: optional<string>(value.regenerate_of, id), requested_by: optional<string>(value.requested_by, id), decided_by: optional<string>(value.decided_by, id), file_id: optional<string>(value.file_id, id), cover_file_id: optional<string>(value.cover_file_id, id), produced_file_id: optional<string>(value.produced_file_id, id) };
  const times = { started_at: optional<string>(value.started_at, time), completed_at: optional<string>(value.completed_at, time), decided_at: optional<string>(value.decided_at, time) };
  const failure = optional<ProductionDraft["failure_reason"]>(value.failure_reason, v => listed(productionFailures, v)), reason = optional<ProductionRejectReason>(value.reject_reason, v => listed(rejectReasons, v));
  const note = optional<string>(value.reject_note, v => typeof v === "string" && codePoints(v) <= noteMax), output = optional<number>(value.output_duration_ms, count);
  // الاسمان ولقطة العنوان للعرض وحده: قيمة لا تصح تُعرض كأنها غائبة (اسم الحساب البديل، وموازنة الإصدار)، ولا تُسقط الصفّ.
  const names = { requested_by_name: workName(value.requested_by_name), decided_by_name: workName(value.decided_by_name) };
  const title = text(titleMax)(value.title_text) ? value.title_text as string : null;
  // الجهارة المقيسة: كل قيمة عدد أو `null` (لم تُقس، كمسودة بلا صوت)، وحالة التطبيع منطقية.
  const loud = value.loudness, measured = (v: unknown) => v === null || finite(v);
  const loudness = loud === null || loud === undefined ? null : typeof loud === "object" && measured(loud.integrated_lufs) && measured(loud.true_peak_dbtp) && typeof loud.normalized === "boolean"
    ? { integrated_lufs: loud.integrated_lufs, true_peak_dbtp: loud.true_peak_dbtp, normalized: loud.normalized } : undefined;
  const summary = value.edl_summary, edlSummary = summary && typeof summary === "object" && count(summary.soundbites) && count(summary.b_roll) && count(summary.excluded) ? { soundbites: summary.soundbites, b_roll: summary.b_roll, excluded: summary.excluded } : undefined;
  if (![value.id, value.material_id, value.source_file_id].every(id) || !Number.isSafeInteger(value.material_version) || Number(value.material_version) < 1 || !listed(productionTemplates, value.template)
    || value.aspect !== templateAspect[value.template] || !Number.isSafeInteger(value.target_duration_ms) || !listed(productionTriggers, value.trigger) || typeof value.warning_card !== "boolean"
    || !listed(productionStates, value.state) || !listed(productionReviews, value.review) || !time(value.requested_at) || !edlSummary
    || [...Object.values(ids), ...Object.values(times), failure, reason, note, output, loudness].includes(undefined)) return null;
  return {
    id: value.id!, material_id: value.material_id!, material_version: value.material_version!, source_file_id: value.source_file_id!, template: value.template, aspect: value.aspect,
    target_duration_ms: value.target_duration_ms!, trigger: value.trigger, regenerate_of: ids.regenerate_of ?? null, requested_by: ids.requested_by ?? null, requested_by_name: names.requested_by_name ?? null,
    warning_card: value.warning_card, title_text: title ?? null, state: value.state, failure_reason: failure ?? null, review: value.review,
    decided_by: ids.decided_by ?? null, decided_by_name: names.decided_by_name ?? null, decided_at: times.decided_at ?? null, reject_reason: reason ?? null, reject_note: note ?? null,
    file_id: ids.file_id ?? null, cover_file_id: ids.cover_file_id ?? null, produced_file_id: ids.produced_file_id ?? null, output_duration_ms: output ?? null, loudness: loudness ?? null,
    requested_at: value.requested_at!, started_at: times.started_at ?? null, completed_at: times.completed_at ?? null, edl_summary: edlSummary,
  };
}

/** حالة الفهم الآلي لأصل المادة: قيمتان من قائمتيهما، أو `null` (لا أصل فيديو متحقق، أو ردّ لا يحمل الحقل). */
export function safeUnderstanding(value: unknown): ProductionUnderstanding | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  return listed(understandingTranscript, record.transcript) && listed(understandingShots, record.shots) ? { transcript: record.transcript, shots: record.shots } : null;
}

const range = (value: Record<string, unknown>) => Number.isSafeInteger(value.in_ms) && Number.isSafeInteger(value.out_ms) && Number(value.in_ms) >= 0 && Number(value.out_ms) > Number(value.in_ms);
const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);
/** حدود قائمة القص في المتصفح؛ ما زاد عنها قائمة لا تُعرض (الخوارزمية تنتج أقل بكثير). */
export const edlLimits = { clips: 400, excluded: 1000 };

/**
 * قائمة القص (`production-edl.json`) كما تُعرض: المقاطع بأدوارها وأسبابها وتوقيتاتها على الأصل، والمستبعد بسببه، وما قيس. لا معرّفات ملفات ولا
 * بصمات ولا كلام. ما خالف الشكل يُسقط القائمة كلها (`null`)، فتقول الواجهة إنها غير متاحة ولا تعرض نصفها.
 */
export function safeEdl(value: unknown): SafeEdl | null {
  const edl = record(value);
  if (!edl || edl.format_version !== 1 || !listed(productionTemplates, edl.template) || !listed(speechSources, edl.speech_source) || !Number.isSafeInteger(edl.target_duration_ms)) return null;
  if (!Array.isArray(edl.clips) || !Array.isArray(edl.excluded) || edl.clips.length > edlLimits.clips || edl.excluded.length > edlLimits.excluded) return null;
  const clips: SafeClip[] = [];
  for (const raw of edl.clips) {
    const clip = record(raw);
    if (!clip || !range(clip) || !Number.isSafeInteger(clip.index) || !Number.isSafeInteger(clip.at_ms) || Number(clip.at_ms) < 0 || !listed(clipRoles, clip.role) || !Array.isArray(clip.reasons)) return null;
    clips.push({ index: Number(clip.index), role: clip.role, in_ms: Number(clip.in_ms), out_ms: Number(clip.out_ms), at_ms: Number(clip.at_ms), reasons: clipReasons.filter(reason => (clip.reasons as unknown[]).includes(reason)), quality_note: typeof clip.quality_note === "string" && clip.quality_note.length > 0 });
  }
  const excluded: SafeExclusion[] = [];
  for (const raw of edl.excluded) {
    const item = record(raw);
    if (!item || !range(item)) return null;
    excluded.push({ in_ms: Number(item.in_ms), out_ms: Number(item.out_ms), reason: listed(exclusionReasons, item.reason) ? item.reason : null });
  }
  const output = record(edl.output), inputs = record(edl.inputs), overlays = record(edl.overlays), finishing = record(edl.finishing), captions = record(overlays?.captions);
  return {
    template: edl.template, speech_source: edl.speech_source, target_duration_ms: Number(edl.target_duration_ms),
    duration_ms: count(output?.duration_ms) ? Number(output!.duration_ms) : null, source_duration_ms: count(inputs?.source_duration_ms) ? Number(inputs!.source_duration_ms) : null,
    clips: clips.sort((a, b) => a.at_ms - b.at_ms), excluded: excluded.sort((a, b) => a.in_ms - b.in_ms),
    warning_card: overlays?.warning_card === true, captions: captions?.burned_in === true && edl.speech_source === "transcript",
    loudness_target_lufs: finite(finishing?.loudness_target_lufs) ? Number(finishing!.loudness_target_lufs) : null,
    notes: Array.isArray(edl.notes) ? edlNotes.filter(note => (edl.notes as unknown[]).includes(note)) : [],
  };
}

/** التحقق في الـBFF قبل الخادم: القالب والمدة ضمن حدّيه ومعرّف المسودة السابقة إن وُجد، ولا مفتاح غيرها؛ والجسم يُعاد بناؤه منها. */
export function draftInput(body: Record<string, unknown>): ProductionDraftRequest | null {
  if (Object.keys(body).some(key => !["template", "target_duration_s", "regenerate_of"].includes(key)) || !listed(productionTemplates, body.template)) return null;
  const bounds = durationBounds[body.template], seconds = body.target_duration_s;
  if (!Number.isSafeInteger(seconds) || Number(seconds) < bounds.min || Number(seconds) > bounds.max) return null;
  if (body.regenerate_of !== undefined && !id(body.regenerate_of)) return null;
  return { template: body.template, target_duration_s: Number(seconds), ...(body.regenerate_of !== undefined ? { regenerate_of: body.regenerate_of as string } : {}) };
}

/** قاعدة `ProductionRejectNote` في العقد (قاعدة سطر العنوان نفسها): لا مسافة في الطرفين، ولا محارف تحكّم (ومنها فاصل السطر) ولا اتجاه. */
const noteRule = new RegExp(titleLinePattern, "u");
export const validNote = (value: unknown): value is string => typeof value === "string" && codePoints(value) >= 1 && codePoints(value) <= noteMax && noteRule.test(value);
/** الملاحظة كما تُرسل: فواصل الأسطر والمسافات المتتالية مسافة واحدة، بلا محارف تحكّم ولا اتجاه، ومقصوصة الطرفين. */
const noteStrip = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
export const cleanNote = (value: string) => value.replace(noteStrip, " ").replace(/\s+/gu, " ").trim();

/** القرار: الاعتماد وحده بلا سبب ولا ملاحظة، أو الرفض بسبب من القائمة وملاحظة اختيارية بقاعدة العقد (1–500 نقطة ترميز). */
export function decisionInput(body: Record<string, unknown>): ProductionDecision | null {
  const keys = Object.keys(body);
  if (body.decision === "approve") return keys.length === 1 ? { decision: "approve" } : null;
  if (body.decision !== "reject" || keys.some(key => !["decision", "reason", "note"].includes(key)) || !listed(rejectReasons, body.reason)) return null;
  if (body.note !== undefined && !validNote(body.note)) return null;
  return { decision: "reject", reason: body.reason, ...(body.note !== undefined ? { note: body.note as string } : {}) };
}

/** تفاصيل `409 production_not_allowed` الآلية وحدها: الشروط من قائمتها. */
export function productionDetails(value: unknown): { failed: ProductionCondition[] } {
  const details = record(value) ?? {};
  return { failed: Array.isArray(details.failed) ? productionConditions.filter(c => (details.failed as unknown[]).includes(c)) : [] };
}

export type DraftForm = { template: ProductionTemplate; seconds: string };
/** الحوار ابتداءً على التقرير الإخباري بوسط مدته، أو مملوءًا بقالب المسودة التي يُعاد إنتاجها ومدتها. */
export function initialForm(from?: Pick<ProductionDraft, "template" | "target_duration_ms">): DraftForm {
  if (from) return { template: from.template, seconds: String(Math.round(from.target_duration_ms / 1000)) };
  return { template: productionTemplates[0], seconds: String(durationBounds.news_report.initial) };
}
/** المدة المكتوبة عدد صحيح ضمن حدّي القالب، وإلا `null`. */
export function formSeconds(form: DraftForm): number | null {
  const bounds = durationBounds[form.template];
  if (!/^\d{1,4}$/.test(form.seconds.trim())) return null;
  const value = Number(form.seconds.trim());
  return value >= bounds.min && value <= bounds.max ? value : null;
}
/** جسم الطلب كما في `ProductionDraftRequest` وحده. */
export function draftRequest(form: DraftForm, regenerateOf?: string): ProductionDraftRequest | null {
  const seconds = formSeconds(form);
  return seconds === null ? null : { template: form.template, target_duration_s: seconds, ...(regenerateOf ? { regenerate_of: regenerateOf } : {}) };
}
/** تبديل القالب يُبقي المدة إن وقعت في حدّيه الجديدين، وإلا يضعها على وسطهما. */
export function switchTemplate(form: DraftForm, template: ProductionTemplate): DraftForm {
  const seconds = formSeconds({ ...form, template });
  return { template, seconds: seconds === null ? String(durationBounds[template].initial) : form.seconds };
}

export const unfinished = <T extends Pick<ProductionDraft, "state">>(items: readonly T[]) => items.filter(item => item.state === "requested" || item.state === "rendering");
export const understandingPending = (value: ProductionUnderstanding | null) => !!value && (value.shots === "pending" || value.transcript === "pending");
/** هل يُعاد الطلب؟ ما دامت مسودة غير منتهية، أو الفهم الآلي جارٍ (فتظهر المسودة الآلية حين تُطلب). */
export const shouldPollDrafts = (list: DraftList) => unfinished(list.items).length > 0 || understandingPending(list.understanding);

export type DraftView = "requested" | "rendering" | "failed" | "pending" | "approved" | "rejected";
/** حالة المسودة كما تُقال: الإنتاج أولًا، ثم المراجعة حين تجهز. */
export const draftView = (draft: Pick<ProductionDraft, "state" | "review">): DraftView => draft.state === "ready" ? draft.review : draft.state;
/** المسودة المعروضة: المختارة إن بقيت في القائمة، وإلا أحدث مسودة جاهزة تنتظر المراجعة، وإلا الأحدث. */
export function chosenDraft<T extends Pick<ProductionDraft, "id" | "state" | "review">>(items: readonly T[], selected: string | null): T | null {
  return items.find(item => item.id === selected) ?? items.find(item => item.state === "ready" && item.review === "pending") ?? items[0] ?? null;
}

/** المادة موسومة بالحساسية (أو حقلها مشوّه، فشل مغلق): لا مسودة آلية، وعند الطلب تبدأ ببطاقة تحذير. «لم تُحدَّد» تُنتج عادية. */
export const flagged = (material: Pick<Material, "sensitivity">) => veiled(material.sensitivity);
/** القرار يُمنع حين لا تتفق بطاقة التحذير مع وسم الحساسية الآن (الخادم يردّ `409`)؛ والواجهة تقول ذلك قبل النقر. */
export const cardMismatch = (draft: Pick<ProductionDraft, "warning_card">, material: Pick<Material, "sensitivity">) => flagged(material) && !draft.warning_card;

const cleanTitle = (value: string) => value.replace(new RegExp(forbidden.source, "gu"), "").trim();
/**
 * تغيّر ما يُطبع في الشريط السفلي منذ المسودة: لقطة العنوان فيها (`title_text`) غير عنوان المادة الآن. بلا لقطة العنوان (ردّ قديم) يُقال تغيّر
 * المادة نفسها حين يتقدّم إصدارها؛ فالإصدار يرتفع مع تعديلات غير العنوان أيضًا.
 */
export function changedSince(draft: Pick<ProductionDraft, "material_version"> & { title_text?: string | null }, material: Pick<Material, "title" | "version">): "title" | "material" | null {
  if (typeof draft.title_text === "string" && draft.title_text) return cleanTitle(draft.title_text) === cleanTitle(material.title) ? null : "title";
  return draft.material_version < material.version ? "material" : null;
}

/** مدة المسودة الفعلية: المقيسة بعد الإنتاج، أو المحسوبة في قائمة القص قبله؛ `null` إن لم تُعرف. */
export const draftDuration = (draft: Pick<ProductionDraft, "output_duration_ms">, edl: Pick<SafeEdl, "duration_ms"> | null) => draft.output_duration_ms ?? edl?.duration_ms ?? null;
/**
 * أقصر من فرق لا تسدّه لقطة تغطية (أقصرها 1500 م ث في قواعد التجميع)، فالنقص أقل منه حشو لا يُضاف ولا يُقال عنه شيء.
 */
export const shortfallMs = 2000;
/**
 * المسودة أقصر من مدتها المستهدفة لأن الكلام متصل: المجمِّع لا يضع لقطات تغطية فوق الكلام ولا في وقفة حتى 5 ث، فقد تقصر عن الهدف بل
 * عن حدّ القالب الأدنى. لا يُقال ذلك حين يقول التجميع إن الأصل نفسه أقصر من حدّ القالب (`short_source`)، فذاك سببه.
 */
export function shorterThanTarget(draft: Pick<ProductionDraft, "output_duration_ms" | "target_duration_ms">, edl: Pick<SafeEdl, "duration_ms" | "notes"> | null) {
  const duration = draftDuration(draft, edl);
  return duration !== null && draft.target_duration_ms - duration >= shortfallMs && !edl?.notes.includes("short_source");
}

/** موضع على الأصل بالعُشر: «م:ث.ع» أو «س:دد:ثث.ع»، أرقام لاتينية. */
export function edlTime(ms: number) {
  const tenths = Math.max(0, Math.round(ms / 100)), seconds = Math.floor(tenths / 10), h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${h ? `${h}:${pad(m)}` : String(m).padStart(2, "0")}:${pad(s)}.${tenths % 10}`;
}
/** مدة بالثواني بخانة عشرية واحدة. */
export const secondsText = (ms: number) => (Math.round(ms / 100) / 10).toFixed(1);

export type SpeechClip = { index: number; text: string };
export const speechLimits = { bytes: 8 * 1024 * 1024, clipText: 4000 };
/**
 * كلام المقتطفات من `transcript.json` (v1، ثوانٍ على خط الأصل الزمني): كلمات كل مقتطف صوتي في قائمة القص وحدها، بمنتصف الكلمة داخل حدّيه،
 * ولا شيء من بقية التفريغ. النص بلا محارف تحكم ولا اتجاه، وبحدّ لكل مقتطف. وثيقة لا تُقرأ `null`.
 */
export function soundbiteSpeech(doc: unknown, clips: readonly Pick<SafeClip, "index" | "role" | "in_ms" | "out_ms">[]): SpeechClip[] | null {
  const transcript = record(doc);
  if (!transcript || !Array.isArray(transcript.segments)) return null;
  const words: { mid: number; text: string }[] = [];
  for (const segment of transcript.segments) {
    const list = record(segment)?.words;
    if (!Array.isArray(list)) return null;
    for (const raw of list) {
      const word = record(raw);
      if (!word || !finite(word.start) || !finite(word.end) || typeof word.text !== "string") return null;
      const clean = word.text.replace(new RegExp(forbidden.source, "gu"), "").replace(/\s+/gu, " ").trim();
      if (clean) words.push({ mid: (Number(word.start) + Number(word.end)) * 500, text: clean });
    }
  }
  return clips.filter(clip => clip.role === "soundbite").map(clip => {
    const joined = words.filter(word => word.mid >= clip.in_ms && word.mid <= clip.out_ms).map(word => word.text).join(" ");
    return { index: clip.index, text: Array.from(joined).slice(0, speechLimits.clipText).join("") };
  });
}
