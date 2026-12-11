import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import ar from "../messages/ar.json" with { type: "json" };
const api = "http://127.0.0.1:3201", first = "20000000-0000-4000-8000-000000000001";
async function login(page: Page, role = "reporter") {
  await page.goto("/ar/login"); await page.getByLabel(ar.email).fill(`${role}@example.test`); await page.getByLabel(ar.password, { exact: true }).fill("synthetic-password"); await page.getByLabel(ar.totp, { exact: true }).fill("123456");
  await page.getByRole("button", { name: ar.signIn, exact: true }).click();
  await expect(page).not.toHaveURL(/login/);
}
test.beforeEach(async ({ request }) => { await request.post(`${api}/__test/reset`); await request.post(`${api}/__test/request-changes`); });
test.afterAll(async ({ request }) => { await request.post(`${api}/__test/reset`); });

test("the reporter's way back from a material is «my materials», the locale root leads to the role's start page, and the staff inbox is not theirs", async ({ page, browser }) => {
  await login(page);
  await page.goto(`/ar/materials/${first}`);
  const back = page.locator("nav.breadcrumb a");
  await expect(back).toHaveText(ar.mine.nav); await expect(back).toHaveAttribute("aria-label", ar.mine.back);
  await back.click(); await expect(page).toHaveURL(/\/ar\/my-materials$/);
  await page.goto("/ar"); await expect(page).toHaveURL(/\/ar\/my-materials$/);
  await page.goto("/ar/inbox");
  await expect(page.getByTestId("no-access")).toContainText(ar.shell.inbox.deniedReporter); await expect(page.locator(".inbox-row, [data-testid='inbox-row']")).toHaveCount(0);
  // موظف المكتب يعود إلى الوارد كما كان
  const staff = await (await browser.newContext({ baseURL: new URL(page.url()).origin })).newPage(); await login(staff, "reviewer");
  await staff.goto(`/ar/materials/${first}`); await expect(staff.locator("nav.breadcrumb a")).toHaveText(ar.inbox);
  await staff.goto("/ar"); await expect(staff).toHaveURL(/\/ar\/inbox$/); await staff.context().close();
});

test("signed out, the locale root opens the sign-in page with no «session revoked» notice", async ({ page }) => {
  await page.goto("/ar"); await expect(page).toHaveURL(/\/ar\/login$/);
  await expect(page.getByText(ar.revoked, { exact: true })).toHaveCount(0);
});

test("a change request sits at the top of the owner's page with the note, and one field sends the material back", async ({ page }) => {
  await login(page); await page.goto(`/ar/materials/${first}`);
  const notice = page.getByTestId("owner-changes");
  await expect(notice.getByRole("heading", { name: ar.owner.changesTitle })).toBeVisible();
  await expect(notice.getByTestId("owner-note")).toContainText("أعد اللقطة الافتتاحية بإضاءة أفضل"); await expect(notice.getByTestId("owner-note")).toContainText("00:42");
  // لا بطاقات الطاقم: لا «الخطوة التالية» ولا نموذج المساهمين
  await expect(page.getByRole("heading", { name: ar.shell.material.nextStep })).toHaveCount(0); await expect(page.getByTestId("contributor-row")).toHaveCount(0);
  await notice.getByRole("button", { name: ar.owner.resubmit }).click();
  const dialog = page.getByRole("dialog"); await expect(dialog.getByRole("heading", { name: ar.owner.resubmit })).toBeVisible();
  await expect(dialog.getByRole("radio")).toHaveCount(0); await expect(dialog).not.toContainText(ar.review.pinTime);
  const send = dialog.getByRole("button", { name: ar.owner.send });
  await dialog.getByLabel(ar.owner.whatChanged).fill("abc"); await expect(dialog.getByText(ar.owner.minChars)).toBeVisible(); await expect(send).toBeDisabled();
  await dialog.getByLabel(ar.owner.whatChanged).fill("أعدت تصوير اللقطة الافتتاحية"); await expect(dialog.getByText(ar.owner.minChars)).toHaveCount(0);
  await send.click();
  await expect(page.locator(".toast")).toContainText(ar.states.editorial_state.reviewing);
  await expect(page.locator("[data-track='editorial_state']")).toContainText(ar.states.editorial_state.reviewing);
  await expect(page.getByTestId("owner-changes")).toHaveCount(0);
});

test("the owner corrects the title and place before acceptance, and only what changed is sent", async ({ page, request }) => {
  await login(page); await page.goto(`/ar/materials/${first}`);
  await page.getByTestId("owner-changes").getByRole("button", { name: ar.owner.edit }).click();
  const dialog = page.getByRole("dialog"), save = dialog.getByRole("button", { name: ar.owner.save });
  await expect(save).toBeDisabled();
  await dialog.getByLabel(ar.upload.titleLabel).fill("abcd"); await save.click();
  await expect(dialog.getByLabel(ar.upload.titleLabel)).toHaveAttribute("aria-invalid", "true"); await expect(dialog.getByText(ar.upload.errors.title)).toBeVisible();
  await dialog.getByLabel(ar.upload.titleLabel).fill("عنوان مصحّح بعد طلب التعديل");
  // المحافظة من القائمة، والمنطقة من مناطقها (ADR 0126): تغيير المحافظة يفرغ المنطقة حتى تُختار
  await dialog.getByLabel(ar.places.governorate, { exact: true }).selectOption("خانيونس");
  await save.click(); await expect(dialog.getByText(ar.upload.errors.city)).toBeVisible();
  await dialog.getByLabel(ar.places.area, { exact: true }).fill("بني سهيلا"); await dialog.getByRole("listbox", { name: ar.places.areaSearch }).getByRole("option", { name: /^بني سهيلا/ }).click();
  await save.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("عنوان مصحّح بعد طلب التعديل"); await expect(page.locator(".material-meta")).toContainText("بني سهيلا");
  const { writes } = await (await request.get(`${api}/__test/state`)).json() as { writes: { path: string; method: string; body: Record<string, unknown> }[] };
  const patch = writes.filter(w => w.method === "PATCH"); expect(patch).toHaveLength(1);
  expect(patch[0].body).toEqual({ title: "عنوان مصحّح بعد طلب التعديل", governorate: "خانيونس", city: "بني سهيلا" });
});

test("a material whose file never arrived is completed from its own page, with no second material", async ({ page, request }) => {
  const { id } = await (await request.post(`${api}/__test/no-file`)).json() as { id: string };
  await login(page);
  const action = page.getByTestId("mine-action").filter({ hasText: ar.mine.awaitingFile }); await expect(action).toHaveCount(1);
  await expect(page.getByTestId("mine-kpis").locator(".kpi")).toHaveCount(4); await expect(page.getByTestId("mine-kpis").locator("[data-kpi='rejected'] strong")).toHaveText("1");
  await action.getByRole("link").click(); await expect(page).toHaveURL(new RegExp(`/ar/materials/${id}$`));
  await expect(page.getByTestId("preview-preparing")).toContainText(ar.previewNoFile); await expect(page.getByTestId("preview-preparing")).not.toContainText(ar.previewPreparing);
  const upload = page.getByTestId("owner-upload"); await expect(upload.getByRole("heading", { name: ar.owner.noFileTitle })).toBeVisible();
  await page.getByTestId("owner-file").setInputFiles({ name: "A010C001.MOV", mimeType: "video/quicktime", buffer: randomBytes(1048576 + 77) });
  await expect(page.locator("[data-track='technical_state']")).toContainText(ar.states.technical_state.verified, { timeout: 20000 });
  await expect(page.getByTestId("owner-upload")).toHaveCount(0);
  const sessions = await (await request.get(`${api}/__test/uploads`)).json() as { state: string }[];
  expect(sessions.map(s => s.state)).toEqual(["verified"]);
  const { writes } = await (await request.get(`${api}/__test/state`)).json() as { writes: { path: string; method: string }[] };
  expect(writes.filter(w => w.path === "/v1/materials" && w.method === "POST")).toHaveLength(0);
});

test("a failed upload is retried from the material's own page: the track returns to pending and the same material takes the file", async ({ page, request }) => {
  const failed = "20000000-0000-4000-8000-000000000003";
  await login(page); await page.goto(`/ar/materials/${failed}`);
  const upload = page.getByTestId("owner-upload"); await expect(upload.getByRole("heading", { name: ar.owner.failedTitle })).toBeVisible();
  await expect(page.getByRole("heading", { name: ar.shell.material.nextStep })).toHaveCount(0);
  await page.getByTestId("owner-file").setInputFiles({ name: "A011C002.MOV", mimeType: "video/quicktime", buffer: randomBytes(1048576 + 91) });
  await expect(page.locator("[data-track='technical_state']")).toContainText(ar.states.technical_state.verified, { timeout: 20000 });
  await expect(page.getByTestId("owner-upload")).toHaveCount(0);
  const { writes } = await (await request.get(`${api}/__test/state`)).json() as { writes: { path: string; method: string; body: Record<string, unknown> }[] };
  expect(writes.filter(w => w.path.endsWith("/transitions")).map(w => w.body)).toEqual([{ track: "technical", to: "pending", reason: ar.owner.retryReason }]);
  expect(writes.filter(w => w.path === "/v1/materials" && w.method === "POST")).toHaveLength(0);
});

test("a file that is not valid media says so on the material, to its reporter and to the desk, and nothing waits for a preview", async ({ page, request, browser }) => {
  const { id } = await (await request.post(`${api}/__test/invalid-file`)).json() as { id: string };
  await login(page);
  // «موادي»: المادة تحتاج إجراءً من صاحبها
  const action = page.getByTestId("mine-action").filter({ hasText: ar.mediaInvalid.card }); await expect(action).toHaveCount(1);
  await action.getByRole("link").click(); await expect(page).toHaveURL(new RegExp(`/ar/materials/${id}$`));
  const notice = page.getByTestId("owner-invalid");
  await expect(notice.getByRole("heading", { name: ar.mediaInvalid.title })).toBeVisible(); await expect(notice).toContainText(ar.mediaInvalid.owner);
  await expect(notice.getByRole("link", { name: ar.mediaInvalid.upload })).toHaveAttribute("href", "/ar/upload");
  const preview = page.getByTestId("preview-preparing"); await expect(preview).toContainText(ar.mediaInvalid.preview); await expect(preview).not.toContainText(ar.previewPreparing);
  // الحالات لا تُمس: المسار الفني «تم التحقق» كما هو
  await expect(page.locator("[data-track='technical_state']")).toContainText(ar.states.technical_state.verified);
  // الطاقم يقرؤها على الملف في صفحة المادة، بلا لوحة صاحب المادة
  const staff = await (await browser.newContext({ baseURL: new URL(page.url()).origin })).newPage(); await login(staff, "reviewer");
  await staff.goto(`/ar/materials/${id}`);
  await expect(staff.getByTestId("file-invalid")).toHaveText(`${ar.mediaInvalid.file} ${ar.mediaInvalid.staff}`); await expect(staff.getByTestId("preview-preparing")).toContainText(ar.mediaInvalid.preview);
  await expect(staff.getByTestId("owner-invalid")).toHaveCount(0); await staff.context().close();
});

test("an invalid file shows red beside the technical state in the inbox, on «my materials» and on the material page, and the receipt promises no more than the fingerprint", async ({ page, request, browser }) => {
  const { id, title } = await (await request.post(`${api}/__test/invalid-file`)).json() as { id: string; title: string }, badge = ar.mediaInvalid.badge;
  expect(title).toBeTruthy();
  await login(page);
  // «موادي» (بطاقة المكتبة، ADR 0124): «ملف غير صالح» بالأحمر مكان ملصقها والحالة الفنية «تم التحقق» كما هي، وبطاقة سليمة لا تقوله
  const card = page.getByTestId("mine-row").filter({ hasText: title }).first(); await expect(card).toBeVisible();
  await expect(card.locator("[data-track='technical_state']")).toHaveText(ar.states.technical_state.verified);
  await expect(card.getByTestId("card-status")).toHaveAttribute("data-status", "invalid"); await expect(card.getByTestId("card-status")).toContainText(badge);
  await expect(page.locator("[data-testid='mine-row'][data-status='invalid']")).toHaveCount(1);
  // صفحة المادة: بطاقة المسار الفني بالشارتين
  await card.getByRole("link", { name: title }).click(); await expect(page).toHaveURL(new RegExp(`/ar/materials/${id}$`));
  const states = page.locator(".states-card"); await expect(states.locator("[data-track='technical_state']")).toHaveText(ar.states.technical_state.verified);
  await expect(states.getByTestId("media-invalid-badge")).toHaveText(badge); await expect(states.locator(".state-card").first().getByTestId("media-invalid-badge")).toBeVisible();
  // الوارد عند الطاقم: صفّها وحده يحمل الشارة بجانب الحالة الفنية
  const staff = await (await browser.newContext({ baseURL: new URL(page.url()).origin })).newPage();
  // صفوف القائمة (ADR 0124)؛ والشبكة تقول الشارة على الملصق (`library.spec.ts`).
  await staff.addInitScript(() => { try { localStorage.setItem("ph-library-view", "list"); } catch { /* تفضيل اختياري */ } }); await login(staff, "reviewer");
  await staff.goto("/ar/inbox"); const row = staff.getByTestId("material-row").filter({ hasText: title });
  await expect(row.locator(".row-states").getByTestId("media-invalid-badge")).toHaveText(badge); await expect(row.locator(".row-states [data-track='technical_state']")).toHaveText(ar.states.technical_state.verified);
  await expect(staff.locator(".row-states").getByTestId("media-invalid-badge")).toHaveCount(1);
  // على الهاتف تُخفى شارات الحالات، فتبقى الشارة بجانب العنوان
  await staff.setViewportSize({ width: 390, height: 844 }); await expect(row.locator(".row-title").getByTestId("media-invalid-badge")).toBeVisible(); await expect(row.locator(".row-states")).toBeHidden();
  await staff.context().close();
  // الإيصال عند الوصول يقول ما ثبت (البصمة) وأن فحص الوسائط جارٍ
  expect(ar.upload.receiptTitle).toContain("فحص الوسائط جارٍ"); expect(ar.upload.receiptTitle).not.toContain("تحقّقنا");
});
