import { BlockList, isIP } from 'node:net';
import { availableParallelism } from 'node:os';
import { z } from 'zod';
import { FieldKeyring } from '../common/crypto';

export function parseCidr(cidr: string): { address: string; prefix: number; family: 'ipv4' | 'ipv6' } | null {
  const [address, bits] = cidr.split('/');
  const version = isIP(address ?? '');
  const prefix = Number(bits);
  if (!version || bits === undefined || !Number.isInteger(prefix) || prefix < 0 || prefix > (version === 4 ? 32 : 128)) {
    return null;
  }
  return { address: address!, prefix, family: version === 4 ? 'ipv4' : 'ipv6' };
}

/** مصدر داخلي مقيّد: عناوينه لا تصل من /internal/* إلا إلى بادئات مساراته. */
export interface InternalSource {
  cidr: string;
  prefixes: string[];
}

const INTERNAL_PREFIX = /^\/internal\/[a-z0-9-]+(\/[a-z0-9-]+)*\/$/;

export function blockListOf(cidrs: string[]): BlockList {
  const list = new BlockList();
  for (const c of cidrs) {
    const p = parseCidr(c)!;
    list.addSubnet(p.address, p.prefix, p.family);
  }
  return list;
}

// الشبكات المحلية والخاصة في IPv4 (RFC 1918 والعنوان المحلي). عنوان IPv6 للمجمّع غير مقبول: يُضبط باسم الخدمة
const PRIVATE_NETWORKS = blockListOf(['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']);

/**
 * عنوان المجمّع لا يكون مزوّدًا خارجيًا (ADR 0027): `http` إلى اسم خدمة داخلي بلا نقطة، أو إلى عنوان محلي أو خاص، وبلا مسار ولا بيانات دخول.
 */
function selfHostedCollector(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' || url.origin !== value) return false;
  const host = url.hostname;
  if (host.startsWith('[')) return false;
  return isIP(host) ? addressAllowed(PRIVATE_NETWORKS, host) : !host.includes('.');
}

const cidrList = z
  .string()
  .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
  .refine((list) => list.every((c) => parseCidr(c) !== null), 'must be a comma-separated list of CIDRs');

// كل الإعداد من البيئة؛ لا قيم أسرار افتراضية هنا. القائمة موثقة في apps/api/.env.example.
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // عناوين الوكلاء العكسيين الموثوقين (نطاقات Cloudflare) مفصولة بفواصل؛ فارغ = لا يُوثق بـ X-Forwarded-For
  TRUSTED_PROXY_CIDRS: cidrList.prefault(''),
  // من يصل إلى /internal/* (خطّافات tusd) بعنوان المقبس نفسه لا بـ X-Forwarded-For؛ الافتراضي الحلقة المحلية فقط
  INTERNAL_ALLOWED_CIDRS: cidrList.prefault('127.0.0.1/32,::1/128'),
  // عنوان الـBFF (apps/web) الثابت، عنوان واحد لكل مدخل (/32 أو /128): منه وحده تُقبل ترويسة X-Client-Address
  // لحدود معدل الدخول والاستعادة؛ فارغ = لا تُقبل من أحد
  // مصادر /internal/* المقيّدة بمسارات صريحة: `CIDR=/internal/a/|/internal/b/` مفصولة بـ `;`. العنوان المطابق لمدخل
  // هنا يصل إلى بادئاته وحدها (ولو كان أيضًا في INTERNAL_ALLOWED_CIDRS)، وما سواها منه 403. بوابة ingest تُدرج هنا
  // بـ /internal/ingest/ فقط. فارغ = لا تقييد إضافي
  INTERNAL_SOURCE_PATHS: z
    .string()
    .transform((v) =>
      v
        .split(';')
        .map((e) => e.trim())
        .filter(Boolean)
        .map((e): InternalSource | null => {
          const [cidr, paths, ...rest] = e.split('=').map((x) => x.trim());
          const prefixes = (paths ?? '').split('|').map((x) => x.trim()).filter(Boolean);
          if (rest.length || !cidr || parseCidr(cidr) === null || !prefixes.length || !prefixes.every((x) => INTERNAL_PREFIX.test(x))) return null;
          return { cidr, prefixes };
        }),
    )
    .refine((list) => list.every((x) => x !== null), 'must be `CIDR=/internal/<path>/[|/internal/<path>/]` entries separated by `;`')
    .transform((list) => list as InternalSource[])
    .prefault(''),
  BFF_SOURCE_ADDRESSES: cidrList
    .refine((list) => list.every((c) => /\/(32|128)$/.test(c)), 'each entry must be a single address (/32 or /128)')
    .prefault(''),

  DATABASE_URL: z.string().min(1),
  // Redis مشترك بين نسخ الخادم (حد المعدل الآن، الطوابير لاحقًا). مطلوب في الإنتاج؛ غيابه خارجه = حدود في الذاكرة
  REDIS_URL: z.string().min(1).optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).default(10),
  // مهلة الاستعلام الواحد ومهلة المعاملة المفتوحة بلا استعلام، بالمللي ثانية، تُضبطان على كل اتصال في المجمّع (ADR 0028).
  // 0 = لا مهلة من الخادم (تبقى قيمة القاعدة). ما يتجاوزهما يُلغى ويرد الطلب 503
  DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).default(30_000),
  DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: z.coerce.number().int().min(0).default(60_000),

  JWT_SECRET: z.string().min(32),
  // SEC-02: رمز الوصول لا يتجاوز 15 دقيقة
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(3600).default(30 * 24 * 3600),
  // مفتاح التشفير على مستوى الحقل (AES-256-GCM)، 32 بايت بترميز base64
  FIELD_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
  // رقم إصدار المفتاح الحالي (1–255) يُكتب بايتًا أول في كل حقل مشفر. التدوير: المفتاح القديم ورقمه إلى *_PREVIOUS
  // (يُقرأ به فقط)، ومفتاح جديد برقم جديد هنا (يُكتب به)
  FIELD_ENCRYPTION_KEY_VERSION: z.coerce.number().int().min(1).max(255).default(1),
  FIELD_ENCRYPTION_KEY_PREVIOUS: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded')
    .optional(),
  FIELD_ENCRYPTION_KEY_PREVIOUS_VERSION: z.coerce.number().int().min(1).max(255).optional(),

  // محاولات الدخول لكل بريد ولكل عنوان IP (عنوان واحد قد يجمع مكتبًا كاملًا خلف NAT)
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
  // إدارة الطاقم من الواجهة (ADR 0122): حسابات ومكاتب ينشئها مدير نظام واحد في نافذة حد المعدل
  STAFF_CREATE_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(30),
  LOGIN_RATE_LIMIT_IP_MAX: z.coerce.number().int().min(1).default(100),
  LOGIN_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).default(900),
  // عدّادا فشل لكل حساب مستقلان عن العنوان، لكلمة المرور ولرمز TOTP (ADR 0117): محاولات مجانية ثم تأخير يتضاعف من الأساس حتى
  // السقف، ويُنسى العدّاد بعد مدة بلا فشل. البريد غير الموجود يُعدّ كالموجود.
  LOGIN_BACKOFF_FREE_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(5),
  LOGIN_BACKOFF_BASE_SECONDS: z.coerce.number().int().min(1).max(3600).default(1),
  LOGIN_BACKOFF_MAX_SECONDS: z.coerce.number().int().min(1).max(24 * 3600).default(900),
  LOGIN_BACKOFF_RESET_SECONDS: z.coerce.number().int().min(60).max(30 * 24 * 3600).default(24 * 3600),

  // طلب استعادة الحساب ينتظر اعتماد المشرف هذه المدة ثم ينتهي
  RECOVERY_REQUEST_TTL_SECONDS: z.coerce.number().int().min(300).default(24 * 3600),
  // رمز إعادة التعيين الصادر عند الاعتماد (v0.1): صالح هذه المدة لإكمال الاستعادة، ومهلة تحديث الجلسة المقيّدة بعدها؛
  // القاعدة تفرض ألا تتجاوز 24 ساعة من الاعتماد
  RECOVERY_RESET_TOKEN_TTL_SECONDS: z.coerce.number().int().min(300).max(24 * 3600).default(12 * 3600),
  // رابط إعادة التعيين الذي يصدره مدير النظام (ADR 0107): قصير العمر، ساعة افتراضيًا، والقاعدة تفرض 24 ساعة على الأكثر
  PASSWORD_RESET_LINK_TTL_SECONDS: z.coerce.number().int().min(300).max(24 * 3600).default(3600),
  // مفاتيح المرور (ADR 0107): نطاق الطرف المعتمد (RP ID) ومصادر الويب المسموحة (مفصولة بفاصلة) من البيئة، لا نطاق مكتوبًا في
  // الشفرة. RP ID غير مضبوط = مفاتيح المرور معطّلة (404).
  WEBAUTHN_RP_ID: z
    .string()
    .regex(/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/, 'a lower-case host name')
    .optional(),
  WEBAUTHN_RP_NAME: z.string().min(1).max(64).default('PostHistory'),
  WEBAUTHN_ORIGINS: z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
    .prefault(''),
  PASSKEY_CHALLENGE_TTL_SECONDS: z.coerce.number().int().min(60).max(600).default(300),
  // تحديات مفاتيح المرور لكل حساب (التسجيل) في نافذة LOGIN_RATE_LIMIT_WINDOW_SECONDS
  PASSKEY_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(30),
  // مخرج الطوارئ (أمر CLI لاعتماد استعادة مدير النظام): بصمة SHA-256 (hex) لرمز التشغيل المحفوظ في الخزنة؛ الرمز نفسه لا
  // يوضع في البيئة. غير مضبوط = طريق الخزنة معطّل ويبقى طريق مديرَين
  BREAK_GLASS_TOKEN_SHA256: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'must be a hex SHA-256 digest')
    .optional(),

  // SEC-06: الرمز في مسار عنوان الخطّاف
  TUSD_HOOK_SECRET: z.string().min(32).max(128),
  // تدوير بلا انقطاع: الرمز السابق يُقبل حتى TUSD_HOOK_SECRET_PREVIOUS_UNTIL (وقت ISO 8601) ثم يُرفض وحده دون إعادة تشغيل
  TUSD_HOOK_SECRET_PREVIOUS: z.string().min(32).max(128).optional(),
  TUSD_HOOK_SECRET_PREVIOUS_UNTIL: z.string().datetime({ offset: true }).optional(),
  TUSD_OBJECT_PREFIX: z.string().default(''),
  // true حين يرسل tusd حدث post-create (-hooks-enabled-events): الجلسة تبقى created حتى ينجح إنشاء الرفع فعلًا
  TUSD_POST_CREATE_HOOK: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // مع post-create: مدة حجز الجلسة بعد قبول pre-create؛ يُرفض أي pre-create آخر قبل انقضائها أو قبل post-create
  TUSD_PRE_CREATE_RESERVATION_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  // ما يُعاد للعميل عند إنشاء جلسة رفع: نقطة tus العامة، وحجم الجزء الثابت (R2 يشترط تساويه، ≥ 5 MiB)
  TUS_PUBLIC_ENDPOINT: z.string().url().default('http://localhost:8080/files/'),
  TUSD_PART_SIZE_BYTES: z.coerce.number().int().min(5 * 1024 * 1024).default(16 * 1024 * 1024),
  // عمر الجلسة من إنشائها، وهو مهلة خمولها: كل تقدّم في الرفع (post-receive) يمدّ expires_at إليها من لحظته، حتى السقف أدناه
  UPLOAD_SESSION_TTL_SECONDS: z.coerce.number().int().min(60).default(24 * 3600),
  // السقف الصلب لعمر الجلسة من إنشائها مهما تقدّم الرفع (افتراضي 7 أيام؛ ملحق 2026-12-10 على ADR 0005). لا يقل عن عمرها
  UPLOAD_SESSION_MAX_LIFETIME_SECONDS: z.coerce.number().int().min(60).default(7 * 24 * 3600),
  // عمر رمز الرفع مستقلًا عن الجلسة (عقد v0.1): يلزم لبدء الرفع فقط (pre-create) لا لاستئنافه، ولا يتجاوز عمر الجلسة.
  // إعادة POST /uploads بالمفتاح نفسه تصدر رمزًا جديدًا بالعمر نفسه ما دامت الجلسة created
  UPLOAD_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).default(3600),
  // مسار الرفع (بند القرارات 3، يُحسم بعد النموذج الأولي): tusd، أو direct حيث يعلن العميل الاكتمال بنفسه
  UPLOAD_PATH: z.enum(['tusd', 'direct']).default('tusd'),
  // نسب المادة في الكتالوج (v0.3، CatalogItem.credit): اسم الشبكة كما يراه المشتري
  CATALOG_CREDIT: z.string().min(1).max(200).default('Palestine Post'),
  // حد حجم الملف الواحد في POST /uploads (بايت)، ولا يتجاوز سقف العقد 2 GiB (ADR 0023). إلزامي في الإنتاج والتجربة (ADR 0115)، ويُضبط
  // مع -max-size في tusd (#235). غيابه محليًا = سقف العقد وحده
  UPLOAD_MAX_BYTES: z.coerce.number().int().min(1).max(2 * 1024 ** 3).optional(),
  // حصة كل مستخدم من جلسات الرفع المفتوحة (created وin_progress غير المنتهية) ومن بايتاتها المنتظرة (ADR 0115). الافتراضي يتسع لأكبر
  // دفعة يرسلها تطبيق المراسل (20 ملفًا بأصل ونسخة خفيفة لكلٍّ، كل أصل ≤ 2 GiB)؛ تجاوزها 429 حتى يكتمل رفع أو يُلغى أو ينتهي
  UPLOAD_MAX_OPEN_SESSIONS_PER_USER: z.coerce.number().int().min(1).max(10_000).default(60),
  UPLOAD_MAX_PENDING_BYTES_PER_USER: z.coerce.number().int().min(1).default(40 * 1024 ** 3),
  // true (افتراضيًا مع عقد v0.1، ADR 0012: «على كل عميل إرسالها»): إنشاء جلسة رفع بلا client_sha256 يُرفض (422)
  UPLOAD_REQUIRE_CLIENT_SHA256: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  // مكنسة تسوية جلسات in_progress التي ضاع post-finish لها: تُفحص في التخزين بعد هذه المدة بلا تغيير
  UPLOAD_RECONCILE_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  UPLOAD_RECONCILE_INTERVAL_MS: z.coerce.number().int().min(1000).default(60_000),
  UPLOAD_RECONCILE_STALE_SECONDS: z.coerce.number().int().min(30).default(300),
  UPLOAD_RECONCILE_BATCH: z.coerce.number().int().min(1).max(500).default(50),
  // كائن جلسة فشلت بسبب storage_error لا يُحذف قبل هذه المهلة من فشلها (افتراضي 7 أيام): السبب لا يدل على ملف غير صالح ولا متروك،
  // فيبقى ما يُستعاد منه. غيره (aborted وexpired وchecksum_mismatch وinvalid_file) يُحذف بعد مهلة الركود (ملحق 2026-12-10 على ADR 0006)
  UPLOAD_STORAGE_ERROR_GRACE_SECONDS: z.coerce.number().int().min(0).default(7 * 24 * 3600),
  S3_BUCKET_UPLOADS: z.string().min(1),
  // حاوية المشتقات (derived/<material_id>/<file_id>/…) التي يكتب فيها عامل الوسائط؛ غير حاوية الرفع (ADR 0006)
  S3_BUCKET_MEDIA: z.string().min(1).default('media'),
  // التخزين الذي يقرأ منه التحقق داخل الخادم (MinIO محليًا، R2 في الإنتاج)
  S3_ENDPOINT: z.string().optional(),
  // نقطة التخزين كما يصلها العميل لروابط التنزيل الموقّعة (المضيف جزء من التوقيع)؛ غير مضبوطة = S3_ENDPOINT
  S3_PUBLIC_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().default('auto'),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  // in_process: يتحقق الخادم من الملفات المكتملة بنفسه؛ external: عامل الوسائط يفعل ذلك والخادم لا يقرأ التخزين
  UPLOAD_VERIFIER: z.enum(['in_process', 'external']).default('in_process'),
  VERIFY_POLL_INTERVAL_MS: z.coerce.number().int().min(100).default(2000),
  // UPLOAD_VERIFIER=external: أحداث الاستلام تُنشر إلى Redis Stream `media:events` بطول أقصى تقريبي (ADR 0006)
  MEDIA_STREAM_MAXLEN: z.coerce.number().int().min(1000).default(100_000),
  // نسخ قالب «مواد متداولة» (ADR 0091): مطفأ = نقطتا /materials/{id}/renders 404. يجوز في المعاينة والتجربة الميدانية
  // للتقييم ويبقى مطفأ في الإنتاج (قرار المالك 2026-11-02، البند 8)
  MEDIA_ENABLE_RENDERS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // حدّ مدة الأصل للنسخة بالمللي ثانية؛ مؤقت يثبّته القياس (ADR 0091 البند 7)، ويُعاد في details.max_source_duration_ms
  MEDIA_RENDER_MAX_SOURCE_MS: z.coerce.number().int().min(1000).default(300_000),
  // المسودة الآلية (ADR 0127): مطفأة = نقاط /materials/{id}/production-drafts ونقاط العامل الخاصة بها 404. تجوز في المعاينة والتجربة
  // الميدانية وتبقى مطفأة في الإنتاج حتى يُعاد قرار ترخيص Remotion (ADR 0091 البند 8)
  PRODUCTION_DRAFTS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // الكنس الدوري الذي يُنتج المسودة بلا طلب لكل أصل فُهم ومادته مقبولة أو عاجلة؛ يلزمه PRODUCTION_DRAFTS_ENABLED
  PRODUCTION_AUTO_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // قوالب المسودة الآلية، مفصولة بفاصلة؛ مسودة لكل قالب لكل أصل
  PRODUCTION_AUTO_TEMPLATES: z
    .string()
    .default('news_report,vertical_story')
    .transform((v) => [...new Set(v.split(',').map((s) => s.trim()).filter(Boolean))])
    .refine((list) => list.length > 0 && list.every((t) => t === 'news_report' || t === 'vertical_story'), 'must be news_report and/or vertical_story')
    .transform((list) => list as Array<'news_report' | 'vertical_story'>),
  PRODUCTION_AUTO_INTERVAL_S: z.coerce.number().int().min(5).max(3600).default(15),
  // حدّ مدة الأصل للمسودة (آلية أو عند الطلب) بالمللي ثانية
  PRODUCTION_MAX_SOURCE_MS: z.coerce.number().int().min(1000).default(1_800_000),
  // رمز عامل الوسائط لنقاط /internal/media/* (ترويسة Bearer)، منفصل عن TUSD_HOOK_SECRET؛ غير مضبوط = النقاط 404
  MEDIA_WORKER_TOKEN: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32,256}$/, 'must be 32-256 characters of [A-Za-z0-9_-]')
    .optional(),
  // رمز بوابة ingest على GET /internal/ingest/session-status (ترويسة Bearer) دفاعًا ثانيًا فوق INTERNAL_ALLOWED_CIDRS؛
  // مضبوط = الفحص بلا رمز مطابق 403
  INGEST_GATE_TOKEN: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32,256}$/, 'must be 32-256 characters of [A-Za-z0-9_-]')
    .optional(),
  // حساب القبول الوحيد الذي تُقبل جلساته برمز موقَّع بمفتاح فئة qa (key_class=qa على فحص البوابة)؛ فارغ = رفض دائم
  ACCEPTANCE_UPLOADER_USER_ID: z
    .string()
    .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be a user id (uuid)')
    .optional(),
  // لقطة لوحة غرفة الأخبار لكل مستخدم ونطاقه (قرار المنسّق على #187): تُعاد ≤ هذه المدة ثم تُحسب من جديد؛ 0 = بلا لقطة
  DASHBOARD_SNAPSHOT_MS: z.coerce.number().int().min(0).max(5000).default(5000),
  // رمز عامل الذكاء الاصطناعي المحلي: يُقبل على POST /internal/media/files/{id}/derivatives لأنواعه وحدها (transcript وcaptions
  // وshot_list وshots) وعلى POST /internal/media/files/{id}/understanding (ولا شيء غيرهما)، منفصل عن MEDIA_WORKER_TOKEN؛ غير مضبوط =
  // العامل لا يصل
  AI_WORKER_TOKEN: z
    .string()
    .regex(/^[A-Za-z0-9_-]{32,256}$/, 'must be 32-256 characters of [A-Za-z0-9_-]')
    .optional(),
  // عدد الملفات التي تُحسب بصماتها معًا؛ كل واحد يشغل اتصالًا من المجمع طوال قراءته، فيبقى أقل من DATABASE_POOL_MAX
  VERIFY_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
  // خيوط حساب SHA-256 (worker_threads)؛ افتراضيًا عدد الأنوية ناقص واحد يبقى لخيط الحدث
  VERIFY_HASH_THREADS: z.coerce
    .number()
    .int()
    .min(1)
    .max(64)
    .default(Math.max(1, availableParallelism() - 1)),

  // حجز الإنتاج يُحرَّر تلقائيًا بعد هذا الخمول (15 دقيقة افتراضيًا)
  RESERVATION_IDLE_SECONDS: z.coerce.number().int().min(60).default(900),
  RESERVATION_SWEEP_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  // الكنس الدوري لما انتهت حاجته التقنية (ADR 0116): مفاتيح منع التكرار المنتهية، ورموز التحديث الميتة بعد مدة، واسم الملف على
  // الجهاز في جلسة الرفع المنتهية، والإشعارات المقروءة القديمة. الافتراضات محافظة؛ الاحتفاظ التجاري بالمواد وبيانات المشترين قرار المالك
  RETENTION_SWEEP_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  RETENTION_SWEEP_INTERVAL_MS: z.coerce.number().int().min(60_000).default(3_600_000),
  RETENTION_SWEEP_BATCH: z.coerce.number().int().min(1).max(100_000).default(5000),
  RETENTION_REFRESH_TOKEN_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  RETENTION_UPLOAD_FILENAME_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  RETENTION_READ_NOTIFICATION_DAYS: z.coerce.number().int().min(7).max(3650).default(180),

  // لغة عناوين الإشعارات المخزنة (القوالب بالعربية والإنجليزية في notifications/messages.ts)
  NOTIFICATION_LOCALE: z.enum(['ar', 'en']).default('ar'),

  // مهلة الإقرار قبل تصعيد مهمة لم يُقرّ استلامها (ثوانٍ) لكل أولوية، ثم المهلة نفسها لكل مستوى تالٍ
  ESCALATION_URGENT_SECONDS: z.coerce.number().int().min(1).default(600),
  ESCALATION_IMPORTANT_SECONDS: z.coerce.number().int().min(1).default(3600),
  ESCALATION_POLL_INTERVAL_MS: z.coerce.number().int().min(100).default(15000),

  // SEC-07 (ADR 0011): شهادة الجهاز ونطاق ingest. off = المسارات الثلاثة 404 ولا جلسة تطلب ingest؛ test = تحقق App
  // Attest الحقيقي بجذر اختبار من APP_ATTEST_TEST_ROOT_PEM وحكم Play Integrity غير موقّع (للاختبار والتطوير فقط)؛
  // production = جذر Apple المثبّت في الكود وواجهة Google.
  ATTESTATION_MODE: z.enum(['off', 'test', 'production']).default('off'),
  // App Attest: معرّف التطبيق <TeamID>.<BundleID>، وrpIdHash = SHA-256 له
  APP_ATTEST_APP_ID: z.string().regex(/^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/, 'must be <TeamID>.<BundleID>').optional(),
  // مفاتيح البيئة التطويرية (aaguid appattestdevelop)؛ ممنوعة في الإنتاج
  APP_ATTEST_ALLOW_DEVELOPMENT: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // ATTESTATION_MODE=test: جذر الاختبار (PEM بترميز base64) بدل جذر Apple
  APP_ATTEST_TEST_ROOT_PEM: z.string().optional(),
  // Play Integrity: اسم الحزمة، وبصمات شهادة التوقيع (base64url بلا حشو كما يعيدها Google) مفصولة بفواصل
  PLAY_INTEGRITY_PACKAGE_NAME: z.string().regex(/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/).optional(),
  PLAY_INTEGRITY_CERT_SHA256: z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
    .prefault(''),
  // حساب خدمة Google (JSON بترميز base64) لواجهة decodeIntegrityToken؛ سر من SOPS، لا يُسجَّل
  PLAY_INTEGRITY_SERVICE_ACCOUNT: z.string().optional(),
  // حد طلبات التحدي ورموز ingest لكل مستخدم في نافذة LOGIN_RATE_LIMIT_WINDOW_SECONDS
  ATTESTATION_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(60),
  // مفتاح توقيع رموز ingest: ES256 خاص (PKCS#8 DER بترميز base64) من SOPS؛ البوابة تحمل العام وحده. التدوير: يُضاف العام
  // الجديد إلى البوابة أولًا، ثم يتبدّل هذا المفتاح ومعرّفه (kid)، ثم يُزال العام القديم بعد عمر الرمز.
  INGEST_TOKEN_SIGNING_KEY: z.string().optional(),
  INGEST_TOKEN_KEY_ID: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
  // عمر رمز ingest؛ البوابة ترفض ما فوق 900 ث
  INGEST_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(600),
  // نقطة tus على نطاق ingest؛ مضبوطة مع INGEST_REQUIRED=true تُعلن لكل جلسة رفع جديدة بدل TUS_PUBLIC_ENDPOINT
  INGEST_TUS_ENDPOINT: z.string().url().optional(),
  INGEST_REQUIRED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // تسليم الإشعارات بالدفع إلى الأجهزة المسجّلة (/push-devices). معطّل افتراضيًا؛ الإشعار يبقى في صندوق الوارد دائمًا
  PUSH_DELIVERY_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  PUSH_POLL_INTERVAL_MS: z.coerce.number().int().min(100).default(2000),
  PUSH_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(6),
  // APNs: مفتاح المزوّد .p8 (PEM بترميز base64، سر من SOPS) ومعرّفاه، والموضوع (Bundle ID)، والبيئة
  APNS_TEAM_ID: z.string().regex(/^[A-Z0-9]{10}$/).optional(),
  APNS_KEY_ID: z.string().regex(/^[A-Z0-9]{10}$/).optional(),
  APNS_PRIVATE_KEY: z.string().optional(),
  APNS_TOPIC: z.string().optional(),
  APNS_ENVIRONMENT: z.enum(['production', 'sandbox']).default('production'),
  // FCM HTTP v1: معرّف المشروع وحساب الخدمة (JSON بترميز base64، سر من SOPS)
  FCM_PROJECT_ID: z.string().optional(),
  FCM_SERVICE_ACCOUNT: z.string().optional(),

  // مزوّد الدفع (ADR 0032): none = لا شراء؛ sandbox = المزوّد التجريبي الداخلي، خارج الإنتاج وحده. لا مال حقيقي.
  PAYMENT_PROVIDER: z.enum(['none', 'sandbox', 'stripe']).default('none'),
  // Stripe في وضع الاختبار وحده: المفتاح sk_test_ (مفتاح حي يُرفض عند الإقلاع)، وسر الويبهوك whsec_، من البيئة وحدها
  STRIPE_TEST_SECRET_KEY: z.string().regex(/^sk_test_[A-Za-z0-9]{10,255}$/, 'a Stripe test-mode secret key (sk_test_…)').optional(),
  STRIPE_WEBHOOK_SECRET: z.string().regex(/^whsec_[A-Za-z0-9]{10,255}$/, 'a Stripe webhook signing secret (whsec_…)').optional(),
  // أصل واجهة Stripe؛ يُغيَّر لـ stripe-mock محليًا
  STRIPE_API_BASE: z.string().url().default('https://api.stripe.com'),
  // مرحلة النشر: trial = التجربة الميدانية؛ production = التشغيل الفعلي. المزوّد التجريبي في الإنتاج للتجربة وحدها بعلمين
  DEPLOY_STAGE: z.enum(['local', 'trial', 'production']).optional(),
  PAYMENT_SANDBOX_ALLOWED: z.enum(['0', '1']).default('0'),
  // سر توقيع إشعارات المزوّد التجريبي (HMAC-SHA256)، من البيئة وحدها
  SANDBOX_WEBHOOK_SECRET: z.string().min(32).max(128).optional(),
  // الأصل العام الذي تُبنى عليه روابط صفحة الدفع التجريبية
  SANDBOX_CHECKOUT_BASE_URL: z.string().url().default('http://localhost:3000'),
  // عمولة المنصة من صافي كل بند، بأجزاء من عشرة آلاف، إلى أن تُبنى قواعد العمولة (ADR 0025 الجزء 6)؛ تُجمَّد في قيد البيعة
  PLATFORM_COMMISSION_BASIS_POINTS: z.coerce.number().int().min(0).max(10000).default(3000),
  // الأرباح والصرف التجريبي (ADR 0033): تحرير المستحق بعد فترة الاسترداد، وعامل القناة التجريبية، وسياسة احتياطية حين لا
  // صف سياسة لعملة (الصفوف من POST /payout-policies تحكم متى وُجدت)
  PAYOUT_RELEASE_AFTER_DAYS: z.coerce.number().int().min(0).max(365).default(14),
  PAYOUT_WORKER_INTERVAL_MS: z.coerce.number().int().min(100).default(60_000),
  PAYOUT_DEFAULT_MINIMUM_MINOR: z.coerce.number().int().min(1).default(5_000),
  PAYOUT_DEFAULT_DUAL_APPROVAL_ABOVE_MINOR: z.coerce.number().int().min(0).default(100_000),
  PAYOUT_DEFAULT_RESERVE_BPS: z.coerce.number().int().min(0).max(5000).default(0),
  // صفحة الويب التي تعود إليها صفحة الدفع بعد النتيجة، قالبًا بـ {order_id} (إلزامي) و{locale} (لغة المشتري من
  // CheckoutRequest، قائمة مغلقة): https://<الويب>/{locale}/store/orders/{order_id}?returned=1. من الإعداد وحده لا من
  // الطلب، فلا تحويل مفتوح؛ https إلا لـ localhost. بلا قيمة لا عودة.
  SANDBOX_RETURN_URL: z
    .string()
    .url()
    .refine((v) => {
      const u = new URL(v);
      return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname));
    }, 'must be https (or http on localhost)')
    .refine((v) => v.includes('{order_id}'), 'must carry {order_id}')
    .optional(),
  // رابط تنزيل حزمة الترخيص: عمره بالثواني (العقد ≤ 24 ساعة؛ دقائق فعليًا) وعدد المنح لكل ترخيص
  LICENSE_DOWNLOAD_URL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(600),
  LICENSE_DOWNLOAD_LIMIT: z.coerce.number().int().min(1).max(100).default(5),
  // صفحة التحقق العامة من الترخيص (#406): طلبات كل عنوان في نافذة LOGIN_RATE_LIMIT_WINDOW_SECONDS، ثم 429
  LICENSE_VERIFY_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(30),

  OUTBOX_DISPATCHER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(50).default(1000),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
  // حدث يفشل نشره هذا العدد من المرات يُعلَّم ميتًا ويخرج من الطابور (ADR 0005). بالتراجع القائم (حتى 300 ث) العشرون نحو ساعة من الفشل المتصل
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(20),

  // عنوان مجمّع المقاييس المستضاف ذاتيًا (ADR 0027). غيابه = لا مقاييس تخرج من الخادم
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().refine(selfHostedCollector).optional(),
});

export type AppConfig = z.infer<typeof validated>;
// الإنتاج يتطلب Redis وبيانات التخزين للتحقق داخل الخادم؛ خارج الإنتاج يعمل الخادم بدونهما مع تحذير عند البدء
// (التشغيل المحلي وتشغيل القبول الحي لا يحتاجان Redis ولا MinIO).
export function storageConfigured(c: { S3_ENDPOINT?: string; S3_ACCESS_KEY?: string; S3_SECRET_KEY?: string }): boolean {
  return Boolean(c.S3_ENDPOINT && c.S3_ACCESS_KEY && c.S3_SECRET_KEY);
}

/**
 * مصادر WebAuthn (ADR 0107): كل مصدر `https://<مضيف>[:منفذ]` بلا مسار، ومضيفه RP ID نفسه أو نطاق تحته (قاعدة WebAuthn)؛ و`http`
 * لـ localhost وحده خارج الإنتاج. RP ID يلزمه مصدر واحد على الأقل، والمصادر بلا RP ID لا معنى لها.
 */
export function webauthnIssues(c: { NODE_ENV: string; WEBAUTHN_RP_ID?: string; WEBAUTHN_ORIGINS: string[] }): Array<{ path: string[]; message: string }> {
  const issues: Array<{ path: string[]; message: string }> = [];
  if (!c.WEBAUTHN_RP_ID) {
    if (c.WEBAUTHN_ORIGINS.length) issues.push({ path: ['WEBAUTHN_RP_ID'], message: 'required with WEBAUTHN_ORIGINS' });
    return issues;
  }
  if (!c.WEBAUTHN_ORIGINS.length) issues.push({ path: ['WEBAUTHN_ORIGINS'], message: 'required with WEBAUTHN_RP_ID' });
  for (const origin of c.WEBAUTHN_ORIGINS) {
    let url: URL | null = null;
    try {
      url = new URL(origin);
    } catch {
      url = null;
    }
    const host = url?.hostname ?? '';
    const local = host === 'localhost' && c.NODE_ENV !== 'production';
    const ok =
      url !== null &&
      url.origin === origin &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && local)) &&
      (host === c.WEBAUTHN_RP_ID || host.endsWith(`.${c.WEBAUTHN_RP_ID}`));
    if (!ok) issues.push({ path: ['WEBAUTHN_ORIGINS'], message: 'each origin is https://<host under WEBAUTHN_RP_ID> without a path' });
  }
  return issues;
}

const validated = schema.superRefine((c, ctx) => {
  if (c.UPLOAD_SESSION_MAX_LIFETIME_SECONDS < c.UPLOAD_SESSION_TTL_SECONDS) {
    ctx.addIssue({ code: 'custom', path: ['UPLOAD_SESSION_MAX_LIFETIME_SECONDS'], message: 'must be at least UPLOAD_SESSION_TTL_SECONDS' });
  }
  if (Boolean(c.TUSD_HOOK_SECRET_PREVIOUS) !== Boolean(c.TUSD_HOOK_SECRET_PREVIOUS_UNTIL)) {
    ctx.addIssue({ code: 'custom', path: ['TUSD_HOOK_SECRET_PREVIOUS_UNTIL'], message: 'set together with TUSD_HOOK_SECRET_PREVIOUS' });
  }
  if (Boolean(c.FIELD_ENCRYPTION_KEY_PREVIOUS) !== (c.FIELD_ENCRYPTION_KEY_PREVIOUS_VERSION !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['FIELD_ENCRYPTION_KEY_PREVIOUS_VERSION'], message: 'set together with FIELD_ENCRYPTION_KEY_PREVIOUS' });
  } else if (c.FIELD_ENCRYPTION_KEY_PREVIOUS_VERSION === c.FIELD_ENCRYPTION_KEY_VERSION) {
    ctx.addIssue({ code: 'custom', path: ['FIELD_ENCRYPTION_KEY_PREVIOUS_VERSION'], message: 'must differ from FIELD_ENCRYPTION_KEY_VERSION' });
  }
  if (c.PRODUCTION_AUTO_ENABLED && !c.PRODUCTION_DRAFTS_ENABLED) {
    ctx.addIssue({ code: 'custom', path: ['PRODUCTION_AUTO_ENABLED'], message: 'needs PRODUCTION_DRAFTS_ENABLED' });
  }
  // ADR 0127: المسودة الآلية «استعمال آلي» لا يغطيه ترخيص Remotion المجاني، فلا تُشغَّل في مرحلة الإنتاج قبل قرار جديد
  if (c.PRODUCTION_DRAFTS_ENABLED && c.DEPLOY_STAGE === 'production') {
    ctx.addIssue({ code: 'custom', path: ['PRODUCTION_DRAFTS_ENABLED'], message: 'not allowed with DEPLOY_STAGE=production until the renderer licence is decided' });
  }
  if (c.UPLOAD_VERIFIER === 'in_process' && c.VERIFY_CONCURRENCY >= c.DATABASE_POOL_MAX) {
    ctx.addIssue({ code: 'custom', path: ['VERIFY_CONCURRENCY'], message: 'must be lower than DATABASE_POOL_MAX' });
  }
  if (c.ATTESTATION_MODE !== 'off' && !c.APP_ATTEST_APP_ID && !c.PLAY_INTEGRITY_PACKAGE_NAME) {
    ctx.addIssue({ code: 'custom', path: ['APP_ATTEST_APP_ID'], message: 'APP_ATTEST_APP_ID or PLAY_INTEGRITY_PACKAGE_NAME is required with ATTESTATION_MODE' });
  }
  if (c.PLAY_INTEGRITY_PACKAGE_NAME && c.PLAY_INTEGRITY_CERT_SHA256.length === 0) {
    ctx.addIssue({ code: 'custom', path: ['PLAY_INTEGRITY_CERT_SHA256'], message: 'required with PLAY_INTEGRITY_PACKAGE_NAME' });
  }
  if (c.ATTESTATION_MODE === 'test' && c.APP_ATTEST_APP_ID && !c.APP_ATTEST_TEST_ROOT_PEM) {
    ctx.addIssue({ code: 'custom', path: ['APP_ATTEST_TEST_ROOT_PEM'], message: 'required with ATTESTATION_MODE=test' });
  }
  if (c.ATTESTATION_MODE !== 'off' && (!c.INGEST_TOKEN_SIGNING_KEY || !c.INGEST_TOKEN_KEY_ID)) {
    ctx.addIssue({ code: 'custom', path: ['INGEST_TOKEN_SIGNING_KEY'], message: 'INGEST_TOKEN_SIGNING_KEY and INGEST_TOKEN_KEY_ID are required with ATTESTATION_MODE' });
  }
  if (c.INGEST_REQUIRED && (c.ATTESTATION_MODE === 'off' || !c.INGEST_TUS_ENDPOINT)) {
    ctx.addIssue({ code: 'custom', path: ['INGEST_REQUIRED'], message: 'needs ATTESTATION_MODE and INGEST_TUS_ENDPOINT' });
  }
  if (c.PAYMENT_PROVIDER === 'stripe') {
    if (!c.STRIPE_TEST_SECRET_KEY) ctx.addIssue({ code: 'custom', path: ['STRIPE_TEST_SECRET_KEY'], message: 'required with PAYMENT_PROVIDER=stripe' });
    if (!c.STRIPE_WEBHOOK_SECRET) ctx.addIssue({ code: 'custom', path: ['STRIPE_WEBHOOK_SECRET'], message: 'required with PAYMENT_PROVIDER=stripe' });
    // وضع الاختبار لا يقبض مالًا، فلا مكان له في التشغيل الفعلي
    if (c.DEPLOY_STAGE === 'production') ctx.addIssue({ code: 'custom', path: ['PAYMENT_PROVIDER'], message: 'Stripe test mode is never allowed with DEPLOY_STAGE=production' });
  }
  for (const issue of webauthnIssues(c)) ctx.addIssue({ code: 'custom', ...issue });
  if (c.PAYMENT_PROVIDER === 'sandbox' && !c.SANDBOX_WEBHOOK_SECRET) {
    ctx.addIssue({ code: 'custom', path: ['SANDBOX_WEBHOOK_SECRET'], message: 'required with PAYMENT_PROVIDER=sandbox' });
  }
  // ADR 0032: المزوّد التجريبي ممنوع دائمًا في مرحلة الإنتاج، وفي NODE_ENV=production لا يُقبل إلا للتجربة بعلمين معًا
  if (c.PAYMENT_PROVIDER === 'sandbox' && c.DEPLOY_STAGE === 'production') {
    ctx.addIssue({ code: 'custom', path: ['PAYMENT_PROVIDER'], message: 'sandbox is never allowed with DEPLOY_STAGE=production' });
  }
  // ADR 0115: لا خادم منشور بلا حد لحجم الملف الواحد؛ والقيمة نفسها في -max-size لدى tusd
  if ((c.NODE_ENV === 'production' || c.DEPLOY_STAGE === 'trial' || c.DEPLOY_STAGE === 'production') && c.UPLOAD_MAX_BYTES === undefined) {
    ctx.addIssue({ code: 'custom', path: ['UPLOAD_MAX_BYTES'], message: 'required with NODE_ENV=production or DEPLOY_STAGE=trial|production' });
  }
  if (c.NODE_ENV !== 'production') return;
  // عنوان Stripe البديل للاختبار وحده (خادم محاكاة)؛ في الإنتاج لا يذهب المفتاح إلا إلى Stripe نفسه
  if (new URL(c.STRIPE_API_BASE).origin !== 'https://api.stripe.com') {
    ctx.addIssue({ code: 'custom', path: ['STRIPE_API_BASE'], message: 'must be https://api.stripe.com with NODE_ENV=production' });
  }
  if (c.PAYMENT_PROVIDER === 'sandbox' && !(c.DEPLOY_STAGE === 'trial' && c.PAYMENT_SANDBOX_ALLOWED === '1')) {
    ctx.addIssue({ code: 'custom', path: ['PAYMENT_PROVIDER'], message: 'sandbox in production needs DEPLOY_STAGE=trial and PAYMENT_SANDBOX_ALLOWED=1' });
  }
  if (c.ATTESTATION_MODE === 'test') ctx.addIssue({ code: 'custom', path: ['ATTESTATION_MODE'], message: 'test is not allowed in production' });
  if (c.APP_ATTEST_ALLOW_DEVELOPMENT) {
    ctx.addIssue({ code: 'custom', path: ['APP_ATTEST_ALLOW_DEVELOPMENT'], message: 'not allowed in production' });
  }
  if (c.ATTESTATION_MODE === 'production' && c.PLAY_INTEGRITY_PACKAGE_NAME && !c.PLAY_INTEGRITY_SERVICE_ACCOUNT) {
    ctx.addIssue({ code: 'custom', path: ['PLAY_INTEGRITY_SERVICE_ACCOUNT'], message: 'required in production with PLAY_INTEGRITY_PACKAGE_NAME' });
  }
  if (!c.REDIS_URL) ctx.addIssue({ code: 'custom', path: ['REDIS_URL'], message: 'required in production' });
  if (c.UPLOAD_VERIFIER === 'external' && !c.MEDIA_WORKER_TOKEN) {
    ctx.addIssue({ code: 'custom', path: ['MEDIA_WORKER_TOKEN'], message: 'required in production when UPLOAD_VERIFIER=external' });
  }
  if (c.UPLOAD_VERIFIER !== 'in_process') return;
  for (const k of ['S3_ENDPOINT', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'] as const) {
    if (!c[k]) ctx.addIssue({ code: 'custom', path: [k], message: 'required in production when UPLOAD_VERIFIER=in_process' });
  }
});

export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // المتغير الفارغ (كما في .env.example المنسوخ) = غير مضبوط، فتسري القيمة الافتراضية
  const defined = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''));
  const parsed = validated.safeParse(defined);
  if (!parsed.success) {
    // أسماء المتغيرات فقط؛ لا تُطبع القيم
    const names = [...new Set(parsed.error.issues.map((i) => i.path.join('.')))];
    throw new Error(`Invalid environment configuration: ${names.join(', ')}`);
  }
  return parsed.data;
}

/** يطبّع عنوان IPv4 المحمول في IPv6 (::ffff:a.b.c.d) ثم يفحصه في القائمة. */
export function addressAllowed(list: BlockList, address: string | undefined): boolean {
  if (!address) return false;
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const addr = v4 ?? address;
  const family = isIP(addr);
  if (!family) return false;
  return list.check(addr, family === 4 ? 'ipv4' : 'ipv6');
}

/** حلقة مفاتيح الحقول المشفرة من البيئة: الحالي للكتابة والقراءة، والسابق (إن ضُبط) للقراءة فقط. */
export function fieldKeyring(c: AppConfig): FieldKeyring {
  return new FieldKeyring(
    { version: c.FIELD_ENCRYPTION_KEY_VERSION, key: Buffer.from(c.FIELD_ENCRYPTION_KEY, 'base64') },
    c.FIELD_ENCRYPTION_KEY_PREVIOUS
      ? { version: c.FIELD_ENCRYPTION_KEY_PREVIOUS_VERSION!, key: Buffer.from(c.FIELD_ENCRYPTION_KEY_PREVIOUS, 'base64') }
      : undefined,
  );
}

/** سطر تحذير عند كل إقلاع بالمزوّد التجريبي (ADR 0032)، فلا يمر تشغيله في بيئة دون أن يُرى في السجل. */
export function sandboxBootWarning(c: Pick<AppConfig, 'PAYMENT_PROVIDER' | 'NODE_ENV' | 'DEPLOY_STAGE'>): string | null {
  if (c.PAYMENT_PROVIDER !== 'sandbox') return null;
  return `sandbox payment provider is active (NODE_ENV=${c.NODE_ENV}, DEPLOY_STAGE=${c.DEPLOY_STAGE ?? 'unset'}): no real money moves`;
}
