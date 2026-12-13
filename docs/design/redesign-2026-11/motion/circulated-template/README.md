# قالب المواد المتداولة — التحريك (Remotion)

تحريك القالب المرسوم في Figma (صفحة `Video Template · مواد متداولة`)، ومواصفته في `docs/design/specs/video-template.md`. مشروع تصميم مرجعي يملكه دور تصميم المنتج: يُبنى منه خط التصدير، ولا يُستدعى من الخادم كما هو.

## التشغيل

أول تصدير ينزّل Chrome Headless Shell من الشبكة، إلا إن مُرِّر متصفح موجود بـ `--browser-executable`. وبناء المتصفح يغيّر ناتج المعاينة بـ H.264: صيغة البكسل وحجم الملف (التفصيل في ملف القياس).

```bash
cd docs/design/redesign-2026-11/motion/circulated-template
npm ci
npm run studio            # المعاينة في Remotion Studio وتعديل المعاملات
npm run typecheck
```

## التركيبات

| المعرّف | المقاس | الخلفية |
|---|---|---|
| `Circulated-Vertical` | 1080×1920 | صورة تجريبية |
| `Circulated-Vertical-ThreeLines` | 1080×1920 | صورة تجريبية |
| `Circulated-Horizontal` | 1920×1080 | صورة تجريبية |
| `Circulated-Square` | 1080×1080 | صورة تجريبية |
| `Overlay-Vertical` | 1080×1920 | شفافة، تُركَّب فوق المقطع |
| `Circulated-Vertical-FromHorizontal` | 1080×1920 | VT-08: مصدر 16:9 مركزه عند y≈580 فوق ملء مموّه منه |
| `Check-LongLine` | 1080×1920 | صورة تجريبية؛ سطر أطول من الحدّ فتصغر الكتلة كلها بنسبة واحدة، ولا التفاف |
| `Check-NoTagNoLocation` | 1080×1920 | وسم `none` ومكان `null`: لا صندوق ولا كبسولة ولا موجات |
| `Check-25fps` | 1080×1920 | مصدر 25 إطارًا/ث: الطبقة بمعدل الناتج نفسه |
| `Witness-Overlay-Render` | من `aspect` | «الشاهد» في خط الإنتاج (ADR 0109): معاملات `Overlay-Vertical` نفسها، والتاريخ والحساب فارغان دائمًا، ولا يُرسم قبل تحميل الخطّين |
| `Production-Intro` و`Production-Outro` | من `aspect` (`horizontal` أو `vertical`) | المسودة الآلية (ADR 0127): ثانيتان معتمتان بمعدل `fps`، ProRes 4444 |
| `Production-LogoBug` و`Production-LowerThird` و`Production-CoverOverlay` | من `aspect` | صور شفافة بمقاس الإطار يركّبها العامل؛ العنوان (`title`) يلتفّ عند حدود الكلمات ويصغر حتى 70%، وإلا `title_overflow` |
| `Production-Captions` | من `aspect` | إطار لكل جملة ترجمة (`cues`) للقصة العمودية، شفاف |
| `Production-Warning` | من `aspect` | بطاقة التحذير المعتمة للمادة الموسومة بالحساسية |

مواصفة تركيبات `Production` في `docs/design/specs/production-templates.md`، ويرسمها العامل بـ `workers/media/render/production.mjs`.

النصوص في كل التركيبات نصّ تجريبي ظاهر («عنوان تجريبي للمادة المتداولة»، «مدينة، محافظة»)، لا عناوين أخبار ولا أماكن حقيقية.

## المعاملات

| المعامل | النوع | القاعدة |
|---|---|---|
| `titleLines` | `string[]` | سطر إلى ثلاثة؛ ما زاد يُهمل. يقسمها المحرّر على معنى الجملة. أعرض سطر يحدّد نسبة واحدة للكتلة كلها حتى 70%، ولا التفاف؛ ما لا يتّسع يرفضه العامل بـ `title_overflow` (`measureText` من `@remotion/layout-utils`) |
| `location` | `string \| null` | المدينة والمحافظة وحدهما، يبنيهما الخادم؛ `null` أو الفارغ لا يرسم الكبسولة |
| `tag` | `circulated_footage` · `none` | الأول يرسم «مشاهد متداولة»، والثاني لا يرسم شيئًا |
| `aspect` | `vertical` · `horizontal` · `square` | منه مقاس الإطار، كما في إطارات Figma |
| `fps` | `25` · `30` | من المصدر (ADR 0091)، يُمرَّر عبر `calculateMetadata` |
| `previewSource` | `native` · `horizontal` | للمعاينة وحدها: `horizontal` يرسم VT-08 |
| `background` | `plate` · `none` | `none` لطبقة شفافة |
| `reducedMotion` | `boolean` | تلاشٍ وحده، بلا انزلاق ولا مسح ولا موجات ولا تكبير للصورة |
| `durationInSeconds` | `number` | طول المقطع المتداول؛ الخروج في آخر 0.6 ث |

## `title_overflow`

`calculateMetadata` ينتظر تحميل الخط، ثم يقيس كل سطر. والقالب نفسه لا يُرسم قبل تحميل الخطّين (`useFontsLoaded` في `fonts.ts`، ADR 0111)، لأن `measureText` يحفظ أول قياس في الصفحة، فقياسٌ بخط بديل يرسم العنوان بنسبة أخرى في صفحة دون أخرى. وإن احتاج سطر نسبة أصغر من 70% رمى `TitleOverflowError` (`code: 'title_overflow'`، ومعه رقم السطر والنسبة المطلوبة) قبل رسم أي إطار، فيبلغ عنه العامل بالرمز نفسه. لا تركيبة له في القائمة لأن الرمي يوقف عرض التركيبات كلها؛ يُجرَّب بمعامل:

```bash
npx remotion still src/index.ts Circulated-Vertical out/x.png \
  --props='{"titleLines":["ضضضضضضضضضضضضضضضضضضضضضضضضضضضضضضضضضضضض"],"location":null,"tag":"none","aspect":"vertical","fps":30,"background":"none","reducedMotion":false,"durationInSeconds":8}'
# TitleOverflowError: title_overflow: line 1 needs scale 0.399 < 0.7
```

## التصدير

المعاينة:

```bash
npx remotion render src/index.ts Circulated-Vertical out/vertical.mp4 --codec=h264 --crf=20
```

الطبقة الشفافة، ثم تركيبها فوق المقطع بـ FFmpeg (المسار نفسه المعتمد في `tools/render-bench/urgent_template`):

```bash
npx remotion render src/index.ts Overlay-Vertical out/overlay.mov \
  --codec=prores --prores-profile=4444 --pixel-format=yuva444p10le --image-format=png \
  --props='{"titleLines":["…","…"],"location":"…","tag":"circulated_footage","aspect":"vertical","fps":30,"background":"none","reducedMotion":false,"durationInSeconds":42}'
```

```bash
ffmpeg -i clip.mp4 -i out/overlay.mov \
  -filter_complex "[0:v][1:v]overlay=format=auto,format=yuv420p" -c:a copy out/final.mp4
```

القياس في `docs/measurements/render-bench/2026-11-02-circulated-template.json`: 240 إطارًا (8 ثوانٍ) على 4 أنوية:

- المعاينة بـ H.264 في 26.2 ثانية، وذروة الذاكرة 1.7 غيغابايت.
- الطبقة الشفافة في 40.7 ثانية، وخرجت `yuva444p12le` (يُكتب ProRes 4444 بعمق 12 بت ولو طُلب 10). حجمها نحو 58 ميغابايت للثانية.
- التركيب بـ FFmpeg في 11.4 ثانية.

ومعه تباين الشعار فوق الأبيض.

## ما في `public/`

- `fonts/`: Rubik Bold وReadex Pro SemiBold من تطبيق iOS، ورخصتا OFL. لا خط من الشبكة ولا من النظام.
- `brand/palpost-logo-white.png`: الشعار الأبيض من `docs/design/redesign-2026-11/brand/`.
- `plates/`: خلفيات اصطناعية يرسمها `docs/design/redesign-2026-11/tools/make-plates.py` من الصفر (تدرّج سماء، وخط أبنية، وأضواء مموّهة، وتظليل، وحبيبات)، فلا صورة ولا لقطة ولا مادة من طرف ثالث، ولا مصدر ولا رخصة تُنسب. الناتج ثابت لكل تشغيل، وPillow لا يكتب EXIF: في الملفات ترويسة JFIF وحدها (فُحصت بـ exiftool). وإطارات Figma رُسمت على تشغيل أقدم للمولّد نفسه، قبل أن تصير الحبيبات بذرة ثابتة.

```bash
python3 docs/design/redesign-2026-11/tools/make-plates.py docs/design/redesign-2026-11/motion/circulated-template/public/plates
```

ومخرجات التصدير والصور الثابتة في `out/`، وهو خارج المستودع (`.gitignore`).
