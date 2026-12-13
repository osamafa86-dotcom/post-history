import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { handle } from "../src/server/handler";
import type { Me } from "../src/lib/types";
import type { WebConfig } from "../src/server/config";
import { MemoryStore } from "./memory-store";
import { material, me, tokens } from "./fixtures";

// المسودة الآلية في الـBFF (ADR 0127): خادم مُحاكى بالكامل، وبيانات اصطناعية وحدها.
const config: WebConfig = { origin: "https://web.example.test", api: "https://api.example.test/v1", key: randomBytes(32), redisUrl: "redis://127.0.0.1:6379/1", secure: true, cookieName: "__Host-ph-session", lifetimeSeconds: 28800, mediaOrigins: ["https://media.example.test"], tusOrigins: [], trustForwardedFor: false };
const key = randomUUID(), item = material(2), draftId = "80000000-0000-4000-8000-000000000001", videoId = "81000000-0000-4000-8000-000000000001", coverId = "82000000-0000-4000-8000-000000000001", transcriptId = "83000000-0000-4000-8000-000000000001";
const as = (...roles: Me["roles"][number]["name"][]): Me => ({ ...me, roles: roles.map(name => ({ name, scopes: [] })) });
const producer = as("producer"), supervisor = as("supervisor"), chief = as("editor_in_chief"), admin = as("system_admin");
const transcript = JSON.stringify({ format_version: 1, status: "draft", segments: [{ start: 12.4, end: 21.8, text: "x", words: [{ start: 12.46, end: 12.9, text: "كلمة" }, { start: 13.0, end: 13.5, text: "ثانية" }] }, { start: 40, end: 42, text: "y", words: [{ start: 40.0, end: 40.5, text: "خارج-المقتطفات" }] }] });
const digest = createHash("sha256").update(transcript).digest("hex");
const row = { id: draftId, material_id: item.id, material_version: 1, source_file_id: "50000000-0000-4000-8000-000000000002", template: "vertical_story", aspect: "vertical", target_duration_ms: 45000, trigger: "auto", regenerate_of: null, requested_by: null, requested_by_name: null,
  warning_card: false, title_text: "عنوان تجريبي", state: "ready", failure_reason: null, review: "pending", decided_by: null, decided_by_name: null, decided_at: null, reject_reason: null, reject_note: null, file_id: videoId, cover_file_id: coverId, produced_file_id: null,
  output_duration_ms: 44120, loudness: { integrated_lufs: -14.2, true_peak_dbtp: -1.3, normalized: true }, requested_at: "2026-12-12T10:00:00Z", started_at: "2026-12-12T10:01:00Z", completed_at: "2026-12-12T10:03:00Z", edl_summary: { soundbites: 1, b_roll: 1, excluded: 1 } };
const edl = (patch: Record<string, unknown> = {}) => ({ format_version: 1, rules_version: "assembly-v1", status: "draft", route: "local", template: "vertical_story", aspect: "vertical", target_duration_ms: 45000, source_start_pts_us: 0, speech_source: "transcript",
  inputs: { source_file_id: row.source_file_id, source_duration_ms: 182000, transcript_file_id: transcriptId, transcript_sha256: digest, shots_file_id: "84000000-0000-4000-8000-000000000001", shots_sha256: "b".repeat(64) },
  output: { duration_ms: 44120, body_ms: 40120, sequence: [] }, clips: [{ index: 0, in_ms: 12340, out_ms: 21880, at_ms: 2000, role: "soundbite", reasons: ["soundbite_whole"] }, { index: 1, in_ms: 30100, out_ms: 33700, at_ms: 11540, role: "b_roll", reasons: ["best_remaining_shot"] }],
  excluded: [{ in_ms: 0, out_ms: 3100, reason: "shaky" }], overlays: { captions: { burned_in: true, source: "transcript" }, warning_card: false }, cover: {}, finishing: { loudness_target_lufs: -14 }, notes: [], ...patch });
const expires = () => new Date(Date.now() + 300000).toISOString();

async function call(path: string, options: { method?: string; body?: unknown; user?: Me; upstream?: (r: Request) => Response | Promise<Response> } = {}) {
  const store = new MemoryStore(), id = await store.create(tokens()), calls: Request[] = [], method = options.method ?? "GET";
  const request = new NextRequest(`${config.origin}/api/bff/${path}`, { method, headers: { Cookie: `${config.cookieName}=${id}`, Origin: config.origin, "Content-Type": "application/json", "X-Requested-With": "post-history-web", "Idempotency-Key": key }, ...(method === "GET" ? {} : { body: JSON.stringify(options.body ?? {}) }) });
  const fetch = (async (input: Request) => {
    if (input.url.endsWith("/auth/me")) return Response.json(options.user ?? producer);
    calls.push(input); return options.upstream ? options.upstream(input) : new Response(null, { status: 404 });
  }) as typeof globalThis.fetch;
  return { result: await handle(request, path.split("?")[0], { config, store, fetch }), calls };
}
const base = `materials/${item.id}/production-drafts`;

describe("automatic draft BFF: reading", () => {
  it("lists drafts through a whitelist with the understanding state, for review roles only, and passes the feature-off 404 as 204", async () => {
    const { result } = await call(base, { upstream: () => Response.json({ items: [{ ...row, debug: "canary" }, { ...row, state: "paused" }], understanding: { transcript: "pending", shots: "ready", note: "canary" } }) });
    expect(result.status).toBe(200); const text = await result.text(); expect(text).not.toContain("canary");
    const body = JSON.parse(text); expect(body.items).toHaveLength(1); expect(body.understanding).toEqual({ transcript: "pending", shots: "ready" }); expect(result.headers.get("Cache-Control")).toContain("no-store");
    const legacy = await call(base, { upstream: () => Response.json({ items: [row] }) }); expect((await legacy.result.json()).understanding).toBeNull();
    const off = await call(base, { upstream: () => Response.json({ code: "not_found" }, { status: 404 }) }); expect(off.result.status).toBe(204); expect(await off.result.text()).toBe("");
    // مدير النظام ليس من أدوار المراجعة (قرار المنسّق): لا يصل الخادم أصلًا
    for (const user of [admin, as("reporter"), as("rights_officer")]) { const denied = await call(base, { user }); expect(denied.result.status).toBe(403); expect(denied.calls).toHaveLength(0); }
    for (const user of [supervisor, chief]) expect((await call(base, { user, upstream: () => Response.json({ items: [], understanding: null }) })).result.status).toBe(200);
    expect((await call(`${base}?limit=5`)).result.status).toBe(400); expect((await call("materials/not-a-uuid/production-drafts")).result.status).toBe(404);
  });
  it("returns the draft with a display EDL: no file ids, no hashes, no transcript", async () => {
    const { result } = await call(`${base}/${draftId}`, { upstream: () => Response.json({ ...row, edl: edl() }) });
    expect(result.status).toBe(200); const text = await result.text();
    expect(text).not.toContain(transcriptId); expect(text).not.toContain(digest); expect(text).not.toContain("84000000-");
    expect(JSON.parse(text).edl.clips).toHaveLength(2);
    const broken = await call(`${base}/${draftId}`, { upstream: () => Response.json({ ...row, edl: edl({ clips: [{ index: 0 }] }) }) }); expect((await broken.result.json()).edl).toBeNull();
    const bad = await call(`${base}/${draftId}`, { upstream: () => Response.json({ ...row, state: "paused", edl: edl() }) }); expect(bad.result.status).toBe(502);
  });
});

describe("automatic draft BFF: writing", () => {
  it("forwards the browser key with a rebuilt request body and rejects anything else before the server", async () => {
    const body = { template: "vertical_story", target_duration_s: 45, regenerate_of: draftId };
    const { result, calls } = await call(base, { method: "POST", body, upstream: async r => { expect(await r.json()).toEqual(body); return Response.json({ ...row, state: "requested", file_id: null, cover_file_id: null, started_at: null, completed_at: null, output_duration_ms: null, loudness: null, trigger: "on_demand", requested_by: me.user_id }, { status: 202 }); } });
    expect(result.status).toBe(202); expect(calls).toHaveLength(1); expect(calls[0].headers.get("Idempotency-Key")).toBe(key);
    for (const bad of [{ ...body, target_duration_s: 61 }, { ...body, template: "vertical_9x16" }, { ...body, clips: [] }, { template: "news_report" }]) {
      const rejected = await call(base, { method: "POST", body: bad }); expect(rejected.result.status).toBe(422); expect(rejected.calls).toHaveLength(0);
    }
    const denied = await call(base, { method: "POST", body, user: admin }); expect(denied.result.status).toBe(403); expect(denied.calls).toHaveLength(0);
  });
  it("passes production error codes with machine details only", async () => {
    const refused = await call(base, { method: "POST", body: { template: "news_report", target_duration_s: 90 }, upstream: () => Response.json({ code: "production_not_allowed", message: "secret canary", details: { failed: ["understanding", "canary"] } }, { status: 409 }) });
    expect(refused.result.status).toBe(409); expect(await refused.result.json()).toEqual({ code: "production_not_allowed", details: { failed: ["understanding"] } });
    for (const code of ["production_limit_reached", "production_state_conflict"]) {
      const { result } = await call(base, { method: "POST", body: { template: "news_report", target_duration_s: 90 }, upstream: () => Response.json({ code, message: "secret canary" }, { status: 409 }) });
      expect(await result.json()).toEqual({ code });
    }
    const other = await call(base, { method: "POST", body: { template: "news_report", target_duration_s: 90 }, upstream: () => Response.json({ code: "conflict", details: { canary: 1 } }, { status: 409 }) });
    expect(await other.result.json()).toEqual({ code: "request_failed" });
  });
  it("decides with approve alone or reject with a reason, and returns the decided draft", async () => {
    const path = `${base}/${draftId}/decision`;
    const approved = await call(path, { method: "POST", body: { decision: "approve" }, upstream: async r => { expect(await r.json()).toEqual({ decision: "approve" }); return Response.json({ ...row, review: "approved", decided_by: me.user_id, decided_at: "2026-12-12T10:05:00Z", produced_file_id: "85000000-0000-4000-8000-000000000001", edl: edl() }); } });
    expect(approved.result.status).toBe(200); expect((await approved.result.json()).review).toBe("approved"); expect(approved.calls[0].headers.get("Idempotency-Key")).toBe(key);
    const rejected = await call(path, { method: "POST", body: { decision: "reject", reason: "captions_wrong", note: "ملاحظة" }, upstream: async r => { expect(await r.json()).toEqual({ decision: "reject", reason: "captions_wrong", note: "ملاحظة" }); return Response.json({ ...row, review: "rejected", decided_by: me.user_id, decided_at: "2026-12-12T10:05:00Z", reject_reason: "captions_wrong", reject_note: "ملاحظة", edl: edl() }); } });
    expect(rejected.result.status).toBe(200);
    for (const bad of [{ decision: "reject" }, { decision: "approve", reason: "other" }, { decision: "reject", reason: "other", note: "x".repeat(501) }]) { const r = await call(path, { method: "POST", body: bad }); expect(r.result.status).toBe(422); expect(r.calls).toHaveLength(0); }
    const conflict = await call(path, { method: "POST", body: { decision: "approve" }, upstream: () => Response.json({ code: "production_not_allowed", details: { failed: ["warning_card"] } }, { status: 409 }) });
    expect(await conflict.result.json()).toEqual({ code: "production_not_allowed", details: { failed: ["warning_card"] } });
  });
});

describe("automatic draft BFF: media and speech", () => {
  const upstream = (options: { draft?: Record<string, unknown>; link?: string; status?: number; mime?: string; body?: string } = {}) => (r: Request) => {
    if (r.url.includes("/production-drafts/")) return Response.json({ ...row, edl: edl(), ...options.draft });
    if (r.url.includes("/download-url")) return options.status ? Response.json({ code: "production_not_allowed", details: { failed: ["rights_state"] } }, { status: options.status }) : Response.json({ url: options.link ?? `https://media.example.test/derived/${r.url.split("/files/")[1].split("/")[0]}?sig=1`, expires_at: expires() });
    if (r.url.startsWith("https://media.example.test/")) return new Response(options.body ?? "synthetic", { status: 200, headers: { "Content-Type": options.mime ?? "video/mp4" } });
    return new Response(null, { status: 404 });
  };
  it("streams the video and the cover of a ready draft of this material through the same origin, never its link", async () => {
    const video = await call(`${base}/${draftId}/content`, { upstream: upstream() });
    expect(video.result.status).toBe(200); expect(video.result.headers.get("Content-Type")).toBe("video/mp4"); expect(await video.result.text()).toBe("synthetic");
    expect(video.calls.some(r => r.url.includes(`/files/${videoId}/download-url`))).toBe(true);
    const cover = await call(`${base}/${draftId}/cover`, { upstream: upstream({ mime: "image/jpeg" }) }); expect(cover.result.status).toBe(200);
    expect(cover.calls.some(r => r.url.includes(`/files/${coverId}/download-url`))).toBe(true);
    // الغلاف بغير JPEG، أو فيديو من أصل غير مضبوط، أو مسودة لم تجهز: لا بث
    expect((await call(`${base}/${draftId}/cover`, { upstream: upstream({ mime: "text/html" }) })).result.status).toBe(503);
    expect((await call(`${base}/${draftId}/content`, { upstream: upstream({ link: "https://elsewhere.example.test/x" }) })).result.status).toBe(503);
    const pending = await call(`${base}/${draftId}/content`, { upstream: upstream({ draft: { state: "rendering", file_id: null, cover_file_id: null, completed_at: null, output_duration_ms: null, loudness: null } }) });
    expect(pending.result.status).toBe(404); expect(pending.calls.some(r => r.url.includes("/download-url"))).toBe(false);
    const fallen = await call(`${base}/${draftId}/content`, { upstream: upstream({ status: 409 }) }); expect(fallen.result.status).toBe(409);
    expect((await call(`${base}/${draftId}/content`, { user: admin })).result.status).toBe(403);
  });
  it("gives edit roles the words inside soundbites only, after checking the transcript hash", async () => {
    for (const user of [supervisor, chief]) {
      const { result } = await call(`${base}/${draftId}/speech`, { user, upstream: upstream({ mime: "application/json", body: transcript }) });
      expect(result.status).toBe(200); const text = await result.text();
      expect(JSON.parse(text)).toEqual({ clips: [{ index: 0, text: "كلمة ثانية" }] }); expect(text).not.toContain("خارج-المقتطفات"); expect(text).not.toContain("media.example.test");
    }
    const changed = await call(`${base}/${draftId}/speech`, { user: supervisor, upstream: upstream({ mime: "application/json", body: transcript.replace("كلمة", "تغيّرت") }) }); expect(changed.result.status).toBe(404);
  });
  it("refuses a producer before asking for any transcript link, and a draft cut by sound level has none", async () => {
    const producerCall = await call(`${base}/${draftId}/speech`, { user: producer, upstream: upstream({ mime: "application/json", body: transcript }) });
    expect(producerCall.result.status).toBe(404); expect(producerCall.calls).toHaveLength(0);
    const energy = await call(`${base}/${draftId}/speech`, { user: supervisor, upstream: r => r.url.includes("/production-drafts/") ? Response.json({ ...row, edl: edl({ speech_source: "audio_energy", inputs: { ...edl().inputs, transcript_file_id: null } }) }) : upstream()(r) });
    expect(energy.result.status).toBe(404); expect(energy.calls.some(r => r.url.includes("/download-url"))).toBe(false);
    // الخادم يحكم: رابط التفريغ 404 لمن ليس من أدوار التعديل في نطاقه
    const scoped = await call(`${base}/${draftId}/speech`, { user: supervisor, upstream: r => r.url.includes("/download-url") ? Response.json({ code: "not_found" }, { status: 404 }) : upstream()(r) });
    expect(scoped.result.status).toBe(404);
  });
});
