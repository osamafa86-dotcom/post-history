# apps/api — الخادم الرئيسي

المالك: وكيل الخادم. `src/db/` (المخطط والترحيلات) يملكه وكيل العقود والبيانات.

## التقنية

- TypeScript + NestJS، خادم واحد بوحدات تحت `src/`: `identity`، `permissions`، `attestation`، `materials`، `uploads`، `verification`، `media`، `forms`، `tags`، `assignments`، `dashboard`، `notifications`، `push`، `push-devices`، `events`، `outbox`، `idempotency`، `commerce`، `retention`، `settings`، `places`.
- PostgreSQL: الترحيلات SQL خام عبر node-pg-migrate والوصول عبر Drizzle بأنواع مستبطَنة من المخطط (ADR 0001). Redis للطابور.
- يُبنى ضد `contracts/openapi.yaml`؛ أنواع الطلبات والاستجابات تُولَّد منه ولا تُكتب يدويًا.

## قواعد الحزمة

1. كل كتابة تمر بـ `Idempotency-Key`؛ التكرار يعيد الاستجابة الأولى نفسها. الكتابة تلتزم مع علامة مفتاحها فلا تنفَّذ مرتين (ADR 0005)، فاكتب عبر `DB` المحقون وحده (معاملة أو جملة مباشرة)، لا عبر اتصال خام من المجمّع.
2. كل تغيير حالة يكتب حدثًا في جدول Outbox **داخل المعاملة نفسها**، ومُرسل مستقل يقرأ الجدول.
3. الحالات الثلاث مستقلة؛ انتقالات كل مسار جدول صريح في الكود، وما ليس فيه يُرفض بـ 409.
4. نطاقات الأدوار تُطبَّق في طبقة الاستعلام لا في الواجهة.
5. الإشعار يبقى في صندوق الوارد حتى لو فشلت قناة الهاتف؛ التمييز بين «أُسند» و«أقرّ الاستلام».
6. لا إحداثيات دقيقة ولا أسماء مصادر محمية في أي استجابة لغير الأدوار المخوّلة، ولا في أي حمولة إشعار.
7. الأسرار من البيئة فقط؛ `.env.example` يوثّق المتغيرات بلا قيم.
8. كل دالة SQL تُستدعى من قيد أو محفّز تستدعي غيرها باسم مؤهَّل بـ `public.`، وتُعرَّف بـ `SET search_path = public, pg_temp` (لا تعتمد على مسار بحث الجلسة أو الاستعادة). كل ترحيل يضيف دالة كهذه يرافقه اختبار استعادة (`pg_restore`/إدراج) بمسار بحث فارغ.

## التشغيل

```bash
cd apps/api && npm ci
export DATABASE_URL=postgres://posthistory:<password>@localhost:5432/posthistory_test
export REDIS_URL=redis://localhost:6379   # الاختبارات تحتاج Redis أيضًا
src/db/migrate.sh up
npm run typecheck            # يولّد src/generated/api.d.ts من contracts/openapi.yaml (لا يُلتزم)
npm test                     # وحدات
npm run test:integration     # تكامل على Postgres (أسرار الاختبار تُولَّد عشوائيًا في test/integration/env.ts)
npm run contract:coverage    # بعد build: عمليات العقد غير المنفَّذة (تحذير في CI)
npm run db:pull              # بعد كل ترحيل مدمج: يعيد استبطان src/database/schema (CI يفشل إن اختلف)
# أداء بحجم سنة من الخطة (البند 18): قاعدة فارغة مُرحَّلة باسم فيه perf تُنشأ من جديد قبل كل تشغيل
PERF_DATABASE_URL=postgres://…/posthistory_perf npm run perf:production-scale   # PERF_SCALE=1، النتيجة في docs/measurements/api/
```

المتغيرات في `.env.example`. الهيكل: `identity/` (الجلسات، SEC-02؛ `principal.ts` الأدوار والنطاقات و`@Roles`)، `forms/` (الإصدارات والتحقق المشترك من الحقول الديناميكية)، `materials/` (النطاق في الاستعلام، جدول الانتقالات، الحجب، التصدير عند الطلب `export.service.ts`، المكررات `duplicates.service.ts`، نسخ قالب «مواد متداولة» و«الشاهد» `renders.service.ts` خلف `MEDIA_ENABLE_RENDERS`، ADR 0091 و0109)، `notifications/` (التوزيع من Outbox إلى صندوق الوارد، القوالب في `messages.ts`، read/ack، قواعد الإدارة `notification-rules.service.ts` و`rule-fanout.ts`)، `dashboard/` (لوحة غرفة الأخبار)، `assignments/` (إسناد المادة إلى المونتير و«مهامي»، ADR 0096: جدول الانتقالات في `assignment-store.ts`، والإقرار متبادل مع إشعار المهمة)، `tags/` (إدارة الوسوم، ADR 0098: القائمة المقترحة والاستعمال والدمج في معاملة واحدة، والقواعد في `tag-rules.ts`)، `places/` (ADR 0126: `GET /places` من `contracts/places/palestine.json` بوسم بصمته و304، و`assertGovernorate` لمحافظة المادة والمكتب ونطاق المشرف؛ «لم تُحدَّد» للحساسية أعلامٌ ثلاثة `NULL` وشرط البيع `sensitivityClear` في `commerce/listing-store.ts`)، قراءات لوحة الإدارة وهوية المنصة (ADR 0099: `identity/users-directory.controller.ts` حسابات الطاقم، و`settings/platform-settings.controller.ts`، و`commerce/finance-reports.controller.ts` مستحقات الشهر ومشتريات السنة من الدفتر والطلبات)، فجوات البناء (ADR 0104: `identity/user-roles.controller.ts` أدوار حساب الطاقم وsystem_admin خارجها، ورفض المؤسسة في `commerce/buyers.service.ts`، ووسوم المكتب `replaceTags`، ورفع النسخة المُنتَجة للمسنَد إليه والتسليم بها، وحصر `Material.files` بالدور في `material-store.ts`)، `events/` (`GET /events`)، `verification/` (SHA-256 على الخادم بتوازٍ `VERIFY_CONCURRENCY` في مجمّع خيوط `hash-pool.ts`، و`recordVerification` لعامل الوسائط)، `media/` (نقاط عامل الوسائط `/internal/media/*`، ADR 0006؛ تُتحقق بمخططات العقد)، `outbox/media-stream.ts` (طابورا `media:events` و`media:renders`)، `productions/` (المسودة الآلية، ADR 0127، خلف `PRODUCTION_DRAFTS_ENABLED`: الطلب والقائمة والقرار في `productions.service.ts`، والكنس الدوري بلا طلب `productions.worker.ts` خلف `PRODUCTION_AUTO_ENABLED` ومسودة آلية واحدة لكل أصل وقالب، وبلاغ الفهم (برمز `AI_WORKER_TOKEN` وحده، لا يمسّه العلم: يُحفظ ولا تُجمع مسودة) ونقاط media-render في `production-jobs.service.ts` يوجّه إليها `media.controller.ts`، والأدوار والشروط ولقطة العنوان في `policy.ts`؛ التجميع الحتمي في `productions/assembly/`؛ الاعتماد صف `produced` من ملف المسودة بلا انتقال تحريري، ورابط المسودة العمودية قراءة حساسة بترجمتها)، `push-devices/`، `push/` (تسليم الدفع APNs وFCM خلف `PUSH_DELIVERY_ENABLED`)، `permissions/` (المنح والسحب، وسجلها `GET /users/{id}/permissions/history` من التدقيق)، `settings/` (إعداد `reporter_legal_name_access`، ADR 0021: يحدد الصلاحية التي تكشف الاسم الحقيقي، كاش ≤ 5 ث يُبطَل عند التغيير)، `identity/account.service.ts` (الجلسات والاستعادة بقاعدة تسلسل الأدوار، وحالة الحساب `PUT /users/{id}/status`)، `identity/auth.service.ts` (الدخول وإكمال الاستعادة وتأكيد TOTP؛ الجلسة المقيّدة بعلامة `@AllowDuringCredentialReset` في `auth.guard.ts`)، `identity/credential-attempts.ts` (عدّادا فشل لكل حساب لكلمة المرور ولـ TOTP بتأخير متضاعف، وحجز خطوة TOTP المقبولة، وإعادة التحقق المشتركة قبل مفتاح المرور والرموز الاحتياطية، ADR 0117)، `identity/reset-token-delivery.ts` (تسليم رمز إعادة التعيين، قابل للحقن)، الرموز الاحتياطية ورابط إعادة التعيين من مدير النظام في `identity/account.service.ts` و`resetCredentials` في `identity/recovery-approval.ts` (ADR 0107)، `identity/passkeys.service.ts` (مفاتيح المرور بـ `@simplewebauthn/server` المثبّت، RP ID والمصادر من البيئة، والتحدي ببصمته في `identity/webauthn-challenges.ts`؛ أخطاء المكتبة لا تُرمى ولا تُسجَّل لأن رسائلها تحمل التحدي، ADR 0107)، `common/preconditions.ts` (`If-Match`/`ETag`)، `common/internal-only.ts` (`/internal/*` بالعنوان، والمصادر المقيّدة بمسارات `INTERNAL_SOURCE_PATHS`)، `attestation/` (SEC-07: تحديات، App Attest وPlay Integrity، رمز ingest ES256 ورمز الويب عبر الـBFF، وفحص البوابة `/internal/ingest/session-status`؛ جذر Apple مثبّت في `app-attest.ts`)، `uploads/uploads.service.ts`، `notifications/escalation.worker.ts`، `idempotency/`، `outbox/` (`writeOutboxEvent(tx, …)`
يقبل معاملة فقط + المُرسل)، `uploads/` (خطّافات tusd، SEC-06؛ `upload-reconciler.ts` تسوية ما ضاع post-finish له)، `cli/` (أوامر التشغيل: `approve-admin-recovery` مخرج الطوارئ، `set-admin-status` تعليق مدير وإعادة تفعيله بتأكيد شخصين، `reencrypt-fields` بعد تدوير مفتاح الحقول، `create-user` إنشاء الحسابات على المضيف الحقيقي، ADR 0030)، `common/contract.ts` (التحقق من الأجسام بمخططات العقد نفسها، ورفض محارف التحكم، ADR 0115)، `retention/retention.worker.ts` (الكنس الدوري لمفاتيح منع التكرار ورموز التحديث الميتة واسم الملف في جلسات الرفع المنتهية والإشعارات المقروءة، ADR 0116)، `common/crypto.ts` (`FieldKeyring`: الحقول المشفرة بإصدار مفتاح).
القرارات في ADR 0005.

## الاختبار

- وحدات لكل انتقال حالة، وتكامل لكل مسار API ضد Postgres حقيقي في CI.
- اختبارات القبول المستهدفة في التأسيس: «إشعار الاستلام»، «الحقول المتغيرة»، «حدود الصلاحيات».
