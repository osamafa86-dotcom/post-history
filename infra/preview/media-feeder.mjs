// موزّع مهام عامل الوسائط على المعاينة الخفيفة (ADR 0092)، داخل صورة الخادم (pg وioredis من اعتمادياته):
//   node preview/media-feeder.mjs --loop    # الخدمة media-feeder: دورة كل MEDIA_FEED_INTERVAL_S ثانية
//   node preview/media-feeder.mjs --once    # دورة واحدة تطبع أعدادها (backfill-media.sh)
// الخادم يبقى المتحقق (UPLOAD_VERIFIER=in_process) فلا تنكسر الصور ولا يتوقف الرفع إن توقف العامل. الموزّع يجد الأصول
// المتحققة من نوع فيديو بلا نسخة خفيفة متحققة، العاجل أولًا، ويضع لكل منها حدث upload.original_received على media:events
// (الطابور الداخلي نفسه): العامل يجد الجلسة verified فيسلك مسار الاستئناف (ينزّل الأصل ويطابق بصمته المسجلة ثم يبني
// النسخة الخفيفة والمصغّرات ويسجّلها عبر /internal/media). متكرر بأمان:
// - حدث واحد ينتظر على الأكثر: لا يُضاف جديد ما دام في الطابور ما لم يأخذه العامل؛
// - مفتاح media:feed:<الجلسة> (NX، يعيش MEDIA_FEED_RETRY_S) يمنع تكرار الجلسة، وما نُقل إلى media:dead لا يُعاد؛
// - حارس القرص: لا مهمة جديدة والمساحة الحرة على قرص الحجوم (MEDIA_DISK_PATH) دون MEDIA_MIN_FREE_GIB، فتبقى المادة
//   معلّقة في القاعدة وتُعاد في الدورة التالية حين تتسع المساحة.
// - الأصل الذي له نسخته الخفيفة ولا بيانات فنية له (عولج قبل أن يسجّل الخادم فحص العامل، ملحق ADR 0092) يُعطى مرة بعد
//   الأصول التي بلا نسخة، بمفتاح media:feed:probe:<الجلسة>: العامل يعيد فحصه فيسجّل الخادم بياناته، ويسجّل النسخة
//   الموجودة كما هي بلا ترميز جديد.
// ونسخ قالب «مواد متداولة» (ADR 0091، ملحق ADR 0092): الخادم لا ينشر render.requested إلى Redis مع in_process، فالموزّع
// يعطي حاوية media-render النسخة المطلوبة (requested) الأقدم على media:renders، بالقواعد نفسها (حدث واحد ينتظر على الأكثر،
// ومفتاح media:feed:render:<النسخة>، وما في media:dead لا يُعاد)، وحارس قرص لكل مهمة: ميزانية ADR 0091 (حجم الأصل + 1 GiB)
// فوق MEDIA_MIN_FREE_GIB، وإلا تبقى requested وتُعاد في الدورة التالية.
// والمسودات الآلية (ADR 0127، ملحق ADR 0092 بتاريخ 2026-12-12) على الطابور نفسه بالقواعد نفسها: حدث production.requested
// بالمعرّفات وحدها لكل مسودة requested، ومفتاح media:feed:production:<المسودة>، وميزانية قرصها حجم الأصل + 1.5 GiB. ما طلبه شخص
// (نسخة قالب أو مسودة عند الطلب) قبل الآلي، ثم الأقدم.
// والفهم الآلي (قرار المنسّق 2026-12-12، ملحق ADR 0092): لكل أصل فيديو متحقق له نسخته الخفيفة المتحققة ولا فهم مسجّلًا له
// (material_understandings)، العاجل أولًا، حدث upload.verified على media:events كما ينشره الخادم مع العامل الخارجي؛ مجموعة ai
// وحدها تأخذه (عامل الوسائط يتجاهله). فيُفهم ما تحقق قبل العامل أيضًا (المجموعة تبدأ من آخر الدفق). مفتاح media:feed:ai:<الملف>،
// وما في ai:dead لا يُعاد، ولا مهمة والعامل في مهمة أو ينتظره حدث أو في ai:retry شيء، وحارس قرص (النسخة الخفيفة + 512 MiB).
// والمهمتان الثقيلتان لا تجتمعان (feed-policy.mjs): لا نسخة والذكاء الاصطناعي يعمل، ولا فهم ونسخة جارية أو تنتظر.
// السجل أعداد فقط: لا معرّف ولا عنوان ولا اسم ملف.
import { randomUUID } from "node:crypto";
import { statfsSync, writeFileSync } from "node:fs";
import pg from "pg";
import Redis from "ioredis";
import { AI_STALE_MS, GIB, MIB, PRODUCTION_MARGIN, aiAlive, aiBudget, aiGate, renderBudget, renderGate } from "./feed-policy.mjs";

const STREAM = "media:events", GROUP = "media", DEAD = "media:dead";
const RENDER_STREAM = "media:renders", RENDER_GROUP = "render";
const AI_GROUP = "ai", AI_DEAD = "ai:dead", AI_RETRY = "ai:retry";
const env = process.env;
const minFree = Number(env.MEDIA_MIN_FREE_GIB ?? 8) * GIB;
const diskPath = env.MEDIA_DISK_PATH ?? "/disk";
const intervalMs = Number(env.MEDIA_FEED_INTERVAL_S ?? 10) * 1000;
const retryS = Number(env.MEDIA_FEED_RETRY_S ?? 86400);
// تُلمس بعد كل دورة تكتمل؛ فحص صحة الخدمة يقرأ عمرها (الدورة كل MEDIA_FEED_INTERVAL_S ثانية).
const heartbeat = env.MEDIA_FEED_HEARTBEAT;
const mode = process.argv[2];
if (!["--loop", "--once"].includes(mode) || !(minFree > 0) || !(intervalMs >= 1000) || !(retryS >= 60)) {
  console.error("usage: media-feeder.mjs --loop|--once (MEDIA_MIN_FREE_GIB > 0, MEDIA_FEED_INTERVAL_S >= 1, MEDIA_FEED_RETRY_S >= 60)");
  process.exit(2);
}
const say = (fields) => console.log(JSON.stringify({ logger: "media_feeder", ...fields }));

// أصل متحقق لمادة، ملفه verified، فيديو أو بلا نوع معلن أو صورة JPEG أو PNG (مسار الصور في العامل، ملحق ADR 0092: مصغّرة
// واحدة بلا نسخة خفيفة)، وليس له مشتقّه المتحقق من الخادم: النسخة الخفيفة للفيديو، والمصغّرة للصورة (`has_proxy` يحمل
// المعنيين)؛ أو له ولا بيانات فنية له (probe). ما بلا مشتق أولًا، ثم العاجل (ADR 0075)، ثم الأقدم تحققًا. بقية الصور (HEIC وRAW)
// أصول بلا معاينة لا تُعطى للعامل. وأصل فحصه العامل فلم يقرأه (`media_check = 'invalid'`، ملحق (ب) على ADR 0092) لا يُعطى له
// من جديد: لا مشتق سيُصنع له.
const ELIGIBLE = `
  SELECT * FROM (
    SELECT us.id AS session_id, us.material_id, m.priority, f.verified_at,
           EXISTS (SELECT 1 FROM material_files d
                   WHERE d.derived_from_id = f.id AND d.state = 'verified'
                     AND d.kind = CASE WHEN f.mime_type IN ('image/jpeg', 'image/png') THEN 'thumbnail' ELSE 'proxy' END) AS has_proxy,
           (f.technical IS NULL OR f.duration_ms IS NULL) AS unprobed
    FROM upload_sessions us
    JOIN material_files f ON f.id = us.file_id AND f.state = 'verified'
    JOIN materials m ON m.id = us.material_id
    WHERE us.kind = 'original' AND us.state = 'verified'
      AND f.media_check IS NULL
      AND (f.mime_type IS NULL OR f.mime_type LIKE 'video/%' OR f.mime_type IN ('image/jpeg', 'image/png'))
  ) x
  WHERE NOT has_proxy OR unprobed
  ORDER BY has_proxy, (priority = 'urgent') DESC, verified_at, session_id`;

// نسخ القالب والمسودات المطلوبة التي لم يلتقطها media-render، بحجم أصلها المتحقق (ميزانية القرص): ما طلبه شخص أولًا، ثم الأقدم.
const RENDERS = `
  SELECT * FROM (
    SELECT 'render' AS job, r.id, r.material_id, r.source_file_id, r.requested_by, NULL::text AS trigger,
           coalesce(f.size_bytes, 0) AS size_bytes, r.requested_at
    FROM material_renders r JOIN material_files f ON f.id = r.source_file_id
    WHERE r.state = 'requested'
    UNION ALL
    SELECT 'production', d.id, d.material_id, d.source_file_id, d.requested_by, d.trigger, coalesce(f.size_bytes, 0), d.requested_at
    FROM production_drafts d JOIN material_files f ON f.id = d.source_file_id
    WHERE d.state = 'requested'
  ) x
  ORDER BY (trigger = 'auto') IS TRUE, requested_at, id`;

// أصول الفيديو المتحققة التي صنع العامل نسختها الخفيفة ولم يُسجَّل فهمها بعد (مصدر الفهم النسخة الخفيفة، ADR 0020)، العاجل أولًا
// ثم الأقدم تحققًا. الأصل الذي فحصه العامل فلم يقرأه (media_check) لا نسخة له أصلًا.
const UNDERSTAND = `
  SELECT f.id AS file_id, f.material_id, us.id AS session_id, coalesce(p.size_bytes, 0) AS proxy_bytes
  FROM material_files f
  JOIN upload_sessions us ON us.file_id = f.id AND us.kind = 'original' AND us.state = 'verified'
  JOIN materials m ON m.id = f.material_id
  JOIN material_files p ON p.derived_from_id = f.id AND p.kind = 'proxy' AND p.state = 'verified'
  WHERE f.state = 'verified' AND f.media_check IS NULL
    AND NOT EXISTS (SELECT 1 FROM material_understandings u WHERE u.file_id = f.id)
  ORDER BY (m.priority = 'urgent') DESC, f.verified_at, f.id`;

const fields = (flat) => Object.fromEntries(Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]]));

/** ما في الطابور لعامله: ما لم يأخذه بعد، وما أخذه ولم يُقرّه. null = العامل لم ينشئ مجموعته بعد. */
async function backlog(r, stream = STREAM, group = GROUP) {
  let groups;
  try {
    groups = (await r.xinfo("GROUPS", stream)).map(fields);
  } catch {
    return null;
  }
  const g = groups.find((x) => x.name === group);
  if (!g) return null;
  const next = await r.xrange(stream, `(${g["last-delivered-id"]}`, "+", "COUNT", 1);
  return { waiting: next.length, in_progress: Number(g.pending) };
}

/** حال مجموعة ai: ما ينتظر، وما أخذه ولم يُقرّه منذ أقل من AI_STALE_MS (والأقدم stale)، وأقل خمول لمستهلكيها. */
async function aiBacklog(r) {
  const b = await backlog(r, STREAM, AI_GROUP);
  if (b === null) return null;
  let idle = Infinity, stale = 0;
  try {
    for (const c of (await r.xinfo("CONSUMERS", STREAM, AI_GROUP)).map(fields)) idle = Math.min(idle, Number(c.idle));
  } catch {
    /* لا مستهلك بعد: يبقى Infinity */
  }
  if (b.in_progress > 0) stale = (await r.xpending(STREAM, AI_GROUP, "IDLE", AI_STALE_MS, "-", "+", 100)).length;
  return { waiting: b.waiting, in_progress: Math.max(0, b.in_progress - stale), stale, consumer_idle_ms: idle };
}

/** الجلسات والنسخ التي عزلها العاملان في media:dead، والأصول التي عزلها عامل الذكاء الاصطناعي في ai:dead: لا تُعاد آليًا. */
async function deadIds(r) {
  const sessions = new Set(), renders = new Set(), files = new Set();
  const read = async (stream, each) => {
    for (const [, flat] of await r.xrange(stream, "-", "+")) {
      try {
        each(JSON.parse(fields(flat).event ?? "{}")?.payload ?? {});
      } catch {
        /* حدث تالف في الموتى لا يخص الموزّع */
      }
    }
  };
  await read(DEAD, (p) => {
    if (p.upload_session_id) sessions.add(p.upload_session_id);
    if (p.render_id) renders.add(p.render_id);
    if (p.production_id) renders.add(p.production_id);
  });
  await read(AI_DEAD, (p) => {
    if (p.file_id) files.add(p.file_id);
  });
  return { sessions, renders, files };
}

async function enqueue(r, row) {
  const key = row.has_proxy ? `media:feed:probe:${row.session_id}` : `media:feed:${row.session_id}`;
  if ((await r.set(key, "1", "EX", retryS, "NX")) !== "OK") return false;
  const event = {
    id: `feed-${randomUUID()}`, type: "upload.original_received", aggregate_type: "upload", aggregate_id: row.session_id,
    occurred_at: new Date().toISOString(), payload: { material_id: row.material_id, upload_session_id: row.session_id, kind: "original" },
  };
  try {
    await r.xadd(STREAM, "MAXLEN", "~", "1000", "*", "event_id", event.id, "event", JSON.stringify(event));
  } catch (err) {
    await r.del(key).catch(() => {});
    throw err;
  }
  return true;
}

// حدث render.requested أو production.requested كما ينشره الخادم مع العامل الخارجي (المعرّفات وحدها، outbox-event.json)؛ العامل
// يقرأ المعاملات من /internal/media/renders أو /internal/media/productions.
async function enqueueRender(r, row) {
  const key = `media:feed:${row.job}:${row.id}`;
  if ((await r.set(key, "1", "EX", retryS, "NX")) !== "OK") return false;
  const payload = row.job === "production"
    ? { material_id: row.material_id, production_id: row.id, source_file_id: row.source_file_id, trigger: row.trigger,
        ...(row.requested_by ? { requested_by: row.requested_by } : {}) }
    : { material_id: row.material_id, render_id: row.id, source_file_id: row.source_file_id, requested_by: row.requested_by };
  const event = {
    id: `feed-${randomUUID()}`, type: `${row.job}.requested`, aggregate_type: "material", aggregate_id: row.material_id,
    occurred_at: new Date().toISOString(), payload,
  };
  try {
    await r.xadd(RENDER_STREAM, "MAXLEN", "~", "1000", "*", "event_id", event.id, "event", JSON.stringify(event));
  } catch (err) {
    await r.del(key).catch(() => {});
    throw err;
  }
  return true;
}

// حدث upload.verified كما ينشره الخادم مع العامل الخارجي (outbox-event.json): مجموعة ai وحدها تأخذه، والعامل يقرأ النسخة الخفيفة.
async function enqueueAi(r, row) {
  const key = `media:feed:ai:${row.file_id}`;
  if ((await r.set(key, "1", "EX", retryS, "NX")) !== "OK") return false;
  const event = {
    id: `feed-${randomUUID()}`, type: "upload.verified", aggregate_type: "upload", aggregate_id: row.session_id,
    occurred_at: new Date().toISOString(),
    payload: { material_id: row.material_id, upload_session_id: row.session_id, file_id: row.file_id, kind: "original" },
  };
  try {
    await r.xadd(STREAM, "MAXLEN", "~", "1000", "*", "event_id", event.id, "event", JSON.stringify(event));
  } catch (err) {
    await r.del(key).catch(() => {});
    throw err;
  }
  return true;
}

/** نسخة واحدة على الأكثر لحاوية media-render، والقرص يتسع لميزانيتها فوق الحد الأدنى، ولا فهم آلي يعمل؛ الأعداد وحدها. */
async function renderCycle(db, r, ctx) {
  const rows = (await db.query(RENDERS)).rows.filter((x) => !ctx.dead.renders.has(x.id))
    .map((x) => (x.job === "production" ? { ...x, margin: PRODUCTION_MARGIN } : x));
  const b = ctx.render;
  const stats = {
    eligible: rows.length, waiting: b?.waiting ?? 0, in_progress: b?.in_progress ?? 0, enqueued: 0,
    need_mb: Math.floor((rows.length ? renderBudget(minFree, rows[0]) : minFree + GIB) / MIB),
    state: renderGate({ rows: rows.length, render: b, ai: ctx.aiGroup, retry: ctx.retry }),
  };
  if (stats.state !== "ready") return stats;
  for (const row of rows) {
    const budget = renderBudget(minFree, row);
    stats.need_mb = Math.floor(budget / MIB);
    if (ctx.free < budget) {
      stats.state = "paused_low_disk";
      break;
    }
    if (await enqueueRender(r, row)) {
      stats.enqueued = 1;
      break;
    }
  }
  return stats;
}

/** مهمة فهم واحدة على الأكثر لعامل الذكاء الاصطناعي، بالقواعد في feed-policy.mjs؛ الأعداد وحدها. */
async function aiCycle(db, r, ctx, renderGiven) {
  const a = ctx.aiGroup;
  const stats = {
    eligible: 0, waiting: a?.waiting ?? 0, in_progress: a?.in_progress ?? 0, stale: a?.stale ?? 0, retry: ctx.retry, alive: aiAlive(a),
    dead: ctx.dead.files.size, enqueued: 0, need_mb: Math.floor(aiBudget(minFree, { proxy_bytes: 0 }) / MIB), state: "worker_not_ready",
  };
  if (a === null) return stats;
  const rows = (await db.query(UNDERSTAND)).rows.filter((x) => !ctx.dead.files.has(x.file_id));
  stats.eligible = rows.length;
  stats.state = aiGate({ rows: rows.length, ai: a, retry: ctx.retry, render: ctx.render, renderGiven });
  if (stats.state !== "ready") return stats;
  for (const row of rows) {
    const budget = aiBudget(minFree, row);
    stats.need_mb = Math.floor(budget / MIB);
    if (ctx.free < budget) {
      stats.state = "paused_low_disk";
      break;
    }
    if (await enqueueAi(r, row)) {
      stats.enqueued = 1;
      break;
    }
  }
  return stats;
}

function freeBytes() {
  const s = statfsSync(diskPath);
  return s.bavail * s.bsize;
}

let lastState = "", lastRenderState = "", lastAiState = "";
async function cycle(db, r) {
  // الحال كلها قبل أي إعطاء: ما يضعه الموزّع في هذه الدورة لا يُحسب على المجموعة الأخرى قبل أن تقرأه.
  const free = freeBytes();
  const dead = await deadIds(r);
  const b = await backlog(r);
  const ctx = { free, dead, render: await backlog(r, RENDER_STREAM, RENDER_GROUP), aiGroup: await aiBacklog(r), retry: await r.zcard(AI_RETRY) };
  const rows = (await db.query(ELIGIBLE)).rows.filter((x) => !dead.sessions.has(x.session_id));
  const stats = {
    eligible: rows.length, waiting: b?.waiting ?? 0, in_progress: b?.in_progress ?? 0,
    dead: dead.sessions.size + dead.renders.size + dead.files.size, enqueued: 0,
    free_mb: Math.floor(free / MIB), min_free_mb: Math.floor(minFree / MIB),
    state: free < minFree ? "paused_low_disk" : b === null ? "worker_not_ready" : b.waiting > 0 ? "worker_busy" : "ready",
  };
  if (stats.state === "ready") {
    for (const row of rows) {
      if (await enqueue(r, row)) {
        stats.enqueued = 1;
        break;
      }
    }
  }
  stats.renders = await renderCycle(db, r, ctx);
  const ai = await aiCycle(db, r, ctx, stats.renders.enqueued > 0);
  Object.assign(stats, { ai });
  const rs = stats.renders.state, as = ai.state;
  // الحلقة تسجّل عند التغيّر وحده (إيقاف القرص واستئنافه، وكل حدث جديد)، والدورة الواحدة تطبع دائمًا
  const changed = (s, last) => s !== last && s !== "worker_busy";
  if (mode === "--once" || stats.enqueued || stats.renders.enqueued || ai.enqueued || changed(stats.state, lastState)
      || changed(rs, lastRenderState) || changed(as, lastAiState)) {
    const low = [stats.state === "paused_low_disk" && "media job", rs === "paused_low_disk" && "render",
                 as === "paused_low_disk" && "understanding job"].filter(Boolean);
    say({ msg: low.length ? `free disk under the threshold: no new ${low.join(" or ")}` : "media feed", ...stats });
  }
  lastState = stats.state;
  lastRenderState = rs;
  lastAiState = as;
  return stats;
}

// مجمّع باتصال واحد يعيد الاتصال بعد إعادة تشغيل القاعدة؛ وأخطاء الاتصال الخاملة لا تُسقط العملية
const db = new pg.Pool({ connectionString: env.DATABASE_URL, max: 1, idleTimeoutMillis: 30000 });
db.on("error", () => {});
const r = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
r.on("error", () => {});
let stopped = false;
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => { stopped = true; });
if (mode === "--once") {
  try {
    await cycle(db, r);
  } finally {
    await db.end();
    r.disconnect();
  }
} else {
  say({ msg: "media feeder started", interval_s: intervalMs / 1000, min_free_mb: Math.floor(minFree / MIB) });
  while (!stopped) {
    try {
      await cycle(db, r);
      if (heartbeat) {
        try {
          writeFileSync(heartbeat, `${Date.now()}\n`);
        } catch {
          /* لا ملف: فحص الصحة يبلّغ عنه، والدورة نفسها تمت */
        }
      }
    } catch (err) {
      // اسم الخطأ وحده: رسائل الأخطاء قد تحمل قيمًا
      say({ msg: "media feed cycle failed", error: err?.name ?? "Error" });
    }
    for (let waited = 0; waited < intervalMs && !stopped; waited += 500) await new Promise((res) => setTimeout(res, 500));
  }
  await db.end().catch(() => {});
  r.disconnect();
}
