import { expect, test, type Page, type Route } from "@playwright/test";
import ar from "../messages/ar.json" with { type: "json" };
import en from "../messages/en.json" with { type: "json" };
import assets from "../tests/media-fixture.json" with { type: "json" };

// «المسودة الآلية» (ADR 0127، الخطة §6): نقاط المسودة في الـBFF مُحاكاة في المتصفح كنسخ القالب، والمادة من الخادم الاصطناعي بنص محايد وحده.
const id = "20000000-0000-4000-8000-000000000002", draftId = "80000000-0000-4000-8000-000000000001", user = "10000000-0000-4000-8000-000000000001";
const p = ar.production;
const draft = (patch: Record<string, unknown> = {}) => ({
  id: draftId, material_id: id, material_version: 1, source_file_id: "50000000-0000-4000-8000-000000000002", template: "news_report", aspect: "horizontal", target_duration_ms: 90000, trigger: "auto", regenerate_of: null,
  requested_by: null, requested_by_name: null, warning_card: false, title_text: "عنوان تجريبي", state: "ready", failure_reason: null, review: "pending", decided_by: null, decided_by_name: null, decided_at: null, reject_reason: null, reject_note: null,
  file_id: "81000000-0000-4000-8000-000000000001", cover_file_id: "82000000-0000-4000-8000-000000000001", produced_file_id: null, output_duration_ms: 88120, loudness: { integrated_lufs: -14.1, true_peak_dbtp: -1.4, normalized: true },
  requested_at: "2026-12-12T10:00:00Z", started_at: "2026-12-12T10:01:00Z", completed_at: "2026-12-12T10:03:00Z", edl_summary: { soundbites: 1, b_roll: 1, excluded: 3 }, ...patch,
});
const queued = { state: "requested", file_id: null, cover_file_id: null, started_at: null, completed_at: null, output_duration_ms: null, loudness: null };
const edl = (template = "news_report", speech = "transcript") => ({
  format_version: 1, rules_version: "assembly-v1", status: "draft", route: "local", template, aspect: template === "news_report" ? "horizontal" : "vertical", target_duration_ms: 90000, source_start_pts_us: 0, speech_source: speech,
  output: { duration_ms: 88120, body_ms: 84120, sequence: [] },
  clips: [{ index: 0, in_ms: 12340, out_ms: 21880, at_ms: 2000, role: "soundbite", reasons: ["soundbite_whole", "chronological"] }, { index: 1, in_ms: 30100, out_ms: 33700, at_ms: 11540, role: "b_roll", reasons: ["best_remaining_shot"] }],
  excluded: [{ in_ms: 0, out_ms: 3100, reason: "shaky" }, { in_ms: 5200, out_ms: 6900, reason: "silence" }, { in_ms: 7000, out_ms: 9100, reason: "false_start" }],
  overlays: { captions: { burned_in: template === "vertical_story" && speech === "transcript" }, warning_card: false }, cover: {}, finishing: { loudness_target_lufs: -14 }, notes: [],
});
type Mock = { list: { items: Record<string, unknown>[]; understanding: Record<string, string> | null }; gets: number; posts: { path: string; key: string | null; body: Record<string, unknown> }[]; speech: number; reply?: (route: Route) => Promise<void> };
test.use({ timezoneId: "UTC" });

async function login(page: Page, role = "reviewer", locale: "ar" | "en" = "ar") {
  const m = locale === "ar" ? ar : en;
  await page.goto(`/${locale}/login`); await page.getByLabel(m.email).fill(`${role}@example.test`); await page.getByLabel(m.password, { exact: true }).fill("synthetic-password"); await page.getByLabel(m.totp, { exact: true }).fill("123456");
  await page.getByRole("button", { name: m.signIn, exact: true }).click(); await expect(page.getByTestId("material-row")).toHaveCount(50);
}
async function setup(page: Page, list: Mock["list"], material: Record<string, unknown> = {}) {
  const mock: Mock = { list, gets: 0, posts: [], speech: 0 };
  await page.route(`**/api/bff/materials/${id}`, async route => {
    const response = await route.fetch(), data = await response.json();
    await route.fulfill({ response, json: { ...data, title: "عنوان تجريبي", editorial_state: "accepted", sensitivity: { minors: false, injured: false, graphic: false }, ...material } });
  });
  await page.route(`**/api/bff/materials/${id}/production-drafts`, async route => {
    if (route.request().method() === "GET") { mock.gets++; return route.fulfill({ json: mock.list }); }
    mock.posts.push({ path: "create", key: route.request().headers()["idempotency-key"] ?? null, body: route.request().postDataJSON() });
    if (mock.reply) return mock.reply(route);
    const body = route.request().postDataJSON(), created = draft({ ...queued, id: "80000000-0000-4000-8000-000000000009", trigger: "on_demand", requested_by: user, template: body.template, aspect: body.template === "news_report" ? "horizontal" : "vertical", target_duration_ms: body.target_duration_s * 1000, regenerate_of: body.regenerate_of ?? null });
    mock.list = { ...mock.list, items: [created, ...mock.list.items] }; return route.fulfill({ status: 202, json: created });
  });
  await page.route(`**/api/bff/materials/${id}/production-drafts/*`, async route => {
    const row = mock.list.items.find(item => route.request().url().endsWith(String(item.id)));
    return row ? route.fulfill({ json: { ...row, edl: edl(String(row.template)) } }) : route.fulfill({ status: 404, json: { code: "request_failed" } });
  });
  await page.route(`**/api/bff/materials/${id}/production-drafts/*/decision`, async route => {
    const body = route.request().postDataJSON(); mock.posts.push({ path: "decision", key: route.request().headers()["idempotency-key"] ?? null, body });
    if (mock.reply) return mock.reply(route);
    const decided: Record<string, unknown> = { ...mock.list.items[0], review: body.decision === "approve" ? "approved" : "rejected", decided_by: user, decided_at: "2026-12-12T10:05:00Z", reject_reason: body.reason ?? null, reject_note: body.note ?? null };
    mock.list = { ...mock.list, items: [decided, ...mock.list.items.slice(1)] }; return route.fulfill({ json: { ...decided, edl: edl(String(decided.template)) } });
  });
  await page.route(`**/api/bff/materials/${id}/production-drafts/*/content`, route => route.fulfill({ body: Buffer.from(assets.mp4, "base64"), headers: { "Content-Type": "video/mp4" } }));
  await page.route(`**/api/bff/materials/${id}/production-drafts/*/cover`, route => route.fulfill({ body: Buffer.from(assets.png, "base64"), headers: { "Content-Type": "image/png" } }));
  await page.route(`**/api/bff/materials/${id}/production-drafts/*/speech`, route => { mock.speech++; return route.fulfill({ json: { clips: [{ index: 0, text: "كلام تجريبي في المقتطف" }] } }); });
  return mock;
}
const open = async (page: Page, locale: "ar" | "en" = "ar") => { await page.goto(`/${locale}/materials/${id}`); await expect(page.getByTestId("production-drafts")).toBeVisible(); };
const card = (page: Page) => page.getByTestId("production-drafts");
const request = (page: Page, m = ar) => card(page).getByRole("button", { name: m.production.request, exact: true });

test("feature off (404) or a role outside the review roles hides the card", async ({ page }) => {
  await login(page);
  const listed = page.waitForResponse(r => r.url().endsWith(`/materials/${id}/production-drafts`));
  await page.goto(`/ar/materials/${id}`); expect((await listed).status()).toBe(204);
  await expect(page.getByRole("heading", { name: ar.shell.material.states, exact: true })).toBeVisible(); await expect(card(page)).toHaveCount(0);
  // مدير النظام ليس من أدوار المراجعة (قرار المنسّق): لا بطاقة ولا طلب
  await page.context().clearCookies(); await login(page, "admin", "en"); const mock = await setup(page, { items: [draft()], understanding: null });
  await page.goto(`/en/materials/${id}`); await expect(page.getByRole("heading", { name: en.shell.material.states, exact: true })).toBeVisible();
  await expect(card(page)).toHaveCount(0); expect(mock.gets).toBe(0);
});

test("from understanding to a ready draft: polling, the player and cover, the EDL and the history; polling stops when nothing runs", async ({ page }) => {
  await login(page); await page.clock.install(); const mock = await setup(page, { items: [], understanding: { transcript: "pending", shots: "pending" } });
  await open(page);
  await expect(card(page)).toContainText(p.rule); await expect(page.getByTestId("production-understanding")).toHaveText(p.understanding); await expect(card(page)).toContainText(p.empty);
  const before = mock.gets;
  mock.list = { items: [draft(queued)], understanding: { transcript: "ready", shots: "ready" } };
  await page.clock.runFor(10500); await expect(page.getByTestId("production-understanding")).toHaveCount(0);
  await expect(page.getByTestId("production-state")).toHaveText(p.view.requested); await expect(page.getByTestId("production-row")).toContainText(p.trigger.auto);
  mock.list = { items: [draft({ ...queued, state: "rendering", started_at: "2026-12-12T10:01:00Z" })], understanding: { transcript: "ready", shots: "ready" } };
  await page.clock.runFor(10500); await expect(page.getByTestId("production-state")).toHaveText(p.view.rendering);
  const bar = card(page).getByRole("progressbar", { name: p.renderingAria }); await expect(bar).toBeVisible(); expect(await bar.getAttribute("aria-valuenow")).toBeNull();
  mock.list = { items: [draft()], understanding: { transcript: "ready", shots: "ready" } };
  await page.clock.runFor(10500); await expect(page.getByTestId("production-state")).toHaveText(p.view.pending); await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect.poll(() => mock.gets).toBe(before + 3);
  await page.clock.runFor(40000); expect(mock.gets).toBe(before + 3);
  // المشغّل نفسه، والغلاف، والجهارة المقيسة، وقائمة القص بأسبابها، والسجل
  const panel = page.getByTestId("production-panel");
  await expect(panel.getByTestId("material-player")).toHaveAttribute("data-shape", "landscape"); await expect(panel.getByRole("img", { name: p.coverAlt })).toBeVisible();
  await expect(panel.getByTestId("production-loudness")).toContainText("-14.1");
  const clips = panel.getByTestId("edl-clip"); await expect(clips).toHaveCount(2);
  await expect(clips.nth(0)).toContainText(p.roles.soundbite); await expect(clips.nth(0)).toContainText("00:12.3–00:21.9"); await expect(clips.nth(0)).toContainText(p.reasons.soundbite_whole);
  await expect(clips.nth(1)).toContainText(p.roles.b_roll); await expect(clips.nth(1)).toContainText(p.reasons.best_remaining_shot);
  await panel.getByText(p.edl.excluded.replace("{n}", "3")).click(); await expect(panel.getByTestId("edl-excluded-row")).toHaveCount(3); await expect(panel.getByTestId("edl-excluded")).toContainText(p.exclusions.false_start);
  await expect(panel.getByTestId("production-timeline").locator("li")).toHaveCount(3); await expect(panel.getByTestId("production-timeline")).toContainText(p.timeline.auto);
  expect(await page.locator(`[href*="signature"], [src*="signature"], [src*="81000000-"]`).count()).toBe(0);
  await page.screenshot({ path: ".artifacts/production-ar.png", fullPage: true });
});

test("request and regenerate: template bounds, the 9:16 help, an idempotent body, and refusals with their reasons", async ({ page }) => {
  await login(page); const mock = await setup(page, { items: [], understanding: { transcript: "ready", shots: "ready" } }), t = p.dialog;
  await open(page); await request(page).click(); const dialog = page.getByRole("dialog", { name: t.title });
  const seconds = dialog.getByLabel(t.duration.replace("{min}", "60").replace("{max}", "120")), submit = dialog.getByRole("button", { name: t.submit, exact: true });
  await expect(dialog.getByRole("radio", { name: p.templates.news_report })).toBeChecked(); await expect(seconds).toHaveValue("90"); await expect(dialog.getByTestId("vertical-help")).toHaveCount(0);
  await dialog.getByText(p.templates.vertical_story, { exact: true }).click(); await expect(dialog.getByTestId("vertical-help")).toHaveText(p.verticalHelp);
  const story = dialog.getByLabel(t.duration.replace("{min}", "30").replace("{max}", "60")); await expect(story).toHaveValue("45");
  await story.fill("61"); await expect(story).toHaveAttribute("aria-invalid", "true"); await expect(submit).toBeDisabled(); await expect(dialog).toContainText(t.durationError.replace("{min}", "30").replace("{max}", "60"));
  await story.fill("40"); await expect(submit).toBeEnabled(); await submit.click(); await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(mock.posts).toHaveLength(1); expect(mock.posts[0].key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(mock.posts[0].body).toEqual({ template: "vertical_story", target_duration_s: 40 });
  await expect(page.getByTestId("production-state")).toHaveText(p.view.requested); await expect(page.getByTestId("production-vertical-help")).toHaveText(p.verticalHelp);
  // «أعد الإنتاج» من مسودة فاشلة يُفتح بقالبها ومدتها ويرسل معرّفها
  mock.list = { items: [draft({ state: "failed", failure_reason: "title_overflow", file_id: null, cover_file_id: null, output_duration_ms: null, loudness: null, template: "vertical_story", aspect: "vertical", target_duration_ms: 50000 })], understanding: null };
  await page.reload(); await expect(page.getByTestId("production-failure")).toHaveText(p.failure.title_overflow);
  await card(page).getByRole("button", { name: p.regenerate, exact: true }).click(); const again = page.getByRole("dialog", { name: t.regenerateTitle });
  await expect(again.getByRole("radio", { name: p.templates.vertical_story })).toBeChecked(); await expect(again.getByLabel(t.duration.replace("{min}", "30").replace("{max}", "60"))).toHaveValue("50");
  await again.getByRole("button", { name: t.submit, exact: true }).click(); await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(mock.posts.at(-1)!.body).toEqual({ template: "vertical_story", target_duration_s: 50, regenerate_of: draftId });
  // الرفض بشروطه، ثم حدّ المسودات غير المنتهية
  mock.reply = route => route.fulfill({ status: 409, json: { code: "production_not_allowed", details: { failed: ["understanding", "editorial_state"] } } });
  await request(page).click(); await page.getByRole("dialog").getByRole("button", { name: t.submit, exact: true }).click(); await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(request(page)).toBeDisabled(); const blocked = page.getByTestId("production-blocked"); await expect(blocked).toContainText(p.blocked.understanding); await expect(blocked).toContainText(p.blocked.editorial_state);
  mock.reply = undefined; mock.list = { items: [1, 2, 3].map(n => draft({ ...queued, id: `80000000-0000-4000-8000-00000000000${n}` })), understanding: null }; await page.reload();
  await expect(request(page)).toBeDisabled(); await expect(page.getByTestId("production-blocked")).toContainText(p.blocked.limit);
});

test("decide: approve after a confirmation that publishes nothing, reject with a reason and a note, and a state conflict reloads", async ({ page }) => {
  await login(page); const mock = await setup(page, { items: [draft()], understanding: null }), d = p.decision;
  await open(page);
  await card(page).getByRole("button", { name: p.approve, exact: true }).click(); let dialog = page.getByRole("dialog", { name: d.approveTitle });
  await expect(dialog).toContainText(d.approveText); await dialog.getByRole("button", { name: d.approveSubmit, exact: true }).click(); await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(mock.posts.at(-1)).toMatchObject({ path: "decision", body: { decision: "approve" } });
  await expect(page.getByTestId("production-state")).toHaveText(p.view.approved); await expect(card(page).getByRole("button", { name: p.approve, exact: true })).toHaveCount(0);
  await expect(page.getByTestId("production-timeline")).toContainText(p.timeline.approved); await expect(page.getByTestId("production-timeline")).toContainText(ar.material.actorYou);
  mock.list = { items: [draft()], understanding: null }; await page.reload();
  await card(page).getByRole("button", { name: p.reject, exact: true }).click(); dialog = page.getByRole("dialog", { name: d.rejectTitle });
  const submit = dialog.getByRole("button", { name: d.rejectSubmit, exact: true }); await expect(submit).toBeDisabled();
  await dialog.getByRole("radio", { name: p.rejectReasons.captions_wrong }).check(); await dialog.getByLabel(d.note).fill("ملاحظة تجريبية"); await expect(submit).toBeEnabled(); await submit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0); expect(mock.posts.at(-1)!.body).toEqual({ decision: "reject", reason: "captions_wrong", note: "ملاحظة تجريبية" });
  await expect(page.getByTestId("production-state")).toHaveText(p.view.rejected.replace("{reason}", p.rejectReasons.captions_wrong)); await expect(page.getByTestId("production-panel")).toContainText("ملاحظة تجريبية");
  mock.list = { items: [draft()], understanding: null }; mock.reply = route => route.fulfill({ status: 409, json: { code: "production_state_conflict" } }); await page.reload();
  await card(page).getByRole("button", { name: p.approve, exact: true }).click(); await page.getByRole("dialog").getByRole("button", { name: d.approveSubmit, exact: true }).click();
  await expect(page.getByTestId("production-decision-blocked")).toContainText(p.blocked.state);
});

test("sensitive and changed: the warning line, approval held without a card, and the title changed since the draft", async ({ page }) => {
  await login(page); await setup(page, { items: [draft()], understanding: null }, { sensitivity: { minors: true, injured: false, graphic: false }, title: "عنوان جديد" });
  await open(page);
  await expect(page.getByTestId("production-sensitive")).toHaveText(p.sensitive); await expect(page.getByTestId("production-changed")).toHaveText(p.titleChanged);
  await expect(card(page).getByRole("button", { name: p.approve, exact: true })).toBeDisabled(); await expect(page.getByTestId("production-decision-blocked")).toContainText(p.blocked.warning_card);
});

test("the transcript panel: soundbite speech for an edit role on demand; a producer reads only the restriction", async ({ page }) => {
  await login(page, "chief"); let mock = await setup(page, { items: [draft()], understanding: null });
  await open(page); expect(mock.speech).toBe(0);
  await page.getByTestId("production-speech").getByText(p.speech.title).click(); await expect(page.getByTestId("speech-clip")).toHaveText(`${p.speech.clip.replace("{n}", "1")}كلام تجريبي في المقتطف`); expect(mock.speech).toBe(1);
  await page.context().clearCookies(); await login(page, "producer"); mock = await setup(page, { items: [draft()], understanding: null });
  await open(page); await expect(page.getByTestId("production-speech-restricted")).toContainText(p.speech.restricted); await expect(page.getByTestId("production-speech")).toHaveCount(0);
  await expect(card(page).getByRole("button", { name: p.approve, exact: true })).toBeEnabled(); expect(mock.speech).toBe(0);
});

test("a draft cut by sound level says so and has no transcript panel; a draft well short of its target says why", async ({ page }) => {
  await login(page, "chief"); const mock = await setup(page, { items: [draft({ template: "vertical_story", aspect: "vertical", target_duration_ms: 45000, output_duration_ms: 26600 })], understanding: { transcript: "disabled", shots: "ready" } });
  await page.route(`**/api/bff/materials/${id}/production-drafts/${draftId}`, route => route.fulfill({ json: { ...mock.list.items[0], edl: edl("vertical_story", "audio_energy") } }));
  await open(page); await expect(page.getByTestId("production-audio-energy")).toHaveText(p.audioEnergy); await expect(page.getByTestId("production-speech")).toHaveCount(0);
  await expect(page.getByTestId("production-panel").getByTestId("material-player")).toHaveAttribute("data-shape", "portrait");
  await expect(page.getByTestId("production-duration")).toHaveText(p.duration.replace("{duration}", p.seconds.replace("{s}", "26.6")).replace("{target}", p.seconds.replace("{s}", "45.0")));
  await expect(page.getByTestId("production-short")).toHaveText(p.shorterThanTarget);
});

test("phone in English: LTR chrome, 44px targets, the request sheet and no horizontal scroll", async ({ page }) => {
  await login(page, "reviewer", "en"); await page.setViewportSize({ width: 390, height: 844 }); await setup(page, { items: [draft()], understanding: null }); const m = en.production;
  await open(page, "en"); expect(await page.evaluate(() => document.documentElement.dir)).toBe("ltr");
  for (const name of [m.approve, m.reject, m.regenerate, m.request]) { const box = (await card(page).getByRole("button", { name, exact: true }).boundingBox())!; expect(box.height).toBeGreaterThanOrEqual(44); }
  const row = (await page.getByTestId("production-row").boundingBox())!; expect(row.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await request(page, en).click(); const dialog = page.getByRole("dialog", { name: m.dialog.title }); await expect(dialog).toBeVisible();
  const sheet = (await dialog.boundingBox())!; expect(Math.round(sheet.y + sheet.height)).toBe(844); expect(Math.round(sheet.width)).toBe(390);
  for (const target of [dialog.getByRole("button", { name: m.dialog.close, exact: true }), dialog.locator(".template-option").first(), dialog.getByRole("button", { name: m.dialog.submit, exact: true })]) { await target.scrollIntoViewIfNeeded(); expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44); }
  await page.screenshot({ path: ".artifacts/production-phone-en.png" });
});
