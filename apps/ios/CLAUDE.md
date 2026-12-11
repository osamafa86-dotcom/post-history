# apps/ios — تطبيق المراسلين (iOS)

المالك: وكيل iOS. الحد الأدنى iOS 17. للمراسلين والطاقم فقط في الإصدار الأول (لا شراء ولا تصفح للمشترين).

## الهيكل والأوامر

- `Packages/PostHistoryKit/` حزمة SwiftPM (تُبنى وتُختبر على Linux وmacOS): `PostHistoryAPI` مولَّد من العقد (لا يُعدَّل يدويًا)، `AuthCore` (الهوية وKeychain)، `UploadCore` (نواة الرفع، ADR 0009، `docs/plan/upload-core.md`)، `FormEngine` (التحقق المشترك؛ `swift run form-conformance` يكتب ios.json لـ `form-conformance/run.mjs --compare`)، `DeviceSecurity` (المسح الطارئ، SEC-01؛ ADR 0009 القسم الثالث)، `MaterialsCore` («موادي» بصفحات وحالاتها الثلاث المستقلة، والمعرض بتجميعه وفلاتره، ومصدر العرض: نسخة الهاتف ثم مشتق متحقَّق برابط موقّع في الذاكرة وحدها، ADR 0089)، `NotificationsCore` (تسجيل APNs بمعرّف تثبيت مولَّد وصندوق الإشعارات)، `MediaCore` (النسخة الخفيفة: اختيار الوضع والترميز بـ AVFoundation، ADR 0075)، `DeviceAttestation` (App Attest ورمز بوابة ingest، SEC-07؛ ADR 0009 القسم الرابع)، والهدف التنفيذي `upload-netlab` (قياس النواة ضد `tools/netlab` على Linux عبر `netlab.py --client-cmd`؛ النتائج في `docs/measurements/netlab/*-ios-core-*.json`؛ سير العمل `netlab-ios`).
- `docs/field-test-ios.md` سكربت الاختبار الميداني على جهاز فعلي (يجريه المشرف الميداني).
- `App/` تطبيق SwiftUI رقيق؛ مشروع Xcode يُولَّد: `cd apps/ios && xcodegen generate` (ADR 0009).
- `scripts/generate-api.sh` بعد كل تغيير في `contracts/openapi.yaml`؛ CI يفشل إن اختلف الناتج.
- `node scripts/generate-design-tokens.mjs` بعد كل تغيير في `docs/design/tokens.v2.json` (الهوية v2 «إشارة»، ADR 0085 و0088): يولّد ألوان `App/Resources/DesignTokens.xcassets` و`App/Sources/Design/DesignTokens.generated.swift` (لا يُعدَّلان يدويًا؛ CI يفشل إن اختلف الناتج). المكونات في `App/Sources/Design/` (`Components.swift`، `SendComponents.swift`، `UploadComponents.swift`، `BroadcastRings.swift`، `Typography.swift`) وتستعمل الرموز الدلالية وحدها؛ الخطوط OFL في `App/Resources/Fonts/`: Rubik وReadex Pro وIBM Plex Mono لرقم الإيصال (ADR 0088).
- الرئيسية مكتبة مرئية لكل الأدوار (ADR 0125): `LibraryContent` في `App/Sources/Materials/LibraryView.swift` تحت الترويسة (وزرّ الإرسال والمسودات للمراسل وحده)، صفوف أفقية «الأحدث» و«عاجل» و«قصص مصورة» ثم المجموعات (`LibraryHome.rows`) ببطاقتين كاملتين 4:5 تستقرّان على حافة بطاقة، و«الكل ‹» إلى `LibrarySectionView`؛ لمسة البطاقة `HomeRoute.play` تشغّل الفيديو فورًا إلا الحسّاسة وما لا ملف له (`LibraryTap`)؛ لا شاشة «موادي» مستقلة. تفاصيل المادة والمشغّل الخاص فوق AVPlayer في `App/Sources/Materials/` (ADR 0089)، وصورة `MediaCard` في `overlay` على إطار ثابت النسبة لا داخل `ZStack`؛ `PlaybackCenter.stopAll()` يوقف التشغيل في المسح الطارئ والخروج والإبطال، و`OrientationLock` يسمح بالأفقي في ملء الشاشة وحده.
- طابور الرفع لصاحبه على الهاتف المشترك (ADR 0093): `AccountScope` و`LocalAccounts` (معرّف حساب محلي معتم في كل سجل وإرسالة ومسودة) في `UploadCore`، و`ReceiptInbox` في `MaterialsCore`. الشاشات ترى سجلات الحساب الداخل وحده (`UploadQueueModel.records` و`batches` و`drafts`)، والنواة لا تطلب `/uploads` باسم غير صاحب السجل؛ لا تقرأ `allRecords` في شاشة.
- إصلاحات المراجعة الشاملة (ADR 0113):
  - النواة: كل حفظ بعد انتظار يمر بـ `isCurrent` (جيل المسح)، والسجل المنتهي لا يُكتب فوقه. حتى سجلين يُنقلان معًا بترتيب الطابور (`maxConcurrentTransfers`)، وميزانية أجزاء مشتركة (`sharedChunkBudgetBytes`). وامتلاء القرص `UploadError.outOfSpace` يُعاد ولا يفشل.
  - الإلغاء ينهي الجلسة بـ `DELETE /uploads/{id}`، وما تعذّر في `FileAbortStore` (`SessionAborts.swift`).
  - القفل وغطاء المبدّل في نافذة مستقلة (`App/Sources/Views/PrivacyShield.swift`)، لا في `ZStack` الجذر.
  - المسح الطارئ والإبطال قائمة خطوات واحدة (`AppModel.wipeLocally`)؛ كل خطوة جديدة تحتاج مفتاح `wipe.step.<الاسم>` بالعربية والإنجليزية.
- الإرسال للمراسلين وحدهم (الخطة؛ ADR 0011 و0088): `SendAccess` في `MaterialsCore` من أدوار `GET /auth/me` (وقبله الجلسة المحفوظة)؛ حساب بلا دور مراسل لا يرى شاشة الإرسال بل `send.notReporter`. ورفض الدور `403 forbidden_role`/`forbidden_scope` على الجلسة أو التحدي أو رمز البوابة `UploadFailure.notPermitted`، غير `deviceNotAttested` (`attestation_failed`)؛ لا يُخلطان.
- تحديث يطلبه ظهور شاشة يمر بـ `RefreshGate` (`MaterialsCore`): طلب واحد في الطريق، ولا طلب والنتيجة طازجة، ومهلة متزايدة بعد الفشل. لا `.task` يطلب في كل ظهور بلا باب، ولا نشر لقيمة لم تتغيّر (بناء TestFlight 13: نحو 76 زوجًا من `/auth/me` و`/materials` في ثانية).
- شاشة الإرسال الواحدة في `App/Sources/Send/` ومنطقها الصرف (الوسوم بقاعدة العقد، وسبب تعطيل الإرسال، والمكان المتذكَّر، والإرسالات) في `MaterialsCore` مختبر على Linux. لا سؤال حساسية (ADR 0126): `MaterialCreate` بلا `sensitivity` («لم تُحدَّد»)، إلا مسودة حُفظت قبله بجواب المراسل فيُرسل كما قاله (`MaterialDraft.statedSensitivity`: «نعم» بأعلامها، و«لا» الثلاثة `false`)؛ و«لم تُحدَّد» لا تُحجب، والموسومة وحدها تُحجب.
- المكان (ADR 0126): المحافظة من القائمة ثم «المنطقة» (`city` في العقد) من مناطقها أو نصًّا (`PlaceEditor` في `App/Sources/Send/PlacePicker.swift`). القائمة `PlaceCatalog` في `MaterialsCore`: لقطة `contracts/places/palestine.json` مضمّنة موردًا كما هي (`scripts/generate-places.sh` بعد كل تغيير في الملف؛ `PlacesTests` يفشل إن ابتعدت)، وتحديثها من `GET /places` بـ `ETag` وآخر رد محفوظ في Caches (`PlacesStore`، `PlacesModel` بباب `RefreshGate`).
- فشل الرفع يُقال بكلمات المراسل (`upload.failure.*`: ما حدث ثم الخطوة، بلا «خادم» ولا «بصمة» ولا «جلسة»، والنصوص نفسها في أندرويد). وتغيّر حالة الرفع يُعلَن لقارئ الشاشة مرة عند الانتقال إلى «تعذّر» أو «متوقف» أو «وصل» (`UploadAnnouncement` في `MaterialsCore`، ويرسله `UploadQueueModel.publishVisible`)، بنص عام بلا عنوان ولا اسم ملف، ولا إعلان لكل نسبة.
- النسبة المعروضة حيّة (ADR 0009، تعديل 2026-12-10): `UploadEvent.sending` من `didSendBodyData` (أربع مرات في الثانية حدًّا أعلى، `LiveSendThrottle`) يصل `UploadQueueModel.sentOffsets` و`UploadItem.shownOffset`، للعرض وحده: لا يُحفظ في السجل ولا يمر بـ `refresh()`، والاستئناف من موضع الخادم وحده. والزمن المتبقي (`RemainingTime` من `TransferRateEstimator`، متوسط 15 ثانية) تحت شريط شاشة الرفع وحدها. والجزء الجاهز يُجدوَل قبل كتابة الذي بعده (`prepareAhead`).
- الاختبارات: `cd Packages/PostHistoryKit && swift test` (مع `TUSD_URL=http://127.0.0.1:8080/files/` يُشغَّل تكامل tusd الحي). النصوص في `App/Resources/Localizable.xcstrings` (ar/en).

## التقنية

- Swift + SwiftUI، SwiftData لقائمة الانتظار دون اتصال، APNs، Keychain، Face ID/Touch ID، App Attest، Live Activities.
- عميل API مولَّد من `contracts/openapi.yaml`.

## نواة الرفع (وثيقة مشتركة مع أندرويد: `docs/plan/upload-core.md`)

- **المسار الأساسي:** tus 1.0 عبر جلسة URLSession خلفية، على أساس مكتبة tus الجاهزة للمنصة. أجزاء كبيرة (64–90 MiB، تحت حدّ 100m لجسم الطلب على /files/) في الخلفية لأن إيقاظ التطبيق بعد كل جزء صغير يخضع لميزانية الطاقة؛ أجزاء صغيرة في المقدمة. نافذة محدودة من الأجزاء وبصماتها على القرص.
- **تجربة:** مهمة URLSession واحدة بمسودة IETF (iOS 17، المسودة -01) ضد tusd بالعلم التجريبي. سجّل إصدار التوافق ونتيجة الاستئناف الخلفي على جهاز فعلي في `docs/measurements/ios-app/`. تُرقَّى إلى أساسي إن نجحت.
- حجم الجزء ثابت لكل جلسة من قياس الشبكة عند البدء. الوعد للمراسل: الاستئناف من آخر ما وصل، لا الاستمرار بعد الإغلاق القسري.
- النسخة الخفيفة بـ AVFoundation بثلاثة أوضاع (عاجل 360p، عادي 540p، الأصل فقط)، مع حفظ `start_pts` الأصلي في البيانات الوصفية.

## قواعد الحزمة

- اختيار الملف الأصلي غير المضغوط من PhotosUI؛ لا نسخة مصدّرة.
- حذف النسخة المحلية بعد إيصال الاستلام قرار المراسل؛ مسح طارئ للقائمة المحلية؛ إخفاء المحتوى في قائمة التطبيقات الأخيرة.
- لا إحداثيات دقيقة تخرج من الجهاز إلا مشفرة واختيارية؛ المحافظة والمنطقة فقط افتراضيًا (من القائمة، ADR 0126).
- كل نص في ملفات موارد بالعربية والإنجليزية.
- اختبارات XCUITest، وسكربت اختبار ميداني يجريه المشرف الميداني على أجهزة فعلية ويكتب نتيجته بمخطط `measurement.json`.
