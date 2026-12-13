/**
 * أنواع التجميع الآلي (ADR 0127، الخطة §4). المدخلات ملفّا عامل الذكاء الاصطناعي كما يكتبهما (`transcript.json`
 * و`shots.json`)، والمخرج قائمة قرارات القص (EDL) بشكل `contracts/schemas/production-edl.json`.
 *
 * الأزمنة في الداخل أعداد صحيحة بالملّي ثانية على خط زمن الأصل (الصفر `start_pts_us`)، كـ `timeline.json`.
 */

export type ProductionTemplate = 'news_report' | 'vertical_story';
export type RenderAspect = 'horizontal' | 'vertical';
export type SpeechSource = 'transcript' | 'audio_energy';
export type Exposure = 'ok' | 'under' | 'over' | 'black' | 'white';

// ---------- المدخلات كما يكتبها عامل الذكاء الاصطناعي (بالثواني) ----------

export interface TranscriptWordDoc {
  start: number;
  end: number;
  text: string;
  probability?: number;
}

export interface TranscriptSegmentDoc {
  start: number;
  end: number;
  text: string;
  words: TranscriptWordDoc[];
}

/** `transcript.json` v1. النص لا يدخل الـ EDL؛ يُقرأ للتوقيت، وللترجمة المحروقة في 9:16 وحدها. */
export interface TranscriptDoc {
  format_version: 1;
  duration_s: number;
  start_pts_us: number;
  segments: TranscriptSegmentDoc[];
  [key: string]: unknown;
}

export interface ShotQualityDoc {
  shake_px?: number;
  shaky?: boolean;
  silent_ratio?: number;
  duplicate_of?: number | null;
  sharpness?: number | null;
  blurry?: boolean | null;
  luma_mean?: number | null;
  clip_low?: number | null;
  clip_high?: number | null;
  exposure?: Exposure | null;
  audio_rms_dbfs?: number | null;
  audio_peak_dbfs?: number | null;
}

export interface ShotDoc {
  index: number;
  start: number;
  end: number;
  duration?: number;
  speech_segments?: number[];
  quality?: ShotQualityDoc;
}

export interface TimeRangeDoc {
  start: number;
  end: number;
}

export interface ActivityDoc extends TimeRangeDoc {
  rms_dbfs?: number | null;
}

/** `shots.json` v1 أو v2. حقول v2 الغائبة مجهولة، والمجهول يُعدّ سليمًا. */
export interface ShotsDoc {
  format_version: 1 | 2;
  shots: ShotDoc[];
  silences?: TimeRangeDoc[];
  activity?: ActivityDoc[];
  [key: string]: unknown;
}

export interface AssemblyInput {
  template: ProductionTemplate;
  /** المدة المستهدفة للفيديو كله (المقدمة والخاتمة وبطاقة التحذير ضمنها) */
  targetDurationMs: number;
  warningCard: boolean;
  hasLocation: boolean;
  source: { fileId: string; durationMs: number; startPtsUs: number };
  /** `null` حين لا تفريغ (مطفأ أو فشل أو بلا صوت): المقتطفات من طاقة الصوت ولا ترجمة (قرار المنسّق، البند 4) */
  transcript: { fileId: string; sha256: string; doc: TranscriptDoc } | null;
  shots: { fileId: string; sha256: string; doc: ShotsDoc };
}

// ---------- الـ EDL (production-edl.json) ----------

export type ClipRole = 'soundbite' | 'b_roll';
export type ClipReason =
  | 'soundbite_whole'
  | 'voiced_range'
  | 'shortest_soundbite'
  | 'best_remaining_shot'
  | 'chronological'
  | 'merged';
export type ExcludedReason =
  | 'silence'
  | 'shaky'
  | 'blurry'
  | 'overexposed'
  | 'underexposed'
  | 'repeated_shot'
  | 'false_start'
  | 'repeated_take'
  | 'too_short'
  | 'poor_visual'
  | 'over_budget';
export type EdlNote =
  | 'short_source'
  | 'no_speech'
  | 'no_shot_boundaries'
  | 'soundbite_over_body'
  | 'quality_unknown'
  | 'no_audio_signal';

export interface EdlSpeech {
  segment_from: number;
  word_from: number;
  segment_to: number;
  word_to: number;
  words: number;
}

/** `null` مجهول: لا قياس لهذا العلم في لقطات المقطع (shots.json v1 أو تقييم لم يجرِ) */
export interface EdlClipQuality {
  shaky: boolean | null;
  blurry: boolean | null;
  exposure: Exposure | null;
}

export interface EdlClip {
  index: number;
  source_file_id: string;
  in_ms: number;
  out_ms: number;
  /** موضع المقطع في الناتج (بعد البطاقة والمقدمة) */
  at_ms: number;
  role: ClipRole;
  reasons: ClipReason[];
  score?: number;
  speech?: EdlSpeech;
  shots: number[];
  quality: EdlClipQuality;
}

export interface EdlExcluded {
  source_file_id: string;
  in_ms: number;
  out_ms: number;
  reason: ExcludedReason;
  duplicate_of_shot?: number;
}

export type EdlSequenceItem =
  | { kind: 'warning_card'; duration_ms: number }
  | { kind: 'intro'; duration_ms: number }
  | { kind: 'body' }
  | { kind: 'outro'; duration_ms: number };

export interface ProductionEdl {
  format_version: 1;
  rules_version: string;
  status: 'draft';
  route: 'local';
  template: ProductionTemplate;
  aspect: RenderAspect;
  target_duration_ms: number;
  source_start_pts_us: number;
  speech_source: SpeechSource;
  inputs: {
    source_file_id: string;
    source_duration_ms: number;
    transcript_file_id: string | null;
    transcript_sha256: string | null;
    shots_file_id: string;
    shots_sha256: string;
  };
  output: { duration_ms: number; body_ms: number; sequence: EdlSequenceItem[] };
  clips: EdlClip[];
  excluded: EdlExcluded[];
  overlays: {
    logo: true;
    lower_third: { at_ms: number; duration_ms: number; title: 'from_material'; location: boolean };
    captions: { burned_in: boolean; source: 'transcript' | null };
    warning_card: boolean;
  };
  cover: { source_file_id: string; at_ms: number; shot_index: number | null; reasons: ['sharpest_well_exposed' | 'first_selected_shot'] } | null;
  finishing: { loudness_target_lufs: -14; true_peak_max_dbtp: -1; color: 'normalize_only' };
  notes: EdlNote[];
}

export interface CaptionCue {
  start_ms: number;
  end_ms: number;
  lines: string[];
}

// ---------- مطابقة العقد عند الترجمة ----------
// الأنواع أعلاه أدق من المولَّدة (المولّد يجعل `$defs` في المخطط خاصية، والتسلسل مصفوفة أجزاء عامة)، فلا تحل محلها؛
// لكن كل ما يبنيه التجميع يجب أن يُسند إلى نوع العقد المولَّد، وإلا فشل `npm run typecheck` عند أي انحراف.
type Contract = import('../../generated/api').components['schemas'];
type Assignable<T extends U, U> = T;
export type EdlMatchesContract = Assignable<ProductionEdl, Omit<Contract['production-edl'], '$defs'>>;
export type ClipMatchesContract = Assignable<EdlClip, Contract['productionEdlClip']>;
export type ExcludedMatchesContract = Assignable<EdlExcluded, Contract['productionEdlExclusion']>;
export type CoverMatchesContract = Assignable<ProductionEdl['cover'], Contract['productionEdlCover']>;
export type CueMatchesContract = Assignable<CaptionCue, Contract['CaptionCue']>;
