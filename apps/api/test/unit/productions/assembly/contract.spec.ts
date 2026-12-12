import { schemaFileValidator, schemaValidator } from '../../../../src/common/contract';
import { assemble, AssemblyInputError, captionCues, parseShots, parseTranscript } from '../../../../src/productions/assembly';
import { randomCase, storyCase } from '../../../fixtures/assembly/synthetic';

// الـ EDL وعبارات الترجمة بمخططات العقد نفسها (contracts/schemas/production-edl.json وCaptionCue)، والمدخلات بمخططي
// transcript.json وshots.json.
describe('assembly against the contract schemas', () => {
  const edlSchema = schemaFileValidator('production-edl.json');
  const cueSchema = schemaValidator('CaptionCue');

  it('every EDL validates, for the story cases and 800 seeded cases, and every caption cue too', () => {
    const errors: string[] = [];
    const cases = [storyCase('news_report', 90), storyCase('vertical_story', 45), ...Array.from({ length: 800 }, (_, i) => randomCase(i + 1))];
    for (const [i, inp] of cases.entries()) {
      const edl = assemble(inp);
      if (!edlSchema(edl)) errors.push(`case ${i}: ${JSON.stringify(edlSchema.errors?.slice(0, 2))}`);
      if (inp.transcript) {
        for (const cue of captionCues(edl, inp.transcript.doc)) if (!cueSchema(cue)) errors.push(`case ${i} cue: ${JSON.stringify(cueSchema.errors?.[0])}`);
      }
    }
    expect(errors.slice(0, 5)).toEqual([]);
  });

  it('parses the worker files the fixtures model, and refuses a malformed one with paths only', () => {
    const inp = storyCase();
    expect(parseTranscript(JSON.stringify(inp.transcript!.doc)).segments).toHaveLength(inp.transcript!.doc.segments.length);
    expect(parseShots(Buffer.from(JSON.stringify(inp.shots.doc))).format_version).toBe(2);
    expect(() => parseShots('{not json')).toThrow(AssemblyInputError);
    try {
      parseTranscript(JSON.stringify({ ...inp.transcript!.doc, segments: [{ start: 0, end: 1, text: 'سر', words: [{ start: 'x', end: 1, text: 'سر' }] }] }));
      throw new Error('accepted');
    } catch (err) {
      expect(err).toBeInstanceOf(AssemblyInputError);
      expect((err as AssemblyInputError).paths).toEqual(['/segments/0/words/0/start']);
      expect((err as Error).message).not.toContain('سر');
    }
  });
});
