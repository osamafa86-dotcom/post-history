import { randomBytes, randomUUID } from 'node:crypto';
import { schemaValidator } from '../../src/common/contract';
import { ProductionsWorker } from '../../src/productions/productions.worker';
import { OBJECT_STORAGE } from '../../src/verification/object-storage';
import { createHarness, drainOutbox, type Harness, loginAs } from './harness';
import { type Actor, CITY, GOVERNORATE, MemoryStorage, productionFixtures, SPOKEN, TITLE } from './production-fixtures';

// نقاط media-render للمسودة الآلية (ADR 0127): المهمة بنصوصها عبر الشبكة الداخلية وحدها، والالتقاط والفشل والاكتمال متساوية الأثر؛
// ثم رابط المسودة المدقَّق (والعمودية قراءة حساسة بترجمتها) والإشعار داخل المنصة
describe('production jobs, links and notifications', () => {
  const storage = new MemoryStorage();
  const tokens = { media: randomBytes(32).toString('base64url'), ai: randomBytes(32).toString('base64url') };
  let h: Harness;
  let f: ReturnType<typeof productionFixtures>;
  let reporter: Actor;
  let producer: Actor;
  let otherProducer: Actor;
  let chief: Actor;
  let rights: Actor;
  let admin: Actor;

  beforeAll(async () => {
    h = await createHarness({
      env: { MEDIA_WORKER_TOKEN: tokens.media, AI_WORKER_TOKEN: tokens.ai, PRODUCTION_DRAFTS_ENABLED: 'true' },
      overrides: [[OBJECT_STORAGE, storage]],
    });
    f = productionFixtures(h, storage, tokens);
    reporter = await loginAs(h, [{ role: 'reporter' }]);
    producer = await loginAs(h, [{ role: 'producer' }]);
    otherProducer = await loginAs(h, [{ role: 'producer' }]);
    chief = await loginAs(h, [{ role: 'editor_in_chief' }]);
    rights = await loginAs(h, [{ role: 'rights_officer' }]);
    admin = await loginAs(h, [{ role: 'system_admin' }]);
  });
  afterAll(() => h.close());

  const request = async (m: { id: string }, template: 'news_report' | 'vertical_story', a: Actor = producer) =>
    (await f.as(a).post(`/materials/${m.id}/production-drafts`, { template, target_duration_s: template === 'news_report' ? 90 : 45 }).expect(202)).body;

  it('hands the worker the EDL, the title and location snapshots and, for the vertical story only, caption cues from the transcript', async () => {
    const m = await f.ready(reporter);
    const story = await request(m, 'vertical_story');
    const report = await request(m, 'news_report');
    const job = (await f.worker.get(`/productions/${story.id}`).expect(200)).body;
    expect(job).toMatchObject({
      production_id: story.id,
      material_id: m.id,
      source_file_id: m.source,
      state: 'requested',
      template: 'vertical_story',
      aspect: 'vertical',
      title_text: TITLE,
      location_text: `${CITY}، ${GOVERNORATE}`,
      warning_card: false,
      loudness_target_lufs: -14,
      true_peak_max_dbtp: -1,
    });
    // المهمة كلها بمخطط العقد، وقائمة القص منها بمخطط production-edl.json
    const conforms = (name: string, body: unknown) => {
      const v = schemaValidator(name);
      expect([v(body), v.errors ?? null]).toEqual([true, null]);
    };
    conforms('MediaProductionJob', job);
    conforms('ProductionDraftDetail', (await f.as(producer).get(`/materials/${m.id}/production-drafts/${story.id}`).expect(200)).body);
    conforms('ProductionDraftPage', (await f.as(producer).get(`/materials/${m.id}/production-drafts`).expect(200)).body);
    expect(job.edl.speech_source).toBe('transcript');
    expect(job.captions.length).toBeGreaterThan(0);
    for (const cue of job.captions) {
      expect(cue.end_ms).toBeGreaterThan(cue.start_ms);
      for (const line of cue.lines) expect([...line].length).toBeLessThanOrEqual(32);
    }
    expect(job.captions.flatMap((c: { lines: string[] }) => c.lines).join(' ')).toContain(SPOKEN[0]);
    expect((await f.worker.get(`/productions/${report.id}`).expect(200)).body.captions).toEqual([]);

    // بلا تفريغ (مطفأ أو بلا صوت): المقتطفات من طاقة الصوت ولا ترجمة
    const silent = await f.ready(reporter, { transcript: 'disabled' });
    const quiet = await request(silent, 'vertical_story');
    const quietJob = (await f.worker.get(`/productions/${quiet.id}`).expect(200)).body;
    expect(quietJob.edl.speech_source).toBe('audio_energy');
    expect(quietJob.edl.inputs.transcript_file_id).toBeNull();
    expect(quietJob.captions).toEqual([]);
    conforms('MediaProductionJob', quietJob);

    // رمز خاطئ أو رمز الذكاء الاصطناعي 404، والمعرّف المجهول 410
    await f.worker.get(`/productions/${story.id}`, 'x'.repeat(43)).expect(404);
    await f.worker.get(`/productions/${story.id}`, tokens.ai).expect(404);
    expect((await f.worker.get(`/productions/${randomUUID()}`).expect(410)).body.code).toBe('media_resource_gone');
  });

  it('fails a vertical story whose transcript changed since the EDL was built instead of burning other words', async () => {
    const m = await f.ready(reporter);
    const story = await request(m, 'vertical_story');
    storage.put(m.transcript!.key, Buffer.from('{"format_version":1,"duration_s":60,"start_pts_us":0,"segments":[]}'));
    expect((await f.worker.get(`/productions/${story.id}`).expect(200)).body).toMatchObject({ state: 'failed', captions: [] });
    expect((await f.as(producer).get(`/materials/${m.id}/production-drafts/${story.id}`).expect(200)).body).toMatchObject({ state: 'failed', failure_reason: 'source_unavailable' });
    await f.worker.post(`/productions/${story.id}/start`).expect(409);
  });

  it('starts, fails and completes idempotently, registers hidden files under the draft path, and refuses the wrong ones', async () => {
    const m = await f.ready(reporter);
    const d = await request(m, 'vertical_story');
    const prefix = `derived/${m.id}/${m.source}/productions/${d.id}/`;
    // الاكتمال قبل الالتقاط 409
    storage.sizes.set(`${prefix}vertical_story-vertical.mp4`, 8192);
    storage.sizes.set(`${prefix}cover-vertical.jpg`, 512);
    await f.worker.post(`/productions/${d.id}/completion`, f.completion(`${prefix}vertical_story-vertical.mp4`, `${prefix}cover-vertical.jpg`)).expect(409);
    await f.worker.post(`/productions/${d.id}/start`).expect(204);
    await f.worker.post(`/productions/${d.id}/start`).expect(204);
    // خارج مسار المسودة، أو حجم غير حجم التخزين، 422
    const elsewhere = `derived/${m.id}/${m.source}/productions/${randomUUID()}/vertical_story-vertical.mp4`;
    storage.sizes.set(elsewhere, 8192);
    expect((await f.worker.post(`/productions/${d.id}/completion`, f.completion(elsewhere, null)).expect(422)).body.details.fields).toEqual(['/video/storage_key']);
    storage.sizes.set(`${prefix}short.mp4`, 10);
    await f.worker.post(`/productions/${d.id}/completion`, f.completion(`${prefix}short.mp4`, null)).expect(422);
    await f.worker.post(`/productions/${d.id}/completion`, { ...f.completion(`${prefix}vertical_story-vertical.mp4`, null), loudness: { integrated_lufs: -14 } }).expect(422);

    const body = f.completion(`${prefix}vertical_story-vertical.mp4`, `${prefix}cover-vertical.jpg`);
    const done = (await f.worker.post(`/productions/${d.id}/completion`, body).expect(200)).body;
    expect((await f.worker.post(`/productions/${d.id}/completion`, body).expect(200)).body).toEqual(done);
    expect((await f.worker.post(`/productions/${d.id}/completion`, f.completion(`${prefix}vertical_story-vertical.mp4`, `${prefix}cover-vertical.jpg`, 'b')).expect(409)).body.code).toBe(
      'upload_state_conflict',
    );
    const files = (await h.pool.query(`SELECT id, kind, derived_from_id, mime_type, width, height, duration_ms FROM material_files WHERE id = ANY($1) ORDER BY kind DESC`, [[done.file_id, done.cover_file_id]])).rows;
    expect(files).toEqual([
      { id: done.file_id, kind: 'production_draft', derived_from_id: m.source, mime_type: 'video/mp4', width: 1080, height: 1920, duration_ms: '44120' },
      { id: done.cover_file_id, kind: 'production_cover', derived_from_id: m.source, mime_type: 'image/jpeg', width: 1080, height: 1920, duration_ms: null },
    ]);
    const ready = (await f.as(producer).get(`/materials/${m.id}/production-drafts/${d.id}`).expect(200)).body;
    expect(ready).toMatchObject({ state: 'ready', file_id: done.file_id, cover_file_id: done.cover_file_id, output_duration_ms: 44_120, loudness: { integrated_lufs: -14.02, true_peak_dbtp: -1.3, normalized: true } });
    expect(ready.started_at).not.toBeNull();
    expect(ready.completed_at).not.toBeNull();
    const visible = (await f.as(chief).get(`/materials/${m.id}`).expect(200)).body.files as Array<{ id: string }>;
    expect(visible.map((x) => x.id)).not.toEqual(expect.arrayContaining([done.file_id]));
    expect(visible.map((x) => x.id)).not.toEqual(expect.arrayContaining([done.cover_file_id]));
    await f.worker.post(`/productions/${d.id}/start`).expect(409);
    await f.worker.post(`/productions/${d.id}/failure`, { reason: 'render_failed' }).expect(409);

    // الفشل من requested، متساوٍ الأثر بسببه الأول، والسبب خارج القائمة 422
    const g = await request(m, 'news_report');
    await f.worker.post(`/productions/${g.id}/failure`, { reason: 'because' }).expect(422);
    await f.worker.post(`/productions/${g.id}/failure`, { reason: 'title_overflow' }).expect(204);
    await f.worker.post(`/productions/${g.id}/failure`, { reason: 'render_failed' }).expect(204);
    expect((await f.as(producer).get(`/materials/${m.id}/production-drafts/${g.id}`).expect(200)).body).toMatchObject({ state: 'failed', failure_reason: 'title_overflow', started_at: null });
    expect((await f.worker.get(`/productions/${g.id}`).expect(200)).body.state).toBe('failed');
    await f.worker.post(`/productions/${g.id}/start`).expect(409);
    expect((await f.worker.post(`/productions/${randomUUID()}/failure`, { reason: 'render_failed' }).expect(410)).body.code).toBe('media_resource_gone');
    expect((await f.events(g.id)).map((e) => [e.type, e.payload])).toEqual([
      ['production.requested', { material_id: m.id, production_id: g.id, source_file_id: m.source, requested_by: producer.id, trigger: 'on_demand' }],
      ['production.failed', { material_id: m.id, production_id: g.id, failure_reason: 'title_overflow' }],
    ]);
  });

  it('registers a draft without a cover when the worker sends none, and replays it the same way', async () => {
    const m = await f.ready(reporter);
    const d = await request(m, 'news_report');
    await f.worker.post(`/productions/${d.id}/start`).expect(204);
    const video = `derived/${m.id}/${m.source}/productions/${d.id}/news_report-horizontal.mp4`;
    storage.sizes.set(video, 8192);
    const done = (await f.worker.post(`/productions/${d.id}/completion`, f.completion(video, null)).expect(200)).body;
    expect(done.cover_file_id).toBeNull();
    expect((await f.worker.post(`/productions/${d.id}/completion`, f.completion(video, null)).expect(200)).body).toEqual(done);
    // غلاف لم يُرسل أولًا لا يُضاف في الإعادة
    const cover = `derived/${m.id}/${m.source}/productions/${d.id}/cover-horizontal.jpg`;
    storage.sizes.set(cover, 512);
    await f.worker.post(`/productions/${d.id}/completion`, f.completion(video, cover)).expect(409);
    await f.worker.post(`/productions/${d.id}/completion`, { ...f.completion(video, null), cover: null }).expect(422);
    expect((await f.as(producer).get(`/materials/${m.id}/production-drafts/${d.id}`).expect(200)).body).toMatchObject({ state: 'ready', cover_file_id: null, file_id: done.file_id });
  });

  it('issues audited links to the review roles only; a vertical draft, and the produced copy approved from it, is a sensitive read of its captions', async () => {
    const m = await f.ready(reporter);
    const story = await request(m, 'vertical_story');
    const report = await request(m, 'news_report');
    const s = (await f.complete(story)).body;
    const r = (await f.complete(report, 'b')).body;
    const link = (fileId: string, a: Actor) => f.as(a).get(`/materials/${m.id}/files/${fileId}/download-url`);

    const url = (await link(r.file_id, producer).expect(200)).body.url as string;
    expect(url).toContain(`/media/derived/${m.id}/${m.source}/productions/${report.id}/news_report-horizontal.mp4`);
    await link(r.cover_file_id, chief).expect(200);
    for (const a of [reporter, rights, admin]) {
      await link(r.file_id, a).expect(404);
      await link(s.file_id, a).expect(404);
    }
    const issued = (await h.pool.query(`SELECT actor_id, details FROM audit_log WHERE action = 'material_file.download_url_issued' AND target_id = ANY($1) ORDER BY id`, [[r.file_id, r.cover_file_id]])).rows;
    expect(issued).toEqual([
      { actor_id: producer.id, details: { material_id: m.id, file_id: r.file_id } },
      { actor_id: chief.id, details: { material_id: m.id, file_id: r.cover_file_id } },
    ]);

    await link(s.file_id, producer).expect(200);
    const sensitive = async () =>
      (await h.pool.query(`SELECT actor_id, target_id, details FROM audit_log WHERE action = 'material.sensitive_read' AND details->>'file_id' = ANY($1) ORDER BY id`, [[s.file_id]])).rows;
    expect(await sensitive()).toEqual([{ actor_id: producer.id, target_id: m.id, details: { material_id: m.id, file_id: s.file_id, field_keys: ['captions'] } }]);
    // الغلاف بلا ترجمة: إصدار عادي
    await link(s.cover_file_id, producer).expect(200);
    expect((await h.pool.query(`SELECT 1 FROM audit_log WHERE action = 'material_file.download_url_issued' AND target_id = $1`, [s.cover_file_id])).rows).toHaveLength(1);

    const approved = (await f.as(producer).post(`/materials/${m.id}/production-drafts/${story.id}/decision`, { decision: 'approve' }).expect(200)).body;
    await link(approved.produced_file_id, producer).expect(200);
    const producedRead = (await h.pool.query(`SELECT details FROM audit_log WHERE action = 'material.sensitive_read' AND details->>'file_id' = $1`, [approved.produced_file_id])).rows;
    expect(producedRead).toEqual([{ details: { material_id: m.id, file_id: approved.produced_file_id, field_keys: ['captions'] } }]);

    // الحقوق المحظورة تُسقط الرابط
    await f.setStates(m.id, 'accepted', 'withdrawn');
    expect((await link(r.file_id, producer).expect(409)).body).toMatchObject({ code: 'production_not_allowed', details: { failed: ['rights_state'] } });
  });

  it('notifies the requester in app, or the producer holding the material for an automatic draft, with the material number only', async () => {
    const m = await f.ready(reporter);
    const asked = await request(m, 'vertical_story');
    await f.complete(asked);
    const auto = await f.ready(reporter);
    await h.pool.query(`UPDATE materials SET reserved_by = $2, reserved_at = now() WHERE id = $1`, [auto.id, otherProducer.id]);
    const sweeper = h.app.get(ProductionsWorker);
    const sweepAll = async () => {
      for (let r = await sweeper.sweep(); r.created + r.failed + r.skipped > 0; r = await sweeper.sweep());
    };
    await sweepAll();
    const autoDrafts = (await f.as(chief).get(`/materials/${auto.id}/production-drafts`).expect(200)).body.items as Array<{ id: string; template: string }>;
    const autoStory = autoDrafts.find((d) => d.template === 'vertical_story')!;
    await f.worker.post(`/productions/${autoStory.id}/failure`, { reason: 'render_failed' }).expect(204);
    const nobody = await f.ready(reporter);
    await sweepAll();
    const orphan = ((await f.as(chief).get(`/materials/${nobody.id}/production-drafts`).expect(200)).body.items as Array<{ id: string }>)[0]!;
    await f.worker.post(`/productions/${orphan.id}/failure`, { reason: 'render_failed' }).expect(204);

    await drainOutbox(h);
    const inbox = async (materialId: string) =>
      (
        await h.pool.query<{ user_id: string; type: string; title: string; priority: string; assignment_state: string | null }>(
          `SELECT user_id, type, title, priority, assignment_state FROM notifications WHERE material_id = $1 AND type LIKE 'production.%' ORDER BY created_at`,
          [materialId],
        )
      ).rows;
    const mine = await inbox(m.id);
    expect(mine.map((n) => [n.user_id, n.type, n.priority, n.assignment_state])).toEqual([[producer.id, 'production.completed', 'normal', null]]);
    expect(mine[0]!.title).toContain(m.id.slice(0, 8));
    expect((await inbox(auto.id)).map((n) => [n.user_id, n.type])).toEqual([[otherProducer.id, 'production.failed']]);
    expect(await inbox(nobody.id)).toEqual([]);
    // لا دفع إلى الهاتف ولا عنوان ولا مكان ولا كلمة من التفريغ
    expect((await h.pool.query(`SELECT 1 FROM notification_deliveries WHERE notification_id IN (SELECT id FROM notifications WHERE type LIKE 'production.%')`)).rows).toHaveLength(0);
    const all = JSON.stringify([mine, await inbox(auto.id), await f.events(asked.id), await f.audits(asked.id)]);
    for (const canary of [TITLE, CITY, ...SPOKEN]) expect(all).not.toContain(canary);
  });
});
