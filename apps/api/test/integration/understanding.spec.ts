import { randomBytes, randomUUID } from 'node:crypto';
import { ProductionsWorker } from '../../src/productions/productions.worker';
import { OBJECT_STORAGE } from '../../src/verification/object-storage';
import { createHarness, type Harness, loginAs } from './harness';
import { type Actor, MemoryStorage, productionFixtures, shotsDoc } from './production-fixtures';

// بلاغ الفهم الآلي (ADR 0127): عامل الذكاء الاصطناعي يبلّغ انتهاء التفريغ واللقطات لأصل متحقق، والخادم يحفظه ويكتب ai.draft_ready مرة
// واحدة، ولوحة المسودة تعرض حالته
describe('understanding report', () => {
  const storage = new MemoryStorage();
  const tokens = { media: randomBytes(32).toString('base64url'), ai: randomBytes(32).toString('base64url') };
  let h: Harness;
  let f: ReturnType<typeof productionFixtures>;
  let reporter: Actor;
  let chief: Actor;

  beforeAll(async () => {
    h = await createHarness({
      env: { MEDIA_WORKER_TOKEN: tokens.media, AI_WORKER_TOKEN: tokens.ai, PRODUCTION_DRAFTS_ENABLED: 'true' },
      overrides: [[OBJECT_STORAGE, storage]],
    });
    f = productionFixtures(h, storage, tokens);
    reporter = await loginAs(h, [{ role: 'reporter' }]);
    chief = await loginAs(h, [{ role: 'editor_in_chief' }]);
  });
  afterAll(() => h.close());

  const draftReady = (fileId: string) =>
    h.pool.query<{ payload: Record<string, unknown>; aggregate_id: string; idempotency_key: string }>(
      `SELECT payload, aggregate_id, idempotency_key FROM outbox_events WHERE type = 'ai.draft_ready' AND payload->>'job_id' = $1`,
      [fileId],
    );

  it('stores the report once per original with an ids-only ai.draft_ready and an audit row, and replays it without new rows', async () => {
    const m = await f.material(reporter);
    const source = await f.original(m);
    await f.derive(m, source, 'shots', shotsDoc());
    await f.worker.post(`/files/${source}/understanding`, { transcript: 'no_audio', shots: 'ready' }, tokens.ai).expect(204);
    // المكرر نفسه (إعادة تسليم) لا يكتب شيئًا جديدًا
    await f.worker.post(`/files/${source}/understanding`, { transcript: 'no_audio', shots: 'ready' }, tokens.ai).expect(204);
    // رمز عامل الوسائط لا يبلّغ فهمًا (أقل صلاحية): 404 كبقية /internal/* بلا رمز صالح، ولا أثر
    await f.worker.post(`/files/${source}/understanding`, { transcript: 'failed', shots: 'failed' }).expect(404);

    const row = (await h.pool.query(`SELECT material_id, transcript_state, shots_state FROM material_understandings WHERE file_id = $1`, [source])).rows;
    expect(row).toEqual([{ material_id: m, transcript_state: 'no_audio', shots_state: 'ready' }]);
    const events = (await draftReady(source)).rows;
    expect(events).toEqual([{ payload: { material_id: m, job_id: source, route: 'local' }, aggregate_id: m, idempotency_key: `ai.draft_ready:understanding:${source}` }]);
    const audit = (await h.pool.query(`SELECT actor_id, target_id, details FROM audit_log WHERE action = 'material.understanding_completed' AND details->>'file_id' = $1`, [source])).rows;
    expect(audit).toEqual([{ actor_id: null, target_id: m, details: { material_id: m, file_id: source, result: 'no_audio/ready' } }]);

    // بلاغ مختلف (إعادة الفهم) يستبدل الحالة ويُدقَّق، ولا حدث ثانيًا
    await f.worker.post(`/files/${source}/understanding`, { transcript: 'disabled', shots: 'ready' }, tokens.ai).expect(204);
    expect((await h.pool.query(`SELECT transcript_state FROM material_understandings WHERE file_id = $1`, [source])).rows[0].transcript_state).toBe('disabled');
    expect((await draftReady(source)).rows).toHaveLength(1);
    expect((await h.pool.query(`SELECT 1 FROM audit_log WHERE action = 'material.understanding_completed' AND details->>'file_id' = $1`, [source])).rows).toHaveLength(2);
  });

  it('accepts the AI token for its derivative kinds and the report only, and refuses what is not a verified original', async () => {
    const m = await f.material(reporter);
    const source = await f.original(m);
    // الرمز الخاطئ أو رمز الذكاء الاصطناعي على نقطة لا تخصه 404 كبقية /internal/*
    await f.worker.post(`/files/${source}/understanding`, { transcript: 'ready', shots: 'ready' }, 'x'.repeat(43)).expect(404);
    await f.worker.get(`/productions/${randomUUID()}`, tokens.ai).expect(404);
    await f.worker
      .post(`/files/${source}/derivatives`, { kind: 'proxy', storage_key: `derived/${m}/${source}/proxy.mp4`, sha256: 'a'.repeat(64), size_bytes: 1, technical: { duration_ms: 1, start_pts_us: 0 } }, tokens.ai)
      .expect(404);
    // جسم خارج العقد 422، والملف المجهول 410، وما ليس أصلًا متحققًا 409
    await f.worker.post(`/files/${source}/understanding`, { transcript: 'ready', shots: 'pending' }, tokens.ai).expect(422);
    expect((await f.worker.post(`/files/${randomUUID()}/understanding`, { transcript: 'ready', shots: 'ready' }, tokens.ai).expect(410)).body.code).toBe('media_resource_gone');
    const shots = await f.derive(m, source, 'shots', shotsDoc());
    expect((await f.worker.post(`/files/${shots.id}/understanding`, { transcript: 'ready', shots: 'ready' }, tokens.ai).expect(409)).body.code).toBe('upload_state_conflict');
    // قائمة اللقطات لا تظهر في Material.files لأحد
    const files = (await f.as(chief).get(`/materials/${m}`).expect(200)).body.files as Array<{ id: string; kind: string }>;
    expect(files.map((x) => x.id)).not.toContain(shots.id);
  });

  it('reports the understanding state in the drafts list: null without a video original, pending, partial, then the report', async () => {
    const m = await f.material(reporter);
    await f.setStates(m, 'accepted');
    const list = async () => (await f.as(chief).get(`/materials/${m}/production-drafts`).expect(200)).body;
    expect(await list()).toEqual({ items: [], understanding: null });
    // أصل بلا مسار صورة ليس أصل فيديو
    const audioOnly = await f.original(m, { video: false });
    expect((await list()).understanding).toBeNull();
    await h.pool.query(`DELETE FROM material_files WHERE id = $1`, [audioOnly]);

    const source = await f.original(m);
    expect((await list()).understanding).toEqual({ transcript: 'pending', shots: 'pending' });
    await f.derive(m, source, 'shots', shotsDoc());
    expect((await list()).understanding).toEqual({ transcript: 'pending', shots: 'ready' });
    await f.worker.post(`/files/${source}/understanding`, { transcript: 'disabled', shots: 'ready' }, tokens.ai).expect(204);
    expect((await list()).understanding).toEqual({ transcript: 'disabled', shots: 'ready' });
  });

  describe('with AI_WORKER_TOKEN unset', () => {
    let noAi: Harness;
    beforeAll(async () => {
      noAi = await createHarness({ env: { MEDIA_WORKER_TOKEN: tokens.media, PRODUCTION_DRAFTS_ENABLED: 'true' }, overrides: [[OBJECT_STORAGE, storage]] });
    });
    afterAll(() => noAi.close());

    it('answers 404 to every token, the media worker one included, and records nothing', async () => {
      const m = await f.material(reporter);
      const source = await f.original(m);
      const noAiFix = productionFixtures(noAi, storage, tokens);
      for (const token of [tokens.media, tokens.ai, '']) {
        await noAiFix.worker.post(`/files/${source}/understanding`, { transcript: 'ready', shots: 'ready' }, token).expect(404);
      }
      expect((await h.pool.query(`SELECT 1 FROM material_understandings WHERE file_id = $1`, [source])).rows).toHaveLength(0);
      expect((await draftReady(source)).rows).toHaveLength(0);
    });
  });

  describe('with PRODUCTION_DRAFTS_ENABLED off (the default)', () => {
    let off: Harness;
    beforeAll(async () => {
      off = await createHarness({ env: { MEDIA_WORKER_TOKEN: tokens.media, AI_WORKER_TOKEN: tokens.ai }, overrides: [[OBJECT_STORAGE, storage]] });
    });
    afterAll(() => off.close());

    it('still records the understanding report, and creates no draft: every production endpoint answers 404 and the sweep writes nothing', async () => {
      const offFix = productionFixtures(off, storage, tokens);
      const m = await offFix.material(reporter);
      const source = await offFix.original(m);
      await offFix.setStates(m, 'accepted');
      // عامل الذكاء الاصطناعي يُشغَّل قبل المسودات: البلاغ يُحفظ بحدثه وتدقيقه
      await offFix.understand(m, source);
      expect((await h.pool.query(`SELECT transcript_state, shots_state FROM material_understandings WHERE file_id = $1`, [source])).rows).toEqual([
        { transcript_state: 'ready', shots_state: 'ready' },
      ]);
      expect((await draftReady(source)).rows).toHaveLength(1);
      expect((await h.pool.query(`SELECT 1 FROM audit_log WHERE action = 'material.understanding_completed' AND details->>'file_id' = $1`, [source])).rows).toHaveLength(1);
      // والرمز وحده بوابته: بلا رمز أو برمز خاطئ 404
      await offFix.worker.post(`/files/${source}/understanding`, { transcript: 'ready', shots: 'ready' }, '').expect(404);
      await offFix.worker.post(`/files/${source}/understanding`, { transcript: 'ready', shots: 'ready' }, 'x'.repeat(43)).expect(404);

      const t = await loginAs(off, [{ role: 'editor_in_chief' }]);
      await offFix.worker.get(`/productions/${randomUUID()}`).expect(404);
      await offFix.worker.post(`/productions/${randomUUID()}/start`).expect(404);
      await offFix.worker.post(`/productions/${randomUUID()}/failure`, { reason: 'render_failed' }).expect(404);
      await offFix.worker.post(`/productions/${randomUUID()}/completion`, {}).expect(404);
      await offFix.as(t).get(`/materials/${m}/production-drafts`).expect(404);
      await offFix.as(t).post(`/materials/${m}/production-drafts`, { template: 'news_report', target_duration_s: 90 }).expect(404);
      expect(await off.app.get(ProductionsWorker).sweep()).toEqual({ created: 0, failed: 0, skipped: 0 });
      expect((await h.pool.query(`SELECT 1 FROM production_drafts WHERE material_id = $1`, [m])).rows).toHaveLength(0);
    });
  });
});
