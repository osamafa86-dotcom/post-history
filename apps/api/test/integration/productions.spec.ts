import { randomBytes, randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { MEDIA_STREAM, RENDER_STREAM } from '../../src/outbox/media-stream';
import { ProductionsWorker } from '../../src/productions/productions.worker';
import { OBJECT_STORAGE } from '../../src/verification/object-storage';
import { createHarness, drainOutbox, type Harness, loginAs } from './harness';
import { type Actor, CITY, MemoryStorage, productionFixtures, shotsDoc, SPOKEN, TITLE } from './production-fixtures';

// المسودة الآلية (ADR 0127): الكنس بلا طلب، والطلب عند الحاجة، والقرار، والأدوار. «يجهّز ولا ينشر»: لا انتقال تحريري ولا إصدار جديد
describe('automatic production drafts', () => {
  const storage = new MemoryStorage();
  const tokens = { media: randomBytes(32).toString('base64url'), ai: randomBytes(32).toString('base64url') };
  let h: Harness;
  let f: ReturnType<typeof productionFixtures>;
  let office: string;
  let reporter: Actor;
  let supervisor: Actor;
  let otherSupervisor: Actor;
  let producer: Actor;
  let chief: Actor;
  let rights: Actor;
  let admin: Actor;
  let sweeper: ProductionsWorker;

  beforeAll(async () => {
    h = await createHarness({
      env: { MEDIA_WORKER_TOKEN: tokens.media, AI_WORKER_TOKEN: tokens.ai, PRODUCTION_DRAFTS_ENABLED: 'true' },
      overrides: [[OBJECT_STORAGE, storage]],
    });
    f = productionFixtures(h, storage, tokens);
    const newOffice = async () => (await h.pool.query<{ id: string }>(`INSERT INTO offices (name_ar, name_en) VALUES ('م', 'o') RETURNING id`)).rows[0]!.id;
    office = await newOffice();
    const otherOffice = await newOffice();
    reporter = await loginAs(h, [{ role: 'reporter' }], { officeId: office });
    supervisor = await loginAs(h, [{ role: 'supervisor', scopeKind: 'office', scopeId: office }]);
    otherSupervisor = await loginAs(h, [{ role: 'supervisor', scopeKind: 'office', scopeId: otherOffice }]);
    producer = await loginAs(h, [{ role: 'producer' }]);
    chief = await loginAs(h, [{ role: 'editor_in_chief' }]);
    rights = await loginAs(h, [{ role: 'rights_officer' }]);
    admin = await loginAs(h, [{ role: 'system_admin' }]);
    await h.pool.query(`UPDATE users SET work_name = $2 WHERE id = $1`, [producer.id, 'منتج تجريبي ١']);
    await h.pool.query(`UPDATE users SET work_name = $2 WHERE id = $1`, [supervisor.id, 'مشرف تجريبي ١']);
    sweeper = h.app.get(ProductionsWorker);
  });
  afterAll(() => h.close());

  /** يكنس حتى لا يبقى مستحق (دفعتان في كل دورة). */
  const sweepAll = async () => {
    const total = { created: 0, failed: 0 };
    for (;;) {
      const r = await sweeper.sweep();
      total.created += r.created;
      total.failed += r.failed;
      if (r.created + r.failed + r.skipped === 0) return total;
    }
  };
  const drafts = async (materialId: string, a: Actor = chief) => (await f.as(a).get(`/materials/${materialId}/production-drafts`).expect(200)).body.items as Array<Record<string, any>>;
  const body = (over: object = {}) => ({ template: 'vertical_story', target_duration_s: 45, ...over });

  it('drafts both templates automatically for an accepted, understood original, once, with ids-only events queued on media:renders', async () => {
    const m = await f.ready(reporter);
    await sweepAll();
    const items = await drafts(m.id);
    expect(items.map((d) => d.template).sort()).toEqual(['news_report', 'vertical_story']);
    for (const d of items) {
      expect(d).toMatchObject({
        material_id: m.id,
        source_file_id: m.source,
        trigger: 'auto',
        requested_by: null,
        requested_by_name: null,
        regenerate_of: null,
        warning_card: false,
        title_text: TITLE,
        state: 'requested',
        review: 'pending',
        failure_reason: null,
        file_id: null,
      });
      expect(d.target_duration_ms).toBe(d.template === 'news_report' ? 90_000 : 45_000);
      expect(d.aspect).toBe(d.template === 'news_report' ? 'horizontal' : 'vertical');
      expect(d.edl_summary.soundbites + d.edl_summary.b_roll).toBeGreaterThan(0);
    }
    // الدورة التالية لا تكرر شيئًا (مسودة آلية واحدة لكل أصل وقالب)
    expect(await sweepAll()).toEqual({ created: 0, failed: 0 });
    expect(await drafts(m.id)).toHaveLength(2);

    const d = items[0]!;
    expect(await f.events(d.id)).toEqual([
      { type: 'production.requested', actor_id: null, payload: { material_id: m.id, production_id: d.id, source_file_id: m.source, trigger: 'auto' } },
    ]);
    expect((await f.audits(d.id)).map((a) => [a.action, a.actor_id, a.target_id, a.details])).toEqual([
      ['production_draft.requested', null, m.id, { material_id: m.id, production_id: d.id, template: d.template, trigger: 'auto' }],
    ]);
    // التفصيل يحمل قائمة القرارات بلا نص
    const detail = (await f.as(producer).get(`/materials/${m.id}/production-drafts/${d.id}`).expect(200)).body;
    expect(detail.edl).toMatchObject({ format_version: 1, template: d.template, speech_source: 'transcript', inputs: { source_file_id: m.source, transcript_file_id: m.transcript!.id, shots_file_id: m.shots!.id } });
    expect(JSON.stringify(detail.edl)).not.toMatch(new RegExp(SPOKEN.join('|')));

    await drainOutbox(h);
    const redis = new Redis(h.config.REDIS_URL!);
    try {
      const { rows } = await h.pool.query<{ id: string }>(`SELECT id::text FROM outbox_events WHERE type = 'production.requested' AND payload->>'production_id' = $1`, [d.id]);
      const mine = async (stream: string) =>
        (await redis.xrevrange(stream, '+', '-', 'COUNT', 5000)).filter(([, fl]) => fl[1] === rows[0]!.id && JSON.parse(fl[3]!).payload.production_id === d.id);
      expect(await mine(RENDER_STREAM)).toHaveLength(1);
      expect(await mine(MEDIA_STREAM)).toHaveLength(0);
    } finally {
      redis.disconnect();
    }
    // الحالات الثلاث للمادة وإصدارها لا تتغير
    const after = (await f.as(chief).get(`/materials/${m.id}`).expect(200)).body;
    expect(after).toMatchObject({ editorial_state: 'accepted', version: 1 });
    const all = JSON.stringify([await f.events(d.id), await f.audits(d.id)]);
    expect(all).not.toContain(TITLE);
    expect(all).not.toContain(CITY);
  });

  it('drafts urgent and not-stated materials, and never flagged, rejected, inbox, blocked or not-understood ones', async () => {
    const urgent = await f.ready(reporter, { priority: 'urgent' });
    await f.setStates(urgent.id, 'inbox');
    const notStated = await f.ready(reporter);
    const flagged = await f.ready(reporter, { sensitivity: { minors: false, injured: true, graphic: false } });
    const clear = await f.ready(reporter, { sensitivity: { minors: false, injured: false, graphic: false } });
    const inbox = await f.ready(reporter);
    await f.setStates(inbox.id, 'inbox');
    const urgentRejected = await f.ready(reporter, { priority: 'urgent' });
    await f.setStates(urgentRejected.id, 'rejected');
    const blocked = await f.ready(reporter);
    await f.setStates(blocked.id, 'accepted', 'blocked');
    const noShots = await f.ready(reporter, { shots: 'failed' });
    const tooLong = await f.ready(reporter, { durationS: 1801 });
    await sweepAll();
    for (const m of [urgent, notStated, clear]) expect(await drafts(m.id)).toHaveLength(2);
    for (const m of [flagged, inbox, urgentRejected, blocked, noShots, tooLong]) expect(await drafts(m.id)).toHaveLength(0);
    // ثم القبول بعد الفهم: الحافة الثانية بلا خطّاف
    await f.setStates(inbox.id, 'accepted');
    await sweepAll();
    expect(await drafts(inbox.id)).toHaveLength(2);
  });

  it('records footage with nothing usable as a final failure, and invalidates an understanding file changed since registration', async () => {
    const dark = await f.ready(reporter, { transcript: 'no_audio', exposure: 'black' });
    const changed = await f.ready(reporter);
    // ملف اللقطات تغيّر في التخزين بعد تسجيل بصمته
    storage.put(changed.shots!.key, Buffer.from('{"format_version":2,"shots":[]}'));
    expect(await sweepAll()).toEqual({ created: 0, failed: 2 });
    const dd = await drafts(dark.id);
    expect(dd).toHaveLength(2);
    for (const d of dd) {
      expect(d).toMatchObject({ state: 'failed', failure_reason: 'no_usable_footage', edl_summary: { soundbites: 0, b_roll: 0 } });
      expect((await f.events(d.id)).map((e) => [e.type, e.payload])).toEqual([['production.failed', { material_id: dark.id, production_id: d.id, failure_reason: 'no_usable_footage' }]]);
      expect((await f.audits(d.id)).map((a) => a.action)).toEqual(['production_draft.requested', 'production_draft.failed']);
    }
    // اللقطات بطلت: لا مسودة، والفهم يُعرض فاشلًا، والطلب عند الحاجة يُرفض بشرط الفهم
    expect(await drafts(changed.id)).toEqual([]);
    expect((await f.as(chief).get(`/materials/${changed.id}/production-drafts`).expect(200)).body.understanding).toEqual({ transcript: 'ready', shots: 'failed' });
    expect((await h.pool.query(`SELECT details FROM audit_log WHERE action = 'material.understanding_invalidated' AND target_id = $1`, [changed.id])).rows).toEqual([
      { details: { material_id: changed.id, file_id: changed.source, result: 'shots' } },
    ]);
    expect((await f.as(chief).post(`/materials/${changed.id}/production-drafts`, body()).expect(409)).body.details).toEqual({ failed: ['understanding'] });
    expect(await sweepAll()).toEqual({ created: 0, failed: 0 });
  });

  it('falls back to audio energy without captions when the registered transcript changed since registration', async () => {
    const m = await f.ready(reporter);
    storage.put(m.transcript!.key, Buffer.from('{"segments":[]}'));
    const d = (await f.as(chief).post(`/materials/${m.id}/production-drafts`, body()).expect(202)).body;
    const edl = (await f.as(chief).get(`/materials/${m.id}/production-drafts/${d.id}`).expect(200)).body.edl;
    expect(edl).toMatchObject({ speech_source: 'audio_energy', inputs: { transcript_file_id: null }, overlays: { captions: { burned_in: false } } });
    expect((await f.as(chief).get(`/materials/${m.id}/production-drafts`).expect(200)).body.understanding).toEqual({ transcript: 'failed', shots: 'ready' });

    // تفريغ بالبصمة المسجلة نفسها لكنه يخالف مخططه في العقد: يُبطل كذلك
    const bad = await f.material(reporter);
    const src = await f.original(bad);
    await f.setStates(bad, 'accepted');
    await f.derive(bad, src, 'transcript', { format_version: 1, segments: [] });
    await f.derive(bad, src, 'shots', shotsDoc(60, 'ok', src));
    await f.worker.post(`/files/${src}/understanding`, { transcript: 'ready', shots: 'ready' }, tokens.ai).expect(204);
    const b = (await f.as(chief).post(`/materials/${bad}/production-drafts`, body()).expect(202)).body;
    expect((await f.as(chief).get(`/materials/${bad}/production-drafts/${b.id}`).expect(200)).body.edl.speech_source).toBe('audio_energy');
    expect((await h.pool.query(`SELECT details FROM audit_log WHERE action = 'material.understanding_invalidated' AND target_id = $1`, [bad])).rows).toEqual([
      { details: { material_id: bad, file_id: src, result: 'transcript' } },
    ]);
  });

  it('produces on demand with the requester and work name, validates the request, and replays the same key without a second draft', async () => {
    const m = await f.ready(reporter);
    const key = randomUUID();
    const res = await f.as(producer).post(`/materials/${m.id}/production-drafts`, body(), key).expect(202);
    expect(res.body).toMatchObject({ trigger: 'on_demand', requested_by: producer.id, requested_by_name: 'منتج تجريبي ١', template: 'vertical_story', target_duration_ms: 45_000, state: 'requested', warning_card: false, title_text: TITLE });
    expect((await f.as(producer).post(`/materials/${m.id}/production-drafts`, body(), key).expect(202)).body.id).toBe(res.body.id);
    expect(await f.events(res.body.id)).toEqual([
      {
        type: 'production.requested',
        actor_id: producer.id,
        payload: { material_id: m.id, production_id: res.body.id, source_file_id: m.source, requested_by: producer.id, trigger: 'on_demand' },
      },
    ]);
    // المدة داخل حدود القالب، والإعادة من مسودة المادة نفسها
    expect((await f.as(producer).post(`/materials/${m.id}/production-drafts`, body({ target_duration_s: 61 })).expect(422)).body.details.fields).toContain('/target_duration_s');
    expect((await f.as(producer).post(`/materials/${m.id}/production-drafts`, body({ template: 'news_report', target_duration_s: 45 })).expect(422)).body.details.fields).toContain(
      '/target_duration_s',
    );
    await f.as(producer).post(`/materials/${m.id}/production-drafts`, body({ trim: [0, 1] })).expect(422);
    const other = await f.ready(reporter);
    expect((await f.as(producer).post(`/materials/${other.id}/production-drafts`, body({ regenerate_of: res.body.id })).expect(422)).body.details.fields).toEqual(['/regenerate_of']);
    const again = (await f.as(producer).post(`/materials/${m.id}/production-drafts`, body({ template: 'news_report', target_duration_s: 60, regenerate_of: res.body.id })).expect(202)).body;
    expect(again).toMatchObject({ regenerate_of: res.body.id, template: 'news_report', aspect: 'horizontal', target_duration_ms: 60_000 });
  });

  it('refuses a request that does not meet the conditions with the failed ones, and caps unfinished drafts at three', async () => {
    const none = await f.material(reporter);
    await f.setStates(none, 'accepted');
    expect((await f.as(chief).post(`/materials/${none}/production-drafts`, body()).expect(409)).body).toMatchObject({ code: 'production_not_allowed', details: { failed: ['source'] } });
    const source = await f.original(none);
    expect((await f.as(chief).post(`/materials/${none}/production-drafts`, body()).expect(409)).body.details).toEqual({ failed: ['understanding'] });
    await f.understand(none, source, { shots: 'failed' });
    expect((await f.as(chief).post(`/materials/${none}/production-drafts`, body()).expect(409)).body.details).toEqual({ failed: ['understanding'] });

    const long = await f.ready(reporter, { durationS: 1801 });
    expect((await f.as(chief).post(`/materials/${long.id}/production-drafts`, body()).expect(409)).body.details).toEqual({ failed: ['source'], max_source_duration_ms: 1_800_000 });
    const reviewing = await f.ready(reporter);
    await f.setStates(reviewing.id, 'reviewing', 'withdrawn');
    expect((await f.as(chief).post(`/materials/${reviewing.id}/production-drafts`, body()).expect(409)).body.details).toEqual({ failed: ['editorial_state', 'rights_state'] });

    const m = await f.ready(reporter);
    for (let i = 0; i < 3; i++) await f.as(supervisor).post(`/materials/${m.id}/production-drafts`, body()).expect(202);
    expect((await f.as(supervisor).post(`/materials/${m.id}/production-drafts`, body()).expect(409)).body.code).toBe('production_limit_reached');
  });

  it('lets a flagged material be produced on demand only, opening with the warning card', async () => {
    const m = await f.ready(reporter, { sensitivity: { minors: true, injured: false, graphic: false } });
    await sweepAll();
    expect(await drafts(m.id)).toHaveLength(0);
    const d = (await f.as(chief).post(`/materials/${m.id}/production-drafts`, body()).expect(202)).body;
    expect(d.warning_card).toBe(true);
    const edl = (await f.as(chief).get(`/materials/${m.id}/production-drafts/${d.id}`).expect(200)).body.edl;
    expect(edl.output.sequence[0]).toEqual({ kind: 'warning_card', duration_ms: 3000 });
  });

  it('keeps drafts to the review roles in their scope; system_admin, reporter and rights officer are not among them', async () => {
    const m = await f.ready(reporter);
    const d = (await f.as(supervisor).post(`/materials/${m.id}/production-drafts`, body()).expect(202)).body;
    await f.as(reporter).get(`/materials/${m.id}/production-drafts`).expect(403);
    await f.as(rights).post(`/materials/${m.id}/production-drafts`, body()).expect(403);
    await f.as(admin).get(`/materials/${m.id}/production-drafts`).expect(403);
    await f.as(admin).get(`/materials/${m.id}/production-drafts/${d.id}`).expect(403);
    await f.as(admin).post(`/materials/${m.id}/production-drafts/${d.id}/decision`, { decision: 'approve' }).expect(403);
    await f.as(otherSupervisor).get(`/materials/${m.id}/production-drafts`).expect(404);
    await f.as(otherSupervisor).get(`/materials/${m.id}/production-drafts/${d.id}`).expect(404);
    await f.as(producer).get(`/materials/${m.id}/production-drafts/${randomUUID()}`).expect(404);
    await f.as(producer).get(`/materials/${m.id}/production-drafts/not-a-uuid`).expect(404);
    // المنتج لا يرى مادة في الوارد، ولا مسوداتها
    await f.setStates(m.id, 'inbox');
    await f.as(producer).get(`/materials/${m.id}/production-drafts`).expect(404);
    await f.as(producer).post(`/materials/${m.id}/production-drafts`, body()).expect(404);
    await f.as(supervisor).get(`/materials/${m.id}/production-drafts`).expect(200);
  });

  it('approves a ready draft into the produced version without publishing, and keeps the decision', async () => {
    const m = await f.ready(reporter);
    const d = (await f.as(producer).post(`/materials/${m.id}/production-drafts`, body({ template: 'news_report', target_duration_s: 90 })).expect(202)).body;
    const decide = (b: object, a: Actor = producer) => f.as(a).post(`/materials/${m.id}/production-drafts/${d.id}/decision`, b);
    // غير الجاهزة لا يُقضى فيها
    expect((await decide({ decision: 'approve' }).expect(409)).body.code).toBe('production_state_conflict');
    const done = (await f.complete(d)).body;
    expect((await decide({ decision: 'approve', reason: 'other' }).expect(422)).body.code).toBe('validation_failed');
    expect((await decide({ decision: 'approve', note: 'ملاحظة' }).expect(422)).body.code).toBe('validation_failed');
    const before = (await f.as(chief).get(`/materials/${m.id}`).expect(200)).body;
    const transitions = async () => (await h.pool.query(`SELECT count(*)::int AS n FROM material_transitions WHERE material_id = $1`, [m.id])).rows[0].n as number;
    const transitionsBefore = await transitions();

    const approved = (await decide({ decision: 'approve' }, supervisor).expect(200)).body;
    expect(approved).toMatchObject({ review: 'approved', decided_by: supervisor.id, decided_by_name: 'مشرف تجريبي ١', reject_reason: null, state: 'ready' });
    expect(approved.decided_at).not.toBeNull();
    expect(approved.edl.template).toBe('news_report');
    const produced = (await h.pool.query(`SELECT * FROM material_files WHERE id = $1`, [approved.produced_file_id])).rows[0];
    const video = (await h.pool.query(`SELECT * FROM material_files WHERE id = $1`, [done.file_id])).rows[0];
    expect(produced).toMatchObject({ kind: 'produced', state: 'verified', derived_from_id: done.file_id, storage_key: video.storage_key, material_id: m.id });
    expect(produced.sha256.equals(video.sha256)).toBe(true);

    // يظهر للإنتاج نسخةً مُنتَجة، ولا يظهر ملف المسودة ولا غلافها لأحد؛ والمادة كما هي
    const files = (await f.as(producer).get(`/materials/${m.id}`).expect(200)).body.files as Array<{ id: string; kind: string }>;
    expect(files.filter((x) => x.kind === 'produced').map((x) => x.id)).toEqual([approved.produced_file_id]);
    expect(files.map((x) => x.id)).not.toContain(done.file_id);
    expect(files.map((x) => x.id)).not.toContain(done.cover_file_id);
    expect(((await f.as(reporter).get(`/materials/${m.id}`).expect(200)).body.files as Array<{ kind: string }>).map((x) => x.kind)).not.toContain('produced');
    const after = (await f.as(chief).get(`/materials/${m.id}`).expect(200)).body;
    expect([after.version, after.editorial_state, after.technical_state, after.rights_state]).toEqual([before.version, before.editorial_state, before.technical_state, before.rights_state]);
    expect(await transitions()).toBe(transitionsBefore);

    // القرار نفسه مكررًا يعيدها كما هي، والمخالف 409
    expect((await decide({ decision: 'approve' }).expect(200)).body.produced_file_id).toBe(approved.produced_file_id);
    expect((await decide({ decision: 'reject', reason: 'duration' }).expect(409)).body.code).toBe('production_state_conflict');
    expect((await f.events(d.id)).map((e) => [e.type, e.payload])).toEqual([
      ['production.requested', { material_id: m.id, production_id: d.id, source_file_id: m.source, requested_by: producer.id, trigger: 'on_demand' }],
      ['production.started', { material_id: m.id, production_id: d.id }],
      ['production.completed', { material_id: m.id, production_id: d.id, file_id: done.file_id }],
      ['production.decided', { material_id: m.id, production_id: d.id, decision: 'approve', file_id: approved.produced_file_id }],
    ]);
    expect((await f.audits(d.id)).map((a) => [a.action, a.actor_id])).toEqual([
      ['production_draft.requested', producer.id],
      ['production_draft.started', null],
      ['production_draft.ready', null],
      ['production_draft.approved', supervisor.id],
    ]);
  });

  it('rejects with a coded reason and keeps the note on the draft only', async () => {
    const m = await f.ready(reporter);
    const d = (await f.as(producer).post(`/materials/${m.id}/production-drafts`, body()).expect(202)).body;
    await f.complete(d);
    const decide = (b: object) => f.as(producer).post(`/materials/${m.id}/production-drafts/${d.id}/decision`, b);
    expect((await decide({ decision: 'reject' }).expect(422)).body.code).toBe('validation_failed');
    await decide({ decision: 'reject', reason: 'other', note: ' بمسافة في الطرف' }).expect(422);
    await decide({ decision: 'reject', reason: 'because' }).expect(422);
    const note = 'ملاحظة كناري لا تغادر المسودة';
    const rejected = (await decide({ decision: 'reject', reason: 'captions_wrong', note }).expect(200)).body;
    expect(rejected).toMatchObject({ review: 'rejected', reject_reason: 'captions_wrong', reject_note: note, produced_file_id: null, decided_by: producer.id });
    expect((await f.events(d.id)).at(-1)).toEqual({ type: 'production.decided', actor_id: producer.id, payload: { material_id: m.id, production_id: d.id, decision: 'reject', reason_code: 'captions_wrong' } });
    expect((await f.audits(d.id)).at(-1)).toMatchObject({ action: 'production_draft.rejected', details: { material_id: m.id, production_id: d.id, reason_code: 'captions_wrong' } });
    expect(JSON.stringify([await f.events(d.id), await f.audits(d.id)])).not.toContain(note);
    await decide({ decision: 'approve' }).expect(409);
  });

  it('blocks approval while the material is flagged and the draft has no warning card, or the rights or editorial state forbid it', async () => {
    const m = await f.ready(reporter);
    const d = (await f.as(chief).post(`/materials/${m.id}/production-drafts`, body()).expect(202)).body;
    await f.complete(d);
    const approve = () => f.as(chief).post(`/materials/${m.id}/production-drafts/${d.id}/decision`, { decision: 'approve' });
    await h.pool.query(`UPDATE materials SET sensitivity_minors = false, sensitivity_injured = false, sensitivity_graphic = true WHERE id = $1`, [m.id]);
    expect((await approve().expect(409)).body).toMatchObject({ code: 'production_not_allowed', details: { failed: ['warning_card'] } });
    await h.pool.query(`UPDATE materials SET sensitivity_graphic = false WHERE id = $1`, [m.id]);
    await f.setStates(m.id, 'inbox', 'blocked');
    expect((await approve().expect(409)).body.details).toEqual({ failed: ['editorial_state', 'rights_state'] });
    await f.setStates(m.id, 'final_review');
    expect((await approve().expect(200)).body.review).toBe('approved');
  });

  it('snapshots a title that changes later, and fails a title the lower third cannot hold without queueing it', async () => {
    const m = await f.ready(reporter);
    const d = (await f.as(chief).post(`/materials/${m.id}/production-drafts`, body()).expect(202)).body;
    await h.pool.query(`UPDATE materials SET title = $2 WHERE id = $1`, [m.id, 'عنوان آخر بعد المسودة']);
    expect((await f.as(chief).get(`/materials/${m.id}/production-drafts/${d.id}`).expect(200)).body.title_text).toBe(TITLE);
    // عنوان أقدم من حدّ العقد (الجدول يقبل حتى 200)
    await h.pool.query(`UPDATE materials SET title = $2 WHERE id = $1`, [m.id, 'ع'.repeat(120)]);
    const long = (await f.as(chief).post(`/materials/${m.id}/production-drafts`, body()).expect(202)).body;
    expect(long).toMatchObject({ state: 'failed', failure_reason: 'title_overflow' });
    expect([...long.title_text]).toHaveLength(80);
    expect((await f.events(long.id)).map((e) => e.type)).toEqual(['production.failed']);
  });
});
