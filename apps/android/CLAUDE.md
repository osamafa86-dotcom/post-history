# apps/android — تطبيق المراسلين (Android)

المالك: وكيل أندرويد. الحد الأدنى Android 10 (API 29) بانتظار قياس توزيع الأجهزة. للمراسلين والطاقم فقط في الإصدار الأول.

## التقنية

- Kotlin + Jetpack Compose، Room لقائمة الانتظار، FCM، Android Keystore، BiometricPrompt، Play Integrity، Media3 (Transformer وExoPlayer).
- عميل API مولَّد من `contracts/openapi.yaml`.

## نواة الرفع (وثيقة مشتركة مع iOS: `docs/plan/upload-core.md`)

- Android 14+: مهمة نقل يبدؤها المستخدم (UIDT)، معفاة من حصص المهام التي تفرضها Android 16 حتى على المنطلقة من خدمة أمامية.
- Android 10–13: خدمة أمامية بلا مهلة نظامية (حد الست ساعات لـ `dataSync` يخص التطبيقات المستهدفة لـ Android 15+). التهديد الفعلي هناك قاتلات المهام لدى المصنّعين.
- شاشة تهيئة بحسب المصنّع (Xiaomi وSamsung أولًا): توجيه إلى إعدادات استثناء البطارية **دون** طلب صلاحية `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` التي تقيدها سياسة Google Play، والتشغيل التلقائي، والتطبيقات النائمة.
- على أساس عميل tus الجاهز للمنصة؛ حجم جزء ثابت لكل جلسة من قياس الشبكة عند البدء.
- النسخة الخفيفة بـ Media3 Transformer بثلاثة أوضاع، مع حفظ `start_pts` الأصلي.

## قواعد الحزمة

- Photo Picker وقراءة الملف كتيار بيانات دون نسخة مضغوطة.
- حذف بعد إيصال الاستلام قرار المراسل؛ مسح طارئ؛ إخفاء المحتوى في قائمة التطبيقات الأخيرة.
- لا إحداثيات دقيقة تخرج إلا مشفرة واختيارية: موقع التصوير بإذن صريح «أثناء الاستخدام» ويُرسل للكتابة فقط (ADR 0087 و0094)، ولا يظهر في واجهة ولا سجل.
- كل نص في ملفات موارد بالعربية والإنجليزية.
- اختبارات Espresso، وسكربت اختبار ميداني على جهازي Xiaomi وSamsung بعد قفل الشاشة 30 دقيقة، ونتائجه بمخطط `measurement.json` في `docs/measurements/android-app/`.

## بنية المشروع (الحالة بعد الطلبين الأول والثاني)

- `api/` — العميل المولَّد في البناء من `contracts/openapi.yaml` (OpenAPI Generator، Kotlin + OkHttp + Moshi، دوال معلّقة). لا ملف مصدر مكتوب يدويًا فيه؛ انظر ADR 0008 لمهمة `prepareContractView` (وتخفيفها السادس: خاصية إلزامية تقبل `null` في ملفات المخططات المستقلة تخرج من `required`، فيصير `PlaceArea.code` قابلًا للفراغ).
- `core/` — Kotlin صِرف يُختبر على JVM: `FormValidator` (قواعد `form-conformance` نفسها، 57/57)، و`AuthManager` (الدخول، تدوير رمز التحديث مرة واحدة للطلبات المتزامنة، الإبطال)، ونواة الرفع: `UploadEngine` (آلة حالات تُحفظ بعد كل طلب أكّده الخادم: بصمة على الجهاز → `POST /uploads` بمفتاح ثابت → إنشاء tus → استئناف من `HEAD` → انتظار الإيصال) و`TusTransport` فوق `tus-java-client`. اختبارات الاستئناف بخادم tus مزيّف: قطع في منتصف الطلب، 5xx، قتل العملية ثم تشغيل جديد، انتهاء الرمز (مع رابط tus لا يوقف شيئًا، وبلا رابط يُجدَّد بالمفتاح نفسه؛ ADR 0010، تعديل 2026-12-10)، اختلاف البصمة.
- `app/` — Compose: الدخول، الحساب، مادة جديدة (الحقول الثابتة + النموذج الديناميكي + الملفات الأصلية من Photo Picker حتى 20 بصلاحية دائمة دون نسخ، ومادة مستقلة لكل ملف بالبيانات نفسها وعنوانها `(i/N)`؛ ADR 0082)، قائمة الرفع (لا حذف بالسحب: زر إلغاء/إزالة بحوار تأكيد، والتقدم، رقم الإيصال، إعادة المحاولة)، وشاشة تهيئة قاتلات المهام بحسب المصنّع (`ui/setup/TaskKillerGuide.kt`؛ بلا `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`). المضيف: `UploadJobService` (UIDT، أندرويد 14+) و`UploadForegroundService` (`dataSync`، 10–13) و`BootReceiver` (10–13). الطابور في Room (`data/UploadDatabase.kt`) ورمز الرفع مختوم بـ `KeystoreSealer`. الإشعارات بلا اسم ملف ولا عنوان. النصوص في `res/values` (عربية افتراضية) و`res/values-en`؛ `MissingTranslation` خطأ في lint.
- البناء محليًا: `cd apps/android && ./gradlew :core:test :app:assembleDebug :app:lintDebug` (يحتاج Android SDK 36 وJDK 17+). عنوان الخادم للإصدار `apiBaseUrl=https://…/v1`، يُمرَّر بـ `-P` أو في `gradle.properties` أو في `API_BASE_URL`. `preReleaseBuild` يرفض غير https. debug يشير إلى `http://10.0.2.2:3000/v1`.
- الإصدار عبر `appstore-release` (`apps/postlibrary.yml`):
  - يضيف خطوة `prepare` سطر `apiBaseUrl` إلى `gradle.properties`، ثم يشغّل `:core:test` و`:app:bundleRelease`.
  - رقم النسخة ومفتاح الرفع من `APP_VERSION_CODE` و`APP_KEYSTORE*`.
  - بيانات المتجر في `store/metadata/android/`.
  - `-PplayCloudProjectNumber` وقيم Firebase (`-PfcmAppId` و`fcmApiKey` و`fcmProjectId` و`fcmSenderId`) اختيارية للبناء. بدون الأول لا رفع عبر البوابة، وبدون الثانية لا دفع.
- CI: `.github/workflows/android.yml` يبني ويختبر ويشغّل الحكم المشترك على `core/build/form-conformance/android.json`.
- SEC-01 (جانب الجهاز): `security/DeviceWipe.kt` فوق `core/security/WipeSequence` — مسح طارئ بتأكيد صريح يعمل دون اتصال، ومسح تلقائي بعد 401 على التجديد (الإبطال عن بُعد) مع إيقاف الرفع عند الجزء التالي وشاشة «أُبطلت جلستك»؛ لا سجلات.
- القياس على netlab: وحدة `netlab-runner` (UploadEngine على JVM) تُقاس بـ `tools/netlab/netlab.py run --client-cmd` عبر `apps/android/netlab/measure.sh` (المقاييس والمرجع والحكم كلها من netlab؛ ADR 0007)؛ سير العمل `netlab-android` (office قصير على الطلبات، القياس الكامل بـ `workflow_dispatch`)؛ النتائج في `docs/measurements/netlab/`. حجم طلب PATCH يتكيّف مع السرعة المرصودة (`core/upload/RequestSizer.kt`: نحو 40 ثانية للطلب بين 256 كيلوبايت وحجم جزء الجلسة)، وإزاحة `HEAD` تقدّم مؤكَّد يعيد التراجع إلى أقصره (ADR 0010).
- النسبة المعروضة حيّة (ADR 0010، تعديل 2026-12-10 (ج)): `onSent` يمرّ بـ `LiveSendThrottle` (أربع مرات في الثانية حدًّا أعلى) إلى `AppContainer.liveUploads` ونسبة الإشعار، و`UploadItem.shownBytes` يعرضه. للعرض وحده: لا يُكتب في Room، والاستئناف من `HEAD` وحده. والزمن المتبقي (`RemainingTime` من `TransferRateEstimator`، متوسط 15 ثانية) تحت شريط شاشة الرفع وفي ترويسة الإشعار.
- فشل الرفع يُقال بكلمات المراسل (`upload_failure_*`: ما حدث ثم الخطوة، بلا «خادم» ولا «بصمة» ولا «جلسة»، والنصوص نفسها في iOS). صف الرفع يعلن لقارئ الشاشة «وصل» و«تعذّر» و«موقوف» وحدها (`core/upload/UploadAnnouncement`: كلمة الحالة منطقة حيّة مهذّبة في هذه الثلاث، والنسبة ليست منطقة حيّة). وكل نص بـ `maxLines` معه `overflow = TextOverflow.Ellipsis` (`UploadWordsTest`).
- الاختبار الميداني: `apps/android/docs/field-test-android.md` (يكمّل ورقتَي الجودة `task-killers` و`force-quit-restart`).
- بوابة ingest (SEC-07، ADR 0011): الجلسة التي `ingest_token_required` فيها صحيح ترسل `Ingest-Token` على كل طلب tus. `core/upload/IngestTokens.kt` يطلب تحديًا ثم حكم Play Integrity القياسي على `requestHash = base64url(SHA-256(challenge ‖ session_id))` ثم `POST /uploads/{id}/ingest-token`، ويخزّن الرمز لكل جلسة ويجدده قبل انتهائه بدقيقة أو بعد 401 من البوابة (ثم `HEAD`). الجهاز الذي لا يُشهد له يفشل بـ `DEVICE_NOT_TRUSTED`. `app/upload/PlayIntegrityAttester.kt` بـ `-PplayCloudProjectNumber=<رقم مشروع Cloud المربوط في Play Console>`؛ بدونه لا مشهِد. النسخة المثبتة من خارج Play لا ترفع.
- الإشعارات (FCM):
  - تُهيّأ من خاصيات البناء، بلا `google-services.json`.
  - التسجيل بـ `PUT /push-devices` بمعرّف تثبيت يولّده التطبيق، ويُلغى عند الخروج والمسح.
  - الإشعار يعرض رقم المادة وحالتها فقط، ولا شيء على شاشة القفل.
  - شاشة الإشعارات فيها القراءة والإقرار.
  - النقر (ADR 0106، `core/notifications/NotificationLinks`): أخبار المراسل عن مادته تفتحها، وإشعار الإيصال يفتح إيصال أصلها على الهاتف
    أو تفاصيلها، وغيرهما القائمة. النيّة معرّفات وحدها ومفتاح التثبيت (`AppSettings.notificationLinkKey`)، ولكل إشعار نيّته. خارج الجلسة
    يدخل ثم يكمل لحساب الإشعار وحده، والإبطال والمسح يُسقطانها.
- «موادي» (`ui/material/`، ADR 0089 وفروق أندرويد في ADR 0095):
  - **07 المكتبة في الرئيسية** (ADR 0125، `libraryItems` و`LibrarySectionScreen` في `MyMaterialsScreen.kt`؛ لا شاشة «موادي» مستقلة):
    عنوانها «موادي» للمراسل و«المكتبة» لغيره (`core/materials/Library.kt`، `LibraryHome.header`)، ورقاقات صفّ واحد (الكل · فيديو · صور · عاجل)، ثم صفوف
    أفقية «الأحدث» و«عاجل» و«قصص مصورة» ثم المجموعات (`LibraryHome.rows`)، كل صفّ ببطاقتين كاملتين 4:5 يستقرّ على حافة بطاقة و«الكل ›»
    إلى شبكته بعمودين؛ لمسة البطاقة تشغّل الفيديو الجاهز فورًا إلا الحسّاسة وما لا ملف له (`LibraryTap`). وورقة «العرض والتصفية» بزرّ
    العنوان: التجميع والتاريخ ونوع التغطية والحالة كما في iOS (ADR 0106، `GalleryFilter` و`GalleryStates`). القائمة واحدة للتطبيق
    (`MaterialsRepository` فوق `core/materials/MaterialsFeed`): التحميلات بالترتيب، والإلغاء ليس فشلًا، وجيل يُسقط ما عاد بعد المسح.
  - **08 المادة** (`MaterialDetailScreen`): المعاينة، والحالات الثلاث بشرحها و«منذ»، والإجراءات، والبيانات، والملفات، والخط الزمني،
    والرد على المشرف.
  - **09 المشغّل** (`MaterialPlayer`، Media3): مصدره الهاتف ← `hls` ← `proxy` ← «قيد المعالجة» (`PlaybackSourcePolicy`). الرابط الموقّع
    في الذاكرة وحدها، ولا ذاكرة قرص. فقاعة السحب (ADR 0106): إطار مفتاحي من النسخة الخفيفة المتحقَّقة وحدها (`ScrubPreviewPolicy`
    و`ScrubFrames` و`ui/material/ScrubFrameReader.kt`)، لا الأصل ولا الملصق، والجلسة تُغلق مع `PlaybackCenter.stopAll()`.
  - **الحسّاسة:** المصغّرة مموّهة في كل مكان حتى يلمسها المراسل، ولا تشغيل فوري. الموسومة وحدها (`Sensitivity?.flagged`):
    «لم تُحدَّد» (`sensitivity: null`، ADR 0126) لا تُموَّه، وإلا مُوّهت المكتبة الجديدة كلها.
  - المسح والخروج والإبطال توقف المشغّلات وتمحو القائمة والمصغّرات (`PlaybackCenter` و`ThumbnailCache`).
- الطابور لصاحبه (ADR 0093 و0095):
  - **المعرّف:** `AppContainer.scope` (`core/upload/AccountScope`) من سجل `local-accounts`، و`upload_tasks.ownerAccount` (Room v5)،
    و`drafts.ownerAccount` (Room v6، ADR 0112): المسودات للداخل وحده بالقاعدة نفسها.
  - **العرض:** الصفوف والإرسالات والإيصالات للداخل وحده، وإيصال غيره ينتظر في `ReceiptCenter`.
  - **النواة:** لا تطلب باسم غير صاحب السجل (`AwaitingOwner`)، والنقل يكمل بعد الخروج.
  - **الخروج:** يسأل أولًا إن بقي للحساب رفع لم يكتمل.
- الإلغاء والمسح أثناء النقل (ADR 0112):
  - **كتابة المحرك تحديث فقط** (`UploadStore.update`، و`@Update` جزئي في Room): الصف المحذوف لا يعود.
  - **الإلغاء:** علامة `AppContainer.cancelledUploads` يسألها المحرك عند كل جزء وكل كتابة. والجلسة تُجهض بـ `DELETE /uploads/{id}`
    باسم صاحبها (`core/upload/SessionAborts`)، وما لم يذهب يبقى في `upload_aborts` ويُرسل في بداية كل تشغيل وعند الفتح.
  - **المسح:** `core/upload/TransferHalt` يقطع اتصال النقل المحجوز ويحرس مخازن التشغيل بجيله، ثم انتظار محدود قبل مسح الطابور.
  - **التشغيل** يعيد قراءة الطابور بعد كل جولة، وما لا تتوقعه خطوة يُفشل الصف (`failUnexpected`) ولا يُسقط العملية.
  - **معرّفات الإشعارات** من `core/notifications/NotificationIds` بمدى منفصل لكل نوع.
- مراجعة المشرف (`ui/review/`):
  - الوارد بالحالة التحريرية، وقرارات المسار التحريري بسبب إلزامي و`Idempotency-Key` و`If-Match`.
  - لا إحداثيات ولا هوية مراسل.
- أنواع الملفات والأدوار تُطابق بقيمة العقد، وفيها `else`، فلا يكسر العقد الأحدث البناء.
- الهوية v2 «إشارة» و«ميدان بوست» (ADR 0085 و0088، وفروق أندرويد في ADR 0094):
  - **الرموز:** `node scripts/generate-design-tokens.mjs` يولّد `ui/theme/tokens/DesignTokens.kt` من `docs/design/tokens.v2.json` وحده بعد كل تغيير فيه، والملف محفوظ في المستودع ولا يُعدَّل يدويًا؛ CI يعيد التوليد ويفشل إن اختلف. رموز v1 (`tokens.json`) خارج التطبيق.
  - **الثيم والمكوّنات:** `ui/theme/Theme.kt` (`Vl.colors` و`Vl.text` وأدوار الزرّ والرقاقة والرقم الكبير والإيصال، ووضعان) و`Components.kt` (الأزرار بأنواعها، والشارات بنغمات المسارات الثلاثة، والبطاقة، والرقاقة) و`SendComponents.kt` و`BroadcastRings.kt`. هدف اللمس 48dp (`MinTouchTarget`).
  - **الخطوط:** Rubik وReadex Pro وIBM Plex Mono (رقم الإيصال والبصمة وحدهما) في `res/font/`، والمصدر والترخيص في `docs/fonts.md`.
- تدفق المراسل v2:
  - **03 الرئيسية:** المكتبة لكل الأدوار (ADR 0125)؛ وللمراسل وحده فوقها «إرسال من الميدان» والمسودات وما لم يكتمل من رفعه؛ والإشعارات والإعدادات (12)، وفيها سطر «هذا الحساب لا يرفع مواد» لغير المراسل.
  - **04 شاشة الإرسال الواحدة** (`ui/send/`): الملفات (حتى 20، مادة لكل ملف بلاحقة `(i/N)`، ADR 0082) ← العنوان ← النوع ← الوسوم الإلزامية بقاعدة العقد ← المكان المتذكَّر و«عاجل» ← حقول المكتب المطلوبة ← «المزيد». الزرّ نصّه أول ما ينقص (`core/send/SendReadiness`). المنطق الصرف في `core/send/` مختبر على JVM.
  - **لا سؤال حساسية (ADR 0126):** طلب الإنشاء بلا `sensitivity` («لم تُحدَّد»، `core/send/MaterialRequests`)، ولا يُرسل «لا» للثلاثة مكانه. والمسودة
    v4. ومسودة قديمة فيها جواب المراسل تُرسله كما صرّح به (قرار المنسّق 2026-12-11؛ `MaterialRequests.statedFromDraft`): «نعم» بأعلامها، وما
    لم يُجب منها بعد «نعم» `true`، و«لا» الثلاثة `false`؛ وبلا جواب مسجَّل يغيب `sensitivity`. والإرسالة تُسجَّل `sensitive = false` إلا لجواب «نعم».
  - **المكان (ADR 0126):** المحافظة من الست عشرة ثم «المنطقة» (`city` على السلك) من مناطقها، بحث بطيّ الهمزات وبالإنجليزية (`core/places/AreaSearch`)،
    وآخر القائمة «غير موجودة في القائمة؟ اكتبها» نصًّا حرًّا حتى 64 (`PlaceRules`)؛ `ui/send/PlacePicker.kt`. «من آخر إرسال» باقٍ، ومحافظة محفوظة
    ليست من القائمة تُطلب من جديد (`ReporterMemory.recall`). القائمة نسخة مضمَّنة وقت البناء من `contracts/places/palestine.json` (مهمة
    `bundlePlaces` في `core/build.gradle.kts`، موردًا في `core`) فيعمل الإرسال الأول دون اتصال، ثم `GET /places` بـ `If-None-Match` من
    شاشة الإرسال (`core/places/PlacesStore`): `304` لا يغيّر شيئًا، و`200` الصالح يُحفظ مع `ETag` في `places-cache.json` (مجلد no-backup).
  - **موقع التصوير (ADR 0087):** شاشة 13 مرة قبل أول إرسال، والإذن «أثناء الاستخدام» وحده؛ يُرسل `gps` مع إنشاء المادة ولا يُعرض ولا يُسجَّل؛ في الذاكرة، ومختومًا بـ Keystore في `drafts.sealedGps` (Room v4) لإرسالة توقفت قبل إنشاء كل موادها، ويُمحى بإنشاء آخرها وبالخروج والمسح.
  - **05 الرفع:** دوائر البثّ بنسبة آخر إرسالة وما لم ينتهِ، وصف لكل ملف، والإلغاء بزرّ وتأكيد، والإيقاف المؤقت وWi‑Fi فقط، والفشل بسببه وخطوتين.
  - **06 الإيصال:** واحد للإرسالة (`SendBatchLedger` و`ui/receipt/ReceiptCenter.kt`)، وحذف النسخ المحلية بتأكيد النظام بعد التحقق وحده (`LocalCopyPolicy`)؛ ولمادة خارج إرسالة رمز QR والمشاركة كما كان.
  - **A4 موادي:** صارت 07 و08 و09 أعلاه؛ والرد على المشرف (`needs_changes → reviewing`) و«رفع لقطة بديلة» (`ui/send/ReplaceShotScreen.kt`) من تفاصيل المادة.
- مؤجَّل ما لم يُطلب: الوسيط على الجهاز (Media3 Transformer)، قفل BiometricPrompt، اختبارات Espresso. شاشة «أرباحي» وطلبات الصرف التجريبية في ui/earnings/ وفق ADR 0033 و#420؛ للمراسل فقط، بالعميل المولّد، ولا قناة حقيقية أو بيانات بنك. تفاصيلها في docs/earnings.md.
