// Subscription journey: landing -> plan -> registration -> checkout -> server verification ->
// activation -> email -> login, plus cancelled/failed payments, duplicates, bad links and phone widths.
// Razorpay's own payment window is replaced by a scripted double and its API by e2e/razorpay_stub.py;
// everything on our side (API, signature check, server-side payment fetch, activation) is real.
//   E2E_BASE=http://127.0.0.1:3000 E2E_API_LOG=/path/to/api.log node e2e/subscription_e2e.js
// The API must run with APP_ENVIRONMENT=development and without SMTP, so the activation email is logged.
// Use a freshly started API: public registration is limited to 5 requests per hour per address, and
// each run makes two (so a third run within the hour reports "Too many registration requests").
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const AxeBuilder = require("@axe-core/playwright").default;
const BASE = (process.env.E2E_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const OUT = process.env.E2E_OUT || path.join(__dirname, "out");
const API_LOG = process.env.E2E_API_LOG;
const STUB = process.env.E2E_RAZORPAY_STUB || "http://127.0.0.1:8770";
fs.mkdirSync(path.join(OUT, "screenshots"), { recursive: true });
const RUN = Math.random().toString(36).slice(2, 8);
const EMAIL = `dean.${RUN}@sunrise.example.edu`;
const PASSWORD = `Sunrise-Dean-${RUN}-pass`;
const res = []; const errs = [];
const log = (n, ok, d = "") => { res.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? " :: " + String(d).slice(0, 180) : ""}`); };
async function step(p, n, fn) { try { log(n, true, (await fn()) || ""); } catch (e) { await p.screenshot({ path: `${OUT}/screenshots/fail-${res.length}.png`, fullPage: true }); log(n, false, e.message.split("\n")[0]); } }
const FAKE_CHECKOUT = `
window.Razorpay = function (options) { this.options = options; this.handlers = {}; };
window.Razorpay.prototype.on = function (event, handler) { this.handlers[event] = handler; };
window.Razorpay.prototype.open = async function () {
  const mode = window.__rzpMode || "captured";
  if (mode === "dismiss") { setTimeout(() => this.options.modal.ondismiss(), 50); return; }
  const result = await fetch("https://api.razorpay.com/__test_pay", { method: "POST", body: JSON.stringify({ order_id: this.options.order_id, outcome: mode }) }).then((r) => r.json());
  window.__lastCheckout = { amount: this.options.amount, currency: this.options.currency, key: this.options.key };
  if (mode === "failed") { this.handlers["payment.failed"]({ error: { description: result.error } }); setTimeout(() => this.options.modal.ondismiss(), 50); return; }
  this.options.handler(result);
};`;
async function withFakeGateway(context) {
  await context.route("https://checkout.razorpay.com/v1/checkout.js", (route) => route.fulfill({ contentType: "application/javascript", body: FAKE_CHECKOUT }));
  await context.route("https://api.razorpay.com/__test_pay", async (route) => {
    const r = await fetch(`${STUB}/__pay`, { method: "POST", body: route.request().postData() });
    await route.fulfill({ contentType: "application/json", body: await r.text(), headers: { "access-control-allow-origin": "*" } });
  });
}
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
  await withFakeGateway(ctx);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errs.push(e.message));
  p.on("console", (m) => m.type() === "error" && !/status of 4\d\d/.test(m.text()) && errs.push(m.text()));
  let paymentUrl = "";
  await step(p, "landing: plans load from the backend with sample-price notice", async () => {
    await p.goto(BASE + "/");
    await p.getByRole("heading", { name: "The whole conference, bound in two books." }).waitFor();
    await p.getByRole("heading", { name: /^Institution/ }).waitFor();
    await p.getByText("Sample prices.").waitFor();
    return await p.locator("#plans").getByText(/₹/).allInnerTexts().then((t) => t.join(" | "));
  });
  await step(p, "axe: landing page", async () => {
    await p.waitForTimeout(2500); // let the one-time contents animation finish
    const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    if (r.violations.length) throw new Error(r.violations.map((v) => `${v.id}:${v.nodes.map((n) => n.target).join(" ")}`).join(", "));
  });
  await step(p, "choose a plan: registration opens with the plan preserved", async () => {
    await p.getByRole("link", { name: "Choose Institution" }).click();
    await p.waitForURL(/\/university\/register\?plan=institution/);
    await p.getByRole("heading", { name: "Register your organization" }).waitFor();
    if (!(await p.getByRole("radio", { name: /Institution/ }).isChecked())) throw new Error("plan not preselected");
    return await p.locator("aside").getByText(/₹/).first().innerText();
  });
  await step(p, "form: empty submit shows field errors and focuses the first", async () => {
    await p.getByRole("button", { name: "Continue to payment" }).click();
    await p.getByText("Enter the organization's name.").waitFor();
    const focused = await p.evaluate(() => document.activeElement?.id);
    if (focused !== "reg-organization_name") throw new Error("focus " + focused);
  });
  await step(p, "axe: registration form (with errors shown)", async () => {
    const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    if (r.violations.length) throw new Error(r.violations.map((v) => `${v.id}:${v.nodes.map((n) => n.target).join(" ")}`).join(", "));
  });
  await step(p, "form: university details submitted, payment page shows the backend amount", async () => {
    await p.getByLabel("University name").fill(`Sunrise University ${RUN}`);
    await p.getByLabel("Website (optional)").fill("www.sunrise.example.edu");
    await p.getByLabel("Phone number").fill("+91 98765 43210");
    await p.getByLabel("Postal address").fill("12 College Road, Pune 411001");
    await p.getByLabel("Full name").fill("Dr. Asha Rao");
    await p.getByLabel("Designation").fill("Dean of Research");
    await p.getByLabel("Official email").fill(EMAIL);
    await p.getByRole("button", { name: "Continue to payment" }).click();
    await p.waitForURL(/\/university\/register\/payment\?ref=/);
    await p.getByRole("heading", { name: "Complete your payment" }).waitFor();
    paymentUrl = p.url();
    if (paymentUrl.includes("key=")) throw new Error("access key visible in URL");
    return await p.getByRole("button", { name: /Pay ₹/ }).innerText();
  });
  await step(p, "checkout cancelled: nothing charged, registration kept", async () => {
    await p.evaluate(() => (window.__rzpMode = "dismiss"));
    await p.getByRole("button", { name: /Pay ₹/ }).click();
    await p.getByText("Payment cancelled. Nothing was charged").waitFor();
  });
  await step(p, "checkout failed: reason shown, retry offered", async () => {
    await p.evaluate(() => (window.__rzpMode = "failed"));
    await p.getByRole("button", { name: /Pay ₹/ }).click();
    await p.getByText(/Payment failed: Card declined/).waitFor();
    return await p.getByRole("button", { name: /Pay ₹/ }).innerText();
  });
  await step(p, "checkout paid: server verifies with the gateway and activates", async () => {
    await p.evaluate(() => (window.__rzpMode = "captured"));
    await p.getByRole("button", { name: /Pay ₹/ }).click();
    await p.getByRole("heading", { name: "Payment received" }).waitFor({ timeout: 20000 });
    const checkout = await p.evaluate(() => window.__lastCheckout);
    if (checkout.amount !== 7499900 || checkout.currency !== "INR") throw new Error(JSON.stringify(checkout));
    const text = await p.locator(".receipt, dl").first().innerText();
    if (!/CBM-\d\d-[A-Z0-9]{6}/.test(text) || !/pay_STUB/.test(text)) throw new Error(text);
    return text.replace(/\s+/g, " ").slice(0, 160);
  });
  await step(p, "email not configured: shown honestly with a resend button", async () => {
    await p.getByText("the activation email could not be sent yet").waitFor({ timeout: 15000 });
    await p.getByRole("button", { name: "Send the activation email again" }).waitFor();
  });
  await p.screenshot({ path: `${OUT}/screenshots/success.png`, fullPage: true });
  await step(p, "axe: payment success page", async () => {
    const r = await new AxeBuilder({ page: p }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    if (r.violations.length) throw new Error(r.violations.map((v) => `${v.id}:${v.nodes.map((n) => n.target).join(" ")}`).join(", "));
  });
  let activation = "";
  await step(p, "activation email body (development log) contains a one-time link, no password", async () => {
    const logText = fs.readFileSync(API_LOG, "utf8");
    const blocks = logText.split("Email not sent").filter((block) => block.includes(EMAIL) && block.includes("/activate?token="));
    if (!blocks.length) throw new Error("no activation email logged");
    const last = blocks[blocks.length - 1];
    activation = last.match(/http:\/\/\S+\/activate\?token=[\w-]+/)[0];
    if (/password:\s*\S/i.test(last)) throw new Error("email contains a password");
    return activation.replace(/token=.*/, "token=…");
  });
  await step(p, "activation: set password, then sign in to the workspace as owner", async () => {
    const a = await (await b.newContext()).newPage();
    await a.goto(activation);
    await a.getByLabel("New password").fill(PASSWORD);
    await a.getByLabel("Repeat the password").fill(PASSWORD);
    await a.getByRole("button", { name: "Activate account" }).click();
    await a.waitForURL(/\/university\/login\?reason=activated/);
    await a.getByText("Your password is set and your account is active.").waitFor();
    await a.getByLabel(/email/i).fill(EMAIL);
    await a.getByLabel(/^password/i).fill(PASSWORD);
    await a.getByRole("button", { name: /sign in/i }).click();
    await a.waitForURL(/\/university$/);
    // The role shows in the profile menu (one profile button on the right of the header).
    await a.getByRole("button", { name: /Profile and settings/ }).click();
    await a.locator(".uni-profile-card .university-role-badge", { hasText: "Owner" }).waitFor();
    await a.keyboard.press("Escape");
    // The used link cannot be used again.
    await a.goto(activation);
    await a.getByLabel("New password").fill(PASSWORD + "x");
    await a.getByLabel("Repeat the password").fill(PASSWORD + "x");
    await a.getByRole("button", { name: "Activate account" }).click();
    await a.getByText(/expired or was already used/).waitFor();
  });
  await step(p, "duplicate registration with the same email is refused on the form", async () => {
    const d = await ctx.newPage();
    await d.goto(BASE + "/university/register?plan=department");
    await d.getByLabel("University name").fill(`Sunrise Again ${RUN}`);
    await d.getByLabel("Phone number").fill("+91 98765 43210");
    await d.getByLabel("Postal address").fill("12 College Road, Pune 411001");
    await d.getByLabel("Full name").fill("Dr. Asha Rao");
    await d.getByLabel("Designation").fill("Dean");
    await d.getByLabel("Official email").fill(EMAIL);
    await d.getByRole("button", { name: "Continue to payment" }).click();
    await d.getByText(/already has a ConferenceBookManager account/).waitFor();
  });
  await step(p, "invalid activation link and missing registration key show guidance", async () => {
    const q = await (await b.newContext()).newPage();
    await q.goto(BASE + "/activate?token=not-a-real-token-1234567890");
    await q.getByLabel("New password").fill("Whatever-password-1");
    await q.getByLabel("Repeat the password").fill("Whatever-password-1");
    await q.getByRole("button", { name: "Activate account" }).click();
    await q.getByText(/expired or was already used/).waitFor();
    await q.goto(BASE + "/university/register/payment?ref=nope&key=wrong-key-0000000000000000");
    await q.getByRole("heading", { name: "Registration not found" }).waitFor();
  });
  await step(p, "independent organizer: form wording adapts", async () => {
    const o = await ctx.newPage();
    await o.goto(BASE + "/university/register");
    await o.getByRole("radio", { name: /Independent conference organizer/ }).check();
    await o.getByLabel("Organization or conference name").waitFor();
  });
  await step(p, "original request-access form still works", async () => {
    const r = await (await b.newContext()).newPage();
    await r.goto(BASE + "/university/register?mode=request");
    await r.getByRole("heading", { name: "Request access for your university." }).waitFor();
  });
  for (const [name, url] of [["landing", "/"], ["register", "/university/register?plan=consortium"], ["payment", paymentUrl.replace(BASE, "")], ["activate", "/activate?token=x"]]) {
    await step(p, `mobile 390px: ${name} has no horizontal scroll`, async () => {
      const m = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
      await withFakeGateway(m);
      if (name === "payment") await m.addInitScript((v) => sessionStorage.setItem("cbm.registration.access", v), await p.evaluate(() => sessionStorage.getItem("cbm.registration.access")));
      const mp = await m.newPage();
      await mp.goto(BASE + url, { waitUntil: "networkidle" });
      await mp.waitForTimeout(2200);
      await mp.screenshot({ path: `${OUT}/screenshots/mobile-${name}.png`, fullPage: true });
      const over = await mp.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      await m.close();
      if (over > 1) throw new Error("overflow " + over);
    });
  }
  console.log("page/console errors:", errs);
  console.log(`${res.filter(Boolean).length} / ${res.length} passed`);
  await b.close();
  process.exit(res.every(Boolean) && !errs.length ? 0 : 1);
})();
