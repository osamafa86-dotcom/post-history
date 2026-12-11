import type { Field, Form, Material, Me, Permission, Values, Notification, TransitionRecord, NewsroomDashboard } from "./types";
import { sensitivityState } from "./sensitivity";
import { internalNames, workName } from "./work-name";
import { uuid, states } from "./query";
import { knownType, titledTypes } from "./notification-kind";
import { validMaterialTags } from "./tag-policy";

export function mayReadField(field: Field, permissions: Permission[]) {
  return (!field.sensitive || permissions.includes("protected_source:read")) &&
    (field.type !== "location" || permissions.includes("sensitive_location:read"));
}
export function redactValues(values: Values, form: Form | undefined, permissions: Permission[], redacted: string[] = []): Values {
  const allowed = form?.fields.filter(f => mayReadField(f, permissions) && !redacted.includes(f.key)).map(f => f.key) ?? [];
  return Object.fromEntries(allowed.filter(k => Object.hasOwn(values, k)).map(k => [k, values[k]]));
}
/**
 * ما يعرفه المتصفح عن صاحب الجلسة بقائمة بيضاء: اسم عمله الداخلي ومكتبه (سطر الحساب في الشريط)، وعلَم الجلسة المقيّدة بعد إعادة التعيين
 * (فتُشرح له بدل «خارج صلاحيات دورك»). كل حقل يمرّ بصيغته من العقد وحدها، وما عداها يُحذف.
 */
export function safeMe(me: Me): Me {
  // اسم العمل للطاقم وحده (ADR 0035): حساب المراسل والمشتري لا يحمله إلى المتصفح.
  const name = internalNames(me) ? workName(me.work_name) : null;
  return {
    user_id: me.user_id, email: me.email, roles: me.roles, permissions: me.permissions, totp_enabled: me.totp_enabled,
    ...(me.organization_id ? { organization_id: me.organization_id } : {}),
    ...(name ? { work_name: name } : {}),
    ...(typeof me.office_id === "string" && uuid.test(me.office_id) ? { office_id: me.office_id } : {}),
    ...(me.credential_reset_required === true ? { credential_reset_required: true } : {}),
  };
}
export function safeForm<T extends Form>(form: T, permissions: Permission[]): T {
  return { ...form, fields: form.fields.filter(field => mayReadField(field, permissions)) };
}
/**
 * الأعلام الثلاثة كما هي إن كانت كلها منطقية، و`null` كما هو («لم تُحدَّد»، ADR 0126)؛ وإلا يُحذف الحقل من الردّ (فشل مغلق)، فيقرؤه
 * المتصفح «غير معروف» ولا يطمئن عن بيانات غائبة، ولا يرمي الـBFF على مادة ناقصة.
 */
export function safeSensitivity(value: unknown): Material["sensitivity"] | undefined {
  if (value === null) return null;
  const state = sensitivityState(value);
  return state.known ? { minors: state.flags.includes("minors"), injured: state.flags.includes("injured"), graphic: state.flags.includes("graphic") } : undefined;
}
/** مصدر المشتق إن أعاده الخادم: معرّف ملف أو null وحدهما، فتعرف المعاينة ما صنعه الخادم (`serverMade`). غير ذلك لا يمر. */
function derivedFrom(file: Material["files"][number]): { derived_from_id?: string | null } {
  const source = (file as Material["files"][number] & { derived_from_id?: unknown }).derived_from_id;
  return source === null || (typeof source === "string" && uuid.test(source)) ? { derived_from_id: source } : {};
}
/** نتيجة فحص العامل لمحتوى الأصل (ملحق (ب) على ADR 0092): القيمة المعدودة `invalid` وحدها تمر؛ غيرها يُحذف فيُقرأ «لم يُفحص». */
function mediaCheck(file: Material["files"][number]): { media_check?: "invalid" } {
  return (file as { media_check?: unknown }).media_check === "invalid" ? { media_check: "invalid" } : {};
}
export function safeMaterial(material: Material, permissions: Permission[], form?: Form, internal = false): Material {
  // قائمة بيضاء تمنع انتقال حقول جديدة غير مراجعة إلى المتصفح؛ GPS writeOnly في العقد الحالي.
  return {
    id: material.id, version: material.version, row_version: material.row_version, reporter_id: material.reporter_id, office_id: material.office_id,
    reserved_by: material.reserved_by, reserved_at: material.reserved_at,
    ...(internal ? { reserved_by_name: workName(material.reserved_by_name), acknowledgement_due_at: material.acknowledgement_due_at } : {}),
    contributors: material.contributors?.map(({ user_id, role, share_percent }) => ({ user_id, role, share_percent })),
    title: material.title, material_types: material.material_types, governorate: material.governorate, city: material.city,
    shot_at: material.shot_at, priority: material.priority,
    sensitivity: safeSensitivity(material.sensitivity) as Material["sensitivity"],
    display_name: { mode: material.display_name.mode, pseudonym: material.display_name.mode === "pseudonym" ? material.display_name.pseudonym : null },
    form_version: material.form_version, dynamic_fields: redactValues(material.dynamic_fields, form, permissions, material.redacted_field_keys),
    technical_state: material.technical_state, editorial_state: material.editorial_state, rights_state: material.rights_state,
    created_at: material.created_at, updated_at: material.updated_at,
    files: material.files.map(f => ({ id: f.id, kind: f.kind, state: f.state, mime_type: f.mime_type, size_bytes: Number.isSafeInteger(f.size_bytes) ? f.size_bytes : null, duration_ms: f.duration_ms,
      width: f.width, height: f.height, receipt_number: f.receipt_number, created_at: f.created_at, verified_at: f.verified_at, ...derivedFrom(f), ...mediaCheck(f) })),
    redacted_field_keys: material.redacted_field_keys ?? [],
    // الوسوم بقاعدة العقد وحدها (ADR 0086)، والمصغّرة معرّف ملف يجلبه الـBFF من مساره (ADR 0104، 0105)؛ غير ذلك لا يمر.
    ...(validMaterialTags(material.tags) ? { tags: [...material.tags] } : {}),
    thumbnail_file_id: typeof material.thumbnail_file_id === "string" && uuid.test(material.thumbnail_file_id) && material.files.some(f => f.id === material.thumbnail_file_id && f.kind === "thumbnail" && f.state === "verified") ? material.thumbnail_file_id : null,
  };
}
/**
 * مرجع إشعار المتجر للمشتري (قرار المنسّق 2026-11-15): رقم الترخيص المُبطل أو رقم الطلب الذي تغيّرت حالته، مستخرجًا من عنوان الخادم بصيغة
 * العقد وحدها. لا يمرّ من العنوان نص غيره، ولا مرجع لأي نوع آخر (ADR 0090).
 */
export function storeReference(item: Pick<Notification, "type" | "title">): string {
  const title = typeof item.title === "string" ? item.title : "";
  if (item.type === "license.revoked") return /PH-[0-9]{4}-[0-9A-HJKMNP-TV-Z]{10}/.exec(title)?.[0] ?? "";
  if (item.type === "order.status_changed") return /ORD-[0-9]{4}-[0-9A-HJKMNP-TV-Z]{8}/.exec(title)?.[0] ?? "";
  return "";
}
/**
 * عنوان تنبيه منح الصلاحية للطاقم وحده (ملحق ADR SEC-03): قالب الخادم بأسماء العمل والصلاحية، منقًّى من محارف التحكم والاتجاه وبحدّ 300 حرف.
 * لغير الطاقم لا عنوان.
 */
const grantTitle = (item: Notification, internal: boolean) =>
  internal && (titledTypes as readonly string[]).includes(item.type) && typeof item.title === "string" ? Array.from(item.title.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")).slice(0, 300).join("") : "";
/**
 * الإشعار بقائمة بيضاء: العنوان الحرّ محذوف (ADR 0090) إلا مرجع المتجر بصيغته، وعنوان منح الصلاحية للطاقم؛ والنوع فئة من قائمة Outbox المغلقة وحدها وإلا
 * فارغ (ADR 0103).
 */
export function safeNotification(item: Notification, internal = false): Notification {
  return { id: item.id, type: knownType(item.type), title: storeReference(item) || grantTitle(item, internal), material_id: item.material_id && uuid.test(item.material_id) ? item.material_id : null,
    priority: item.priority, state: item.state, escalation_level: item.escalation_level, assignment_state: item.assignment_state,
    ...(item.assignment_id && uuid.test(item.assignment_id) ? { assignment_id: item.assignment_id } : {}),
    // طلب الاستعادة الذي ينتظر اعتماد المستلِم (ADR 0108): معرّفه وحده يفتح صفحة الاعتماد
    ...(item.recovery_request_id && uuid.test(item.recovery_request_id) ? { recovery_request_id: item.recovery_request_id } : {}),
    created_at: item.created_at, read_at: item.read_at, acknowledged_at: item.acknowledged_at };
}
export function safeTransition(item: TransitionRecord, internal = false): TransitionRecord {
  const targets = states[`${item.track}_state`] as readonly string[] | undefined;
  return { id: item.id, track: item.track, from: targets?.includes(item.from) ? item.from : "", to: targets?.includes(item.to) ? item.to : "",
    actor_id: item.actor_id && uuid.test(item.actor_id) ? item.actor_id : null, ...(internal ? { actor_name: workName(item.actor_name) } : {}), occurred_at: item.occurred_at, reason: "" };
}

/** ما يصل المراسل من ملاحظة المشرف على مادته: سبب طلب التعديل أو الرفض وتوقيته، ولا سبب غيرهما. */
export const reporterNoteStates = ["needs_changes", "rejected"] as const;
const reachesReporter = (item: TransitionRecord) => item.track === "editorial" && (reporterNoteStates as readonly string[]).includes(item.to);
/** نص السبب كما يُعرض: بلا محارف تحكم (السطر الجديد يبقى) وبحدّ 2000 حرف. */
const noteText = (value: unknown) => typeof value === "string" ? Array.from(value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")).slice(0, 2000).join("") : "";
const withNote = (safe: TransitionRecord, item: TransitionRecord): TransitionRecord =>
  ({ ...safe, reason: noteText(item.reason), note_timecode_ms: Number.isSafeInteger(item.note_timecode_ms) && Number(item.note_timecode_ms) >= 0 ? item.note_timecode_ms : null });
export function reporterNote(item: TransitionRecord): TransitionRecord {
  const safe = safeTransition(item);
  return reachesReporter(safe) ? withNote(safe, item) : safe;
}
/**
 * سطر سجل المادة لقارئه (قرار المنسّق 2026-11-15، ADR 0103): الطاقم الذي يقرأ المادة يرى سبب كل انتقال واسم عمل منفّذه؛ وصاحب المادة يرى ما
 * كان يصله (طلب التعديل والرفض) وأسباب انتقالاته هو؛ وغيرهما بلا سبب. الخادم حكم قبل ذلك أن القارئ يقرأ المادة.
 */
export function historyRecord(item: TransitionRecord, viewer: { id: string; staff: boolean; owner: boolean }): TransitionRecord {
  const safe = safeTransition(item, viewer.staff);
  return viewer.staff || (viewer.owner && (reachesReporter(safe) || safe.actor_id === viewer.id)) ? withNote(safe, item) : safe;
}

/** لقطة غرفة الأخبار بقائمة بيضاء: معرّفات وأرقام وحالات فقط، والحالات من قوائم العقد وحدها. */
export function safeDashboard(d: NewsroomDashboard, internal = false): NewsroomDashboard {
  const counts = (items: NewsroomDashboard["editorial"], allowed: readonly string[]) => items.filter(i => allowed.includes(i.state) && Number.isSafeInteger(i.count)).map(({ state, count }) => ({ state, count }));
  return {
    oldest_overdue_acknowledgement_at: d.oldest_overdue_acknowledgement_at,
    generated_at: d.generated_at, urgent_open: d.urgent_open, overdue_acknowledgements: d.overdue_acknowledgements,
    editorial: counts(d.editorial, states.editorial_state), technical: counts(d.technical, states.technical_state), rights: counts(d.rights, states.rights_state),
    reserved: d.reserved.filter(r => uuid.test(r.material_id)).map(r => ({ material_id: r.material_id, reserved_by: r.reserved_by, reserved_at: r.reserved_at, priority: r.priority, editorial_state: r.editorial_state, ...(internal ? { reserved_by_name: workName(r.reserved_by_name) } : {}) })),
    recent_receipts: d.recent_receipts.filter(r => uuid.test(r.material_id)).map(({ material_id, receipt_number, verified_at, priority }) => ({ material_id, receipt_number, verified_at, priority })),
    // «الوارد الآن» (ADR 0024): معرّفات وأرقام وحدها، ولا اسم ملف ولا مراسل ولا جهاز حتى لو أرسلها الخادم.
    ...(d.uploads_in_progress ? { uploads_in_progress: d.uploads_in_progress.filter(u => uuid.test(u.upload_session_id) && uuid.test(u.material_id) && Number.isSafeInteger(u.size_bytes) && Number.isSafeInteger(u.bytes_received)).map(({ upload_session_id, material_id, kind, priority, state, size_bytes, bytes_received, updated_at }) => ({ upload_session_id, material_id, kind, priority, state, size_bytes, bytes_received: Math.min(bytes_received, size_bytes), updated_at })) } : {}),
  };
}
