import { words as transcriptWords, type Word } from './inputs';
import { RULES_V1, type AssemblyRules } from './rules';
import type { CaptionCue, EdlClip, ProductionEdl, TranscriptDoc } from './types';

/**
 * عبارات الترجمة المحروقة في «قصة عمودية» (9:16 وحدها، القاعدة 10). تُحسب عند قراءة المهمة ولا تُخزَّن، فلا يُحفظ نص
 * التفريغ في مكان جديد (الخطة §0). منطق `captions.build_cues` في عامل الذكاء الاصطناعي نفسه بحدود الشاشة العمودية:
 * سطران × 32 محرفًا، و4 ث للعبارة، وتنقطع عند فجوة > 500 ms وعند حد المقطع.
 *
 * كلمات المقتطفات المختارة وحدها، بأزمنة الناتج (بعد البطاقة والمقدمة). لا تتداخل عبارتان، ولا تتجاوز عبارة مقطعها.
 */
export type CaptionLayout = AssemblyRules['captions'];

const STRIP = /[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const points = (s: string): number => Array.from(s).length;

function chunks(word: string, max: number): string[] {
  const cps = Array.from(word);
  const out: string[] = [];
  for (let i = 0; i < cps.length; i += max) out.push(cps.slice(i, i + max).join(''));
  return out;
}

export function wrap(words: readonly string[], maxChars: number): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const w of words.flatMap((x) => chunks(x, maxChars))) {
    const cand = cur ? `${cur} ${w}` : w;
    if (points(cand) > maxChars && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = cand;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

interface Timed {
  startMs: number;
  endMs: number;
  text: string;
}

function inClip(w: Word, c: EdlClip): boolean {
  const s = c.speech!;
  const after = w.seg > s.segment_from || (w.seg === s.segment_from && w.idx >= s.word_from);
  const before = w.seg < s.segment_to || (w.seg === s.segment_to && w.idx <= s.word_to);
  return after && before;
}

export function captionCues(edl: ProductionEdl, transcript: TranscriptDoc, layout: CaptionLayout = RULES_V1.captions): CaptionCue[] {
  if (!edl.overlays.captions.burned_in) return [];
  const all = transcriptWords(transcript, edl.inputs.source_duration_ms);
  const cues: CaptionCue[] = [];
  for (const clip of edl.clips) {
    if (!clip.speech) continue;
    const clipEnd = clip.at_ms + (clip.out_ms - clip.in_ms);
    const toOut = (t: number) => Math.min(clipEnd, Math.max(clip.at_ms, clip.at_ms + (t - clip.in_ms)));
    const timed: Timed[] = all
      .filter((w) => inClip(w, clip))
      .map((w) => ({ startMs: toOut(w.startMs), endMs: toOut(w.endMs), text: w.text.replace(STRIP, '').trim() }))
      .filter((w) => w.text);
    const group: Timed[] = [];
    const flush = () => {
      if (group.length === 0) return;
      const start = group[0].startMs;
      cues.push({ start_ms: start, end_ms: Math.max(group[group.length - 1].endMs, start + 1), lines: wrap(group.map((g) => g.text), layout.maxLineChars) });
      group.length = 0;
    };
    for (const w of timed) {
      if (group.length > 0) {
        const lines = wrap([...group.map((g) => g.text), w.text], layout.maxLineChars);
        const tooLong = lines.length > layout.maxLines || w.endMs - group[0].startMs > layout.maxCueMs;
        if (tooLong || w.startMs - group[group.length - 1].endMs > layout.gapMs) flush();
      }
      group.push(w);
    }
    flush();
  }
  // كلمة واحدة أطول من سطرين تُقسم أجزاءً، فيُحفظ حد السطرين بقطع العبارة؛ ولا تداخل بين عبارتين
  const out: CaptionCue[] = [];
  cues.forEach((c, i) => {
    const next = cues[i + 1];
    const end = next ? Math.min(c.end_ms, next.start_ms) : c.end_ms;
    out.push({ start_ms: c.start_ms, end_ms: Math.max(end, c.start_ms + 1), lines: c.lines.slice(0, layout.maxLines) });
  });
  return out.slice(0, layout.maxCues);
}
