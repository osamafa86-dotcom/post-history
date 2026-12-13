import { schemaFileValidator } from '../../common/contract';
import type { Exposure, ShotsDoc, TranscriptDoc } from './types';

/**
 * ملفا العامل: يُقرآن بمخططيهما في العقد (`parseTranscript` و`parseShots`)، ثم يُحوَّلان من الثواني إلى خط زمن داخلي
 * بالملّي ثانية الصحيحة على خط زمن الأصل، مقصوص إلى [0، مدة الأصل].
 *
 * - **الكلمات:** بترتيب زمني ثابت، وكل كلمة تحمل رقم مقطعها ورقمها فيه كما في `transcript.json`، فيشير الـ EDL إليها
 *   دون نصها. الكلمة الفارغة أو المعطوبة التوقيت تسقط.
 * - **اللقطات:** مرتبة بالبداية، والمتداخلة تُقص عند نهاية سابقتها، فلا يتغير الناتج بترتيب المصفوفة في الملف.
 *   حقل جودة غائب مجهول، والمجهول سليم (الخطة §4).
 * - لا لقطات في الملف ← لقطة واحدة على الأصل كله.
 */

/** ملف من ملفي العامل لا يطابق مخططه في العقد أو ليس JSON: المسودة `failed source_unavailable`. المسارات وحدها، بلا قيم. */
export class AssemblyInputError extends Error {
  constructor(
    readonly input: 'transcript' | 'shots',
    readonly paths: string[],
  ) {
    super(`${input}.json does not match its contract schema`);
    this.name = 'AssemblyInputError';
  }
}

function parse<T>(input: 'transcript' | 'shots', bytes: Buffer | string): T {
  let doc: unknown;
  try {
    doc = JSON.parse(typeof bytes === 'string' ? bytes : bytes.toString('utf8'));
  } catch {
    throw new AssemblyInputError(input, ['/']);
  }
  const validate = schemaFileValidator(`${input}.json`);
  if (!validate(doc)) throw new AssemblyInputError(input, [...new Set((validate.errors ?? []).map((e) => e.instancePath || '/'))]);
  return doc as T;
}

/** `transcript.json` v1 بمخطط `contracts/schemas/transcript.json`. */
export const parseTranscript = (bytes: Buffer | string): TranscriptDoc => parse<TranscriptDoc>('transcript', bytes);
/** `shots.json` v1 أو v2 بمخطط `contracts/schemas/shots.json`. */
export const parseShots = (bytes: Buffer | string): ShotsDoc => parse<ShotsDoc>('shots', bytes);

export interface Word {
  seg: number;
  idx: number;
  startMs: number;
  endMs: number;
  text: string;
  probability: number;
}

export interface Range {
  startMs: number;
  endMs: number;
}

export interface Shot extends Range {
  index: number;
  /** أُجري تقييم الجودة لهذه اللقطة (حقل `quality`)، وفيه قياسات v2 (الحدة والتعريض) */
  assessed: boolean;
  v2: boolean;
  shaky: boolean;
  blurry: boolean;
  exposure: Exposure;
  duplicateOf: number | null;
  sharpness: number | null;
  shakePx: number | null;
  clipLow: number | null;
  clipHigh: number | null;
  rmsDbfs: number | null;
}

export interface Activity extends Range {
  rmsDbfs: number | null;
}

export interface Timeline {
  durationMs: number;
  words: Word[];
  shots: Shot[];
  pseudoShot: boolean;
  /** `null`: لم يجرِ تقييم الصوت (لا حقل `silences` في الملف) */
  silences: Range[] | null;
  activity: Activity[] | null;
}

const ms = (seconds: number): number => Math.round(seconds * 1000);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const num = (v: unknown): number | null => (finite(v) ? v : null);
const EXPOSURES: ReadonlySet<string> = new Set(['ok', 'under', 'over', 'black', 'white']);

function clampRange(startS: unknown, endS: unknown, durationMs: number): Range | null {
  if (!finite(startS) || !finite(endS)) return null;
  const startMs = Math.min(Math.max(0, ms(startS)), durationMs);
  const endMs = Math.min(Math.max(0, ms(endS)), durationMs);
  return endMs > startMs ? { startMs, endMs } : null;
}

function byStart<T extends Range>(a: T, b: T): number {
  return a.startMs - b.startMs || a.endMs - b.endMs;
}

/** مدى غير متداخل ومرتب: المتداخل يُدمج. */
function mergeRanges<T extends Range>(ranges: T[], join: (a: T, b: T) => T): T[] {
  const out: T[] = [];
  for (const r of [...ranges].sort(byStart)) {
    const last = out[out.length - 1];
    if (last && r.startMs <= last.endMs) out[out.length - 1] = join(last, r);
    else out.push(r);
  }
  return out;
}

export function words(doc: TranscriptDoc | null, durationMs: number): Word[] {
  if (!doc) return [];
  const out: Word[] = [];
  doc.segments.forEach((seg, s) => {
    (seg.words ?? []).forEach((w, i) => {
      const text = typeof w.text === 'string' ? w.text.trim() : '';
      const r = clampRange(w.start, w.end, durationMs);
      if (!text || !r) return;
      const p = finite(w.probability) ? Math.min(1, Math.max(0, w.probability)) : 1;
      out.push({ seg: s, idx: i, startMs: r.startMs, endMs: r.endMs, text, probability: p });
    });
  });
  return out.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.seg - b.seg || a.idx - b.idx);
}

export function shots(doc: ShotsDoc, durationMs: number): { shots: Shot[]; pseudo: boolean } {
  const parsed: Shot[] = [];
  for (const s of doc.shots ?? []) {
    const r = clampRange(s.start, s.end, durationMs);
    if (!r || !Number.isInteger(s.index)) continue;
    const q = s.quality ?? {};
    const exposure = typeof q.exposure === 'string' && EXPOSURES.has(q.exposure) ? (q.exposure as Exposure) : 'ok';
    parsed.push({
      ...r,
      index: s.index,
      assessed: s.quality !== undefined && s.quality !== null,
      v2: typeof q.exposure === 'string' || finite(q.sharpness) || typeof q.blurry === 'boolean',
      shaky: q.shaky === true,
      blurry: q.blurry === true,
      exposure,
      duplicateOf: Number.isInteger(q.duplicate_of) ? (q.duplicate_of as number) : null,
      sharpness: num(q.sharpness),
      shakePx: num(q.shake_px),
      clipLow: num(q.clip_low),
      clipHigh: num(q.clip_high),
      rmsDbfs: num(q.audio_rms_dbfs),
    });
  }
  parsed.sort((a, b) => byStart(a, b) || a.index - b.index);
  const out: Shot[] = [];
  const seen = new Set<number>();
  for (const s of parsed) {
    if (seen.has(s.index)) continue;
    const prevEnd = out.length ? out[out.length - 1].endMs : 0;
    const startMs = Math.max(s.startMs, prevEnd);
    if (s.endMs <= startMs) continue;
    seen.add(s.index);
    out.push({ ...s, startMs });
  }
  if (out.length > 0) return { shots: out, pseudo: false };
  const whole: Shot = {
    startMs: 0,
    endMs: durationMs,
    index: 0,
    assessed: false,
    v2: false,
    shaky: false,
    blurry: false,
    exposure: 'ok',
    duplicateOf: null,
    sharpness: null,
    shakePx: null,
    clipLow: null,
    clipHigh: null,
    rmsDbfs: null,
  };
  return { shots: durationMs > 0 ? [whole] : [], pseudo: true };
}

export function timeline(transcript: TranscriptDoc | null, shotsDoc: ShotsDoc, durationMs: number): Timeline {
  const { shots: list, pseudo } = shots(shotsDoc, durationMs);
  const silences = Array.isArray(shotsDoc.silences)
    ? mergeRanges(
        shotsDoc.silences.map((r) => clampRange(r.start, r.end, durationMs)).filter((r): r is Range => r !== null),
        (a, b) => ({ startMs: a.startMs, endMs: Math.max(a.endMs, b.endMs) }),
      )
    : null;
  const activity = Array.isArray(shotsDoc.activity)
    ? mergeRanges(
        shotsDoc.activity
          .map((r) => {
            const c = clampRange(r.start, r.end, durationMs);
            return c ? { ...c, rmsDbfs: num(r.rms_dbfs) } : null;
          })
          .filter((r): r is Activity => r !== null),
        (a, b) => ({ startMs: a.startMs, endMs: Math.max(a.endMs, b.endMs), rmsDbfs: maxOrNull(a.rmsDbfs, b.rmsDbfs) }),
      )
    : null;
  return { durationMs, words: words(transcript, durationMs), shots: list, pseudoShot: pseudo, silences, activity };
}

function maxOrNull(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/** طول تداخل مديين بالملّي ثانية. */
export function overlap(a: Range, b: Range): number {
  return Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs));
}
