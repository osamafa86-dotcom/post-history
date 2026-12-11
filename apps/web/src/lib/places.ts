import type { components } from "@/generated/schema";
import type { Locale } from "./i18n";

/**
 * القائمة المرجعية للأماكن (ADR 0126): المحافظات الست عشرة ومناطق كل منها (مدن وبلدات وقرى ومخيمات) من `GET /places`. المحافظة المرسلة
 * `name_ar` إحداها كما هو؛ والمنطقة (حقل `city` في العقد) `name_ar` لمنطقة من محافظتها أو نص حر حين لا تكون في القائمة.
 * قواعد يشترك فيها الـBFF (القائمة البيضاء) والمتصفح (البحث والتسمية).
 */
export type Places = components["schemas"]["Places"];
export type PlaceGovernorate = Places["governorates"][number];
export type PlaceArea = PlaceGovernorate["areas"][number];

const regions = ["west_bank", "gaza_strip"] as const;
const kinds = ["city", "town", "village", "camp"] as const;
// نص يُعرض: بلا محارف تحكم أو اتجاه، وبطول محدود
const shown = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && Array.from(value).length <= max && value === value.trim() && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value);
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function safeArea(value: unknown): PlaceArea | null {
  if (!plain(value) || !shown(value.name_ar, 64) || !shown(value.name_en, 120) || !(kinds as readonly unknown[]).includes(value.kind)) return null;
  if (value.code !== null && !shown(value.code, 32)) return null;
  return { code: value.code as string | null, name_ar: value.name_ar, name_en: value.name_en, kind: value.kind as PlaceArea["kind"] };
}
function safeGovernorate(value: unknown): PlaceGovernorate | null {
  if (!plain(value) || !shown(value.code, 32) || !shown(value.name_ar, 64) || !shown(value.name_en, 120) || !(regions as readonly unknown[]).includes(value.region) || !Array.isArray(value.areas) || value.areas.length > 5000) return null;
  const areas = value.areas.map(safeArea);
  if (areas.some(area => area === null)) return null;
  return { code: value.code, name_ar: value.name_ar, name_en: value.name_en, region: value.region as PlaceGovernorate["region"], areas: areas as PlaceArea[] };
}
/** القائمة البيضاء للـBFF: الوثيقة بمفاتيح العقد وحدها، أو `null` إن خالف شيء فيها (فلا تُعرض قائمة ناقصة كأنها كاملة). */
export function safePlaces(value: unknown): Places | null {
  if (!plain(value) || !shown(value.version, 32) || !shown(value.source, 1000) || !Array.isArray(value.governorates) || !value.governorates.length || value.governorates.length > 64) return null;
  const governorates = value.governorates.map(safeGovernorate);
  if (governorates.some(g => g === null) || new Set(governorates.map(g => g!.name_ar)).size !== governorates.length) return null;
  return { version: value.version, source: value.source, governorates: governorates as PlaceGovernorate[] };
}

export const governorateOf = (places: Places | null, name: string) => places?.governorates.find(g => g.name_ar === name) ?? null;
export const isGovernorate = (places: Places | null, name: string) => !!governorateOf(places, name);
/** اسم المحافظة بلغة الواجهة: الإنجليزي من القائمة، والقيمة كما هي إن لم تكن فيها (قيمة قديمة) أو لم تُحمَّل القائمة. */
export function governorateLabel(places: Places | null, name: string, locale: Locale) {
  const found = governorateOf(places, name);
  return found && locale === "en" ? found.name_en : name;
}
/** المنطقة من قائمة محافظتها، أو `null` (نص حر أو محافظة غير معروفة). */
export const areaOf = (places: Places | null, governorate: string, city: string) => governorateOf(places, governorate)?.areas.find(area => area.name_ar === city) ?? null;

/**
 * تطبيع البحث بالعربية: بلا تشكيل ولا تطويل، والألف بهمزاتها ألف، والتاء المربوطة هاء، والألف المقصورة ياء، والهمزة على واو أو ياء
 * حرفها؛ والإنجليزية بحروف صغيرة. «الشاطىء» و«الشاطئ» و«الشاطيء» سواء.
 */
export function normalizePlace(value: string) {
  return value.normalize("NFKD").replace(/[\u0610-\u061a\u064b-\u065f\u0670\u0640]/g, "").replace(/[\u0622\u0623\u0625\u0671]/g, "\u0627")
    .replace(/\u0629/g, "\u0647").replace(/\u0649/g, "\u064a").replace(/\u0624/g, "\u0648").replace(/\u0626/g, "\u064a").replace(/\u0621/g, "")
    .toLowerCase().replace(/\s+/g, " ").trim();
}
/** مناطق المحافظة التي يطابقها البحث (بالعربية أو الإنجليزية): ما يبدأ به الاسم أولًا، ثم ما يحتويه، بترتيب القائمة (الاسم العربي). */
export function matchAreas(areas: readonly PlaceArea[], query: string): PlaceArea[] {
  const q = normalizePlace(query);
  if (!q) return [...areas];
  const starts: PlaceArea[] = [], contains: PlaceArea[] = [];
  for (const area of areas) {
    const names = [normalizePlace(area.name_ar), normalizePlace(area.name_en)];
    if (names.some(name => name.startsWith(q) || name.split(" ").some(word => word.startsWith(q)))) starts.push(area);
    else if (names.some(name => name.includes(q))) contains.push(area);
  }
  return [...starts, ...contains];
}
/** منطقة اسمها يطابق المكتوب بعد التطبيع تمامًا: يُقبل اختيارًا كأنه نُقر عليه. */
export function exactArea(areas: readonly PlaceArea[], query: string): PlaceArea | null {
  const q = normalizePlace(query);
  return q ? areas.find(area => normalizePlace(area.name_ar) === q) ?? null : null;
}
