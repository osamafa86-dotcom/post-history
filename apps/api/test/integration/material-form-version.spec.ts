import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { UploadForm } from '../../src/forms/dynamic-fields';
import { FormsService } from '../../src/forms/forms.service';
import { createHarness, currentFormVersion, type Harness, loginAs } from './harness';

type Actor = Awaited<ReturnType<typeof loginAs>>;

/**
 * تعديل المادة لا يخفض إصدار نموذجها، ولا يغيّره إلا مع القيم كاملة، ولا يمس الحقول المحجوبة عن المعدِّل (ملحق ADR 0003 بتاريخ 2026-12-10).
 * قيد القاعدة يرفض اليوم كل نموذج بحقل حساس (البوابة مغلقة)، فالنموذج الثاني يُحفظ في القاعدة بلا وسم ويقرؤه مسار الكتابة موسومًا من
 * FormsService: الآلية تُثبت قبل أن تُفتح البوابة، دون مسّ قيد القاعدة.
 */
describe('material edits keep the form version and the hidden fields (PATCH /v1/materials/{id})', () => {
  let h: Harness;
  let plain: number;
  let guarded: number;
  let reporter: Actor;
  let supervisor: Actor;
  let cleared: Actor;
  let office: string;

  const fields = (sensitive: boolean) => [
    { key: 'notes', type: 'long_text', label: { ar: 'م', en: 'Notes' }, required: false },
    { key: 'source_name', type: 'short_text', label: { ar: 'م', en: 'Source' }, required: false, ...(sensitive ? { sensitive: true } : {}) },
  ];

  beforeAll(async () => {
    h = await createHarness();
    plain = (await currentFormVersion(h)) + 1;
    guarded = plain + 1;
    for (const version of [plain, guarded]) {
      await h.pool.query(`INSERT INTO upload_forms (version, schema) VALUES ($1, $2)`, [version, { version, fields: fields(false) }]);
    }
    const forms = h.app.get(FormsService);
    const stored = forms.byVersion.bind(forms);
    jest.spyOn(forms, 'byVersion').mockImplementation(async (version, executor) =>
      version === guarded ? ({ version, fields: fields(true) } as unknown as UploadForm) : stored(version, executor),
    );
    office = (await h.pool.query<{ id: string }>(`INSERT INTO offices (name_ar, name_en, governorate) VALUES ('م', 'Form version office', 'gaza') RETURNING id`)).rows[0]!.id;
    reporter = await loginAs(h, [{ role: 'reporter' }], { officeId: office });
    supervisor = await loginAs(h, [{ role: 'supervisor', scopeKind: 'office', scopeId: office }]);
    cleared = await loginAs(h, [{ role: 'supervisor', scopeKind: 'office', scopeId: office }]);
    await h.pool.query(`INSERT INTO user_permissions (user_id, permission, granted_by, reason) VALUES ($1, 'protected_source:read', $1, 'test')`, [cleared.id]);
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await h.close();
  });

  const http = () => request(h.app.getHttpServer());
  const patch = (a: Actor, id: string, body: object) =>
    http().patch(`/v1/materials/${id}`).set('Authorization', `Bearer ${a.token}`).set('Idempotency-Key', randomUUID()).send(body);
  const create = async (formVersion: number, dynamic_fields: object) =>
    (
      await http()
        .post('/v1/materials')
        .set('Authorization', `Bearer ${reporter.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({
          title: 'Interview with a witness',
          material_types: ['report'],
          governorate: 'gaza',
          city: 'gaza',
          priority: 'normal',
          sensitivity: { minors: false, injured: false, graphic: false },
          display_name: { mode: 'network' },
          form_version: formVersion,
          dynamic_fields,
        })
        .expect(201)
    ).body as { id: string };
  const stored = async (id: string) =>
    (await h.pool.query<{ form_version: number; dynamic_fields: Record<string, unknown> }>(`SELECT form_version, dynamic_fields FROM materials WHERE id = $1`, [id])).rows[0]!;

  it('refuses a lower form version, with or without values, and keeps the material as it was', async () => {
    const m = await create(guarded, { notes: 'first', source_name: 'Protected Person' });
    for (const body of [{ form_version: plain }, { form_version: plain, dynamic_fields: { notes: 'first' } }]) {
      const res = await patch(supervisor, m.id, body).expect(409);
      expect(res.body.code).toBe('form_version_conflict');
    }
    expect(await stored(m.id)).toEqual({ form_version: guarded, dynamic_fields: { notes: 'first', source_name: 'Protected Person' } });
  });

  it('changes the version only with complete values', async () => {
    const m = await create(plain, { notes: 'first' });
    const res = await patch(supervisor, m.id, { form_version: guarded }).expect(422);
    expect(res.body.details.fields).toEqual(['/dynamic_fields']);
    expect((await stored(m.id)).form_version).toBe(plain);
    await patch(supervisor, m.id, { form_version: plain, title: 'Interview with a witness again' }).expect(200);
  });

  it('keeps a hidden field from the store: an edit without it does not erase it, and a value for it is ignored', async () => {
    const m = await create(guarded, { notes: 'first', source_name: 'Protected Person' });
    await patch(supervisor, m.id, { dynamic_fields: { notes: 'edited as seen' } }).expect(200);
    expect((await stored(m.id)).dynamic_fields).toEqual({ notes: 'edited as seen', source_name: 'Protected Person' });
    await patch(supervisor, m.id, { dynamic_fields: { notes: 'again', source_name: 'Someone Else' } }).expect(200);
    expect((await stored(m.id)).dynamic_fields).toEqual({ notes: 'again', source_name: 'Protected Person' });
    // من يحمل الصلاحية يقرؤه ويعدّله
    await patch(cleared, m.id, { dynamic_fields: { notes: 'again', source_name: 'Corrected Name' } }).expect(200);
    expect((await stored(m.id)).dynamic_fields).toEqual({ notes: 'again', source_name: 'Corrected Name' });
  });

  it('upgrading to a version where a field becomes hidden keeps its stored value', async () => {
    const m = await create(plain, { notes: 'first', source_name: 'Named Before' });
    await patch(supervisor, m.id, { form_version: guarded, dynamic_fields: { notes: 'upgraded', source_name: 'Replaced' } }).expect(200);
    expect(await stored(m.id)).toEqual({ form_version: guarded, dynamic_fields: { notes: 'upgraded', source_name: 'Named Before' } });
  });
});
