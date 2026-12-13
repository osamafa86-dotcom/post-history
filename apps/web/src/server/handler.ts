import { strongTag } from "@/lib/etag";
import { NextRequest, NextResponse } from "next/server";
import { readConfig, type WebConfig } from "./config";
import { clientAddress, requireOk, upstream, withSession, assertSession } from "./auth";
import { WebError } from "./errors";
import { sessionStore, validSessionId, type SessionStore } from "./sessions";
import { newRequestId, withRequestId } from "./request-id";
import { internalNames } from "@/lib/work-name";
import { historyRecord, safeDashboard, safeForm, safeMaterial, safeMe, safeNotification } from "@/lib/privacy";
import { materialQuery, materialTypes, uuid } from "@/lib/query";
import type { components } from "@/generated/schema";
import type { MaterialType } from "@/lib/types";
import { producedLink, streamDerivative } from "./media";
import { listMaterials } from "./material-list";
import { producedReaders } from "@/lib/assignment-policy";
import { renderDownload, renderRead } from "./renders";
import { productionDetail, productionMedia, productionRead, productionSpeech } from "./productions";
import { assignmentPath, assignmentRead } from "./assignments";
import { actionPath, reviewAction } from "./review-actions";
import { hasRole, materialTag } from "@/lib/review";
import { organizationRead } from "./organizations";
import { licenseRead, licenseVerify, materialActiveLicenses } from "./licenses";
import { commissionRead, refundRead } from "./finance";
import { conflictRead } from "./invite-conflicts";
import { earningsPath, earningsRead } from "./earnings";
import { orderRead } from "./orders";
import { safeTemplate, templateRoles } from "@/lib/license-policy";
import { listingReaders, safeListing } from "@/lib/listing-policy";
import { listUploads, readUpload, uploadAction, uploadBodyLimit, uploadPath } from "./uploads";
import { catalogRead } from "./catalog";
import { materialEdit, materialEditPath } from "./material-edit";
import { safeIdentitySetting, safePermissionHistory } from "@/lib/admin-privacy";
import { pageLimits } from "@/lib/admin-policy";
import { safeRule } from "@/lib/notification-policy";
import { manageForms } from "./form-admin";
import { formBodyLimit } from "@/lib/form-admin";
import { adminRead, adminReadPath } from "./admin";
import { checkInvite, completeInvite, confirmInvite } from "./invite";
import { accountPublic, accountRead, accountReadPath, accountWrite, accountWritePath, publicAccountPaths } from "./account";
import { remainingHeader } from "@/lib/session-clock";
import { placesRead } from "./places";

const privateHeaders = { "Cache-Control": "private, no-store, max-age=0", "Pragma": "no-cache", "Vary": "Cookie" };
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: privateHeaders });

export function assertSameOrigin(request: Request, config: WebConfig) {
  if (request.headers.get("origin") !== config.origin || request.headers.get("x-requested-with") !== "post-history-web" || request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    throw new WebError(403, "request_failed");
  }
}

function setSession(response: NextResponse, config: WebConfig, value: string) {
  response.cookies.set(config.cookieName, value, { httpOnly: true, secure: config.secure, sameSite: "strict", path: "/", maxAge: value ? config.lifetimeSeconds : 0 });
}

async function bodyOf(request: Request, limit = 8192): Promise<Record<string, unknown>> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) throw new WebError(413, "request_failed");
  const reader = request.body?.getReader();
  if (!reader) throw new WebError(400, "request_failed");
  const chunks: Uint8Array[] = []; let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); throw new WebError(413, "request_failed"); }
    chunks.push(value);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body as Record<string, unknown>;
  } catch { throw new WebError(400, "request_failed"); }
}

/** مهلة `Retry-After` من الخادم بالثواني: عدد صحيح موجب حتى يوم واحد، وإلا لا شيء (لا تاريخ، ولا قيمة لا تُقرأ). */
function retryAfter(response: Response): number | null {
  const value = response.headers.get("Retry-After") ?? "";
  return /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 86400 ? Number(value) : null;
}

type Deps = { config: WebConfig; store: SessionStore; fetch?: typeof fetch };

/** كل طلب يأخذ معرّف ترابط جديدًا: يُرسل مع نداءات الخادم كلها ويعود في ترويسة الرد. معرّف يرسله المتصفح لا يُقرأ. */
export async function handle(request: NextRequest, path: string, deps?: Deps): Promise<NextResponse> {
  const id = newRequestId();
  const response = await withRequestId(id, () => respond(request, path, deps));
  response.headers.set("X-Request-Id", id);
  return response;
}

async function respond(request: NextRequest, path: string, deps?: Deps): Promise<NextResponse> {
  let config: WebConfig | undefined;
  try {
    config = deps?.config ?? readConfig();
    const store = deps?.store ?? sessionStore(config), transport = deps?.fetch;
    const id = request.cookies.get(config.cookieName)?.value ?? "";
    const isPost = request.method === "POST";
    const isWrite = ["POST", "PUT", "DELETE", "PATCH"].includes(request.method);
    if (isWrite) assertSameOrigin(request, config);
    if (request.method !== "GET" && !isWrite) throw new WebError(405, "request_failed");
    if (isWrite && !(isPost && ["auth/login", "auth/logout", "auth/recovery/check", "auth/recovery/complete", "auth/totp/confirm", "forms", ...publicAccountPaths].includes(path)) && !actionPath(path, request.method) && !uploadPath(path, request.method) && !materialEditPath(path, request.method) && !accountWritePath(path, request.method)) throw new WebError(405, "request_failed");

    if (path === "auth/login" && isPost) {
      const input = await bodyOf(request);
      if (typeof input.email !== "string" || input.email.length > 254 || !input.email.includes("@") || typeof input.password !== "string" || input.password.length < 8 || input.password.length > 1024 || (input.totp_code !== undefined && (typeof input.totp_code !== "string" || !/^\d{6}$/.test(input.totp_code)))) throw new WebError(422, "request_failed");
      const body: components["schemas"]["LoginRequest"] = { email: input.email, password: input.password, ...(input.totp_code ? { totp_code: input.totp_code as string } : {}) };
      const result = await upstream(config, undefined, transport, clientAddress(request, config)).POST("/auth/login", { body });
      // التفعيل الذي لم يكتمل يُقال باسمه (ملحق ADR 0107): الخادم لا يردّه إلا لكلمة مرور عيّنها صاحبها بالرابط
      if (result.response.status === 401) throw new WebError(401, result.error?.code === "totp_required" ? "totp_required" : result.error?.code === "activation_incomplete" ? "activation_incomplete" : "login_failed");
      // حدّ المعدّل ليس «بيانات خاطئة»: يصل المتصفح باسمه وبمهلته إن كانت عددًا معقولًا من الثواني، ولا شيء آخر من ردّ الخادم.
      if (result.response.status === 429) { const wait = retryAfter(result.response); throw new WebError(429, "too_many_attempts", wait ? { retry_after_seconds: wait } : undefined); }
      requireOk(result); assertSession(result.data);
      const newId = await store.create(result.data);
      if (validSessionId(id)) await store.locked(id, () => store.remove(id));
      const response = json({ ok: true });
      setSession(response, config, newId); return response;
    }

    // قبول الدعوة (S5): إكمال الاستعادة بلا جلسة، ثم تأكيد TOTP بالجلسة المقيّدة (server/invite.ts).
    const cookie: Parameters<typeof completeInvite>[6] = (response, value) => setSession(response, config!, value);
    if (path === "auth/recovery/check" && isPost) return await checkInvite(request, await bodyOf(request), config, transport);
    if (path === "auth/recovery/complete" && isPost) return await completeInvite(request, await bodyOf(request), config, store, id, json, cookie, transport);
    if (path === "auth/totp/confirm" && isPost) return await confirmInvite(await bodyOf(request), config, store, id, json, cookie, transport);
    // استعادة الحساب برمز احتياطي والدخول بمفتاح المرور بلا جلسة (ADR 0107، 0108، server/account.ts)
    if (isPost && publicAccountPaths.includes(path)) return await accountPublic(request, path, await bodyOf(request, path === "auth/passkeys/login" ? 65536 : 8192), config, store, id, json, cookie, transport);

    const verification = /^license-verifications\/([^/]+)$/.exec(path);
    if (verification && request.method === "GET") return await licenseVerify(request, verification[1], config, transport);

    // بلا كوكي جلسة أصلًا: زائر لم يدخل، لا جلسة أُبطلت؛ فلا تُقال له «أُبطلت الجلسة» ولا يُمحى ما ليس موجودًا.
    if (!id) throw new WebError(401, "signed_out");
    if (!validSessionId(id)) throw new WebError(401, "session_revoked");
    const response = await withSession(id, store, config, async api => {
      if (path === "auth/logout" && isPost) {
        const body = await bodyOf(request);
        if (body.all_sessions !== undefined && typeof body.all_sessions !== "boolean") throw new WebError(422, "request_failed");
        requireOk(await api.POST("/auth/logout", { body: { all_sessions: body.all_sessions === true } }));
        await store.remove(id);
        const response = json({ ok: true }); setSession(response, config!, ""); return response;
      }
      const me = requireOk(await api.GET("/auth/me"));
      if (path === "forms") return manageForms(request, api, me, isPost ? await bodyOf(request, formBodyLimit) : undefined);
      // تعديل صاحب المادة لحقولها الوصفية (PATCH وحده)
      if (materialEditPath(path, request.method)) return materialEdit(request, path, api, me, await bodyOf(request));
      if (isWrite && uploadPath(path, request.method)) return uploadAction(request, path, api, me, await bodyOf(request, uploadBodyLimit(path)), config!);
      // الرموز الاحتياطية ومفاتيح المرور ورابط إعادة التعيين واعتماد الاستعادة؛ رد المصادِق عند التسجيل أكبر من 8 KiB
      if (isWrite && accountWritePath(path, request.method)) return accountWrite(request, path, api, me, await bodyOf(request, path === "me/passkeys" ? 65536 : 8192));
      if (accountReadPath(path)) return accountRead(request, path, api, me);
      // نصوص القالب ثنائية اللغة حتى 4000 حرف لكل حقل؛ أكبر من حد إجراءات المراجعة.
      // القائمة المقترحة حتى 50 وسمًا بأربعين نقطة ترميز (حتى 4 بايتات لكلٍّ منها) تتجاوز 8 KiB.
      if (isWrite) return reviewAction(request, path, api, me, await bodyOf(request, path.startsWith("license-templates") ? 65536 : /^materials\/[0-9a-f-]{36}\/listing$/i.test(path) ? 262144 : path === "tag-suggestions" ? 16384 : 8192), config!);
      // ما بقي من عمر الجلسة المطلق بالثواني: المتصفح يعرف به أن 401 عند نهايته انتهاءٌ طبيعي لا إبطال، وينبّه قبله من يرفع (ملحق ADR 0014).
      if (path === "auth/me") {
        const response = json(safeMe(me)), stored = await store.read(id);
        if (stored) response.headers.set(remainingHeader, String(Math.max(0, Math.floor((stored.deadline - Date.now()) / 1000))));
        return response;
      }
      if (path === "admin/settings/reporter-identity") {
        if (!hasRole(me, "system_admin")) throw new WebError(403, "request_failed");
        if (request.nextUrl.search) throw new WebError(400, "request_failed");
        return json(safeIdentitySetting(requireOk(await api.GET("/admin/settings/reporter-identity"))));
      }
      // القائمة المرجعية للأماكن لكل دور مصادَق (ADR 0126)
      if (path === "places") return placesRead(request, api);
      if (earningsPath(path)) return earningsRead(request, path, api, me);
      if (adminReadPath(path)) return adminRead(request, path, api, me);
      if (assignmentPath(path)) return assignmentRead(request, path, api, me, config!);
      const permissionHistory = /^users\/([^/]+)\/permissions\/history$/.exec(path);
      if (permissionHistory && uuid.test(permissionHistory[1])) {
        if (!hasRole(me, "system_admin")) throw new WebError(403, "request_failed");
        const search = request.nextUrl.searchParams, limit = search.get("limit") ?? String(pageLimits.default), cursor = search.get("cursor");
        if ([...search.keys()].some(key => !["limit", "cursor"].includes(key) || search.getAll(key).length > 1) || !/^\d+$/.test(limit) || +limit < pageLimits.min || +limit > pageLimits.max || (cursor?.length ?? 0) > 2048) throw new WebError(400, "request_failed");
        const page = requireOk(await api.GET("/users/{id}/permissions/history", { params: { path: { id: permissionHistory[1] }, query: { limit: +limit, ...(cursor ? { cursor } : {}) } } }));
        return json({ items: page.items.map(safePermissionHistory).filter(item => item !== null), next_cursor: page.next_cursor });
      }
      const media = /^materials\/([^/]+)\/files\/([^/]+)\/content$/.exec(path);
      if (media && uuid.test(media[1]) && uuid.test(media[2]) && !request.nextUrl.search) return streamDerivative(request, api, config!, media[1], media[2], transport);
      // رابط النسخة المُنتَجة (ADR 0104، 0105): مسار للـBFF وحده كمسار `content`، كي لا يمسّ مسار نسخ القالب؛ لأدوار الإنتاج وحدها.
      const produced = /^materials\/([^/]+)\/files\/([^/]+)\/produced-url$/.exec(path);
      if (produced) {
        if (!uuid.test(produced[1]) || !uuid.test(produced[2])) throw new WebError(404, "request_failed");
        if (request.nextUrl.search) throw new WebError(400, "request_failed");
        if (!hasRole(me, ...producedReaders)) throw new WebError(403, "request_failed");
        const link = await producedLink(api, config!, produced[1], produced[2]);
        if (!link) throw new WebError(404, "request_failed");
        return json(link);
      }
      if (path === "materials") {
        let query;
        try { query = materialQuery(request.nextUrl.searchParams); } catch { throw new WebError(400, "request_failed"); }
        const page = await listMaterials(api, query);
        return json({ items: page.items.map(m => safeMaterial(m, me.permissions, undefined, internalNames(me))), next_cursor: page.next_cursor });
      }
      // المسودة الآلية (ADR 0127): القائمة وحالة الفهم، والمسودة بقائمة القص، وفيديوها وغلافها عبر الأصل نفسه، وكلام مقتطفاتها لأدوار التعديل.
      const drafts = /^materials\/([^/]+)\/production-drafts(?:\/([^/]+)(?:\/(content|cover|speech))?)?$/.exec(path);
      if (drafts) {
        const [, materialId, productionId, part] = drafts;
        if (!productionId) return productionRead(request, materialId, api, me);
        if (!part) return productionDetail(request, materialId, productionId, api, me);
        if (part === "speech") return productionSpeech(request, materialId, productionId, api, me, config!, transport);
        return productionMedia(request, materialId, productionId, part as "content" | "cover", api, me, config!, transport);
      }
      const renders = /^materials\/([^/]+)\/renders$/.exec(path);
      if (renders) return renderRead(request, renders[1], api, me);
      const renderLink = /^materials\/([^/]+)\/files\/([^/]+)\/download-url$/.exec(path);
      if (renderLink) return renderDownload(request, renderLink[1], renderLink[2], api, me, config!);
      if (path.startsWith("materials/") && uuid.test(path.slice(10))) {
        const result = await api.GET("/materials/{id}", { params: { path: { id: path.slice(10) } } });
        const material = requireOk(result);
        const schema = await api.GET("/forms/{version}", { params: { path: { version: material.form_version } } });
        if (schema.response.status !== 404) requireOk(schema);
        const response = json(safeMaterial(material, me.permissions, schema.data, internalNames(me)));
        const tag = materialTag(result.response, material); if (tag) response.headers.set("ETag", tag);
        return response;
      }
      const activeLicenses = /^materials\/([^/]+)\/active-licenses$/.exec(path);
      if (activeLicenses) return await materialActiveLicenses(request, activeLicenses[1], api, me);
      const listing = /^materials\/([^/]+)\/listing$/.exec(path);
      if (listing && uuid.test(listing[1])) {
        if (!hasRole(me, ...listingReaders) || request.nextUrl.search) throw new WebError(403, "request_failed");
        const result = await api.GET("/materials/{id}/listing", { params: { path: { id: listing[1] } } });
        // مادة بلا إدراج: حالة فارغة لا خطأ، فتصل 204 بلا جسم (لا «فشل تحميل مورد» في وحدة التحكم).
        if (result.response.status === 404) return new NextResponse(null, { status: 204, headers: privateHeaders });
        const data = requireOk(result), response = json(safeListing(data)), tag = strongTag(result.response.headers.get("ETag"));
        if (tag) response.headers.set("ETag", tag);
        return response;
      }
      const history = /^materials\/([^/]+)\/transitions$/.exec(path);
      if (history && uuid.test(history[1])) {
        const data = requireOk(await api.GET("/materials/{id}/transitions", { params: { path: { id: history[1] } } }));
        // السبب للطاقم الذي يقرأ المادة، ولصاحبها ما كان يصله وما كتبه هو (`historyRecord`)؛ الخادم ردّ من لا يقرؤها قبل هذا السطر.
        const staff = internalNames(me), owner = !staff && hasRole(me, "reporter") && requireOk(await api.GET("/materials/{id}", { params: { path: { id: history[1] } } })).reporter_id === me.user_id;
        return json({ items: data.items.map(item => historyRecord(item, { id: me.user_id, staff, owner })) });
      }
      if (path === "catalog" || path.startsWith("catalog/")) return catalogRead(request, path, api, me, config!, transport);
      if (path === "uploads") return listUploads(api, me, request.nextUrl.searchParams);
      const upload = /^uploads\/([^/]+)$/.exec(path);
      if (upload && uuid.test(upload[1]) && !request.nextUrl.search) return readUpload(api, upload[1]);
      if (path === "notification-rules" || /^notification-rules\/[^/]+$/.test(path)) {
        if (!hasRole(me, "system_admin", "editor_in_chief") || request.nextUrl.search) throw new WebError(403, "request_failed");
        if (path === "notification-rules") return json({ items: requireOk(await api.GET("/notification-rules")).items.map(safeRule) });
        if (!uuid.test(path.slice(19))) throw new WebError(404, "request_failed");
        const rule = requireOk(await api.GET("/notification-rules/{rule_id}", { params: { path: { rule_id: path.slice(19) } } }));
        const response = json(safeRule(rule)); response.headers.set("ETag", `"${rule.row_version}"`); return response;
      }
      if (path === "commission-rules") return commissionRead(request, api, me);
      if (path === "buyer-invite-conflicts") return conflictRead(request, api, me);
      const license = /^licenses(?:\/([^/]+))?$/.exec(path);
      if (license) return licenseRead(request, license[1], api, me);
      const refunds = /^orders\/([^/]+)\/refunds$/.exec(path);
      if (refunds) return refundRead(request, refunds[1], api, me);
      const order = /^orders(?:\/([^/]+))?$/.exec(path);
      if (order) return orderRead(request, order[1], api, me);
      const organization = /^buyer-organizations(?:\/([^/]+)(\/members)?)?$/.exec(path);
      if (organization) return organizationRead(request, organization[1], !!organization[2], api, me);
      if (path === "license-templates" || /^license-templates\/[^/]+$/.test(path)) {
        if (!hasRole(me, ...templateRoles)) throw new WebError(403, "request_failed");
        const search = request.nextUrl.searchParams, flag = search.get("include_disabled");
        if (path === "license-templates") {
          if ([...search.keys()].some(key => key !== "include_disabled" || search.getAll(key).length > 1) || (flag !== null && !["true", "false"].includes(flag))) throw new WebError(400, "request_failed");
          return json({ items: requireOk(await api.GET("/license-templates", { params: { query: { include_disabled: flag === "true" } } })).items.map(safeTemplate) });
        }
        const id = path.slice(18), version = search.get("version");
        if (!uuid.test(id)) throw new WebError(404, "request_failed");
        if ([...search.keys()].some(key => key !== "version" || search.getAll(key).length > 1) || (version !== null && !/^[1-9]\d{0,8}$/.test(version))) throw new WebError(400, "request_failed");
        const template = requireOk(await api.GET("/license-templates/{template_id}", { params: { path: { template_id: id }, query: version ? { version: +version } : {} } }));
        const response = json(safeTemplate(template)); response.headers.set("ETag", `"${template.version}"`); return response;
      }
      if (path === "dashboard/newsroom") {
        if (!hasRole(me, "supervisor", "producer", "editor_in_chief", "rights_officer", "system_admin") || request.nextUrl.search) throw new WebError(403, "request_failed");
        return json(safeDashboard(requireOk(await api.GET("/dashboard/newsroom")), internalNames(me)));
      }
      if (path === "notifications") {
        const search = request.nextUrl.searchParams;
        if ([...search.keys()].some(key => !["limit", "cursor", "unread_only"].includes(key) || search.getAll(key).length > 1)) throw new WebError(400, "request_failed");
        const limit = search.get("limit") ?? "50", unread = search.get("unread_only"), cursor = search.get("cursor");
        if (!/^\d+$/.test(limit) || +limit < 1 || +limit > 100 || (unread !== null && !["true", "false"].includes(unread)) || (cursor?.length ?? 0) > 2048) throw new WebError(400, "request_failed");
        const page = requireOk(await api.GET("/notifications", { params: { query: { limit: +limit, unread_only: unread === "true", ...(cursor ? { cursor } : {}) } } }));
        return json({ unread_count: page.unread_count, next_cursor: page.next_cursor, items: page.items.map(item => safeNotification(item, internalNames(me))) });
      }
      if (path === "forms/current") {
        const search = request.nextUrl.searchParams, type = search.get("material_type");
        if ([...search.keys()].some(key => key !== "material_type" || search.getAll(key).length > 1)) throw new WebError(400, "request_failed");
        if (type && !(materialTypes as readonly string[]).includes(type)) throw new WebError(400, "request_failed");
        return json(safeForm(requireOk(await api.GET("/forms/current", { params: { query: type ? { material_type: type as MaterialType } : {} } })), me.permissions));
      }
      if (/^forms\/[1-9]\d{0,8}$/.test(path)) {
        if (request.nextUrl.search) throw new WebError(400, "request_failed");
        return json(safeForm(requireOk(await api.GET("/forms/{version}", { params: { path: { version: Number(path.slice(6)) } } })), me.permissions));
      }
      throw new WebError(404, "request_failed");
    }, transport, clientAddress(request, config));
    return response;
  } catch (error) {
    const known = error instanceof WebError ? error : new WebError(503, "temporarily_unavailable");
    const response = json({ code: known.code, ...(known.details ? { details: known.details } : {}) }, known.status);
    if (known.status === 401 && config && known.code === "session_revoked") setSession(response, config, "");
    if (known.status === 429 && typeof known.details?.retry_after_seconds === "number") response.headers.set("Retry-After", String(known.details.retry_after_seconds));
    return response;
  }
}
