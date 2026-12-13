import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { assemble } from '../../../../src/productions/assembly';
import { shuffled, violations } from '../../../fixtures/assembly/invariants';
import { input, randomCase, shotsDoc, transcriptDoc, type Utterance } from '../../../fixtures/assembly/synthetic';

/** أطول أصل يقبله الإنتاج الآلي افتراضيًا (30 دقيقة): لقطة كل ثانيتين، وكلام متصل بوقفات، وأعلام وصمت. */
function longest(): Parameters<typeof assemble>[0] {
  const durationS = 1800;
  const cuts = Array.from({ length: 899 }, (_, i) => (i + 1) * 2);
  const quality = Object.fromEntries(cuts.map((_, i) => [i, i % 7 === 0 ? { shaky: true, shake_px: 1 } : i % 11 === 0 ? { blurry: true } : {}]));
  const silences: [number, number][] = Array.from({ length: 300 }, (_, i) => [i * 6 + 4, i * 6 + 5.2]);
  const words = ['وصل', 'الوفد', 'إلى', 'المدينة', 'صباح', 'اليوم', 'الكبرى', 'غدا'];
  const utt: Utterance[] = [];
  for (let t = 0.5, k = 0; t < durationS - 5; t += 4.2, k++) utt.push({ at: t, words: words.slice(k % 3, (k % 3) + 5), wordS: 0.4, gapS: 0.15 });
  return input('news_report', 120, durationS, shotsDoc({ cuts, durationS, quality, silences }), transcriptDoc(utt, durationS));
}

// ثوابت التجميع على آلاف الحالات الاصطناعية بالبذرة. ASSEMBLY_MEASURE=<ملف> يكتب القياس بمخطط measurement.json
// (docs/measurements/api/)؛ بدونه يتحقق فقط.
const CASES = Number(process.env.ASSEMBLY_CASES ?? 3000);

describe('assembly invariants over seeded synthetic cases', () => {
  it(`holds for ${CASES} cases, and the EDL does not depend on the order of shots, silences or activity`, () => {
    const started = new Date();
    const times: number[] = [];
    const failures: string[] = [];
    const tally = { transcript: 0, audio_energy: 0, empty: 0, soundbites: 0, b_roll: 0, excluded: 0, shuffled_identical: 0, over_target: 0, short_source: 0 };
    for (let seed = 1; seed <= CASES; seed++) {
      const input = randomCase(seed);
      const t0 = performance.now();
      const edl = assemble(input);
      times.push(performance.now() - t0);
      const v = violations(input, edl);
      if (v.length > 0) failures.push(`seed ${seed}: ${v.join('; ')}`);
      const again = JSON.stringify(assemble(shuffled(input, seed)));
      if (again === JSON.stringify(edl)) tally.shuffled_identical++;
      else failures.push(`seed ${seed}: shuffled input changed the EDL`);
      tally[edl.speech_source]++;
      if (edl.clips.length === 0) tally.empty++;
      tally.soundbites += edl.clips.filter((c) => c.role === 'soundbite').length;
      tally.b_roll += edl.clips.filter((c) => c.role === 'b_roll').length;
      tally.excluded += edl.excluded.length;
      if (edl.notes.includes('soundbite_over_body')) tally.over_target++;
      if (edl.notes.includes('short_source')) tally.short_source++;
    }
    expect(failures.slice(0, 10)).toEqual([]);

    const out = process.env.ASSEMBLY_MEASURE;
    if (out) {
      const long = longest();
      const longTimes: number[] = [];
      let longEdl = assemble(long);
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        longEdl = assemble(long);
        longTimes.push(performance.now() - t0);
      }
      expect(violations(long, longEdl)).toEqual([]);
      longTimes.sort((a, b) => a - b);
      const sorted = [...times].sort((a, b) => a - b);
      const q = (p: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] * 1000) / 1000;
      const doc = {
        schema_version: 1,
        tool: 'other',
        role: 'وكيل الذكاء الاصطناعي',
        test_name: 'assembly-synthetic',
        started_at: started.toISOString(),
        ended_at: new Date().toISOString(),
        result: 'info',
        device: { platform: 'server', model: `${process.env.ASSEMBLY_CPU ?? 'container'}, Node ${process.version}`, os_version: process.platform },
        upload_path: 'n/a',
        metrics: {
          cases: CASES,
          invariants_failed: failures.length,
          shuffled_identical: tally.shuffled_identical,
          speech_source_transcript: tally.transcript,
          speech_source_audio_energy: tally.audio_energy,
          no_usable_footage: tally.empty,
          soundbite_over_body_cases: tally.over_target,
          short_source_cases: tally.short_source,
          soundbite_clips: tally.soundbites,
          b_roll_clips: tally.b_roll,
          excluded_ranges: tally.excluded,
          assemble_ms_p50: q(0.5),
          assemble_ms_p95: q(0.95),
          assemble_ms_max: q(1),
          longest_source_s: 1800,
          longest_assemble_ms_median_of_5: Math.round(longTimes[2] * 10) / 10,
          longest_edl_bytes: Buffer.byteLength(JSON.stringify(longEdl)),
          longest_excluded_ranges: longEdl.excluded.length,
        },
        notes:
          'Rule-based assembly v1 (apps/api/src/productions/assembly), pure function, on seeded synthetic transcripts and shots ' +
          '(sources of 6 s to 15 min, random cuts, shaky, blurry, exposure and duplicate flags, pauses, repeated takes, missing ' +
          'v2 fields, no shots, no transcript with activity or silences only). Invariants: chronological, non-overlapping, inside the ' +
          'source, total within target (or the noted shortest-soundbite fallback within the template maximum), soundbite edges on word ' +
          'edges plus padding, no B-roll in a flagged or repeated shot, excluded ranges never on a clip, cover inside a clip, no ' +
          'transcript text in the EDL, and a byte-identical EDL when shots, silences and activity are shuffled. Runtime is per call in ' +
          'one Node process; longest_* is a 30-minute source with a cut every 2 s and continuous speech. The EDLs also validate against ' +
          'contracts/schemas/production-edl.json (contract.spec.ts). Quality of the selection on real footage is not measured.',
      };
      writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
    }
  });
});
