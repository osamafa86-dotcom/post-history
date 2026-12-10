import type { Material, MaterialFile, NewsroomDashboard } from "./types";
import { isSensitive } from "./render-policy";
import { sensitivityState, type SensitivityFlag } from "./sensitivity";
import { staffPreview } from "./preview-policy";
import { materialDuration } from "./my-materials";
import { uuid } from "./query";

/**
 * المكتبة المرئية (ADR 0124): الوارد و«موادي» شبكة بطاقات 16:9 بملصق ومعاينة مباشرة. كل ما هنا منطق صرف يُختبر وحده؛ لا طلب ولا رسم.
 */
export type LibraryView = "grid" | "list";
export const libraryViewKey = "ph-library-view";
type Store = Pick<Storage, "getItem" | "setItem">;
const store = (given?: Store | null) => given ?? window.localStorage;
/** طريقة العرض المحفوظة لهذا المتصفح: الشبكة ما لم يختر صاحبه القائمة. التخزين قد يغيب أو يرمي (نافذة خاصة)، فالشبكة. */
export function savedView(given?: Store | null): LibraryView {
  try { return store(given).getItem(libraryViewKey) === "list" ? "list" : "grid"; } catch { return "grid"; }
}
/** تُكتب عند الاختيار وحده، فلا يُكتب في التخزين شيء لمن لم يغيّر العرض. */
export function saveView(view: LibraryView, given?: Store | null) {
  try { store(given).setItem(libraryViewKey, view); } catch { /* تفضيل اختياري */ }
}

/** مسار بثّ المشتق عبر الـBFF، بمعرّفين صالحين وحدهما؛ وإلا لا مسار (فلا يُبنى طلب من قيمة لم تُفحص). */
export function contentPath(materialId: string, fileId: string): string | null {
  return uuid.test(materialId) && uuid.test(fileId) ? `/api/bff/materials/${materialId}/files/${fileId}/content` : null;
}

/**
 * ما يظهر في وسط البطاقة: الملصق حين يوجد ما يُعرض (مصغّرة أو نسخة خفيفة من الخادم)، وإلا حالة واضحة بحسب حال المادة:
 * فشل الاستلام، أو ملف غير صالح، أو لم يصل الملف بعد، أو لا معاينة لهذا النوع، أو المعاينة تُحضَّر.
 */
export type CardStatus = "ready" | "failed" | "invalid" | "awaiting" | "unseen" | "preparing";
export type CardModel = {
  status: CardStatus; poster: MaterialFile | null; clip: MaterialFile | null; photos: boolean;
  /** موسومة أو مجهولة الحساسية (الفشل مغلق)؛ و`flags` الأعلام المعروفة، أو `null` حين لا تُعرف. */
  sensitive: boolean; flags: SensitivityFlag[] | null;
  duration: number | null; originals: number;
};
export function cardModel(material: Material): CardModel {
  const preview = staffPreview(material), photos = material.material_types.includes("photos"), state = sensitivityState(material.sensitivity);
  const poster = preview.poster, clip = preview.clips[0]?.proxy ?? null;
  // «وصل» ملفٌ استلمه الخادم كله (`received` أو `verified`)، أصلًا أو نسخة خفيفة؛ جلسة رفع جارية لم تصل بعد.
  const arrived = material.files.some(file => (file.kind === "original" || file.kind === "proxy") && (file.state === "received" || file.state === "verified"));
  const status: CardStatus = poster || clip ? "ready" : material.technical_state === "failed" ? "failed" : preview.invalid ? "invalid" : !arrived ? "awaiting" : preview.unseen ? "unseen" : "preparing";
  return {
    status, poster, clip, photos, sensitive: isSensitive(material), flags: state.known ? state.flags : null,
    duration: photos ? null : materialDuration(material), originals: material.files.filter(file => file.kind === "original").length,
  };
}

type Uploads = NewsroomDashboard["uploads_in_progress"];
/** نسبة الرفع الجاري لملفات المادة (أصلًا ونسخة خفيفة) من لقطة غرفة الأخبار، أو `null` بلا رفع جارٍ. أرقام فقط، كما في اللقطة. */
export function uploadProgress(uploads: Uploads, materialId: string): number | null {
  const mine = (uploads ?? []).filter(u => u.material_id === materialId && u.kind !== "voice_note" && Number.isSafeInteger(u.size_bytes) && u.size_bytes > 0);
  if (!mine.length) return null;
  const size = mine.reduce((sum, u) => sum + u.size_bytes, 0), got = mine.reduce((sum, u) => sum + Math.min(Math.max(u.bytes_received, 0), u.size_bytes), 0);
  return Math.min(100, Math.floor((got / size) * 100));
}

/** المعاينة عند الوقوف: بمؤشّر دقيق يحوم، وبلا «تقليل الحركة»، ولمقطع من الخادم، ولغير الحسّاسة أبدًا (ولو كُشفت). */
export const hoverPlays = (device: { hover: boolean; reducedMotion: boolean }, model: Pick<CardModel, "clip" | "sensitive">) =>
  device.hover && !device.reducedMotion && !!model.clip && !model.sensitive;
/** التشغيل في المكان بزرّه: مقطع من الخادم، والحسّاسة بعد كشفها الصريح وحده. */
export const inlinePlays = (model: Pick<CardModel, "clip" | "sensitive" | "status">, revealed: boolean) =>
  model.status === "ready" && !!model.clip && (!model.sensitive || revealed);

/** مهلة الوقوف قبل التشغيل: مرور المؤشّر فوق الشبكة لا يشغّل شيئًا. */
export const hoverDelayMs = 400;

/** ردّ 403 أو 404 على المشتق قرار الخادم في الوصول: قفل ساكن، لا خطأ. غيرهما عطل عابر يُعاد. */
export const lockedStatus = (status: number) => status === 403 || status === 404;

/**
 * خطوة الأسهم في المعاينة السريعة بترتيب العرض: في العربية التالي إلى اليسار كما تجري الشبكة، وفي الإنجليزية إلى اليمين.
 * لا التفاف: عند الطرف لا خطوة.
 */
export function step(key: string, rtl: boolean, index: number, length: number): number | null {
  const delta = key === "ArrowLeft" ? (rtl ? 1 : -1) : key === "ArrowRight" ? (rtl ? -1 : 1) : 0, next = index + delta;
  return delta && next >= 0 && next < length ? next : null;
}
