import type { Range } from './inputs';
import type { EdlExcluded, ExcludedReason } from './types';

/**
 * ما لم يدخل الناتج ولماذا. كل سبب مدى على خط زمن الأصل، وتتداخل الأسباب، فيُقسم الأصل عند كل حد ويأخذ كل جزء السبب
 * الأعلى أولوية، ثم يُطرح منه ما اختير. فالقائمة لا تقول «استُبعد» عن شيء في الناتج، ولا تكرر المدى مرتين.
 */
const PRECEDENCE: readonly ExcludedReason[] = [
  'false_start',
  'repeated_take',
  'poor_visual',
  'repeated_shot',
  'overexposed',
  'underexposed',
  'blurry',
  'shaky',
  'too_short',
  'silence',
  'over_budget',
];

export interface Annotation extends Range {
  reason: ExcludedReason;
  duplicateOf?: number;
}

export function excludedRanges(
  annotations: readonly Annotation[],
  selected: readonly Range[],
  sourceFileId: string,
  minMs: number,
  maxItems = 2000,
): EdlExcluded[] {
  const valid = annotations.filter((a) => a.endMs > a.startMs);
  const bounds = [...new Set([...valid, ...selected].flatMap((r) => [r.startMs, r.endMs]))].sort((a, b) => a - b);
  const pieces: Annotation[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const piece = { startMs: bounds[i], endMs: bounds[i + 1] };
    if (selected.some((s) => s.startMs <= piece.startMs && s.endMs >= piece.endMs)) continue;
    let best: Annotation | null = null;
    for (const a of valid) {
      if (a.startMs > piece.startMs || a.endMs < piece.endMs) continue;
      if (!best || PRECEDENCE.indexOf(a.reason) < PRECEDENCE.indexOf(best.reason)) best = a;
    }
    if (!best) continue;
    const last = pieces[pieces.length - 1];
    if (last && last.endMs === piece.startMs && last.reason === best.reason && last.duplicateOf === best.duplicateOf) {
      last.endMs = piece.endMs;
    } else {
      pieces.push({ ...piece, reason: best.reason, ...(best.duplicateOf !== undefined ? { duplicateOf: best.duplicateOf } : {}) });
    }
  }
  let kept = pieces.filter((p) => p.endMs - p.startMs >= minMs);
  // سقف العقد: إن زادت القطع عليه تبقى الأطول (بترتيب زمني)، فلا يُرفض الـ EDL لطول الأصل
  if (kept.length > maxItems) {
    const longest = new Set([...kept].sort((a, b) => b.endMs - b.startMs - (a.endMs - a.startMs) || a.startMs - b.startMs).slice(0, maxItems));
    kept = kept.filter((p) => longest.has(p));
  }
  return kept.map((p) => ({
      source_file_id: sourceFileId,
      in_ms: p.startMs,
      out_ms: p.endMs,
      reason: p.reason,
      ...(p.duplicateOf !== undefined ? { duplicate_of_shot: p.duplicateOf } : {}),
    }));
}
