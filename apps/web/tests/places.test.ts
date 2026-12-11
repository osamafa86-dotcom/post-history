import { beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { handle } from "../src/server/handler";
import { forgetPlaces } from "../src/server/places";
import { areaOf, exactArea, governorateLabel, matchAreas, normalizePlace, safePlaces, type Places } from "../src/lib/places";
import type { Material, Me } from "../src/lib/types";
import type { WebConfig } from "../src/server/config";
import { MemoryStore } from "./memory-store";
import { material, me, tokens } from "./fixtures";

// القائمة المرجعية نفسها من العقد (ADR 0126)
const file = JSON.parse(readFileSync(new URL("../../../contracts/places/palestine.json", import.meta.url), "utf8")) as Places;
const config: WebConfig = { origin: "https://web.example.test", api: "https://api.example.test/v1", key: randomBytes(32), redisUrl: "redis://127.0.0.1:6379/1", secure: true, cookieName: "__Host-ph-session", lifetimeSeconds: 28800, mediaOrigins: [], tusOrigins: [], trustForwardedFor: false };

describe("the places list as the BFF lets it through", () => {
  it("passes the contract file whole, with the 16 governorates and their areas", () => {
    const safe = safePlaces(file);
    expect(safe).toEqual(file);
    expect(safe!.governorates).toHaveLength(16);
  });
  it("drops unknown keys and refuses a document with a malformed entry, so a partial list is never shown as whole", () => {
    const extra = { ...file, secret: "x", governorates: file.governorates.map((g, i) => i ? g : { ...g, note: "x", areas: g.areas.map((a, j) => j ? a : { ...a, population: 1 }) }) };
    const cleaned = safePlaces(extra)!;
    expect(Object.keys(cleaned)).toEqual(["version", "source", "governorates"]);
    expect(Object.keys(cleaned.governorates[0]!)).toEqual(["code", "name_ar", "name_en", "region", "areas"]);
    expect(Object.keys(cleaned.governorates[0]!.areas[0]!)).toEqual(["code", "name_ar", "name_en", "kind"]);
    const first = file.governorates[0]!;
    for (const bad of [
      null, [], { ...file, governorates: [] }, { ...file, version: 1 },
      { ...file, governorates: [{ ...first, region: "elsewhere" }] },
      { ...file, governorates: [{ ...first, areas: [{ ...first.areas[0]!, kind: "settlement" }] }] },
      { ...file, governorates: [{ ...first, name_ar: ` ${first.name_ar}` }] },
      { ...file, governorates: [{ ...first, areas: [{ ...first.areas[0]!, name_ar: `${first.areas[0]!.name_ar}${String.fromCharCode(0x202e)}` }] }] },
      { ...file, governorates: [first, first] },
    ]) expect(safePlaces(bad), JSON.stringify(bad)?.slice(0, 80)).toBeNull();
  });
});

describe("searching the areas of a governorate", () => {
  const gaza = file.governorates.find(g => g.name_ar === "غزة")!;
  it("normalizes hamza forms, taa marbuta, alef maqsura, diacritics and case", () => {
    expect(normalizePlace("  أَريحا  والأغوار ")).toBe(normalizePlace("اريحا والاغوار"));
    expect(normalizePlace("الشاطئ")).toBe(normalizePlace("الشاطىء"));
    expect(normalizePlace("مخيم جباليا")).toBe("مخيم جباليا");
    expect(normalizePlace("Beit Hanun")).toBe("beit hanun");
  });
  it("finds an area by any word of its Arabic or English name, the names that start with it first", () => {
    const all = file.governorates.flatMap(g => g.areas);
    const camp = all.find(a => a.kind === "camp")!;
    const word = camp.name_ar.split(" ").at(-1)!;
    expect(matchAreas(all, word)).toContainEqual(camp);
    expect(matchAreas(all, camp.name_en.toUpperCase())).toContainEqual(camp);
    expect(matchAreas(gaza.areas, "")).toEqual(gaza.areas);
    expect(matchAreas(gaza.areas, "zzzz-not-a-place")).toEqual([]);
  });
  it("accepts exact typing as a choice, and nothing else", () => {
    const area = gaza.areas[0]!;
    expect(exactArea(gaza.areas, ` ${area.name_ar} `)).toEqual(area);
    expect(exactArea(gaza.areas, area.name_ar.slice(1))).toBeNull();
    expect(exactArea(gaza.areas, "")).toBeNull();
  });
  it("tells an area of the list from written text, and names a governorate in the interface language", () => {
    expect(areaOf(file, "غزة", gaza.areas[0]!.name_ar)).toEqual(gaza.areas[0]);
    expect(areaOf(file, "غزة", "تجمع ليس في القائمة")).toBeNull();
    expect(areaOf(file, "gaza", gaza.areas[0]!.name_ar)).toBeNull();
    expect(governorateLabel(file, "خانيونس", "en")).toBe("Khan Yunis");
    expect(governorateLabel(file, "خانيونس", "ar")).toBe("خانيونس");
    expect(governorateLabel(file, "قيمة قديمة", "en")).toBe("قيمة قديمة");
    expect(governorateLabel(null, "غزة", "en")).toBe("غزة");
  });
});

describe("GET places through the BFF", () => {
  beforeEach(() => forgetPlaces());
  async function read(upstream: (request: Request) => Response, search = "") {
    const store = new MemoryStore(), id = await store.create(tokens()), calls: Request[] = [];
    const request = new NextRequest(`${config.origin}/api/bff/places${search}`, { method: "GET", headers: { Cookie: `${config.cookieName}=${id}` } });
    const fetch = (async (input: Request) => {
      if (input.url.endsWith("/auth/me")) return Response.json({ ...me, roles: [{ name: "reporter", scopes: [] }] });
      calls.push(input); return upstream(input);
    }) as typeof globalThis.fetch;
    return { result: await handle(request, "places", { config, store, fetch }), calls };
  }
  it("asks the API, keeps the answer with its tag, then asks with If-None-Match and serves the kept list on 304", async () => {
    const tag = '"0123456789abcdef0123456789abcdef"';
    const first = await read(() => Response.json(file, { headers: { ETag: tag } }));
    expect(first.result.status).toBe(200); expect(await first.result.json()).toEqual(file);
    expect(first.calls[0]!.url).toMatch(/\/v1\/places$/); expect(first.calls[0]!.headers.get("If-None-Match")).toBeNull();
    expect(first.result.headers.get("Cache-Control")).toContain("no-store");
    const second = await read(input => input.headers.get("If-None-Match") === tag ? new Response(null, { status: 304, headers: { ETag: tag } }) : Response.json({}));
    expect(second.calls[0]!.headers.get("If-None-Match")).toBe(tag);
    expect(second.result.status).toBe(200); expect(await second.result.json()).toEqual(file);
  });
  it("does not pass a malformed list, takes no query, and needs a session", async () => {
    expect((await read(() => Response.json({ ...file, governorates: [] }))).result.status).toBe(503);
    expect((await read(() => Response.json(file), "?all=1")).result.status).toBe(400);
    const request = new NextRequest(`${config.origin}/api/bff/places`, { method: "GET" });
    expect((await handle(request, "places", { config, store: new MemoryStore(), fetch: (async () => Response.json(file)) as typeof globalThis.fetch })).status).toBe(401);
  });
});

describe("the newsroom states the sensitivity through the BFF (ADR 0126)", () => {
  const notStated = (): Material => ({ ...material(), sensitivity: null, row_version: 4 });
  async function patch(body: unknown, user: Me, headers: Record<string, string> = { "If-Match": '"4"' }) {
    const store = new MemoryStore(), id = await store.create(tokens()), calls: Request[] = [], current = notStated();
    const request = new NextRequest(`${config.origin}/api/bff/materials/${current.id}`, { method: "PATCH", headers: { Cookie: `${config.cookieName}=${id}`, Origin: config.origin, "Content-Type": "application/json", "X-Requested-With": "post-history-web", "Idempotency-Key": randomUUID(), ...headers }, body: JSON.stringify(body) });
    const fetch = (async (input: Request) => {
      if (input.url.endsWith("/auth/me")) return Response.json(user);
      calls.push(input);
      return Response.json({ ...current, ...(await input.clone().json() as object), row_version: 5 }, { headers: { ETag: '"5"' } });
    }) as typeof globalThis.fetch;
    return { result: await handle(request, `materials/${current.id}`, { config, store, fetch }), calls: calls.filter(call => call.method === "PATCH") };
  }
  const as = (name: string): Me => ({ ...me, roles: [{ name, scopes: [] }] as Me["roles"] });
  const none = { sensitivity: { minors: false, injured: false, graphic: false } };
  it("forwards the three flags alone with If-Match for the supervisor, the editor-in-chief and the system admin", async () => {
    for (const role of ["supervisor", "editor_in_chief", "system_admin"]) {
      const { result, calls } = await patch(none, as(role));
      expect([role, result.status]).toEqual([role, 200]);
      expect(calls).toHaveLength(1); expect(await calls[0]!.json()).toEqual(none); expect(calls[0]!.headers.get("If-Match")).toBe('"4"');
      expect((await result.json() as Material).sensitivity).toEqual(none.sensitivity); expect(result.headers.get("ETag")).toBe('"5"');
    }
  });
  it("refuses other roles, a body with anything else or a partial set of flags, and a write without the version tag", async () => {
    for (const role of ["reporter", "producer", "rights_officer", "finance"]) {
      const { result, calls } = await patch(none, as(role)); expect([role, result.status, calls.length]).toEqual([role, 403, 0]);
    }
    for (const body of [{ sensitivity: null }, { sensitivity: { minors: false, injured: false } }, { sensitivity: { minors: 0, injured: false, graphic: false } }]) {
      const { result, calls } = await patch(body, as("supervisor")); expect([JSON.stringify(body), result.status, calls.length]).toEqual([JSON.stringify(body), 422, 0]);
    }
    // with another field it is the owner's edit, not the newsroom's statement
    expect((await patch({ ...none, title: "عنوان آخر للمادة" }, as("supervisor"))).result.status).toBe(403);
    const untagged = await patch(none, as("supervisor"), {}); expect([untagged.result.status, untagged.calls.length]).toEqual([428, 0]);
  });
});
