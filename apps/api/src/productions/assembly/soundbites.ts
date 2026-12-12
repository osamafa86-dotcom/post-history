import type { Activity, Range, Timeline, Word } from './inputs';
import { overlap } from './inputs';
import type { AssemblyRules } from './rules';

/**
 * مرشحو المقتطفات الصوتية. المقتطف لا يُقص أبدًا: حدوده حدود كلمات (أو مدى صوتي) مع هامش ثابت.
 *
 * - **من التفريغ (القاعدة 2):** أطول سلسلة كلمات لا تزيد فجوتها على `wordGapMs`. تُعاد السلاسل كلها، والمؤهَّلة للاختيار
 *   ما كان بثلاث كلمات وثانية ونصف على الأقل.
 *   الدرجة: كلمات في الثانية × متوسط ثقة الكلمات (ومعامل الصورة يُضرب لاحقًا).
 * - **من طاقة الصوت (بلا تفريغ، قرار المنسّق البند 4):** المدى الصوتي `activity` من العامل، وإلا ما بين مديات الصمت.
 *   مدى أطول من `energyMaxSoundbiteMs` ضجيج محيط لا مقتطف، وأخفت من `energyMinDbfs` لا يُعد كلامًا.
 *   الدرجة من الجهارة وحدها. لا كشف لبداية متعثرة ولا لإعادة بلا نص.
 */

export interface Candidate extends Range {
  kind: 'speech' | 'energy';
  /** أول كلمة وآخرها (أو حدود المدى الصوتي) بلا هامش */
  coreStartMs: number;
  coreEndMs: number;
  words: Word[];
  baseScore: number;
  /** يستوفي حد الكلمات والمدة؛ غير المستوفي لا يُختار، لكنه يدخل كشف البدايات المتعثرة */
  eligible: boolean;
}

function padded(coreStart: number, coreEnd: number, prevEnd: number, nextStart: number, timeline: Timeline, rules: AssemblyRules): Range {
  return {
    startMs: Math.max(0, prevEnd, coreStart - rules.padBeforeMs),
    endMs: Math.min(timeline.durationMs, nextStart, coreEnd + rules.padAfterMs),
  };
}

export function speechCandidates(timeline: Timeline, rules: AssemblyRules): Candidate[] {
  const runs: Word[][] = [];
  for (const w of timeline.words) {
    const run = runs[runs.length - 1];
    if (run && w.startMs - run[run.length - 1].endMs <= rules.wordGapMs) run.push(w);
    else runs.push([w]);
  }
  // الهامش لا يعبر كلمات السلسلة المجاورة (الفجوة > 700 ms > الهامشين، فلا يتداخل مقتطفان)
  const out: Candidate[] = [];
  runs.forEach((run, i) => {
    const coreStartMs = run[0].startMs;
    const coreEndMs = Math.max(...run.map((w) => w.endMs));
    const span = coreEndMs - coreStartMs;
    const eligible = run.length >= rules.minSoundbiteWords && span >= rules.minSoundbiteMs;
    const prevEnd = i > 0 ? Math.max(...runs[i - 1].map((w) => w.endMs)) : 0;
    const nextStart = i + 1 < runs.length ? runs[i + 1][0].startMs : timeline.durationMs;
    const r = padded(coreStartMs, coreEndMs, prevEnd, nextStart, timeline, rules);
    const meanP = run.reduce((a, w) => a + w.probability, 0) / run.length;
    const baseScore = span > 0 ? (run.length / (span / 1000)) * meanP : 0;
    out.push({ ...r, kind: 'speech', coreStartMs, coreEndMs, words: run, baseScore, eligible });
  });
  return out;
}

/** مديات صوتية: `activity` إن كتبها العامل، وإلا ما بين مديات الصمت؛ `null` إن لم يُقَس الصوت أصلًا. */
export function voicedRanges(timeline: Timeline): Activity[] | null {
  if (timeline.activity) return timeline.activity;
  // ما بين مديات الصمت لا يُعد صوتًا إلا إن قيس مستوى الصوت في لقطة واحدة على الأقل: ملف v1 أو أصل بلا صوت
  // (المستوى `null` في كل لقطة) لا يُفترض فيه كلام
  if (!timeline.silences || timeline.shots.every((s) => s.rmsDbfs === null)) return null;
  const out: Activity[] = [];
  let at = 0;
  for (const s of timeline.silences) {
    if (s.startMs > at) out.push({ startMs: at, endMs: s.startMs, rmsDbfs: null });
    at = Math.max(at, s.endMs);
  }
  if (at < timeline.durationMs) out.push({ startMs: at, endMs: timeline.durationMs, rmsDbfs: null });
  return out;
}

function rangeLevel(range: Range, timeline: Timeline, own: number | null): number | null {
  if (own !== null) return own;
  let covered = 0;
  let sum = 0;
  for (const s of timeline.shots) {
    const o = overlap(range, s);
    if (o === 0 || s.rmsDbfs === null) continue;
    covered += o;
    sum += o * s.rmsDbfs;
  }
  return covered > 0 ? sum / covered : null;
}

export function energyCandidates(timeline: Timeline, rules: AssemblyRules): Candidate[] | null {
  const voiced = voicedRanges(timeline);
  if (voiced === null) return null;
  const out: Candidate[] = [];
  voiced.forEach((v, i) => {
    const span = v.endMs - v.startMs;
    if (span < rules.minSoundbiteMs || span > rules.energyMaxSoundbiteMs) return;
    const level = rangeLevel(v, timeline, v.rmsDbfs);
    if (level !== null && level < rules.energyMinDbfs) return;
    const prevEnd = i > 0 ? voiced[i - 1].endMs : 0;
    const nextStart = i + 1 < voiced.length ? voiced[i + 1].startMs : timeline.durationMs;
    const r = padded(v.startMs, v.endMs, prevEnd, nextStart, timeline, rules);
    // الجهارة إلى [0.1، 1]: −60 dBFS ← 0.1، و−10 فما فوق ← 1؛ المجهول وسط
    const loud = level === null ? 0.5 : Math.min(1, Math.max(0.1, (level + 60) / 50));
    out.push({ ...r, kind: 'energy', coreStartMs: v.startMs, coreEndMs: v.endMs, words: [], baseScore: loud, eligible: true });
  });
  return out;
}
