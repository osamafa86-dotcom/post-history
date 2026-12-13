import type { ProductionTemplate, RenderAspect } from './types';

/**
 * قواعد التجميع v1 (ADR 0127، الخطة §4). كلها أعداد صحيحة بالملّي ثانية، ولا عشوائية: الإدخال نفسه يعطي الـ EDL نفسه.
 * العتبات افتراضية لم تُقس على لقطات حقيقية؛ الـ EDL يسجّل كل ما استُبعد وسببه ليحكم المنتج.
 */
export interface AssemblyRules {
  version: string;
  templates: Record<ProductionTemplate, { aspect: RenderAspect; minMs: number; maxMs: number }>;
  /** فجوة بين كلمتين أطول منها تقطع المقتطف: «المقتطف كاملًا» و«قص الصمت فوق ~0.7 ث» معًا */
  wordGapMs: number;
  /** فجوة بين كلمتين حتى هذا الحد وقفة: تُذكر «صمتًا» في المستبعد ولا تملؤها تغطية؛ ما فوقها بلا كلام، ولا يُسمّى صمتًا إلا بقياس الصوت */
  pauseMaxMs: number;
  padBeforeMs: number;
  padAfterMs: number;
  minSoundbiteWords: number;
  minSoundbiteMs: number;
  falseStartGapMs: number;
  falseStartMaxMs: number;
  falseStartPrefixWords: number;
  /** يُستبعد المقتطف إن وقع هذا القدر منه في لقطات سوداء أو بيضاء أو بعلمين من الاهتزاز والضبابية والتعريض */
  visualExcludeRatio: number;
  brollMinShotMs: number;
  brollEdgeMs: number;
  brollMaxMs: number;
  introMs: number;
  outroMs: number;
  warningCardMs: number;
  /** حين لا يتسع أي مقتطف: أقصرها إن لم يتجاوز هذا الضعف من المتن */
  shortestFallbackFactor: number;
  mergeGapMs: number;
  minClipMs: number;
  lowerThirdMs: number;
  lowerThirdFallbackOffsetMs: number;
  /** وضع طاقة الصوت (بلا تفريغ): مدى صوتي أطول من هذا ضجيج محيط لا مقتطف */
  energyMaxSoundbiteMs: number;
  energyMinDbfs: number;
  /** أقل قطعة مستبعدة تُذكر في الـ EDL */
  minExcludedMs: number;
  captions: { maxLines: number; maxLineChars: number; maxCueMs: number; gapMs: number; maxCues: number };
  loudnessTargetLufs: -14;
  truePeakMaxDbtp: -1;
}

const V1: AssemblyRules = {
  version: 'assembly-v1',
  templates: {
    news_report: { aspect: 'horizontal', minMs: 60_000, maxMs: 120_000 },
    vertical_story: { aspect: 'vertical', minMs: 30_000, maxMs: 60_000 },
  },
  wordGapMs: 700,
  pauseMaxMs: 5000,
  padBeforeMs: 120,
  padAfterMs: 200,
  minSoundbiteWords: 3,
  minSoundbiteMs: 1500,
  falseStartGapMs: 2000,
  falseStartMaxMs: 4000,
  falseStartPrefixWords: 2,
  visualExcludeRatio: 0.5,
  brollMinShotMs: 1500,
  brollEdgeMs: 200,
  brollMaxMs: 4000,
  introMs: 2000,
  outroMs: 2000,
  warningCardMs: 3000,
  shortestFallbackFactor: 1.25,
  mergeGapMs: 300,
  minClipMs: 1000,
  lowerThirdMs: 4000,
  lowerThirdFallbackOffsetMs: 500,
  energyMaxSoundbiteMs: 20_000,
  energyMinDbfs: -40,
  minExcludedMs: 100,
  captions: { maxLines: 2, maxLineChars: 32, maxCueMs: 4000, gapMs: 500, maxCues: 400 },
  loudnessTargetLufs: -14,
  truePeakMaxDbtp: -1,
};

export const RULES_V1: Readonly<AssemblyRules> = Object.freeze(V1);
