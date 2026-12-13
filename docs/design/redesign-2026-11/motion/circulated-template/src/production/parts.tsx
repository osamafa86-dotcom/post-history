// أجزاء مشتركة بين صور المسودة الآلية: الشعار بهالته، وكتلة العنوان (لوح لكل سطر وعمود الإشارة)، وكبسولة المكان.
// كلها ثابتة (صور يركّبها العامل)، والحركة الوحيدة في المقدّمة والخاتمة.
import React from 'react';
import { Img, staticFile } from 'remotion';
import { TEXT_FONT, TITLE_FONT } from '../fonts';
import { C, LOGO_PLATE_ALPHA, LOGO_RATIO } from './brand';

/** الشعار الأبيض وخلفه هالة بيضاوية من brand/950 بعتامة 55% (كالقالب المتداول)، فيُقرأ فوق لقطة بيضاء. */
export const Logo: React.FC<{ left: number; top: number; width: number; opacity?: number; halo?: boolean }> = ({
  left,
  top,
  width,
  opacity = 1,
  halo = true,
}) => {
  const height = width * LOGO_RATIO;
  const rx = Math.round(((width / 2) * 1.414) / 0.6) + 20;
  const ry = Math.round(((height / 2) * 1.414) / 0.6) + 20;
  return (
    <>
      {halo ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            opacity,
            background: `radial-gradient(ellipse ${rx}px ${ry}px at ${left + width / 2}px ${top + height / 2}px, rgba(${C.night},${LOGO_PLATE_ALPHA}) 0%, rgba(${C.night},${LOGO_PLATE_ALPHA}) 60%, rgba(${C.night},0) 100%)`,
          }}
        />
      ) : null}
      <Img
        src={staticFile('brand/palpost-logo-white.png')}
        style={{ position: 'absolute', left, top, width, opacity, filter: `drop-shadow(0 2px 8px ${C.shadow})` }}
      />
    </>
  );
};

/** دوائر البثّ من الشعار، علامة المكان. */
export const Rings: React.FC<{ size: number; color: string }> = ({ size, color }) => (
  <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
    {[
      { d: 1, w: 2, o: 0.6 },
      { d: 0.7, w: 2.5, o: 0.8 },
      { d: 0.42, w: 3, o: 1 },
    ].map((r, i) => (
      <div
        key={i}
        style={{
          position: 'absolute',
          inset: (size * (1 - r.d)) / 2,
          borderRadius: '50%',
          border: `${r.w}px solid ${color}`,
          opacity: r.o,
        }}
      />
    ))}
    <div style={{ position: 'absolute', inset: size * 0.4, borderRadius: '50%', background: color }} />
  </div>
);

/** كتلة العنوان: لوح فيروزي عميق لكل سطر، وعمود الإشارة في جهة البداية (اليمين). لا التفاف داخل سطر: الأسطر محسوبة. */
export const TitleBlock: React.FC<{ lines: string[]; fontSize: number; baseSize: number; padX: number; accentW: number }> = ({
  lines,
  fontSize,
  baseSize,
  padX,
  accentW,
}) => (
  <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'stretch' }}>
    <div
      style={{
        width: accentW,
        background: `linear-gradient(to bottom, ${C.signal}, ${C.logo})`,
        boxShadow: `0 0 22px rgba(66,207,223,0.7)`,
      }}
    />
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: Math.round(baseSize * 0.09) }}>
      {lines.map((line, i) => (
        <div
          key={i}
          style={{
            background: C.deep,
            padding: `${Math.round(baseSize * 0.15)}px ${padX}px ${Math.round(baseSize * 0.21)}px`,
          }}
        >
          <div
            style={{
              fontFamily: TITLE_FONT,
              fontWeight: 700,
              fontSize,
              lineHeight: 1.2,
              color: '#FFFFFF',
              whiteSpace: 'nowrap',
            }}
          >
            {line}
          </div>
        </div>
      ))}
    </div>
  </div>
);

/** كبسولة المكان: المدينة والمحافظة وحدهما، يبنيهما الخادم؛ لا تُرسم بلا نصّ. */
export const LocationPill: React.FC<{ text: string; size: number }> = ({ text, size }) => {
  const ring = Math.round(size * 1.25);
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: Math.round(size * 0.38),
        background: `linear-gradient(to left, ${C.signal}, ${C.logo})`,
        borderRadius: 999,
        padding: `${Math.round(size * 0.31)}px ${Math.round(size * 0.5)}px ${Math.round(size * 0.38)}px ${Math.round(size * 0.75)}px`,
      }}
    >
      <Rings size={ring} color={C.ink} />
      <div style={{ fontFamily: TEXT_FONT, fontWeight: 600, fontSize: size, lineHeight: 1.3, color: C.ink, whiteSpace: 'nowrap' }}>
        {text}
      </div>
    </div>
  );
};
