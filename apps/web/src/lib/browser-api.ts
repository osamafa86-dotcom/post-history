import { createApiClient } from "@/generated/client";
import type { Locale } from "./i18n";
import { clearUploads } from "./upload-store";
import { returnPath } from "./return-path";
import { withStrongEtag } from "./etag";
import { endedNaturally } from "./session-clock";

let departing = false;

export class RequestError extends Error {
  constructor(readonly status: number) { super("Request failed"); }
}
export function browserApi() {
  return createApiClient({ baseUrl: `${window.location.origin}/api/bff`, credentials: "same-origin", cache: "no-store", redirect: "error",
    fetch: (request: Request) => {
      if (!["GET", "HEAD"].includes(request.method)) {
        request.headers.set("X-Requested-With", "post-history-web");
        request.headers.set("Content-Type", "application/json");
        if (!request.body) request = new Request(request, { body: "{}" });
      }
      // وسيط ضاغط يُضعف ETag؛ تُعاد قوية هنا مرة واحدة لكل الشاشات (ADR 0103، ملحق الوسم الضعيف)
      return fetch(request).then(withStrongEtag);
    },
  });
}
export function dataOrThrow<T>(result: { data?: T; response: Response }): T {
  if (result.response.status === 401 && !departing) window.dispatchEvent(new Event("session-revoked"));
  if (!result.response.ok || result.data === undefined) throw new RequestError(result.response.status);
  return result.data;
}
export async function authPost(path: "login" | "logout", body: unknown) {
  const response = await fetch(`/api/bff/auth/${path}`, { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json", "X-Requested-With": "post-history-web", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(body) });
  return { response, body: await response.json() as { ok?: boolean; code?: string; details?: { retry_after_seconds?: unknown } } };
}
/** طلب بلا جلسة إلى الـBFF (بدء الاستعادة برمز احتياطي، والدخول بمفتاح المرور): الحالة والجسم، ولا يُعلَن به انتهاء جلسة. */
export async function publicPost<T extends object = Record<string, never>>(path: "auth/recovery" | "auth/passkeys/login-options" | "auth/passkeys/login", body: unknown) {
  const response = await fetch(`/api/bff/${path}`, { method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "X-Requested-With": "post-history-web" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => ({})) as Partial<T> & { code?: string } };
}
/**
 * مغادرة الجلسة إلى صفحة الدخول: `revoked` جلسة أُبطلت، `expired` جلسة بلغت نهاية عمرها (ثماني ساعات)، `signed-out` خروج باختيار
 * صاحبها، `none` زائر بلا جلسة (فلا يُقال له «أُبطلت الجلسة»). من انتهت جلسته وسط العمل أو فتح رابطًا عميقًا بلا جلسة يعود إلى صفحته بعد
 * الدخول (`next`، مسار داخلي وحده)؛ والخارج باختياره لا يُعاد. الوارد هو المدخل العام (جذر الموقع يحيل إليه)، فلا يُحفظ: صاحبه يذهب إلى صفحة دوره.
 *
 * 401 بلا سبب صريح (`revoked` من أي طلب، و`none` حين لا يصل كوكي انتهى عمره مع الجلسة) عند نهاية الجلسة التي يعرفها التبويب انتهاءٌ طبيعي
 * (`session-clock.ts`): الرفع يتوقف ولا يُلغى، وسجل استئنافه يبقى لصاحبه بعد دخوله (ملحق ADR 0014). الخروج والإبطال يمحوان كل شيء (S10).
 */
export function leaveSession(locale: Locale, reason: "revoked" | "signed-out" | "none" | "expired", broadcast = true) {
  // رسالة القناة تصل إلى نسخة أخرى منها في التبويب نفسه؛ لا تغيّر سبب الخروج الذي تأكد بالفعل.
  if (departing) return;
  departing = true;
  const why = reason === "revoked" || reason === "none" ? endedNaturally() ? "expired" : reason : reason;
  window.dispatchEvent(new CustomEvent("clear-private-state", { detail: { reason: why } }));
  // سجل استئناف الرفع يُمحى مع الخروج والإبطال وإن لم تكن صفحة الرفع مفتوحة (حاسوب مشترك، نموذج التهديد S10)؛ ويبقى بعد الانتهاء الطبيعي.
  if (why !== "expired") clearUploads();
  // التبويبات الأخرى تعرف السبب: الخارج باختياره يخرج فيها بالرسالة نفسها، والانتهاء انتهاء فيها أيضًا، وغيرهما تتحقق كل واحدة من جلستها.
  if (broadcast && "BroadcastChannel" in window) { const channel = new BroadcastChannel("web-session"); channel.postMessage(why === "signed-out" ? "signed-out" : why === "expired" ? "session-expired" : "session-ended"); channel.close(); }
  const here = window.location.pathname + window.location.search;
  const next = why === "signed-out" || /^\/(ar|en)\/inbox$/.test(here) ? null : returnPath(here, window.location.origin);
  const query = new URLSearchParams({ ...(why === "none" ? {} : { reason: why }), ...(next ? { next } : {}) }).toString();
  window.location.replace(`/${locale}/login${query ? `?${query}` : ""}`);
}
