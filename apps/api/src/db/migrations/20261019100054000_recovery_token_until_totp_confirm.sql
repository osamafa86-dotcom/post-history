-- Up Migration
-- رمز الاستعادة والتفعيل يبقى صالحًا حتى تأكيد المصادقة الثنائية (قرار المنسّق 2026-12-10، ملحق ADR 0107): خطوة كلمة المرور
-- (/auth/recovery/complete) لا تستهلكه بعد الآن، فمن أغلق الصفحة قبل التأكيد يفتح الرابط نفسه مرة أخرى.
-- completed_at يبقى «استهلاك الرمز» ويُكتب عند /auth/totp/confirm. password_set_at جديد: آخر إكمال لخطوة كلمة المرور بهذا الرمز، ومنه
-- نافذة الجلسة المقيّدة. لا جدول ولا دالة جديدة. يلي 053.
ALTER TABLE recovery_requests ADD COLUMN password_set_at timestamptz;

-- ما اكتمل قبل هذا الترحيل مرّ بخطوة كلمة المرور عند اكتماله
UPDATE recovery_requests SET password_set_at = completed_at WHERE completed_at IS NOT NULL;

-- ومن علق بين الخطوتين ورمزه لم ينتهِ يعود رابطه صالحًا: لم يؤكد بعد. أحدث طلب للحساب وحده، فرمز اكتمل قبله لا يعود.
UPDATE recovery_requests rr SET completed_at = NULL
  FROM users u
 WHERE u.id = rr.user_id
   AND rr.state = 'approved'
   AND rr.completed_at IS NOT NULL
   AND rr.reset_token_expires_at > now()
   AND u.credential_reset_required
   AND u.totp_pending_secret_enc IS NOT NULL
   AND rr.completed_at = (SELECT max(r2.completed_at) FROM recovery_requests r2 WHERE r2.user_id = rr.user_id);

-- لا استهلاك بلا خطوة كلمة مرور قبله
ALTER TABLE recovery_requests
  ADD CONSTRAINT recovery_requests_completed_after_password CHECK (completed_at IS NULL OR password_set_at IS NOT NULL);

COMMENT ON COLUMN recovery_requests.completed_at IS 'استهلاك الرمز: تأكيد المصادقة الثنائية بعد خطوة كلمة المرور (مرة واحدة)';
COMMENT ON COLUMN recovery_requests.password_set_at IS 'آخر إكمال لخطوة كلمة المرور بهذا الرمز قبل التأكيد؛ نافذة الجلسة المقيّدة';

-- Down Migration
-- الرمز الذي أُكملت خطوة كلمته ولم يُؤكَّد يعود مستهلكًا كما كان قبل هذا الترحيل
UPDATE recovery_requests SET completed_at = password_set_at WHERE completed_at IS NULL AND password_set_at IS NOT NULL AND reset_token_hash IS NOT NULL;
ALTER TABLE recovery_requests DROP CONSTRAINT recovery_requests_completed_after_password;
COMMENT ON COLUMN recovery_requests.completed_at IS NULL;
ALTER TABLE recovery_requests DROP COLUMN password_set_at;
