import { normalizedWords } from './normalize-ar';
import type { AssemblyRules } from './rules';
import type { Candidate } from './soundbites';

/**
 * البدايات المتعثرة واللقطات المعادة (القاعدة 3). تعمل على نص مطبّع، ولا تعدّ إلا التكرار الحرفي بعد التطبيع، فخطأ
 * التفريغ قد يفوّت تكرارًا ولا يختلق واحدًا (R9). وكل ما يُسقط يظهر في الـ EDL بسببه.
 *
 * - **إعادة (`repeated_take`):** مرشحان بنص مطبّع متطابق: يبقى الأخير.
 * - **بداية متعثرة (`false_start`):** المرشح أقصر من `falseStartMaxMs`، ويبدأ التالي له خلال `falseStartGapMs` من نهايته،
 *   وأول كلمتين مطبّعتين فيهما متطابقتان.
 */
export interface Dropped {
  candidate: Candidate;
  reason: 'false_start' | 'repeated_take';
}

export function dropRepeats(candidates: readonly Candidate[], rules: AssemblyRules): { kept: Candidate[]; dropped: Dropped[] } {
  const texts = candidates.map((c) => normalizedWords(c.words.map((w) => w.text)));
  const reason = new Map<number, Dropped['reason']>();
  for (let i = 0; i < candidates.length; i++) {
    if (candidates[i].kind !== 'speech' || texts[i].length === 0) continue;
    const key = texts[i].join(' ');
    if (texts.some((t, j) => j > i && candidates[j].kind === 'speech' && t.join(' ') === key)) reason.set(i, 'repeated_take');
  }
  const remaining = candidates.map((_, i) => i).filter((i) => !reason.has(i));
  remaining.forEach((i, k) => {
    const a = candidates[i];
    const j = remaining[k + 1];
    if (j === undefined || a.kind !== 'speech') return;
    const b = candidates[j];
    const n = rules.falseStartPrefixWords;
    if (
      a.coreEndMs - a.coreStartMs < rules.falseStartMaxMs &&
      b.coreStartMs - a.coreEndMs <= rules.falseStartGapMs &&
      texts[i].length >= n &&
      texts[j].length >= n &&
      texts[i].slice(0, n).join(' ') === texts[j].slice(0, n).join(' ')
    ) {
      reason.set(i, 'false_start');
    }
  });
  return {
    kept: candidates.filter((_, i) => !reason.has(i)),
    dropped: candidates.flatMap((c, i) => (reason.has(i) ? [{ candidate: c, reason: reason.get(i)! }] : [])),
  };
}
