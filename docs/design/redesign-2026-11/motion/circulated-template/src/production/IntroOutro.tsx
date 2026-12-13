// المقدّمة والخاتمة (ثانيتان لكلٍّ، معتمتان) مشتقّتان من القالب المتداول: الشعار الأبيض فوق brand/950، وعمود الإشارة
// أفقيًا تحته، وموجات البثّ من المركز. بلا نصّ غير الشعار، فلا تحتاجان الخطّين. التوقيت بالثواني فلا يتغيّر بالمعدل.
import React from 'react';
import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { C, LOGO_RATIO, ProductionAspect } from './brand';

export type PieceProps = { readonly aspect: ProductionAspect; readonly fps: 25 | 30 };

const EASE_OUT = Easing.bezier(0.16, 1, 0.3, 1);
const EASE_IN = Easing.bezier(0.7, 0, 0.84, 0);
const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;

/** موجات تتّسع من المركز: تبدأ كلٌّ عند `starts[i]` وتعيش `life` ثانية. */
const Waves: React.FC<{ starts: number[]; life: number; maxR: number; fade: number }> = ({ starts, life, maxR, fade }) => {
  const frame = useCurrentFrame();
  const { fps, width: W, height: H } = useVideoConfig();
  const t = frame / fps;
  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      {starts.map((s, i) => {
        const age = t - s;
        if (age < 0 || age > life) return null;
        const p = age / life;
        const r = maxR * (0.15 + 0.85 * Easing.out(Easing.quad)(p));
        return (
          <div
            key={i}
            style={{
              position: 'absolute',
              left: W / 2 - r,
              top: H / 2 - r,
              width: r * 2,
              height: r * 2,
              borderRadius: '50%',
              border: `3px solid ${C.signal}`,
              opacity: 0.4 * (1 - p) * (1 - fade),
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
};

const Mark: React.FC<{ logoIn: number; lineIn: number; out: number }> = ({ logoIn, lineIn, out }) => {
  const { width: W, height: H } = useVideoConfig();
  const logoW = Math.round(Math.min(W, H) * (W > H ? 0.52 : 0.56));
  const logoH = logoW * LOGO_RATIO;
  const lineW = logoW * 0.62 * lineIn;
  return (
    <AbsoluteFill>
      <Img
        src={staticFile('brand/palpost-logo-white.png')}
        style={{
          position: 'absolute',
          left: (W - logoW) / 2,
          top: (H - logoH) / 2 - logoH * 0.12,
          width: logoW,
          opacity: logoIn * (1 - out),
          scale: String(interpolate(logoIn, [0, 1], [0.92, 1]) + 0.03 * out),
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: (W - lineW) / 2,
          top: (H + logoH) / 2 + logoH * 0.04,
          width: lineW,
          height: Math.max(6, Math.round(logoW * 0.018)),
          borderRadius: 4,
          background: `linear-gradient(to left, ${C.signal}, ${C.logo})`,
          boxShadow: `0 0 22px rgba(66,207,223,${0.7 * lineIn})`,
          opacity: 1 - out,
        }}
      />
    </AbsoluteFill>
  );
};

const Background: React.FC = () => {
  const { width: W, height: H } = useVideoConfig();
  return (
    <AbsoluteFill
      style={{
        backgroundColor: `rgb(${C.night})`,
        background: `radial-gradient(ellipse ${Math.round(W * 0.6)}px ${Math.round(H * 0.6)}px at 50% 50%, rgba(66,207,223,0.10) 0%, rgba(${C.night},1) 100%)`,
      }}
    />
  );
};

/** المقدّمة: موجات من المركز، ثم الشعار (0.15–0.65 ث)، ثم عمود الإشارة (0.5–1.0 ث)، وتخفت العناصر في آخر 0.3 ث قبل القطع. */
export const ProductionIntro: React.FC<PieceProps> = () => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width: W, height: H } = useVideoConfig();
  const enter = (a: number, b: number) => interpolate(frame, [a * fps, b * fps], [0, 1], { ...clamp, easing: EASE_OUT });
  const out = interpolate(frame, [durationInFrames - 0.3 * fps, durationInFrames - 1], [0, 1], { ...clamp, easing: EASE_IN });
  return (
    <AbsoluteFill>
      <Background />
      <Waves starts={[0, 0.3, 0.6]} life={1.3} maxR={Math.max(W, H) * 0.55} fade={out} />
      <Mark logoIn={enter(0.15, 0.65)} lineIn={enter(0.5, 1.0)} out={out} />
    </AbsoluteFill>
  );
};

/** الخاتمة: الشعار وعمود الإشارة يدخلان معًا (0–0.5 ث) وموجتان، ثم ثبات، ثم تلاشٍ إلى brand/950 في آخر 0.4 ث. */
export const ProductionOutro: React.FC<PieceProps> = () => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width: W, height: H } = useVideoConfig();
  const enter = (a: number, b: number) => interpolate(frame, [a * fps, b * fps], [0, 1], { ...clamp, easing: EASE_OUT });
  const out = interpolate(frame, [durationInFrames - 0.4 * fps, durationInFrames - 1], [0, 1], { ...clamp, easing: EASE_IN });
  return (
    <AbsoluteFill>
      <Background />
      <Waves starts={[0.1, 0.5]} life={1.3} maxR={Math.max(W, H) * 0.55} fade={out} />
      <Mark logoIn={enter(0, 0.5)} lineIn={enter(0.2, 0.7)} out={out} />
    </AbsoluteFill>
  );
};
