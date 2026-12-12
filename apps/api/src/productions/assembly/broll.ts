import type { Range, Shot } from './inputs';
import type { AssemblyRules } from './rules';
import { flagged } from './visual';

/**
 * لقطات التغطية (القاعدة 5): من لقطات سليمة غير مكررة لا تقل عن `brollMinShotMs`.
 *
 * النافذة وسط أطول جزء من اللقطة لا كلام فيه (بعد هامشين عند حدّيها)، بطول min(الجزء، `brollMaxMs`)، إن لم يقل الجزء
 * عن `brollMinShotMs` − هامشين. «الكلام» كل سلسلة كلمات بهامشها، مختارة أو لا، أو كل مدى صوتي مرشح في وضع طاقة الصوت،
 * والوقفات بينها حتى `pauseMaxMs`: فلا تقع تغطية داخل مقتطف، ولا يُقص بها كلام، ولا تُسمع بها إعادة أو بداية متعثرة
 * أُسقطت، ولا تملأ وقفة بين مقتطفين.
 * الدرجة: الحدة منسوبة إلى أحدّ لقطة × سلامة التعريض (1 − نسبة البكسل المقصوص) × (1 − الاهتزاز منسوبًا إلى بكسل).
 */
export interface BrollCandidate extends Range {
  shot: Shot;
  score: number;
}

const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;

function freeParts(range: Range, taken: readonly Range[]): Range[] {
  let parts: Range[] = [range];
  for (const t of taken) {
    parts = parts.flatMap((p) => {
      if (t.endMs <= p.startMs || t.startMs >= p.endMs) return [p];
      const out: Range[] = [];
      if (t.startMs > p.startMs) out.push({ startMs: p.startMs, endMs: t.startMs });
      if (t.endMs < p.endMs) out.push({ startMs: t.endMs, endMs: p.endMs });
      return out;
    });
  }
  return parts;
}

export function brollCandidates(shots: readonly Shot[], speech: readonly Range[], rules: AssemblyRules): BrollCandidate[] {
  const usable = shots.filter((s) => !flagged(s) && s.duplicateOf === null && s.endMs - s.startMs >= rules.brollMinShotMs);
  const sharpest = Math.max(0, ...usable.map((s) => s.sharpness ?? 0));
  const minWindow = rules.brollMinShotMs - 2 * rules.brollEdgeMs;
  const out: BrollCandidate[] = [];
  for (const shot of usable) {
    const inner = { startMs: shot.startMs + rules.brollEdgeMs, endMs: shot.endMs - rules.brollEdgeMs };
    const parts = freeParts(inner, speech).filter((p) => p.endMs - p.startMs >= minWindow);
    // أطول جزء حر، والأبكر عند التساوي
    const best = parts.reduce<Range | null>((a, p) => (!a || p.endMs - p.startMs > a.endMs - a.startMs ? p : a), null);
    if (!best) continue;
    const len = Math.min(best.endMs - best.startMs, rules.brollMaxMs);
    const startMs = best.startMs + Math.floor((best.endMs - best.startMs - len) / 2);
    const sharp = shot.sharpness === null || sharpest === 0 ? 1 : shot.sharpness / sharpest;
    const exposure = Math.max(0, 1 - (shot.clipLow ?? 0) - (shot.clipHigh ?? 0));
    const steady = 1 - Math.min(1, shot.shakePx ?? 0);
    out.push({ startMs, endMs: startMs + len, shot, score: round4(sharp * exposure * steady) });
  }
  return out;
}
