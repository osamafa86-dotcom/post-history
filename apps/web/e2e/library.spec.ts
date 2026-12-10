import { expect, test, type Page } from "@playwright/test";
import ar from "../messages/ar.json" with { type: "json" };
import en from "../messages/en.json" with { type: "json" };

// المكتبة المرئية (ADR 0124): الوارد شبكة بطاقات بملصق ومعاينة مباشرة، والقائمة خيار محفوظ للمتصفح.
const l = ar.shell.inbox.library, id = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, "0")}`, title = (n: number) => `مادة اختبار اصطناعية ${String(n).padStart(3, "0")}`;
const proxy = (n: number) => `/api/bff/materials/${id(n)}/files/30000000-0000-4000-8000-${String(n).padStart(12, "0")}/content`;
const thumb = (n: number) => `/api/bff/materials/${id(n)}/files/40000000-0000-4000-8000-${String(n).padStart(12, "0")}/content`;
async function login(page: Page, role: string, locale: "ar" | "en" = "ar") {
  const m = locale === "ar" ? ar : en;
  await page.goto(`/${locale}/login`); await page.getByLabel(m.email).fill(`${role}@example.test`); await page.getByLabel(m.password, { exact: true }).fill("synthetic-password"); await page.getByLabel(m.totp, { exact: true }).fill("123456");
  await page.getByRole("button", { name: m.signIn, exact: true }).click(); await page.waitForURL(url => !url.pathname.endsWith("/login"));
}
const card = (page: Page, n: number) => page.locator("[data-testid='material-row'], [data-testid='mine-row']").filter({ hasText: title(n) });
test.beforeEach(async ({ request }) => { await request.post("http://127.0.0.1:3201/__test/reset"); });

test("the inbox lands as a library grid: three columns on a landscape iPad, two portrait, one on a phone, and the list is a remembered choice", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 }); await login(page, "reviewer");
  await expect(page).toHaveURL(/\/ar\/inbox$/); await expect(page.getByTestId("library-grid")).toBeVisible(); await expect(page.getByTestId("material-row")).toHaveCount(50);
  const columns = async () => new Set(await page.getByTestId("material-row").evaluateAll(cards => cards.slice(0, 6).map(c => Math.round(c.getBoundingClientRect().x)))).size;
  expect(await columns()).toBe(3);
  const first = card(page, 1);
  // ملصق كسول من المصغّرة، ورقم الإيصال في القائمة وحدها، والحالات الثلاث رقائق منفصلة في صف واحد.
  await expect(first.getByTestId("card-poster")).toHaveAttribute("loading", "lazy"); await expect(first.getByTestId("card-poster")).toHaveAttribute("src", new RegExp(`${thumb(1)}$`));
  await expect(first).not.toContainText("RCPT-20261020-000001");
  const chips = first.locator(".library-states [data-track]"); await expect(chips).toHaveCount(3);
  expect(new Set(await chips.evaluateAll(list => list.map(c => Math.round(c.getBoundingClientRect().top)))).size).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 820, height: 1180 }); expect(await columns()).toBe(2);
  await page.setViewportSize({ width: 390, height: 844 }); expect(await columns()).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  // القائمة خيار يُحفظ لهذا المتصفح، والعودة إلى الشبكة كذلك.
  await page.setViewportSize({ width: 1180, height: 820 });
  const toggle = page.getByTestId("view-toggle"); await expect(toggle.getByRole("button", { name: l.grid })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  await toggle.getByRole("button", { name: l.list }).click(); await expect(page.locator(".inbox-rows .inbox-row")).toHaveCount(50); await expect(page.getByTestId("library-grid")).toHaveCount(0);
  await expect(card(page, 1)).toContainText("RCPT-20261020-000001");
  await page.reload(); await expect(page.locator(".inbox-rows .inbox-row")).toHaveCount(50); await expect(page.getByTestId("view-toggle").getByRole("button", { name: l.list })).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("view-toggle").getByRole("button", { name: l.grid }).click(); await page.reload(); await expect(page.getByTestId("library-grid")).toBeVisible();
});

test("resting the pointer on a card plays the light copy silently in place, one at a time, and reduced motion turns it off", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 }); await login(page, "reviewer"); await expect(page.getByTestId("material-row")).toHaveCount(50);
  await card(page, 1).getByTestId("card-media").hover(); await expect(page.getByTestId("card-video")).toHaveCount(1);
  const video = card(page, 1).getByTestId("card-video");
  await expect(video).toHaveAttribute("src", new RegExp(`${proxy(1)}$`)); await expect(video).toHaveAttribute("preload", "none"); await expect(video).toHaveAttribute("data-mode", "hover");
  expect(await video.evaluate(v => (v as HTMLVideoElement).muted && !(v as HTMLVideoElement).controls)).toBe(true);
  await card(page, 2).getByTestId("card-media").hover(); await expect(card(page, 2).getByTestId("card-video")).toBeVisible(); await expect(page.getByTestId("card-video")).toHaveCount(1);
  await page.mouse.move(5, 5); await expect(page.getByTestId("card-video")).toHaveCount(0);
  // مرور سريع فوق البطاقة لا يشغّل شيئًا.
  await card(page, 4).getByTestId("card-media").hover(); await page.mouse.move(5, 5); await page.waitForTimeout(600); await expect(page.getByTestId("card-video")).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await card(page, 1).getByTestId("card-media").hover(); await page.waitForTimeout(700); await expect(page.getByTestId("card-video")).toHaveCount(0);
  // وزرّ التشغيل يبقى: في المكان بأدوات تحكم، صامتًا حتى يرفع صاحبه الصوت.
  await card(page, 1).getByTestId("card-play").click(); const inline = card(page, 1).getByTestId("card-video");
  await expect(inline).toHaveAttribute("data-mode", "inline"); expect(await inline.evaluate(v => (v as HTMLVideoElement).controls && (v as HTMLVideoElement).muted)).toBe(true);
  // صوت رفعه صاحبه يبقى مع تحديث الوارد كل ثانية.
  await inline.evaluate(v => { (v as HTMLVideoElement).muted = false; }); await page.waitForTimeout(2200); expect(await inline.evaluate(v => (v as HTMLVideoElement).muted)).toBe(false);
  await card(page, 1).getByTestId("card-stop").click(); await expect(page.getByTestId("card-video")).toHaveCount(0);
});

test.describe("on a touch tablet", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 820, height: 1180 } });
  test("the play button plays in place with controls, and a second one stops the first", async ({ page }) => {
    await login(page, "reviewer"); await expect(page.getByTestId("material-row")).toHaveCount(50);
    await card(page, 1).getByTestId("card-play").tap(); await expect(card(page, 1).getByTestId("card-video")).toHaveAttribute("data-mode", "inline");
    await card(page, 2).getByTestId("card-play").tap(); await expect(card(page, 2).getByTestId("card-video")).toBeVisible();
    await expect(page.getByTestId("card-video")).toHaveCount(1);
    for (const button of await card(page, 1).getByRole("button").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });
});

test("the quick preview opens the existing player over the inbox, steps through the order shown with the arrows and closes with Esc", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 }); await login(page, "reviewer"); await expect(page.getByTestId("material-row")).toHaveCount(50);
  // الترتيب المعروض الأحدث تصويرًا أولًا: 050 ثم 049 ثم 048.
  const opener = card(page, 49).getByTestId("quick-open"); await opener.click({ position: { x: 12, y: 12 } });
  const dialog = page.getByTestId("quick-preview"); await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: title(49) })).toBeVisible(); await expect(dialog.getByTestId("material-player")).toBeVisible();
  await expect(dialog.getByTestId("quick-position")).toHaveText(l.position.replace("{n}", "2").replace("{total}", "50"));
  await expect(dialog.getByRole("link", { name: l.openMaterial })).toHaveAttribute("href", `/ar/materials/${id(49)}`);
  // في العربية التالية إلى اليسار كما تجري الشبكة.
  await page.keyboard.press("ArrowLeft"); await expect(dialog.getByRole("heading", { name: title(48) })).toBeVisible();
  await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight"); await expect(dialog.getByRole("heading", { name: title(50) })).toBeVisible();
  await expect(dialog.getByTestId("quick-previous")).toBeDisabled(); await page.keyboard.press("ArrowRight"); await expect(dialog.getByRole("heading", { name: title(50) })).toBeVisible();
  await dialog.getByTestId("quick-next").click(); await expect(dialog.getByRole("heading", { name: title(49) })).toBeVisible();
  await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0); await expect(opener).toBeFocused();
  await expect(page).toHaveURL(/\/ar\/inbox$/);
});

test("a sensitive material stays under its veil until an explicit click: no picture is requested, nothing plays on hover", async ({ page }) => {
  await page.request.post("http://127.0.0.1:3201/__test/library");
  const asked: string[] = []; page.on("request", request => { if (request.url().includes(id(8))) asked.push(new URL(request.url()).pathname); });
  await page.setViewportSize({ width: 1440, height: 900 }); await login(page, "reviewer"); await expect(page.getByTestId("material-row")).toHaveCount(50);
  const sensitive = card(page, 8); await sensitive.scrollIntoViewIfNeeded();
  await expect(sensitive).toHaveAttribute("data-sensitive", "concealed"); await expect(sensitive.getByTestId("card-sensitive")).toHaveText(ar.mine.sensitive);
  await expect(sensitive.getByTestId("card-veil")).toContainText(`${ar.upload.minors}${ar.shell.listSeparator}${ar.upload.graphic}`);
  await expect(sensitive.locator("img")).toHaveCount(0); await expect(sensitive.getByTestId("card-play")).toHaveCount(0);
  await sensitive.getByTestId("card-media").hover(); await page.waitForTimeout(700); await expect(page.getByTestId("card-video")).toHaveCount(0);
  // المعاينة السريعة تحت الغطاء نفسه.
  await sensitive.getByTestId("quick-open").click({ position: { x: 12, y: 12 } }); const dialog = page.getByTestId("quick-preview");
  await expect(dialog.getByTestId("card-veil")).toBeVisible(); await expect(dialog.getByTestId("material-player")).toHaveCount(0); await page.keyboard.press("Escape");
  expect(asked.filter(path => path.includes("/files/"))).toEqual([]);
  await sensitive.getByRole("button", { name: l.revealOf.replace("{title}", title(8)) }).click();
  await expect(sensitive).toHaveAttribute("data-sensitive", "revealed"); await expect(sensitive.getByTestId("card-poster")).toBeVisible();
  // بعد الكشف يُشغَّل بزرّه وحده، لا بالوقوف.
  await page.mouse.move(5, 5); await sensitive.getByTestId("card-media").hover(); await page.waitForTimeout(700); await expect(page.getByTestId("card-video")).toHaveCount(0);
  await sensitive.getByTestId("card-play").click(); await expect(sensitive.getByTestId("card-video")).toHaveAttribute("data-mode", "inline");
});

test("a material without a file says so: not arrived yet with its upload share, receipt failed and invalid file in red; and a refused derivative is a quiet lock", async ({ page }) => {
  await page.request.post("http://127.0.0.1:3201/__test/library");
  await page.route(`**${thumb(10)}`, route => route.fulfill({ status: 404, body: "" }));
  await page.setViewportSize({ width: 1180, height: 820 }); await login(page, "reviewer"); await expect(page.getByTestId("material-row")).toHaveCount(50);
  const awaiting = card(page, 5).getByTestId("card-status");
  await expect(awaiting).toHaveAttribute("data-status", "awaiting"); await expect(awaiting).toContainText(l.awaiting); await expect(awaiting.getByTestId("card-progress")).toHaveText("25%");
  await expect(card(page, 7).getByTestId("card-status")).toHaveAttribute("data-status", "failed"); await expect(card(page, 7).getByTestId("card-status")).toContainText(ar.states.technical_state.failed);
  await expect(card(page, 6).getByTestId("card-status")).toHaveAttribute("data-status", "invalid"); await expect(card(page, 6).getByTestId("card-status")).toContainText(ar.mediaInvalid.badge);
  for (const n of [6, 7]) await expect(card(page, n).getByTestId("card-status")).toHaveClass(/\bdanger\b/);
  await expect(awaiting).not.toHaveClass(/\bdanger\b/);
  await expect(card(page, 5).locator("img, video")).toHaveCount(0);
  // أصلان ومدة: «ملفان» و«1:05» على الملصق.
  await expect(card(page, 9).getByTestId("card-duration")).toHaveText("1:05"); await expect(card(page, 9).locator(".library-files")).toHaveText(ar.shell.inbox.files.two);
  const refused = card(page, 10); await refused.scrollIntoViewIfNeeded();
  await expect(refused.getByTestId("card-locked")).toContainText(l.locked); await expect(refused.locator("[role='alert']")).toHaveCount(0);
});

test("each role lands on its own library: the desk on the inbox grid in English too, the reporter outside the inbox", async ({ page, context }) => {
  for (const role of ["reviewer", "chief", "admin"]) {
    await context.clearCookies(); await page.setViewportSize({ width: 1180, height: 820 }); await login(page, role, "en");
    await expect(page).toHaveURL(/\/en\/inbox$/); await expect(page.getByTestId("library-grid")).toBeVisible(); await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  }
  await expect(page.getByTestId("view-toggle").getByRole("button", { name: en.shell.inbox.library.grid })).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("material-row").first().getByTestId("quick-open").click({ position: { x: 12, y: 12 } }); const dialog = page.getByTestId("quick-preview");
  // في الإنجليزية التالية إلى اليمين.
  await page.keyboard.press("ArrowRight"); await expect(dialog.getByTestId("quick-position")).toHaveText(en.shell.inbox.library.position.replace("{n}", "2").replace("{total}", "50"));
  await context.clearCookies(); await login(page, "reporter"); await expect(page).toHaveURL(/\/ar\/my-materials$/); await expect(page.getByTestId("mine-row").first()).toHaveClass(/library-card/);
});

test("the reporter's «my materials» is the same library over their own materials: live preview, and the quick preview in the order shown", async ({ page }) => {
  await page.request.post("http://127.0.0.1:3201/__test/library");
  await page.setViewportSize({ width: 1180, height: 820 }); await login(page, "reporter"); await expect(page).toHaveURL(/\/ar\/my-materials$/);
  const cards = page.getByTestId("mine-row"); await expect(cards).toHaveCount(100);
  // ما يحتاج إجراءً: أوله فوق المعرض والبقية بزرّ، والبطاقة نفسها تقول حالها.
  await expect(page.getByTestId("mine-action")).toHaveCount(3); await page.getByTestId("mine-action-more").click(); await expect(page.getByTestId("mine-action")).toHaveCount(4);
  await expect(card(page, 5).getByTestId("card-status")).toHaveAttribute("data-status", "awaiting");
  expect(new Set(await cards.evaluateAll(list => list.slice(0, 6).map(c => Math.round(c.getBoundingClientRect().x)))).size).toBe(3);
  await expect(cards.first().locator(".library-states [data-track]")).toHaveCount(3);
  await cards.first().getByTestId("card-media").hover(); await expect(cards.first().getByTestId("card-video")).toHaveAttribute("data-mode", "hover");
  await page.mouse.move(5, 5); await cards.nth(1).getByTestId("quick-open").click({ position: { x: 12, y: 12 } });
  const dialog = page.getByTestId("quick-preview"); await expect(dialog.getByTestId("quick-position")).toHaveText(l.position.replace("{n}", "2").replace("{total}", "100"));
  await page.keyboard.press("ArrowLeft"); await expect(dialog.getByTestId("quick-position")).toHaveText(l.position.replace("{n}", "3").replace("{total}", "100"));
  await expect(dialog.getByRole("heading", { name: await cards.nth(2).locator(".library-title").innerText() })).toBeVisible();
  await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("the ready archive uses the same card: poster, quick preview, and its sensitive material under the veil", async ({ page }) => {
  await page.request.post("http://127.0.0.1:3201/__test/published");
  await page.setViewportSize({ width: 1180, height: 820 }); await login(page, "reviewer"); await page.goto("/ar/archive");
  const cards = page.getByTestId("archive-card"); await expect(cards).toHaveCount(5); await expect(cards.first()).toHaveClass(/library-card/);
  await expect(page.locator("[data-testid='archive-card'][data-sensitive='concealed']")).toHaveCount(1);
  await expect(page.locator("[data-testid='archive-card'][data-sensitive='concealed'] img")).toHaveCount(0);
  await cards.first().getByTestId("quick-open").click({ position: { x: 12, y: 12 } }); await expect(page.getByTestId("quick-preview").getByTestId("material-player")).toBeVisible();
});

test("on an iPad the head actions are one row, the four numbers line up, each chip row scrolls on one line, and the rail names stay on one line", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 }); await login(page, "admin"); await expect(page.getByTestId("material-row")).toHaveCount(50);
  const tops = (selector: string) => page.locator(selector).evaluateAll(list => new Set(list.map(e => Math.round(e.getBoundingClientRect().top))).size);
  for (const [width, height] of [[1180, 820], [820, 1180], [1024, 768]]) {
    await page.setViewportSize({ width, height }); await expect(page.getByTestId("kpis").locator(".kpi strong").first()).toBeVisible();
    expect(await tops(".inbox-head .page-actions > *"), `${width}: head actions`).toBe(1);
    expect(await tops(".inbox-kpis .kpi"), `${width}: numbers`).toBe(1);
    expect(new Set(await page.locator(".inbox-kpis .kpi").evaluateAll(list => list.map(e => Math.round(e.getBoundingClientRect().height)))).size, `${width}: number heights`).toBe(1);
    for (const row of await page.locator(".inbox-tools .quick-tabs").all()) expect(new Set(await row.locator(".chip").evaluateAll(list => list.map(e => Math.round(e.getBoundingClientRect().top)))).size, `${width}: chip row`).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${width}: page width`).toBeLessThanOrEqual(0);
    if (width < 1200) for (const height of await page.getByTestId("sidebar").locator(".nav-short").evaluateAll(list => list.map(e => e.getBoundingClientRect().height))) expect(height, `${width}: rail name on one line`).toBeLessThanOrEqual(20);
  }
  await expect(page.getByTestId("sidebar").locator(".nav-short").filter({ hasText: ar.shell.short.admin })).toBeVisible();
  await expect(page.getByRole("button", { name: ar.refresh })).toBeVisible();
});

test("the wall shows a small poster on each tile it can, none for sensitive material, and plays nothing", async ({ page }) => {
  await page.request.post("http://127.0.0.1:3201/__test/library"); await page.emulateMedia({ reducedMotion: "reduce" });
  const asked: string[] = []; page.on("request", request => { if (request.url().includes(id(15))) asked.push(new URL(request.url()).pathname); });
  await page.setViewportSize({ width: 1920, height: 1080 }); await login(page, "reviewer"); await page.goto("/ar/board?display=1");
  const tiles = page.getByTestId("wall-card"); await expect(tiles).toHaveCount(8);
  await expect(tiles.filter({ hasText: title(10) }).getByTestId("wall-poster")).toHaveAttribute("src", new RegExp(`${thumb(10)}$`));
  await expect(tiles.filter({ hasText: title(15) }).locator("img")).toHaveCount(0); await expect(tiles.filter({ hasText: title(5) }).locator("img")).toHaveCount(0);
  await expect(page.locator("[data-testid='board-display'] video")).toHaveCount(0);
  expect(asked.filter(path => path.includes("/files/"))).toEqual([]);
  const foot = await page.locator(".wall-foot").boundingBox(); expect(foot!.y + foot!.height).toBeLessThanOrEqual(1080);
});
