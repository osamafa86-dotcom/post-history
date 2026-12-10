# workers/media

عامل الوسائط (Python 3.12 + FFmpeg 8.0.1). الاتفاقيات في `CLAUDE.md`، والواجهة مع الخادم في ADR 0006.

## البصمة الرخيصة (`client_fingerprint`)

ما يحسبه العامل وما يجب أن يحسبه تطبيقا الهاتف حرفيًا حتى تتطابق القيم:

- `size_bytes`: حجم الملف بالبايت.
- `head_sha256`: SHA-256 لأول **1 MiB = 1,048,576 بايت** (لا 1,000,000).
- `tail_sha256`: SHA-256 لآخر 1 MiB.
- ملف أصغر من 1 MiB: الرأس والذيل كلاهما الملف كله.
- القيم بأحرف hex صغيرة.

البصمة الرخيصة ترشّح المكررات فقط ولا تمنح حقًا؛ الربط بملف موجود لا يتم إلا بتطابق SHA-256 الكاملة على الخادم. «ميغابايت» في العقد تعني 1 MiB، ويُثبَّت ذلك في `contracts/` بعد التجميد.

## المشتقات في حاوية الوسائط

كلها في `S3_BUCKET_MEDIA` تحت `derived/<material_id>/<file_id>/`، و`file_id` هو ملف الأصل المتحقق منه:

| الملف | ما هو | التسجيل في الخادم |
| --- | --- | --- |
| `proxy-480p.mp4` | النسخة الخفيفة: الضلع القصير 480، إطار مفتاحي كل ثانية، `-copyts`، HDR يُحوَّل إلى SDR | `kind=proxy` |
| `poster.jpg` | إطار الملصق: الضلع القصير 720، عند 1 ث أو أول إطار غير أسود (2 ث، ثم ربع المدة، ثم البداية) | `kind=thumbnail` حين يقبله الخادم |
| `contact-sheet.jpg` | صفيحة اتصال: 10 إطارات متساوية التباعد، 5×2، عرض الخانة 320 | لا يُسجَّل؛ اسمه ثابت بجوار الملصق |
| `waveform.json` | موجة الصوت: ذروات مطبّعة 0–1 بنحو 100 نقطة/دقيقة، بلا بيانات وصفية | `kind=audio` حين يقبله الخادم |
| `hls/index.m3u8` (+ `init.mp4`، `seg_*.m4s`) | HLS fMP4 بمقاطع ~4 ث من النسخة الخفيفة بلا ترميز ثانٍ؛ خلف `MEDIA_ENABLE_HLS` | `kind=hls` (عقد #58) |
| `timeline/sprite.jpg` + `timeline/thumbnails.vtt` | صور شريط الزمن للمشغّل من النسخة الخفيفة: خانات 160 بكسل، 10 أعمدة، 100 خانة على الأكثر، وإشارات `#xywh`؛ مع HLS خلف `MEDIA_ENABLE_HLS` | لا يُسجَّل؛ اسمان ثابتان بجوار HLS |
| `export.zip` | حزمة المونتاج: `clip.<ext>` (نسخ تيارات الأصل بلا ترميز إلى ملف جديد بلا أي وسوم ولا مسارات بيانات أو ترجمة؛ الأصل المخزَّن لا يدخل الحزمة)، `proxy.mp4`، `metadata.json` (المعرّفات والبيانات الفنية، بلا بصمة الأصل ولا حجمه)، `sequence.fcpxml` (1.9) و`sequence.edl` (CMX3600) بلقطة واحدة، `SHA256SUMS`؛ عند `export.requested` من الأصل المتحقق، خلف `MEDIA_ENABLE_EXPORT` | `kind=export` |
| التصدير النهائي (`render.render`) | مقاطع من الأصل بنقاط قص على خط زمن المصدر، H.264 CRF 18 بالدقة الكاملة، SDR، الاتجاه مطبّق، بلا وسوم؛ NVENC حين تحويه نسخة ffmpeg | ينتظر حدث التصدير من المحرر في العقد |
| حزمة تسليم المشتري (`delivery.build_delivery`) | بنود قالب الترخيص: `original` (نسخ تيارات بلا وسوم)، `audio` (WAV 48 kHz)، `stills` (خمس صور بالدقة الكاملة)، و`produced` (نوع `produced` وحده) وإلا `not_available`؛ التفريغ لا يدخل التسليم (R11)؛ `manifest.json` بلا بصمة الأصل و`SHA256SUMS`؛ ملفاتها موقَّعة C2PA حين يُفعَّل؛ عند `license.delivery_requested` خلف `MEDIA_ENABLE_DELIVERY` في `derived/<m>/<f>/delivery/<license_id>.zip` | `kind=delivery` مع `license_id` (#252) |
| `audio-16k.m4a` | للملاحظة الصوتية: AAC أحادية 16 kHz بلا وسوم، `-copyts` يحفظ خط زمن الأصل | `kind=audio` |
| `renders/<render_id>/circulated-<aspect>.mp4` | نسخة قالب «مواد متداولة» (ADR 0091): الأصل كاملًا تحت طبقة القالب الشفافة (Remotion يرسم الدخول ودورة 0.6 ث والخروج، وFFmpeg يكرّر الدورة ويركّب)، بالملاءمة المموّهة وموضع VT-08، `yuv420p` بنطاق tv وBT.709، H.264 High بـ CRF 19 وسقف 10 Mb/s (6 للمربع)، 25 أو 30 إطارًا/ث، AAC 48 kHz، بلا وسوم ولا SEI؛ عند `render.requested` من طابور `media:renders` في حاوية `render`، خلف `MEDIA_ENABLE_RENDERS` | `kind=circulated_render` مع `render_id` |
| `preview-watermarked.mp4` | معاينة المتجر: 360p بمعدل بت محدود وشبكة أشرطة قطرية معتمة محروقة في الصورة، موضعها مزاح لكل مادة بـ HMAC من `MEDIA_WATERMARK_KEY`، بلا وسوم، `-copyts`؛ من `source_file_id` عند `catalog.listing_changed` بحالة `listed`؛ موقَّعة C2PA بعد العلامة حين يُفعَّل `MEDIA_ENABLE_C2PA`؛ خلف `MEDIA_ENABLE_STORE_PREVIEW` | `kind=watermarked_preview` (v0.3) |

المصغّرات بلا وسوم ولا EXIF. هي ونسخة الخادم `proxy-480p.mp4` تُصنع لكل أصل مرئي، حتى حين تصل النسخة الخفيفة من الهاتف؛ العمّال اللاحقون يقرؤون نسخة الخادم.

## التشغيل

```bash
docker build --target test -t media-worker:test workers/media && docker run --rm media-worker:test
python -m media_worker {probe,digest,proxy} FILE [OUT]   # داخل الصورة
python -m media_worker requeue-dead config_error          # يعيد أحداث media:dead بسبب معيّن إلى الطابور
python -m media_worker requeue-dead max_deliveries        # بعد زوال عطل مؤقت (تخزين، قرص، 5xx): الرفع لم يُفشَل وأصله باقٍ
# حاوية media-render (ADR 0091): الهدف render بسياق القالب، وتعمل على media:renders
docker build --target render --build-context template=docs/design/redesign-2026-11/motion/circulated-template \
  -t media-worker:render workers/media      # CMD: serve --queue renders
```

المقاييس (ADR 0027): حين يُضبط `OTEL_EXPORTER_OTLP_ENDPOINT` على عنوان المجمّع المستضاف ذاتيًا يرسل العامل كل 30 ثانية عدد الأحداث ومدتها بالطابور ونوع الحدث والنتيجة، لا غير. بلا قيمة لا يخرج شيء. وكل حدث يحمل معرّف ترابط عشوائيًا (`X-Request-Id`) في نداءاته الداخلية وفي سطر نتيجته.

صورة `render` = `runtime` + Node 22.22.0 (أرشيف nodejs.org ببصمته) + `render/` (`@remotion/renderer` 4.0.537 بقفله، و`overlay.mjs`) + حزمة القالب مجمّعة وقت البناء + Chrome Headless Shell 157.0.8080.0 ببصمته في `/opt`. لا تنزيل وقت التشغيل ولا مفتاح ترخيص (`licenseKey: null`، قرار المالك 2026-11-02)، ونقص أي منها يمنع الإقلاع والعلم مفعّل. الإعداد: `MEDIA_ENABLE_RENDERS` (مطفأ)، و`MEDIA_RENDER_CONCURRENCY` (افتراض Remotion)، ومسارات `MEDIA_RENDER_{NODE,SCRIPT,BUNDLE,BROWSER}` لغير الصورة. الميزانية: حجم الأصل + 1 GiB حرة في `/scratch` قبل الالتقاط، وإلا يعود الحدث لاحقًا.
