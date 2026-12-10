import { Inject, Injectable } from '@nestjs/common';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';
import { and, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm';
import { APP_CONFIG, type AppConfig, fieldKeyring } from '../config/config';
import { base32Encode, type FieldKeyring, randomToken, sha256 } from '../common/crypto';
import { ApiError } from '../common/errors';
import { DB, type Database } from '../database/database.module';
import { platformSettings, recoveryRequests, userPermissions, userRoles, users } from '../database/schema/schema';
import type { components } from '../generated/api';
import { CredentialAttempts } from './credential-attempts';
import type { RateLimiter } from './rate-limiter';
import { RateLimitsService } from './rate-limits.service';
import { writeOutboxEvent } from '../outbox/outbox';
import { audit } from './recovery-approval';
import { type IssuedTokens, SessionService } from './session.service';

type Session = components['schemas']['Session'];
type Me = components['schemas']['Me'];
type Role = components['schemas']['Role'];
type LoginRequest = components['schemas']['LoginRequest'];
type RecoveryCompletion = components['schemas']['RecoveryCompletion'];

const TOTP_ISSUER = 'PostHistory';
// 160 بت كما توصي RFC 4226؛ 32 حرفًا بترميز base32
const TOTP_SECRET_BYTES = 20;

@Injectable()
export class AuthService {
  // المحاولات الفاشلة لكل (بريد، عنوان)، ولكل عنوان بحد أعلى ضد رش كلمات المرور على حسابات كثيرة
  private readonly byIp: RateLimiter;
  private readonly byEmailIp: RateLimiter;
  private readonly completeByIp: RateLimiter;
  private readonly completeByToken: RateLimiter;
  private readonly confirmByUser: RateLimiter;
  private readonly fieldKeys: FieldKeyring;
  // يُتحقق منه عند غياب المستخدم حتى لا يكشف زمن الاستجابة وجود البريد
  private readonly dummyHash: Promise<string>;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly sessions: SessionService,
    limits: RateLimitsService,
    private readonly attempts: CredentialAttempts,
  ) {
    this.byIp = limits.create('login-ip', config.LOGIN_RATE_LIMIT_IP_MAX);
    this.byEmailIp = limits.create('login-email-ip', config.LOGIN_RATE_LIMIT_MAX);
    // العنوان قد يجمع مكتبًا خلف NAT فحدّه واسع كحد الدخول لكل عنوان؛ الحد الضيق ببصمة الرمز
    this.completeByIp = limits.create('recovery-complete-ip', config.LOGIN_RATE_LIMIT_IP_MAX);
    this.completeByToken = limits.create('recovery-complete-token', config.LOGIN_RATE_LIMIT_MAX);
    this.confirmByUser = limits.create('totp-confirm-user', config.LOGIN_RATE_LIMIT_MAX);
    this.fieldKeys = fieldKeyring(config);
    this.dummyHash = argon2Hash(randomToken());
  }

  /**
   * `ip` سلة العنوان (rateLimitBucket: IPv6 على /64). فوق حدَّي العنوان و(البريد، العنوان)، عدّادا فشل لكل حساب مستقلان عن العنوان
   * لكلمة المرور ولرمز TOTP بتأخير متضاعف (ADR 0117)، يُفحصان قبل أي تحقق؛ والبريد غير الموجود يُعدّ ويُؤخَّر كالموجود، فلا يكشف
   * 429 وجود حساب. رمز TOTP المقبول يحجز خطوته لهذا الحساب قبل قبوله.
   */
  async login(body: LoginRequest, ip: string): Promise<Session> {
    const email = body.email.trim().toLowerCase();
    const ipKey = ip;
    const pairKey = `${email}|${ip}`;
    const tooMany = (wait: number) => new ApiError(429, 'rate_limited', 'Too many attempts.', undefined, { 'Retry-After': String(wait) });
    const byAddress = Math.max(await this.byIp.retryAfter(ipKey), await this.byEmailIp.retryAfter(pairKey));
    if (byAddress > 0) throw tooMany(byAddress);

    const [user] = await this.db
      .select({
        id: users.id,
        passwordHash: users.passwordHash,
        status: users.status,
        membershipSuspended: users.membershipSuspended,
        totpEnabled: users.totpEnabled,
        totpSecretEnc: users.totpSecretEnc,
        credentialResetRequired: users.credentialResetRequired,
      })
      .from(users)
      .where(sql`lower(${users.email}) = ${email}`);
    const account = this.attempts.accountKey(user?.id, email);
    const byAccount = await this.attempts.wait(account, user?.id);
    if (byAccount > 0) throw tooMany(byAccount);

    const fail = async (step: 'password' | 'totp'): Promise<never> => {
      await Promise.all([
        this.byIp.record(ipKey),
        this.byEmailIp.record(pairKey),
        step === 'password' ? this.attempts.passwordFailed(account) : this.attempts.totpFailed(user!.id),
      ]);
      throw ApiError.unauthorized();
    };

    const passwordOk = await argon2Verify(user?.passwordHash ?? (await this.dummyHash), body.password).catch(() => false);
    // العضوية المعلّقة في المؤسسة كالحساب المعلّق (ADR 0118)
    if (!user || !passwordOk || user.status !== 'active' || user.membershipSuspended) await fail('password');
    // في «إعادة التعيين الإلزامية» لا دخول عاديًا: الطريق رابطه نفسه (/auth/recovery/complete ثم /auth/totp/confirm). من عيّن كلمة
    // المرور بالرابط ولم يؤكد يُقال له ذلك برمز مميز (ملحق ADR 0107 بتاريخ 2026-12-10): ليس تخمينًا فلا يُعد فشلًا، ولا جلسة. وكلمة
    // المرور الخاطئة، والقديمة قبل خطوة الرابط (من يعرفها لا يعرف بها أن الحساب في إعادة تعيين)، الرد العام كما كانت
    if (user!.credentialResetRequired) {
      if (await this.passwordSetByLink(user!.id)) {
        throw new ApiError(401, 'activation_incomplete', 'Account activation is not complete: open the same activation link again, or ask for a new one.');
      }
      await fail('password');
    }

    if (user!.totpEnabled) {
      // غياب الرمز بعد كلمة مرور صحيحة ليس تخمينًا فلا يُعد فشلًا
      if (!body.totp_code) throw new ApiError(401, 'totp_required', 'TOTP code required.');
      const secret = this.fieldKeys.decrypt(user!.totpSecretEnc!);
      if (!(await this.attempts.acceptTotp(user!.id, secret, body.totp_code))) await fail('totp');
    }
    await Promise.all([this.byEmailIp.reset(pairKey), this.attempts.succeeded(account, user!.id)]);

    return this.db.transaction(async (tx) => {
      const issued = await this.sessions.issue(tx, user!.id);
      await tx.update(users).set({ lastLoginAt: sql`now()` }).where(eq(users.id, user!.id));
      return this.toSession(user!.id, issued);
    });
  }

  /** كلمة المرور الحالية عُيّنت بخطوة الرابط ولم يُؤكَّد بعد (طلب مرّ بكلمة المرور ولم يكتمل). */
  private async passwordSetByLink(userId: string): Promise<boolean> {
    const [open] = await this.db
      .select({ id: recoveryRequests.id })
      .from(recoveryRequests)
      .where(and(eq(recoveryRequests.userId, userId), isNotNull(recoveryRequests.passwordSetAt), isNull(recoveryRequests.completedAt)))
      .limit(1);
    return !!open;
  }

  async refresh(refreshToken: string): Promise<Session> {
    const issued = await this.sessions.refresh(refreshToken);
    if (!issued) throw ApiError.unauthorized();
    return this.toSession(issued.userId, issued);
  }

  async logout(userId: string, sessionId: string, allSessions: boolean): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (allSessions) await this.sessions.revokeAll(tx, userId);
      else await this.sessions.revokeChain(tx, sessionId);
    });
  }

  async me(userId: string): Promise<Me> {
    const [user] = await this.db
      .select({
        id: users.id,
        email: users.email,
        workName: users.workName,
        officeId: users.officeId,
        organizationId: users.organizationId,
        totpEnabled: users.totpEnabled,
        credentialResetRequired: users.credentialResetRequired,
      })
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw ApiError.unauthorized();
    const perms = await this.db
      .select({ permission: userPermissions.permission })
      .from(userPermissions)
      .where(and(eq(userPermissions.userId, userId), isNull(userPermissions.revokedAt)));
    const roles = await this.roles(userId);
    return {
      work_name: user.organizationId || roles.some(r => ['reporter', 'buyer_admin', 'buyer_member'].includes(r.name)) ? null : user.workName,
      user_id: user.id,
      email: user.email,
      office_id: user.officeId,
      organization_id: user.organizationId,
      totp_enabled: user.totpEnabled,
      credential_reset_required: user.credentialResetRequired,
      roles,
      permissions: perms.map((p) => p.permission as Me['permissions'][number]),
    };
  }

  // ---------- إكمال الاستعادة (v0.1) ----------

  /**
   * شرط الرمز الصالح للإكمال: طلب معتمد بالبصمة لم يُؤكَّد بعد (completed_at) ولم تنقضِ مهلته، وحسابه فاعل في «إعادة تعيين إلزامية».
   * خطوة كلمة المرور لا تستهلكه (ملحق ADR 0107 بتاريخ 2026-12-10)، فيبقى صالحًا حتى /auth/totp/confirm.
   */
  private usableToken(resetToken: string) {
    return and(
      eq(recoveryRequests.resetTokenHash, sha256(resetToken)),
      eq(recoveryRequests.state, 'approved'),
      isNull(recoveryRequests.completedAt),
      gt(recoveryRequests.resetTokenExpiresAt, sql`now()`),
      eq(users.status, 'active'),
      eq(users.membershipSuspended, false),
      eq(users.credentialResetRequired, true),
    );
  }

  /** حد المعدل بالعنوان وببصمة الرمز (ADR 0012) للإكمال وفحصه معًا: رمز بعينه لا يُجرَّب عليه من عناوين كثيرة. */
  private async tokenAttempts(resetToken: string, ip: string): Promise<{ rejected: () => Promise<never> }> {
    const tokenKey = sha256(resetToken).toString('hex');
    const wait = Math.max(await this.completeByIp.retryAfter(ip), await this.completeByToken.retryAfter(tokenKey));
    if (wait > 0) throw new ApiError(429, 'rate_limited', 'Too many attempts.', undefined, { 'Retry-After': String(wait) });
    return {
      rejected: async () => {
        await Promise.all([this.completeByIp.record(ip), this.completeByToken.record(tokenKey)]);
        throw ApiError.unauthorized();
      },
    };
  }

  /**
   * هل يُكمَل الرمز الآن؟ تفحصه صفحة الرابط عند فتحها فلا تعرض نموذج كلمة المرور لرابط لا يصلح. بلا أثر ولا تدقيق ولا شيء عن الحساب؛
   * المرفوض 401 واحد ويُعدّ في حدَّي الإكمال نفسيهما، فلا يصير الفحص طريقًا لتجربة الرموز.
   */
  async checkRecoveryToken(resetToken: string, ip: string): Promise<void> {
    const { rejected } = await this.tokenAttempts(resetToken, ip);
    const [candidate] = await this.db
      .select({ id: recoveryRequests.id })
      .from(recoveryRequests)
      .innerJoin(users, eq(users.id, recoveryRequests.userId))
      .where(this.usableToken(resetToken));
    if (!candidate) await rejected();
  }

  /**
   * خطوة كلمة المرور برمز الرابط: كلمة مرور جديدة، وسر TOTP جديد معلّق يحل محل أي سابق، وإبطال السر القديم فورًا (فلا دخول عاديًا حتى
   * /auth/totp/confirm)، وإبطال الجلسة المقيّدة السابقة، وجلسة مقيّدة جديدة. **لا تستهلك الرمز**: يبقى صالحًا بمدته نفسها حتى التأكيد،
   * فإعادة فتح الرابط قبله تعيد الخطوة من أولها (ملحق ADR 0107 بتاريخ 2026-12-10). الرمز المجهول أو المؤكَّد أو المنتهي 401 واحد لا يميّز
   * بينها، ويُعد في حد المعدل. الرمز وكلمة المرور والسر لا يدخل شيء منها سجلًا أو تدقيقًا.
   */
  async completeRecovery(resetToken: string, newPassword: string, ip: string): Promise<RecoveryCompletion> {
    const { rejected } = await this.tokenAttempts(resetToken, ip);
    const usable = this.usableToken(resetToken);
    // فحص رخيص قبل argon2: الرمز الخاطئ لا يكلّف تجزئة كلمة مرور
    const [candidate] = await this.db
      .select({ id: recoveryRequests.id })
      .from(recoveryRequests)
      .innerJoin(users, eq(users.id, recoveryRequests.userId))
      .where(usable);
    if (!candidate) await rejected();

    const secret = randomBytes(TOTP_SECRET_BYTES);
    const passwordHash = await argon2Hash(newPassword);
    const done = await this.db.transaction(async (tx) => {
      // يُعاد الشرط تحت القفل: إكمالان متزامنان للرمز نفسه، ينجح أحدهما فقط
      const [r] = await tx
        .select({
          id: recoveryRequests.id,
          userId: recoveryRequests.userId,
          email: users.email,
        })
        .from(recoveryRequests)
        .innerJoin(users, eq(users.id, recoveryRequests.userId))
        .where(usable)
        .for('update', { of: recoveryRequests });
      if (!r) return null;
      // خطوة كلمة المرور تُسجَّل ولا تستهلك الرمز؛ الاستهلاك عند التأكيد
      await tx.update(recoveryRequests).set({ passwordSetAt: sql`now()` }).where(eq(recoveryRequests.id, r.id));
      await tx
        .update(users)
        .set({ passwordHash, totpEnabled: false, totpSecretEnc: null, totpPendingSecretEnc: this.fieldKeys.encrypt(secret) })
        .where(eq(users.id, r.userId));
      // إعادة فتح الرابط قبل التأكيد: الجلسة المقيّدة السابقة لا تبقى (سرّها المعلّق استُبدل)
      await this.sessions.revokeAll(tx, r.userId);
      await audit(tx, r.userId, 'auth.recovery_password_set', r.userId, { recovery_request_id: r.id, target_user_id: r.userId });
      const issued = await this.sessions.issue(tx, r.userId);
      return { userId: r.userId, email: r.email, issued };
    });
    if (!done) return rejected();
    // كلمة مرور جديدة: فشل ما قبلها لا يبقى عائقًا لصاحب الحساب في تأكيد TOTP ولا في الدخول بعده
    await this.attempts.succeeded(done.userId, done.userId);
    const secretBase32 = base32Encode(secret);
    // اسم الجهة كما يظهر في تطبيق المصادقة: اسم المنصة من إعداداتها (بلا النقطتين اللتين تفصلان الجهة عن الحساب)، وإلا الاسم الثابت
    const [platform] = await this.db.select({ name: platformSettings.platformName }).from(platformSettings).limit(1);
    const issuer = platform?.name.replaceAll(':', ' ').trim() || TOTP_ISSUER;
    return {
      session: await this.toSession(done.userId, done.issued),
      totp_enrollment: {
        secret_base32: secretBase32,
        otpauth_uri: `otpauth://totp/${encodeURIComponent(`${issuer}:${done.email}`)}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`,
      },
    };
  }

  /**
   * يؤكد سر TOTP المعلّق برمز منه: يصير السر الفاعل، ويُرفع القيد، **ويُستهلك رمز الرابط** الذي بدأ الخطوة (الاستعادة تكتمل)، وتُبطل
   * الجلسة المقيّدة (وكل وصول آخر للحساب) وتصدر جلسة كاملة جديدة. الإكمال يُدقَّق بالطلب والمعتمِد فيُقرأ أي استيلاء من السجل، وحدثه
   * يُنبّه صاحب الحساب (ضوابط ADR 0012). خارج «إعادة التعيين الإلزامية» 409، والرمز الخاطئ 401 ويُعد في حد المعدل لكل حساب.
   */
  async confirmTotp(userId: string, code: string): Promise<Session> {
    const wait = Math.max(await this.confirmByUser.retryAfter(userId), await this.attempts.totpWait(userId));
    if (wait > 0) throw new ApiError(429, 'rate_limited', 'Too many attempts.', undefined, { 'Retry-After': String(wait) });
    const notPending = () => new ApiError(409, 'recovery_state_conflict', 'No two-factor enrollment is pending for this account.');

    const [u] = await this.db
      .select({ pending: users.totpPendingSecretEnc, resetRequired: users.credentialResetRequired })
      .from(users)
      .where(eq(users.id, userId));
    if (!u?.resetRequired || !u.pending) throw notPending();
    // الرمز يحجز خطوته قبل القبول (ADR 0117)، والخاطئ يُعد في عدّاد TOTP لكل حساب
    if (!(await this.attempts.acceptTotp(userId, this.fieldKeys.decrypt(u.pending), code))) {
      await Promise.all([this.confirmByUser.record(userId), this.attempts.totpFailed(userId)]);
      throw ApiError.unauthorized();
    }
    const issued = await this.db.transaction(async (tx) => {
      const [confirmed] = await tx
        .update(users)
        .set({ totpSecretEnc: u.pending, totpEnabled: true, totpPendingSecretEnc: null, credentialResetRequired: false })
        .where(and(eq(users.id, userId), eq(users.credentialResetRequired, true), eq(users.totpPendingSecretEnc, u.pending!)))
        .returning({ id: users.id });
      // تأكيد متزامن آخر سبق إليه
      if (!confirmed) return null;
      // الرمز يُستهلك هنا لا عند كلمة المرور (ملحق ADR 0107 بتاريخ 2026-12-10)
      const completed = await tx
        .update(recoveryRequests)
        .set({ completedAt: sql`now()` })
        .where(
          and(
            eq(recoveryRequests.userId, userId),
            eq(recoveryRequests.state, 'approved'),
            isNotNull(recoveryRequests.passwordSetAt),
            isNull(recoveryRequests.completedAt),
          ),
        )
        .returning({ id: recoveryRequests.id, approvedBy: recoveryRequests.approvedBy });
      await this.sessions.revokeAll(tx, userId);
      await audit(tx, userId, 'auth.totp_confirmed', userId, { target_user_id: userId });
      if (completed.length > 0) {
        const [{ officeId }] = (await tx.select({ officeId: users.officeId }).from(users).where(eq(users.id, userId))) as [{ officeId: string | null }];
        for (const r of completed) {
          await audit(tx, userId, 'auth.recovery_completed', userId, {
            recovery_request_id: r.id,
            target_user_id: userId,
            ...(r.approvedBy ? { approved_by: r.approvedBy } : {}),
          });
          await writeOutboxEvent(tx, {
            type: 'auth.recovery_completed',
            aggregateType: 'user',
            aggregateId: userId,
            idempotencyKey: `auth.recovery_completed:${r.id}`,
            actorId: userId,
            payload: { recovery_request_id: r.id, ...(officeId ? { office_id: officeId } : {}) },
          });
        }
      }
      return this.sessions.issue(tx, userId);
    });
    if (!issued) throw notPending();
    await Promise.all([this.confirmByUser.reset(userId), this.attempts.succeeded(userId, userId)]);
    return this.toSession(userId, issued);
  }

  /** الجلسة بصيغة العقد من رموز صادرة (الدخول بكلمة المرور أو بمفتاح المرور، ADR 0107). */
  async toSession(userId: string, issued: IssuedTokens): Promise<Session> {
    return {
      access_token: issued.accessToken,
      refresh_token: issued.refreshToken,
      expires_at: issued.accessExpiresAt.toISOString(),
      user_id: userId,
      roles: await this.roles(userId),
    };
  }

  private async roles(userId: string): Promise<Role[]> {
    const rows = await this.db
      .select({ role: userRoles.role, scopeKind: userRoles.scopeKind, scopeId: userRoles.scopeId })
      .from(userRoles)
      .where(eq(userRoles.userId, userId))
      .orderBy(userRoles.role, userRoles.scopeKind, userRoles.scopeId);
    const byName = new Map<string, Role>();
    for (const r of rows) {
      const role = byName.get(r.role) ?? { name: r.role as Role['name'], scopes: [] };
      byName.set(r.role, role);
      if (r.scopeKind !== 'all') role.scopes.push({ kind: r.scopeKind as 'office' | 'governorate' | 'organization', id: r.scopeId });
    }
    // دور بنطاق 'all' يرى كل شيء: قائمة نطاقات فارغة (العقد)
    for (const r of rows) if (r.scopeKind === 'all') byName.get(r.role)!.scopes = [];
    return [...byName.values()];
  }
}
