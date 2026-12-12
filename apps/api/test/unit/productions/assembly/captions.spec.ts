import { assemble, captionCues, RULES_V1 } from '../../../../src/productions/assembly';
import { wrap } from '../../../../src/productions/assembly/captions';
import { input, randomCase, shotsDoc, storyCase, transcriptDoc } from '../../../fixtures/assembly/synthetic';

const cps = (s: string) => Array.from(s).length;

describe('captionCues (9:16 burned-in captions)', () => {
  it('maps the words of the selected soundbites to output time', () => {
    const inp = storyCase('vertical_story', 45);
    const edl = assemble(inp);
    const cues = captionCues(edl, inp.transcript!.doc);
    expect(cues.length).toBeGreaterThan(0);
    // أول مقتطف: الكلمات 1.0–3.6 ث في الأصل، والمقطع 0.88 ث يبدأ في الناتج عند 2 ث (بعد المقدمة)
    expect(cues[0]).toEqual({ start_ms: 2_120, end_ms: 4_720, lines: ['وصل الوفد إلى المدينة صباح اليوم'] });
    // البداية المتعثرة والإعادة الأولى والمقتطف في اللقطة السوداء لا تظهر
    const texts = cues.map((c) => c.lines.join(' '));
    expect(texts.filter((t) => t.startsWith('وأكد'))).toHaveLength(1);
    expect(texts.filter((t) => t.startsWith('بحضور'))).toHaveLength(1);
    expect(texts.some((t) => t.includes('القاعة الكبرى اليوم'))).toBe(false);
  });

  it('keeps every cue inside its clip, within two lines of 32 code points and 4 s, without overlap', () => {
    let checked = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const inp = randomCase(seed);
      if (inp.template !== 'vertical_story' || !inp.transcript) continue;
      const edl = assemble(inp);
      const cues = captionCues(edl, inp.transcript.doc);
      const spans = edl.clips.map((c) => [c.at_ms, c.at_ms + c.out_ms - c.in_ms]);
      cues.forEach((c, i) => {
        expect(c.lines.length).toBeGreaterThanOrEqual(1);
        expect(c.lines.length).toBeLessThanOrEqual(2);
        for (const l of c.lines) expect(cps(l)).toBeLessThanOrEqual(32);
        expect(c.end_ms).toBeGreaterThan(c.start_ms);
        expect(c.end_ms - c.start_ms).toBeLessThanOrEqual(RULES_V1.captions.maxCueMs + 1_000);
        expect(spans.some(([a, b]) => a <= c.start_ms && c.end_ms <= b)).toBe(true);
        if (i > 0) expect(c.start_ms).toBeGreaterThanOrEqual(cues[i - 1].end_ms);
      });
      expect(cues.length).toBeLessThanOrEqual(400);
      checked += cues.length;
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('breaks a cue at a gap over 500 ms and at 4 s', () => {
    const t = transcriptDoc(
      [
        { at: 1, words: ['وصل', 'الوفد', 'إلى'], gapS: 0.6 },
        { at: 6, words: Array.from({ length: 14 }, () => 'المدينة'), wordS: 0.3, gapS: 0.05 },
      ],
      20,
    );
    const inp = input('vertical_story', 30, 20, shotsDoc({ cuts: [10], durationS: 20 }), t);
    const cues = captionCues(assemble(inp), t);
    // فجوة 0.6 ث بين كل كلمتين في الجملة الأولى: ثلاث عبارات
    expect(cues.slice(0, 3).map((c) => c.lines)).toEqual([['وصل'], ['الوفد'], ['إلى']]);
    for (const c of cues.slice(3)) expect(c.end_ms - c.start_ms).toBeLessThanOrEqual(4_000);
  });

  it('is empty for the news report and for the audio-energy fallback', () => {
    const news = storyCase('news_report', 90);
    expect(captionCues(assemble(news), news.transcript!.doc)).toEqual([]);
    const v = storyCase('vertical_story', 45);
    const energy = assemble({ ...v, transcript: null });
    expect(energy.overlays.captions.burned_in).toBe(false);
    expect(captionCues(energy, v.transcript!.doc)).toEqual([]);
  });

  it('wraps by code points and splits a word longer than a line', () => {
    expect(wrap(['ا'.repeat(40)], 32)).toEqual(['ا'.repeat(32), 'ا'.repeat(8)]);
    expect(wrap(['وصل', 'الوفد', 'إلى', 'المدينة', 'صباح', 'اليوم', 'الكبرى'], 16)).toEqual(['وصل الوفد إلى', 'المدينة صباح', 'اليوم الكبرى']);
  });
});
