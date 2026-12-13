// صور المسودة الآلية الثابتة، بمقاس الإطار، يركّبها العامل بـ FFmpeg (ADR 0127). الشفافة: الشعار، والشريط السفلي، وجمل
// الترجمة، وطبقة الغلاف. المعتمة: بطاقة التحذير. لا تُرسم قبل تحميل الخطّين (ADR 0111): القياس يحفظ أول عرض في الصفحة.
import React from 'react';
import { AbsoluteFill, Img, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { TEXT_FONT, TITLE_FONT, useFontsLoaded } from '../fonts';
import { C, fitTitle, L, LOGO_RATIO, ProductionAspect, textWidth, titleLineWidth } from './brand';
import { LocationPill, Logo, Rings, TitleBlock } from './parts';

export type AspectProps = { readonly aspect: ProductionAspect };
export type LowerThirdProps = AspectProps & {
  /** عنوان المادة الذي كتبه التحرير، لقطة عند الطلب (1–80 نقطة ترميز)؛ لا عنوان آلي أبدًا */
  readonly title: string;
  /** المدينة والمحافظة من الخادم؛ `null` لا يرسم كبسولة */
  readonly location: string | null;
};
export type CaptionsProps = AspectProps & {
  /** جمل الترجمة المحسوبة في الخادم، سطر أو سطران لكلٍّ؛ الإطار n يرسم الجملة n */
  readonly cues: string[][];
};
export type CoverProps = AspectProps & { readonly title: string };

const withFonts = <P extends object>(label: string, Frame: React.FC<P>): React.FC<P> => {
  const Wrapped: React.FC<P> = (props) => {
    const loaded = useFontsLoaded(label);
    return loaded ? <Frame {...props} /> : null;
  };
  return Wrapped;
};

/** كتلة العنوان من عنوان المادة بمقاسات `spec`؛ الاتساع نفسه الذي يتحقق منه `calculateMetadata`. */
export const lowerThirdFit = (title: string, aspect: ProductionAspect, frameWidth: number) => {
  const s = L[aspect];
  const g = titleLineWidth(frameWidth, s.m, s.lower.block, s.lower.title);
  return { ...g, ...fitTitle(title, g.maxLineW, s.lower.maxLines, s.lower.title) };
};

export const coverFit = (title: string, aspect: ProductionAspect, frameWidth: number) => {
  const s = L[aspect];
  const g = titleLineWidth(frameWidth, s.m, s.cover.block, s.cover.title);
  return { ...g, ...fitTitle(title, g.maxLineW, s.cover.maxLines, s.cover.title) };
};

export const LogoBug: React.FC<AspectProps> = ({ aspect }) => {
  const s = L[aspect];
  return (
    <AbsoluteFill style={{ backgroundColor: 'transparent' }}>
      <Logo left={s.m} top={s.logoTop} width={s.logoW} />
    </AbsoluteFill>
  );
};

const LowerThirdFrame: React.FC<LowerThirdProps> = ({ aspect, title, location }) => {
  const { width: W, height: H } = useVideoConfig();
  const s = L[aspect];
  const fit = lowerThirdFit(title, aspect, W);
  const place = location && location.trim().length > 0 ? location : null;
  const top = s.lower.anchor === 'top';
  // تدرّج يعين على القراءة في جهة الكتلة، من brand/950 لا من الأسود؛ يظهر ويختفي مع الشريط
  const scrim = top
    ? `linear-gradient(to bottom, rgba(${C.night},0.55) 0%, rgba(${C.night},0.35) ${Math.round(H * 0.3)}px, rgba(${C.night},0) ${Math.round(H * 0.5)}px)`
    : `linear-gradient(to top, rgba(${C.night},0.85) 0%, rgba(${C.night},0.5) ${Math.round(H * 0.22)}px, rgba(${C.night},0) ${Math.round(H * 0.5)}px)`;
  return (
    <AbsoluteFill style={{ backgroundColor: 'transparent' }}>
      <AbsoluteFill style={{ background: scrim }} />
      <div
        dir="rtl"
        lang="ar"
        style={{
          position: 'absolute',
          right: s.m,
          ...(top ? { top: s.lower.edge } : { bottom: s.lower.edge }),
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: Math.round(s.lower.title * 0.27),
        }}
      >
        <TitleBlock lines={fit.lines} fontSize={fit.fontSize} baseSize={s.lower.title} padX={fit.padX} accentW={fit.accentW} />
        {place ? <LocationPill text={place} size={s.lower.loc} /> : null}
      </div>
    </AbsoluteFill>
  );
};
export const LowerThird = withFonts('fonts before the production lower third', LowerThirdFrame);

/** جمل الترجمة في الحزام السفلي للقصة العمودية (أسفلها عند 1360، فوق منطقة أزرار المنصّة)، في الوسط، سطر أو سطران. */
const CaptionsFrame: React.FC<CaptionsProps> = ({ aspect, cues }) => {
  const frame = useCurrentFrame();
  const { width: W } = useVideoConfig();
  const spec = L[aspect].caption ?? L.vertical.caption;
  const lines = (cues[frame] ?? []).filter((l) => l.trim().length > 0).slice(0, 2);
  const padX = Math.round(spec.size * 0.45);
  const maxW = W - 2 * L[aspect].m - 2 * padX;
  const widest = Math.max(1, ...lines.map((l) => textWidth(l, spec.size)));
  // الخادم يحدّ السطر بـ 32 نقطة ترميز؛ ما زاد عن العرض يصغر بنسبة واحدة حتى 60%، ولا التفاف
  const fontSize = Math.floor(spec.size * Math.max(spec.minScale, Math.min(spec.maxScale, maxW / widest)));
  return (
    <AbsoluteFill style={{ backgroundColor: 'transparent' }}>
      <div
        dir="rtl"
        lang="ar"
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: spec.bottom,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: Math.round(spec.size * 0.12),
        }}
      >
        {lines.map((line, i) => (
          <div
            key={i}
            style={{
              background: C.deep,
              borderRadius: 8,
              padding: `${Math.round(spec.size * 0.12)}px ${padX}px ${Math.round(spec.size * 0.18)}px`,
              fontFamily: TEXT_FONT,
              fontWeight: 600,
              fontSize,
              lineHeight: 1.35,
              color: '#FFFFFF',
              whiteSpace: 'nowrap',
            }}
          >
            {line}
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};
export const Captions = withFonts('fonts before the production captions', CaptionsFrame);

/** طبقة الغلاف: تدرّج سفلي، والعنوان في جهة البداية، والشعار أكبر من شعار الفيديو. */
const CoverFrame: React.FC<CoverProps> = ({ aspect, title }) => {
  const { width: W, height: H } = useVideoConfig();
  const s = L[aspect];
  const fit = coverFit(title, aspect, W);
  return (
    <AbsoluteFill style={{ backgroundColor: 'transparent' }}>
      <AbsoluteFill
        style={{
          background: `linear-gradient(to top, rgba(${C.night},0.94) 0%, rgba(${C.night},0.6) ${Math.round(H * 0.3)}px, rgba(${C.night},0) ${Math.round(H * 0.6)}px)`,
        }}
      />
      <Logo left={s.m} top={s.cover.logoTop} width={s.cover.logoW} />
      <div
        dir="rtl"
        lang="ar"
        style={{ position: 'absolute', right: s.m, bottom: s.cover.edge, display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}
      >
        <TitleBlock lines={fit.lines} fontSize={fit.fontSize} baseSize={s.cover.title} padX={fit.padX} accentW={fit.accentW} />
      </div>
    </AbsoluteFill>
  );
};
export const CoverOverlay = withFonts('fonts before the production cover', CoverFrame);

const WARNING_TITLE = 'تنبيه';
const WARNING_TEXT = 'قد يتضمّن هذا المقطع مشاهد حسّاسة';

/** بطاقة التحذير، معتمة، ثلاث ثوانٍ قبل المقدّمة لمادة موسومة بالحساسية. النصّ من القالب لا من الطلب. */
const WarningFrame: React.FC<AspectProps> = ({ aspect }) => {
  const { width: W, height: H } = useVideoConfig();
  const vertical = aspect === 'vertical';
  const titleSize = vertical ? 104 : 96;
  const textSize = vertical ? 46 : 44;
  const logoW = vertical ? 260 : 220;
  return (
    <AbsoluteFill
      style={{
        backgroundColor: `rgb(${C.night})`,
        background: `radial-gradient(ellipse ${Math.round(W * 0.7)}px ${Math.round(H * 0.5)}px at 50% 45%, rgba(208,160,48,0.12) 0%, rgba(${C.night},1) 100%)`,
      }}
    >
      <div
        dir="rtl"
        lang="ar"
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: Math.round(titleSize * 0.35),
        }}
      >
        <Rings size={Math.round(titleSize * 1.3)} color={C.gold} />
        <div style={{ fontFamily: TITLE_FONT, fontWeight: 700, fontSize: titleSize, lineHeight: 1.2, color: C.gold }}>
          {WARNING_TITLE}
        </div>
        <div style={{ width: Math.round(W * 0.18), height: 4, background: C.gold, borderRadius: 2 }} />
        <div style={{ fontFamily: TEXT_FONT, fontWeight: 600, fontSize: textSize, lineHeight: 1.4, color: '#FFFFFF', textAlign: 'center' }}>
          {WARNING_TEXT}
        </div>
      </div>
      <Img
        src={staticFile('brand/palpost-logo-white.png')}
        style={{
          position: 'absolute',
          left: (W - logoW) / 2,
          top: H - (vertical ? 560 : 96) - logoW * LOGO_RATIO,
          width: logoW,
          opacity: 0.9,
        }}
      />
    </AbsoluteFill>
  );
};
export const Warning = withFonts('fonts before the production warning card', WarningFrame);
