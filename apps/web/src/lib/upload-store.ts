// رفعات الحاسوب غير المكتملة في IndexedDB، لاستئنافها بعد إغلاق التبويب بإعادة اختيار الملف (#88)، وما اكتمل منها حتى انتهاء جلسته
// ليُعرف الملف إن اختير ثانيةً فلا تُنشأ له مادة مكررة (`done`).
// نموذج التهديد S10: معرّفات الجلسة وحدها، لا رمز ولا بيانات وصفية كاشفة. المفتاح بصمة (الحجم ووقت التعديل والاسم)،
// واسم الملف ونوعه لا يُحفظان بل يؤخذان من الملف عند إعادة اختياره.
// رمز الرفع يبقى في ذاكرة الصفحة، ويُعاد بطلب POST /uploads بمفتاح عدم التكرار نفسه ما دامت الجلسة created.
// عنوان tus قدرة حاملة (SEC-06)، لكنه لا يقبل بايتًا دون رمز ingest لا يصدر إلا لجلسة دخول حية للمستخدم نفسه.
// يُمسح كل شيء عند الخروج أو الإبطال (clear-private-state)، ويبقى لصاحبه وحده بعد انتهاء الجلسة الطبيعي.
/**
 * `create.client_sha256` فارغ حتى تكتمل البصمة: السجل يُكتب قبلها، فإغلاق التبويب أثناءها يترك أثرًا يعيد الملف إلى مادته.
 * `done`: تحقّق الملف وعرف صاحبه ذلك (في هذه الصفحة أو بإقراره في «رفعات لم تكتمل»)؛ يبقى حتى انتهاء الجلسة للمطابقة وحدها.
 */
export type PendingUpload = {
  key: string; material_id: string; idempotency_key: string;
  create: { material_id: string; kind: "original" | "produced"; size_bytes: number; client_sha256: string; client_fingerprint?: { size_bytes: number; head_sha256: string; tail_sha256: string } };
  session_id?: string; upload_url?: string; endpoint?: string; expires_at?: string; updated_at: number;
  tus?: { part_size: number; ingest: boolean };
  done?: { at: number; receipt: string | null };
  /** معرّف صاحب الحساب الذي كتبه. */
  owner?: string;
};
const database = "post-history-uploads", store = "pending";

/** مفتاح السجل: SHA-256 لهوية الملف، فلا يظهر اسمه في التخزين. */
export async function recordKey(identity: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity))), b => b.toString(16).padStart(2, "0")).join("");
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(store, { keyPath: "key" }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function run<T>(mode: IDBTransactionMode, action: (objects: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(store, mode), request = action(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
// السجل يعيش بعمر جلسته على الخادم، وما لم تُنشأ له جلسة يوماً واحداً من آخر تحديث.
const day = 86400000;
const live = (item: PendingUpload) => (item.expires_at ? Date.parse(item.expires_at) : item.updated_at + day) > Date.now();
// صاحب الجلسة في هذا التبويب (يضبطه حدّ الجلسة من `/auth/me`، والدخول): كل سجل يُكتب باسمه، وسجل حساب آخر لا يُقرأ ويُمحى. يلزم لأن
// الانتهاء الطبيعي للجلسة يُبقي السجلات لصاحبها (ملحق ADR 0014)، فلا يجدها حساب آخر يدخل بعده على الحاسوب نفسه (S10).
let owner: string | null = null;
export function uploadsBelongTo(user: string | null) { owner = user; }
const foreign = (item: PendingUpload) => !!item.owner && !!owner && item.owner !== owner;

export async function pendingUploads(): Promise<PendingUpload[]> {
  try {
    const items = await run("readonly", objects => objects.getAll() as IDBRequest<PendingUpload[]>);
    await Promise.all(items.filter(item => !live(item) || foreign(item)).map(item => forgetUpload(item.key)));
    return items.filter(item => live(item) && !foreign(item)).sort((a, b) => b.updated_at - a.updated_at);
  } catch { return []; }
}
export async function findUpload(key: string): Promise<PendingUpload | undefined> {
  try {
    const item = await run("readonly", objects => objects.get(key) as IDBRequest<PendingUpload | undefined>);
    if (item && foreign(item)) { await forgetUpload(key); return undefined; }
    return item && live(item) ? item : undefined;
  } catch { return undefined; }
}
export async function rememberUpload(item: PendingUpload) { try { await run("readwrite", objects => objects.put({ ...item, ...(item.owner || !owner ? {} : { owner }), updated_at: Date.now() })); } catch { /* الاستئناف بعد الإغلاق يتعذر فقط */ } }
/** بعد الدخول: سجلات حساب آخر (بقيت بعد انتهاء جلسته) تُمحى، وما لصاحب الدخول يبقى ليستأنفه. */
export async function keepUploadsOf(user: string) { uploadsBelongTo(user); await pendingUploads(); }
/** الملف تحقّق: يبقى سجله للمطابقة وحدها (لا يُستأنف ولا يُعرض بين ما لم يكتمل). */
export async function markDone(key: string, receipt: string | null) {
  const item = await findUpload(key);
  if (item) await rememberUpload({ ...item, done: { at: Date.now(), receipt } });
}
export async function forgetUpload(key: string) { try { await run("readwrite", objects => objects.delete(key)); } catch { /* لا شيء */ } }
export function clearUploads() { try { indexedDB.deleteDatabase(database); } catch { /* لا شيء */ } }
