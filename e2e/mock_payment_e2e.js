// DEVELOPMENT-ONLY mock payment mode, in a real browser: plan -> registration -> test checkout ->
// cancel, fail, succeed -> TEST / MOCK labels -> activation email -> set password -> sign in.
// Nothing is faked on our side and no request may go to Razorpay.
//   E2E_BASE=http://127.0.0.1:3000 E2E_API_LOG=/path/to/api.log node e2e/mock_payment_e2e.js
// The API must run with APP_ENVIRONMENT=development, MOCK_PAYMENTS_ENABLED=true and no Razorpay keys.
// Email: without SMTP the activation email is read from the API log (E2E_API_LOG). With SMTP pointed at
// Mailpit, set E2E_MAILPIT=http://localhost:8025 and it is read from that inbox instead, which also
// proves real SMTP delivery. See docs/SUBSCRIPTIONS.md and docs/EMAIL.md.
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const AxeBuilder = require("@axe-core/playwright").default;
const BASE = (process.env.E2E_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const OUT = process.env.E2E_OUT || path.join(__dirname, "out");
const API_LOG = process.env.E2E_API_LOG;
const MAILPIT = (process.env.E2E_MAILPIT || "").replace(/\/$/, "");
async function mailpitEmail(to, needle) {
  for (let i = 0; i < 30; i++) {
    const list = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)).json();
    for (const item of list.messages || []) {
      const message = await (await fetch(`${MAILPIT}/api/v1/message/${item.ID}`)).json();
      if (message.Subject.includes(needle)) return message;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`no email "${needle}" for ${to} in Mailpit`);
}
fs.mkdirSync(path.join(OUT, "screenshots"), { recursive: true });
const RUN = Math.random().toString(36).slice(2, 8);
const EMAIL = `mock.dean.${RUN}@sunrise.example.edu`;
const PASSWORD = `Mock-Dean-${RUN}-pass`;
const LABEL = "TEST / MOCK PAYMENT";
const res = []; const errs = []; const gatewayCalls = [];
const log = (n, ok, d = "") => { res.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? " :: " + String(d).slice(0, 180) : ""}`); };
async function step(p, n, fn) { try { log(n, true, (await fn()) || ""); } catch (e) { await p.screenshot({ path: `${OUT}/screenshots/mock-fail-${res.length}.png`, fullPage: true }); log(n, false, e.message.split("\n")[0]); } }
async function axe(p) {
  const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  if (r.violations.length) throw new Error(r.violations.map((v) => `${v.id}:${v.nodes.map((n) => n.target).join(" ")}`).join(", "));
}
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
  ctx.on("request", (r) => /razorpay\.com/.test(r.url()) && gatewayCalls.push(r.url()));
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errs.push(e.message));
  p.on("console", (m) => m.type() === "error" && !/status of 4\d\d/.test(m.text()) && errs.push(m.text()));
  let paymentUrl = "";
  await step(p, "landing: plans say the development payment simulator is on", async () => {
    await p.goto(BASE + "/");
    await p.getByRole("heading", { name: /^Institution/ }).waitFor();
    return await p.locator("#plans").getByRole("note").filter({ hasText: LABEL }).innerText();
  });
  await step(p, "registration: plan chosen, details submitted", async () => {
    await p.getByRole("link", { name: "Choose Institution" }).click();
    await p.waitForURL(/\/university\/register\?plan=institution/);
    await p.getByLabel("University name").fill(`Mock University ${RUN}`);
    await p.getByLabel("Phone number").fill("+91 98765 43210");
    await p.getByLabel("Postal address").fill("12 College Road, Pune 411001");
    await p.getByLabel("Full name").fill("Dr. Asha Rao");
    await p.getByLabel("Designation").fill("Dean of Research");
    await p.getByLabel("Official email").fill(EMAIL);
    await p.getByRole("button", { name: "Continue to payment" }).click();
    await p.waitForURL(/\/university\/register\/payment\?ref=/);
    await p.getByRole("heading", { name: "Complete your payment" }).waitFor();
    paymentUrl = p.url();
  });
  await step(p, "payment page: TEST / MOCK banner and a test pay button", async () => {
    await p.getByRole("note").filter({ hasText: LABEL }).first().waitFor();
    await p.getByText(`${LABEL} mode: the payment is simulated on this page. No money is charged.`).waitFor();
    return await p.getByRole("button", { name: /Pay ₹74,999 \(test\)/ }).innerText();
  });
  await step(p, "checkout opens the on-page test checkout (not Razorpay)", async () => {
    await p.getByRole("button", { name: /Pay ₹/ }).click();
    const panel = p.getByRole("region", { name: "Test checkout (development only)" });
    await panel.waitFor();
    if (!(await panel.getByText(LABEL, { exact: true }).isVisible())) throw new Error("label missing");
    const order = await panel.locator("dd").nth(1).innerText();
    if (!/^mock_order_/.test(order)) throw new Error("order " + order);
    if (!(await panel.evaluate((el) => el === document.activeElement))) throw new Error("focus not moved to the test checkout");
    return order;
  });
  await step(p, "axe: payment page with the test checkout open", async () => axe(p));
  await step(p, "simulated cancel: nothing charged, registration kept", async () => {
    await p.getByRole("button", { name: "Cancel payment" }).click();
    await p.getByText("Payment cancelled. Nothing was charged").waitFor();
    await p.getByRole("heading", { name: "Complete your payment" }).waitFor();
  });
  await step(p, "simulated failure: labelled reason shown, retry offered", async () => {
    await p.getByRole("button", { name: /Pay ₹/ }).click();
    await p.getByRole("button", { name: "Simulate failed payment" }).click();
    const text = await p.getByText(/Payment failed: Simulated failure \(TEST \/ MOCK PAYMENT\)/).innerText();
    await p.getByRole("button", { name: /Pay ₹74,999 again \(test\)/ }).waitFor();
    return text;
  });
  await step(p, "simulated success: activated, every label says TEST / MOCK PAYMENT", async () => {
    await p.getByRole("button", { name: /Pay ₹/ }).click();
    await p.getByRole("button", { name: "Simulate successful payment" }).click();
    await p.getByRole("heading", { name: "Test payment received" }).waitFor({ timeout: 20000 });
    await p.getByText(/not a Razorpay payment/).first().waitFor();
    if (await p.getByText("Our server confirmed the payment with Razorpay").count()) throw new Error("claims a Razorpay payment");
    const receipt = await p.locator("dl").first().innerText();
    for (const needle of [/CBM-\d\d-[A-Z0-9]{6}/, /Payment type\s+TEST \/ MOCK PAYMENT/, /Simulated transaction reference\s+mock_pay_/, /Amount \(simulated, not charged\)/]) {
      if (!needle.test(receipt)) throw new Error(`receipt lacks ${needle}: ${receipt}`);
    }
    return receipt.replace(/\s+/g, " ").slice(0, 170);
  });
  await p.screenshot({ path: `${OUT}/screenshots/mock-success.png`, fullPage: true });
  await step(p, "axe: test payment success page", async () => axe(p));
  let activation = "";
  await step(p, `activation email is labelled TEST / MOCK PAYMENT, one-time link, no password (${MAILPIT ? "delivered over SMTP to Mailpit" : "from the API log"})`, async () => {
    let last;
    if (MAILPIT) {
      const message = await mailpitEmail(EMAIL, "set your password");
      last = `${message.Subject}\n${message.Text}`;
      if (!message.Headers?.["Auto-Submitted"] && !(await (await fetch(`${MAILPIT}/api/v1/message/${message.ID}/headers`)).json())["Auto-Submitted"]) throw new Error("Auto-Submitted header missing");
      await p.getByText("Activation email sent.").waitFor({ timeout: 15000 });
    } else {
      const logText = fs.readFileSync(API_LOG, "utf8");
      const blocks = logText.split("Email not sent").filter((block) => block.includes(EMAIL) && block.includes("/activate?token="));
      if (!blocks.length) throw new Error("no activation email logged");
      last = blocks[blocks.length - 1];
    }
    if (!last.includes(`[${LABEL}]`) || !last.includes("not a Razorpay payment")) throw new Error("email not labelled");
    if (/password:\s*\S/i.test(last)) throw new Error("email contains a password");
    activation = last.match(/http:\/\/\S+\/activate\?token=[\w-]+/)[0];
    return activation.replace(/token=.*/, "token=…");
  });
  await step(p, "activation: set password, sign in as owner", async () => {
    const a = await (await b.newContext()).newPage();
    await a.goto(activation);
    await a.getByLabel("New password").fill(PASSWORD);
    await a.getByLabel("Repeat the password").fill(PASSWORD);
    await a.getByRole("button", { name: "Activate account" }).click();
    await a.waitForURL(/\/university\/login\?reason=activated/);
    await a.getByLabel(/email/i).fill(EMAIL);
    await a.getByLabel(/^password/i).fill(PASSWORD);
    await a.getByRole("button", { name: /sign in/i }).click();
    await a.waitForURL(/\/university$/);
    // The role shows in the profile menu (one profile button on the right of the header).
    await a.getByRole("button", { name: /Profile and settings/ }).click();
    await a.locator(".uni-profile-card .university-role-badge", { hasText: "Owner" }).waitFor();
    await a.keyboard.press("Escape");
  });
  await step(p, "status reopened later still shows the TEST / MOCK receipt", async () => {
    await p.goto(paymentUrl);
    await p.getByRole("heading", { name: "Test payment received" }).waitFor();
  });
  await step(p, "mobile 390px: payment page with banner has no horizontal scroll", async () => {
    const m = await b.newContext({ viewport: { width: 390, height: 844 } });
    await m.addInitScript((v) => sessionStorage.setItem("cbm.registration.access", v), await p.evaluate(() => sessionStorage.getItem("cbm.registration.access")));
    const mp = await m.newPage();
    await mp.goto(paymentUrl, { waitUntil: "networkidle" });
    await mp.getByRole("note").filter({ hasText: LABEL }).first().waitFor();
    const over = await mp.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    await mp.screenshot({ path: `${OUT}/screenshots/mock-mobile.png`, fullPage: true });
    await m.close();
    if (over > 1) throw new Error("overflow " + over);
  });
  await step(p, "no request ever went to Razorpay", async () => {
    if (gatewayCalls.length) throw new Error(gatewayCalls.join(", "));
  });
  console.log("page/console errors:", errs);
  console.log(`${res.filter(Boolean).length} / ${res.length} passed`);
  await b.close();
  process.exit(res.every(Boolean) && !errs.length ? 0 : 1);
})();
