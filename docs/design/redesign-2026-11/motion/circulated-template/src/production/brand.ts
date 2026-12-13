// قالبا المسودة الآلية (ADR 0127): «تقرير إخباري» 16:9 و«قصة عمودية» 9:16. المواصفة في
// docs/design/specs/production-templates.md. اللغة البصرية لغة القالب المتداول: الفيروزي المطوَّر وRubik Bold وReadex Pro
// والشعار الأبيض بهالته، والقيم رموز من tokens.v2.json أو لون الشعار (ADR 0085)، منقولة هنا لا مستوردة كي لا يمسّ هذا
// المجلد ملفات القالب المتداول (ADR 0091 كما هو).
import { measureText } from '@remotion/layout-utils';
import { TEXT_FONT, TITLE_FONT } from '../fonts';

export type ProductionAspect = 'horizontal' | 'vertical';

export const SIZE: Record<ProductionAspect, { width: number; height: number }> = {
  horizontal: { width: 1920, height: 1080 },
  vertical: { width: 1080, height: 1920 },
};

export const C = {
  signal: '#42CFDF', // color/brand/300
  logo: '#5CB0BE', // لون الشعار
  deep: 'rgba(10, 70, 80, 0.9)', // color/brand/800 بعتامة 90%
  night: '10, 31, 38', // color/brand/950
  gold: '#D0A030', // color/accent/gold/500
  ink: '#0A1F26', // color/brand/950 للنص فوق الفيروزي والذهبي
  shadow: 'rgba(10, 31, 38, 0.45)',
};

// الشعار الأبيض 1218×508
export const LOGO_RATIO = 508 / 1218;
// هالة الشعار كما في القالب المتداول: الأبيض فوقها 3:1 على الأقل فوق أي لقطة
export const LOGO_PLATE_ALPHA = 0.55;
// المقدّمة والخاتمة ثانيتان (`edl.output.sequence`)، وبطاقة التحذير ثلاث ثوانٍ يرسمها العامل من صورة ثابتة
export const PIECE_SECONDS = 2;
// العنوان يصغر كله بنسبة واحدة حتى 70%، وما لا يتّسع بعدها `title_overflow`
export const MIN_TITLE_SCALE = 0.7;

/**
 * المقاسات. الأفقي: الشعار أعلى اليسار، والشريط في جهة البداية أسفل الإطار بعرض 60% منه. العمودي: مناطق الأمان كالقالب
 * المتداول (لا شيء في أعلى 200 ولا أسفل 560، وهامش 72)؛ الترجمة في الحزام السفلي (أسفلها عند 1360)، فيُرفع العنوان إلى الحزام
 * العلوي تحت الشعار ولا يتزاحمان.
 */
export const L = {
  horizontal: {
    m: 96, logoW: 220, logoTop: 64,
    lower: { anchor: 'bottom', edge: 96, block: 0.6, title: 58, maxLines: 2, loc: 30 },
    cover: { anchor: 'bottom', edge: 96, block: 0.7, title: 80, maxLines: 3, logoW: 300, logoTop: 72 },
    caption: null,
  },
  vertical: {
    m: 72, logoW: 240, logoTop: 220,
    lower: { anchor: 'top', edge: 420, block: 1, title: 62, maxLines: 3, loc: 32 },
    cover: { anchor: 'bottom', edge: 360, block: 1, title: 84, maxLines: 4, logoW: 320, logoTop: 220 },
    caption: { bottom: 560, size: 52, maxScale: 1, minScale: 0.6 },
  },
} as const;

/** يتعرّف عليه العامل فيبلغ عنه بـ `title_overflow`: عنوان لا يتّسع في أسطره حتى عند 70%. */
export class ProductionTitleOverflowError extends Error {
  readonly code = 'title_overflow' as const;
  override readonly name = 'ProductionTitleOverflowError';
  constructor(readonly maxLines: number) {
    super(`title_overflow: the title needs more than ${maxLines} lines at scale ${MIN_TITLE_SCALE}`);
  }
}

const widthOf = (text: string, fontSize: number) =>
  measureText({ text, fontFamily: TITLE_FONT, fontSize, fontWeight: '700' }).width;

export const textWidth = (text: string, fontSize: number) =>
  measureText({ text, fontFamily: TEXT_FONT, fontSize, fontWeight: '600' }).width;

/** التفاف جشع عند حدود الكلمات؛ `null` إن كانت كلمة وحدها أعرض من السطر. */
const wrap = (words: string[], maxWidth: number, fontSize: number): string[] | null => {
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const candidate = cur ? `${cur} ${w}` : w;
    if (widthOf(candidate, fontSize) <= maxWidth) {
      cur = candidate;
      continue;
    }
    if (!cur || widthOf(w, fontSize) > maxWidth) return null;
    lines.push(cur);
    cur = w;
  }
  if (cur) lines.push(cur);
  return lines;
};

export type TitleFit = { lines: string[]; scale: number; fontSize: number };

/**
 * عنوان المادة (كتبه التحرير، حتى 80 نقطة ترميز) في `maxLines` سطرًا عند حدود الكلمات. بالحجم الكامل إن اتّسع، وإلا تصغر
 * الكتلة كلها بخطوات 5% حتى 70%. ثم توزَّع الأسطر بالتساوي: أضيق عرض يبقي عدد الأسطر نفسه، فلا يبقى سطر أخير من كلمة. ثابت
 * لكل مدخل (القياس بالخط المحمَّل وحده: `calculateMetadata` ينتظر `fontsReady`، والقالب لا يُرسم قبله).
 */
export const fitTitle = (title: string, maxWidth: number, maxLines: number, baseSize: number): TitleFit => {
  const words = title.trim().split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0) throw new ProductionTitleOverflowError(maxLines);
  for (let step = 0; step <= Math.round((1 - MIN_TITLE_SCALE) / 0.05); step++) {
    const scale = Math.round((1 - step * 0.05) * 100) / 100;
    const fontSize = Math.floor(baseSize * scale);
    const lines = wrap(words, maxWidth, fontSize);
    if (!lines || lines.length > maxLines) continue;
    let lo = 0;
    let hi = maxWidth;
    let best = lines;
    for (let i = 0; i < 14 && lines.length > 1; i++) {
      const mid = (lo + hi) / 2;
      const tryLines = wrap(words, mid, fontSize);
      if (tryLines && tryLines.length === lines.length) {
        best = tryLines;
        hi = mid;
      } else {
        lo = mid;
      }
    }
    return { lines: best, scale, fontSize };
  }
  throw new ProductionTitleOverflowError(maxLines);
};

/** عرض السطر الأقصى لكتلة عنوان: من عرض الإطار ونسبة الكتلة، ناقص الهامشين والعمود وحشوة اللوح. */
export const titleLineWidth = (frameWidth: number, margin: number, block: number, titleSize: number) => {
  const padX = Math.round(titleSize * 0.36);
  const accentW = Math.max(8, Math.round(titleSize * 0.18));
  return { padX, accentW, maxLineW: Math.min(frameWidth - 2 * margin, Math.round(frameWidth * block)) - accentW - 2 * padX };
};
