import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { randomBytes, randomUUID } from "node:crypto";
import { handle } from "../src/server/handler";
import { browserApi } from "../src/lib/browser-api";
import { strongTag, withStrongEtag } from "../src/lib/etag";
import type { Me } from "../src/lib/types";
import type { WebConfig } from "../src/server/config";
import { MemoryStore } from "./memory-store";
import { me, tokens } from "./fixtures";

// شبكة التوزيع تضغط الردود فتُضعف ETag؛ الويب يعيدها قوية (ADR 0103، ملحق الوسم الضعيف).
const weak = (n: number) => `W/"${n}"`, strong = (n: number) => `"${n}"`;

describe("strong tag normalization", () => {
  it("strips an uppercase W/ and spaces, and keeps the strong form only", () => {
    expect(strongTag(weak(7))).toBe(strong(7)); expect(strongTag(` ${weak(7)} `)).toBe(strong(7)); expect(strongTag(strong(7))).toBe(strong(7));
    for (const bad of ["w/\"7\"", "W/7", "7", "\"a\"", "W/W/\"7\"", "*", "", null, undefined, "\"7-\"", "\"7-gzip-x\"", "\"-gzip\"", "W/\"7-\""]) expect(strongTag(bad)).toBeNull();
  });
  it("strips one encoder suffix that the edge appends, weakened or not", () => {
    for (const sent of ["\"7-gzip\"", "W/\"7-zstd\"", "\"7-br\""]) expect(strongTag(sent)).toBe(strong(7));
    for (const sent of ["\"7-gzip\"", "W/\"7-gzip\""]) expect(withStrongEtag(new Response("x", { headers: { ETag: sent } })).headers.get("ETag")).toBe(strong(7));
    const malformed = new Response("x", { headers: { ETag: "\"7-\"" } }); expect(withStrongEtag(malformed)).toBe(malformed);
  });
  it("rebuilds a response with a strong ETag and the same body, status and other headers", async () => {
    const original = new Response("{\"a\":1}", { status: 201, headers: { ETag: weak(7), "Content-Type": "application/json", "Cache-Control": "no-store" } });
    const fixed = withStrongEtag(original);
    expect(fixed.headers.get("ETag")).toBe(strong(7)); expect(fixed.status).toBe(201);
    expect(fixed.headers.get("Content-Type")).toBe("application/json"); expect(fixed.headers.get("Cache-Control")).toBe("no-store");
    expect(await fixed.json()).toEqual({ a: 1 });
    const untouched = new Response("x", { headers: { ETag: strong(7) } }); expect(withStrongEtag(untouched)).toBe(untouched);
    const none = new Response("x"); expect(withStrongEtag(none)).toBe(none);
  });
});

describe("browser client behind a compressing proxy", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("hands every screen a strong ETag", async () => {
    vi.stubGlobal("window", { location: { origin: "https://web.example.test" } });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ tags: [], version: 7, updated_at: "2026-12-10T09:00:00Z" }, { headers: { ETag: weak(7) } })));
    const result = await browserApi().GET("/tag-suggestions");
    expect(result.response.headers.get("ETag")).toBe(strong(7)); expect(result.data?.version).toBe(7);
  });
});

const config: WebConfig = { origin: "https://web.example.test", api: "https://api.example.test/v1", key: randomBytes(32), redisUrl: "redis://127.0.0.1:6379/1", secure: true, cookieName: "__Host-ph-session", lifetimeSeconds: 28800, mediaOrigins: [], tusOrigins: [], trustForwardedFor: false };
const admin: Me = { ...me, roles: [{ name: "system_admin", scopes: [] }] };
async function call(path: string, options: { method?: string; body?: unknown; headers?: Record<string, string>; upstream?: (r: Request) => Response | Promise<Response> } = {}) {
  const store = new MemoryStore(), id = await store.create(tokens()), calls: Request[] = [], method = options.method ?? "GET";
  const headers: Record<string, string> = { Cookie: `${config.cookieName}=${id}`, Origin: config.origin, "Content-Type": "application/json", "X-Requested-With": "post-history-web", "Idempotency-Key": randomUUID(), ...options.headers };
  const request = new NextRequest(`${config.origin}/api/bff/${path}`, { method, headers, ...(method === "GET" ? {} : { body: JSON.stringify(options.body ?? {}) }) });
  const fetch = (async (input: Request) => {
    if (input.url.endsWith("/auth/me")) return Response.json(admin);
    calls.push(input); return options.upstream ? options.upstream(input) : new Response(null, { status: 204 });
  }) as typeof globalThis.fetch;
  return { result: await handle(request, path, { config, store, fetch }), calls };
}

describe("BFF with a weak If-Match from the browser", () => {
  it("accepts an encoder suffix from the edge and forwards \"7\"", async () => {
    for (const sent of ["\"7-gzip\"", "W/\"7-gzip\""]) {
      const { result, calls } = await call("tag-suggestions", { method: "PUT", body: { tags: ["أ"] }, headers: { "If-Match": sent }, upstream: () => Response.json({ tags: ["أ"], version: 8, updated_at: "2026-12-10T09:00:00Z" }) });
      expect(result.status).toBe(200); expect(calls[0].headers.get("If-Match")).toBe(strong(7));
    }
  });
  it("accepts W/\"7\" and forwards \"7\"", async () => {
    const { result, calls } = await call("tag-suggestions", { method: "PUT", body: { tags: ["أ"] }, headers: { "If-Match": weak(7) }, upstream: () => Response.json({ tags: ["أ"], version: 8, updated_at: "2026-12-10T09:00:00Z" }) });
    expect(result.status).toBe(200); expect(calls[0].headers.get("If-Match")).toBe(strong(7)); expect(result.headers.get("ETag")).toBe(strong(8));
  });
  it("still refuses a malformed tag before the server", async () => {
    for (const bad of ["w/\"7\"", "W/7", "\"7-gzip-x\""]) {
      const { result, calls } = await call("tag-suggestions", { method: "PUT", body: { tags: ["أ"] }, headers: { "If-Match": bad } });
      expect(result.status).toBe(428); expect(calls).toHaveLength(0);
    }
  });
});
