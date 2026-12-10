import Uppy from "@uppy/core";
import Tus from "@uppy/tus";
import type { components } from "@/generated/schema";
import { fileFingerprint, hashFile } from "./file-hash";
import { createFailure, fileKey, ingestRefreshMarginMs, tooLarge, withinEndpoint } from "./upload-policy";
import { findUpload, forgetUpload, markDone, recordKey, rememberUpload, type PendingUpload } from "./upload-store";

type Created = components["schemas"]["UploadSessionCreated"];
// ما يعيده الـBFF من جلسة الرفع (server/uploads.ts)، مشتق من العقد لا مكتوب يدويًا.
export type SessionView = Pick<Created, "id" | "material_id" | "kind" | "state" | "size_bytes" | "bytes_received" | "failure_reason" | "receipt_number" | "expires_at" | "created_at" | "file_id">;
type CreatedView = SessionView & Pick<Created, "tus_endpoint" | "tus_metadata" | "part_size_bytes" | "ingest_token_required" | "upload_token" | "upload_token_expires_at">;
type IngestToken = components["schemas"]["IngestToken"];

export type UploadPhase = "hashing" | "creating" | "uploading" | "paused" | "processing" | "done" | "failed";
export type UploadFailure = "session_revoked" | "not_accepted" | "rejected" | "network" | "hash" | "checksum_mismatch" | "invalid_file" | "expired" | "storage_error" | "aborted" | "too_large" | "new_material";
/** `sha`: بصمة الملف التي حسبها المتصفح، تُعرض أوائلها في الإيصال ولا تُرسل إلى غير جلسة الرفع. */
/** `waiting`: الجلسة جاهزة والنقل ينتظر جلسات بقية ملفات المادة (`gate`). */
export type UploadUpdate = { phase: UploadPhase; hashed: number; sent: number; total: number; resumed: boolean; session?: SessionView; failure?: UploadFailure; sha?: string; waiting?: boolean };

export class BffError extends Error { constructor(readonly status: number) { super("Request failed"); } }
async function bff<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, key?: string): Promise<T> {
  const response = await fetch(`/api/bff/${path}`, {
    method, credentials: "same-origin", cache: "no-store", redirect: "error",
    headers: method !== "GET" ? { "Content-Type": "application/json", "X-Requested-With": "post-history-web", "Idempotency-Key": key ?? crypto.randomUUID() } : {},
    body: method !== "GET" ? JSON.stringify(body ?? {}) : undefined,
  });
  if (response.status === 401) window.dispatchEvent(new Event("session-revoked"));
  if (!response.ok) throw new BffError(response.status);
  return response.status === 204 ? undefined as T : await response.json() as T;
}
export const createMaterial = <T>(body: unknown, key: string) => bff<T>("POST", "materials", body, key);
/** جلسات المستخدم غير النهائية من الخادم (listMyUploadSessions)، لمركز الرفع. */
export const myUploads = () => bff<{ items: SessionView[]; next_cursor: string | null }>("GET", "uploads?limit=100");
/** إلغاء الجلسة على الخادم (abortUploadSession): يبطل رموزها ويحذف ما وصل منها. */
export const abortUpload = (id: string) => bff<void>("DELETE", `uploads/${id}`);
/** حالة جلسة واحدة من الخادم (getUploadSession)، لما لم تعد بين الجلسات غير النهائية. */
export const readUpload = (id: string) => bff<SessionView>("GET", `uploads/${id}`);

/** قرار إعادة المحاولة أمام البوابة وtus: 401 رمز ingest انتهى فيُجدَّد، 403/404/410 الجلسة لا تقبل، وغيرها لمنطق tus. */
export function retryDecision(status: number | undefined): "refresh_token" | "stop" | "default" {
  if (status === 401) return "refresh_token";
  if (status === 403 || status === 404 || status === 410) return "stop";
  return "default";
}
const terminal = (state: SessionView["state"]) => ["verified", "failed", "deduplicated"].includes(state);
const failureOf = (session: SessionView): UploadFailure => session.failure_reason ?? "rejected";
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => { const timer = setTimeout(resolve, ms); signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true }); });

// tus-js-client يحفظ عناوين الرفع في localStorage افتراضيًا؛ الحفظ هنا في IndexedDB وحده، وبلا رموز.
const noStorage = { findAllUploads: async () => [], findUploadsByFingerprint: async () => [], removeUpload: async () => undefined, addUpload: async () => "" };

/** بوابة لـ `count` ملفًا: كل ملف يعبرها مرة واحدة، ووعدها يُحسم حين يعبرها آخرهم. */
export function barrier(count: number): () => Promise<void> {
  let left = count, open!: () => void;
  const all = new Promise<void>(resolve => { open = resolve; });
  if (left <= 0) open();
  return () => { if (--left <= 0) open(); return all; };
}

export type UploadControl = { pause(): void; resume(): void; stop(): void; cancel(): void; done: Promise<UploadUpdate> };

/** `kind`: الأصل من مركز الرفع، أو النسخة المُنتَجة من المهمة (W6، ADR 0105) بالمسار نفسه. */
/**
 * `gate`: لملفات المادة الواحدة. يُنادى مرة واحدة حين تُنشأ جلسة الملف أو يتعذّر ذلك، ولا يبدأ النقل حتى يُحسم وعده، فتُنشأ جلسات كل
 * الملفات المختارة قبل أن يصل أيٌّ منها إلى التحقق: الخادم لا ينشئ جلسة أصل لمادة تحقّق أصلها.
 */
export function startUpload(file: File, materialId: string, report: (update: UploadUpdate) => void, kind: "original" | "produced" = "original", gate?: () => Promise<void>): UploadControl {
  const controller = new AbortController(), keyed = recordKey(fileKey(file));
  let key = "";
  let update: UploadUpdate = { phase: "hashing", hashed: 0, sent: 0, total: file.size, resumed: false };
  // الفشل (ومنه الإلغاء) يُسقط شارة «استئناف»: لم يعد في البطاقة ما يُستأنف.
  const emit = (patch: Partial<UploadUpdate>) => { update = { ...update, ...patch, ...(patch.phase === "failed" ? { resumed: false } : {}) }; if (!controller.signal.aborted || patch.phase === "failed") report(update); return update; };
  let uppy: Uppy | undefined, fileId: string | undefined, terminated: (() => void) | undefined, cancelled = false;

  async function prepare(): Promise<PendingUpload> {
    key = await keyed;
    const known = await findUpload(key), mine = known && known.material_id === materialId && known.create.kind === kind && !known.done ? known : undefined;
    if (mine?.create.client_sha256) { emit({ hashed: file.size, resumed: true, sha: mine.create.client_sha256 }); return mine; }
    // السجل يُكتب قبل البصمة (دقائق لملف كبير): إغلاق التبويب أثناءها يترك في «رفعات لم تكتمل» ما يعيد الملف إلى مادته، لا مادة بلا أثر.
    const started: PendingUpload = mine ?? { key, material_id: materialId, idempotency_key: crypto.randomUUID(), updated_at: Date.now(), create: { material_id: materialId, kind, size_bytes: file.size, client_sha256: "" } };
    if (!mine) await rememberUpload(started);
    // البصمة الكاملة قبل إنشاء الجلسة: العقد يلزم client_sha256 عند POST /uploads.
    const sha = await hashFile(file, hashed => emit({ hashed }), controller.signal);
    emit({ sha });
    const pending: PendingUpload = { ...started, create: { ...started.create, client_sha256: sha, client_fingerprint: await fileFingerprint(file) } };
    await rememberUpload(pending); return pending;
  }

  async function run(): Promise<UploadUpdate> {
    // فوق حدّ العقد: لا بصمة ولا جلسة، فالخادم يرفضه على أي حال (صفحة المادة والمهمة تصلان هنا بلا فحص الاختيار). يُبلَّغ بعد أن يعود
    // `startUpload` إلى مستدعيه، كسائر التحديثات.
    if (tooLarge(file)) { await Promise.resolve(); void gate?.(); return emit({ phase: "failed", failure: "too_large" }); }
    let step: { next: () => Promise<UploadUpdate>; transfer: boolean };
    try { step = await establish(); }
    catch { const failed = emit({ phase: "failed", failure: "network" }); step = { next: () => Promise.resolve(failed), transfer: false }; }
    // البوابة تُعبَر مرة واحدة أيًّا كانت النتيجة، كي لا ينتظر إخوة الملف جلسةً لن تُنشأ؛ والنقل وحده ينتظر أن يعبرها الجميع.
    if (gate && step.transfer) { emit({ waiting: true }); await gate(); emit({ waiting: false }); }
    else void gate?.();
    return step.next();
  }

  /** البصمة ثم الجلسة على الخادم؛ يعيد ما يلي عبور البوابة: النقل، أو متابعة جلسة اكتملت، أو فشلًا أُعلن. */
  async function establish(): Promise<{ next: () => Promise<UploadUpdate>; transfer: boolean }> {
    const failed = (patch: Partial<UploadUpdate>) => { const result = emit({ ...patch, phase: "failed" }); return { next: () => Promise.resolve(result), transfer: false }; };
    let pending: PendingUpload;
    try { pending = await prepare(); }
    catch { return failed({ failure: controller.signal.aborted ? "aborted" : "hash" }); }
    emit({ phase: "creating" });
    let session: CreatedView | SessionView, uploadToken: string | undefined, metadata: Record<string, string> = {};
    try {
      if (pending.session_id && pending.upload_url) {
        session = await bff<SessionView>("GET", `uploads/${pending.session_id}`);
        if (["completed", "verified", "deduplicated"].includes(session.state)) { const done = session; return { next: () => follow(done), transfer: false }; }
        if (session.state === "failed") { await forgetUpload(key); return failed({ session, failure: failureOf(session) }); }
      } else {
        // المفتاح نفسه بعد إغلاق التبويب يعيد الجلسة نفسها برمز رفع جديد ما دامت created (rehydrate في الخادم).
        const created = await bff<CreatedView>("POST", "uploads", { ...pending.create, filename: file.name, mime_type: file.type || null }, pending.idempotency_key);
        session = created; uploadToken = created.upload_token;
        pending = { ...pending, session_id: created.id, endpoint: created.tus_endpoint, expires_at: created.expires_at, tus: { part_size: created.part_size_bytes, ingest: created.ingest_token_required === true } };
        // البيانات الوصفية لـ tus (وفيها اسم الملف) في الذاكرة وحدها: لا تلزم إلا لإنشاء رفع tus، والاستئناف بعنوانه لا يحتاجها.
        metadata = created.tus_metadata as Record<string, string>;
        await rememberUpload(pending);
      }
    } catch (error) {
      if (error instanceof BffError && error.status === 404) await forgetUpload(key);
      // 409 عند الإنشاء: أصل المادة تحقّق من ملف آخر، والمادة تحفظ أصلًا واحدًا. لا يُعاد الطلب (الجواب نفسه)، ويُنسى السجل كي لا يعيده
      // اختيار الملف نفسه إلى المادة ذاتها؛ الملف يحتاج مادة جديدة.
      if (error instanceof BffError && error.status === 409 && kind === "original") { await forgetUpload(key); return failed({ failure: "new_material" }); }
      return failed({ failure: error instanceof BffError ? createFailure(error.status) : "network" });
    }
    const ready = session, tus = pending.tus, prepared = pending;
    return { transfer: true, next: async () => {
      // أُلغي أو أُوقف والجلسة تُجهَّز: لا نقل يبدأ من وراء البطاقة. الإلغاء يُنهي الجلسة على الخادم، والإيقاف يبقيها للاستئناف.
      if (controller.signal.aborted) {
        if (cancelled && !["verified", "deduplicated", "failed"].includes(ready.state)) void abortUpload(ready.id).catch(() => undefined);
        return emit({ phase: "failed", session: ready as SessionView, failure: "aborted" });
      }
      if (!tus || !prepared.endpoint || !prepared.session_id) { await forgetUpload(key); return emit({ phase: "failed", failure: "rejected" }); }
      emit({ phase: "uploading", session: ready as SessionView, sent: (ready as SessionView).bytes_received });
      return transfer(prepared, tus, uploadToken, metadata);
    } };
  }

  async function transfer(pending: PendingUpload, tus: NonNullable<PendingUpload["tus"]>, uploadToken: string | undefined, metadata: Record<string, string>): Promise<UploadUpdate> {
    const endpoint = pending.endpoint!, sessionId = pending.session_id!;
    let ingest: { token: string; expires: number } | undefined, stopped: UploadFailure | undefined;
    const ingestToken = async () => {
      if (!ingest || ingest.expires - Date.now() < ingestRefreshMarginMs) {
        try {
          const data = await bff<IngestToken>("POST", `uploads/${sessionId}/web-ingest-token`);
          ingest = { token: data.token, expires: Date.parse(data.expires_at) };
        } catch (error) {
          // 401 = جلسة الدخول انتهت أو أُبطلت: يتوقف النقل ولا يُعاد، ولا يُنهى رفع tus (ما وصل يبقى على الخادم)، والسجل لصفحة الرفع تقرّره
          // بسبب الخروج: الانتهاء الطبيعي يبقيه للاستئناف، والإبطال والخروج يمحوانه. 404/409 = جلسة الرفع لم تعد تقبل.
          stopped = error instanceof BffError ? error.status === 401 ? "session_revoked" : [404, 409].includes(error.status) ? "not_accepted" : "network" : "network";
          if (stopped === "not_accepted") uppy?.cancelAll();
          throw error;
        }
      }
      return ingest.token;
    };
    uppy = new Uppy({ autoProceed: false, allowMultipleUploadBatches: false });
    uppy.use(Tus, {
      endpoint, chunkSize: tus.part_size, storeFingerprintForResuming: false, removeFingerprintOnSuccess: false, urlStorage: noStorage,
      retryDelays: [0, 1000, 3000, 5000, 10000, 20000, 30000, 60000], limit: 1, allowedMetaFields: Object.keys(metadata),
      headers: uploadToken ? { Authorization: `Bearer ${uploadToken}` } : {},
      async onBeforeRequest(request) {
        const url = request.getURL();
        // Location من الخادم لا يُتبع إلى أصل آخر ومعه الرموز.
        if (url !== endpoint && !withinEndpoint(url, endpoint)) { stopped = "rejected"; throw new Error("Unexpected upload URL"); }
        if (tus.ingest) request.setHeader("Ingest-Token", await ingestToken());
      },
      // إنهاء رفع tus (DELETE) عند الإلغاء: إلغاء الجلسة ينتظر جوابه (`cancel`).
      onAfterResponse(request) { if (request.getMethod() === "DELETE") terminated?.(); },
      onShouldRetry(error, attempt, _options, next) {
        if (stopped && stopped !== "network") return false;
        const decision = retryDecision((error as { originalResponse?: { getStatus(): number } | null }).originalResponse?.getStatus());
        if (decision === "refresh_token") { ingest = undefined; return attempt < 3; }
        if (decision === "stop") { stopped = "not_accepted"; return false; }
        return next(error);
      },
    });
    fileId = uppy.addFile({ name: file.name, type: file.type || undefined, data: file, meta: { ...metadata } });
    if (pending.upload_url) uppy.setFileState(fileId, { tus: { uploadUrl: pending.upload_url } });
    let saved = pending.upload_url;
    uppy.on("upload-progress", (_file, progress) => {
      const url = uppy?.getFile(fileId!)?.tus?.uploadUrl ?? undefined;
      if (url && url !== saved && withinEndpoint(url, endpoint)) { saved = url; void rememberUpload({ ...pending, upload_url: url }); }
      emit({ phase: update.phase === "paused" ? "paused" : "uploading", sent: progress.bytesUploaded ?? 0 });
    });
    const result = await uppy.upload().catch(() => undefined);
    const ok = result?.successful?.some(item => item.id === fileId);
    uppy.destroy(); uppy = undefined;
    if (!ok) {
      if (controller.signal.aborted) return emit({ phase: "failed", failure: "aborted" });
      // 403 من البوابة لا يميّز السبب؛ سؤال الـBFF يكشف إبطال جلسة الدخول (401 فيخرج المستخدم) أو حالة الجلسة.
      if (stopped === "not_accepted") {
        try { const session = await bff<SessionView>("GET", `uploads/${sessionId}`); emit({ session }); if (session.state === "failed") stopped = failureOf(session); }
        catch (error) { if (error instanceof BffError && error.status === 401) stopped = "session_revoked"; }
      }
      if (stopped === "session_revoked") window.dispatchEvent(new Event("session-revoked"));
      else if (stopped && stopped !== "network") await forgetUpload(key);
      return emit({ phase: "failed", failure: stopped ?? "network" });
    }
    emit({ sent: file.size });
    return follow(await bff<SessionView>("GET", `uploads/${sessionId}`).catch(() => ({ ...(update.session as SessionView), state: "completed" as const })));
  }

  // بعد آخر بايت: الخطّاف ثم التحقق على الخادم يصدران الإيصال؛ يُتابع حتى حالة نهائية أو مهلة.
  async function follow(session: SessionView): Promise<UploadUpdate> {
    emit({ phase: "processing", session, sent: file.size });
    const until = Date.now() + 10 * 60000;
    while (!terminal(session.state) && Date.now() < until && !controller.signal.aborted) {
      await sleep(3000, controller.signal);
      try { session = await bff<SessionView>("GET", `uploads/${session.id}`); emit({ session }); } catch { /* المتابعة اختيارية؛ الإيصال يظهر في صفحة المادة */ }
    }
    // السجل يبقى حتى يُحسم التحقق: من أغلق التبويب قبله يجد النتيجة في «رفعات لم تكتمل». ما تحقّق يبقى للمطابقة وحدها.
    if (session.state === "failed") { await forgetUpload(key); return emit({ phase: "failed", session, failure: failureOf(session) }); }
    if (terminal(session.state)) await markDone(key, session.receipt_number ?? null);
    return emit({ phase: terminal(session.state) ? "done" : "processing", session });
  }

  return {
    pause() { if (uppy && fileId && update.phase === "uploading") { uppy.pauseResume(fileId); emit({ phase: "paused" }); } },
    resume() { if (uppy && fileId && update.phase === "paused") { uppy.pauseResume(fileId); emit({ phase: "uploading" }); } },
    // stop: يوقف النقل ويبقي سجل الاستئناف وبيانات الخادم. cancel: قرار المستخدم، فيُنهى رفع tus ويُنسى السجل.
    stop() { controller.abort(); uppy?.pauseAll(); },
    cancel() {
      cancelled = true; controller.abort();
      const id = update.session?.id, open = !!id && !["verified", "deduplicated", "failed"].includes(update.session!.state);
      // إنهاء رفع tus يسبق إلغاء الجلسة: البوابة ترفض كل طلب لجلسة ملغاة، فإن سبق الإلغاءُ رُدّ الإنهاء 403 وبقي في المتصفح خطأ بلا مُمسك.
      // ينتظر الإلغاء جواب الإنهاء ثلاث ثوانٍ على الأكثر؛ وبلا رفع tus قائم يذهب فورًا.
      const ended = uppy && fileId && uppy.getFile(fileId)?.tus?.uploadUrl ? new Promise<void>(resolve => { terminated = resolve; setTimeout(resolve, 3000); }) : Promise.resolve();
      uppy?.cancelAll();
      void ended.then(() => { if (open) void abortUpload(id!).catch(() => undefined); });
      void keyed.then(forgetUpload);
    },
    done: run(),
  };
}
