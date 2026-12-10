import { randomUUID } from 'node:crypto';
import pino from 'pino';
import request from 'supertest';
import { ServerMetrics } from '../../src/metrics/server-metrics';
import { EscalationWorker } from '../../src/notifications/escalation.worker';
import { createHarness, drainOutbox, ensureForm, type Harness, loginAs } from './harness';

type Actor = Awaited<ReturnType<typeof loginAs>>;
type Row = { user_id: string; type: string; assignment_state: string | null; escalation_level: number; due_in: number | null };

// مهمة لا يجد التوزيع من يستلمها في نطاق مادتها (مكتب بلا مشرف فاعل، أو لا منتج فاعل) تبدأ من أول درجة في سلّم التصعيد بموعد
// تصعيدها المعتاد، مع سطر سجل ومقياس. القاعدة مشتركة بين ملفات الاختبار، فيُعلَّق من يغطي المادة من غيرها مؤقتًا ويُعاد بعد كل حالة.
describe('a task with no recipient in its scope goes to the first rung of the escalation ladder', () => {
  const lines: string[] = [];
  let h: Harness;
  let worker: EscalationWorker;
  let lonelyReporter: Actor;
  let coveredReporter: Actor;
  let supervisor: Actor;
  let editor: Actor;
  let admins: Actor[];

  beforeAll(async () => {
    h = await createHarness({
      env: { ESCALATION_URGENT_SECONDS: '2', ESCALATION_IMPORTANT_SECONDS: '7' },
      logger: pino({ level: 'warn' }, { write: (line: string) => void lines.push(line) }),
    });
    worker = h.app.get(EscalationWorker);
    await ensureForm(h);
    const office = async () => (await h.pool.query<{ id: string }>(`INSERT INTO offices (name_ar, name_en) VALUES ('م', 'o') RETURNING id`)).rows[0]!.id;
    const lonely = await office();
    const covered = await office();
    lonelyReporter = await loginAs(h, [{ role: 'reporter' }], { officeId: lonely });
    coveredReporter = await loginAs(h, [{ role: 'reporter' }], { officeId: covered });
    supervisor = await loginAs(h, [{ role: 'supervisor', scopeKind: 'office', scopeId: covered }]);
    editor = await loginAs(h, [{ role: 'editor_in_chief' }]);
    // مديران فاعلان على الأقل يبقيان حين يُعلَّق غيرهما (نصاب المديرين في القاعدة)
    admins = [await loginAs(h, [{ role: 'system_admin' }]), await loginAs(h, [{ role: 'system_admin' }])];
  });
  afterAll(() => h.close());

  const http = () => request(h.app.getHttpServer());
  const write = (a: Actor) => (path: string, body: object) =>
    http().post(`/v1${path}`).set('Authorization', `Bearer ${a.token}`).set('Idempotency-Key', randomUUID()).send(body);
  const material = async (a: Actor, priority: string) =>
    (
      await write(a)('/materials', {
        title: 'Material with no one in scope',
        material_types: ['report'],
        governorate: 'gaza',
        city: 'gaza',
        priority,
        sensitivity: { minors: false, injured: false, graphic: false },
        display_name: { mode: 'network' },
        form_version: 1,
        dynamic_fields: {},
      }).expect(201)
    ).body.id as string;
  const tasks = async (materialId: string): Promise<Row[]> =>
    (
      await h.pool.query<Row>(
        `SELECT user_id, type, assignment_state, escalation_level,
                round(extract(epoch FROM escalate_at - created_at))::int AS due_in
           FROM notifications WHERE material_id = $1 ORDER BY created_at, user_id`,
        [materialId],
      )
    ).rows;
  /** يعلّق مؤقتًا كل مستخدم فاعل يطابقه الشرط (عدا من أُنشئ هنا للإبقاء)، ثم يعيده بعد الحالة. */
  const without = async (who: string, keep: Actor[], run: () => Promise<void>) => {
    const { rows } = await h.pool.query<{ id: string }>(
      `UPDATE users SET status = 'suspended' WHERE status = 'active' AND NOT (id = ANY($1::uuid[])) AND id IN (${who}) RETURNING id`,
      [keep.map((a) => a.id)],
    );
    try {
      await run();
    } finally {
      await h.pool.query(`UPDATE users SET status = 'active' WHERE id = ANY($1::uuid[])`, [rows.map((r) => r.id)]);
    }
  };
  const SUPERVISORS_OF_ALL = `SELECT user_id FROM user_roles WHERE role = 'supervisor' AND scope_kind = 'all'`;
  const ROLE = (role: string) => `SELECT user_id FROM user_roles WHERE role = '${role}'`;
  const unroutedLines = () =>
    lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.msg === 'event had no recipient in scope; sent to the escalation ladder');
  const unroutedCount = async (type: string) => {
    const payload = (await h.app.get(ServerMetrics).payload()) as {
      resourceMetrics: Array<{ scopeMetrics: Array<{ metrics: Array<{ name: string; sum?: { isMonotonic: boolean; dataPoints: Array<{ attributes: Array<{ key: string; value: { stringValue: string } }>; asInt: string }> } }> }> }>;
    };
    const metric = payload.resourceMetrics[0]!.scopeMetrics[0]!.metrics.find((m) => m.name === 'notifications.events.unrouted');
    if (!metric) return 0;
    expect(metric.sum!.isMonotonic).toBe(true);
    const point = metric.sum!.dataPoints.find((p) => p.attributes[0]!.value.stringValue === type);
    return point ? Number(point.asInt) : 0;
  };

  it('an urgent material in an office with no active supervisor: the editor in chief gets the task, due like any urgent task, then the system admin', async () => {
    await without(SUPERVISORS_OF_ALL, [], async () => {
      const before = await unroutedCount('material.urgent_received');
      const m = await material(lonelyReporter, 'urgent');
      await drainOutbox(h);
      const rows = await tasks(m);
      const editorsActive = (
        await h.pool.query<{ id: string }>(`SELECT DISTINCT u.id FROM users u JOIN user_roles r ON r.user_id = u.id WHERE r.role = 'editor_in_chief' AND u.status = 'active'`)
      ).rows.map((r) => r.id);
      expect(rows.map((r) => r.user_id).sort()).toEqual(editorsActive.sort());
      expect(rows.find((r) => r.user_id === editor.id)).toEqual({
        user_id: editor.id,
        type: 'material.urgent_received',
        assignment_state: 'assigned',
        escalation_level: 1,
        due_in: 2,
      });
      // في الوارد كأي مهمة
      const inbox = (await http().get('/v1/notifications?limit=100').set('Authorization', `Bearer ${editor.token}`).expect(200)).body.items;
      expect(inbox.find((n: { material_id: string }) => n.material_id === m)).toMatchObject({ type: 'material.urgent_received', assignment_state: 'assigned' });

      // سطر سجل بالمعرّف والنوع والدرجة، بلا معرّف المادة، ومقياس بالنوع
      const line = unroutedLines().find((l) => l.type === 'material.urgent_received');
      expect(line).toMatchObject({ level: 40, type: 'material.urgent_received', routed_to: 'editor_in_chief' });
      expect(typeof line!.event_id).toBe('number');
      expect(JSON.stringify(unroutedLines())).not.toContain(m);
      expect(await unroutedCount('material.urgent_received')).toBe(before + 1);

      // الموعد يحل: يُصعَّد إلى مدير النظام، ولا موعد بعد آخر درجة
      await h.pool.query(`UPDATE notifications SET escalate_at = now() - interval '1 second' WHERE material_id = $1 AND user_id = $2`, [m, editor.id]);
      await worker.escalateDue();
      await drainOutbox(h);
      const escalated = (await tasks(m)).filter((r) => r.type === 'notification.escalated');
      expect(escalated.map((r) => r.user_id)).toEqual(expect.arrayContaining(admins.map((a) => a.id)));
      expect(new Set(escalated.map((r) => r.escalation_level))).toEqual(new Set([2]));
      expect((await tasks(m)).filter((r) => r.type === 'material.urgent_received').every((r) => r.due_in === null)).toBe(true);
    });
  });

  it('a material accepted for production with no active producer: the editor in chief gets the task', async () => {
    await without(ROLE('producer'), [], async () => {
      const m = await material(coveredReporter, 'normal');
      for (const to of ['acknowledged', 'reviewing', 'accepted']) {
        await write(supervisor)(`/materials/${m}/transitions`, { track: 'editorial', to, reason: 'ok' }).expect(200);
      }
      await drainOutbox(h);
      const production = (await tasks(m)).filter((r) => r.type === 'material.accepted_for_production');
      expect(production.find((r) => r.user_id === editor.id)).toEqual({
        user_id: editor.id,
        type: 'material.accepted_for_production',
        assignment_state: 'assigned',
        escalation_level: 1,
        // العادية لا تُصعَّد، كأي مهمة عادية
        due_in: null,
      });
      expect(unroutedLines().some((l) => l.type === 'material.accepted_for_production' && l.routed_to === 'editor_in_chief')).toBe(true);
    });
  });

  it('with no active editor in chief either, the system admin gets it at the last rung, with no further deadline', async () => {
    await without(`${SUPERVISORS_OF_ALL} UNION ${ROLE('editor_in_chief')}`, admins, async () => {
      const m = await material(lonelyReporter, 'urgent');
      await drainOutbox(h);
      const rows = await tasks(m);
      expect(rows.length).toBeGreaterThanOrEqual(admins.length);
      expect(rows.every((r) => r.type === 'material.urgent_received' && r.assignment_state === 'assigned' && r.escalation_level === 2 && r.due_in === null)).toBe(true);
      expect(rows.map((r) => r.user_id)).toEqual(expect.arrayContaining(admins.map((a) => a.id)));
      expect(rows.map((r) => r.user_id)).not.toContain(editor.id);
      expect(unroutedLines().some((l) => l.routed_to === 'system_admin')).toBe(true);
    });
  });

  it('a normal material with no one in scope reaches the editor in chief too, without a deadline, as normal tasks are not escalated', async () => {
    await without(SUPERVISORS_OF_ALL, [], async () => {
      const m = await material(lonelyReporter, 'normal');
      await drainOutbox(h);
      expect((await tasks(m)).find((r) => r.user_id === editor.id)).toEqual({
        user_id: editor.id,
        type: 'material.created',
        assignment_state: 'assigned',
        escalation_level: 1,
        due_in: null,
      });
      // صاحب المادة لا يُشعَر بمادته الواردة
      expect((await tasks(m)).map((r) => r.user_id)).not.toContain(lonelyReporter.id);
    });
  });
});
