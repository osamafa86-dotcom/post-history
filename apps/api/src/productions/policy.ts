import { ApiError } from '../common/errors';
import { hasRole, type Principal } from '../identity/principal';
import { type MaterialRow, roleCovers } from '../materials/material-store';
import { APPROVED_STATES, PRODUCTION_VISIBLE_STATES } from '../materials/transitions';

/**
 * قواعد المسودة الآلية (ADR 0127). «الذكاء الاصطناعي يجهّز ولا ينشر»: كل ناتج مسودة حتى يعتمدها منتج، والاعتماد يجعلها النسخة
 * المُنتَجة للمادة (ADR 0104) ولا ينشر شيئًا ولا يغيّر المسار التحريري.
 */

export type ProductionTemplate = 'news_report' | 'vertical_story';

/** القالبان، ومقاس كلٍّ، والمدة المستهدفة المسموحة للفيديو كله (المقدمة والخاتمة وبطاقة التحذير ضمنها) بالثواني. */
export const TEMPLATES: Readonly<Record<ProductionTemplate, { aspect: 'horizontal' | 'vertical'; minS: number; maxS: number; autoS: number }>> = {
  news_report: { aspect: 'horizontal', minS: 60, maxS: 120, autoS: 90 },
  vertical_story: { aspect: 'vertical', minS: 30, maxS: 60, autoS: 45 },
};

/** ثلاث مسودات غير منتهية على الأكثر للمادة الواحدة، كنسخ القالب (ADR 0091 البند 2). */
export const MAX_UNFINISHED = 3;
export const UNFINISHED: readonly string[] = ['requested', 'rendering'];

const BLOCKED_RIGHTS: readonly string[] = ['blocked', 'withdrawn'];
/** الحالات التحريرية التي تُنتج فيها المسودة (آليًا وعند الطلب)، وفوقها المادة العاجلة ما لم تُرفض. */
const PRODUCIBLE_STATES: readonly string[] = ['accepted', 'in_production'];

/**
 * من يطلب المسودة ويراها ويقرر فيها: المنتج فيما يراه الإنتاج، والمشرف في نطاقه، ورئيس التحرير. مدير النظام ليس منها (أقل صلاحية،
 * كما في ADR 0091). غيرهم 404 بلا تفريق عن المادة المفقودة.
 */
export function canReviewDrafts(p: Principal, m: MaterialRow): boolean {
  return (
    hasRole(p, 'editor_in_chief') ||
    roleCovers(p, 'supervisor', m) ||
    (hasRole(p, 'producer') && (PRODUCTION_VISIBLE_STATES as readonly string[]).includes(m.editorialState))
  );
}

/** الموسومة بالحساسية: علم واحد صحيح على الأقل. «لم تُحدَّد» (الأعلام الثلاثة NULL، ADR 0126) ليست موسومة. */
export function sensitivityFlagged(m: Pick<MaterialRow, 'sensitivityMinors' | 'sensitivityInjured' | 'sensitivityGraphic'>): boolean {
  return m.sensitivityMinors === true || m.sensitivityInjured === true || m.sensitivityGraphic === true;
}

/** شرطا الإنتاج التحريري والحقوقي: مقبولة أو قيد الإنتاج، أو عاجلة لم تُرفض؛ والحقوق غير محظورة ولا مسحوبة. */
export function productionStateFailures(m: MaterialRow): string[] {
  const failed: string[] = [];
  const editorialOk = PRODUCIBLE_STATES.includes(m.editorialState) || (m.priority === 'urgent' && m.editorialState !== 'rejected');
  if (!editorialOk) failed.push('editorial_state');
  if (BLOCKED_RIGHTS.includes(m.rightsState)) failed.push('rights_state');
  return failed;
}

/**
 * شروط الاعتماد على المادة كما هي ساعته: الحالة التحريرية من المقبولة فما بعدها، والحقوق غير محظورة ولا مسحوبة، وبطاقة التحذير في
 * المسودة إن صارت المادة موسومة بالحساسية.
 */
export function approvalFailures(m: MaterialRow, warningCard: boolean): string[] {
  const failed: string[] = [];
  if (!(APPROVED_STATES as readonly string[]).includes(m.editorialState)) failed.push('editorial_state');
  if (BLOCKED_RIGHTS.includes(m.rightsState)) failed.push('rights_state');
  if (sensitivityFlagged(m) && !warningCard) failed.push('warning_card');
  return failed;
}

/** رابط المسودة وغلافها يسقطان بسقوط حقوق المادة، كنسخة القالب. */
export function rightsBlocked(m: MaterialRow): boolean {
  return BLOCKED_RIGHTS.includes(m.rightsState);
}

export const productionNotAllowed = (failed: string[], extra: Record<string, unknown> = {}) =>
  new ApiError(409, 'production_not_allowed', 'The material does not meet the production conditions.', { failed, ...extra });

export const productionStateConflict = (msg: string) => new ApiError(409, 'production_state_conflict', msg);

// محارف التحكم والاتجاه تُنزع من لقطة العنوان (قاعدة نص القالب، ADR 0091): لا تُرسم ولا تقلب الشريط
const UNDRAWABLE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const EDGE_SPACE = /^[\s\ufeff]+|[\s\ufeff]+$/gu;
export const TITLE_MAX = 80;

/**
 * لقطة عنوان المادة البشري (لا عنوان آليًا أبدًا) لشريط الاسم: بلا محارف تحكم ولا اتجاه، والمسافات المتتالية واحدة. ما يتجاوز 80 نقطة
 * ترميز (عناوين أقدم من حدّ العقد) لا يتسع للشريط: `fits` خطأ، فتفشل المسودة `title_overflow` بلا إنتاج.
 */
export function titleSnapshot(title: string): { text: string; fits: boolean } {
  const clean = title.replace(UNDRAWABLE, '').replace(/\s+/gu, ' ').replace(EDGE_SPACE, '');
  const points = [...clean];
  if (points.length === 0) return { text: '-', fits: false };
  if (points.length > TITLE_MAX) return { text: points.slice(0, TITLE_MAX).join('').replace(EDGE_SPACE, ''), fits: false };
  return { text: clean, fits: true };
}
