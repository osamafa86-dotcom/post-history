export const sensitivityFlags = ["minors", "injured", "graphic"] as const;
export type SensitivityFlag = (typeof sensitivityFlags)[number];
/** `notStated`: الحقل `null` في العقد (ADR 0126)، أُرسلت المادة بلا سؤال الحساسية ولم يحدّدها المكتب بعد. */
export type SensitivityState = { known: false; notStated: boolean } | { known: true; flags: SensitivityFlag[] };

/**
 * حالة سطر الحساسية (W2): «لم تُحدَّد» حين يكون الحقل `null` (ADR 0126)، و«غير معروف» حين يغيب الحقل أو ينقصه علم أو يأتي بقيمة غير
 * منطقية، فلا يطمئن السطر عن بيانات غائبة؛ وإلا الأعلام المفعّلة (ولا علم = لم يُوسَم شيء). كلاهما غير معروف عند النشر والبيع: الفشل مغلق.
 */
export function sensitivityState(value: unknown): SensitivityState {
  if (value === null) return { known: false, notStated: true };
  if (!value || typeof value !== "object") return { known: false, notStated: false };
  const record = value as Record<string, unknown>;
  if (sensitivityFlags.some(flag => typeof record[flag] !== "boolean")) return { known: false, notStated: false };
  return { known: true, flags: sensitivityFlags.filter(flag => record[flag] === true) };
}

/**
 * ما يُموَّه في المكتبة والوارد والمهام ولا يُشغَّل تلقائيًا: الموسومة، والمشوّهة (الفشل مغلق). «لم تُحدَّد» لا تُموَّه، وإلا موّهت المكتبة
 * كل ما يصل بعد حذف السؤال من الإرسال (قرار المنسّق في ADR 0126)؛ وتبقى محافِظة عند النشر والبيع وموضع المكان في النسخ.
 */
export function veiled(value: unknown): boolean {
  const state = sensitivityState(value);
  return state.known ? state.flags.length > 0 : !state.notStated;
}

/** من يحدّد حساسية المادة أو يغيّرها من الويب (ADR 0126): المشرف في نطاقه ورئيس التحرير ومدير النظام، بـ `PATCH` المادة نفسه. */
export const sensitivityEditors = ["supervisor", "editor_in_chief", "system_admin"] as const;
export type SensitivityValue = Record<SensitivityFlag, boolean>;
/** جسم التحديد كما يقبله الـBFF: `{sensitivity}` وحده بالأعلام الثلاثة منطقيةً، ولا مفتاح غيرها. */
export function sensitivityInput(body: Record<string, unknown>): { sensitivity: SensitivityValue } | null {
  const value = body.sensitivity;
  if (Object.keys(body).join() !== "sensitivity" || !value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== sensitivityFlags.length || sensitivityFlags.some(flag => typeof record[flag] !== "boolean")) return null;
  return { sensitivity: { minors: record.minors as boolean, injured: record.injured as boolean, graphic: record.graphic as boolean } };
}
