import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assemble, type ProductionEdl } from '../../../../src/productions/assembly';
import { violations } from '../../../fixtures/assembly/invariants';
import { input, SOURCE_ID, shotsDoc, storyCase, transcriptDoc } from '../../../fixtures/assembly/synthetic';

// الـ EDL الذهبي: UPDATE_GOLDEN=1 يعيد كتابته بعد تغيير مقصود في القواعد (ويُراجع الفرق في الطلب)
const GOLDEN = resolve(__dirname, '../../../fixtures/assembly/golden');
function golden(name: string, edl: ProductionEdl): void {
  const file = resolve(GOLDEN, `${name}.json`);
  const text = `${JSON.stringify(edl, null, 2)}\n`;
  if (process.env.UPDATE_GOLDEN === '1') {
    mkdirSync(GOLDEN, { recursive: true });
    writeFileSync(file, text);
  }
  expect(existsSync(file)).toBe(true);
  expect(text).toBe(readFileSync(file, 'utf8'));
}

const range = (edl: ProductionEdl, reason: string) => edl.excluded.filter((e) => e.reason === reason).map((e) => [e.in_ms, e.out_ms]);
const inside = (edl: ProductionEdl, a: number, b: number) => edl.clips.some((c) => Math.min(c.out_ms, b) - Math.max(c.in_ms, a) > 0);

describe('assemble: the story case of the plan', () => {
  const news = assemble(storyCase('news_report', 90));
  const vertical = assemble(storyCase('vertical_story', 45));

  it('matches the golden EDLs and keeps every invariant', () => {
    golden('story-news_report-90s', news);
    golden('story-vertical_story-45s', vertical);
    expect(violations(storyCase('news_report', 90), news)).toEqual([]);
    expect(violations(storyCase('vertical_story', 45), vertical)).toEqual([]);
  });

  it('records the template, the speech source, the finishing targets and the sequence', () => {
    expect(vertical).toMatchObject({
      template: 'vertical_story',
      aspect: 'vertical',
      speech_source: 'transcript',
      rules_version: 'assembly-v1',
      status: 'draft',
      route: 'local',
      finishing: { loudness_target_lufs: -14, true_peak_max_dbtp: -1, color: 'normalize_only' },
      overlays: { logo: true, captions: { burned_in: true, source: 'transcript' }, warning_card: false },
    });
    expect(news.overlays.captions).toEqual({ burned_in: false, source: null });
    expect(news.aspect).toBe('horizontal');
    expect(vertical.output.sequence.map((s) => s.kind)).toEqual(['intro', 'body', 'outro']);
    expect(vertical.output.duration_ms).toBeLessThanOrEqual(45_000);
  });

  it('drops the false start and the earlier of two equal takes, and hears neither under B-roll', () => {
    // البداية المتعثرة 40.0–41.25 ث، والإعادة الأولى 60.0–61.85 ث
    expect(range(vertical, 'false_start')).toEqual([[39_880, 41_450]]);
    expect(range(news, 'repeated_take')).toEqual([[59_880, 62_350]]);
    for (const edl of [news, vertical]) {
      expect(inside(edl, 40_000, 41_250)).toBe(false);
      expect(inside(edl, 60_000, 61_850)).toBe(false);
    }
    // الإعادة الثانية (70 ث) تبقى مقتطفًا كاملًا
    expect(vertical.clips.find((c) => c.in_ms === 69_880)).toMatchObject({ role: 'soundbite', speech: { segment_from: 6, word_from: 0, segment_to: 6, word_to: 4, words: 5 } });
  });

  it('keeps soundbites whole at word boundaries, and a 1.2 s pause splits them while 0.4 s does not', () => {
    const first = vertical.clips.filter((c) => c.role === 'soundbite').slice(0, 2);
    expect(first.map((c) => [c.in_ms, c.out_ms, c.speech?.words])).toEqual([
      [880, 3_800, 6],
      [4_680, 7_600, 4],
    ]);
    expect(range(vertical, 'silence')[0]).toEqual([3_800, 4_680]);
  });

  it('excludes a soundbite that lies in a black shot, and never puts B-roll in a flagged or repeated shot', () => {
    expect(range(news, 'poor_visual')).toContainEqual([55_380, 59_100]);
    expect(range(news, 'underexposed')).toContainEqual([55_000, 55_380]);
    expect(inside(news, 55_500, 58_900)).toBe(false);
    for (const [a, b] of [[10_000, 15_000], [25_000, 30_000], [70_000, 75_000], [100_000, 105_000]]) {
      expect(vertical.clips.filter((c) => c.role === 'b_roll').some((c) => Math.min(c.out_ms, b) - Math.max(c.in_ms, a) > 0)).toBe(false);
    }
    expect(news.excluded.find((e) => e.reason === 'repeated_shot')).toMatchObject({ duplicate_of_shot: 3 });
  });

  it('keeps a soundbite over one flag and says so in its quality', () => {
    // 42.2 ث تبدأ في لقطة مفرطة التعريض (40–45 ث): علم واحد لا يُسقط المقتطف
    expect(vertical.clips.find((c) => c.speech?.segment_from === 3)).toMatchObject({ role: 'soundbite', quality: { exposure: 'over' } });
  });

  it('puts the lower third on the first soundbite and the cover on the sharpest clean B-roll shot', () => {
    expect(vertical.overlays.lower_third).toEqual({ at_ms: 2_000, duration_ms: 4_000, title: 'from_material', location: true });
    const c = vertical.cover!;
    expect(c.reasons).toEqual(['sharpest_well_exposed']);
    const clip = vertical.clips.find((x) => x.in_ms <= c.at_ms && c.at_ms < x.out_ms)!;
    expect(clip.role).toBe('b_roll');
    expect(clip.shots).toContain(c.shot_index);
  });

  it('carries no transcript text', () => {
    for (const w of ['وصل', 'الوفد', 'المتحدث', 'القاعة']) expect(JSON.stringify(vertical)).not.toContain(w);
  });
});

describe('assemble: budget and edges', () => {
  it('opens with the warning card and shortens the body by its length', () => {
    const plain = assemble(storyCase('vertical_story', 30));
    const warned = assemble({ ...storyCase('vertical_story', 30), warningCard: true });
    expect(warned.output.sequence).toEqual([
      { kind: 'warning_card', duration_ms: 3_000 },
      { kind: 'intro', duration_ms: 2_000 },
      { kind: 'body' },
      { kind: 'outro', duration_ms: 2_000 },
    ]);
    expect(warned.overlays.warning_card).toBe(true);
    expect(warned.clips[0].at_ms).toBe(5_000);
    expect(warned.output.body_ms).toBeLessThanOrEqual(30_000 - 7_000);
    expect(plain.output.body_ms).toBeGreaterThan(warned.output.body_ms);
  });

  it('takes the shortest soundbite up to 1.25 × the body when none fits, and notes it', () => {
    // متن 26 ث؛ مقتطف واحد طويل 30 ث (أكثر من المتن وأقل من 1.25 منه)
    const words = Array.from({ length: 60 }, (_, i) => ['وصل', 'الوفد', 'إلى', 'المدينة'][i % 4]);
    const t = transcriptDoc([{ at: 1, words, wordS: 0.4, gapS: 0.1 }], 40);
    const edl = assemble(input('vertical_story', 30, 40, shotsDoc({ cuts: [10, 20, 30], durationS: 40 }), t));
    expect(edl.clips).toHaveLength(1);
    expect(edl.clips[0].reasons).toEqual(['soundbite_whole', 'shortest_soundbite', 'chronological']);
    expect(edl.notes).toContain('soundbite_over_body');
    expect(edl.output.duration_ms).toBeGreaterThan(30_000);
    expect(edl.output.duration_ms).toBeLessThanOrEqual(60_000);
    // أطول من 1.25 × المتن: لا مقتطف، والتغطية لا تقع على الكلام، فلا شيء صالح
    const long = transcriptDoc([{ at: 1, words: [...words, ...words.slice(0, 20)], wordS: 0.4, gapS: 0.1 }], 45);
    const none = assemble(input('vertical_story', 30, 45, shotsDoc({ cuts: [10, 20, 30], durationS: 45 }), long));
    expect(none.clips.filter((c) => c.role === 'soundbite')).toHaveLength(0);
    expect(none.excluded.some((e) => e.reason === 'over_budget')).toBe(true);
  });

  it('never pads or loops a short source', () => {
    const edl = assemble(input('news_report', 60, 12, shotsDoc({ cuts: [4, 8], durationS: 12 }), transcriptDoc([], 12)));
    expect(edl.notes).toEqual(expect.arrayContaining(['short_source', 'no_speech']));
    expect(edl.output.body_ms).toBeLessThanOrEqual(12_000);
    expect(edl.clips.every((c) => c.role === 'b_roll')).toBe(true);
  });

  it('uses one pseudo-shot over the whole source when there are no shots', () => {
    const edl = assemble(input('news_report', 60, 20, { format_version: 2, shots: [] }, null));
    expect(edl.notes).toEqual(expect.arrayContaining(['no_shot_boundaries', 'no_audio_signal', 'no_speech', 'quality_unknown']));
    expect(edl.clips).toEqual([expect.objectContaining({ role: 'b_roll', shots: [0], in_ms: 8_000, out_ms: 12_000 })]);
  });

  it('leaves no clip and no cover when every shot is black', () => {
    const quality = Object.fromEntries([0, 1, 2].map((i) => [i, { exposure: 'black' as const }]));
    const t = transcriptDoc([{ at: 1, words: ['وصل', 'الوفد', 'إلى', 'المدينة', 'صباح'] }], 15);
    const edl = assemble(input('news_report', 60, 15, shotsDoc({ cuts: [5, 10], durationS: 15, quality }), t));
    expect(edl.clips).toEqual([]);
    expect(edl.cover).toBeNull();
    expect(edl.notes).toContain('no_speech');
    // المقتطف في اللقطة السوداء «poor_visual»، والباقي «underexposed»
    expect(edl.excluded).toEqual([
      { source_file_id: SOURCE_ID, in_ms: 0, out_ms: 880, reason: 'underexposed' },
      { source_file_id: SOURCE_ID, in_ms: 880, out_ms: 3_350, reason: 'poor_visual' },
      { source_file_id: SOURCE_ID, in_ms: 3_350, out_ms: 15_000, reason: 'underexposed' },
    ]);
  });

  it('treats missing v2 quality fields as unknown, which counts as ok', () => {
    const edl = assemble(input('news_report', 60, 30, shotsDoc({ cuts: [10, 20], durationS: 30, v2: false }), null));
    expect(edl.clips.length).toBeGreaterThan(0);
    expect(edl.notes).toContain('no_audio_signal');
    expect(edl.notes).toContain('quality_unknown');
    // الاهتزاز مقيس في v1، والضبابية والتعريض مجهولان
    expect(edl.clips.every((c) => c.quality.shaky === false && c.quality.blurry === null && c.quality.exposure === null)).toBe(true);
    expect(edl.cover?.reasons).toEqual(['first_selected_shot']);
  });

  it('refuses a target outside the template range', () => {
    expect(() => assemble(storyCase('vertical_story', 61))).toThrow(RangeError);
    expect(() => assemble(storyCase('news_report', 59))).toThrow(RangeError);
    expect(() => assemble({ ...storyCase('news_report', 60), targetDurationMs: 60_000.5 })).toThrow(RangeError);
  });
});

describe('assemble: without a transcript (audio-energy fallback, coordinator decision 4)', () => {
  const durationS = 60;
  const cuts = [6, 12, 18, 24, 30, 36, 42, 48, 54];

  it('takes soundbites from the worker activity ranges, without captions or speech references', () => {
    const shots = shotsDoc({ cuts, durationS, silences: [[10, 12], [40, 43]], activity: [[2, 9.5, -22], [13, 25, -30], [44, 47, -55], [48, 58.5, -18]] });
    const edl = assemble(input('vertical_story', 40, durationS, shots, null));
    expect(edl.speech_source).toBe('audio_energy');
    expect(edl.inputs.transcript_file_id).toBeNull();
    expect(edl.overlays.captions).toEqual({ burned_in: false, source: null });
    const sb = edl.clips.filter((c) => c.role === 'soundbite');
    // 44–47 ث أخفت من −40 dBFS: ليس كلامًا
    expect(sb.map((c) => [c.in_ms, c.out_ms])).toEqual([[1_880, 9_700], [12_880, 25_200], [47_880, 58_700]]);
    expect(sb.every((c) => c.reasons[0] === 'voiced_range' && c.speech === undefined)).toBe(true);
    expect(violations(input('vertical_story', 40, durationS, shots, null), edl)).toEqual([]);
    golden('energy-activity-vertical_story-40s', edl);
  });

  it('falls back to the gaps between silences when the worker wrote no activity', () => {
    const shots = shotsDoc({ cuts, durationS, silences: [[0, 3], [11, 13], [28, 30], [52, 60]] });
    const edl = assemble(input('news_report', 60, durationS, shots, null));
    // 3–11 و13–28 كلام؛ 30–52 أطول من 20 ث فهو ضجيج محيط لا مقتطف
    const sb = edl.clips.filter((c) => c.role === 'soundbite');
    expect(sb).toHaveLength(2);
    expect(sb[0].in_ms <= 2_880 && sb[0].out_ms >= 11_200 && sb[1].in_ms <= 12_880 && sb[1].out_ms >= 28_200).toBe(true);
    expect(sb.some((c) => c.out_ms > 30_200)).toBe(false);
    // الوقفة بين المقتطفين لا تملؤها تغطية
    expect(range(edl, 'silence')).toContainEqual([11_200, 12_880]);
    expect(edl.notes).not.toContain('no_audio_signal');
    expect(violations(input('news_report', 60, durationS, shots, null), edl)).toEqual([]);
  });

  it('builds B-roll only and notes no_audio_signal when neither activity nor silences exist', () => {
    const edl = assemble(input('news_report', 60, durationS, shotsDoc({ cuts, durationS }), null));
    expect(edl.notes).toContain('no_audio_signal');
    expect(edl.clips.length).toBeGreaterThan(0);
    expect(edl.clips.every((c) => c.role === 'b_roll')).toBe(true);
  });

  it('does not take gaps between silences as speech in a source without audio', () => {
    const quality = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, { audio_rms_dbfs: null, audio_peak_dbfs: null }]));
    const edl = assemble(input('news_report', 60, durationS, shotsDoc({ cuts, durationS, silences: [], quality }), null));
    expect(edl.notes).toContain('no_audio_signal');
    expect(edl.clips.every((c) => c.role === 'b_roll')).toBe(true);
  });
});
