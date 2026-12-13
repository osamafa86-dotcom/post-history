// تركيبات المسودة الآلية (ADR 0127) في مجلد `Production`، يرسمها العامل بـ `workers/media/render/production.mjs`. المقاس من
// `aspect`، والمقدّمة والخاتمة بمعدل الناتج (`fps`) ثانيتين، والصور إطار واحد (والترجمة إطار لكل جملة). العنوان الذي لا
// يتّسع يرمي `title_overflow` من `calculateMetadata` قبل أي إطار، فيخرج العامل بالرمز نفسه.
// العيّنات نصّ تجريبي ظاهر، لا عناوين أخبار ولا أماكن حقيقية.
import React from 'react';
import { CalculateMetadataFunction, Composition, Folder } from 'remotion';
import { fontsReady } from '../fonts';
import { PIECE_SECONDS, SIZE } from './brand';
import { PieceProps, ProductionIntro, ProductionOutro } from './IntroOutro';
import {
  AspectProps,
  Captions,
  CaptionsProps,
  coverFit,
  CoverOverlay,
  CoverProps,
  LogoBug,
  LowerThird,
  lowerThirdFit,
  LowerThirdProps,
  Warning,
} from './stills';

const STILL_FPS = 30;

const pieceMeta: CalculateMetadataFunction<PieceProps> = ({ props }) => ({
  fps: props.fps,
  ...SIZE[props.aspect],
  durationInFrames: PIECE_SECONDS * props.fps,
});

const stillMeta: CalculateMetadataFunction<AspectProps> = ({ props }) => ({
  fps: STILL_FPS,
  ...SIZE[props.aspect],
  durationInFrames: 1,
});

const lowerThirdMeta: CalculateMetadataFunction<LowerThirdProps> = async ({ props }) => {
  await fontsReady;
  lowerThirdFit(props.title, props.aspect, SIZE[props.aspect].width);
  return { fps: STILL_FPS, ...SIZE[props.aspect], durationInFrames: 1 };
};

const coverMeta: CalculateMetadataFunction<CoverProps> = async ({ props }) => {
  await fontsReady;
  coverFit(props.title, props.aspect, SIZE[props.aspect].width);
  return { fps: STILL_FPS, ...SIZE[props.aspect], durationInFrames: 1 };
};

const captionsMeta: CalculateMetadataFunction<CaptionsProps> = ({ props }) => ({
  fps: STILL_FPS,
  ...SIZE[props.aspect],
  durationInFrames: Math.max(1, props.cues.length),
});

const SAMPLE_TITLE = 'عنوان تجريبي للمادة يكتبه التحرير ويلتفّ عند حدود الكلمات';
const SAMPLE_PLACE = 'مدينة، محافظة';

export const ProductionFolder: React.FC = () => (
  <Folder name="Production">
    <Composition id="Production-Intro" component={ProductionIntro} fps={30} {...SIZE.horizontal} durationInFrames={60} calculateMetadata={pieceMeta} defaultProps={{ aspect: 'horizontal', fps: 30 } as PieceProps} />
    <Composition id="Production-Outro" component={ProductionOutro} fps={30} {...SIZE.horizontal} durationInFrames={60} calculateMetadata={pieceMeta} defaultProps={{ aspect: 'horizontal', fps: 30 } as PieceProps} />
    <Composition id="Production-LogoBug" component={LogoBug} fps={STILL_FPS} {...SIZE.horizontal} durationInFrames={1} calculateMetadata={stillMeta} defaultProps={{ aspect: 'horizontal' } as AspectProps} />
    <Composition
      id="Production-LowerThird"
      component={LowerThird}
      fps={STILL_FPS}
      {...SIZE.horizontal}
      durationInFrames={1}
      calculateMetadata={lowerThirdMeta}
      defaultProps={{ aspect: 'horizontal', title: SAMPLE_TITLE, location: SAMPLE_PLACE } as LowerThirdProps}
    />
    <Composition
      id="Production-Captions"
      component={Captions}
      fps={STILL_FPS}
      {...SIZE.vertical}
      durationInFrames={2}
      calculateMetadata={captionsMeta}
      defaultProps={{ aspect: 'vertical', cues: [['جملة تجريبية أولى', 'في سطرين'], ['جملة تجريبية ثانية']] } as CaptionsProps}
    />
    <Composition
      id="Production-CoverOverlay"
      component={CoverOverlay}
      fps={STILL_FPS}
      {...SIZE.horizontal}
      durationInFrames={1}
      calculateMetadata={coverMeta}
      defaultProps={{ aspect: 'horizontal', title: SAMPLE_TITLE } as CoverProps}
    />
    <Composition id="Production-Warning" component={Warning} fps={STILL_FPS} {...SIZE.horizontal} durationInFrames={1} calculateMetadata={stillMeta} defaultProps={{ aspect: 'horizontal' } as AspectProps} />
  </Folder>
);
