// One entry per row of the acceptance table in docs/plan/الخطة-النسخة-الثالثة.md ("اختبارات القبول").
// `mode`: "automated" runs in CI or against a live server; "field" needs a physical device and a human
// (step-by-step sheet in field/); "pending" is a placeholder until its package exists. A row with a real script is "automated"
// even when it can only be `partial` until something else exists: the gap goes in the result's notes, not in the mode.
// field-network-upload is "field": stage (a) (efficiency against Mathis, zero bytes lost on resume) is measured by tools/netlab,
// stage (b) is 1 GB on a real device and network (field/field-upload-1gb.md); this script stays a stub.
export const CATALOG = [
  { name: "upload-resume", mode: "automated", criterion: "ملف بحدّ العقد للملف الواحد (2 GiB، ADR 0123) مع ثلاثة انقطاعات وتبديل شبكة؛ استكمال الأجزاء الناقصة وحدها وتطابق البصمة الكاملة على الخادم، دون تكرار" },
  { name: "field-network-upload", mode: "field", criterion: "ملف 1 غيغابايت على رابط رفع بسرعة 0.5 ميغابت/ث مع فقد حزم 30% وانقطاع كل دقيقتين؛ يتقدم الرفع ويكتمل، ويُسجَّل توزيع نافذة الاتصال المتواصل لكل مسار (tusd والمباشر)" },
  { name: "force-quit-restart", mode: "field", criterion: "على أجهزة فعلية: استئناف من آخر ما وصل بعد إغلاق التطبيق قسرًا، ونفاد البطارية، وإعادة التشغيل، وهاتف بمساحة حرة أقل من 1 غيغابايت" },
  { name: "concurrent-load", mode: "automated", criterion: "60 رفعًا متزامنًا بملفات 2 غيغابايت؛ لا تدهور في زمن الإشعار ولا في القرص المؤقت لخادم الرفع إن وُجد" },
  { name: "invalid-file", mode: "automated", criterion: "رفض واضح دون تعليق النظام أو ضياع بقية ملفات الحزمة" },
  { name: "proxy-accuracy", mode: "automated", criterion: "قص على النسخة الخفيفة يُصدَّر من الأصل بفارق لا يتجاوز 40 مللي ثانية عند 10 نقاط عشوائية في ملف هاتف بمعدل إطارات متغير، ومصدر HDR يظهر بألوان صحيحة في النسخة الخفيفة" },
  { name: "receipt-notification", mode: "automated", criterion: "مهمة واحدة خلال 60 ثانية من التحقق الفني في 95% من الاختبارات، وتصعيد العاجل بعد المهلة" },
  { name: "dynamic-fields", mode: "automated", criterion: "نشر إصدار نموذج جديد مع بقاء سجلات الإصدار السابق قابلة للقراءة، وإكمال مسودات الهاتف القديمة، ونتيجة متطابقة لاختبار المطابقة على الواجهات الثلاث (الجزء المشترك: form-conformance/)" },
  { name: "tenant-isolation", mode: "automated", criterion: "فشل كل محاولة من مؤسسة للوصول إلى ملفات ونتائج بحث وفواتير مؤسسة أخرى، بما يشمل الفهارس والنسخ المؤقتة" },
  { name: "pii-leak", mode: "automated", criterion: "لا إحداثيات GPS ولا معرّفات جهاز ولا أسماء محمية في أي معاينة أو تصدير أو إشعار غير مخوّل، على كل القنوات الخارجية" },
  { name: "cut-export", mode: "automated", criterion: "مطابقة نقاط القص المرجعية في صيغ الاختبار، وفارق تزامن صوت لا يتجاوز 40 مللي ثانية، ومعالجة صحيحة لـ HDR والاتجاه" },
  { name: "duplicate-payment", mode: "automated", criterion: "إعادة إشعار البوابة عشر مرات وبترتيب مختلف دون تكرار ترخيص أو قيد مالي" },
  { name: "refund", mode: "automated", criterion: "قيد عكسي صحيح لكل مساهم قبل الصرف وبعده، وظهوره في تقريري الإدارة والمصور" },
  { name: "rights-exclusivity", mode: "automated", criterion: "منع بيع مادة محظورة أو مجهولة الحقوق أو مشتقة منها، ومنع بيع الحصرية مرتين بما يشمل الطلبات المتزامنة" },
  { name: "payout", mode: "automated", criterion: "وصول مبلغ حقيقي إلى مراسلين في غزة والضفة عبر قناة واحدة على الأقل خلال 7 أيام، برسوم ومتطلبات موثقة" },
  { name: "recovery", mode: "automated", criterion: "استعادة قاعدة البيانات وعينة أصول من النسخة المعزولة لدى المزوّد الثاني ضمن الهدفين: فقد لا يتجاوز 15 دقيقة، واستعادة خلال 4 ساعات" },
  { name: "availability", mode: "automated", criterion: "إسقاط خادم وقاعدة بيانات ونشر أثناء الحمل؛ زمن التعافي يثبت الهدف المعلن" },
  { name: "ai-eval", mode: "automated", criterion: "تقييم على مجموعة الـ 100 مادة: لا تحريف وقائعي جسيم، وتوثيق نسبة الرفض لكل مزوّد على العينة الصادمة، ونسبة الأسماء المختلقة، وزمن التصحيح البشري وكلفة الدقيقة، وتحوّل المادة المرفوضة إلى المسار غير السحابي تلقائيًا" },
  { name: "performance", mode: "automated", criterion: "معاينة مقطع 10 دقائق بدقة 1080p ضمن الهدف المقيس في التأسيس، وبحث نصي أقل من ثانيتين في 95% من الطلبات على فهرس وحمل متفق عليهما" },
  { name: "urgent-template-export", mode: "automated", criterion: "تركيب طبقات الهوية على مقطع دقيقتين بدقة 1080p في زمن أقل من مدة المقطع على خادم التصدير المعتمد" },
  { name: "task-killers", mode: "field", criterion: "رفع 1 غيغابايت على جهازي Xiaomi وSamsung بعد قفل الشاشة 30 دقيقة يكتمل دون تدخل بعد شاشة التهيئة" },
  { name: "timestamp-alignment", mode: "field", criterion: "محاذاة صوتية بين النسخة الخفيفة والأصل بإزاحة لا تتجاوز 40 مللي ثانية على عشرة ملفات هاتف بمعدل إطارات متغير وفجوات زمنية" },
];

// Acceptance tests that come from the security decisions (docs/security/threat-model.md, SEC-01..SEC-07), not from a row of
// the plan's table. They have scripts and results like any other, but are not counted in the 22-row status table.
export const EXTRA = [
  { name: "delivery-leak", mode: "automated", source: "ADR 0025 / ADR 0060", criterion: "حزمة تسليم المشتري (أصل وصوت وصور، موقَّعة C2PA) على مقاطع بوسوم وموقع وSEI مزروعة: لا قيمة مزروعة ولا موقع ولا بصمة الأصل الخام في أي ملف منها، وبيان كل ملف داخل القائمة البيضاء" },
  { name: "c2pa-manifest", mode: "automated", source: "ADR 0060", criterion: "مقاطع بوسوم وموقع وSEI مزروعة تمر بمساري التصدير ومعاينة المتجر ثم تُوقَّع؛ يُقرأ البيان كاملًا فلا قيمة مزروعة ولا حقل خارج القائمة البيضاء ولا بصمة الأصل، والملف الموقَّع جديد والأصل لم يُمس (شرط تفعيل MEDIA_ENABLE_C2PA)" },
  { name: "web-upload-resume", mode: "automated", source: "web gap (browser)", criterion: "رفع الويب بعد انقطاع الشبكة يستأنف من إزاحة الخادم دون إعادة من الصفر وبإعادة إرسال محدودة (إزاحات PATCH التي أرسلها المتصفح)" },
  { name: "web-sensitivity-catalog", mode: "automated", source: "web gap (browser)", criterion: "وسم الحساسية يظهر في تفاصيل المادة بالفرق عن مادة غير موسومة، والمادة الموسومة غائبة عن بحث الكتالوج بوجود ضابط يظهر بالبحث نفسه" },
  { name: "web-mobile-390", mode: "automated", source: "web gap (browser)", criterion: "صفحات الواجهة الرئيسية عند 390px في اللغتين بلا تمرير أفقي ولا إجراء خارج المنظر ولا نص مقصوص" },
  { name: "web-a11y", mode: "automated", source: "web gap (browser)", criterion: "Axe (wcag2a وwcag2aa) على الصفحات الرئيسية بعد اكتمال المحتوى بلا مخالفات serious أو critical، وسمة dir صحيحة بالعربية والإنجليزية" },
  { name: "ci-step-timings", mode: "automated", source: "CI", criterion: "مدة كل خطوة في وظائف media e2e وai e2e، تُطبع وتُرفع مع نتائج الوظيفة (معلومة لا حكم)، لتُرى الخطوة التي تستهلك الوقت قبل أن يلغيها الحد" },
  { name: "sandbox-purchase", mode: "automated", source: "commercial core", criterion: "الشراء التجريبي كاملًا على خادم حي: طلب بسعر مجمّد ومهلة، وصفحة الدفع المستضافة، وإشعار موقّع (المزوّر مرفوض والمكرر بلا أثر ثانٍ)، وقيد دفتر متوازن بحصة المنصة حسب قاعدة العمولة، وترخيص، وأحداث بمعرّفات وحدها؛ والتنزيل والاسترداد حين يقدّمهما الخادم" },
  { name: "payout-concurrent", mode: "automated", source: "commercial core", criterion: "طلبات صرف متزامنة فوق المتاح لا تُقبل إلا بقدر المتاح (القبول بالعدد المتوقع بالضبط والباقي 422 بلا صف، و«قيد الصرف» و«المتاح» يجمعان الرصيد كاملًا) ولا حساب مستحق مدين" },
  { name: "refund-after-payout", mode: "automated", source: "commercial core", criterion: "استرداد بعد صرف حصة المراسل بالقناة التجريبية: قيد واحد متوازن، وما لا يُسترد من المراسل يأتي من احتياطي الاسترداد بالوحدة، و«المصروف» لا يتغيّر، ولا حساب مستحق مدين" },
  { name: "web-buyer-checkout", mode: "automated", source: "commercial core (browser)", criterion: "المشتري يختار مادة وترخيصًا من الكتالوج، ينشئ طلبًا ويدفع في صفحة المزوّد التجريبي، فيعود إلى طلب مدفوع وترخيص جديد بشهادته، وينزّل حزمة التسليم المعدودة إن جهزت؛ والمبلغ نفسه في كل صفحة، ولا يخرج الدفع عن الأصول المسموحة" },
  { name: "web-invite-conflict", mode: "automated", source: "commercial core", criterion: "دعوة ببريد حساب قائم لا تُفرَّق عن دعوة ببريد جديد، وتظهر في طابور مدير النظام وحده، وكل حسم يلزمه رمز TOTP حاضر لا يُعاد استعماله، والمحاولات الخاطئة تصل 429" },
  { name: "session-revocation", mode: "automated", source: "SEC-01", criterion: "رمز مبطَل (جلسة أو كل الجلسات) يُرفض على الخادم وعلى مسار الرفع خلال ثوانٍ، والرفع الجاري يتوقف عند الجزء التالي" },
  { name: "field-upload-1gb", mode: "field", source: "plan stage (b)", criterion: "رفع 1 غيغابايت على شبكة ميدانية فعلية على iPhone وXiaomi وSamsung: يكتمل ببصمة خادم مطابقة وصفر بايت مفقود وبلا تدخل بشري بعد البدء" },
  { name: "notification-delivery", mode: "automated", source: "core gate", criterion: "حدث استلام ← إشعار للمستلمين بحسب القواعد خلال زمن مقيس (≤ 10 ثوانٍ)، حمولة من القائمة البيضاء فقط، و«اطّلعت» يوقف التصعيد" },
  { name: "reservation-conflict", mode: "automated", source: "core gate", criterion: "حجز مادة من مستخدمين متزامنين: واحد فقط ينجح والباقي 409 already_reserved، وحدث حجز واحد" },
  { name: "optimistic-concurrency", mode: "automated", source: "core gate", criterion: "تعديلان متزامنان بـ If-Match واحد: واحد 200 والآخر 412 دون أثر ودون فقد تحديث" },
  { name: "admin-quorum", mode: "automated", source: "core gate", criterion: "تعليق مدير نظام من الواجهة مرفوض، ومن سطر الأوامر ثنائي الأشخاص مقبول، والحارس يمنع النزول عن مديرين" },
  { name: "download-url", mode: "automated", source: "core gate", criterion: "رابط قراءة موقّع للمشتقات المتحقق منها فقط، ينتهي خلال ≤ 10 دقائق ولا يكشف شيئًا، والأصل 404" },
  { name: "transcript-draft", mode: "automated", source: "ticket 10", criterion: "أصل متحقق منه ← مسودتا التفريغ (transcript وcaptions) تُسجَّلان مشتقين بطوابع على خط زمن الأصل، النص مسودة لا تغيّر المادة، وWebVTT صالح بـRTL، وزمن التفريغ مقيس مقابل مدة المقطع، وبلا اتصال خارجي من العامل حتى للمادة الموسومة بالحساسية" },
  { name: "reporter-identity-access", mode: "automated", source: "ADR 0021", criterion: "الاسم الحقيقي للمراسل يظهر لحامل الصلاحية التي يحددها الإعداد الإداري وحده ويغيب مفتاحه لغيره، والتبديل يسري في الطلب التالي بحدث واحد مدقَّق بلا اسم، والقيمة نفسها لا تكتب حدثًا" },
  { name: "emergency-wipe", mode: "field", source: "SEC-01", criterion: "على جهاز فعلي بعد المسح الطارئ: لا شيء من المخازن الموثّقة يبقى، ويتم المسح بلا اتصال خلال ثوانٍ، ويعمل الدخول من جديد" },
  { name: "upload-contract", mode: "automated", source: "invariant: upload session contract and idempotent replay", criterion: "إنشاء جلسة الرفع يطابق مخططات العقد، ويرفض غياب بصمة العميل، وإعادة Idempotency-Key تعيد الجلسة نفسها بلا مورد ثانٍ" },
  { name: "outbox-transaction", mode: "automated", source: "invariant: transactional outbox writes", criterion: "كل كتابة مغطاة تترك حدث Outbox واحدًا في المعاملة نفسها، والتكرار لا يضيف حدثًا، وفشل إدراج الحدث يعيد كتابة المادة" },
  { name: "material-state-independence", mode: "automated", source: "invariant: independent material state tracks", criterion: "الحالات الفنية والتحريرية والحقوق مستقلة؛ كل انتقال يغيّر مساره وحده ويترك سجلًا منفصلًا" },
  { name: "sensitive-material-visibility", mode: "automated", source: "invariant: sensitive material excluded from buyer catalog", criterion: "المادة الموسومة بالحساسية تُعلَّق إدراجاتها ولا تظهر في بحث المشتري أو قراءته المباشرة، مع بقاء مادة ضابطة غير موسومة ظاهرة؛ والمادة التي لم تُحدَّد حساسيتها لا تُعرض (422 على /state، ADR 0126)" },
  { name: "stripe-webhook", mode: "automated", source: "plan row «الدفع المكرر» (الصف 12 من جدول اختبارات القبول)", criterion: "إشعار Stripe التجريبي الموقّع على خادم محلي: التوقيع السيئ 400 بلا أثر في القاعدة، وحدث livemode مرفوض، والإشعار الصحيح ترخيص واحد وقيد متوازن، وإعادته عشر مرات وبمعرّفه بجسم مختلف بلا أثر ثانٍ" },
  { name: "invite-conflict-totp", mode: "automated", source: "security follow-up #304 / contract #361 (#366)", criterion: "حسم تعارض دعوة مشترٍ برمز TOTP: الصحيح يُقبل مرة واحدة وإعادته 401، والمحاولات الخاطئة فوق الحد 429 بـRetry-After وأثناء الحد حتى الصحيح 429، والتعارض يبقى معلقًا بعد الفشل" },
  { name: "account-recovery", mode: "automated", source: "ADR 0107", criterion: "استعادة بلا بريد: رابط مدير النظام يُرى مرة (التكرار بلا رمز) ويوقف جلسات الحساب ويُكمَل مرة واحدة بكلمة مرور وTOTP جديدين، والرمز الاحتياطي يفتح طلب استعادة ويُستهلك؛ ومفتاح المرور يُسجَّل بعد إعادة التحقق ويدخل بلا كلمة مرور ولا يدخل بعد إبطاله؛ والأحداث معرّفات وأعداد، ولا رمز ولا تحدٍّ ولا معرّف اعتماد في حدث أو سجل الخادم" },
];

export const NAMES = [...CATALOG, ...EXTRA].map((t) => t.name);
export const byName = (name) => [...CATALOG, ...EXTRA].find((t) => t.name === name);
