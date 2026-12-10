import type { components } from '../generated/api';

type TransitionRecord = components['schemas']['TransitionRecord'];

/** ما يصل صاحب المادة من ملاحظة المشرف عليها: سبب طلب التعديل أو الرفض وتوقيته (قرار المنسّق 2026-11-15، ADR 0103). */
export const REPORTER_NOTE_STATES: readonly string[] = ['needs_changes', 'rejected'];

/** قارئ السجل: الطاقم الذي يقرأ المادة، أو صاحبها، أو غيرهما ممن يقرؤها في نطاقه. */
export interface TransitionReader {
  userId: string;
  /** طاقم داخلي يرى أسماء العمل (`maySeeWorkNames`): لا مراسل ولا مشترٍ */
  staff: boolean;
  /** صاحب المادة (`materials.reporter_id`) */
  owner: boolean;
}

/**
 * سطر سجل المادة لقارئه (ملحق ADR 0103 بتاريخ 2026-12-10): القاعدة نفسها التي يطبّقها الـBFF (`historyRecord`) تُطبَّق هنا أولًا، لأن
 * تطبيقي الهاتف يقرآن `/v1` مباشرة. الطاقم يأخذ السبب والتوقيت والمنفّذ لكل انتقال؛ وصاحب المادة يأخذها لما يصله (طلب التعديل والرفض)
 * ولما نفّذه هو؛ وغيرها بسبب فارغ وبلا توقيت ومنفّذ محايد. اسم العمل للطاقم وحده (يحكمه `workNameFor` قبل هذا).
 */
export function transitionForReader(record: TransitionRecord, reader: TransitionReader): TransitionRecord {
  if (reader.staff) return record;
  const reaches = record.track === 'editorial' && REPORTER_NOTE_STATES.includes(record.to);
  if (reader.owner && (reaches || (record.actor_id !== null && record.actor_id === reader.userId))) return { ...record, actor_name: null };
  return { ...record, reason: '', note_timecode_ms: null, actor_id: null, actor_name: null };
}
