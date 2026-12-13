import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import request from 'supertest';
import type { ObjectStorage } from '../../src/verification/object-storage';
import { ensureForm, type Harness, loginAs } from './harness';

export type Actor = Awaited<ReturnType<typeof loginAs>>;

/** تخزين في الذاكرة: الحجم والمحتوى لكل مفتاح، وروابط موقّعة شكلية. */
export class MemoryStorage implements ObjectStorage {
  objects = new Map<string, Buffer>();
  sizes = new Map<string, number>();
  put(key: string, bytes: Buffer): void {
    this.objects.set(key, bytes);
    this.sizes.set(key, bytes.length);
  }
  async head(_bucket: string, key: string) {
    const size = this.sizes.get(key);
    return size === undefined ? null : { size };
  }
  async read(_bucket: string, key: string): Promise<Readable> {
    const b = this.objects.get(key);
    if (!b) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    return Readable.from([b]);
  }
  presignGet(bucket: string, key: string, _ttl?: number, _now?: Date, download?: string): string {
    return `https://storage.test/${bucket}/${key}?X-Amz-Expires=600${download ? `&response-content-disposition=${encodeURIComponent(download)}` : ''}`;
  }
}

// العنوان والمدينة كناريان: لا يظهران في حدث ولا إشعار ولا تدقيق (ADR 0127)
export const TITLE = 'عنوان كناري للمسودة الآلية';
export const CITY = 'مدينة تجريبية';
export const GOVERNORATE = 'دير البلح';
// كلمات التفريغ كناري أيضًا: تعبر إلى media-render في سطور الترجمة وحدها
export const SPOKEN = ['زيزفون', 'سنديان', 'قرنفل', 'ياسمين', 'نرجس', 'خزامى', 'بنفسج', 'أقحوان'];

/** تفريغ v1 بتوقيت الكلمات كما يكتبه العامل (بمخطط contracts/schemas/transcript.json): جملة واحدة من الثانية 10 بفواصل 0.2 ث. */
export function transcriptDoc(durationS = 60, sourceId = '00000000-0000-4000-8000-000000000000') {
  const words = SPOKEN.map((text, i) => ({ start: 10 + i * 0.6, end: 10 + i * 0.6 + 0.4, text, probability: 0.9 }));
  return {
    format_version: 1,
    status: 'draft',
    language: 'ar',
    route: 'local',
    duration_s: durationS,
    start_pts_us: 0,
    source: { file_id: sourceId, from: 'proxy-480p.mp4' },
    engine: { name: 'faster-whisper', compute_type: 'int8', beam_size: 5, vad: 'silero', word_timestamps: true },
    segments: [{ start: words[0]!.start, end: words[words.length - 1]!.end, text: SPOKEN.join(' '), words }],
  };
}

/** قائمة لقطات v2 كل 5 ث (بمخطط contracts/schemas/shots.json)؛ `exposure` لكل اللقطات (سليمة افتراضيًا). */
export function shotsDoc(durationS = 60, exposure: 'ok' | 'black' = 'ok', sourceId = '00000000-0000-4000-8000-000000000000') {
  const shots = [];
  for (let i = 0, t = 0; t < durationS; i += 1, t += 5) {
    const end = Math.min(durationS, t + 5);
    shots.push({
      index: i,
      start: t,
      end,
      duration: end - t,
      quality: { shake_px: 0.5, shaky: false, silent_ratio: 0, duplicate_of: null, sharpness: 300 + i, blurry: false, luma_mean: exposure === 'black' ? 2 : 120, clip_low: 0, clip_high: 0, exposure, audio_rms_dbfs: -20, audio_peak_dbfs: -3 },
    });
  }
  return {
    format_version: 2,
    status: 'draft',
    route: 'local',
    source: { file_id: sourceId, from: 'proxy-480p.mp4' },
    detector: { name: 'pyscenedetect-content', threshold: 27, min_shot_s: 0.5, analysis_width: 256, average_rate: 25, frames: durationS * 25 },
    shots,
    silences: [],
  };
}

export function productionFixtures(h: Harness, storage: MemoryStorage, tokens: { media: string; ai: string }) {
  const http = () => request(h.app.getHttpServer());
  const as = (a: Actor) => ({
    get: (url: string) => http().get(`/v1${url}`).set('Authorization', `Bearer ${a.token}`),
    post: (url: string, body: object, key: string = randomUUID()) => http().post(`/v1${url}`).set('Authorization', `Bearer ${a.token}`).set('Idempotency-Key', key).send(body),
  });
  const worker = {
    get: (url: string, token = tokens.media) => http().get(`/internal/media${url}`).set('Authorization', `Bearer ${token}`),
    post: (url: string, body?: object, token = tokens.media) => http().post(`/internal/media${url}`).set('Authorization', `Bearer ${token}`).send(body ?? {}),
  };

  /** مادة بعنوان كناري؛ الحساسية «لم تُحدَّد» ما لم تُعطَ. */
  const material = async (reporter: Actor, over: { sensitivity?: { minors: boolean; injured: boolean; graphic: boolean } | null; priority?: string } = {}) => {
    await ensureForm(h);
    const res = await as(reporter)
      .post('/materials', {
        title: TITLE,
        material_types: ['report'],
        governorate: GOVERNORATE,
        city: CITY,
        priority: over.priority ?? 'normal',
        display_name: { mode: 'network' },
        form_version: 1,
        dynamic_fields: {},
      })
      .expect(201);
    const id = res.body.id as string;
    const s = over.sensitivity === undefined ? null : over.sensitivity;
    await h.pool.query(`UPDATE materials SET sensitivity_minors = $2, sensitivity_injured = $3, sensitivity_graphic = $4 WHERE id = $1`, [
      id,
      s?.minors ?? null,
      s?.injured ?? null,
      s?.graphic ?? null,
    ]);
    return id;
  };

  /** أصل فيديو متحقق كما يتركه عامل الوسائط. */
  const original = async (materialId: string, f: { durationMs?: number; video?: boolean } = {}) => {
    const technical = f.video === false ? { container: 'mp4', audio_codec: 'aac' } : { container: 'mp4', video_codec: 'h264' };
    const { rows } = await h.pool.query<{ id: string }>(
      `INSERT INTO material_files (material_id, kind, state, size_bytes, sha256, storage_key, duration_ms, start_pts_us, technical)
       VALUES ($1, 'original', 'received', 5000, $2, $3, $4, 0, $5) RETURNING id`,
      [materialId, randomBytes(32), `tus/${randomUUID()}`, f.durationMs ?? 60_000, technical],
    );
    await h.pool.query(`UPDATE material_files SET state = 'verified', verified_at = now() WHERE id = $1`, [rows[0]!.id]);
    return rows[0]!.id;
  };

  const setStates = (id: string, editorial: string, rights = 'unknown') =>
    h.pool.query(`UPDATE materials SET editorial_state = $2, rights_state = $3 WHERE id = $1`, [id, editorial, rights]);

  /** يسجّل مشتقًا JSON برمز عامل الذكاء الاصطناعي بعد وضعه في التخزين؛ يعيد معرّفه. */
  const derive = async (materialId: string, source: string, kind: 'transcript' | 'shots', doc: object) => {
    const bytes = Buffer.from(JSON.stringify(doc));
    const key = `derived/${materialId}/${source}/${kind === 'shots' ? 'shots' : 'transcript'}.json`;
    storage.put(key, bytes);
    const res = await worker
      .post(
        `/files/${source}/derivatives`,
        {
          kind,
          storage_key: key,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          size_bytes: bytes.length,
          mime_type: 'application/json',
          technical: { duration_ms: 60_000, start_pts_us: 0 },
        },
        tokens.ai,
      )
      .expect(200);
    return { id: res.body.file_id as string, key };
  };

  /** فهم الأصل كما يتركه عامل الذكاء الاصطناعي: التفريغ (إن وُجد) واللقطات ثم البلاغ. */
  const understand = async (
    materialId: string,
    source: string,
    opts: { transcript?: 'ready' | 'no_audio' | 'disabled' | 'failed'; shots?: 'ready' | 'failed'; exposure?: 'ok' | 'black'; durationS?: number } = {},
  ) => {
    const transcript = opts.transcript ?? 'ready';
    const t = transcript === 'ready' ? await derive(materialId, source, 'transcript', transcriptDoc(opts.durationS, source)) : undefined;
    const s = (opts.shots ?? 'ready') === 'ready' ? await derive(materialId, source, 'shots', shotsDoc(opts.durationS, opts.exposure, source)) : undefined;
    await worker.post(`/files/${source}/understanding`, { transcript, shots: opts.shots ?? 'ready' }, tokens.ai).expect(204);
    return { transcript: t, shots: s };
  };

  /** مادة مقبولة بأصل مفهوم، جاهزة للمسودة. */
  const ready = async (reporter: Actor, over: Parameters<typeof material>[1] & Parameters<typeof understand>[2] = {}) => {
    const id = await material(reporter, over);
    const source = await original(id, { durationMs: (over.durationS ?? 60) * 1000 });
    await setStates(id, 'accepted');
    const files = await understand(id, source, over);
    return { id, source, ...files };
  };

  /** يكمل المسودة كما يفعل media-render: الالتقاط ثم الملف والغلاف تحت مسارها. */
  const complete = async (d: { id: string; material_id: string; source_file_id: string; template: string }, sha = 'a') => {
    await worker.post(`/productions/${d.id}/start`).expect(204);
    const prefix = `derived/${d.material_id}/${d.source_file_id}/productions/${d.id}/`;
    const video = `${prefix}${d.template === 'news_report' ? 'news_report-horizontal' : 'vertical_story-vertical'}.mp4`;
    const cover = `${prefix}cover-${d.template === 'news_report' ? 'horizontal' : 'vertical'}.jpg`;
    storage.sizes.set(video, 8192);
    storage.sizes.set(cover, 512);
    return worker.post(`/productions/${d.id}/completion`, completion(video, cover, sha)).expect(200);
  };

  const completion = (video: string, cover: string | null, sha = 'a') => ({
    video: {
      storage_key: video,
      sha256: sha.repeat(64),
      size_bytes: 8192,
      mime_type: 'video/mp4',
      technical: { duration_ms: 44_120, start_pts_us: 0, width: 1080, height: 1920, video_codec: 'h264', audio_codec: 'aac', container: 'mp4' },
    },
    ...(cover ? { cover: { storage_key: cover, sha256: 'c'.repeat(64), size_bytes: 512, mime_type: 'image/jpeg', technical: { width: 1080, height: 1920 } } } : {}),
    loudness: { integrated_lufs: -14.02, true_peak_dbtp: -1.3, loudness_range_lu: 6.1, normalized: true },
  });

  const events = async (productionId: string) =>
    (
      await h.pool.query<{ type: string; payload: Record<string, unknown>; actor_id: string | null }>(
        `SELECT type, payload, actor_id FROM outbox_events WHERE payload->>'production_id' = $1 ORDER BY id`,
        [productionId],
      )
    ).rows;

  const audits = async (productionId: string) =>
    (
      await h.pool.query<{ action: string; actor_id: string | null; target_id: string; details: Record<string, unknown> }>(
        `SELECT action, actor_id, target_id, details FROM audit_log WHERE details->>'production_id' = $1 ORDER BY id`,
        [productionId],
      )
    ).rows;

  return { http, as, worker, material, original, setStates, derive, understand, ready, complete, completion, events, audits };
}
