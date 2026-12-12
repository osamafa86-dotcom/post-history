import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import type { Me, ProductionDraft } from "@/lib/types";
import { hasRole } from "@/lib/review";
import { uuid } from "@/lib/query";
import { decisionInput, draftInput, productionDetails, productionRoles, safeDraft, safeEdl, safeUnderstanding, soundbiteSpeech, speechLimits, speechRoles } from "@/lib/production-policy";
import { requireOk, type Api } from "./auth";
import type { WebConfig } from "./config";
import { WebError } from "./errors";
import { checkLink, streamSigned } from "./media";

const privateHeaders = { "Cache-Control": "private, no-store, max-age=0", "Pragma": "no-cache", "Vary": "Cookie" };
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: privateHeaders });

function allowed(me: Me, materialId: string, productionId?: string) {
  if (!uuid.test(materialId) || (productionId !== undefined && !uuid.test(productionId))) throw new WebError(404, "request_failed");
  if (!hasRole(me, ...productionRoles)) throw new WebError(403, "request_failed");
}

/** رموز المسودة الثلاثة تمرّ برمزها، و`production_not_allowed` بشروطه الآلية المنقّاة؛ وما عداها كما في `requireOk`. */
function productionOk<T>(result: { data?: T; error?: unknown; response: Response }): T {
  const status = result.response.status, error = result.error && typeof result.error === "object" ? result.error as { code?: unknown; details?: unknown } : {};
  if (status === 409 && error.code === "production_not_allowed") throw new WebError(409, "production_not_allowed", productionDetails(error.details));
  if (status === 409 && (error.code === "production_limit_reached" || error.code === "production_state_conflict")) throw new WebError(409, error.code);
  return requireOk(result);
}

function safeDetail(value: ProductionDraft & { edl?: unknown }) {
  const draft = safeDraft(value);
  if (!draft) throw new WebError(502, "temporarily_unavailable");
  return { ...draft, edl: safeEdl(value.edl) };
}

/**
 * المسودات بقائمة بيضاء وحالة الفهم الآلي لأصل المادة، لأدوار المراجعة وحدها. العلم المطفأ عند الخادم `404` يصل المتصفح `204` بلا جسم
 * (كنسخ القالب)، فتُخفى البطاقة.
 */
export async function productionRead(request: Request, materialId: string, api: Api, me: Me) {
  allowed(me, materialId);
  if (new URL(request.url).search) throw new WebError(400, "request_failed");
  const result = await api.GET("/materials/{id}/production-drafts", { params: { path: { id: materialId } } });
  if (result.response.status === 404) return new NextResponse(null, { status: 204, headers: privateHeaders });
  const page = requireOk(result) as { items: ProductionDraft[]; understanding?: unknown };
  return json({ items: page.items.map(safeDraft).filter(item => item !== null), understanding: safeUnderstanding(page.understanding) });
}

/** المسودة وقائمة القص المعروضة (بلا معرّفات ملفات ولا بصمات ولا كلام). */
export async function productionDetail(request: Request, materialId: string, productionId: string, api: Api, me: Me) {
  allowed(me, materialId, productionId);
  if (new URL(request.url).search) throw new WebError(400, "request_failed");
  return json(safeDetail(requireOk(await api.GET("/materials/{id}/production-drafts/{production_id}", { params: { path: { id: materialId, production_id: productionId } } }))));
}

/** الطلب («أنتج مسودة» و«أعد الإنتاج») بالمفتاح الذي أرسله المتصفح؛ الجسم يُعاد بناؤه من حقوله الثلاثة. */
export async function productionWrite(materialId: string, api: Api, me: Me, body: Record<string, unknown>, header: { "Idempotency-Key": string }) {
  allowed(me, materialId);
  const input = draftInput(body);
  if (!input) throw new WebError(422, "request_failed");
  const draft = safeDraft(productionOk(await api.POST("/materials/{id}/production-drafts", { params: { path: { id: materialId }, header }, body: input })));
  if (!draft) throw new WebError(502, "temporarily_unavailable");
  return json(draft, 202);
}

/** القرار: اعتماد، أو رفض بسبب وملاحظة اختيارية. الملاحظة تُمرَّر للخادم وحده ولا تُسجَّل هنا. */
export async function productionDecide(materialId: string, productionId: string, api: Api, me: Me, body: Record<string, unknown>, header: { "Idempotency-Key": string }) {
  allowed(me, materialId, productionId);
  const input = decisionInput(body);
  if (!input) throw new WebError(422, "request_failed");
  return json(safeDetail(productionOk(await api.POST("/materials/{id}/production-drafts/{production_id}/decision", { params: { path: { id: materialId, production_id: productionId }, header }, body: input }))));
}

async function signedFor(api: Api, config: WebConfig, materialId: string, fileId: string) {
  return checkLink(productionOk(await api.GET("/materials/{id}/files/{file_id}/download-url", { params: { path: { id: materialId, file_id: fileId } } })), config);
}

/**
 * الفيديو أو الغلاف لمسودة جاهزة من هذه المادة، يُبث عبر الأصل نفسه ولا يصل الرابط الموقّع المتصفح. الملف من المسودة نفسها كما يعيدها الخادم
 * للمتصل، فلا يصير المسار بابًا لملفات أخرى. وكل رابط يُدقَّق عند الخادم، وللقصة العمودية قراءةً حساسة (ترجمتها محروقة من التفريغ).
 */
export async function productionMedia(request: Request, materialId: string, productionId: string, kind: "content" | "cover", api: Api, me: Me, config: WebConfig, transport: typeof fetch = fetch) {
  allowed(me, materialId, productionId);
  if (new URL(request.url).search) throw new WebError(400, "request_failed");
  const draft = safeDraft(requireOk(await api.GET("/materials/{id}/production-drafts/{production_id}", { params: { path: { id: materialId, production_id: productionId } } })));
  const fileId = draft?.state === "ready" ? (kind === "content" ? draft.file_id : draft.cover_file_id) : null;
  if (!fileId) throw new WebError(404, "request_failed");
  return streamSigned(request, await signedFor(api, config, materialId, fileId), kind === "content" ? ["video/mp4"] : ["image/jpeg"], transport);
}

/**
 * كلام المقتطفات الصوتية في قائمة القص (الخطة §6): لأدوار تعديل المادة وحدها، والخادم يردّ رابط التفريغ `404` لغيرها فيمرّ `404`. يُقرأ
 * `transcript.json` من التخزين هنا وتُعاد كلمات المقتطفات وحدها، لا التفريغ كله ولا رابطه، وبعد مطابقة بصمته لما بُنيت عليه المسودة.
 */
export async function productionSpeech(request: Request, materialId: string, productionId: string, api: Api, me: Me, config: WebConfig, transport: typeof fetch = fetch) {
  allowed(me, materialId, productionId);
  if (new URL(request.url).search) throw new WebError(400, "request_failed");
  if (!hasRole(me, ...speechRoles)) throw new WebError(404, "request_failed");
  const detail = requireOk(await api.GET("/materials/{id}/production-drafts/{production_id}", { params: { path: { id: materialId, production_id: productionId } } }));
  const edl = safeEdl(detail.edl), inputs = detail.edl && typeof detail.edl === "object" ? (detail.edl as { inputs?: { transcript_file_id?: unknown; transcript_sha256?: unknown } }).inputs : undefined;
  const fileId = inputs?.transcript_file_id, digest = inputs?.transcript_sha256;
  if (!safeDraft(detail) || !edl || edl.speech_source !== "transcript" || typeof fileId !== "string" || !uuid.test(fileId)) throw new WebError(404, "request_failed");
  const link = await signedFor(api, config, materialId, fileId);
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await transport(new Request(link.url, { cache: "no-store", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.any([request.signal, controller.signal]) }));
    const mime = response.headers.get("content-type")?.split(";")[0].trim();
    if (response.status !== 200 || mime !== "application/json" || !response.body || Number(response.headers.get("content-length") ?? 0) > speechLimits.bytes) { void response.body?.cancel().catch(() => {}); throw new WebError(503, "temporarily_unavailable"); }
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > speechLimits.bytes) { await reader.cancel().catch(() => {}); throw new WebError(503, "temporarily_unavailable"); }
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks);
    // التفريغ الذي تغيّر بعد المسودة لا يُعرض عليها: كلماته لا تطابق حدود مقاطعها.
    if (typeof digest === "string" && /^[0-9a-f]{64}$/i.test(digest) && createHash("sha256").update(bytes).digest("hex") !== digest.toLowerCase()) throw new WebError(404, "request_failed");
    let doc: unknown;
    try { doc = JSON.parse(bytes.toString("utf8")); } catch { throw new WebError(503, "temporarily_unavailable"); }
    const clips = soundbiteSpeech(doc, edl.clips);
    if (!clips) throw new WebError(503, "temporarily_unavailable");
    return json({ clips });
  } catch (error) {
    throw error instanceof WebError ? error : new WebError(503, "temporarily_unavailable");
  } finally { clearTimeout(timer); }
}
