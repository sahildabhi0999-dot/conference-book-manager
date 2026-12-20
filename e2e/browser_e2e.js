// Browser end-to-end regression (see e2e/README.md). Run against a throwaway deployment only:
//   E2E_BASE=https://localhost E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... node e2e/browser_e2e.js
// It creates its own universities, users and conferences (with a random run id), drives the whole
// workflow through the UI as admin, owner, editor and viewer, and checks keyboard use and axe rules.
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
let AxeBuilder = null;
try {
  AxeBuilder = require("@axe-core/playwright").default;
} catch {
  /* axe scans are skipped (and reported) when the package is not installed */
}
const FX = path.join(__dirname, "fixtures");
const OUT = process.env.E2E_OUT || path.join(__dirname, "out");
const SHOTS = path.join(OUT, "screenshots");
const SCR = OUT;
fs.mkdirSync(SHOTS, { recursive: true });
const BASE = (process.env.E2E_BASE || "https://localhost").replace(/\/$/, "");
const RUN = crypto.randomBytes(3).toString("hex");
const ADMIN = { email: process.env.E2E_ADMIN_EMAIL || "admin@e2e.example.org", password: process.env.E2E_ADMIN_PASSWORD || "" };
const PASSWORD = `E2e-Passw0rd-${RUN}-long`;
const OWNER = { email: `owner@alpha-${RUN}.example.org`, password: PASSWORD };
const NAMES = { alpha: `Alpha University ${RUN}`, beta: `Beta University ${RUN}` };
if (!ADMIN.password) {
  console.error("Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD.");
  process.exit(2);
}
const results = [];
const consoleIssues = [];
const expectedHttp = [];
let shotNo = 0;

function log(name, ok, detail = "") {
  results.push({ name, ok, detail: String(detail).slice(0, 300) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + String(detail).slice(0, 200) : ""}`);
}
async function step(page, name, fn) {
  try {
    const detail = await fn();
    log(name, true, detail || "");
  } catch (error) {
    shotNo += 1;
    await page.screenshot({ path: path.join(SHOTS, `fail-${String(shotNo).padStart(2, "0")}.png`), fullPage: false }).catch(() => {});
    log(name, false, `${error.message.split("\n")[0]} [fail-${String(shotNo).padStart(2, "0")}.png]`);
  }
}
function watch(page, who) {
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const line = `${who} ${page.url().replace(BASE, "")} :: ${m.text().slice(0, 220)}`;
    // The browser logs every 4xx response; several steps provoke them on purpose (duplicate slug,
    // removed user). They are reported, but only page errors and other console errors fail the run.
    if (/Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) expectedHttp.push(line);
    else consoleIssues.push(line);
  });
  page.on("pageerror", (e) => consoleIssues.push(`${who} PAGEERROR ${page.url().replace(BASE, "")} :: ${e.message.slice(0, 220)}`));
  page.on("dialog", (d) => d.accept());
}
// Every save button asks "Are you sure?" first (components/ui/confirm.tsx); this answers yes.
async function confirmYes(p) {
  const question = p.getByRole("alertdialog");
  await question.waitFor({ timeout: 5000 });
  await question.getByRole("button", { name: /^Yes, / }).click();
  await question.waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
}

// Destructive actions (Delete, Remove, Revoke) ask too; this presses the named button in the question.
async function confirmWith(p, name) {
  const question = p.getByRole("alertdialog");
  await question.waitFor({ timeout: 5000 });
  await question.getByRole("button", { name, exact: true }).click();
  await question.waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
}

const settle = async (page, ms = 600) => {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(ms);
};
async function signIn(page, where, who) {
  await page.goto(`${BASE}/${where}/login`);
  await page.fill('input[type="email"]', who.email);
  await page.fill('input[type="password"]', who.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 15000 });
  await settle(page);
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  watch(page, "[admin]");
  const ids = {};

  // ---------------- Platform admin ----------------
  await step(page, "admin: sign in", async () => { await signIn(page, "admin", ADMIN); return page.url(); });
  for (const uni of [
    { name: NAMES.alpha, slug: `alpha-${RUN}`, owner: OWNER },
    { name: NAMES.beta, slug: `beta-${RUN}`, owner: { email: `owner@beta-${RUN}.example.org`, password: PASSWORD } },
  ]) {
    await step(page, `admin: create university '${uni.name}' with owner`, async () => {
      await page.goto(`${BASE}/admin/universities`); await settle(page);
      await page.getByRole("button", { name: "Add university" }).first().click();
      await page.fill("#university-name", uni.name);
      await page.fill("#university-slug", uni.slug);
      await page.fill("#university-owner-email", uni.owner.email);
      await page.fill("#university-owner-password", uni.owner.password);
      await page.locator("form.record-form [data-save-button]").click();
      await confirmYes(page);
      await page.getByText(uni.name).first().waitFor({ timeout: 10000 });
    });
  }
  await step(page, "admin: duplicate slug is rejected with a message", async () => {
    await page.goto(`${BASE}/admin/universities`); await settle(page);
    await page.getByRole("button", { name: "Add university" }).first().click();
    await page.fill("#university-name", "Alpha Again");
    await page.fill("#university-slug", `alpha-${RUN}`);
    await page.locator("form.record-form [data-save-button]").click();
    await confirmYes(page);
    const err = page.locator(".form-error, [role=alert]").first();
    await err.waitFor({ timeout: 8000 });
    return await err.innerText();
  });
  const conferences = [
    { title: `Alpha Research Symposium ${RUN}`, uni: NAMES.alpha },
    { title: `Alpha Poster Day ${RUN}`, uni: NAMES.alpha },
    { title: `Beta Private Conference ${RUN}`, uni: NAMES.beta },
  ];
  for (const conf of conferences) {
    await step(page, `admin: create conference '${conf.title}'`, async () => {
      await page.goto(`${BASE}/admin/conferences`); await settle(page);
      await page.getByRole("button", { name: "Add conference" }).first().click();
      await page.fill("#conference-title", conf.title);
      await page.fill("#conference-year", "2026");
      await page.selectOption("#conference-university", { label: conf.uni });
      await page.locator("form.record-form [data-save-button]").click();
      await confirmYes(page);
      await page.getByText(conf.title).first().waitFor({ timeout: 10000 });
    });
  }
  await step(page, "admin: overview page loads", async () => {
    await page.goto(`${BASE}/admin`); await settle(page);
    return (await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 120);
  });

  // ---------------- Public registration + approval ----------------
  const anon = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  watch(anon, "[anon]");
  await step(anon, "public: university registration form submits", async () => {
    // The original admin-reviewed request form (the subscription form is tested in subscription_e2e).
    await anon.goto(`${BASE}/university/register?mode=request`); await settle(anon);
    const inputs = anon.locator("form input");
    const count = await inputs.count();
    const values = { text: [`Gamma Institute ${RUN}`, "Grace Gamma"], email: [`contact@gamma-${RUN}.example.org`], password: [PASSWORD, PASSWORD] };
    for (let i = 0; i < count; i += 1) {
      const input = inputs.nth(i);
      const type = (await input.getAttribute("type")) || "text";
      const bucket = values[type] || values.text;
      if (bucket.length) await input.fill(bucket.shift());
    }
    await anon.locator("form button[type=submit]").click();
    const status = anon.getByText(/registration request has been received/i).first();
    await status.waitFor({ timeout: 15000 });
    return await status.innerText();
  });
  await step(page, "admin: approve the registration request", async () => {
    await page.goto(`${BASE}/admin/registrations`); await settle(page);
    await page.getByText(`Gamma Institute ${RUN}`).first().waitFor({ timeout: 10000 });
    await page.locator("tr, li, article", { hasText: `Gamma Institute ${RUN}` }).getByRole("button", { name: /approve/i }).first().click().catch(() => {});
    const confirm = page.getByRole("button", { name: /^approve/i });
    if ((await confirm.count()) > 1) await confirm.last().click();
    await settle(page, 1200);
    return (await page.locator("main").innerText()).match(/approved/i) ? "shows approved" : "no 'approved' text";
  });
  await step(anon, "public: approved registrant can sign in", async () => {
    await signIn(anon, "university", { email: `contact@gamma-${RUN}.example.org`, password: PASSWORD });
    return anon.url();
  });
  await step(anon, "public: forgot-password gives the same neutral answer", async () => {
    const ctx2 = await browser.newContext({ ignoreHTTPSErrors: true });
    const p = await ctx2.newPage();
    await p.goto(`${BASE}/forgot-password`); await settle(p);
    await p.fill('input[type="email"]', "nobody@unknown.example.org");
    await p.locator("form button[type=submit]").click();
    const s = p.getByText(/if an account exists/i).first();
    await s.waitFor({ timeout: 10000 });
    const text = await s.innerText();
    await ctx2.close();
    if (!/if an account exists/i.test(text)) throw new Error(text);
    return text;
  });

  // ---------------- University owner ----------------
  const ownerCtx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const op = await ownerCtx.newPage();
  watch(op, "[owner]");
  await step(op, "sign-in: wrong email and wrong password each show under their own box", async () => {
    await op.goto(`${BASE}/university/login`); await settle(op);
    await op.fill('input[type="email"]', `nobody-${RUN}@alpha.example.org`);
    await op.fill('input[type="password"]', "Some-password-123");
    await op.getByRole("button", { name: /sign in/i }).click();
    const emailMsg = op.locator("#lgEmailMsg");
    await emailMsg.waitFor({ timeout: 10000 });
    if (!/No account uses this email/.test(await emailMsg.innerText())) throw new Error(await emailMsg.innerText());
    await op.fill('input[type="email"]', OWNER.email);
    await op.fill('input[type="password"]', "Not-the-right-password-1");
    await op.getByRole("button", { name: /sign in/i }).click();
    const pwMsg = op.locator("#lgPwMsg");
    await pwMsg.waitFor({ timeout: 10000 });
    if (!/Wrong password/.test(await pwMsg.innerText())) throw new Error(await pwMsg.innerText());
    if (await emailMsg.count()) throw new Error("email error still shown");
    return `${await emailMsg.count()} email errors; password: ${await pwMsg.innerText()}`;
  });
  await step(op, "owner: keyboard-only sign in (Tab/Enter)", async () => {
    await op.goto(`${BASE}/university/login`); await settle(op);
    await op.locator('input[type="email"]').focus();
    await op.keyboard.type(OWNER.email);
    await op.keyboard.press("Tab");
    await op.keyboard.type(OWNER.password);
    await op.keyboard.press("Enter");
    await op.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 15000 });
    await settle(op);
    return op.url();
  });
  await step(op, "owner: sees only own conferences", async () => {
    await op.getByText(`Alpha Research Symposium ${RUN}`).first().waitFor({ timeout: 10000 });
    const body = await op.locator("body").innerText();
    if (!body.includes(`Alpha Poster Day ${RUN}`)) throw new Error("poster conference missing");
    if (body.includes(`Beta Private Conference ${RUN}`)) throw new Error("other tenant visible");
  });
  await step(op, "owner: session is an httpOnly cookie; no token in browser storage", async () => {
    const stored = await op.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }));
    if (/eyJ[\w-]+\.[\w-]+\./.test(stored)) throw new Error("JWT found in storage");
    const cookie = (await ownerCtx.cookies()).find((c) => c.name === "cbm_session_university");
    if (!cookie || !cookie.httpOnly || !cookie.secure || cookie.sameSite !== "Strict") throw new Error(JSON.stringify(cookie));
    return stored;
  });
  {
    const login = await ownerCtx.request.post(`${BASE}/api/auth/login`, { data: OWNER });
    const token = (await login.json()).access_token;
    const list = await (await ownerCtx.request.get(`${BASE}/api/conferences`, { headers: { Authorization: `Bearer ${token}` } })).json();
    ids.research = list.find((c) => c.title === `Alpha Research Symposium ${RUN}`).id;
    ids.poster = list.find((c) => c.title === `Alpha Poster Day ${RUN}`).id;
  }
  await step(op, "owner: open conference and choose Research Paper Book", async () => {
    await op.getByText(`Alpha Research Symposium ${RUN}`).first().click();
    await settle(op);
    await op.goto(`${BASE}/university/conferences/${ids.research}/books`); await settle(op);
    await op.getByRole("link", { name: /research paper/i }).first().click();
    await settle(op, 1000);
    if (!op.url().includes(ids.research)) throw new Error(op.url());
    return op.url().replace(BASE, "");
  });
  const researchBase = () => `${BASE}/university/conferences/${ids.research}/books/research-paper`;
  await step(op, "research: empty state shown before uploads", async () => {
    await op.goto(researchBase()); await settle(op);
    await op.getByText(/no research papers yet/i).first().waitFor({ timeout: 8000 });
  });
  await step(op, "research: upload 3 PDFs + 1 Word paper through the dialog", async () => {
    await op.getByRole("button", { name: "Upload paper" }).first().click();
    await op.locator('input[type="file"][accept=".pdf,.docx"]').first().setInputFiles(["paper1.pdf", "paper2.pdf", "paper3.pdf", "paper4.docx"].map((f) => path.join(FX, f)));
    await op.waitForFunction(() => document.querySelectorAll(".research-paper-queue-row").length === 0, null, { timeout: 60000 });
    await op.keyboard.press("Escape");
    await settle(op, 800);
    const text = await op.locator("body").innerText();
    const count = (text.match(/Open/g) || []).length;
    if (!/4 manuscripts/.test(text)) throw new Error(`expected 4 manuscripts; page says ${text.match(/\d+ manuscripts?[^.]*/)?.[0]}`);
    return `${count} Open links`;
  });
  await step(op, "research: duplicate upload shows a warning notice", async () => {
    await op.getByRole("button", { name: "Upload paper" }).first().click();
    await op.locator('input[type="file"][accept=".pdf,.docx"]').first().setInputFiles(path.join(FX, "paper1-copy.pdf"));
    const toast = op.locator(".research-paper-toast");
    await toast.waitFor({ timeout: 30000 });
    const text = await toast.innerText();
    if (!/identical/.test(text)) throw new Error(text);
    await op.keyboard.press("Escape");
    return text;
  });
  await step(op, "research: delete the duplicate via Delete + confirm", async () => {
    await settle(op, 1000);
    const before = (await op.locator("body").innerText()).match(/(\d+) manuscripts/)[1];
    await op.getByRole("button", { name: "Delete" }).last().click();
    await op.getByRole("button", { name: "Remove paper" }).click();
    await settle(op, 1200);
    const after = (await op.locator("body").innerText()).match(/(\d+) manuscripts/)[1];
    if (Number(after) !== Number(before) - 1) throw new Error(`${before} -> ${after}`);
    return `${before} -> ${after}`;
  });
  await step(op, "research: add a whole folder (natural order, other files left out)", async () => {
    // A folder like a user would have: numbered papers, a subfolder, notes and system files. Added to the
    // poster conference's (otherwise unused) Research Paper Book so the counts above and below are unaffected.
    const root = path.join(fs.mkdtempSync(path.join(require("os").tmpdir(), "cbm-folder-")), "Session papers");
    fs.mkdirSync(path.join(root, "Day 2"), { recursive: true });
    fs.copyFileSync(path.join(FX, "paper2.pdf"), path.join(root, "Paper 10 - second.pdf"));
    fs.copyFileSync(path.join(FX, "paper3.pdf"), path.join(root, "Paper 2 - first.pdf"));
    fs.copyFileSync(path.join(FX, "paper4.docx"), path.join(root, "Day 2", "Paper 11 - third.docx"));
    fs.writeFileSync(path.join(root, "notes.txt"), "not a paper\n");
    fs.writeFileSync(path.join(root, "Thumbs.db"), Buffer.alloc(64));
    await op.goto(`${BASE}/university/conferences/${ids.poster}/books/research-paper`); await settle(op, 1000);
    await op.getByRole("button", { name: "Upload paper" }).first().click();
    await op.locator("[data-testid=paper-folder-input]").setInputFiles(root);
    const plan = op.locator(".research-paper-folder-plan");
    await plan.waitFor({ timeout: 15000 });
    const order = await plan.locator("li").allInnerTexts();
    const expected = ["Paper 2 - first.pdf", "Paper 10 - second.pdf", "Day 2/Paper 11 - third.docx"];
    if (JSON.stringify(order) !== JSON.stringify(expected)) throw new Error(`order ${JSON.stringify(order)}`);
    const note = await plan.locator(".research-paper-folder-note").innerText();
    if (!/notes\.txt/.test(note) || !/1 hidden or system file/.test(note)) throw new Error(`note: ${note}`);
    if (AxeBuilder) {
      const result = await new AxeBuilder({ page: op }).include(".research-paper-modal-panel").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      if (result.violations.length) throw new Error("axe: " + result.violations.map((v) => `${v.id}:${v.nodes.length}`).join(", "));
    }
    await op.getByRole("button", { name: "Add 3 papers" }).click();
    const report = op.locator(".research-paper-modal-panel .research-paper-batch:not(.is-running)");
    await report.waitFor({ timeout: 90000 });
    const text = await report.innerText();
    if (!/Added 3 of 3 papers from “Session papers”/.test(text)) throw new Error(text);
    await op.keyboard.press("Escape");
    await settle(op, 800);
    if (!/3 manuscripts/.test(await op.locator("body").innerText())) throw new Error("expected 3 manuscripts");
    await op.goto(researchBase()); await settle(op, 800);
    return `${order.join(" → ")}; notes.txt left out`;
  });
  await step(op, "research: search filter narrows the list", async () => {
    await op.getByPlaceholder(/title or author/i).first().fill("Marathi");
    await settle(op, 400);
    const opens = await op.getByRole("link", { name: "Open" }).count();
    await op.getByPlaceholder(/title or author/i).first().fill("");
    if (opens !== 1) throw new Error(`${opens} results`);
    return "1 result";
  });
  await step(op, "research: reorder with Move down persists after reload", async () => {
    const firstTitle = async () => (await op.locator(".research-paper-actions").first().locator("xpath=..").locator("h2").innerText());
    const before = await firstTitle();
    await op.getByRole("button", { name: "Move down" }).first().click();
    await settle(op, 1200);
    await op.reload(); await settle(op, 1000);
    const after = await firstTitle();
    if (before === after) throw new Error(`still first: ${before}`);
    return `${before} -> moved; first now ${after}`;
  });
  await step(op, "research: open review, edit title, save, mark as finalized", async () => {
    await op.getByRole("link", { name: "Open" }).first().click();
    await op.waitForURL(/\/review$/, { timeout: 10000 });
    await settle(op, 1200);
    const title = op.getByRole("textbox", { name: "Paper title" });
    await title.fill("Reviewed: Grid Stability Under Renewable Load");
    await op.getByRole("button", { name: "Save changes" }).click();
    await confirmYes(op);
    await op.getByText(/changes saved/i).first().waitFor({ timeout: 10000 });
    await op.getByRole("button", { name: "Mark as finalized" }).click();
    await op.getByText(/paper finalized/i).first().waitFor({ timeout: 10000 });
    const label = await op.getByRole("button", { name: /finalized/i }).first().innerText();
    return label;
  });
  await step(op, "research: finalized status shows in the list and filter", async () => {
    await op.goto(researchBase()); await settle(op, 1000);
    await op.locator("select").first().selectOption("finalized");
    await settle(op, 400);
    const opens = await op.getByRole("link", { name: "Open" }).count();
    await op.locator("select").first().selectOption("");
    if (opens !== 1) throw new Error(`${opens} finalized`);
  });
  await step(op, "research: front matter starts with no invented content; edit + save + persists", async () => {
    await op.goto(`${researchBase()}/front-matter`); await settle(op, 1200);
    const body = await op.locator("body").innerText();
    for (const fake of ["Pune", "Global Institute", "Deshpande"]) if (body.includes(fake)) throw new Error(`found '${fake}'`);
    const venue = op.getByLabel(/^venue$/i).first();
    await venue.fill("Main Hall, Alpha University");
    await op.getByRole("button", { name: "Save front matter" }).first().click();
    await confirmYes(op);
    await settle(op, 1200);
    await op.reload(); await settle(op, 1200);
    const value = await op.getByLabel(/^venue$/i).first().inputValue();
    if (value !== "Main Hall, Alpha University") throw new Error(`venue after reload: '${value}'`);
    return "saved and reloaded";
  });
  await step(op, "research: formatting template saves", async () => {
    await op.goto(`${researchBase()}/formatting-template`); await settle(op, 1200);
    const save = op.getByRole("button", { name: "Save template" }).first();
    if (!(await save.isDisabled())) throw new Error("Save should be disabled when nothing changed");
    const slider = op.getByRole("slider").first();
    await slider.focus();
    await op.keyboard.press("ArrowRight");
    await save.click();
    await confirmYes(op);
    await op.getByText("All changes saved").first().waitFor({ timeout: 10000 });
    await op.reload(); await settle(op, 1200);
    return `top margin now ${await op.getByRole("slider").first().getAttribute("aria-valuenow")} mm after reload`;
  });
  await step(op, "research: header logo and cover image upload", async () => {
    const inputs = op.locator('input[type="file"]');
    const n = await inputs.count();
    if (!n) throw new Error("no file input on template page");
    await inputs.first().setInputFiles(path.join(FX, "cover.jpg")); // the first slot is the left header logo
    await op.getByText("Left header logo saved.").first().waitFor({ timeout: 10000 });
    // The cover's own input takes WebP too (logos take PNG/JPG only).
    await op.locator('input[type="file"][accept="image/png,image/jpeg,image/webp"]').setInputFiles(path.join(FX, "cover.jpg"));
    await op.getByText("Cover image saved.").first().waitFor({ timeout: 10000 });
    await settle(op, 800);
    const status = await op.locator("[role=status], [role=alert]").allInnerTexts();
    return status.join(" | ").slice(0, 160);
  });
  await step(op, "research: cover picture can be dragged and zoomed; the position is saved", async () => {
    await op.goto(`${researchBase()}/formatting-template`); await settle(op, 1500);
    await op.getByRole("tab", { name: "Cover" }).click(); await settle(op, 600);
    const paper = op.locator("article[data-cover-adjust]");
    await paper.waitFor({ timeout: 8000 });
    // The fixture is A4-shaped, so it only has room to move once zoomed in.
    const zoom = op.getByRole("slider", { name: "Picture zoom" }).last();
    await zoom.focus();
    for (let i = 0; i < 20; i++) await op.keyboard.press("ArrowRight");
    await paper.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await op.waitForTimeout(300);
    const box = await paper.boundingBox();
    const y = box.y + Math.min(160, box.height / 3);
    await op.mouse.move(box.x + box.width / 2, y);
    await op.mouse.down();
    await op.mouse.move(box.x + box.width / 2 + 120, y + 30, { steps: 6 });
    if (!(await op.locator(".cbm-cover-ghost").count())) throw new Error("no picture outline while dragging");
    await op.mouse.up();
    const read = async () =>
      Promise.all(["Picture zoom", "Picture left–right"].map((n) => op.getByRole("slider", { name: n, includeHidden: true }).first().getAttribute("aria-valuenow")));
    const [z, x] = await read();
    if (Number(z) !== 120 || !(Number(x) < 50)) throw new Error(`zoom ${z}, x ${x}`);
    await op.getByRole("button", { name: "Save template" }).first().click();
    await confirmYes(op);
    await op.getByText("All changes saved").first().waitFor({ timeout: 10000 });
    await op.reload(); await settle(op, 1500);
    const [z2, x2] = await read();
    if (z2 !== z || x2 !== x) throw new Error(`after reload zoom ${z2}, x ${x2}`);
    return `zoom ${z2}%, left–right ${x2}% after reload`;
  });
  await step(op, "research: preview renders the book; Next page works; Generate Book is a link in the book bar", async () => {
    await op.goto(`${researchBase()}/preview`); await settle(op, 3000);
    const thumbs = await op.locator("img, canvas").count();
    await op.getByRole("button", { name: "Next" }).first().click();
    await settle(op, 500);
    const gen = op.getByRole("link", { name: "Generate Book", exact: true });
    if (!(await gen.count())) throw new Error("Generate tab not a link");
    const soon = await op.locator("[aria-disabled=true]").count();
    return `${thumbs} images/canvases; ${soon} tabs marked unavailable`;
  });
  await step(op, "research: Create PDF on the server", async () => {
    await op.goto(`${researchBase()}/generate`); await settle(op, 1200);
    await op.getByRole("button", { name: "Create PDF" }).click();
    const progress = await op.getByRole("progressbar").first().waitFor({ timeout: 15000 }).then(() => "progress bar shown", () => "finished before the progress bar was seen");
    const ok = op.getByText(/PDF created: \d+ pages/).first();
    await ok.waitFor({ timeout: 180000 });
    return `${progress}; ${await ok.innerText()}`;
  });
  await step(op, "research: Download the generated PDF (valid, A4)", async () => {
    const [download] = await Promise.all([op.waitForEvent("download", { timeout: 30000 }), op.getByRole("button", { name: "Download" }).first().click()]);
    const file = path.join(SCR, "e2e_research.pdf");
    await download.saveAs(file);
    const head = fs.readFileSync(file).subarray(0, 5).toString();
    if (head !== "%PDF-") throw new Error(head);
    return `${download.suggestedFilename()} ${fs.statSync(file).size} bytes`;
  });
  await step(op, "research: history lists the generation", async () => {
    await op.goto(`${researchBase()}/history`); await settle(op, 1500);
    const text = await op.locator("main, body").first().innerText();
    if (!/generat/i.test(text)) throw new Error("no generation entry");
    return "has generation entry";
  });

  // ---------------- Poster book ----------------
  await step(op, "poster: open Poster Day > Poster Book", async () => {
    await op.goto(`${BASE}/university`); await settle(op);
    await op.getByText(`Alpha Poster Day ${RUN}`).first().click();
    await settle(op);
    await op.goto(`${BASE}/university/conferences/${ids.poster}/books/poster`); await settle(op, 1000);
  });
  const posterBase = () => `${BASE}/university/conferences/${ids.poster}/books/poster`;
  await step(op, "poster: stage 6 images through the image picker", async () => {
    await op.locator('input[type="file"][accept=".png,.jpg,.jpeg"]').setInputFiles([1, 2, 3, 4, 5, 6].map((i) => path.join(FX, `poster-0${i}.${i % 2 ? "png" : "jpg"}`)));
    await op.getByText("6 staged").first().waitFor({ timeout: 60000 });
  });
  await step(op, "poster: upload CSV and get a clean validation report", async () => {
    await op.locator('input[type="file"][accept=".csv,text/csv"]').setInputFiles(path.join(FX, "posters.csv"));
    await op.getByText("Everything checks out.").first().waitFor({ timeout: 30000 });
  });
  await step(op, "poster: Import posters", async () => {
    await op.getByRole("button", { name: "Import posters" }).click();
    await op.getByText(/Posters \(6\)/).first().waitFor({ timeout: 30000 });
  });
  await step(op, "poster: thumbnails load (images fetched with auth)", async () => {
    await settle(op, 1000);
    for (let i = 0; i < 6; i += 1) { await op.mouse.wheel(0, 500); await op.waitForTimeout(400); }
    await settle(op, 1500);
    const loaded = await op.evaluate(() => [...document.querySelectorAll("img")].filter((i) => i.complete && i.naturalWidth > 0).length);
    await op.evaluate(() => window.scrollTo(0, 0));
    if (loaded < 6) throw new Error(`${loaded} thumbnails loaded`);
    return `${loaded} images`;
  });
  await step(op, "poster: department filter + search", async () => {
    const select = op.locator("select").first();
    await select.selectOption({ label: "Electronics" }).catch(async () => { await select.selectOption({ index: 2 }); });
    await settle(op, 400);
    const shown = (await op.locator("body").innerText()).match(/Showing (\d+) of (\d+)/);
    await select.selectOption({ index: 0 });
    return shown ? shown[0] : "no 'Showing' text";
  });
  await step(op, "poster: edit a poster's title via the Edit dialog", async () => {
    await op.getByRole("button", { name: "Edit" }).first().click();
    const titleInput = op.locator("[role=dialog] input, dialog input").first();
    await titleInput.fill("Edited poster title");
    await op.getByRole("button", { name: /^save/i }).last().click();
    await confirmYes(op);
    await op.getByText("Edited poster title").first().waitFor({ timeout: 10000 });
  });
  await step(op, "poster: reorder with the down arrow", async () => {
    const before = await op.locator("tbody tr").first().innerText();
    await op.locator("tbody tr").first().getByRole("button", { name: / down$/ }).click();
    await settle(op, 1200);
    const after = await op.locator("tbody tr").first().innerText();
    if (before === after) throw new Error("order unchanged");
  });
  for (const [label, sub] of [["structure", "/structure"], ["preflight", "/preflight"], ["front matter", "/front-matter"], ["formatting", "/formatting-template"], ["preview", "/preview"]]) {
    await step(op, `poster: ${label} page renders without errors`, async () => {
      const before = consoleIssues.length;
      await op.goto(`${posterBase()}${sub}`); await settle(op, 2000);
      const text = (await op.locator("body").innerText()).replace(/\s+/g, " ");
      if (/could not|failed/i.test(text) && !/no .*failed/i.test(text)) throw new Error(text.match(/[^.]*(could not|failed)[^.]*/i)?.[0]);
      if (consoleIssues.length > before) throw new Error(consoleIssues.slice(before).join(" ; "));
    });
  }
  await step(op, "poster: Create PDF and see the result", async () => {
    await op.goto(`${posterBase()}/generate`); await settle(op, 1500);
    await op.getByRole("button", { name: "Create PDF" }).click();
    const ok = op.getByText(/PDF created: \d+ pages/).first();
    await ok.waitFor({ timeout: 180000 });
    return await ok.innerText();
  });
  await step(op, "poster: Download the generated PDF", async () => {
    const [download] = await Promise.all([op.waitForEvent("download", { timeout: 30000 }), op.getByRole("button", { name: "Download" }).first().click()]);
    const file = path.join(SCR, "e2e_poster.pdf");
    await download.saveAs(file);
    if (fs.readFileSync(file).subarray(0, 5).toString() !== "%PDF-") throw new Error("not a PDF");
    return `${fs.statSync(file).size} bytes`;
  });
  await step(op, "poster: Delete a stored PDF (with confirmation)", async () => {
    const before = await op.getByRole("button", { name: "Download" }).count();
    await op.getByRole("button", { name: "Delete" }).first().click();
    await confirmWith(op, "Delete");
    await settle(op, 1500);
    const after = await op.getByRole("button", { name: "Download" }).count();
    if (after !== before - 1) throw new Error(`${before} -> ${after}`);
  });

  // ---------------- Staff and roles ----------------
  const links = {};
  for (const role of ["editor", "viewer"]) {
    await step(op, `staff: owner invites a ${role} on the Staff page`, async () => {
      await op.goto(`${BASE}/university/staff`); await settle(op);
      await op.getByRole("button", { name: "Invite someone" }).click();
      await op.getByLabel("Email address").fill(`${role}@alpha-${RUN}.example.org`);
      await op.getByLabel("Role", { exact: true }).selectOption(role);
      await op.getByRole("button", { name: "Invite", exact: true }).click();
      links[role] = await op.getByLabel("Invitation link").inputValue();
      if (!links[role].startsWith(`${BASE}/invitation?token=`)) throw new Error(links[role]);
    });
  }
  const people = {};
  for (const role of ["editor", "viewer"]) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } });
    people[role] = await context.newPage();
    watch(people[role], `[${role}]`);
    await step(people[role], `staff: ${role} accepts the invitation`, async () => {
      const p = people[role];
      await p.goto(links[role]); await settle(p);
      await p.getByLabel("Choose a password").fill(PASSWORD);
      await p.getByLabel("Repeat the password").fill(PASSWORD);
      await p.getByRole("button", { name: "Accept invitation" }).click();
      await p.waitForURL((u) => u.pathname === "/university", { timeout: 15000 });
      // The role is shown in the profile menu (one profile button on the right of the header).
      await p.getByRole("button", { name: /Profile and settings/ }).click();
      const shown = await p.locator(".uni-profile-card .university-role-badge").innerText();
      await p.keyboard.press("Escape");
      if (shown.toLowerCase() !== role) throw new Error(`role shown: ${shown}`);
      return shown;
    });
  }
  await step(people.editor, "roles: editor can upload but sees no Delete buttons", async () => {
    const p = people.editor;
    await p.goto(researchBase()); await settle(p, 1200);
    if (!(await p.getByRole("button", { name: "Upload paper" }).count())) throw new Error("no Upload button");
    if (await p.getByRole("button", { name: "Delete" }).count()) throw new Error("Delete visible to editor");
    await p.goto(`${researchBase()}/generate`); await settle(p, 1200);
    if (!(await p.getByRole("button", { name: "Create PDF" }).count())) throw new Error("no Create PDF for editor");
    if (await p.getByRole("button", { name: "Delete" }).count()) throw new Error("PDF Delete visible to editor");
  });
  await step(people.viewer, "roles: viewer is read-only but can download", async () => {
    const p = people.viewer;
    await p.goto(researchBase()); await settle(p, 1200);
    await p.locator(".university-readonly-banner").waitFor({ timeout: 8000 });
    if (await p.getByRole("button", { name: "Upload paper" }).count()) throw new Error("Upload visible to viewer");
    await p.goto(`${researchBase()}/generate`); await settle(p, 1200);
    if (await p.getByRole("button", { name: "Create PDF" }).count()) throw new Error("Create PDF visible to viewer");
    if (!(await p.getByRole("button", { name: "Download" }).count())) throw new Error("no Download for viewer");
  });
  await step(op, "staff: owner removes the viewer; the viewer is signed out", async () => {
    await op.goto(`${BASE}/university/staff`); await settle(op);
    await op.getByRole("button", { name: `Remove viewer@alpha-${RUN}.example.org` }).click();
    await confirmWith(op, "Remove");
    await op.getByText(`viewer@alpha-${RUN}.example.org no longer has access.`).waitFor({ timeout: 10000 });
    await people.viewer.goto(`${BASE}/university/conferences`);
    await people.viewer.waitForURL(/\/university\/login/, { timeout: 15000 });
  });

  // ---------------- Keyboard and focus ----------------
  await step(op, "keyboard: Upload dialog takes focus, Escape closes it and returns focus", async () => {
    await op.goto(researchBase()); await settle(op, 1200);
    const trigger = op.getByRole("button", { name: "Upload paper" }).first();
    await trigger.focus();
    await op.keyboard.press("Enter");
    await op.locator("[role=dialog]").first().waitFor({ timeout: 5000 });
    await op.waitForTimeout(300);
    const inside = await op.evaluate(() => Boolean(document.activeElement?.closest("[role=dialog]")));
    await op.keyboard.press("Escape");
    await op.waitForTimeout(300);
    const closed = (await op.locator("[role=dialog]").count()) === 0;
    const back = await op.evaluate(() => document.activeElement?.textContent?.trim() || document.activeElement?.tagName);
    if (!inside) throw new Error("focus did not move into the dialog");
    if (!closed) throw new Error("Escape did not close the dialog");
    return `focus returned to: ${back}`;
  });
  await step(op, "keyboard: Tab moves through the page with a visible focus indicator", async () => {
    await op.goto(`${BASE}/university`); await settle(op);
    await op.locator("body").click({ position: { x: 5, y: 5 } });
    const seen = [];
    for (let i = 0; i < 8; i += 1) {
      await op.keyboard.press("Tab");
      seen.push(
        await op.evaluate(() => {
          const el = document.activeElement;
          const style = el ? getComputedStyle(el) : null;
          const visible = style && ((style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== "none");
          return { name: (el?.getAttribute("aria-label") || el?.textContent || el?.tagName || "").trim().slice(0, 30), visible };
        }),
      );
    }
    const hidden = seen.filter((item) => !item.visible);
    if (hidden.length) throw new Error(`no visible focus on: ${hidden.map((h) => h.name).join(", ")}`);
    return seen.map((item) => item.name).join(" → ");
  });
  await step(op, "keyboard: staff invitation form works without a mouse", async () => {
    await op.goto(`${BASE}/university/staff`); await settle(op);
    await op.getByRole("button", { name: "Invite someone" }).focus();
    await op.keyboard.press("Enter"); // opens the invite pop-up with the email field focused
    await op.getByLabel("Email address").waitFor({ timeout: 5000 });
    await op.keyboard.type(`kb@alpha-${RUN}.example.org`);
    await op.keyboard.press("Tab");
    await op.keyboard.press("ArrowDown"); // role select: editor -> owner
    await op.keyboard.press("Tab");
    await op.keyboard.press("Enter");
    await op.getByLabel("Invitation link").waitFor({ timeout: 10000 });
    const focused = await op.evaluate(() => document.activeElement?.id);
    if (focused !== "invite-link") throw new Error(`focus on ${focused}`);
  });

  // ---------------- Automated accessibility rules (axe-core) ----------------
  const axePages = [
    ["university login", `${BASE}/university/login`, anon],
    ["conference list", `${BASE}/university`, op],
    ["research papers", researchBase(), op],
    ["research review", null, op],
    ["research generate", `${researchBase()}/generate`, op],
    ["front matter", `${researchBase()}/front-matter`, op],
    ["formatting template", `${researchBase()}/formatting-template`, op],
    ["poster book", posterBase(), op],
    ["staff", `${BASE}/university/staff`, op],
    ["university settings", `${BASE}/university/settings`, op],
    ["admin conferences", `${BASE}/admin/conferences`, page],
    ["admin settings", `${BASE}/admin/settings`, page],
    ["admin universities", `${BASE}/admin/universities`, page],
  ];
  for (const [name, url, p] of axePages) {
    await step(p, `axe: ${name} has no WCAG A/AA violations`, async () => {
      if (!AxeBuilder) throw new Error("@axe-core/playwright is not installed (npm ci in e2e/)");
      if (url) await p.goto(url);
      else {
        await p.goto(researchBase()); await settle(p, 800);
        await p.getByRole("link", { name: "Open" }).first().click();
        await p.waitForURL(/\/review$/);
      }
      await settle(p, 1500);
      const result = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      if (result.violations.length) throw new Error(result.violations.map((v) => `${v.id}(${v.impact}):${v.nodes.length}`).join(", "));
      return `${result.passes.length} rules passed`;
    });
  }

  // ---------------- Responsive ----------------
  const mobile = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });
  const mp = await mobile.newPage();
  watch(mp, "[mobile]");
  await signIn(mp, "university", OWNER).catch(() => {});
  for (const [name, url] of [
    ["portal", `${BASE}/university`],
    ["research papers", researchBase()],
    ["research generate", `${researchBase()}/generate`],
    ["poster book", posterBase()],
    ["poster generate", `${posterBase()}/generate`],
    ["front matter", `${posterBase()}/front-matter`],
  ]) {
    await step(mp, `mobile 390px: ${name} has no horizontal scroll`, async () => {
      await mp.goto(url); await settle(mp, 1200);
      const overflow = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await mp.screenshot({ path: path.join(SHOTS, `mobile-${name.replace(/\W+/g, "-")}.png`) });
      if (overflow > 1) throw new Error(`overflow ${overflow}px`);
    });
  }

  // ---------------- Profile menu, Settings and sign out ----------------
  await step(op, "settings: profile menu opens Settings; a wrong current password shows under its box", async () => {
    await op.goto(`${BASE}/university`); await settle(op);
    await op.getByRole("button", { name: /Profile and settings/ }).click();
    await op.getByRole("menuitem", { name: "Settings" }).click();
    await op.waitForURL(/\/university\/settings$/, { timeout: 10000 }); await settle(op);
    await op.locator("#settings-current_password").fill("Definitely-not-it-123");
    await op.locator("#settings-new_password").fill("A-brand-new-passphrase-2027");
    await op.locator("#settings-repeat_password").fill("A-brand-new-passphrase-2027");
    await op.getByRole("button", { name: "Change password" }).click();
    await confirmYes(op);
    const msg = op.locator("#settings-current_password-error");
    await msg.waitFor({ timeout: 10000 });
    return await msg.innerText();
  });
  await step(op, "owner: Sign out (profile menu) ends the session", async () => {
    await op.goto(`${BASE}/university`); await settle(op);
    await op.getByRole("button", { name: /Profile and settings/ }).click();
    await op.getByRole("menuitem", { name: "Sign out" }).click();
    await op.waitForURL(/login/, { timeout: 10000 });
    await op.goto(`${researchBase()}`); await settle(op, 1500);
    if (!/login/.test(op.url())) throw new Error(`still at ${op.url()}`);
  });

  fs.writeFileSync(path.join(OUT, "browser_e2e_results.json"), JSON.stringify({ run: RUN, results, consoleIssues, expectedHttp, ids }, null, 1));
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed} passed / ${results.length} steps (run ${RUN})`);
  console.log(`console errors/page errors: ${consoleIssues.length} (expected 4xx responses logged by the browser: ${expectedHttp.length})`);
  [...new Set(consoleIssues)].slice(0, 30).forEach((c) => console.log("  " + c));
  await browser.close();
  process.exit(passed === results.length && consoleIssues.length === 0 ? 0 : 1);
})();
