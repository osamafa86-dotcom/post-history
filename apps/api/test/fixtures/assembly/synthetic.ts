/**
 * مولّد حالات اصطناعية للتجميع الآلي: لقطات بأعلام مختارة، وكلام بوقفات وبداية متعثرة وإعادة وكلمات ضعيفة الثقة،
 * ومصادر صامتة أو معلّمة كلها أو قصيرة أو طويلة. حتمي بالبذرة (mulberry32)، فالحالة نفسها تعود بالبذرة نفسها.
 * الكلمات عامة لا تشير إلى أحد.
 */
import type { AssemblyInput, ProductionTemplate, ShotDoc, ShotQualityDoc, ShotsDoc, TranscriptDoc } from '../../../src/productions/assembly';

export const SOURCE_ID = 'f0000000-0000-4000-8000-0000000000a1';
export const TRANSCRIPT_ID = 'f0000000-0000-4000-8000-0000000000a2';
export const SHOTS_ID = 'f0000000-0000-4000-8000-0000000000a3';
export const SHA_T = 'a'.repeat(64);
export const SHA_S = 'b'.repeat(64);

const VOCAB = ['وصل', 'الوفد', 'إلى', 'المدينة', 'صباح', 'اليوم', 'وقال', 'المتحدث', 'إن', 'الاجتماع', 'سيعقد', 'غدا', 'في', 'القاعة', 'الكبرى', 'بحضور', 'ممثلين', 'عن', 'الجهات', 'المعنية'];

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const V2_KEYS = ['sharpness', 'blurry', 'luma_mean', 'clip_low', 'clip_high', 'exposure', 'audio_rms_dbfs', 'audio_peak_dbfs'] as const;

export interface ShotSpec {
  /** حدود اللقطات بالثواني، من 0 إلى المدة */
  cuts: number[];
  durationS: number;
  quality?: Record<number, Partial<ShotQualityDoc>>;
  /** false: ملف v1 بلا حقول الجودة v2 */
  v2?: boolean;
  silences?: [number, number][];
  activity?: [number, number, number][];
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

export function shotsDoc(spec: ShotSpec): ShotsDoc {
  const bounds = [0, ...spec.cuts, spec.durationS];
  const shots: ShotDoc[] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const base: ShotQualityDoc = { shake_px: 0.05, shaky: false, silent_ratio: 0, duplicate_of: null };
    const v2: ShotQualityDoc =
      spec.v2 === false
        ? {}
        : { sharpness: 120 + ((i * 37) % 90), blurry: false, luma_mean: 118, clip_low: 0.01, clip_high: 0.01, exposure: 'ok', audio_rms_dbfs: -24, audio_peak_dbfs: -6 };
    const own = { ...(spec.quality?.[i] ?? {}) };
    // v1 لا يحمل قياسات v2 (العقد يرفضها فيه)
    if (spec.v2 === false) for (const k of V2_KEYS) delete own[k];
    shots.push({
      index: i,
      start: r3(bounds[i]),
      end: r3(bounds[i + 1]),
      duration: r3(bounds[i + 1] - bounds[i]),
      quality: { ...base, ...v2, ...own },
    });
  }
  return {
    format_version: spec.v2 === false ? 1 : 2,
    status: 'draft',
    route: 'local',
    source: { file_id: SOURCE_ID, from: 'proxy-480p.mp4' },
    detector: { name: 'pyscenedetect-content' },
    shots,
    ...(spec.silences ? { silences: spec.silences.map(([start, end]) => ({ start, end })) } : {}),
    ...(spec.activity && spec.v2 !== false ? { activity: spec.activity.map(([start, end, rms]) => ({ start, end, rms_dbfs: rms })) } : {}),
  };
}

export interface Utterance {
  at: number;
  words: string[];
  /** مدة الكلمة والفجوة بين الكلمات بالثواني */
  wordS?: number;
  gapS?: number;
  probability?: number;
}

export function transcriptDoc(utterances: Utterance[], durationS: number): TranscriptDoc {
  return {
    format_version: 1,
    status: 'draft',
    language: 'ar',
    route: 'local',
    duration_s: durationS,
    start_pts_us: 0,
    source: { file_id: SOURCE_ID, from: 'proxy-480p.mp4' },
    engine: { name: 'faster-whisper' },
    segments: utterances.map((u) => {
      const wordS = u.wordS ?? 0.35;
      const gapS = u.gapS ?? 0.1;
      const words = u.words.map((text, i) => ({
        start: r3(u.at + i * (wordS + gapS)),
        end: r3(u.at + i * (wordS + gapS) + wordS),
        text,
        probability: u.probability ?? 0.9,
      }));
      return { start: words[0]?.start ?? u.at, end: words[words.length - 1]?.end ?? u.at, text: u.words.join(' '), words };
    }),
  };
}

export function input(
  template: ProductionTemplate,
  targetS: number,
  durationS: number,
  shots: ShotsDoc,
  transcript: TranscriptDoc | null,
  extra: Partial<Pick<AssemblyInput, 'warningCard' | 'hasLocation'>> = {},
): AssemblyInput {
  return {
    template,
    targetDurationMs: targetS * 1000,
    warningCard: extra.warningCard ?? false,
    hasLocation: extra.hasLocation ?? true,
    source: { fileId: SOURCE_ID, durationMs: Math.round(durationS * 1000), startPtsUs: 0 },
    transcript: transcript ? { fileId: TRANSCRIPT_ID, sha256: SHA_T, doc: transcript } : null,
    shots: { fileId: SHOTS_ID, sha256: SHA_S, doc: shots },
  };
}

const sentence = (next: () => number, n: number): string[] => Array.from({ length: n }, () => VOCAB[Math.floor(next() * VOCAB.length)]);

/**
 * حالة الخطة الموصوفة (3 دقائق): مقدمة كلام، بداية متعثرة ثم الجملة كاملة، إعادة لجملة، كلمات ضعيفة الثقة، لقطة مهتزة
 * وضبابية ومفرطة التعريض وسوداء ومكررة، ووقفات 1.2 ث و0.4 ث.
 */
export function storyCase(template: ProductionTemplate = 'news_report', targetS = 90): AssemblyInput {
  const durationS = 180;
  const cuts = Array.from({ length: 35 }, (_, i) => (i + 1) * 5);
  const shots = shotsDoc({
    cuts,
    durationS,
    quality: {
      2: { shake_px: 1.4, shaky: true },
      5: { blurry: true, sharpness: 12 },
      8: { exposure: 'over', clip_high: 0.4, luma_mean: 230 },
      11: { exposure: 'black', luma_mean: 2, clip_low: 0.99 },
      14: { duplicate_of: 3 },
      20: { shaky: true, shake_px: 1.1, blurry: true, sharpness: 15 },
    },
    silences: [[30, 32.5], [100, 103]],
  });
  const t = transcriptDoc(
    [
      { at: 1.0, words: ['وصل', 'الوفد', 'إلى', 'المدينة', 'صباح', 'اليوم'] },
      // وقفة 1.2 ث تقطع المقتطف، ثم وقفة 0.4 ث داخل الجملة
      { at: 4.8, words: ['وقال', 'المتحدث', 'إن', 'الاجتماع'], gapS: 0.4 },
      // بداية متعثرة: كلمتان ثم الجملة كاملة بعد ثانية
      { at: 40.0, words: ['وأكد', 'المتحدث', 'أن'] },
      { at: 42.2, words: ['وأكد', 'المتحدث', 'أن', 'الاجتماع', 'سيعقد', 'غدا', 'في', 'القاعة', 'الكبرى'] },
      // إعادة: الجملة نفسها مرتين، والثانية تبقى
      { at: 60.0, words: ['بحضور', 'ممثلين', 'عن', 'الجهات', 'المعنية'] },
      { at: 70.0, words: ['بحضور', 'ممثلين', 'عن', 'الجهات', 'المعنية'] },
      // كلمات ضعيفة الثقة
      { at: 120.0, words: ['في', 'القاعة', 'الكبرى', 'صباح', 'غدا'], probability: 0.3 },
      // داخل اللقطة السوداء (55–60 ث): يسقط ببوابة الصورة
      { at: 55.5, words: ['وصل', 'الوفد', 'إلى', 'القاعة', 'الكبرى', 'اليوم'], wordS: 0.4, gapS: 0.2 },
    ].sort((a, b) => a.at - b.at),
    durationS,
  );
  return input(template, targetS, durationS, shots, t);
}

/** حالة عشوائية بالبذرة: مدة وقطع وأعلام وكلام وصمت ونشاط صوتي، والقالب والمدة المستهدفة. */
export function randomCase(seed: number): AssemblyInput {
  const next = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)];
  const durationS = pick([6, 20, 45, 90, 180, 420, 900]) + Math.round(next() * 10);
  const cuts: number[] = [];
  for (let t = 0.5 + next() * 6; t < durationS - 0.3; t += 0.6 + next() * 9) cuts.push(r3(t));
  const quality: Record<number, Partial<ShotQualityDoc>> = {};
  for (let i = 0; i <= cuts.length; i++) {
    const roll = next();
    if (roll < 0.1) quality[i] = { shaky: true, shake_px: 0.6 + next() };
    else if (roll < 0.18) quality[i] = { blurry: true, sharpness: 5 + next() * 20 };
    else if (roll < 0.24) quality[i] = { exposure: pick(['under', 'over', 'black', 'white'] as const) };
    else if (roll < 0.3 && i > 0) quality[i] = { duplicate_of: Math.floor(next() * i) };
    else if (roll < 0.34) quality[i] = { shaky: true, blurry: true, shake_px: 1.2 };
  }
  const silences: [number, number][] = [];
  for (let t = next() * 20; t < durationS - 1; t += 5 + next() * 30) {
    const len = 1 + next() * 3;
    silences.push([r3(t), r3(Math.min(durationS, t + len))]);
  }
  const mode = next();
  const activity: [number, number, number][] | undefined =
    mode < 0.5
      ? silences.map(([, end]) => [end, r3(Math.min(durationS, end + 1 + next() * 25)), r3(-50 + next() * 40)] as [number, number, number]).filter(([a, b]) => b > a)
      : undefined;
  const shots = shotsDoc({ cuts, durationS, quality, v2: next() > 0.1, silences: next() > 0.15 ? silences : undefined, activity });
  if (next() < 0.1) shots.shots = [];
  const utterances: Utterance[] = [];
  let t = next() * 3;
  while (t < durationS - 1 && next() > 0.05) {
    const words = sentence(next, 1 + Math.floor(next() * 14));
    const wordS = 0.15 + next() * 0.4;
    const gapS = next() < 0.2 ? 0.5 + next() * 0.5 : next() * 0.25;
    if (next() < 0.1 && utterances.length > 0) words.splice(0, words.length, ...utterances[utterances.length - 1].words);
    const u = { at: r3(t), words, wordS, gapS, probability: 0.2 + next() * 0.8 };
    const end = u.at + words.length * (wordS + gapS);
    if (end > durationS) break;
    utterances.push(u);
    t = end + 0.2 + next() * 4;
  }
  const transcript = next() < 0.75 ? transcriptDoc(utterances, durationS) : null;
  const template = pick(['news_report', 'vertical_story'] as const);
  const range = template === 'news_report' ? [60, 120] : [30, 60];
  const target = range[0] + Math.floor(next() * (range[1] - range[0] + 1));
  return input(template, target, durationS, shots, transcript, { warningCard: next() < 0.2, hasLocation: next() < 0.7 });
}
