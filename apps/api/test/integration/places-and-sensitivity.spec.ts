import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import request from 'supertest';
import { schemaValidator } from '../../src/common/contract';
import { createHarness, currentFormVersion, type Harness, loginAs } from './harness';

type Actor = Awaited<ReturnType<typeof loginAs>>;

const placesFile = () => JSON.parse(readFileSync(resolve(__dirname, '../../../../contracts/places/palestine.json'), 'utf8')) as {
  governorates: Array<{ name_ar: string; name_en: string; areas: Array<{ name_ar: string }> }>;
};

// القائمة المرجعية للأماكن وحساسية «لم تُحدَّد» (ADR 0126، قرار المالك 2026-12-11)
describe('places and optional sensitivity', () => {
  let h: Harness;
  let formVersion: number;
  let office: string;
  let reporter: Actor;
  let supervisor: Actor;
  let otherSupervisor: Actor;
  let chief: Actor;
  let admin: Actor;
  let finance: Actor;
  let producer: Actor;

  beforeAll(async () => {
    h = await createHarness();
    formVersion = await currentFormVersion(h);
    const insertOffice = async (governorate: string) =>
      (await h.pool.query<{ id: string }>(`INSERT INTO offices (name_ar, name_en, governorate) VALUES ('م', 'o', $1) RETURNING id`, [governorate])).rows[0]!.id;
    office = await insertOffice('غزة');
    const elsewhere = await insertOffice('رفح');
    reporter = await loginAs(h, [{ role: 'reporter' }], { officeId: office });
    supervisor = await loginAs(h, [{ role: 'supervisor', scopeKind: 'office', scopeId: office }]);
    otherSupervisor = await loginAs(h, [{ role: 'supervisor', scopeKind: 'office', scopeId: elsewhere }]);
    chief = await loginAs(h, [{ role: 'editor_in_chief' }]);
    admin = await loginAs(h, [{ role: 'system_admin' }]);
    finance = await loginAs(h, [{ role: 'finance' }]);
    producer = await loginAs(h, [{ role: 'producer' }]);
  });
  afterAll(() => h.close());

  const http = () => request(h.app.getHttpServer());
  const get = (a: Actor | null, url: string, headers: Record<string, string> = {}) => {
    const r = http().get(url);
    for (const [k, v] of Object.entries({ ...(a ? { Authorization: `Bearer ${a.token}` } : {}), ...headers })) r.set(k, v);
    return r;
  };
  const write = (a: Actor, method: 'post' | 'patch', url: string, body: object, ifMatch?: string) => {
    const r = http()[method](url).set('Authorization', `Bearer ${a.token}`).set('Idempotency-Key', randomUUID());
    return (ifMatch ? r.set('If-Match', ifMatch) : r).send(body);
  };
  const body = (over: Record<string, unknown> = {}) => ({
    title: 'Water line repairs at dawn',
    material_types: ['report'],
    governorate: 'غزة',
    city: 'مخيم الشاطئ',
    priority: 'normal',
    display_name: { mode: 'network' },
    form_version: formVersion,
    dynamic_fields: {},
    ...over,
  });
  const columns = async (id: string) =>
    (await h.pool.query(`SELECT sensitivity_minors, sensitivity_injured, sensitivity_graphic FROM materials WHERE id = $1`, [id])).rows[0];

  describe('GET /v1/places', () => {
    it('serves the contract file itself to every authenticated role, valid by the contract schema, with a strong ETag and no-store', async () => {
      const file = placesFile();
      for (const a of [reporter, supervisor, chief, admin, finance, producer]) {
        const res = await get(a, '/v1/places').expect(200);
        expect(res.body).toEqual(file);
        expect(res.headers.etag).toMatch(/^"[0-9a-f]{32}"$/);
        expect(res.headers['cache-control']).toBe('no-store');
      }
      const valid = schemaValidator('Places');
      const res = await get(reporter, '/v1/places').expect(200);
      expect(valid(res.body) ? [] : valid.errors).toEqual([]);
      await get(null, '/v1/places').expect(401);
    });

    it('answers If-None-Match with 304 and no body (weak, encoder suffix, list and *), and a different tag with the document', async () => {
      const tag = (await get(reporter, '/v1/places').expect(200)).headers.etag as string;
      const hex = tag.slice(1, -1);
      for (const header of [tag, `W/${tag}`, `"${hex}-gzip"`, `W/"${hex}-br"`, `"0000", ${tag}`, '*']) {
        const res = await get(reporter, '/v1/places', { 'If-None-Match': header }).expect(304);
        expect([header, res.headers.etag, res.text ?? '']).toEqual([header, tag, '']);
      }
      for (const header of ['"0000"', hex, 'W/0000', `"${hex}x"`]) {
        const res = await get(reporter, '/v1/places', { 'If-None-Match': header }).expect(200);
        expect([header, res.body.governorates.length]).toEqual([header, placesFile().governorates.length]);
      }
    });
  });

  describe('governorate from the list, area as text', () => {
    it('creates with any governorate name_ar from the file and free area text; refuses anything else with 422 on /governorate', async () => {
      const names = placesFile().governorates.map((g) => g.name_ar);
      for (const governorate of names) {
        const created = await write(reporter, 'post', '/v1/materials', body({ governorate, city: 'تجمع صغير ليس في القائمة' })).expect(201);
        expect([created.body.governorate, created.body.city]).toEqual([governorate, 'تجمع صغير ليس في القائمة']);
      }
      const english = placesFile().governorates[0]!.name_en;
      for (const governorate of ['gaza', english, 'غزه', 'محافظة غزة', ' غزة', 'غزة ', 'Gaza']) {
        const res = await write(reporter, 'post', '/v1/materials', body({ governorate })).expect(422);
        expect([governorate, res.body.code, res.body.details]).toEqual([governorate, 'validation_failed', { fields: ['/governorate'] }]);
      }
    });

    it('PATCH keeps the same rule: a listed governorate saves, an unlisted one is 422 before any write', async () => {
      const m = (await write(reporter, 'post', '/v1/materials', body()).expect(201)).body;
      const bad = await write(reporter, 'patch', `/v1/materials/${m.id}`, { governorate: 'khan_younis' }, `"${m.row_version}"`).expect(422);
      expect(bad.body.details).toEqual({ fields: ['/governorate'] });
      const ok = await write(reporter, 'patch', `/v1/materials/${m.id}`, { governorate: 'خانيونس', city: 'بني سهيلا' }, `"${m.row_version}"`).expect(200);
      expect([ok.body.governorate, ok.body.city, ok.body.row_version]).toEqual(['خانيونس', 'بني سهيلا', m.row_version + 1]);
    });
  });

  describe('sensitivity not stated', () => {
    it('a create without sensitivity stores NULL flags and returns sensitivity null (not all-false), valid by the contract', async () => {
      const m = (await write(reporter, 'post', '/v1/materials', body()).expect(201)).body;
      expect(m.sensitivity).toBeNull();
      expect(await columns(m.id)).toEqual({ sensitivity_minors: null, sensitivity_injured: null, sensitivity_graphic: null });
      const read = (await get(supervisor, `/v1/materials/${m.id}`).expect(200)).body;
      expect(read.sensitivity).toBeNull();
      const valid = schemaValidator('Material');
      expect(valid(read) ? [] : valid.errors).toEqual([]);
      // ومن أجاب يبقى جوابه كما هو
      const stated = (await write(reporter, 'post', '/v1/materials', body({ sensitivity: { minors: false, injured: true, graphic: false } })).expect(201)).body;
      expect(stated.sensitivity).toEqual({ minors: false, injured: true, graphic: false });
    });

    it('the newsroom states it later through PATCH (supervisor in scope, editor-in-chief, system admin) and can change it; out of scope is 404', async () => {
      for (const a of [supervisor, chief, admin]) {
        const m = (await write(reporter, 'post', '/v1/materials', body()).expect(201)).body;
        await write(otherSupervisor, 'patch', `/v1/materials/${m.id}`, { sensitivity: { minors: false, injured: false, graphic: false } }).expect(404);
        const none = await write(a, 'patch', `/v1/materials/${m.id}`, { sensitivity: { minors: false, injured: false, graphic: false } }, `"${m.row_version}"`).expect(200);
        expect(none.body.sensitivity).toEqual({ minors: false, injured: false, graphic: false });
        expect(await columns(m.id)).toEqual({ sensitivity_minors: false, sensitivity_injured: false, sensitivity_graphic: false });
        const graphic = await write(a, 'patch', `/v1/materials/${m.id}`, { sensitivity: { minors: false, injured: false, graphic: true } }, none.headers.etag).expect(200);
        expect(graphic.body.sensitivity).toEqual({ minors: false, injured: false, graphic: true });
        // قبل القبول: لا إصدار جديد ولا عودة إلى المراجعة
        expect([graphic.body.version, graphic.body.editorial_state]).toEqual([1, 'inbox']);
      }
    });

    it('the database keeps the three flags together: all NULL or all set', async () => {
      const m = (await write(reporter, 'post', '/v1/materials', body()).expect(201)).body;
      await expect(h.pool.query(`UPDATE materials SET sensitivity_minors = false WHERE id = $1`, [m.id])).rejects.toMatchObject({
        code: '23514',
        constraint: 'materials_sensitivity_stated_together',
      });
    });
  });
});
