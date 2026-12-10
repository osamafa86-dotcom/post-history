import { describe, expect, it } from "vitest";
import { material } from "./fixtures";
import type { Material, NewsroomDashboard } from "../src/lib/types";
import { cardModel, contentPath, hoverPlays, inlinePlays, libraryViewKey, lockedStatus, savedView, saveView, step, uploadProgress } from "../src/lib/library";

// المكتبة المرئية (ADR 0124): منطق البطاقة والمعاينة صرفًا.
const files = (item: Material) => item.files;
const memory = (initial: Record<string, string> = {}) => { const data = { ...initial }; return { data, getItem: (key: string) => data[key] ?? null, setItem: (key: string, value: string) => { data[key] = value; } }; };
const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };

describe("library view preference", () => {
  it("is the grid unless this browser chose the list, and survives a storage that throws", () => {
    expect(savedView(memory())).toBe("grid");
    expect(savedView(memory({ [libraryViewKey]: "list" }))).toBe("list");
    expect(savedView(memory({ [libraryViewKey]: "tiles" }))).toBe("grid");
    expect(savedView(throwing)).toBe("grid");
    const store = memory(); saveView("list", store); expect(store.data).toEqual({ [libraryViewKey]: "list" });
    expect(() => saveView("grid", throwing)).not.toThrow();
  });
});

describe("card model", () => {
  it("shows the server's poster and light copy, the longest duration and the number of originals", () => {
    const item = material(3); item.files = files(item).map(file => file.kind === "proxy" ? { ...file, duration_ms: 65000 } : file);
    item.files.push({ id: "51000000-0000-4000-8000-000000000003", kind: "original", state: "verified", created_at: "2026-10-19T12:05:00Z" });
    const model = cardModel(item);
    expect(model).toMatchObject({ status: "ready", sensitive: false, flags: [], duration: 65000, originals: 2, photos: false });
    expect(model.poster?.kind).toBe("thumbnail"); expect(model.clip?.id).toBe("30000000-0000-4000-8000-000000000003");
  });
  it("never offers the phone's own light copy as a clip", () => {
    const item = material(4); item.files = files(item).map(file => file.kind === "proxy" ? { ...file, derived_from_id: null } as typeof file : file).filter(file => file.kind !== "thumbnail");
    expect(cardModel(item)).toMatchObject({ clip: null, poster: null, status: "preparing" });
  });
  it("says what happened when there is nothing to show: not arrived, receipt failed, invalid file, no preview for the type", () => {
    const awaiting = { ...material(5), technical_state: "pending" as const, files: [] };
    expect(cardModel(awaiting).status).toBe("awaiting");
    // جلسة رفع لم تكتمل ليست ملفًا وصل.
    expect(cardModel({ ...awaiting, files: [{ id: "50000000-0000-4000-8000-000000000005", kind: "original", state: "uploading", created_at: "2026-10-19T12:00:00Z" }] }).status).toBe("awaiting");
    expect(cardModel({ ...material(6), technical_state: "failed", files: [] }).status).toBe("failed");
    const invalid = material(7); invalid.files = files(invalid).filter(file => file.kind === "original").map(file => ({ ...file, media_check: "invalid" }) as typeof file);
    expect(cardModel(invalid).status).toBe("invalid");
    const heic = { ...material(8), material_types: ["photos"] as Material["material_types"], files: [{ id: "50000000-0000-4000-8000-000000000008", kind: "original" as const, state: "verified" as const, mime_type: "image/heic", created_at: "2026-10-19T12:00:00Z" }] };
    expect(cardModel(heic)).toMatchObject({ status: "unseen", duration: null, photos: true });
    // ما يُعرض يسبق الحالة: فشل فني ومعه ملصق يبقى ملصقًا، والرقاقة الفنية تقول الفشل.
    expect(cardModel({ ...material(9), technical_state: "failed" }).status).toBe("ready");
  });
  it("treats flagged and unknown sensitivity as sensitive, and names the known flags", () => {
    expect(cardModel({ ...material(10), sensitivity: { minors: true, injured: false, graphic: true } })).toMatchObject({ sensitive: true, flags: ["minors", "graphic"] });
    expect(cardModel({ ...material(11), sensitivity: { minors: false } as Material["sensitivity"] })).toMatchObject({ sensitive: true, flags: null });
  });
});

describe("live preview", () => {
  const ready = cardModel(material(12)), sensitive = cardModel({ ...material(13), sensitivity: { minors: false, injured: true, graphic: false } });
  it("plays on hover only with a fine hovering pointer, without reduced motion, and never for sensitive material", () => {
    expect(hoverPlays({ hover: true, reducedMotion: false }, ready)).toBe(true);
    expect(hoverPlays({ hover: false, reducedMotion: false }, ready)).toBe(false);
    expect(hoverPlays({ hover: true, reducedMotion: true }, ready)).toBe(false);
    expect(hoverPlays({ hover: true, reducedMotion: false }, sensitive)).toBe(false);
    expect(hoverPlays({ hover: true, reducedMotion: false }, { ...ready, clip: null })).toBe(false);
  });
  it("plays in place by its button, sensitive material only once revealed", () => {
    expect(inlinePlays(ready, false)).toBe(true);
    expect(inlinePlays(sensitive, false)).toBe(false); expect(inlinePlays(sensitive, true)).toBe(true);
    expect(inlinePlays({ ...ready, status: "awaiting" }, false)).toBe(false);
  });
  it("reads 403 and 404 as a quiet lock and anything else as a passing failure", () => {
    expect([401, 403, 404, 416, 500, 503].filter(lockedStatus)).toEqual([403, 404]);
  });
  it("builds a stream path from two valid identifiers only", () => {
    expect(contentPath("20000000-0000-4000-8000-000000000001", "30000000-0000-4000-8000-000000000001")).toBe("/api/bff/materials/20000000-0000-4000-8000-000000000001/files/30000000-0000-4000-8000-000000000001/content");
    expect(contentPath("20000000-0000-4000-8000-000000000001", "../auth/me")).toBeNull();
  });
});

describe("quick preview steps", () => {
  it("moves to the next on the left in Arabic and on the right in English, without wrapping", () => {
    expect(step("ArrowLeft", true, 0, 3)).toBe(1); expect(step("ArrowRight", true, 1, 3)).toBe(0);
    expect(step("ArrowRight", false, 0, 3)).toBe(1); expect(step("ArrowLeft", false, 1, 3)).toBe(0);
    expect(step("ArrowRight", true, 0, 3)).toBeNull(); expect(step("ArrowLeft", true, 2, 3)).toBeNull(); expect(step("Enter", true, 1, 3)).toBeNull();
  });
});

describe("upload share", () => {
  const session = (patch: Partial<NonNullable<NewsroomDashboard["uploads_in_progress"]>[number]>) => ({ upload_session_id: "90000000-0000-4000-8000-000000000001", material_id: "20000000-0000-4000-8000-000000000005", kind: "original" as const, priority: "urgent" as const, state: "in_progress" as const, size_bytes: 4000, bytes_received: 1000, updated_at: "2026-12-10T10:00:00Z", ...patch });
  it("adds the material's file sessions, leaves out voice notes and other materials, and is null without one", () => {
    expect(uploadProgress([session({}), session({ kind: "proxy", size_bytes: 1000, bytes_received: 1000 }), session({ kind: "voice_note", bytes_received: 0 }), session({ material_id: "20000000-0000-4000-8000-000000000006" })], "20000000-0000-4000-8000-000000000005")).toBe(40);
    expect(uploadProgress(undefined, "20000000-0000-4000-8000-000000000005")).toBeNull();
    expect(uploadProgress([session({ bytes_received: 9000 })], "20000000-0000-4000-8000-000000000005")).toBe(100);
  });
});
