// قرار موزّع المعاينة في كل دورة (ADR 0092 وملحقاته)، بلا قاعدة ولا Redis: media-feeder.mjs يقرأ الحالة ثم يسأل هذه الدوال
// أيّ مهمة ثقيلة يجوز أن يعطيها، فتُختبر القواعد وحدها (infra/preview/test/feed-policy.test.mjs).
//
// المهمتان الثقيلتان لا تجتمعان (قرار المنسّق 2026-12-12، البند 7): نسخة القالب (media-render، 4096 MB) والفهم الآلي (ai-worker،
// 2560 MB). الموزّع وحده يضع أحداثهما على المعاينة (الخادم بالتحقق in_process لا ينشرها)، فلا يعطي نسخة والذكاء الاصطناعي في
// مهمة أو تنتظره مهمة، ولا يعطي الذكاء الاصطناعي مهمة ونسخة جارية أو تنتظر، ولا الاثنتين في دورة واحدة. فأسوأ ذروة متزامنة هي
// الأكبر منهما لا مجموعهما. وعامل الوسائط (النسخة الخفيفة، 1472 MB) خارج هذا الحساب كما كان.
//
// «يعمل» للذكاء الاصطناعي: حدث أخذه ولم يُقرّه منذ أقل من AI_STALE_MS، أو حدث ينتظر وللمجموعة مستهلك حيّ، أو حدث مؤجل في ai:retry
// (العامل يعيده بنفسه حين يحين). والعامل الذي توقف (لا مستهلك تواصل مع الطابور منذ AI_STALE_MS ولا مهمة حديثة) لا يحبس النسخ،
// ويبقى له حدث واحد ينتظره على الأكثر حتى يعود. ومجموعة غائبة (null) = العامل لم يُنشر أو لم يقلع بعد، فلا يُعطى ولا يحبس.
// والمستهلك يظهر في المجموعة عند أول قراءة (Redis 7.2+ ولو لم يقرأ شيئًا)، فمجموعة بلا مستهلك تُعطى أول حدث ولا تحبس النسخ.

export const GIB = 2 ** 30;
export const MIB = 2 ** 20;
// ميزانية القرص فوق الحد الأدنى: نسخة القالب حجم أصلها + 1 GiB (ADR 0091 البند 5)، والمسودة الآلية حجم أصلها + 1.5 GiB (مقاطعها
// ومقدمتها وخاتمتها ProRes والناتج والغلاف، ADR 0127)، والفهم الآلي النسخة الخفيفة وملفاته + 512 MiB.
export const RENDER_MARGIN = GIB;
export const PRODUCTION_MARGIN = 1.5 * GIB;
export const AI_MARGIN = 512 * MIB;
// أطول من أطول مهمة فهم متوقعة على المعاينة، وفوق مهلة الاستعادة في العامل (AI_CLAIM_IDLE_MS = 30 دقيقة).
export const AI_STALE_MS = 45 * 60 * 1000;

/** نسخة جارية أو تنتظر في مجموعة render (null = لا مجموعة). */
export function renderActive(render) {
  return render !== null && (render.waiting > 0 || render.in_progress > 0);
}

/** عامل الذكاء الاصطناعي حيّ: مهمة حديثة لم يُقرّها، أو مستهلك تواصل مع الطابور قبل أقل من المهلة. */
export function aiAlive(ai) {
  return ai !== null && (ai.in_progress > 0 || ai.consumer_idle_ms < AI_STALE_MS);
}

/** الذكاء الاصطناعي في مهمة أو ستأتيه مهمة: ما أخذه ولم يُقرّه، وما ينتظره وهو حيّ، وما أجّله في ai:retry. */
export function aiActive(ai, retry) {
  return aiAlive(ai) && (ai.in_progress > 0 || ai.waiting > 0 || retry > 0);
}

/** ميزانية القرص لنسخة: الحد الأدنى + حجم أصلها + هامشها (نسخة القالب 1 GiB، ويحمل الصف غيره إن احتاج). */
export const renderBudget = (minFree, row) => minFree + Number(row.size_bytes) + (row.margin ?? RENDER_MARGIN);
/** ميزانية القرص لمهمة فهم: الحد الأدنى + حجم النسخة الخفيفة + 512 MiB. */
export const aiBudget = (minFree, row) => minFree + Number(row.proxy_bytes) + AI_MARGIN;

/**
 * هل يجوز أن تُعطى نسخة في هذه الدورة؟ «ready» = نعم (نسخة تنتظر على الأكثر كما كان، والقرص يُفحص لكل صف عند الإعطاء).
 * render وai: حال المجموعتين ({waiting, in_progress[, consumer_idle_ms]}) أو null، retry: عدد ai:retry.
 */
export function renderGate({ rows, render, ai, retry }) {
  if (render === null) return "worker_not_ready";
  if (render.waiting > 0) return "worker_busy";
  if (rows > 0 && aiActive(ai, retry)) return "ai_running";
  return "ready";
}

/**
 * هل يجوز أن تُعطى مهمة فهم في هذه الدورة؟ لا شيء عند العامل (لا جارٍ ولا ينتظر ولا مؤجل)، ولا نسخة جارية أو تنتظر، ولا نسخة
 * أُعطيت في هذه الدورة (renderGiven). العامل المتوقف يُعطى حدثًا واحدًا ينتظره (ولا يحبس النسخ ما دام متوقفًا).
 */
export function aiGate({ rows, ai, retry, render, renderGiven }) {
  if (ai === null) return "worker_not_ready";
  if (ai.in_progress > 0 || ai.waiting > 0 || ai.stale > 0 || retry > 0) return "worker_busy";
  if (rows > 0 && (renderGiven || renderActive(render))) return "render_running";
  return "ready";
}
