/**
 * ثوابت الـ EDL التي يجب أن تصح لكل مدخل (الخطة §4، «الاختبارات»). تعيد قائمة المخالفات، فارغة إن صحت كلها.
 */
import { RULES_V1, type AssemblyInput, type ProductionEdl } from '../../../src/productions/assembly';

const shuffle = <T>(xs: readonly T[], seed: number): T[] => {
  const out = [...xs];
  let a = seed >>> 0 || 1;
  for (let i = out.length - 1; i > 0; i--) {
    a = (Math.imul(a, 1103515245) + 12345) >>> 0;
    const j = a % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/** المدخل نفسه بترتيب مختلف للمصفوفات التي لا يعني ترتيبها شيئًا (اللقطات والصمت والنشاط). */
export function shuffled(input: AssemblyInput, seed: number): AssemblyInput {
  const doc = input.shots.doc;
  return {
    ...input,
    shots: {
      ...input.shots,
      doc: {
        ...doc,
        shots: shuffle(doc.shots, seed),
        ...(doc.silences ? { silences: shuffle(doc.silences, seed + 1) } : {}),
        ...(doc.activity ? { activity: shuffle(doc.activity, seed + 2) } : {}),
      },
    },
  };
}

export function violations(input: AssemblyInput, edl: ProductionEdl): string[] {
  const v: string[] = [];
  const rules = RULES_V1;
  const tpl = rules.templates[input.template];
  const dur = input.source.durationMs;
  const fixed = (input.warningCard ? rules.warningCardMs : 0) + rules.introMs + rules.outroMs;
  const before = fixed - rules.outroMs;
  let at = before;
  let prevOut = -1;
  for (const c of edl.clips) {
    if (c.in_ms < 0 || c.out_ms > dur || c.out_ms <= c.in_ms) v.push(`clip ${c.index} outside the source`);
    if (c.in_ms < prevOut) v.push(`clip ${c.index} not chronological or overlapping`);
    if (prevOut >= 0 && c.in_ms - prevOut < rules.mergeGapMs) v.push(`clip ${c.index} should have been merged`);
    if (c.out_ms - c.in_ms < rules.minClipMs) v.push(`clip ${c.index} shorter than the minimum`);
    if (c.at_ms !== at) v.push(`clip ${c.index} at_ms ${c.at_ms} != ${at}`);
    if (c.source_file_id !== input.source.fileId) v.push(`clip ${c.index} source`);
    at += c.out_ms - c.in_ms;
    prevOut = c.out_ms;
  }
  const body = at - before;
  if (edl.output.body_ms !== body) v.push('body_ms');
  if (edl.output.duration_ms !== fixed + body) v.push('duration_ms');
  const over = edl.notes.includes('soundbite_over_body');
  if (edl.output.duration_ms > input.targetDurationMs && !over) v.push('total over target without the note');
  if (over && edl.output.duration_ms > tpl.maxMs) v.push('soundbite_over_body beyond the template maximum');
  if (over !== edl.clips.some((c) => c.reasons.includes('shortest_soundbite'))) v.push('soundbite_over_body and shortest_soundbite disagree');

  // حواف المقتطف على حواف الكلمات ± الهامش (أو تُقص عند الحافة أو المجاور)
  const doc = input.transcript?.doc;
  if (doc) {
    const ms = (s: number) => Math.round(s * 1000);
    for (const c of edl.clips) {
      if (!c.speech) continue;
      const first = doc.segments[c.speech.segment_from]?.words[c.speech.word_from];
      const last = doc.segments[c.speech.segment_to]?.words[c.speech.word_to];
      if (!first || !last) {
        v.push(`clip ${c.index} speech points to a missing word`);
        continue;
      }
      const sbStart = Math.max(0, ms(first.start) - rules.padBeforeMs);
      const sbEnd = Math.min(dur, ms(last.end) + rules.padAfterMs);
      if (c.in_ms > Math.max(0, ms(first.start))) v.push(`clip ${c.index} starts after its first word`);
      if (c.out_ms < Math.min(dur, ms(last.end))) v.push(`clip ${c.index} ends before its last word`);
      // دمج مع تغطية مجاورة قد يمد المقطع؛ بلا دمج فالحافة هي الكلمة والهامش أو أقل منه
      if (!c.reasons.includes('merged') && (c.in_ms < sbStart || c.out_ms > sbEnd)) v.push(`clip ${c.index} edges beyond word ± padding`);
    }
  }
  if (!doc && edl.clips.some((c) => c.speech)) v.push('speech without a transcript');
  if (edl.speech_source !== (doc ? 'transcript' : 'audio_energy')) v.push('speech_source');
  if (edl.overlays.captions.burned_in && (input.template !== 'vertical_story' || !doc)) v.push('captions outside a transcribed vertical story');

  // لا تغطية داخل لقطة معلّمة أو مكررة
  for (const c of edl.clips.filter((x) => x.role === 'b_roll')) {
    for (const s of input.shots.doc.shots) {
      const q = s.quality ?? {};
      const bad = q.shaky === true || q.blurry === true || (q.exposure != null && q.exposure !== 'ok') || Number.isInteger(q.duplicate_of);
      const o = Math.min(c.out_ms, Math.round(s.end * 1000)) - Math.max(c.in_ms, Math.round(s.start * 1000));
      if (bad && o > 0) v.push(`b_roll clip ${c.index} inside flagged shot ${s.index}`);
    }
  }
  // المستبعد لا يقع على المختار، وحدوده داخل الأصل
  for (const e of edl.excluded) {
    if (e.in_ms < 0 || e.out_ms > dur || e.out_ms <= e.in_ms) v.push('excluded outside the source');
    if (edl.clips.some((c) => Math.min(c.out_ms, e.out_ms) - Math.max(c.in_ms, e.in_ms) > 0)) v.push(`excluded ${e.reason} overlaps a clip`);
  }
  if (edl.cover && !edl.clips.some((c) => c.in_ms <= edl.cover!.at_ms && edl.cover!.at_ms < c.out_ms)) v.push('cover outside the clips');
  if (edl.clips.length > 0 && !edl.cover) v.push('no cover');
  if (edl.notes.includes('no_speech') !== !edl.clips.some((c) => c.role === 'soundbite')) v.push('no_speech disagrees with the clips');
  const lt = edl.overlays.lower_third;
  if (edl.clips.length > 0 && (lt.at_ms < before || lt.at_ms + lt.duration_ms > before + body)) v.push('lower third outside the body');
  if (edl.output.duration_ms < tpl.minMs && !edl.notes.includes('short_source')) v.push('short without the note');
  const text = JSON.stringify(edl);
  for (const w of doc?.segments.flatMap((s) => s.words.map((x) => x.text)) ?? []) if (text.includes(w)) v.push('transcript text in the EDL');
  return [...new Set(v)];
}
