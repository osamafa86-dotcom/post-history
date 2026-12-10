# تقرير القبول الموحّد

مولَّد آليًا من `docs/measurements/` بـ `tools/acceptance/report.mjs` (2026-12-10). لا يُعدَّل يدويًا. «pass» لا يُكتب إلا حين يكون الدليل كاملًا؛ ما دونه `partial` مع السبب في ملف النتيجة.

## صفوف جدول اختبارات القبول

الخلاصة: pass 0، partial 15، fail 1، info 0، بلا نتيجة 6 من 22.

| الاختبار | النمط | الحالة | المعيار |
| --- | --- | --- | --- |
| upload-resume | automated | ◐ partial | ملف بحدّ العقد للملف الواحد (2 GiB، ADR 0123) مع ثلاثة انقطاعات وتبديل شبكة؛ استكمال الأجز… |
| field-network-upload | field | ❌ fail | ملف 1 غيغابايت على رابط رفع بسرعة 0.5 ميغابت/ث مع فقد حزم 30% وانقطاع كل دقيقتين؛ يتقدم ال… |
| force-quit-restart | field | — لا نتيجة | على أجهزة فعلية: استئناف من آخر ما وصل بعد إغلاق التطبيق قسرًا، ونفاد البطارية، وإعادة الت… |
| concurrent-load | automated | ◐ partial | 60 رفعًا متزامنًا بملفات 2 غيغابايت؛ لا تدهور في زمن الإشعار ولا في القرص المؤقت لخادم الر… |
| invalid-file | automated | ◐ partial | رفض واضح دون تعليق النظام أو ضياع بقية ملفات الحزمة |
| proxy-accuracy | automated | ◐ partial | قص على النسخة الخفيفة يُصدَّر من الأصل بفارق لا يتجاوز 40 مللي ثانية عند 10 نقاط عشوائية ف… |
| receipt-notification | automated | ◐ partial | مهمة واحدة خلال 60 ثانية من التحقق الفني في 95% من الاختبارات، وتصعيد العاجل بعد المهلة |
| dynamic-fields | automated | ◐ partial | نشر إصدار نموذج جديد مع بقاء سجلات الإصدار السابق قابلة للقراءة، وإكمال مسودات الهاتف القد… |
| tenant-isolation | automated | ◐ partial | فشل كل محاولة من مؤسسة للوصول إلى ملفات ونتائج بحث وفواتير مؤسسة أخرى، بما يشمل الفهارس وا… |
| pii-leak | automated | ◐ partial | لا إحداثيات GPS ولا معرّفات جهاز ولا أسماء محمية في أي معاينة أو تصدير أو إشعار غير مخوّل،… |
| cut-export | automated | ◐ partial | مطابقة نقاط القص المرجعية في صيغ الاختبار، وفارق تزامن صوت لا يتجاوز 40 مللي ثانية، ومعالج… |
| duplicate-payment | automated | ◐ partial | إعادة إشعار البوابة عشر مرات وبترتيب مختلف دون تكرار ترخيص أو قيد مالي |
| refund | automated | — لا نتيجة | قيد عكسي صحيح لكل مساهم قبل الصرف وبعده، وظهوره في تقريري الإدارة والمصور |
| rights-exclusivity | automated | — لا نتيجة | منع بيع مادة محظورة أو مجهولة الحقوق أو مشتقة منها، ومنع بيع الحصرية مرتين بما يشمل الطلبا… |
| payout | automated | — لا نتيجة | وصول مبلغ حقيقي إلى مراسلين في غزة والضفة عبر قناة واحدة على الأقل خلال 7 أيام، برسوم ومتط… |
| recovery | automated | ◐ partial | استعادة قاعدة البيانات وعينة أصول من النسخة المعزولة لدى المزوّد الثاني ضمن الهدفين: فقد ل… |
| availability | automated | ◐ partial | إسقاط خادم وقاعدة بيانات ونشر أثناء الحمل؛ زمن التعافي يثبت الهدف المعلن |
| ai-eval | automated | — لا نتيجة | تقييم على مجموعة الـ 100 مادة: لا تحريف وقائعي جسيم، وتوثيق نسبة الرفض لكل مزوّد على العين… |
| performance | automated | ◐ partial | معاينة مقطع 10 دقائق بدقة 1080p ضمن الهدف المقيس في التأسيس، وبحث نصي أقل من ثانيتين في 95… |
| urgent-template-export | automated | ◐ partial | تركيب طبقات الهوية على مقطع دقيقتين بدقة 1080p في زمن أقل من مدة المقطع على خادم التصدير ا… |
| task-killers | field | — لا نتيجة | رفع 1 غيغابايت على جهازي Xiaomi وSamsung بعد قفل الشاشة 30 دقيقة يكتمل دون تدخل بعد شاشة ا… |
| timestamp-alignment | field | ◐ partial | محاذاة صوتية بين النسخة الخفيفة والأصل بإزاحة لا تتجاوز 40 مللي ثانية على عشرة ملفات هاتف … |

## اختبارات الأمن خارج جدول الخطة (SEC-01..SEC-07)

| الاختبار | القرار | النمط | الحالة | المعيار |
| --- | --- | --- | --- | --- |
| delivery-leak | ADR 0025 / ADR 0060 | automated | ◐ partial | حزمة تسليم المشتري (أصل وصوت وصور، موقَّعة C2PA) على مقاطع بوسوم وموقع وSEI مزروعة: لا قيم… |
| c2pa-manifest | ADR 0060 | automated | ◐ partial | مقاطع بوسوم وموقع وSEI مزروعة تمر بمساري التصدير ومعاينة المتجر ثم تُوقَّع؛ يُقرأ البيان ك… |
| web-upload-resume | web gap (browser) | automated | — لا نتيجة | رفع الويب بعد انقطاع الشبكة يستأنف من إزاحة الخادم دون إعادة من الصفر وبإعادة إرسال محدودة… |
| web-sensitivity-catalog | web gap (browser) | automated | — لا نتيجة | وسم الحساسية يظهر في تفاصيل المادة بالفرق عن مادة غير موسومة، والمادة الموسومة غائبة عن بح… |
| web-mobile-390 | web gap (browser) | automated | — لا نتيجة | صفحات الواجهة الرئيسية عند 390px في اللغتين بلا تمرير أفقي ولا إجراء خارج المنظر ولا نص مق… |
| web-a11y | web gap (browser) | automated | — لا نتيجة | Axe (wcag2a وwcag2aa) على الصفحات الرئيسية بعد اكتمال المحتوى بلا مخالفات serious أو criti… |
| ci-step-timings | CI | automated | — لا نتيجة | مدة كل خطوة في وظائف media e2e وai e2e، تُطبع وتُرفع مع نتائج الوظيفة (معلومة لا حكم)، لتُ… |
| sandbox-purchase | commercial core | automated | ◐ partial | الشراء التجريبي كاملًا على خادم حي: طلب بسعر مجمّد ومهلة، وصفحة الدفع المستضافة، وإشعار مو… |
| payout-concurrent | commercial core | automated | ◐ partial | طلبات صرف متزامنة فوق المتاح لا تُقبل إلا بقدر المتاح (القبول بالعدد المتوقع بالضبط والباق… |
| refund-after-payout | commercial core | automated | ◐ partial | استرداد بعد صرف حصة المراسل بالقناة التجريبية: قيد واحد متوازن، وما لا يُسترد من المراسل ي… |
| web-buyer-checkout | commercial core (browser) | automated | ◐ partial | المشتري يختار مادة وترخيصًا من الكتالوج، ينشئ طلبًا ويدفع في صفحة المزوّد التجريبي، فيعود … |
| web-invite-conflict | commercial core | automated | ◐ partial | دعوة ببريد حساب قائم لا تُفرَّق عن دعوة ببريد جديد، وتظهر في طابور مدير النظام وحده، وكل ح… |
| session-revocation | SEC-01 | automated | ◐ partial | رمز مبطَل (جلسة أو كل الجلسات) يُرفض على الخادم وعلى مسار الرفع خلال ثوانٍ، والرفع الجاري … |
| field-upload-1gb | plan stage (b) | field | — لا نتيجة | رفع 1 غيغابايت على شبكة ميدانية فعلية على iPhone وXiaomi وSamsung: يكتمل ببصمة خادم مطابقة… |
| notification-delivery | core gate | automated | ✅ pass | حدث استلام ← إشعار للمستلمين بحسب القواعد خلال زمن مقيس (≤ 10 ثوانٍ)، حمولة من القائمة الب… |
| reservation-conflict | core gate | automated | ✅ pass | حجز مادة من مستخدمين متزامنين: واحد فقط ينجح والباقي 409 already_reserved، وحدث حجز واحد |
| optimistic-concurrency | core gate | automated | ✅ pass | تعديلان متزامنان بـ If-Match واحد: واحد 200 والآخر 412 دون أثر ودون فقد تحديث |
| admin-quorum | core gate | automated | ✅ pass | تعليق مدير نظام من الواجهة مرفوض، ومن سطر الأوامر ثنائي الأشخاص مقبول، والحارس يمنع النزول… |
| download-url | core gate | automated | ✅ pass | رابط قراءة موقّع للمشتقات المتحقق منها فقط، ينتهي خلال ≤ 10 دقائق ولا يكشف شيئًا، والأصل 4… |
| transcript-draft | ticket 10 | automated | ◐ partial | أصل متحقق منه ← مسودتا التفريغ (transcript وcaptions) تُسجَّلان مشتقين بطوابع على خط زمن ا… |
| reporter-identity-access | ADR 0021 | automated | ✅ pass | الاسم الحقيقي للمراسل يظهر لحامل الصلاحية التي يحددها الإعداد الإداري وحده ويغيب مفتاحه لغ… |
| emergency-wipe | SEC-01 | field | — لا نتيجة | على جهاز فعلي بعد المسح الطارئ: لا شيء من المخازن الموثّقة يبقى، ويتم المسح بلا اتصال خلال… |
| upload-contract | invariant: upload session contract and idempotent replay | automated | — لا نتيجة | إنشاء جلسة الرفع يطابق مخططات العقد، ويرفض غياب بصمة العميل، وإعادة Idempotency-Key تعيد ا… |
| outbox-transaction | invariant: transactional outbox writes | automated | — لا نتيجة | كل كتابة مغطاة تترك حدث Outbox واحدًا في المعاملة نفسها، والتكرار لا يضيف حدثًا، وفشل إدرا… |
| material-state-independence | invariant: independent material state tracks | automated | — لا نتيجة | الحالات الفنية والتحريرية والحقوق مستقلة؛ كل انتقال يغيّر مساره وحده ويترك سجلًا منفصلًا |
| sensitive-material-visibility | invariant: sensitive material excluded from buyer catalog | automated | — لا نتيجة | المادة الموسومة بالحساسية تُعلَّق إدراجاتها ولا تظهر في بحث المشتري أو قراءته المباشرة، مع… |
| stripe-webhook | plan row «الدفع المكرر» (الصف 12 من جدول اختبارات القبول) | automated | ◐ partial | إشعار Stripe التجريبي الموقّع على خادم محلي: التوقيع السيئ 400 بلا أثر في القاعدة، وحدث li… |
| invite-conflict-totp | security follow-up #304 / contract #361 (#366) | automated | ◐ partial | حسم تعارض دعوة مشترٍ برمز TOTP: الصحيح يُقبل مرة واحدة وإعادته 401، والمحاولات الخاطئة فوق… |
| account-recovery | ADR 0107 | automated | — لا نتيجة | استعادة بلا بريد: رابط مدير النظام يُرى مرة (التكرار بلا رمز) ويوقف جلسات الحساب ويُكمَل م… |

## ثغرات معروفة مستثناة بإذن مكتوب (`tools/acceptance/waivers/`)

تُبقي النتيجة `partial` وتصير فشلًا حين يُصلح السبب (الإعفاء يسقط).

| الاختبار | الثغرة | رُفعت إلى |
| --- | --- | --- |
| session-revocation | inflight-continues: tusd PATCH after revocation | coordinator (QA PR sec01-acceptance) |

## كل النتائج (الأحدث لكل أداة/اختبار/ملف شبكة)

| الاختبار | الأداة | الشبكة | الحالة | الأرقام | التاريخ | التشغيلات | الملف |
| --- | --- | --- | --- | --- | --- | --- | --- |
| admin-quorum | acceptance | — | ✅ pass | api_admin_target_refused=true، api_self_refused=true، ordinary_user_suspended=true، cli_checked=true | 2026-10-27 | 3 | `docs/measurements/acceptance/manual-40456631078-1/2026-10-27-admin-quorum-api.json` |
| c2pa-manifest | acceptance | — | ◐ partial | checks_failed=0، signed1_bytes=3776313، signed2_bytes=229613، signed3_bytes=667384 | 2026-10-26 | 1 | `docs/measurements/acceptance/2026-10-26-c2pa-manifest-c2pa-manifest.json` |
| concurrent-load | acceptance | — | ◐ partial | concurrency=8، file_size_mb=256، notification_s_p95_load=5.18، degradation_ratio_p95=4.08 | 2026-10-19 | 8 | `docs/measurements/acceptance/2026-10-19-concurrent-load-8x256mb-6.json` |
| delivery-leak | acceptance | — | ◐ partial | checks_failed=0، case1_files=9، case2_files=9، cases=2 | 2026-10-27 | 3 | `docs/measurements/acceptance/manual-40456631078-1/2026-10-27-delivery-leak-delivery-leak.json` |
| download-url | acceptance | — | ✅ pass | link_fetched=true، expiry_waited=true، checks_failed=0 | 2026-10-27 | 3 | `docs/measurements/acceptance/manual-40456631078-1/2026-10-27-download-url-api.json` |
| duplicate-payment | acceptance | — | ◐ partial | — | 2026-10-19 | 3 | `docs/measurements/acceptance/2026-10-19-duplicate-payment-idempotency-writes-3.json` |
| dynamic-fields | acceptance | — | ◐ partial | server_cases_matching=57، conformance_cases=57، platforms_judged=none | 2026-10-19 | 3 | `docs/measurements/acceptance/2026-10-19-dynamic-fields-reference-3.json` |
| invalid-file | acceptance | — | ◐ partial | failures=0 | 2026-10-26 | 5 | `docs/measurements/acceptance/2026-10-26-invalid-file-media-e2e.json` |
| invite-conflict-totp | acceptance | — | ◐ partial | variant=totp-guard-local، retry_after_s=900، wrong_attempts_before_429=10، failures=0 | 2026-10-26 | 1 | `docs/measurements/acceptance/2026-10-26-invite-conflict-totp-totp.json` |
| notification-delivery | acceptance | — | ✅ pass | runs=20، delivered=20، limit_s=10، delivery_s_p50=0.18 | 2026-10-27 | 3 | `docs/measurements/acceptance/manual-40456631078-1/2026-10-27-notification-delivery-api.json` |
| optimistic-concurrency | acceptance | — | ✅ pass | rounds=20، oneWinner=20، loserClean=20، etagMovedOnce=20 | 2026-10-27 | 3 | `docs/measurements/acceptance/manual-40456631078-1/2026-10-27-optimistic-concurrency-api.json` |
| payout-concurrent | acceptance | — | ◐ partial | available_minor=7001، round1_accepted=3، round2_accepted=1، checks=9 | 2026-10-26 | 1 | `docs/measurements/commerce/2026-10-26-payout-concurrent-sandbox.json` |
| performance | acceptance | — | ◐ partial | list_materials_ms_p95=155، material_detail_ms_p95=93، inbox_ms_p95=99 | 2026-10-19 | 2 | `docs/measurements/acceptance/2026-10-19-performance-api-read-200m-2.json` |
| pii-leak | acceptance | — | ◐ partial | live_requests=236، live_findings=0، static_findings=0 | 2026-10-19 | 4 | `docs/measurements/acceptance/2026-10-19-pii-leak-live-3.json` |
| proxy-accuracy | acceptance | — | ◐ partial | cut_points=10، cut_matched_by_frame_index=true، cut_worst_gap_ms=0، cut_tolerance_ms=40 | 2026-10-26 | 2 | `docs/measurements/acceptance/2026-10-26-proxy-accuracy-media-e2e.json` |
| receipt-notification | acceptance | — | ◐ partial | creation_to_task_within_60s_pct=100، verification_to_receipt_s_p95=0.35، escalation_to_editor_s=3.48، escalation_to_admin_s=6.23 | 2026-10-19 | 3 | `docs/measurements/acceptance/2026-10-19-receipt-notification-chain-and-escalation-2.json` |
| recovery | acceptance | — | ◐ partial | tables_compared=20، rows_compared=44، tables_with_rows=17، tables_mismatched=0 | 2026-10-20 | 1 | `docs/measurements/acceptance/2026-10-20-recovery-pg-dump-restore.json` |
| refund-after-payout | acceptance | — | ◐ partial | reporter_share_minor=7001، reserve_minor=7001، checks=17، checks_failed=0 | 2026-10-26 | 1 | `docs/measurements/commerce/2026-10-26-refund-after-payout-sandbox.json` |
| reporter-identity-access | acceptance | — | ✅ pass | events_on_change=1 | 2026-10-27 | 3 | `docs/measurements/acceptance/manual-40456631078-1/2026-10-27-reporter-identity-access-api.json` |
| reservation-conflict | acceptance | — | ✅ pass | rounds=20، contenders=3، rounds_with_exactly_one_winner=20، state_mismatches=0 | 2026-10-27 | 3 | `docs/measurements/acceptance/manual-40456631078-1/2026-10-27-reservation-conflict-api.json` |
| sandbox-purchase | acceptance | — | ◐ partial | notification_to_paid_ms=56، ledger_debit_minor=10001، ledger_credit_minor=10001، refund_notification_retries=0 | 2026-10-26 | 3 | `docs/measurements/commerce/2026-10-26-sandbox-purchase-sandbox-3.json` |
| session-revocation | acceptance | — | ◐ partial | criterion_proposed_s=5، single_access_refused_s=0.01، single_refresh_refused_s=0.01، single_listed_after=false | 2026-10-20 | 3 | `docs/measurements/acceptance/2026-10-20-session-revocation-api-and-tusd-3.json` |
| stripe-webhook | acceptance | — | ◐ partial | variant=stripe-test-provider-local، ledger_lines=3، notification_replays=10، webhook_posts=16 | 2026-10-26 | 1 | `docs/measurements/acceptance/2026-10-26-stripe-webhook-stripe.json` |
| tenant-isolation | acceptance | — | ◐ partial | cases_executed=229، cases_failed=0، cases_unimplemented=0 | 2026-10-19 | 4 | `docs/measurements/acceptance/2026-10-19-tenant-isolation-live-3.json` |
| timestamp-alignment | acceptance | — | ◐ partial | offset_error_ms=0، truth_offset_ms=5478، confidence=0.98، threshold_ms=40 | 2026-10-26 | 1 | `docs/measurements/acceptance/2026-10-26-timestamp-alignment-media-e2e.json` |
| transcript-draft | acceptance | — | ◐ partial | clips=4، clip_s=30، ratio_p95=2.56، ratio_limit=1 | 2026-10-26 | 1 | `docs/measurements/acceptance/2026-10-26-transcript-draft-api.json` |
| upload-resume | acceptance | loopback | ◐ partial | size_bytes=67108864، interruptions=3، resent_pct=0، sha256_match=true | 2026-10-19 | 3 | `docs/measurements/acceptance/2026-10-19-upload-resume-64mb-3.json` |
| web-buyer-checkout | acceptance | default | ◐ partial | checks=14، checks_failed=0، deferred_checks=0، checkout_origin_allowed=true | 2026-10-26 | 1 | `docs/measurements/acceptance/2026-10-26-web-buyer-checkout-browser.json` |
| web-invite-conflict | acceptance | — | ◐ partial | wrong_codes_sent=4، checks=14، checks_failed=0، deferred_checks=0 | 2026-10-26 | 1 | `docs/measurements/acceptance/2026-10-26-web-invite-conflict-browser.json` |
| field-network-upload | android-app | field-switch | ◐ partial | loss_mode=none، bytes_lost_on_resume=0، upload_complete=true، checksum_match=true | 2026-10-20 | 1 | `docs/measurements/netlab/2026-10-20-android-upload-core-field-switch-100mb.json` |
| field-network-upload | android-app | field-weak | ❌ fail | loss_mode=netem، efficiency_vs_mathis=0.36، bytes_lost_on_resume=0، upload_complete=false | 2026-10-20 | 1 | `docs/measurements/netlab/2026-10-20-android-upload-core-field-weak-100mb.json` |
| field-network-upload | android-app | office | ◐ partial | loss_mode=none، bytes_lost_on_resume=0، upload_complete=true، checksum_match=true | 2026-10-20 | 1 | `docs/measurements/netlab/2026-10-20-android-upload-core-office-100mb.json` |
| asr-local-arabic | asr-bench | — | ℹ info | load_s=10.89، peak_rss_mb=2040، threads=4، msa-read__items=40 | 2026-10-20 | 10 | `docs/measurements/asr-bench/2026-10-20-fw-large-v3-turbo-vad.json` |
| lexicon-hotwords-espeak-cpu | asr-bench | — | ℹ info | items=60، name_items=40، control_items=20، lexicon_terms=86 | 2026-10-26 | 1 | `docs/measurements/asr-bench/2026-10-26-lexicon-hotwords-espeak-cpu4.json` |
| llm-drafts-qwen2-5-1-5b-q4km-cpu2 | asr-bench | — | ℹ info | items=20، title_rouge_l=0.09، summary_rouge_l=0.12، lead_title_rouge_l=0.12 | 2026-10-22 | 1 | `docs/measurements/asr-bench/2026-10-22-llm-drafts-qwen2-5-1-5b-q4km-cpu2.json` |
| llm-drafts-qwen2-5-1-5b-q4km-cpu4 | asr-bench | — | ℹ info | items=20، title_rouge_l=0.09، summary_rouge_l=0.12، lead_title_rouge_l=0.12 | 2026-10-22 | 1 | `docs/measurements/asr-bench/2026-10-22-llm-drafts-qwen2-5-1-5b-q4km-cpu4.json` |
| llm-drafts-qwen2-5-3b-q4km-cpu4 | asr-bench | — | ℹ info | items=20، title_rouge_l=0.15، summary_rouge_l=0.11، lead_title_rouge_l=0.12 | 2026-10-22 | 1 | `docs/measurements/asr-bench/2026-10-22-llm-drafts-qwen2-5-3b-q4km-cpu4.json` |
| quality-2min-480p-shake2px-cpu | asr-bench | — | ℹ info | video_s=120، frames=3600، assess_s=6.54، rtf_cpu=0.05 | 2026-10-26 | 1 | `docs/measurements/asr-bench/2026-10-26-quality-2min-480p-shake2px-cpu2.json` |
| quality-2min-480p-shake4px-cpu | asr-bench | — | ℹ info | video_s=120، frames=3600، assess_s=6.8، rtf_cpu=0.06 | 2026-10-26 | 1 | `docs/measurements/asr-bench/2026-10-26-quality-2min-480p-shake4px-cpu2.json` |
| shot-detect-2min-480p-cpu | asr-bench | — | ℹ info | video_s=120، frames=3600، detect_s=5.55، rtf_cpu=0.05 | 2026-10-21 | 2 | `docs/measurements/asr-bench/2026-10-21-shot-detect-2min-480p-random-cpu2.json` |
| transcribe-worker-2min-cpu | asr-bench | — | ℹ info | audio_s=120، load_s=3.5، decode_s=0.07، transcribe_s=55.14 | 2026-10-20 | 2 | `docs/measurements/asr-bench/2026-10-20-transcribe-worker-2min-cpu4.json` |
| transcribe-worker-voice-note-1min-cpu | asr-bench | — | ℹ info | audio_s=60، load_s=9.32، decode_s=0.04، transcribe_s=34.76 | 2026-10-26 | 1 | `docs/measurements/asr-bench/2026-10-26-transcribe-worker-voice-note-1min-cpu2.json` |
| transcribe-worker-voice-note-3min-cpu | asr-bench | — | ℹ info | audio_s=180، load_s=5.36، decode_s=0.08، transcribe_s=100.22 | 2026-10-26 | 1 | `docs/measurements/asr-bench/2026-10-26-transcribe-worker-voice-note-3min-cpu2.json` |
| — | netlab | blocking | ◐ partial | none__main__ok=true، none__main__stage=done، none__main__time_s=0.05، none__ingest__ok=true | 2026-10-19 | 1 | `docs/measurements/netlab/2026-10-19-ingest-blocking.json` |
| field-network-upload | netlab | field-switch | ◐ partial | loss_mode=none، bytes_lost_on_resume=0، upload_complete=true، checksum_match=true | 2026-10-20 | 4 | `docs/measurements/netlab/2026-10-20-tusd-field-switch-300mb-android-core-gha.json` |
| field-network-upload | netlab | field-weak | ◐ partial | loss_mode=netem، efficiency_vs_mathis=0.39، bytes_lost_on_resume=0، upload_complete=true | 2026-10-20 | 5 | `docs/measurements/netlab/2026-10-20-tusd-field-weak-20mb-ios-core-ref-gha.json` |
| field-network-upload | netlab | office | ◐ partial | loss_mode=none، bytes_lost_on_resume=0، upload_complete=true، checksum_match=true | 2026-10-20 | 4 | `docs/measurements/netlab/2026-10-20-tusd-office-100mb-android-core-gha.json` |
| — | other | — | ✅ pass | memory_limits_mb=928، memory_used_mb=246، memory_ceiling_mb=960 | 2026-10-21 | 7 | `docs/measurements/infra/2026-10-21-light-preview-upload-memory-local.json` |
| api-latency-production-scale | other | — | ✅ pass | scale=1، concurrency=10، requests_per_scenario=200، read_p95_limit_ms=2000 | 2026-10-21 | 2 | `docs/measurements/api/2026-10-21-production-scale-per-request.json` |
| availability | other | — | ◐ partial | before_local_api_kill_downtime_s=9.27، before_local_db_kill_downtime_s=9.52، before_local_deploy_downtime_s=11.99، before_ci_api_kill_downtime_s=17.86 | 2026-10-22 | 1 | `docs/measurements/infra/2026-10-22-trial-api-image-recovery.json` |
| concurrent-load | other | — | ◐ partial | — | 2026-10-26 | 1 | `docs/measurements/api/2026-10-26-concurrent-load-5x100mb-api20rps.json` |
| cut-export | other | — | ◐ partial | 30s-1080p30-vfr-offset_segments=3، 30s-1080p30-vfr-offset_marks_expected=6، 30s-1080p30-vfr-offset_marks_found=7، 30s-1080p30-vfr-offset_cut_error_ms_max=14.04 | 2026-10-21 | 1 | `docs/measurements/render-bench/2026-10-21-cut-export.json` |
| inbox-now-post-receive-concurrency | other | — | ℹ info | concurrent_uploads=40، hooks_per_upload=20، hooks_total=800، progress_rows_per_upload=9 | 2026-10-21 | 1 | `docs/measurements/api/2026-10-21-inbox-now-post-receive-concurrency.json` |
| media-browser-h264-compat | other | — | ◐ partial | minimum_frames=30، chrome_version=156.0.8078.47، chrome_sdr-1080p-vfr_progressive=true، chrome_sdr-1080p-vfr_hls_mse=true | 2026-10-21 | 1 | `docs/measurements/render-bench/2026-10-21-browser-h264.json` |
| media-download-to-disk-4k | other | — | ℹ info | download_s=3.33، download_mb_per_s=227.3، peak_rss_mb_download_process=59، probe_s=0.99 | 2026-10-19 | 1 | `docs/measurements/media/2026-10-19-download-4k.json` |
| media-export-package-4k | other | — | ℹ info | package_total_s=34.81، probe_and_hash_s=1.66، proxy_480p_s=25.39، build_package_s=7.03 | 2026-10-21 | 2 | `docs/measurements/media/2026-10-21-export-package-4k.json` |
| media-hdr-proxy-produced | other | — | ✅ pass | sdr_source_hdr=false، sdr_source_transfer=unset، sdr_proxy_s=2.06، sdr_proxy_hdr=false | 2026-10-26 | 1 | `docs/measurements/media/2026-10-26-hdr-proxy-produced.json` |
| media-ingest-2min-1080p | other | — | ◐ partial | probe_s=0.45، sha256_and_fingerprint_s=0.28، sha256_mb_per_s=862.2، proxy_480p_s=12.78 | 2026-10-19 | 1 | `docs/measurements/media/2026-10-19-ingest-2min-1080p.json` |
| media-preview-ready-10min-1080p | other | — | ℹ info | 1080p-h264_p50_s=96.63، 1080p-h264_p95_s=97.96، 1080p-h264_max_s=97.96، 1080p-h264_verified_p50_s=7.13 | 2026-10-21 | 1 | `docs/measurements/media/2026-10-21-preview-ready-10min-1080p.json` |
| media-preview-ready-1min | other | — | ✅ pass | 1080p-h264_p50_s=10.22، 1080p-h264_p95_s=10.98، 1080p-h264_max_s=10.98، 1080p-h264_verified_p50_s=0.58 | 2026-10-21 | 1 | `docs/measurements/media/2026-10-21-preview-ready-1min.json` |
| media-produced-render | other | — | ◐ partial | 1080p-h264_render_s=57.61، 1080p-h264_sign_s=0.74، 1080p-h264_render_x_realtime=0.96، 1080p-h264_source_bytes=130271039 | 2026-10-26 | 1 | `docs/measurements/media/2026-10-26-produced-render.json` |
| media-thumbnail-from-proxy | other | — | ✅ pass | 1080p-h264_proxy_s=6.16، 1080p-h264_thumbnails_from_proxy_s=0.87، 1080p-h264_thumbnails_from_original_s=3.26، 1080p-h264_poster_size=854x480 | 2026-10-26 | 1 | `docs/measurements/media/2026-10-26-thumbnail-from-proxy.json` |
| media-tonemap-choice | other | — | ✅ pass | sdr_reference_mean=127.8، sdr_reference_p95=226، hable_hlg_mean_delta_pct=-36.6، hable_hlg_p95_delta_pct=-40.7 | 2026-10-26 | 1 | `docs/measurements/media/2026-10-26-tonemap-choice.json` |
| phash-calibration | other | — | ◐ partial | sources=10، duplicate_pairs=50، different_pairs=45، duplicate_distance_max=32.67 | 2026-10-21 | 1 | `docs/measurements/render-bench/2026-10-21-phash-calibration.json` |
| preview-media-render-60s-1080p | other | — | ✅ pass | source=synthetic 60 s 1920x1080 H.264 30 fps with AAC (the media worker's measurement clip)، aspect=vertical، render_mem_limit_mib=4096، render_cpus=2 | 2026-11-03 | 1 | `docs/measurements/infra/2026-11-03-preview-media-render-60s-1080p-ci.json` |
| preview-media-render-60s-2160p | other | — | ✅ pass | source=synthetic 60 s 3840x2160 H.264 30 fps with AAC (the media worker's measurement clip)، aspect=vertical، render_mem_limit_mib=4096، render_cpus=2 | 2026-11-03 | 1 | `docs/measurements/infra/2026-11-03-preview-media-render-60s-2160p-ci.json` |
| preview-media-render-6s-720p | other | — | ✅ pass | source=synthetic 6 s 1280x720 H.264 30 fps with AAC, planted location and device tags، aspect=vertical، render_mem_limit_mib=4096، render_cpus=2 | 2026-11-03 | 1 | `docs/measurements/infra/2026-11-03-preview-media-render-6s-720p-ci.json` |
| preview-media-worker-60s-1080p | other | — | ✅ pass | resolution=1920x1080، frame_rate=30، worker_mem_limit_mib=1472، worker_cpus=1.5 | 2026-11-03 | 1 | `docs/measurements/infra/2026-11-02-preview-media-worker-1080p-ci.json` |
| preview-media-worker-60s-2160p | other | — | ✅ pass | resolution=3840x2160، frame_rate=30، worker_mem_limit_mib=1472، worker_cpus=1.5 | 2026-11-03 | 1 | `docs/measurements/infra/2026-11-02-preview-media-worker-2160p-ci.json` |
| preview-tusd-one-64mib-patch | other | — | ✅ pass | patch_bytes=67108864، tusd_part_size_bytes=5242880، tusd_mem_limit_mib=128، tusd_memory_peak_mib=58.5 | 2026-11-03 | 1 | `docs/measurements/infra/2026-11-02-preview-tusd-64mib-patch-ci.json` |
| recovery | other | — | ◐ partial | exit_code=0، base_fetch_s=1، wal_replay_s=1، restore_total_s=2 | 2026-10-26 | 4 | `docs/measurements/infra/2026-10-26-pitr-drill-local.json` |
| timestamp-alignment | other | — | ◐ partial | files=3، offset_error_ms_max=0.8، offset_error_ms_mean=0.5، confidence_min=0.98 | 2026-10-22 | 2 | `docs/measurements/render-bench/2026-10-22-timestamp-alignment-10min.json` |
| urgent-template-export | other | — | ◐ partial | clip_duration_s=126.02، remotion_overlay_render_s=31.3، remotion_composite_export_s=54.35، libass_export_s=52.14 | 2026-10-21 | 1 | `docs/measurements/render-bench/2026-10-21-urgent-template.json` |
| circulated-render | render-bench | — | ◐ partial | ffmpeg_version=8.0.1، threshold_ms=40، cases_run=7، remotion_version=4.0.537 | 2026-11-03 | 1 | `docs/measurements/render-bench/2026-11-03-circulated-render.json` |
| circulated-template-probe | render-bench | — | ℹ info | remotion_version=4.0.537، browser=chrome-headless-shell 157.0.8080.0 (Remotion download, passed with --browser-executable)، template_commit=50a1f669 (merged #466); 307a43ad for the first run، overlay_composition=Overlay-Vertical 1080x1920, default props, 8 s | 2026-11-02 | 1 | `docs/measurements/render-bench/2026-11-02-circulated-template-probe.json` |
| circulated-template-render | render-bench | — | ℹ info | remotion_version=4.0.537، node_version=22.22.0، ffmpeg_version=6.1.1، browser=Chrome Headless Shell 153.0.8010.12 (the container's pre-installed build, passed with --browser-executable) | 2026-11-02 | 1 | `docs/measurements/render-bench/2026-11-02-circulated-template.json` |
| hls-2min-1080p | render-bench | — | ✅ pass | proxy_s=7.12، hls_package_s=0.07، total_s=7.19، segments=30 | 2026-10-20 | 1 | `docs/measurements/render-bench/2026-10-20-hls-2min-1080p.json` |
| proxy-av-sync | render-bench | — | ✅ pass | threshold_ms=40، ffmpeg_version=8.0.1، cases_run=5، cases_defined=5 | 2026-10-20 | 2 | `docs/measurements/render-bench/2026-10-20-proxy-av-sync-hdr.json` |
| witness-render-probe | render-bench | — | ℹ info | remotion_version=4.0.537، browser=chrome-headless-shell 157.0.8080.0 (the pinned build, sha256 as in workers/media/Dockerfile)، composition=Witness-Overlay-Render، periodic_period_s=1.2 | 2026-11-03 | 1 | `docs/measurements/render-bench/2026-11-03-witness-render-probe.json` |
| desktop-upload-resume | web | loopback-127.0.0.1 | ◐ partial | bytes_lost=0، sha256_match=true، final_offset_bytes=1073741824، part_size_bytes=16777216 | 2026-10-21 | 1 | `docs/measurements/web/2026-10-21-desktop-upload-resume.json` |
| inbox-first-render-200-seeded | web | local-loopback-no-throttling | ℹ info | seed_material_count=200، visible_first_page_count=50، samples=5، first_render_ms_min=333.7 | 2026-10-20 | 1 | `docs/measurements/web/2026-10-20-inbox-first-render.json` |
| player-choice-preliminary | web | loopback; no throttling | ◐ partial | videojs_react_version=10.2.0، videojs_hlsjs_adapter_version=10.2.0، shaka_version=5.3.2، ffmpeg_version=6.1.1-3ubuntu5 | 2026-10-23 | 1 | `docs/measurements/web/2026-10-24-player-preliminary.json` |
| player-choice | web | loopback | ◐ partial | videojs_js_gzip_bytes=370922، videojs_css_gzip_bytes=8786، shaka_js_gzip_bytes=373098، shaka_css_gzip_bytes=7562 | 2026-10-24 | 1 | `docs/measurements/web/2026-10-24-player-choice.json` |
