import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createHarness, drainOutbox, type Harness, loginAs } from './harness';

describe('independent permissions (/v1/users/{id}/permissions/{permission})', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  const call = (token: string, method: 'put' | 'delete', url: string, body?: object) =>
    request(h.app.getHttpServer())[method](url).set('Authorization', `Bearer ${token}`).set('Idempotency-Key', randomUUID()).send(body);
  const me = async (token: string) =>
    (await request(h.app.getHttpServer()).get('/v1/auth/me').set('Authorization', `Bearer ${token}`).expect(200)).body.permissions;

  it('grants and revokes idempotently, takes effect on the next request, and is audited', async () => {
    const admin = await loginAs(h, [{ role: 'system_admin' }]);
    const user = await loginAs(h, [{ role: 'supervisor' }]);
    const url = `/v1/users/${user.id}/permissions/protected_source:read`;
    expect(await me(user.token)).toEqual([]);
    await call(admin.token, 'put', url, { reason: 'investigations desk' }).expect(204);
    await call(admin.token, 'put', url, { reason: 'again' }).expect(204);
    expect(await me(user.token)).toEqual(['protected_source:read']);
    const { rows } = await h.pool.query(
      `SELECT count(*)::int AS n FROM user_permissions WHERE user_id = $1 AND revoked_at IS NULL`,
      [user.id],
    );
    expect(rows[0].n).toBe(1);
    await call(admin.token, 'delete', url, { reason: 'desk closed' }).expect(204);
    await call(admin.token, 'delete', url, { reason: 'desk closed' }).expect(204);
    expect(await me(user.token)).toEqual([]);
    const { rows: audit } = await h.pool.query(
      `SELECT action, actor_id, details FROM audit_log WHERE target_id = $1 ORDER BY id`,
      [user.id],
    );
    expect(audit.map((a) => a.action)).toEqual(['permission.granted', 'permission.revoked']);
    expect(audit[0].actor_id).toBe(admin.id);
    expect(JSON.stringify(audit)).not.toContain('investigations desk');
    expect(JSON.stringify(audit)).not.toContain('desk closed');
    // سبب السحب مع المنحة، كسبب المنح
    const { rows: kept } = await h.pool.query(`SELECT reason, revoke_reason, revoked_by FROM user_permissions WHERE user_id = $1`, [user.id]);
    expect(kept).toEqual([{ reason: 'investigations desk', revoke_reason: 'desk closed', revoked_by: admin.id }]);
  });

  it('an administrator does not grant themselves a permission, may revoke their own, and a revocation needs a reason', async () => {
    const admin = await loginAs(h, [{ role: 'system_admin' }]);
    const other = await loginAs(h, [{ role: 'system_admin' }]);
    for (const permission of ['sensitive_location:read', 'protected_source:read', 'reporter_identity:read']) {
      const res = await call(admin.token, 'put', `/v1/users/${admin.id}/permissions/${permission}`, { reason: 'my own access' }).expect(403);
      expect(res.body.code).toBe('forbidden_scope');
    }
    expect(await me(admin.token)).toEqual([]);
    const { rows: none } = await h.pool.query(`SELECT 1 FROM outbox_events WHERE type = 'permission.granted' AND aggregate_id = $1`, [admin.id]);
    expect(none).toEqual([]);
    // يمنحها له مدير آخر، وله أن يسحب ما يحمله هو، والسحب بلا سبب 422
    await call(other.token, 'put', `/v1/users/${admin.id}/permissions/protected_source:read`, { reason: 'second admin approves' }).expect(204);
    const url = `/v1/users/${admin.id}/permissions/protected_source:read`;
    for (const body of [undefined, {}, { reason: '' }]) await call(admin.token, 'delete', url, body).expect(422);
    expect(await me(admin.token)).toEqual(['protected_source:read']);
    await call(admin.token, 'delete', url, { reason: 'no longer needed' }).expect(204);
    expect(await me(admin.token)).toEqual([]);
  });

  it('a new grant tells the other administrators and the editor-in-chief who was granted what by whom, by work name and without the reason', async () => {
    const admin = await loginAs(h, [{ role: 'system_admin' }]);
    const peer = await loginAs(h, [{ role: 'system_admin' }]);
    const chief = await loginAs(h, [{ role: 'editor_in_chief' }]);
    const supervisor = await loginAs(h, [{ role: 'supervisor' }]);
    const reporter = await loginAs(h, [{ role: 'reporter' }]);
    const run = randomUUID().slice(0, 6);
    await h.pool.query(`UPDATE users SET work_name = $2 WHERE id = $1`, [admin.id, `مدير ${run}`]);
    await h.pool.query(`UPDATE users SET work_name = $2 WHERE id = $1`, [supervisor.id, `مشرفة ${run}`]);
    await call(admin.token, 'put', `/v1/users/${supervisor.id}/permissions/sensitive_location:read`, { reason: 'secret reason canary' }).expect(204);
    // التكرار على منحة قائمة لا يكتب حدثًا ثانيًا
    await call(admin.token, 'put', `/v1/users/${supervisor.id}/permissions/sensitive_location:read`, { reason: 'again' }).expect(204);
    await call(admin.token, 'put', `/v1/users/${reporter.id}/permissions/protected_source:read`, { reason: 'secret reason canary' }).expect(204);
    const { rows: events } = await h.pool.query(
      `SELECT aggregate_id, actor_id, payload FROM outbox_events WHERE type = 'permission.granted' AND aggregate_id IN ($1, $2) ORDER BY id`,
      [supervisor.id, reporter.id],
    );
    expect(events).toEqual([
      { aggregate_id: supervisor.id, actor_id: admin.id, payload: { user_id: supervisor.id, permission: 'sensitive_location:read' } },
      { aggregate_id: reporter.id, actor_id: admin.id, payload: { user_id: reporter.id, permission: 'protected_source:read' } },
    ]);
    await drainOutbox(h);
    const alerts = async (userId: string) =>
      (
        await h.pool.query<{ title: string; priority: string; material_id: string | null }>(
          `SELECT n.title, n.priority, n.material_id FROM notifications n JOIN outbox_events e ON e.id = n.event_id
            WHERE n.user_id = $1 AND n.type = 'permission.granted' AND e.aggregate_id IN ($2, $3) ORDER BY n.id`,
          [userId, supervisor.id, reporter.id],
        )
      ).rows;
    for (const recipient of [peer, chief]) {
      const got = await alerts(recipient.id);
      expect(got).toHaveLength(2);
      for (const alert of got) expect(alert).toMatchObject({ priority: 'important', material_id: null });
      const location = got.find((n) => n.title.includes('قراءة المواقع الحساسة'))!.title;
      expect(location).toContain(`مشرفة ${run}`);
      expect(location).toContain(`مدير ${run}`);
      // المراسل لا يُسمّى باسم عمل: «حساب» وأول ثمانية من معرّفه
      const source = got.find((n) => n.title.includes('قراءة المصادر المحمية'))!.title;
      expect(source).toContain(`حساب ${reporter.id.slice(0, 8)}`);
      expect(source).toContain(`مدير ${run}`);
      expect(JSON.stringify(got)).not.toContain('canary');
    }
    // المانح والممنوح لا يُنبَّهان بها (إلا من كان منهما مديرًا آخر أو رئيس تحرير)
    expect(await alerts(admin.id)).toEqual([]);
    expect(await alerts(supervisor.id)).toEqual([]);
    expect(await alerts(reporter.id)).toEqual([]);
  });

  it('is for system admins only; validates the user, the permission and the reason', async () => {
    const admin = await loginAs(h, [{ role: 'system_admin' }]);
    const editor = await loginAs(h, [{ role: 'editor_in_chief' }]);
    const target = await loginAs(h, [{ role: 'reporter' }]);
    await call(editor.token, 'put', `/v1/users/${target.id}/permissions/protected_source:read`, { reason: 'x' }).expect(403);
    await call(admin.token, 'put', `/v1/users/${randomUUID()}/permissions/protected_source:read`, { reason: 'x' }).expect(404);
    await call(admin.token, 'put', `/v1/users/${target.id}/permissions/everything`, { reason: 'x' }).expect(422);
    await call(admin.token, 'delete', `/v1/users/${target.id}/permissions/everything`, { reason: 'x' }).expect(404);
    await call(admin.token, 'put', `/v1/users/${target.id}/permissions/sensitive_location:read`, {}).expect(422);
  });

  it('history: grants, revocations and the legal-name setting changes, newest first, ids and codes only, with a cursor', async () => {
    const admin = await loginAs(h, [{ role: 'system_admin' }]);
    const user = await loginAs(h, [{ role: 'editor_in_chief' }]);
    const other = await loginAs(h, [{ role: 'editor_in_chief' }]);
    const history = (token: string, id: string, qs = '') =>
      request(h.app.getHttpServer()).get(`/v1/users/${id}/permissions/history${qs}`).set('Authorization', `Bearer ${token}`);
    await call(admin.token, 'put', `/v1/users/${user.id}/permissions/reporter_identity:read`, { reason: 'free text never returned' }).expect(204);
    await call(admin.token, 'put', `/v1/users/${other.id}/permissions/protected_source:read`, { reason: 'other user' }).expect(204);
    // تغيير الإعداد كما يكتبه الخادم (ADR 0021)؛ يظهر في سجل كل مستخدم
    await h.pool.query(
      `INSERT INTO audit_log (actor_id, action, target_type, target_id, details, hash)
       VALUES ($1, 'setting.changed', 'setting', 'reporter_legal_name_access', $2, '\\x00')`,
      [admin.id, { setting: 'reporter_legal_name_access', value: 'protected_source', reason_code: 'policy_change' }],
    );
    await call(admin.token, 'delete', `/v1/users/${user.id}/permissions/reporter_identity:read`, { reason: 'x' }).expect(204);

    const res = await history(admin.token, user.id, '?limit=100').expect(200);
    const mine = res.body.items.filter((e: { kind: string; actor_id: string }) => e.kind !== 'setting_changed' || e.actor_id === admin.id);
    expect(mine.slice(0, 3).map((e: { kind: string }) => e.kind)).toEqual(['permission_revoked', 'setting_changed', 'permission_granted']);
    expect(mine[0]).toMatchObject({ permission: 'reporter_identity:read', setting: null, value: null, actor_id: admin.id, reason_code: null });
    expect(mine[1]).toMatchObject({ permission: null, setting: 'reporter_legal_name_access', value: 'protected_source', reason_code: 'policy_change' });
    // منح مستخدم آخر لا يظهر، ولا السبب الحر
    expect(res.body.items.some((e: { permission: string | null }) => e.permission === 'protected_source:read')).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain('free text');

    // المؤشر: صفحة بعنصر واحد ثم التالية حتى النهاية، بلا تكرار
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: request.Response = await history(admin.token, user.id, `?limit=1${cursor ? `&cursor=${cursor}` : ''}`).expect(200);
      seen.push(...page.body.items.map((e: { id: string }) => e.id));
      cursor = page.body.next_cursor;
    } while (cursor && seen.length < 500);
    expect(seen).toEqual(res.body.items.map((e: { id: string }) => e.id));
    expect(new Set(seen).size).toBe(seen.length);

    await history(admin.token, user.id, '?cursor=abc').expect(400);
    await history(admin.token, randomUUID()).expect(404);
    await history(user.token, user.id).expect(403);
  });
});
