import { overlap, type Range, type Shot } from './inputs';
import type { EdlClipQuality, Exposure, ExcludedReason } from './types';

/**
 * أحكام الصورة من أعلام `shots.json` (ADR 0065 وملحقه): الاهتزاز والضبابية والتعريض. المجهول سليم.
 */

export const badExposure = (s: Shot): boolean => s.exposure !== 'ok';
export const blackOrWhite = (s: Shot): boolean => s.exposure === 'black' || s.exposure === 'white';
export const flagCount = (s: Shot): number => Number(s.shaky) + Number(s.blurry) + Number(badExposure(s));
/** لقطة لا تصلح تغطيةً: معلَّمة بأي علم، أو تكرر لقطة سابقة */
export const flagged = (s: Shot): boolean => flagCount(s) > 0;

/** سبب استبعاد لقطة معلّمة، بأولوية التعريض ثم الضبابية ثم الاهتزاز. */
export function shotReason(s: Shot): ExcludedReason | null {
  if (s.exposure === 'over' || s.exposure === 'white') return 'overexposed';
  if (s.exposure === 'under' || s.exposure === 'black') return 'underexposed';
  if (s.blurry) return 'blurry';
  if (s.shaky) return 'shaky';
  return null;
}

/** معامل الصورة لمدى: متوسط مرجّح بالمدة، 1 للسليمة ونصف لكل علم، و0 للسوداء أو البيضاء. */
export function visualFactor(range: Range, shots: readonly Shot[]): number {
  const len = range.endMs - range.startMs;
  if (len <= 0) return 0;
  let covered = 0;
  let sum = 0;
  for (const s of shots) {
    const o = overlap(range, s);
    if (o === 0) continue;
    covered += o;
    sum += o * (blackOrWhite(s) ? 0 : 0.5 ** flagCount(s));
  }
  // ما لا تغطيه لقطة (حواف الأصل) مجهول، والمجهول سليم
  return (sum + (len - covered)) / len;
}

/** الجزء من المدى الواقع في لقطات تُسقط المقتطف: سوداء أو بيضاء، أو بعلمين فأكثر. */
export function badCoverage(range: Range, shots: readonly Shot[]): { ratio: number; reason: ExcludedReason | null } {
  const len = range.endMs - range.startMs;
  const byReason = new Map<ExcludedReason, number>();
  let bad = 0;
  for (const s of shots) {
    const o = overlap(range, s);
    if (o === 0 || !(blackOrWhite(s) || flagCount(s) >= 2)) continue;
    bad += o;
    const r = shotReason(s)!;
    byReason.set(r, (byReason.get(r) ?? 0) + o);
  }
  let reason: ExcludedReason | null = null;
  for (const r of ['overexposed', 'underexposed', 'blurry', 'shaky'] as const) {
    if ((byReason.get(r) ?? 0) > (reason ? byReason.get(reason)! : 0)) reason = r;
  }
  return { ratio: len > 0 ? bad / len : 0, reason };
}

/**
 * ملخّص جودة المقطع للمنتج: أي علم في أي جزء منه، وأطول تعريض معيب فيه إن وُجد. `null` حين لم يُقس العلم في أي لقطة
 * من لقطاته (الاهتزاز من التقييم v1، والضبابية والتعريض من v2).
 */
export function clipQuality(range: Range, shots: readonly Shot[]): EdlClipQuality {
  let shaky = false;
  let blurry = false;
  let assessed = false;
  let v2 = false;
  const exposure = new Map<Exposure, number>();
  for (const s of shots) {
    const o = overlap(range, s);
    if (o === 0) continue;
    assessed ||= s.assessed;
    v2 ||= s.v2;
    shaky ||= s.shaky;
    blurry ||= s.blurry;
    exposure.set(s.exposure, (exposure.get(s.exposure) ?? 0) + o);
  }
  let worst: Exposure = 'ok';
  let worstMs = 0;
  for (const e of ['black', 'white', 'under', 'over'] as const) {
    const v = exposure.get(e) ?? 0;
    if (v > worstMs) {
      worst = e;
      worstMs = v;
    }
  }
  return { shaky: assessed ? shaky : null, blurry: v2 ? blurry : null, exposure: v2 ? worst : null };
}

export function shotsIn(range: Range, shots: readonly Shot[]): number[] {
  return shots.filter((s) => overlap(range, s) > 0).map((s) => s.index);
}
