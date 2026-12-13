import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DraftsView } from "../src/components/production-drafts";
import { EdlTable } from "../src/components/production-edl";
import { ProductionRequestDialog } from "../src/components/production-request-dialog";
import { ProductionDecisionDialog } from "../src/components/production-decision-dialog";
import { changedSince, chosenDraft, cleanNote, decisionInput, draftInput, draftRequest, draftView, edlTime, formSeconds, initialForm, productionDetails, productionPollMs, safeDraft, safeEdl, safeUnderstanding, shouldPollDrafts, soundbiteSpeech, switchTemplate,
  type DraftList, type SafeDetail, type SafeDraft } from "../src/lib/production-policy";
import { pollWhile } from "../src/lib/render-policy";
import { notificationKind } from "../src/lib/notification-kind";
import { playerSource } from "../src/lib/player-policy";
import type { Material, Me, Notification, ProductionDraft } from "../src/lib/types";
import ar from "../messages/ar.json";
import en from "../messages/en.json";
import { material, me } from "./fixtures";

// بيانات اصطناعية وحدها: عنوان محايد ومعرّفات ثابتة، ولا ملف من عينات المراسلين.
const sample = (patch: Partial<Material> = {}): Material => ({ ...material(2), title: "عنوان تجريبي", editorial_state: "accepted", ...patch });
const as = (...roles: Me["roles"][number]["name"][]): Me => ({ ...me, roles: roles.map(name => ({ name, scopes: [] })) });
const producer = as("producer"), supervisor = as("supervisor");
const draft = (patch: Partial<ProductionDraft> = {}): ProductionDraft => ({
  id: "80000000-0000-4000-8000-000000000001", material_id: sample().id, material_version: 1, source_file_id: "50000000-0000-4000-8000-000000000002", template: "news_report", aspect: "horizontal",
  target_duration_ms: 90000, trigger: "auto", regenerate_of: null, requested_by: null, requested_by_name: null, warning_card: false, title_text: "عنوان تجريبي", state: "ready", failure_reason: null,
  review: "pending", decided_by: null, decided_by_name: null, decided_at: null, reject_reason: null, reject_note: null, file_id: "81000000-0000-4000-8000-000000000001",
  cover_file_id: "82000000-0000-4000-8000-000000000001", produced_file_id: null, output_duration_ms: 88120, loudness: { integrated_lufs: -14.1, true_peak_dbtp: -1.4, normalized: true },
  requested_at: "2026-12-12T10:00:00Z", started_at: "2026-12-12T10:01:00Z", completed_at: "2026-12-12T10:03:00Z", edl_summary: { soundbites: 2, b_roll: 3, excluded: 4 }, ...patch,
});
const edl = (patch: Record<string, unknown> = {}) => ({
  format_version: 1, rules_version: "assembly-v1", status: "draft", route: "local", template: "news_report", aspect: "horizontal", target_duration_ms: 90000, source_start_pts_us: 0, speech_source: "transcript",
  inputs: { source_file_id: "50000000-0000-4000-8000-000000000002", source_duration_ms: 182000, transcript_file_id: "83000000-0000-4000-8000-000000000001", transcript_sha256: "a".repeat(64), shots_file_id: "84000000-0000-4000-8000-000000000001", shots_sha256: "b".repeat(64) },
  output: { duration_ms: 88120, body_ms: 84120, sequence: [{ kind: "intro", duration_ms: 2000 }, { kind: "body" }, { kind: "outro", duration_ms: 2000 }] },
  clips: [
    { index: 1, source_file_id: "50000000-0000-4000-8000-000000000002", in_ms: 30100, out_ms: 33700, at_ms: 11540, role: "b_roll", reasons: ["best_remaining_shot", "chronological"], score: 0.82, shots: [7] },
    { index: 0, source_file_id: "50000000-0000-4000-8000-000000000002", in_ms: 12340, out_ms: 21880, at_ms: 2000, role: "soundbite", reasons: ["soundbite_whole", "chronological"], speech: { segment_from: 0, word_from: 0, segment_to: 0, word_to: 2, words: 3 }, shots: [4, 5], quality: { shaky: false, blurry: false, exposure: "ok" } },
  ],
  excluded: [{ in_ms: 0, out_ms: 3100, reason: "shaky" }, { in_ms: 7000, out_ms: 9100, reason: "false_start" }, { in_ms: 5200, out_ms: 6900, reason: "silence" }, { in_ms: 60000, out_ms: 72000, reason: "brand_new_reason" }],
  overlays: { logo: true, lower_third: { at_ms: 2500, duration_ms: 4000, title: "from_material", location: true }, captions: { burned_in: false, source: "transcript" }, warning_card: false },
  cover: { source_file_id: "50000000-0000-4000-8000-000000000002", at_ms: 34100, shot_index: 9, reasons: ["sharpest_well_exposed"] },
  finishing: { loudness_target_lufs: -14, true_peak_max_dbtp: -1, color: "normalize_only" }, notes: [], ...patch,
});
const safe = (patch: Partial<ProductionDraft> = {}) => safeDraft(draft(patch))!;
const queuedDraft = { state: "requested", file_id: null, cover_file_id: null, started_at: null, completed_at: null, output_duration_ms: null, loudness: null } as const;
const detail = (patch: Partial<ProductionDraft> = {}, edlPatch: Record<string, unknown> = {}): SafeDetail => ({ ...safe(patch), edl: safeEdl(edl(edlPatch)) });
const noop = () => {};
function view(options: { me?: Me; material?: Material; list?: DraftList | null; status?: number; current?: SafeDraft | null; detail?: SafeDetail | null; blocked?: Parameters<typeof DraftsView>[0]["blocked"]; limited?: boolean; refusal?: Parameters<typeof DraftsView>[0]["decisionRefusal"]; locale?: "ar" | "en" } = {}) {
  const list = options.list === undefined ? { items: [], understanding: null } : options.list, current = options.current === undefined ? (list ? chosenDraft(list.items, null) : null) : options.current;
  return renderToStaticMarkup(<DraftsView locale={options.locale ?? "ar"} material={options.material ?? sample()} me={options.me ?? producer} list={list} status={options.status ?? 0} current={current}
    detail={options.detail === undefined ? (current ? { value: { ...current, edl: safeEdl(edl({ template: current.template })) }, failed: false } : null) : options.detail && { value: options.detail, failed: false }}
    blocked={options.blocked ?? []} limited={options.limited ?? false} decisionRefusal={options.refusal ?? null} onRetry={noop} onSelect={noop} onRequest={noop} onDecide={noop} />);
}
const p = ar.production;
const button = (html: string, name: string) => html.match(new RegExp(`<button[^>]*>${name}</button>`))?.[0] ?? "";

describe("the card states (PLAN §6)", () => {
  it("1. rule line and the request action, and no other state, when there is no draft (3. «لا مسودة آلية بعد»)", () => {
    const html = view();
    expect(html).toContain(p.title); expect(html).toContain(p.rule); expect(html).toContain(p.empty); expect(button(html, p.request)).not.toContain("disabled");
    expect(html).not.toContain(p.understanding); expect(html).not.toContain('data-testid="production-panel"');
  });
  it("2. understanding in progress from the list's understanding field, and its failure when shots failed", () => {
    const html = view({ list: { items: [], understanding: { transcript: "pending", shots: "pending" } } });
    expect(html).toContain(p.understanding); expect(html).toContain(p.empty);
    expect(view({ list: { items: [], understanding: { transcript: "ready", shots: "ready" } } })).not.toContain(p.understanding);
    expect(view({ list: { items: [], understanding: { transcript: "no_audio", shots: "failed" } } })).toContain(p.understandingFailed);
  });
  it("4–5. in the queue, and rendering with an indeterminate progress bar", () => {
    const queued = view({ list: { items: [safe({ state: "requested", file_id: null, cover_file_id: null, started_at: null, completed_at: null, output_duration_ms: null, loudness: null })], understanding: null } });
    expect(queued).toContain(p.view.requested); expect(queued).not.toContain('role="progressbar"'); expect(queued).not.toContain('data-testid="production-media"');
    const rendering = view({ list: { items: [safe({ state: "rendering", file_id: null, cover_file_id: null, completed_at: null, output_duration_ms: null, loudness: null })], understanding: null } });
    expect(rendering).toContain(p.view.rendering); expect(rendering).toMatch(/role="progressbar" aria-label="قيد الإنتاج"/); expect(rendering).not.toMatch(/aria-valuenow/);
    expect(button(rendering, p.approve)).toBe("");
  });
  it("6. ready and pending: player, cover, measured loudness, EDL, and approve, reject, regenerate", () => {
    const ready = view({ list: { items: [safe()], understanding: null } });
    expect(ready).toContain(p.view.pending); expect(ready).toContain('data-testid="material-player"'); expect(ready).toContain('/production-drafts/80000000-0000-4000-8000-000000000001/cover');
    expect(ready).toContain(p.loudness.split("{x}")[0]); expect(ready).toContain("-14.1"); expect(ready).toContain('data-testid="production-edl"');
    for (const name of [p.approve, p.reject, p.regenerate]) { expect(button(ready, name)).not.toBe(""); expect(button(ready, name)).not.toContain("disabled"); }
    // لا رابط موقّع ولا مسار ملف في الصفحة: الفيديو والغلاف عبر الـBFF وحده
    expect(ready).not.toContain("81000000-0000-4000-8000-000000000001"); expect(ready).not.toContain("signature");
  });
  it("7. approved, and 8. rejected with its reason and the staff note", () => {
    const approved = view({ list: { items: [safe({ review: "approved", decided_by: me.user_id, decided_at: "2026-12-12T10:05:00Z", produced_file_id: "85000000-0000-4000-8000-000000000001" })], understanding: null } });
    expect(approved).toContain(p.view.approved); expect(button(approved, p.approve)).toBe(""); expect(button(approved, p.regenerate)).not.toBe("");
    expect(approved).toContain(ar.material.actorYou);
    const rejected = view({ list: { items: [safe({ review: "rejected", decided_by: "10000000-0000-4000-8000-000000000009", decided_by_name: "منتجة المناوبة", decided_at: "2026-12-12T10:05:00Z", reject_reason: "captions_wrong", reject_note: "ملاحظة تجريبية" })], understanding: null } });
    expect(rejected).toContain(`${p.view.rejected.split("{reason}")[0]}<bdi>${p.rejectReasons.captions_wrong}</bdi>`); expect(rejected).toContain("ملاحظة تجريبية"); expect(rejected).toContain("منتجة المناوبة");
  });
  it("9. failed, each reason in its own words, with regenerate", () => {
    for (const reason of ["source_unavailable", "no_usable_footage", "title_overflow", "render_failed"] as const) {
      const html = view({ list: { items: [safe({ state: "failed", failure_reason: reason, file_id: null, cover_file_id: null, output_duration_ms: null, loudness: null })], understanding: null } });
      expect(html).toContain(p.failure[reason]); expect(button(html, p.regenerate)).not.toBe(""); expect(html).not.toContain('data-testid="production-media"');
    }
  });
  it("10. blocked: each refused condition and the limit, with the request action disabled", () => {
    const html = view({ blocked: ["editorial_state", "rights_state", "source", "understanding"], limited: true });
    for (const text of [p.blocked.editorial_state, p.blocked.rights_state, p.blocked.source, p.blocked.understanding, p.blocked.limit]) expect(html).toContain(text);
    expect(button(html, p.request)).toContain("disabled"); expect(html).toContain('aria-describedby="production-blocked"');
    const full = view({ list: { items: [safe()], understanding: null }, limited: true }); expect(button(full, p.regenerate)).toContain("disabled");
  });
  it("11. sensitive: the notice, the warning card line, and approval held while the flag and the card disagree", () => {
    const flagged = sample({ sensitivity: { minors: true, injured: false, graphic: false } });
    expect(view({ material: flagged })).toContain(p.sensitive);
    expect(view({ material: sample({ sensitivity: null }) })).not.toContain(p.sensitive);
    const carded = view({ material: flagged, list: { items: [safe({ warning_card: true, trigger: "on_demand", requested_by: me.user_id })], understanding: null } });
    expect(carded).toContain(p.warningCard); expect(button(carded, p.approve)).not.toContain("disabled");
    const bare = view({ material: flagged, list: { items: [safe()], understanding: null } });
    expect(bare).toContain(p.blocked.warning_card); expect(button(bare, p.approve)).toContain("disabled");
  });
  it("12. the title changed since the draft, from the title snapshot; the material version only when the snapshot is missing", () => {
    expect(view({ material: sample({ title: "عنوان آخر" }), list: { items: [safe()], understanding: null } })).toContain(p.titleChanged);
    expect(view({ material: sample({ version: 3 }), list: { items: [safe()], understanding: null } })).not.toContain(p.titleChanged);
    const old = { ...safe(), title_text: null };
    expect(view({ material: sample({ version: 3 }), list: { items: [old], understanding: null } })).toContain(p.materialChanged);
  });
  it("says when a draft was cut by sound level, with no transcript panel and no captions", () => {
    const current = safe({ template: "vertical_story", aspect: "vertical" });
    const html = view({ me: supervisor, list: { items: [current], understanding: null }, detail: detail({ template: "vertical_story", aspect: "vertical" }, { template: "vertical_story", aspect: "vertical", speech_source: "audio_energy", overlays: { captions: { burned_in: false } } }) });
    expect(html).toContain(p.audioEnergy); expect(html).not.toContain('data-testid="production-speech"'); expect(html).not.toContain(p.speech.restricted);
    expect(safeEdl(edl({ speech_source: "audio_energy", overlays: { captions: { burned_in: true } } }))?.captions).toBe(false);
  });
  it("shows the actual duration next to the target, and says why a draft is well short of it", () => {
    // المجمِّع لا يضع تغطية فوق الكلام ولا في وقفة حتى 5 ث: كلام متصل يعطي مسودة أقصر من الهدف، بل من حدّ القالب (26.6 من 45 ث)
    const story = { template: "vertical_story", aspect: "vertical", target_duration_ms: 45000 } as const;
    const short = view({ list: { items: [safe({ ...story, output_duration_ms: 26600 })], understanding: null }, detail: detail({ ...story, output_duration_ms: 26600 }, { template: "vertical_story", aspect: "vertical", target_duration_ms: 45000, output: { duration_ms: 26600, body_ms: 22600, sequence: [] } }) });
    expect(short).toContain(`${p.duration.split("{duration}")[0]}<bdi><span dir="ltr">${p.seconds.replace("{s}", "26.6")}</span></bdi>`); expect(short).toContain(p.seconds.replace("{s}", "45.0")); expect(short).toContain(p.shorterThanTarget);
    // نقص لا تسدّه لقطة تغطية لا يُقال عنه شيء، والأصل القصير سببه ملاحظته لا الكلام
    const close = view({ list: { items: [safe({ output_duration_ms: 88120 })], understanding: null } }); expect(close).toContain(p.seconds.replace("{s}", "88.1")); expect(close).not.toContain(p.shorterThanTarget);
    const source = view({ list: { items: [safe({ ...story, output_duration_ms: 26600 })], understanding: null }, detail: detail({ ...story, output_duration_ms: 26600 }, { template: "vertical_story", aspect: "vertical", target_duration_ms: 45000, notes: ["short_source"] }) });
    expect(source).not.toContain(p.shorterThanTarget); expect(source).toContain(p.edl.notes.short_source);
    // قبل الإنتاج: المدة المحسوبة في قائمة القص
    const planned = safe({ ...queuedDraft, ...story }), early = view({ list: { items: [planned], understanding: null }, detail: { ...planned, edl: safeEdl(edl({ template: "vertical_story", aspect: "vertical", target_duration_ms: 45000, output: { duration_ms: 26600, body_ms: 22600, sequence: [] } })) } });
    expect(early).toContain(p.seconds.replace("{s}", "26.6")); expect(early).toContain(p.shorterThanTarget); expect(en.production.shorterThanTarget).toContain("B-roll");
  });
  it("notes the 9:16 centre-crop upscale on vertical drafts only", () => {
    const vertical = safe({ template: "vertical_story", aspect: "vertical" });
    expect(view({ list: { items: [vertical], understanding: null } })).toContain(p.verticalHelp);
    expect(view({ list: { items: [safe()], understanding: null } })).not.toContain(p.verticalHelp);
    expect(en.production.verticalHelp).toContain("1.78");
  });
  it("shows the transcript panel to edit roles only; a producer reads the restriction instead", () => {
    const list = { items: [safe()], understanding: null };
    expect(view({ me: producer, list })).toContain(p.speech.restricted); expect(view({ me: producer, list })).not.toContain('data-testid="production-speech"');
    for (const role of ["supervisor", "editor_in_chief"] as const) { const html = view({ me: as(role), list }); expect(html).toContain('data-testid="production-speech"'); expect(html).not.toContain(p.speech.restricted); }
  });
  it("lists every draft with its template, trigger and state, and marks the chosen one", () => {
    const a = safe(), b = safe({ id: "80000000-0000-4000-8000-000000000002", template: "vertical_story", aspect: "vertical", trigger: "on_demand", requested_by: me.user_id, state: "rendering", completed_at: null, file_id: null, cover_file_id: null });
    const html = view({ list: { items: [b, a], understanding: null } });
    expect(html.match(/data-testid="production-row"/g)).toHaveLength(2); expect(html).toContain(p.templates.vertical_story); expect(html).toContain(p.trigger.on_demand); expect(html).toContain(p.trigger.auto);
    // الجاهزة التي تنتظر المراجعة تُختار أولًا ولو لم تكن الأحدث
    expect(html).toMatch(/aria-pressed="true"[^>]*data-view="pending"/); expect(html).toMatch(/aria-pressed="false"[^>]*data-view="rendering"/);
  });
  it("names actors: automatic, you, the work name, or the account fallback", () => {
    const auto = view({ list: { items: [safe()], understanding: null } }); expect(auto).toContain(p.timeline.auto);
    const named = view({ list: { items: [safe({ trigger: "on_demand", requested_by: "10000000-0000-4000-8000-000000000009", requested_by_name: "مشرفة المناوبة" })], understanding: null } }); expect(named).toContain("مشرفة المناوبة");
    const unnamed = view({ list: { items: [safe({ trigger: "on_demand", requested_by: "10000000-0000-4000-8000-000000000009" })], understanding: null } }); expect(unnamed).toContain(ar.admin.unnamed.replace("{id}", "10000000"));
  });
  it("tells a decision refused by the server, and shows the retry notice on a transient error", () => {
    const html = view({ list: { items: [safe()], understanding: null }, refusal: { code: "production_state_conflict" } }); expect(html).toContain(p.blocked.state);
    expect(view({ list: { items: [safe()], understanding: null }, refusal: { code: "production_not_allowed", failed: ["rights_state"] } })).toContain(p.blocked.rights_state);
    expect(view({ status: 503 })).toContain(ar.error);
  });
  it("renders the English card left to right with every string from its resources", () => {
    const html = view({ locale: "en", list: { items: [safe()], understanding: { transcript: "pending", shots: "ready" } } });
    for (const text of [en.production.title, en.production.rule, en.production.understanding, en.production.view.pending, en.production.edl.title]) expect(html).toContain(text);
    expect(html).not.toMatch(/[؀-ۿ]{3}/u.source.length ? /المسودة الآلية/ : /x/);
  });
});

describe("the edit decision list", () => {
  it("lists clips in output order with role, source timecodes, duration and why, and excluded ranges with their reason", () => {
    const value = safeEdl(edl())!, html = renderToStaticMarkup(<EdlTable locale="ar" edl={value} />);
    expect(value.clips.map(clip => clip.role)).toEqual(["soundbite", "b_roll"]);
    expect(html.match(/data-testid="edl-clip"/g)).toHaveLength(2);
    expect(html).toContain("00:12.3–00:21.9"); expect(html).toContain("00:30.1–00:33.7"); expect(html).toContain(p.seconds.replace("{s}", "9.5"));
    expect(html).toContain(p.reasons.soundbite_whole); expect(html).toContain(p.reasons.best_remaining_shot); expect(html).toContain(p.roles.soundbite); expect(html).toContain(p.roles.b_roll);
    expect(html).toContain(p.edl.excluded.replace("{n}", "4")); expect(html).toContain(p.exclusions.shaky); expect(html).toContain(p.exclusions.false_start); expect(html).toContain(p.exclusions.silence);
    // رمز سبب لا تعرفه الواجهة يُقال بكلمة عامة ولا يُسقط سطره
    expect(html).toContain(`data-reason="other"`); expect(html).toContain(p.exclusions.other);
    // لا معرّف ملف ولا بصمة في قائمة القص المعروضة
    expect(JSON.stringify(value)).not.toMatch(/50000000-|83000000-|aaaa/);
  });
  it("drops the whole list when one entry breaks the shape, and says the source was short", () => {
    expect(safeEdl(edl({ clips: [{ index: 0, in_ms: 500, out_ms: 100, at_ms: 0, role: "soundbite", reasons: [] }] }))).toBeNull();
    expect(safeEdl(edl({ format_version: 2 }))).toBeNull(); expect(safeEdl(edl({ speech_source: "guess" }))).toBeNull(); expect(safeEdl(null)).toBeNull();
    const html = renderToStaticMarkup(<EdlTable locale="en" edl={safeEdl(edl({ notes: ["short_source", "no_speech", "future_note"], clips: [] }))!} />);
    expect(html).toContain(en.production.edl.notes.short_source); expect(html).toContain(en.production.edl.notes.no_speech); expect(html).toContain(en.production.edl.noClips);
    expect(html.match(/data-note=/g)).toHaveLength(2);
  });
  it("formats source timecodes to the tenth of a second", () => {
    expect(edlTime(0)).toBe("00:00.0"); expect(edlTime(12340)).toBe("00:12.3"); expect(edlTime(61950)).toBe("01:02.0"); expect(edlTime(3725400)).toBe("1:02:05.4");
  });
});

describe("request and decision dialogs", () => {
  it("opens on the news report at the middle of its bounds, with the template bounds in the label", () => {
    const html = renderToStaticMarkup(<ProductionRequestDialog locale="ar" material={sample()} onClose={noop} onCreated={noop} onRefused={noop} />);
    expect(html).toContain(p.dialog.title); expect(html).toMatch(/name="production-template" checked="" value="news_report"/); expect(html).toContain('value="90"');
    expect(html).toContain("<bdi>60</bdi>–<bdi>120</bdi>"); expect(html).not.toContain(p.verticalHelp); expect(html).not.toContain(p.dialog.sensitive);
  });
  it("prefills a regeneration from the draft, shows the 9:16 help, and warns when the material is flagged", () => {
    const from = safe({ template: "vertical_story", aspect: "vertical", target_duration_ms: 40000 });
    const html = renderToStaticMarkup(<ProductionRequestDialog locale="ar" material={sample({ sensitivity: { minors: false, injured: true, graphic: false } })} from={from} onClose={noop} onCreated={noop} onRefused={noop} />);
    expect(html).toContain(p.dialog.regenerateTitle); expect(html).toMatch(/checked="" value="vertical_story"/); expect(html).toContain('value="40"'); expect(html).toContain(p.verticalHelp); expect(html).toContain(p.dialog.sensitive);
  });
  it("asks to confirm an approval that publishes nothing, and a rejection needs a reason", () => {
    const approve = renderToStaticMarkup(<ProductionDecisionDialog locale="ar" material={sample()} draft={safe()} decision="approve" onClose={noop} onDecided={noop} onRefused={noop} />);
    expect(approve).toContain(p.decision.approveText); expect(approve).not.toContain("production-reason"); expect(approve).toMatch(/<button type="submit">اعتمد<\/button>/);
    const reject = renderToStaticMarkup(<ProductionDecisionDialog locale="en" material={sample()} draft={safe()} decision="reject" onClose={noop} onDecided={noop} onRefused={noop} />);
    for (const reason of Object.values(en.production.rejectReasons)) expect(reject).toContain(reason);
    expect(reject).toMatch(/<button type="submit" class="danger" disabled="">Reject<\/button>/); expect(reject).toContain("0/500");
  });
});

describe("request policy", () => {
  it("keeps the duration inside the template bounds and switches bounds with the template", () => {
    expect(draftRequest(initialForm())).toEqual({ template: "news_report", target_duration_s: 90 });
    expect(draftRequest({ template: "news_report", seconds: "59" })).toBeNull(); expect(draftRequest({ template: "news_report", seconds: "120" })).toEqual({ template: "news_report", target_duration_s: 120 });
    expect(draftRequest({ template: "vertical_story", seconds: "61" })).toBeNull(); expect(draftRequest({ template: "vertical_story", seconds: "30" }, "80000000-0000-4000-8000-000000000001")).toEqual({ template: "vertical_story", target_duration_s: 30, regenerate_of: "80000000-0000-4000-8000-000000000001" });
    for (const bad of ["", "4.5", "-40", "1e2", "٤٥"]) expect(formSeconds({ template: "vertical_story", seconds: bad })).toBeNull();
    expect(switchTemplate({ template: "news_report", seconds: "90" }, "vertical_story")).toEqual({ template: "vertical_story", seconds: "45" });
    expect(switchTemplate({ template: "news_report", seconds: "60" }, "vertical_story")).toEqual({ template: "vertical_story", seconds: "60" });
  });
  it("the BFF accepts only the closed request and decision bodies", () => {
    expect(draftInput({ template: "news_report", target_duration_s: 60 })).toEqual({ template: "news_report", target_duration_s: 60 });
    for (const bad of [{ template: "news_report", target_duration_s: 59 }, { template: "vertical_story", target_duration_s: 61 }, { template: "news_report", target_duration_s: 90.5 }, { template: "report_16x9", target_duration_s: 90 }, { template: "news_report", target_duration_s: 90, regenerate_of: "x" }, { template: "news_report", target_duration_s: 90, clips: [] }])
      expect(draftInput(bad as Record<string, unknown>)).toBeNull();
    expect(decisionInput({ decision: "approve" })).toEqual({ decision: "approve" });
    expect(decisionInput({ decision: "reject", reason: "duration", note: "ملاحظة" })).toEqual({ decision: "reject", reason: "duration", note: "ملاحظة" });
    for (const bad of [{ decision: "approve", reason: "other" }, { decision: "reject" }, { decision: "reject", reason: "boring" }, { decision: "reject", reason: "other", note: "" }, { decision: "reject", reason: "other", note: "x".repeat(501) }, { decision: "reject", reason: "other", note: "a\u202Eb" }, { decision: "publish" }])
      expect(decisionInput(bad as Record<string, unknown>)).toBeNull();
    expect(decisionInput({ decision: "reject", reason: "other", note: "\u{1D49C}".repeat(500) })).not.toBeNull();
    // قاعدة `ProductionRejectNote`: سطر واحد بلا مسافة في الطرفين؛ والحوار يرسلها كذلك
    for (const bad of ["سطر\nثانٍ", " ملاحظة", "ملاحظة "]) expect(decisionInput({ decision: "reject", reason: "other", note: bad })).toBeNull();
    expect(cleanNote("  سطر\nثانٍ\u200F  و\tثالث ")).toBe("سطر ثانٍ و ثالث"); expect(decisionInput({ decision: "reject", reason: "other", note: cleanNote("سطر\nثانٍ") })).not.toBeNull();
  });
  it("keeps only known refused conditions", () => {
    expect(productionDetails({ failed: ["understanding", "canary", "rights_state"], message: "x" })).toEqual({ failed: ["understanding", "rights_state"] });
    expect(productionDetails({ failed: "source" })).toEqual({ failed: [] });
  });
});

describe("draft rows are whitelisted", () => {
  it("drops extra keys and keeps optional names and the title snapshot", () => {
    expect(safeDraft({ ...draft(), debug: "canary" } as ProductionDraft)).toEqual(draft());
    const legacy = { ...draft() } as Partial<ProductionDraft>; delete legacy.title_text; delete legacy.requested_by_name; delete legacy.decided_by_name;
    expect(safeDraft(legacy as ProductionDraft)).toMatchObject({ title_text: null, requested_by_name: null, decided_by_name: null });
  });
  it("keeps a loudness that was not measured, and says when the audio was left as is", () => {
    const quiet = safe({ loudness: { integrated_lufs: -61.2, true_peak_dbtp: null, normalized: false } });
    expect(quiet.loudness).toEqual({ integrated_lufs: -61.2, true_peak_dbtp: null, normalized: false });
    const html = view({ list: { items: [quiet], understanding: null } }); expect(html).toContain("-61.2"); expect(html).toContain(p.loudnessSkipped);
    expect(safe({ loudness: { integrated_lufs: null, true_peak_dbtp: null, normalized: false } }).loudness?.integrated_lufs).toBeNull();
  });
  it("drops a row that breaks the contract (fail closed)", () => {
    for (const bad of [{ state: "paused" }, { template: "report_16x9" }, { aspect: "vertical" }, { file_id: "not-a-uuid" }, { reject_reason: "boring" }, { edl_summary: undefined }, { loudness: { integrated_lufs: "x" } }])
      expect(safeDraft(draft(bad as Partial<ProductionDraft>))).toBeNull();
    // اسم أو لقطة عنوان لا تصح تُعرض كأنها غائبة، ولا تُسقط الصفّ
    expect(safeDraft(draft({ requested_by_name: " name", title_text: "عنوان\u202E" }))).toMatchObject({ requested_by_name: null, title_text: null });
  });
  it("reads the understanding state from its lists only", () => {
    expect(safeUnderstanding({ transcript: "pending", shots: "ready", extra: 1 })).toEqual({ transcript: "pending", shots: "ready" });
    expect(safeUnderstanding({ transcript: "maybe", shots: "ready" })).toBeNull(); expect(safeUnderstanding(undefined)).toBeNull();
  });
  it("chooses the selected draft, else the newest ready one to review, else the newest", () => {
    const a = safe({ id: "80000000-0000-4000-8000-00000000000a", state: "rendering" }), b = safe({ id: "80000000-0000-4000-8000-00000000000b" }), c = safe({ id: "80000000-0000-4000-8000-00000000000c", review: "approved" });
    expect(chosenDraft([a, b, c], null)?.id).toBe(b.id); expect(chosenDraft([a, c], null)?.id).toBe(a.id); expect(chosenDraft([a, b, c], c.id)?.id).toBe(c.id); expect(chosenDraft([], null)).toBeNull();
    expect([a, b, c].map(draftView)).toEqual(["rendering", "pending", "approved"]);
  });
  it("compares the title snapshot after removing direction marks, else the version", () => {
    expect(changedSince({ material_version: 1, title_text: "عنوان تجريبي" }, { title: "\u200Fعنوان تجريبي ", version: 4 })).toBeNull();
    expect(changedSince({ material_version: 1, title_text: "عنوان" }, { title: "عنوان جديد", version: 1 })).toBe("title");
    expect(changedSince({ material_version: 1, title_text: null }, { title: "x", version: 2 })).toBe("material"); expect(changedSince({ material_version: 2, title_text: null }, { title: "x", version: 2 })).toBeNull();
  });
});

describe("soundbite speech", () => {
  const doc = { format_version: 1, segments: [{ start: 12.4, end: 21.8, text: "x", words: [{ start: 12.46, end: 12.9, text: "كلمة" }, { start: 13.0, end: 13.5, text: "\u202Eثانية" }, { start: 21.0, end: 21.6, text: "ثالثة" }] }, { start: 40, end: 42, text: "y", words: [{ start: 40.0, end: 40.5, text: "خارج" }] }] };
  it("returns only the words inside soundbite ranges, cleaned, and nothing of the rest of the transcript", () => {
    const clips = safeEdl(edl())!.clips, speech = soundbiteSpeech(doc, clips)!;
    expect(speech).toEqual([{ index: 0, text: "كلمة ثانية ثالثة" }]); expect(JSON.stringify(speech)).not.toContain("خارج");
    expect(soundbiteSpeech({ segments: [{ words: [{ start: "x" }] }] }, clips)).toBeNull(); expect(soundbiteSpeech(null, clips)).toBeNull();
  });
});

describe("polling and the rest", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("polls while a draft is unfinished or understanding is pending, and stops after", async () => {
    vi.useFakeTimers();
    const pages: DraftList[] = [{ items: [], understanding: { transcript: "pending", shots: "pending" } }, { items: [safe({ state: "requested", file_id: null, cover_file_id: null, completed_at: null, started_at: null, output_duration_ms: null, loudness: null })], understanding: { transcript: "ready", shots: "ready" } }, { items: [safe()], understanding: { transcript: "ready", shots: "ready" } }];
    expect(pages.map(shouldPollDrafts)).toEqual([true, true, false]);
    const load = vi.fn(async () => pages[Math.min(load.mock.calls.length - 1, 2)]);
    const stop = pollWhile(load, () => {}, () => 503, shouldPollDrafts, productionPollMs);
    await vi.advanceTimersByTimeAsync(0); expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(productionPollMs * 2); expect(load).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(productionPollMs * 5); expect(load).toHaveBeenCalledTimes(3);
    stop();
  });
  it("words a finished or failed draft notification as production, and plays drafts through the BFF only", () => {
    const n = (type: string) => ({ id: "x", type, title: "", priority: "normal", state: "sent", created_at: "2026-12-12T10:00:00Z" }) as Notification;
    expect(notificationKind(n("production.completed"))).toEqual({ word: "production", icon: "film", urgent: false }); expect(notificationKind(n("production.failed")).word).toBe("production");
    const path = "/api/bff/materials/20000000-0000-4000-8000-000000000002/production-drafts/80000000-0000-4000-8000-000000000001/content";
    expect(playerSource(path, "https://example.test")).toBe(`https://example.test${path}`);
    for (const bad of [path.replace("/content", "/speech"), path.replace("/content", "/cover"), path.replace("production-drafts", "renders")]) expect(() => playerSource(bad, "https://example.test")).toThrow();
  });
});
