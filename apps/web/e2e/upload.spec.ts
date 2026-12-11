import { expect, test, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { truncateSync, writeFileSync } from "node:fs";
import ar from "../messages/ar.json" with { type: "json" };
const api = "http://127.0.0.1:3201";
type State = { state: string; receipt: string | null; ingest_tokens: number; cuts?: number; length?: number; offset?: number; patches?: number; resent?: number }[];
const uploads = async (page: Page) => (await (await page.request.get(`${api}/__test/uploads`)).json()) as State;

async function login(page: Page) {
  await page.goto("/ar/login");
  await page.getByLabel(ar.email).fill("reporter@example.test"); await page.getByLabel(ar.password, { exact: true }).fill("synthetic-password"); await page.getByLabel(ar.totp, { exact: true }).fill("123456");
  await page.getByRole("button", { name: ar.signIn, exact: true }).click();
  await expect(page).toHaveURL(/\/ar\/my-materials$/);
  await page.getByRole("link", { name: ar.upload.nav }).click();
  await expect(page.getByRole("heading", { name: ar.upload.title })).toBeVisible();
}
function camera(size: number, name = "A001C003_261021.MOV") { const buffer = randomBytes(size); return { file: { name, mimeType: "video/quicktime", buffer }, sha: createHash("sha256").update(buffer).digest("hex") }; }
/** المحافظة من القائمة ثم المنطقة من مناطقها (ADR 0126): الاختيار بالنقر على سطرها في القائمة. */
async function place(page: Page, governorate: string, area: string) {
  await page.getByLabel(ar.places.governorate, { exact: true }).selectOption(governorate);
  await page.getByLabel(ar.places.area, { exact: true }).fill(area);
  await page.getByRole("listbox", { name: ar.places.areaSearch }).getByRole("option", { name: new RegExp(`^${area}`) }).first().click();
}
/** سجلات الاستئناف في IndexedDB كما هي (بلا رمز ولا اسم ملف). */
const records = (page: Page) => page.evaluate(() => new Promise<{ material_id: string; session_id?: string; create: { client_sha256: string }; done?: { receipt: string | null } }[]>(resolve => {
  const open = indexedDB.open("post-history-uploads", 1);
  open.onupgradeneeded = () => { open.result.createObjectStore("pending", { keyPath: "key" }); };
  open.onsuccess = () => { const all = open.result.transaction("pending").objectStore("pending").getAll(); all.onsuccess = () => { resolve(all.result); open.result.close(); }; };
}));
/** كل ما في النموذج عدا النوع والوسوم (لا سؤال حساسية، ADR 0126). */
async function fields(page: Page) {
  await page.getByLabel(ar.upload.titleLabel).fill("لقطات من بطاقة الكاميرا"); await place(page, "دير البلح", "دير البلح");
  await page.getByLabel("العنوان", { exact: false }).and(page.locator("#field-headline")).fill("لقطات خام");
  await page.locator("#field-category").selectOption("news"); await page.locator("#field-consent").selectOption("true");
}
async function tag(page: Page, text: string) { await page.getByLabel(ar.shell.material.tagEditor.add).fill(text); await page.getByRole("button", { name: ar.shell.material.tagEditor.addButton, exact: true }).click(); }
async function describe(page: Page) {
  await page.getByRole("group", { name: ar.upload.types }).getByRole("button", { name: ar.types.raw_footage, exact: true }).click();
  await fields(page); await tag(page, "كاميرا");
  await page.getByRole("button", { name: ar.upload.start }).click();
}

test.beforeEach(async ({ request }) => { await request.post(`${api}/__test/reset`); });
// المواد التي أُنشئت هنا لا تبقى للملفات التالية (الوارد يتوقع 200 مادة اصطناعية).
test.afterAll(async ({ request }) => { await request.post(`${api}/__test/reset`); });

test("uploads a camera file in parts with a refreshed ingest token and a dropped connection, then shows the receipt", async ({ page, request }) => {
  const outgoing: string[] = []; page.on("request", r => outgoing.push(r.url()));
  await login(page);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  // أول PATCH يرده الحاجز بـ 401 (رمز منتهٍ) فيُطلب رمز جديد، والتالي يُقطع اتصاله بعد 64 KiB.
  await request.post(`${api}/__test/tus?reject_ingest=1&cut=1`);
  const { file, sha } = camera(3 * 1048576 + 4321);
  await page.getByLabel(ar.upload.choose).setInputFiles(file);
  await describe(page);
  await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "done", { timeout: 20000 });
  await expect(page.getByTestId("upload-receipt")).toHaveText(/^R-\d{6}-\d{6}$/);
  // الإيصال بطاقة لا سطر: رقمه وحجم الملف وأول بصمته التي حسبها المتصفح وطابقها الخادم، ومنها «رفع آخر»
  const card = page.getByTestId("upload-receipt-card"); await expect(card.getByRole("heading", { name: ar.upload.receiptTitle })).toBeVisible();
  await expect(card).toContainText(sha.slice(0, 8)); await expect(card).not.toContainText(sha.slice(0, 12)); await expect(card).toContainText("MB");
  await expect(page.getByTestId("upload-row").getByRole("button", { name: ar.upload.uploadAnother })).toBeVisible();
  const [state] = await uploads(page);
  // بعد القطع قد يصل PATCH بإزاحة قديمة فيرد 409 ويعيد العميل HEAD؛ ما يُحفظ بعدها يبدأ من إزاحة الخادم.
  expect(state).toMatchObject({ state: "verified", offset: file.buffer.length, length: file.buffer.length });
  expect(state.ingest_tokens).toBeGreaterThanOrEqual(2); expect(state.cuts).toBe(1);
  // الأصل تحقق على الخادم ببصمة SHA-256 التي حسبها المتصفح قبل الرفع (لا checksum_mismatch).
  await page.getByRole("link", { name: ar.upload.open }).click();
  await expect(page.locator("[data-track='technical_state']")).toBeVisible();
  await expect(page.locator(".metadata")).toContainText(state.receipt!);
  expect(outgoing.every(url => url.startsWith("http://127.0.0.1:3100/") || url.startsWith(`${api}/files/`))).toBe(true);
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  await page.screenshot({ path: ".artifacts/upload-desktop.png", fullPage: true });
});

test("a file above the 2 GiB cap is named at selection with what to do, before any material or fingerprint", async ({ page, request }, info) => {
  await login(page);
  await expect(page.locator("#upload-files-help")).toHaveText(ar.upload.filesHelp); expect(ar.upload.filesHelp).toContain("2 GiB");
  // ملف متفرق على القرص: حجمه فوق الحد ببايت واحد، ولا يُقرأ منه شيء
  const big = info.outputPath("A007C001_PRORES.MOV"); writeFileSync(big, ""); truncateSync(big, 2147483649);
  const small = info.outputPath("A007C002.MOV"); writeFileSync(small, randomBytes(4096));
  await page.getByLabel(ar.upload.choose).setInputFiles([big, small]);
  const refused = page.getByTestId("upload-too-large");
  await expect(refused).toHaveCount(1); await expect(refused).toContainText("A007C001_PRORES.MOV"); await expect(refused).toContainText("2 GiB"); await expect(refused).toContainText("2 GB");
  // الملف الصالح وحده في الاختيار، والكبير لا يصل النموذج
  await expect(page.locator(".upload-selection li")).toHaveCount(1); await expect(page.locator(".upload-selection")).toContainText("A007C002.MOV");
  await describe(page);
  await expect(page.getByTestId("upload-row")).toHaveCount(1); await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "done", { timeout: 20000 });
  const writes = ((await (await request.get(`${api}/__test/state`)).json()).writes as { path: string; method: string; body: Record<string, unknown> }[]).filter(w => w.path === "/v1/uploads");
  expect(writes).toHaveLength(1); expect(writes[0].body.size_bytes).toBe(4096);
});

test("files of one material: every upload session is created before any transfer, so the larger file is not refused after the smaller is verified", async ({ page, request }, info) => {
  await login(page);
  // بصمة الكبير تطول عن رفع الصغير وتحققه؛ قبل الإصلاح كان الكبير يُرفض لأن أصل المادة تحقّق
  const small = info.outputPath("A008C001.MOV"), large = info.outputPath("A008C002.MOV");
  writeFileSync(small, randomBytes(65536)); writeFileSync(large, randomBytes(64 * 1048576 + 17));
  await page.getByLabel(ar.upload.choose).setInputFiles([small, large]);
  await describe(page);
  const rows = page.getByTestId("upload-row");
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) await expect(row).toHaveAttribute("data-phase", "done", { timeout: 30000 });
  const events = await (await request.get(`${api}/__test/upload-events`)).json() as { event: "session" | "tus"; id: string }[];
  expect(events.filter(e => e.event === "session")).toHaveLength(2); expect(events.filter(e => e.event === "tus")).toHaveLength(2);
  // جلستا الملفين قبل أول نقل
  expect(events.slice(0, 2).map(e => e.event)).toEqual(["session", "session"]);
  expect((await uploads(page)).map(u => u.state)).toEqual(["verified", "verified"]);
  const created = ((await (await request.get(`${api}/__test/state`)).json()).writes as { path: string; method: string }[]).filter(w => w.path === "/v1/materials" && w.method === "POST");
  expect(created).toHaveLength(1);
});

test("a file refused because its material's original is already verified is told it needs a new material, is not retried, and goes to one", async ({ page, request }, info) => {
  await login(page);
  const first = info.outputPath("A009C001.MOV"), second = info.outputPath("A009C002.MOV");
  writeFileSync(first, randomBytes(70000)); writeFileSync(second, randomBytes(90000));
  // أول إنشاء جلسة يضيع ردّه (503): ملفه يبقى بسجله بلا جلسة، وأخوه يُرفع ويتحقق فيتحقق أصل المادة
  await request.post(`${api}/__test/tus?fail_create=1`);
  await page.getByLabel(ar.upload.choose).setInputFiles([first, second]);
  await describe(page);
  const rows = page.getByTestId("upload-row");
  await expect(page.locator("[data-testid='upload-row'][data-phase='done']")).toHaveCount(1, { timeout: 20000 });
  const failed = page.locator("[data-testid='upload-row'][data-phase='failed']"); await expect(failed).toHaveCount(1); await expect(failed).toContainText(ar.upload.failure.storage_error);
  const name = (await failed.locator("strong bdi").first().textContent())!, path = name === "A009C001.MOV" ? first : second;
  const sessionWrites = async () => ((await (await request.get(`${api}/__test/state`)).json()).writes as { path: string; method: string }[]).filter(w => w.path === "/v1/uploads" && w.method === "POST").length;
  // الملف نفسه يعود إلى مادته بالمفتاح نفسه، فيرد الخادم 409: لا إعادة، والسجل يُمحى، والبطاقة تقول إنه يحتاج مادة جديدة
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  const refused = rows.filter({ hasText: name });
  await expect(refused).toHaveAttribute("data-phase", "failed"); await expect(refused).toContainText(ar.upload.failure.new_material);
  const before = await sessionWrites(); await page.waitForTimeout(1500); expect(await sessionWrites()).toBe(before);
  // لا سجل للملف المرفوض؛ ما بقي سجل أخيه الذي تحقّق، للمطابقة وحدها
  expect((await records(page)).filter(item => !item.done)).toHaveLength(0);
  await expect(refused.getByRole("button", { name: ar.upload.uploadAgain })).toHaveCount(0);
  // الزر يأخذ الملف نفسه إلى نموذج مادة جديدة
  await refused.getByRole("button", { name: ar.upload.newMaterial }).click();
  await expect(page.getByRole("heading", { name: ar.upload.material })).toBeFocused();
  await expect(page.locator(".upload-selection li")).toHaveCount(1); await expect(page.locator(".upload-selection")).toContainText(name);
  await describe(page);
  await expect(rows.filter({ hasText: name })).toHaveAttribute("data-phase", "done", { timeout: 20000 });
  const materials = ((await (await request.get(`${api}/__test/state`)).json()).writes as { path: string; method: string }[]).filter(w => w.path === "/v1/materials" && w.method === "POST");
  expect(materials).toHaveLength(2);
});

test("closing the tab mid-upload: the upload page lists it under its material, says when it completed meanwhile, and the same file chosen again names that material", async ({ page, request, context }, info) => {
  await login(page);
  const path = info.outputPath("A012C001.MOV"); writeFileSync(path, randomBytes(3 * 1048576));
  await request.post(`${api}/__test/tus?fail_patches=1000`);
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  await describe(page);
  await expect.poll(async () => (await uploads(page))[0]?.offset ?? 0).toBeGreaterThan(0);
  page.removeAllListeners("dialog"); page.on("dialog", dialog => void dialog.accept());
  await page.close({ runBeforeUnload: true });
  await request.post(`${api}/__test/tus`);
  const next = await context.newPage(); await next.goto("/ar/upload");
  const card = next.getByTestId("pending-upload");
  await expect(card).toHaveCount(1); await expect(card).toHaveAttribute("data-status", "needs-file");
  await expect(card.getByTestId("pending-material")).toContainText("لقطات من بطاقة الكاميرا");
  await expect(card.getByRole("button", { name: ar.upload.chooseSame })).toBeVisible(); await expect(card.getByRole("button", { name: ar.upload.abort })).toBeVisible();
  // اكتمل الرفع في غياب الصفحة: البطاقة تقوله بمادته وإيصاله، بدل أن تختفي
  await request.post(`${api}/__test/finish-uploads`);
  await next.reload();
  await expect(card).toHaveAttribute("data-status", "done"); await expect(card).toContainText(ar.upload.center.doneAway);
  const [state] = await uploads(next); expect(state.state).toBe("verified"); await expect(card).toContainText(state.receipt!);
  await expect(card.getByRole("link", { name: ar.upload.open })).toHaveAttribute("href", /\/ar\/materials\/[0-9a-f-]{36}$/);
  // الملف نفسه يُختار من جديد: تُسمّى مادته، ولا نموذج لمادة ثانية
  await next.getByLabel(ar.upload.choose).setInputFiles(path);
  const known = next.getByTestId("upload-known");
  await expect(known).toContainText("A012C001.MOV"); await expect(known).toContainText("لقطات من بطاقة الكاميرا"); await expect(known).toContainText(state.receipt!);
  await expect(next.locator("#upload-material-title")).toHaveCount(0); await expect(next.getByTestId("upload-row")).toHaveCount(0);
  // إقرار البطاقة يبقي السجل للمطابقة وحدها
  await card.getByRole("button", { name: ar.upload.center.dismiss }).click(); await expect(card).toHaveCount(0);
  await next.reload(); await expect(next.getByTestId("pending-upload")).toHaveCount(0);
  await next.getByLabel(ar.upload.choose).setInputFiles(path); await expect(next.getByTestId("upload-known")).toHaveCount(1);
  // مادة ثانية بطلب صريح وحده
  await next.getByTestId("upload-known").getByRole("button", { name: ar.upload.center.anyway }).click();
  await expect(next.locator("#upload-material-title")).toBeVisible(); await expect(next.locator(".upload-selection")).toContainText("A012C001.MOV");
  const created = ((await (await request.get(`${api}/__test/state`)).json()).writes as { path: string; method: string }[]).filter(w => w.path === "/v1/materials" && w.method === "POST");
  expect(created).toHaveLength(1);
});

test("a file uploaded a moment ago, chosen again, names its material and receipt instead of opening a new one", async ({ page, request }, info) => {
  await login(page);
  const path = info.outputPath("A013C001.MOV"); writeFileSync(path, randomBytes(2 * 1048576 + 5));
  await page.getByLabel(ar.upload.choose).setInputFiles(path); await describe(page);
  await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "done", { timeout: 20000 });
  const receipt = (await page.getByTestId("upload-receipt").textContent())!;
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  await expect(page.getByTestId("upload-known")).toContainText(receipt); await expect(page.locator("#upload-material-title")).toHaveCount(0);
  expect((await records(page)).map(item => item.done?.receipt)).toEqual([receipt]);
  const created = ((await (await request.get(`${api}/__test/state`)).json()).writes as { path: string; method: string }[]).filter(w => w.path === "/v1/materials" && w.method === "POST");
  expect(created).toHaveLength(1);
});

test("closing the tab while the fingerprint is computed leaves the material in unfinished uploads, and the same file goes back to it", async ({ page, request, context }, info) => {
  test.setTimeout(90000);
  await login(page);
  const path = info.outputPath("A014C001.MOV"); writeFileSync(path, randomBytes(128 * 1048576 + 3));
  await page.getByLabel(ar.upload.choose).setInputFiles(path); await describe(page);
  await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "hashing");
  // السجل يسبق البصمة: المادة ومفتاح عدم التكرار، والبصمة فارغة بعد
  await expect.poll(async () => (await records(page)).length).toBe(1);
  const [early] = await records(page); expect(early.create.client_sha256).toBe(""); expect(early.session_id).toBeUndefined();
  await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "hashing");
  page.removeAllListeners("dialog"); page.on("dialog", dialog => void dialog.accept());
  await page.close({ runBeforeUnload: true });
  const next = await context.newPage(); await next.goto("/ar/upload");
  const card = next.getByTestId("pending-upload");
  await expect(card).toHaveAttribute("data-status", "needs-file"); await expect(card.getByTestId("pending-material")).toContainText("لقطات من بطاقة الكاميرا");
  await next.getByLabel(ar.upload.choose).setInputFiles(path);
  await expect(next.getByTestId("upload-row")).toHaveAttribute("data-phase", "done", { timeout: 60000 });
  const created = ((await (await request.get(`${api}/__test/state`)).json()).writes as { path: string; method: string; body: Record<string, unknown> }[]);
  expect(created.filter(w => w.path === "/v1/materials" && w.method === "POST")).toHaveLength(1);
  expect(created.filter(w => w.path === "/v1/uploads").map(w => w.body.material_id)).toEqual([early.material_id]);
});

/** ما يفعله المتصفح عند تبديل التبويب: الحالة ثم الحدث. */
const visibility = (page: Page, state: "hidden" | "visible") => page.evaluate(value => { Object.defineProperty(document, "visibilityState", { value, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }, state);
async function signInAgain(page: Page) {
  await page.getByLabel(ar.email).fill("reporter@example.test"); await page.getByLabel(ar.password, { exact: true }).fill("synthetic-password"); await page.getByLabel(ar.totp, { exact: true }).fill("123456");
  await page.getByRole("button", { name: ar.signIn, exact: true }).click();
}

test("the session's natural end stops a running upload and keeps it: a warning comes before, and after signing in again the same file carries on", async ({ page, request }, info) => {
  // ما بقي من الجلسة كما يقوله الـBFF في ردّ /auth/me: خمس دقائق، ثم لا شيء
  let remaining = "300";
  await page.route("**/api/bff/auth/me", async route => { const response = await route.fetch(); await route.fulfill({ response, headers: { ...response.headers(), "x-session-remaining": remaining } }); });
  await login(page);
  const path = info.outputPath("A015C001.MOV"); writeFileSync(path, randomBytes(3 * 1048576));
  await request.post(`${api}/__test/tus?fail_patches=1000`);
  await page.getByLabel(ar.upload.choose).setInputFiles(path); await describe(page);
  await expect.poll(async () => (await uploads(page))[0]?.offset ?? 0).toBeGreaterThan(0);
  await page.getByRole("button", { name: ar.upload.pause }).click(); await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "paused");
  const offset = (await uploads(page))[0].offset;
  // قبل النهاية بأقل من عشر دقائق والرفع قائم: التنبيه بوقتها وبما يحدث للرفع
  const warning = page.getByTestId("session-ending"); await expect(warning).toContainText(ar.upload.sessionEnding.split("{time}")[1]); await expect(warning.locator("bdi")).toHaveText(/^\d{2}:\d{2}/);
  // النهاية: الـBFF يقول صفرًا، والكوكي ينتهي معها؛ أول طلب بعدها (تجديد رمز ingest عند المتابعة) يرد 401
  remaining = "0"; await visibility(page, "hidden"); const checked = page.waitForResponse(r => r.url().endsWith("/api/bff/auth/me")); await visibility(page, "visible"); await checked;
  await page.context().clearCookies(); await request.post(`${api}/__test/tus?reject_ingest=1`);
  await page.getByRole("button", { name: ar.upload.resume }).click();
  await expect(page).toHaveURL(/\/ar\/login\?reason=expired&next=%2Far%2Fupload$/);
  await expect(page.getByTestId("session-expired")).toHaveText(ar.signInPage.expired); await expect(page.getByText(ar.revoked, { exact: true })).toHaveCount(0);
  // لم يُلغَ شيء: الجلسة على الخادم بما وصل، وسجل الاستئناف باقٍ بعد فتح صفحة الدخول
  await page.waitForTimeout(500);
  expect(await uploads(page)).toMatchObject([{ state: "in_progress", offset }]); expect((await records(page)).filter(item => !item.done)).toHaveLength(1);
  await request.post(`${api}/__test/tus`); await page.unroute("**/api/bff/auth/me");
  await signInAgain(page); await expect(page).toHaveURL(/\/ar\/upload$/);
  await expect(page.getByTestId("pending-upload")).toHaveAttribute("data-status", "needs-file");
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "done", { timeout: 20000 });
  expect(await uploads(page)).toMatchObject([{ state: "verified", resent: 0 }]);
  const created = ((await (await request.get(`${api}/__test/state`)).json()).writes as { path: string; method: string }[]).filter(w => w.path === "/v1/materials" && w.method === "POST");
  expect(created).toHaveLength(1);
});

test("a passing failure to renew the sign-in keeps the session: the request can be repeated and nobody is signed out", async ({ page, request }, info) => {
  // رمز الوصول يعيش ثانية واحدة: كل طلب للـBFF يدوّره، والتدوير التالي يرد 503 مرة (ثم 429 مرة)
  await request.post(`${api}/__test/access-ttl?seconds=1`);
  await login(page);
  const path = info.outputPath("A016C001.MOV"); writeFileSync(path, randomBytes(2 * 1048576 + 1));
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  await page.getByRole("group", { name: ar.upload.types }).getByRole("button", { name: ar.types.raw_footage, exact: true }).click();
  await fields(page); await tag(page, "كاميرا");
  const start = page.getByRole("button", { name: ar.upload.start });
  for (const status of [503, 429]) {
    // كل تدوير يفشل في أثناء المحاولة، أيًّا كان الطلب الذي يسبق إنشاء المادة
    await request.post(`${api}/__test/refresh-fault?status=${status}&count=1000`);
    const refused = page.waitForResponse(r => r.url().endsWith("/api/bff/materials") && r.request().method() === "POST");
    await start.click();
    expect((await refused).status()).toBe(503);
    await expect(page.getByText(ar.upload.createFailed)).toBeVisible(); await page.waitForTimeout(500); await expect(page).toHaveURL(/\/ar\/upload$/);
  }
  await request.post(`${api}/__test/refresh-fault?count=0`);
  await start.click();
  await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "done", { timeout: 20000 });
  await expect(page).toHaveURL(/\/ar\/upload$/);
  const created = ((await (await request.get(`${api}/__test/state`)).json()).writes as { path: string; method: string }[]).filter(w => w.path === "/v1/materials" && w.method === "POST");
  expect(created).toHaveLength(1);
});

test("signing out while uploading still cancels the upload and clears its record (shared computer)", async ({ page, request }, info) => {
  await login(page);
  const path = info.outputPath("A017C001.MOV"); writeFileSync(path, randomBytes(3 * 1048576));
  await request.post(`${api}/__test/tus?fail_patches=1000`);
  await page.getByLabel(ar.upload.choose).setInputFiles(path); await describe(page);
  await expect.poll(async () => (await uploads(page))[0]?.offset ?? 0).toBeGreaterThan(0);
  page.removeAllListeners("dialog"); page.on("dialog", dialog => void dialog.accept());
  await page.getByTestId("topbar").getByRole("button", { name: new RegExp(ar.topbar.account) }).click();
  await page.getByRole("button", { name: ar.logout, exact: true }).click();
  await expect(page).toHaveURL(/\/ar\/login\?reason=signed-out$/);
  await expect.poll(async () => (await records(page)).length).toBe(0);
  await request.post(`${api}/__test/tus`);
});

test("no sensitivity question: the material is created once its type and tags are chosen, and is sent without sensitivity (not stated, ADR 0126)", async ({ page, request }) => {
  const created = async () => ((await (await request.get(`${api}/__test/state`)).json()).writes as { path: string; method: string; body: Record<string, unknown> }[]).filter(w => w.path === "/v1/materials" && w.method === "POST");
  await login(page); await page.getByLabel(ar.upload.choose).setInputFiles(camera(70000).file); await fields(page);
  const start = page.getByRole("button", { name: ar.upload.start }), need = page.getByTestId("upload-need"), types = page.getByRole("group", { name: ar.upload.types });
  // لا نوع مسبق، ولا سؤال حساسية ولا أسئلته الثلاثة
  await expect(types.locator("[aria-pressed='true']")).toHaveCount(0);
  await expect(page.getByRole("radio")).toHaveCount(0); await expect(page.getByText("قاصرين")).toHaveCount(0);
  await expect(start).toBeDisabled(); await expect(need).toHaveText(ar.upload.need.type);
  // حقل المقابلة في نموذج المكتب يظهر حين تُختار نوعًا ثانيًا، وما كُتب في النموذج قبل اختيار النوع باقٍ
  await types.getByRole("button", { name: ar.types.report, exact: true }).click(); await expect(page.locator("#field-interview_guest")).toHaveCount(0);
  await types.getByRole("button", { name: ar.types.interview, exact: true }).click(); await page.locator("#field-interview_guest").fill("ضيف اصطناعي");
  await expect(page.locator("#field-headline")).toHaveValue("لقطات خام");
  await expect(need).toHaveText(ar.upload.need.tags);
  // Enter في حقل لا يرسل النموذج من وراء الزر المعطّل
  await page.getByLabel(ar.upload.titleLabel).press("Enter"); expect(await created()).toHaveLength(0);
  await tag(page, "مؤتمر");
  await expect(need).toHaveCount(0); await start.click();
  await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "done", { timeout: 20000 });
  const [material, ...more] = await created(); expect(more).toHaveLength(0);
  expect(material.body).toMatchObject({ governorate: "دير البلح", city: "دير البلح", material_types: ["report", "interview"], tags: ["مؤتمر"] });
  expect(Object.hasOwn(material.body, "sensitivity")).toBe(false);
});

test("the area is searched within the chosen governorate, and a place missing from the list is written instead (ADR 0126)", async ({ page, request }) => {
  const created = async () => ((await (await request.get(`${api}/__test/state`)).json()).writes as { path: string; method: string; body: Record<string, unknown> }[]).filter(w => w.path === "/v1/materials" && w.method === "POST");
  await login(page); await page.getByLabel(ar.upload.choose).setInputFiles(camera(70000).file);
  const governorate = page.getByLabel(ar.places.governorate, { exact: true }), area = page.getByLabel(ar.places.area, { exact: true });
  // المحافظات الست عشرة، والمنطقة تنتظر المحافظة
  await expect(governorate.locator("option:not([value=''])")).toHaveCount(16);
  await expect(area).toBeDisabled();
  await governorate.selectOption("شمال غزة"); await area.fill("جباليا");
  const list = page.getByRole("listbox", { name: ar.places.areaSearch }); await expect(list).toBeVisible();
  await expect(list.getByRole("option", { name: /^جباليا/ })).toBeVisible();
  // مناطق محافظة أخرى لا تظهر، وفي آخر القائمة سطر الكتابة الحرة
  await area.fill("الشاطى"); await expect(list.getByRole("option").first()).toHaveText(ar.places.areaFree);
  await page.getByTestId("area-free").click();
  await expect(page.getByTestId("place-area")).toHaveAttribute("data-mode", "free");
  const written = page.getByLabel(ar.places.areaWritten, { exact: true });
  await written.fill("تجمع صغير على الساحل");
  await page.getByRole("group", { name: ar.upload.types }).getByRole("button", { name: ar.types.raw_footage, exact: true }).click();
  await page.getByLabel(ar.upload.titleLabel).fill("لقطات من بطاقة الكاميرا");
  await page.locator("#field-headline").fill("لقطات خام"); await page.locator("#field-category").selectOption("news"); await page.locator("#field-consent").selectOption("true");
  await tag(page, "كاميرا");
  await page.getByRole("button", { name: ar.upload.start }).click();
  await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "done", { timeout: 20000 });
  const [material] = await created();
  expect(material.body).toMatchObject({ governorate: "شمال غزة", city: "تجمع صغير على الساحل" });
  // «من آخر إرسال»: المحافظة والمنطقة المكتوبة تبقيان للمادة التالية
  await page.getByLabel(ar.upload.choose).setInputFiles(camera(1024, "A002C001_261021.MOV").file);
  await expect(governorate).toHaveValue("شمال غزة"); await expect(page.getByLabel(ar.places.areaWritten, { exact: true })).toHaveValue("تجمع صغير على الساحل");
});

test("resumes from the server offset after the tab is closed and the same file is chosen again", async ({ page, request, context }, info) => {
  await login(page);
  // ملف على القرص: إعادة اختياره تعطي الاسم والحجم ووقت التعديل نفسها، كما عند المستخدم.
  const file = { buffer: randomBytes(4 * 1048576 + 99) }, path = info.outputPath("A002C001.MXF"); writeFileSync(path, file.buffer);
  await request.post(`${api}/__test/tus?fail_patches=1000`);
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  await describe(page);
  await expect.poll(async () => (await uploads(page))[0]?.offset ?? 0).toBeGreaterThanOrEqual(1048576);
  const before = (await uploads(page))[0].offset!;
  // S10: سجل الاستئناف بلا رمز وبلا اسم الملف.
  const stored = await page.evaluate(() => new Promise<string>(resolve => { const open = indexedDB.open("post-history-uploads", 1); open.onsuccess = () => { const all = open.result.transaction("pending").objectStore("pending").getAll(); all.onsuccess = () => { resolve(JSON.stringify(all.result)); open.result.close(); }; }; }));
  expect(stored).toContain("client_sha256"); expect(stored).not.toContain("A002C001"); expect(stored).not.toMatch(/token/i);
  page.removeAllListeners("dialog"); page.on("dialog", dialog => void dialog.accept());
  await page.close({ runBeforeUnload: true });
  await request.post(`${api}/__test/tus`);
  const next = await context.newPage(); await next.goto("/ar/upload");
  await expect(next.getByTestId("pending-upload")).toHaveCount(1);
  await next.getByLabel(ar.upload.choose).setInputFiles(path);
  await expect(next.getByText(ar.upload.resumed)).toBeVisible();
  await expect(next.getByTestId("upload-row")).toHaveAttribute("data-phase", "done", { timeout: 20000 });
  const [state] = await uploads(next);
  // لا إعادة لما وصل: الإزاحة بعد الاستئناف تبدأ من ما سجّله الخادم، ولا PATCH بإزاحة خاطئة.
  expect(before).toBeGreaterThan(0); expect(state).toMatchObject({ state: "verified", offset: file.buffer.length, resent: 0 });
  await expect(next.getByTestId("pending-upload")).toHaveCount(0);
});

test("stops the upload when the login session is revoked and clears resumable state", async ({ page, request }) => {
  await login(page);
  await request.post(`${api}/__test/tus?fail_patches=1000`);
  await page.getByLabel(ar.upload.choose).setInputFiles(camera(3 * 1048576, "C0001.MP4").file);
  await describe(page);
  await expect.poll(async () => (await uploads(page))[0]?.offset ?? 0).toBeGreaterThan(0);
  await page.getByRole("button", { name: ar.upload.pause }).click();
  await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "paused");
  const offset = (await uploads(page))[0].offset;
  // الإبطال: البوابة ترد 403 بفحص حالة الجلسة، والـBFF يرد 401، فيتوقف الرفع ويخرج المستخدم.
  await request.post(`${api}/__test/tus`); await request.post(`${api}/__test/revoke`);
  await page.getByRole("button", { name: ar.upload.resume }).click();
  await expect(page).toHaveURL(/\/ar\/login\?reason=revoked/);
  await page.waitForTimeout(1000);
  expect((await uploads(page))[0].offset).toBe(offset);
  // لا سجل استئناف بعد الخروج.
  expect(await page.evaluate(() => new Promise<number>(resolve => {
    const open = indexedDB.open("post-history-uploads", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("pending", { keyPath: "key" }); };
    open.onsuccess = () => { const count = open.result.transaction("pending").objectStore("pending").count(); count.onsuccess = () => { resolve(count.result); open.result.close(); }; };
  }))).toBe(0);
});

test("production staff upload from the desktop; other roles do not see it and the BFF refuses them", async ({ page }) => {
  await page.goto("/ar/login");
  await page.getByLabel(ar.email).fill("reviewer@example.test"); await page.getByLabel(ar.password, { exact: true }).fill("synthetic-password"); await page.getByLabel(ar.totp, { exact: true }).fill("123456");
  await page.getByRole("button", { name: ar.signIn, exact: true }).click();
  await expect(page.getByTestId("material-row")).toHaveCount(50);
  await page.getByRole("link", { name: ar.upload.nav }).click();
  await page.getByLabel(ar.upload.choose).setInputFiles(camera(1048576 + 7, "C0002.MP4").file);
  await describe(page);
  await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "done", { timeout: 20000 });
  await page.getByRole("button", { name: new RegExp(ar.shell.account) }).click(); await page.getByRole("button", { name: ar.logout }).click(); await expect(page).toHaveURL(/\/ar\/login/);
  await page.getByLabel(ar.email).fill("admin@example.test"); await page.getByLabel(ar.password, { exact: true }).fill("synthetic-password"); await page.getByLabel(ar.totp, { exact: true }).fill("123456");
  await page.getByRole("button", { name: ar.signIn, exact: true }).click();
  await expect(page.getByTestId("material-row")).toHaveCount(50);
  await expect(page.getByRole("link", { name: ar.upload.nav })).toHaveCount(0);
  await page.goto("/ar/upload"); await expect(page.getByText(ar.upload.reporterOnly)).toBeVisible();
  const refused = await page.request.post("/api/bff/uploads", { headers: { Origin: "http://127.0.0.1:3100", "X-Requested-With": "post-history-web", "Idempotency-Key": crypto.randomUUID() }, data: {} });
  expect(refused.status()).toBe(403);
});

test("signing out and opening the sign-in page clear unfinished-upload records on a shared computer", async ({ page, request }, info) => {
  await login(page);
  const path = info.outputPath("A003C001.MOV"); writeFileSync(path, randomBytes(3 * 1048576));
  await request.post(`${api}/__test/tus?fail_patches=1000`);
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  await describe(page);
  await expect.poll(async () => (await uploads(page))[0]?.offset ?? 0).toBeGreaterThan(0);
  const count = () => page.evaluate(() => new Promise<number>(resolve => {
    const open = indexedDB.open("post-history-uploads", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("pending", { keyPath: "key" }); };
    open.onsuccess = () => { const all = open.result.transaction("pending").objectStore("pending").count(); all.onsuccess = () => { resolve(all.result); open.result.close(); }; };
  }));
  expect(await count()).toBe(1);
  // سجل يبقى من تبويب أُغلق دون خروج: صفحة الدخول تمحوه.
  await page.goto("/ar/inbox"); expect(await count()).toBe(1);
  // الصفحة تُترك أولًا (تبويب أُغلق): خروجها التلقائي عند زوال الجلسة لا يسابق فتح صفحة الدخول.
  await page.goto("about:blank"); await page.context().clearCookies(); await page.goto("/ar/login"); await expect(page.getByLabel(ar.email)).toBeVisible();
  await expect.poll(count).toBe(0);
  await request.post(`${api}/__test/tus`);
});

test("the upload center lists unfinished sessions from the server and cancels them there", async ({ page, request }, info) => {
  await login(page);
  const path = info.outputPath("A004C001.MOV"); writeFileSync(path, randomBytes(3 * 1048576));
  await request.post(`${api}/__test/tus?fail_patches=1000`);
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  await describe(page);
  await expect.poll(async () => (await uploads(page))[0]?.offset ?? 0).toBeGreaterThan(0);
  page.removeAllListeners("dialog"); page.on("dialog", dialog => void dialog.accept());
  await page.reload();
  await expect(page.getByTestId("pending-upload")).toHaveAttribute("data-resumable", "true");
  // سجل محلي ممسوح (جهاز آخر): الجلسة تظهر من الخادم بلا استئناف، وتُلغى منه.
  await page.evaluate(() => new Promise(resolve => { const r = indexedDB.deleteDatabase("post-history-uploads"); r.onsuccess = r.onerror = r.onblocked = resolve; }));
  await page.reload();
  await expect(page.getByTestId("pending-upload")).toHaveAttribute("data-resumable", "false");
  await expect(page.getByText(ar.upload.otherDevice)).toBeVisible();
  expect(await page.locator("body").textContent()).not.toContain("never-display-canary");
  await page.getByRole("button", { name: ar.upload.abort }).click();
  await expect(page.getByTestId("pending-upload")).toHaveCount(0);
  expect((await uploads(page))[0].state).toBe("failed");
  await request.post(`${api}/__test/tus`);
});

test("one attempt marks every wrong field with its own message and moves focus to the first", async ({ page }) => {
  await login(page);
  await page.getByLabel(ar.upload.choose).setInputFiles(camera(2048).file);
  await page.getByRole("group", { name: ar.upload.types }).getByRole("button", { name: ar.types.raw_footage, exact: true }).click();
  await tag(page, "كاميرا");
  const title = page.getByLabel(ar.upload.titleLabel), city = page.getByLabel(ar.upload.city);
  await title.fill("abcd"); await page.getByLabel(ar.upload.displayName).selectOption("pseudonym");
  await page.getByRole("button", { name: ar.upload.start }).click();
  // الأساسية والديناميكية معًا في المحاولة نفسها، ولكل حقل رسالته وaria-invalid
  await expect(title).toHaveAttribute("aria-invalid", "true"); await expect(title).toBeFocused();
  await expect(page.getByText(ar.upload.errors.title)).toBeVisible(); await expect(page.getByText(ar.upload.errors.governorate)).toBeVisible();
  await expect(city).toHaveAttribute("aria-invalid", "true"); await expect(page.getByText(ar.upload.errors.city)).toBeVisible();
  await expect(page.getByText(ar.upload.errors.pseudonym)).toBeVisible();
  await expect(page.locator("#field-headline")).toHaveAttribute("aria-invalid", "true"); await expect(page.locator("#field-headline-error")).toHaveText(ar.validation.required);
  await expect(page.getByTestId("upload-row")).toHaveCount(0);
  // التصحيح يزيل رسالة الحقل وحده، والمحاولة التالية تنقل التركيز إلى أول ما بقي
  await title.fill("لقطات من بطاقة الكاميرا"); await expect(title).toHaveAttribute("aria-invalid", "false"); await expect(page.getByText(ar.upload.errors.title)).toHaveCount(0);
  await page.getByRole("button", { name: ar.upload.start }).click();
  await expect(page.getByLabel(ar.places.governorate, { exact: true })).toBeFocused();
  // المحافظة من القائمة المرجعية (ADR 0126)، ووقت التصوير لا يقبل المستقبل
  await expect(page.getByLabel(ar.places.governorate, { exact: true }).locator("option:not([value=''])")).toHaveCount(16);
  expect(await page.getByLabel(ar.upload.shotAt).getAttribute("max")).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
});

test("a server fault while creating the session reads as ours, and the file keeps one resumable card", async ({ page, request }, info) => {
  await login(page);
  const path = info.outputPath("A005C001.MOV"); writeFileSync(path, randomBytes(2 * 1048576));
  await request.post(`${api}/__test/tus?fail_create=1`);
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  await describe(page);
  const row = page.getByTestId("upload-row");
  await expect(row).toHaveAttribute("data-phase", "failed"); await expect(row).toContainText(ar.upload.failure.storage_error); await expect(row).not.toContainText(ar.upload.failure.rejected);
  // الجلسة أُنشئت على الخادم والسجل المحلي لم يأخذ معرّفها: بطاقة واحدة تُستأنف، لا «بدأ على جهاز آخر» بجانب «متوقف مؤقتًا»
  await page.reload();
  await expect(page.getByTestId("pending-upload")).toHaveCount(1);
  await expect(page.getByTestId("pending-upload")).toHaveAttribute("data-resumable", "true");
  await expect(page.getByText(ar.upload.otherDevice)).toHaveCount(0);
  // الخادم لا يعرف بعد ما وصل: لا «0%»
  await expect(page.getByTestId("pending-upload")).toContainText(ar.upload.reselectUnknown); await expect(page.getByTestId("pending-upload")).not.toContainText("0%");
  // الملف نفسه يكمل إلى المادة نفسها بلا نموذج جديد
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  await expect(page.getByTestId("upload-row")).toHaveAttribute("data-phase", "done", { timeout: 20000 });
  expect((await uploads(page)).filter(u => u.state === "verified")).toHaveLength(1);
});

test("cancelling a running upload leaves no unhandled error and no «resumed» badge on the cancelled card", async ({ page, request }, info) => {
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await login(page);
  const path = info.outputPath("A006C001.MOV"); writeFileSync(path, randomBytes(3 * 1048576));
  await request.post(`${api}/__test/tus?fail_patches=1000`);
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  await describe(page);
  await expect.poll(async () => (await uploads(page))[0]?.offset ?? 0).toBeGreaterThan(0);
  page.removeAllListeners("dialog"); page.on("dialog", dialog => void dialog.accept());
  await page.reload();
  await page.getByLabel(ar.upload.choose).setInputFiles(path);
  const row = page.getByTestId("upload-row");
  await expect(row.getByText(ar.upload.resumed)).toBeVisible();
  // النقل جارٍ (الخادم يردّ كل جزء بـ503): الإلغاء يُنهي رفع tus ثم يلغي الجلسة
  await expect(row).toHaveAttribute("data-phase", "uploading");
  await row.getByRole("button", { name: ar.upload.cancel, exact: true }).click();
  await expect(row).toHaveAttribute("data-phase", "failed"); await expect(row).toContainText(ar.upload.failure.aborted);
  await expect(row.getByText(ar.upload.resumed)).toHaveCount(0);
  await expect.poll(async () => (await uploads(page))[0].state).toBe("failed");
  await page.waitForTimeout(1500);
  expect(errors).toEqual([]);
  await request.post(`${api}/__test/tus`);
});

test("the form survives a revoked session for its owner, and an explicit sign-out clears it", async ({ page, request }) => {
  await login(page);
  await page.getByLabel(ar.upload.choose).setInputFiles(camera(2048).file);
  await page.getByRole("group", { name: ar.upload.types }).getByRole("button", { name: ar.types.raw_footage, exact: true }).click();
  await page.getByLabel(ar.upload.titleLabel).fill("مسودة قبل انقطاع الجلسة"); await place(page, "رفح", "رفح");
  await tag(page, "كاميرا");
  await page.locator("#field-headline").fill("لقطات خام"); await page.locator("#field-category").selectOption("news"); await page.locator("#field-consent").selectOption("true");
  // الجلسة تُبطَل عند الخادم؛ الإرسال يعيد إلى الدخول
  await request.post(`${api}/__test/revoke`);
  await page.getByRole("button", { name: ar.upload.start }).click();
  await expect(page).toHaveURL(/\/ar\/login\?reason=revoked&next=%2Far%2Fupload$/);
  await request.post(`${api}/__test/reset`);
  // الدخول من جديد يعيده إلى صفحة الرفع نفسها، وفيها ما كتبه
  await page.getByLabel(ar.email).fill("reporter@example.test"); await page.getByLabel(ar.password, { exact: true }).fill("synthetic-password"); await page.getByLabel(ar.totp, { exact: true }).fill("123456");
  await page.getByRole("button", { name: ar.signIn, exact: true }).click(); await expect(page).toHaveURL(/\/ar\/upload$/);
  await expect(page.getByTestId("upload-draft")).toHaveText(ar.upload.draftRestored);
  await page.getByLabel(ar.upload.choose).setInputFiles(camera(2048).file);
  await expect(page.getByLabel(ar.upload.titleLabel)).toHaveValue("مسودة قبل انقطاع الجلسة");
  await expect(page.getByLabel(ar.places.governorate, { exact: true })).toHaveValue("رفح"); await expect(page.getByLabel(ar.places.area, { exact: true })).toHaveValue("رفح");
  await expect(page.getByRole("group", { name: ar.upload.types }).getByRole("button", { name: ar.types.raw_footage, exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("كاميرا", { exact: true })).toBeVisible();
  // الخروج الصريح يمحو المسودة
  await page.getByTestId("topbar").getByRole("button", { name: new RegExp(ar.topbar.account) }).click();
  await page.getByRole("button", { name: ar.logout, exact: true }).click();
  await expect(page).toHaveURL(/\/ar\/login\?reason=signed-out$/);
  expect(await page.evaluate(() => sessionStorage.getItem("upload-draft"))).toBeNull();
});

test("a running upload carries on while its tab is hidden and finishes when the tab is shown again", async ({ page, request }) => {
  const tab = (state: "hidden" | "visible") => page.evaluate(value => { Object.defineProperty(document, "visibilityState", { value, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }, state);
  await login(page);
  // الجزء الثاني يُرفض مرتين فيبقى النقل جاريًا بضع ثوانٍ: يُخفى التبويب في أثنائه
  await request.post(`${api}/__test/tus?fail_patches=2`);
  const { file } = camera(3 * 1048576 + 99);
  await page.getByLabel(ar.upload.choose).setInputFiles(file); await describe(page);
  const row = page.getByTestId("upload-row");
  await expect(row).toHaveAttribute("data-phase", "uploading", { timeout: 10000 }); await expect.poll(async () => (await uploads(page))[0]?.offset ?? 0).toBeGreaterThan(0);
  await tab("hidden"); await page.waitForTimeout(1500);
  await expect(row).toHaveCount(1); await expect(row).not.toHaveAttribute("data-phase", /failed|cancelled/);
  await tab("visible");
  await expect(row).toHaveAttribute("data-phase", "done", { timeout: 30000 });
  const all = await uploads(page); expect(all).toHaveLength(1); expect(all[0]).toMatchObject({ state: "verified", offset: file.buffer.length });
});
