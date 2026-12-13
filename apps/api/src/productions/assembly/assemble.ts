import { brollCandidates, type BrollCandidate } from './broll';
import { excludedRanges, type Annotation } from './excluded';
import { dropRepeats, type Dropped } from './false-starts';
import { overlap, timeline, type Range, type Shot, type Timeline } from './inputs';
import { RULES_V1, type AssemblyRules } from './rules';
import { energyCandidates, speechCandidates, type Candidate } from './soundbites';
import type { AssemblyInput, ClipReason, EdlClip, EdlNote, EdlSequenceItem, ProductionEdl } from './types';
import { badCoverage, clipQuality, flagged, shotReason, shotsIn, visualFactor } from './visual';

/**
 * التجميع الآلي v1 (ADR 0127، الخطة §4): قواعد حتمية لا نموذج لغوي. دالة صرفة بلا إدخال ولا إخراج: المدخل نفسه
 * يعطي الـ EDL نفسه بايتًا بايتًا، وترتيب اللقطات في الملف لا يغيّره.
 *
 * 1. المقتطفات من التفريغ، أو من طاقة الصوت حين لا تفريغ (`speech_source`)، ثم البدايات المتعثرة والإعادات.
 * 2. بوابة الصورة: يُسقط المقتطف إن وقع نصفه في لقطات سوداء أو بيضاء أو بعلمين؛ وإلا يبقى بملاحظة جودة.
 * 3. الميزانية: المتن = المستهدف − المقدمة − الخاتمة − بطاقة التحذير. المقتطفات بالدرجة ما اتسعت، ولا يُقص مقتطف أبدًا.
 * 4. التغطية بالدرجة حتى المتن، ثم الترتيب الزمني ودمج ما تقاربت حدوده.
 * 5. الشريط السفلي، والغلاف، وما استُبعد وسببه.
 *
 * لا نص في الـ EDL: الكلمات بأرقامها في `transcript.json` وحدها.
 */

interface Part extends Range {
  role: 'soundbite' | 'b_roll';
  score: number;
  candidate?: Candidate;
  broll?: BrollCandidate;
  shortest?: boolean;
}

const round4 = (v: number): number => Math.round(v * 10_000) / 10_000;
const len = (r: Range): number => r.endMs - r.startMs;
const byScore = (a: Part, b: Part): number => b.score - a.score || a.startMs - b.startMs;

export function assemble(input: AssemblyInput, rules: AssemblyRules = RULES_V1): ProductionEdl {
  const tpl = rules.templates[input.template];
  if (!tpl) throw new RangeError('unknown template');
  const target = input.targetDurationMs;
  if (!Number.isInteger(target) || target < tpl.minMs || target > tpl.maxMs) throw new RangeError('target duration outside the template range');
  const durationMs = input.source.durationMs;
  if (!Number.isInteger(durationMs) || durationMs <= 0) throw new RangeError('source duration must be a positive integer');

  const tl = timeline(input.transcript?.doc ?? null, input.shots.doc, durationMs);
  const speechSource = input.transcript ? 'transcript' : 'audio_energy';
  const notes = new Set<EdlNote>();
  if (tl.pseudoShot) notes.add('no_shot_boundaries');
  if (!tl.shots.some((s) => s.v2)) notes.add('quality_unknown');
  const annotations: Annotation[] = [];

  // 1. المرشحون
  let candidates: Candidate[] = [];
  let dropped: Dropped[] = [];
  // كل كلام (أو مدى صوتي مرشح) لا تقع عليه تغطية، فلا يُقص كلام في منتصفه ولا تُسمع إعادة أو بداية متعثرة
  let speech: Candidate[] = [];
  if (input.transcript) {
    const all = speechCandidates(tl, rules);
    ({ dropped } = dropRepeats(all, rules));
    const out = new Set(dropped.map((d) => d.candidate));
    candidates = all.filter((c) => c.eligible && !out.has(c));
    speech = all;
  } else {
    const energy = energyCandidates(tl, rules);
    if (energy === null) notes.add('no_audio_signal');
    candidates = energy ?? [];
    speech = candidates;
  }
  for (const d of dropped) annotations.push({ startMs: d.candidate.startMs, endMs: d.candidate.endMs, reason: d.reason });
  const droppedSet = new Set(dropped.map((d) => d.candidate));
  for (const c of speech) {
    if (!c.eligible && !droppedSet.has(c)) annotations.push({ startMs: c.startMs, endMs: c.endMs, reason: 'too_short' });
  }

  // 2. بوابة الصورة
  const gated: Part[] = [];
  for (const c of candidates) {
    const bad = badCoverage(c, tl.shots);
    if (bad.ratio >= rules.visualExcludeRatio) {
      annotations.push({ startMs: c.startMs, endMs: c.endMs, reason: 'poor_visual' });
      continue;
    }
    gated.push({ startMs: c.startMs, endMs: c.endMs, role: 'soundbite', score: round4(c.baseScore * visualFactor(c, tl.shots)), candidate: c });
  }

  // 3. الميزانية: المقتطفات
  const before = (input.warningCard ? rules.warningCardMs : 0) + rules.introMs;
  const fixed = before + rules.outroMs;
  const body = target - fixed;
  // المدة تُحسب بعد الدمج: دمج مقطعين متقاربين يضيف الفجوة القصيرة بينهما
  const fits = (parts: Part[]) => merge(parts, rules).reduce((a, m) => a + len(m), 0) <= body;
  const soundbites: Part[] = [];
  for (const p of [...gated].sort(byScore)) if (fits([...soundbites, p])) soundbites.push(p);
  if (soundbites.length === 0 && gated.length > 0) {
    const cap = Math.min(Math.floor(rules.shortestFallbackFactor * body), tpl.maxMs - fixed);
    const shortest = [...gated].sort((a, b) => len(a) - len(b) || a.startMs - b.startMs)[0];
    if (len(shortest) <= cap) {
      soundbites.push({ ...shortest, shortest: true });
      notes.add('soundbite_over_body');
    }
  }

  // 4. التغطية بالدرجة ما اتسع المتن
  const brolls = brollCandidates(tl.shots, speechBlocks(speech, rules), rules);
  const chosenB: Part[] = [];
  for (const b of brolls.map((c): Part => ({ startMs: c.startMs, endMs: c.endMs, role: 'b_roll', score: c.score, broll: c })).sort(byScore)) {
    if (fits([...soundbites, ...chosenB, b])) chosenB.push(b);
  }
  const merged = merge([...soundbites, ...chosenB], rules).filter((m) => len(m) >= rules.minClipMs);

  // 5. الترتيب الزمني ومواضع الناتج
  let at = before;
  const clips: EdlClip[] = merged.map((m, index) => {
    const clip = toClip(m, index, at, input.source.fileId, tl, speechSource === 'transcript');
    at += len(m);
    return clip;
  });
  const bodyMs = at - before;
  const outputMs = fixed + bodyMs;
  if (outputMs < tpl.minMs) notes.add('short_source');
  if (!clips.some((c) => c.role === 'soundbite')) notes.add('no_speech');

  // ما لم يُختر
  for (const s of tl.shots) {
    if (s.duplicateOf !== null) annotations.push({ startMs: s.startMs, endMs: s.endMs, reason: 'repeated_shot', duplicateOf: s.duplicateOf });
    const r = shotReason(s);
    if (r) annotations.push({ startMs: s.startMs, endMs: s.endMs, reason: r });
  }
  for (const s of tl.silences ?? []) annotations.push({ ...s, reason: 'silence' });
  for (let i = 1; i < tl.words.length; i++) {
    const gap = { startMs: tl.words[i - 1].endMs, endMs: tl.words[i].startMs };
    if (len(gap) > rules.wordGapMs && len(gap) <= rules.pauseMaxMs) annotations.push({ ...gap, reason: 'silence' });
  }
  const chosenSoundbites = new Set(soundbites.map((p) => p.candidate));
  const chosenBroll = new Set(chosenB.map((p) => p.broll));
  for (const p of gated) if (!chosenSoundbites.has(p.candidate)) annotations.push({ startMs: p.startMs, endMs: p.endMs, reason: 'over_budget' });
  for (const b of brolls) if (!chosenBroll.has(b)) annotations.push({ startMs: b.startMs, endMs: b.endMs, reason: 'over_budget' });

  const firstSoundbite = clips.find((c) => c.role === 'soundbite');
  const bodyEnd = before + bodyMs;
  let ltAt = firstSoundbite ? firstSoundbite.at_ms : before + rules.lowerThirdFallbackOffsetMs;
  ltAt = Math.max(before, Math.min(ltAt, bodyEnd - rules.lowerThirdMs));
  const ltDuration = Math.max(1, Math.min(rules.lowerThirdMs, bodyEnd - ltAt));

  const sequence: EdlSequenceItem[] = [
    ...(input.warningCard ? [{ kind: 'warning_card' as const, duration_ms: rules.warningCardMs }] : []),
    { kind: 'intro', duration_ms: rules.introMs },
    { kind: 'body' },
    { kind: 'outro', duration_ms: rules.outroMs },
  ];
  const captioned = input.template === 'vertical_story' && clips.some((c) => c.speech);

  return {
    format_version: 1,
    rules_version: rules.version,
    status: 'draft',
    route: 'local',
    template: input.template,
    aspect: tpl.aspect,
    target_duration_ms: target,
    source_start_pts_us: input.source.startPtsUs,
    speech_source: speechSource,
    inputs: {
      source_file_id: input.source.fileId,
      source_duration_ms: durationMs,
      transcript_file_id: input.transcript?.fileId ?? null,
      transcript_sha256: input.transcript?.sha256 ?? null,
      shots_file_id: input.shots.fileId,
      shots_sha256: input.shots.sha256,
    },
    output: { duration_ms: outputMs, body_ms: bodyMs, sequence },
    clips,
    excluded: excludedRanges(annotations, merged, input.source.fileId, rules.minExcludedMs),
    overlays: {
      logo: true,
      lower_third: { at_ms: ltAt, duration_ms: ltDuration, title: 'from_material', location: input.hasLocation },
      captions: { burned_in: captioned, source: captioned ? 'transcript' : null },
      warning_card: input.warningCard,
    },
    cover: cover(clips, tl.shots, input.source.fileId),
    finishing: { loudness_target_lufs: rules.loudnessTargetLufs, true_peak_max_dbtp: rules.truePeakMaxDbtp, color: 'normalize_only' },
    notes: [...notes].sort(),
  };
}

/**
 * الكلام كتلًا: سلسلتان بينهما وقفة لا تتجاوز `pauseMaxMs` كتلة واحدة. التغطية لا تقع في كتلة، فلا تملأ وقفة بين
 * مقتطفين فتعيدها إلى الناتج (صمت > 0.7 ث يُقص).
 */
function speechBlocks(speech: readonly Range[], rules: AssemblyRules): Range[] {
  const out: Range[] = [];
  for (const r of [...speech].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)) {
    const last = out[out.length - 1];
    if (last && r.startMs - last.endMs <= rules.pauseMaxMs) last.endMs = Math.max(last.endMs, r.endMs);
    else out.push({ startMs: r.startMs, endMs: r.endMs });
  }
  return out;
}

interface Merged extends Range {
  parts: Part[];
}

/** بترتيب التصوير؛ مقطعان بينهما أقل من `mergeGapMs` يصيران مقطعًا واحدًا. */
function merge(parts: readonly Part[], rules: AssemblyRules): Merged[] {
  const out: Merged[] = [];
  for (const p of [...parts].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)) {
    const last = out[out.length - 1];
    if (last && p.startMs - last.endMs < rules.mergeGapMs) {
      last.endMs = Math.max(last.endMs, p.endMs);
      last.parts.push(p);
    } else {
      out.push({ startMs: p.startMs, endMs: p.endMs, parts: [p] });
    }
  }
  return out;
}

function toClip(m: Merged, index: number, atMs: number, fileId: string, tl: Timeline, fromTranscript: boolean): EdlClip {
  const sb = m.parts.find((p) => p.role === 'soundbite');
  const reasons: ClipReason[] = [];
  if (sb) reasons.push(fromTranscript ? 'soundbite_whole' : 'voiced_range');
  if (sb?.shortest) reasons.push('shortest_soundbite');
  if (!sb || m.parts.length > 1) reasons.push('best_remaining_shot');
  if (m.parts.length > 1) reasons.push('merged');
  reasons.push('chronological');
  const words = sb?.candidate?.words ?? [];
  const first = words[0];
  const last = words[words.length - 1];
  return {
    index,
    source_file_id: fileId,
    in_ms: m.startMs,
    out_ms: m.endMs,
    at_ms: atMs,
    role: sb ? 'soundbite' : 'b_roll',
    reasons: [...new Set(reasons)],
    score: Math.max(...m.parts.map((p) => p.score)),
    ...(first && last
      ? { speech: { segment_from: first.seg, word_from: first.idx, segment_to: last.seg, word_to: last.idx, words: words.length } }
      : {}),
    shots: shotsIn(m, tl.shots),
    quality: clipQuality(m, tl.shots),
  };
}

/**
 * أحدّ لقطة سليمة التعريض بين لقطات المقاطع المختارة، التغطية أولًا، في وسط تقاطعها مع المقطع (القاعدة 9). وحين لا
 * قياس للحدة (shots.json v1) فوسط أول لقطة مختارة.
 */
function cover(clips: readonly EdlClip[], shots: readonly Shot[], fileId: string): ProductionEdl['cover'] {
  const pools = [clips.filter((c) => c.role === 'b_roll'), clips.filter((c) => c.role === 'soundbite')];
  for (const pool of pools) {
    const options: { shot: Shot; range: Range; score: number }[] = [];
    for (const c of pool) {
      for (const s of shots) {
        const range = { startMs: Math.max(c.in_ms, s.startMs), endMs: Math.min(c.out_ms, s.endMs) };
        if (overlap({ startMs: c.in_ms, endMs: c.out_ms }, s) === 0) continue;
        const exposure = Math.max(0, 1 - (s.clipLow ?? 0) - (s.clipHigh ?? 0));
        options.push({ shot: s, range, score: (s.sharpness ?? 0) * exposure });
      }
    }
    const clean = options.filter((o) => !flagged(o.shot));
    const pick = (clean.length > 0 ? clean : options).reduce<(typeof options)[number] | null>(
      (a, o) => (!a || o.score > a.score ? o : a),
      null,
    );
    if (pick) {
      const measured = options.some((o) => o.shot.sharpness !== null);
      const chosen = measured ? pick : options.reduce((a, o) => (o.range.startMs < a.range.startMs ? o : a));
      return {
        source_file_id: fileId,
        at_ms: chosen.range.startMs + Math.floor(len(chosen.range) / 2),
        shot_index: chosen.shot.index,
        reasons: [measured ? 'sharpest_well_exposed' : 'first_selected_shot'],
      };
    }
  }
  return null;
}
