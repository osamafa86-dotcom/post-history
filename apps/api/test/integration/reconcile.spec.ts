import request from 'supertest';
import { OBJECT_STORAGE, type ObjectStorage } from '../../src/verification/object-storage';
import { UploadReconciler } from '../../src/uploads/upload-reconciler';
import { createHarness, type Harness, seedUploadSession, seedUser } from './harness';

/** تخزين بديل: الكائنات الموجودة بمفاتيحها، ووضع عطل. */
class FakeStorage implements ObjectStorage {
  keys = new Set<string>();
  failing = false;
  async head(_bucket: string, key: string) {
    if (this.failing) throw new Error('storage down');
    return this.keys.has(key) ? { size: 1000 } : null;
  }
  async read(): Promise<never> {
    throw new Error('not used');
  }
  removed: string[] = [];
  removeFails = false;
  async removeUpload(_bucket: string, key: string) {
    if (this.removeFails) throw new Error('storage down');
    this.removed.push(key);
  }
}

describe('upload reconciliation (in_progress sessions whose post-finish was lost)', () => {
  const storage = new FakeStorage();
  let h: Harness;
  let reconciler: UploadReconciler;
  let reporterId: string;
  beforeAll(async () => {
    h = await createHarness({ overrides: [[OBJECT_STORAGE, storage]] });
    reconciler = h.app.get(UploadReconciler);
    reporterId = (await seedUser(h)).id;
  });
  afterAll(() => h.close());
  beforeEach(() => {
    storage.failing = false;
    storage.removeFails = false;
  });

  const stale = (opts: { expiresInSeconds?: number } = {}) =>
    seedUploadSession(h, reporterId, { state: 'in_progress', updatedSecondsAgo: h.config.UPLOAD_RECONCILE_STALE_SECONDS + 60, ...opts });
  const session = async (id: string) => (await h.pool.query(`SELECT state, failure_reason, storage_key, updated_at FROM upload_sessions WHERE id = $1`, [id])).rows[0];
  const events = async (id: string) => (await h.pool.query(`SELECT type FROM outbox_events WHERE aggregate_id = $1 ORDER BY id`, [id])).rows.map((r) => r.type);
  // قاعدة الاختبار مشتركة: جلسات قديمة من ملفات أخرى قد تسبق جلسات هذا الملف، فتُفرغ الدفعات حتى لا يبقى راكد
  const drain = async () => {
    do await reconciler.reconcileBatch(500);
    while ((await stillStale()) > 0);
  };
  const stillStale = async () =>
    (
      await h.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM upload_sessions WHERE state = 'in_progress' AND updated_at < now() - make_interval(secs => $1)`,
        [h.config.UPLOAD_RECONCILE_STALE_SECONDS],
      )
    ).rows[0]!.n;

  it('a stale session whose object is in storage is received exactly as post-finish would', async () => {
    const s = await stale();
    storage.keys.add(`tus/${s.id}`);
    await drain();
    expect(await session(s.id)).toMatchObject({ state: 'completed', storage_key: `tus/${s.id}` });
    expect(await events(s.id)).toEqual(['upload.original_received']);
    expect(storage.removed).not.toContain(`tus/${s.id}`);
    const { rows } = await h.pool.query(`SELECT technical_state FROM materials WHERE id = $1`, [s.materialId]);
    expect(rows[0].technical_state).toBe('original_received');
    // post-finish المتأخر بعدها بلا أثر جديد
    await request(h.app.getHttpServer())
      .post(`/internal/tusd-hooks/${h.config.TUSD_HOOK_SECRET}`)
      .send({
        Type: 'post-finish',
        Event: {
          Upload: { ID: s.id, Size: 1000, Offset: 1000, MetaData: { upload_session_id: s.id }, Storage: { Type: 's3store', Bucket: 'uploads', Key: `tus/${s.id}` } },
          HTTPRequest: { Method: 'PATCH', URI: `/files/${s.id}`, Header: {} },
        },
      })
      .expect(200);
    expect(await events(s.id)).toEqual(['upload.original_received']);
  });

  it('a stale expired session without an object fails as expired; an unexpired one waits for another round', async () => {
    const expired = await stale({ expiresInSeconds: -10 });
    const ongoing = await stale();
    await drain();
    expect(await session(expired.id)).toMatchObject({ state: 'failed', failure_reason: 'expired' });
    expect(await events(expired.id)).toEqual(['upload.failed']);
    const row = await session(ongoing.id);
    expect(row.state).toBe('in_progress');
    expect(Date.now() - new Date(row.updated_at).getTime()).toBeLessThan(60_000);
    expect(await events(ongoing.id)).toEqual([]);
    // الجلسة المنتهية تُحذف بقاياها من التخزين المؤقت، والجارية لا تُمس
    expect(storage.removed).toContain(`tus/${expired.id}`);
    expect(storage.removed).not.toContain(`tus/${ongoing.id}`);
  });

  const removedAt = async (id: string) => (await h.pool.query(`SELECT storage_removed_at FROM upload_sessions WHERE id = $1`, [id])).rows[0].storage_removed_at;
  // القاعدة مشتركة: جلسات فاشلة قديمة من ملفات أخرى تسبق جلسة الاختبار، فتُعاد الدفعات حتى تُعالج أو تنفد المحاولات
  const retryUntil = async (id: string) => {
    for (let i = 0; i < 20 && (await removedAt(id)) === null; i++) if ((await reconciler.retryRemovals(500)) === 0) break;
  };

  /** جلسة فشلت بالسبب المعطى منذ secondsAgo ولم يُؤكَّد حذفها: محفّز updated_at يُتجاوز في هذه المعاملة وحدها. */
  const failedAgo = async (reason: string, secondsAgo: number) => {
    const s = await stale();
    const client = await h.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL session_replication_role = replica`);
      await client.query(
        `UPDATE upload_sessions SET state = 'failed', failure_reason = $2, updated_at = now() - make_interval(secs => $3) WHERE id = $1`,
        [s.id, reason, secondsAgo],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    return s;
  };

  it('a removal that succeeds is confirmed (storage_removed_at); a failed session not yet confirmed is retried until storage answers', async () => {
    const expired = await stale({ expiresInSeconds: -10 });
    await drain();
    expect(await removedAt(expired.id)).not.toBeNull();

    const s = await failedAgo('checksum_mismatch', h.config.UPLOAD_RECONCILE_STALE_SECONDS + 60);
    storage.removeFails = true;
    await reconciler.retryRemovals(500);
    expect(await removedAt(s.id)).toBeNull();
    storage.removeFails = false;
    await retryUntil(s.id);
    expect(await removedAt(s.id)).not.toBeNull();
    expect(storage.removed).toContain(`tus/${s.id}`);
  });

  // ملحق 2026-12-10 على ADR 0006: الحذف لما يدل على ملف غير صالح أو متروك وحده؛ storage_error لا يدل على أيهما
  it('keeps the object of a session failed on storage_error for the grace period; invalid or abandoned ones go after the stale delay', async () => {
    expect(h.config.UPLOAD_STORAGE_ERROR_GRACE_SECONDS).toBe(7 * 24 * 3600);
    const staleSeconds = h.config.UPLOAD_RECONCILE_STALE_SECONDS + 60;
    const withinGrace = await failedAgo('storage_error', staleSeconds);
    const pastGrace = await failedAgo('storage_error', h.config.UPLOAD_STORAGE_ERROR_GRACE_SECONDS + 60);
    const others = await Promise.all(['aborted', 'expired', 'checksum_mismatch', 'invalid_file'].map((reason) => failedAgo(reason, staleSeconds)));
    for (const s of [pastGrace, ...others]) await retryUntil(s.id);
    for (const s of [pastGrace, ...others]) {
      expect(await removedAt(s.id)).not.toBeNull();
      expect(storage.removed).toContain(`tus/${s.id}`);
    }
    await reconciler.retryRemovals(500);
    expect(await removedAt(withinGrace.id)).toBeNull();
    expect(storage.removed).not.toContain(`tus/${withinGrace.id}`);
    expect(await session(withinGrace.id)).toMatchObject({ state: 'failed', failure_reason: 'storage_error' });
  });

  it('a failed removal of the expired upload is logged only: the session still fails as expired', async () => {
    storage.removeFails = true;
    const expired = await stale({ expiresInSeconds: -10 });
    await drain();
    expect(await session(expired.id)).toMatchObject({ state: 'failed', failure_reason: 'expired' });
  });

  it('leaves fresh in_progress sessions alone', async () => {
    const fresh = await seedUploadSession(h, reporterId, { state: 'in_progress' });
    storage.keys.add(`tus/${fresh.id}`);
    await drain();
    expect((await session(fresh.id)).state).toBe('in_progress');
  });

  it('racing a late post-finish never receives the upload twice', async () => {
    const postFinish = (id: string) =>
      request(h.app.getHttpServer())
        .post(`/internal/tusd-hooks/${h.config.TUSD_HOOK_SECRET}`)
        .send({
          Type: 'post-finish',
          Event: {
            Upload: { ID: id, Size: 1000, Offset: 1000, MetaData: { upload_session_id: id }, Storage: { Type: 's3store', Bucket: 'uploads', Key: `tus/${id}` } },
            HTTPRequest: { Method: 'PATCH', URI: `/files/${id}`, Header: {} },
          },
        });
    for (let round = 0; round < 8; round++) {
      const s = await stale();
      storage.keys.add(`tus/${s.id}`);
      // الترتيب يتبدل بين الجولات: مرة تبدأ المكنسة ومرة الخطّاف
      const [first, second] = round % 2 ? [() => postFinish(s.id).expect(200), () => reconciler.reconcileBatch(500)] : [() => reconciler.reconcileBatch(500), () => postFinish(s.id).expect(200)];
      await Promise.all([first(), second()]);
      expect((await session(s.id)).state).toBe('completed');
      expect(await events(s.id)).toEqual(['upload.original_received']);
      const { rows } = await h.pool.query(`SELECT count(*)::int AS n FROM material_transitions WHERE material_id = $1 AND to_state = 'original_received'`, [s.materialId]);
      expect(rows[0].n).toBe(1);
    }
  });

  it('a storage outage changes nothing and does not throw', async () => {
    const s = await stale();
    storage.keys.add(`tus/${s.id}`);
    storage.failing = true;
    await expect(reconciler.reconcileBatch(500)).resolves.toEqual({ received: 0, expired: 0, pending: 0 });
    expect((await session(s.id)).state).toBe('in_progress');
    storage.failing = false;
    await drain();
    expect((await session(s.id)).state).toBe('completed');
  });
});
