import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { loadConfig } from '../../src/config/config';

// ترحيل أسماء المحافظات القائمة (056، ADR 0126): قسم Up نفسه يُشغَّل على صفوف اصطناعية داخل معاملة تُرجَع، فيُقاس ما يحوّله وما يتركه.
const up = readFileSync(resolve(__dirname, '../../src/db/migrations/20261019100056000_governorate_aliases.sql'), 'utf8').split('-- Down Migration')[0]!;
const names = (JSON.parse(readFileSync(resolve(__dirname, '../../../../contracts/places/palestine.json'), 'utf8')) as { governorates: Array<{ name_ar: string }> }).governorates.map((g) => g.name_ar);

describe('governorate alias migration (056)', () => {
  let pool: Pool;
  beforeAll(() => {
    pool = new Pool({ connectionString: loadConfig(process.env).DATABASE_URL, max: 1 });
  });
  afterAll(() => pool.end());

  it('maps every alias to a name of the places list, leaves unknown values, and merges supervisor scopes that become one', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const run = randomUUID().slice(0, 8);
      const office = async (governorate: string) =>
        (await client.query<{ id: string }>(`INSERT INTO offices (name_ar, name_en, governorate) VALUES ($1, $1, $2) RETURNING id`, [`م ${run} ${governorate}`, governorate])).rows[0]!.id;
      const offices = {
        gaza: await office('gaza'),
        ramallah: await office(' رام الله '),
        prefixed: await office('محافظة غزة'),
        khan: await office('خان يونس'),
        unknown: await office(`مكان ${run}`),
      };
      const user = async () => (await client.query<{ id: string }>(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`${randomUUID()}@example.test`])).rows[0]!.id;
      const [a, b] = [await user(), await user()];
      for (const [id, scope] of [[a, 'gaza'], [a, 'غزة'], [b, 'Gaza'], [b, 'gaza'], [b, 'طوباس']] as const) {
        await client.query(`INSERT INTO user_roles (user_id, role, scope_kind, scope_id) VALUES ($1, 'supervisor', 'governorate', $2)`, [id, scope]);
      }
      const form = (await client.query<{ v: number }>(`SELECT COALESCE(max(version), 1) AS v FROM upload_forms`)).rows[0]!.v;
      if (!(await client.query(`SELECT 1 FROM upload_forms WHERE version = $1`, [form])).rowCount) await client.query(`INSERT INTO upload_forms (version, schema) VALUES ($1, $2)`, [form, { version: form, fields: [] }]);
      const material = async (governorate: string) =>
        (await client.query<{ id: string }>(
          `INSERT INTO materials (reporter_id, title, material_types, governorate, city, priority, display_name_mode, form_version)
           VALUES ($1, 'synthetic', '{report}', $2, 'c', 'normal', 'network', $3) RETURNING id`,
          [a, governorate, form],
        )).rows[0]!.id;
      const variants: Record<string, string> = {
        khan_younis: 'خانيونس', 'Khan Yunis': 'خانيونس', north_gaza: 'شمال غزة', Hebron: 'الخليل', jerusalem: 'القدس', 'Ramallah and Al-Bireh': 'رام الله والبيرة',
        أريحا: 'أريحا والأغوار', 'طوباس والاغوار الشمالية': 'طوباس والأغوار الشمالية', غزه: 'غزة', 'deir_al_balah': 'دير البلح',
      };
      const materials = Object.fromEntries(await Promise.all(Object.keys(variants).map(async (v) => [v, await material(v)] as const)));
      const untouched = await material(`قرية ${run}`);

      await client.query(up);

      const governorateOf = async (table: 'offices' | 'materials', id: string) =>
        (await client.query<{ governorate: string }>(`SELECT governorate FROM ${table} WHERE id = $1`, [id])).rows[0]!.governorate;
      expect(await governorateOf('offices', offices.gaza)).toBe('غزة');
      expect(await governorateOf('offices', offices.ramallah)).toBe('رام الله والبيرة');
      expect(await governorateOf('offices', offices.prefixed)).toBe('غزة');
      expect(await governorateOf('offices', offices.khan)).toBe('خانيونس');
      expect(await governorateOf('offices', offices.unknown)).toBe(`مكان ${run}`);
      for (const [variant, canonical] of Object.entries(variants)) expect([variant, await governorateOf('materials', materials[variant]!)]).toEqual([variant, canonical]);
      expect(await governorateOf('materials', untouched)).toBe(`قرية ${run}`);
      const scopes = async (id: string) =>
        (await client.query<{ scope_id: string }>(`SELECT scope_id FROM user_roles WHERE user_id = $1 ORDER BY scope_id`, [id])).rows.map((r) => r.scope_id);
      expect(await scopes(a)).toEqual(['غزة']);
      expect(await scopes(b)).toEqual(['طوباس والأغوار الشمالية', 'غزة'].sort());
      // كل ما يحوّله الترحيل اسمٌ من القائمة
      const targets = (await client.query<{ canonical: string }>(`SELECT DISTINCT canonical FROM governorate_aliases`)).rows.map((r) => r.canonical);
      expect(targets.filter((t) => !names.includes(t))).toEqual([]);
      expect(new Set(targets)).toEqual(new Set(names));
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
