// /upwork in a real browser: emailed setup code -> QR -> authenticator code, two authenticators,
// sign out / sign in, filters, accessibility and phone layout.
// Numbers are checked only when UPWORK_DATA points at the real report JSON:  UPWORK_DATA=path npm run test:e2e
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { startServer } from "./server.mjs";
import { hotp, stepOf, unbase32 } from "../../api/_lib/totp.js";

const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const CHROME = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
  .find((p) => p && existsSync(p));
const REAL = Boolean(process.env.UPWORK_DATA);

let site, browser;
before(async () => { site = await startServer(); browser = await chromium.launch({ executablePath: CHROME }); });
after(async () => { await browser?.close(); await site?.close(); });

async function open(path = "/upwork", { colorScheme = "light", viewport = { width: 1280, height: 900 }, bypassCSP = false } = {}) {
  const ctx = await browser.newContext({ colorScheme, viewport, bypassCSP });
  const page = await ctx.newPage();
  const problems = [];
  page.on("console", (m) => { if (["error", "warning"].includes(m.type()) && !/401|Failed to load resource/.test(m.text())) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(String(e)));
  await page.goto(site.web + path);
  return { ctx, page, problems };
}
// A current code from a phone's secret; each call moves the test clock to a fresh 30-second step.
const fresh = (secret) => { site.advance(30); return hotp(secret, stepOf(site.now())); };
const emailedCode = () => /Code: (\d{4}) (\d{4})/.exec(site.outbox.at(-1).text).slice(1).join("");
const axe = async (page) => page.evaluate(async () => (await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } })).violations.map((x) => x.id + ": " + x.nodes.slice(0, 5).map((n) => n.target.join(" ")).join(" | ")));

// Adds an authenticator through the real setup page; returns its secret (what a phone would hold).
async function enrollInBrowser(page, who) {
  await page.goto(site.web + "/upwork/setup");
  await page.selectOption("#who", who);
  await page.click("#send");
  await page.waitForSelector("#code8:visible");
  assert.equal(site.outbox.at(-1).to.address, "aakashremesh415@gmail.com");
  await page.fill("#code8", emailedCode());
  await page.click("#verify");
  await page.waitForSelector("#use-app:visible");
  await page.click("#use-app");
  await page.waitForSelector("#qr svg");
  const secret = unbase32((await page.textContent("#secret")).replace(/\s/g, ""));
  await page.fill("#code6", fresh(secret));
  await page.click("#confirm");
  await page.waitForURL("**/upwork", { timeout: 10000 });
  return secret;
}

let aakash, shreeya;

test("before any authenticator exists the lock screen says so", async () => {
  const { ctx, page } = await open();
  await page.fill("#code", "123456");
  await page.click("#unlock");
  await page.waitForSelector("#lock-status:not(:empty)");
  assert.match(await page.textContent("#lock-status"), /no authenticator/i);
  assert.equal(await page.isHidden("#app"), true);
  await ctx.close();
});

test("setup: emailed code, QR, first code, then straight into the dashboard", async () => {
  const { ctx, page, problems } = await open("/upwork/setup");
  aakash = await enrollInBrowser(page, "Aakash");
  await page.waitForSelector("#app:not([hidden])", { timeout: 10000 });
  assert.match(await page.textContent("#devices"), /Aakash \(authenticator app\), added/);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test("a wrong emailed code and a wrong app code are refused", async () => {
  const { ctx, page } = await open("/upwork/setup");
  await page.selectOption("#who", "Shreeya");
  await page.click("#send");
  await page.waitForSelector("#code8:visible");
  await page.fill("#code8", "00000000");
  await page.click("#verify");
  await page.waitForSelector("#s2:not(:empty)");
  assert.match(await page.textContent("#s2"), /not right/i);
  await page.fill("#code8", emailedCode());
  await page.click("#verify");
  await page.waitForSelector("#use-app:visible");
  await page.click("#use-app");
  await page.waitForSelector("#qr svg");
  await page.fill("#code6", "000000");
  await page.click("#confirm");
  await page.waitForSelector("#s4:not(:empty)");
  assert.match(await page.textContent("#s4"), /not right/i);
  await ctx.close();
});

test("a second authenticator (Shreeya) can be added and signs in on its own", async () => {
  site.mem._map.delete("upwork/pending.json"); // the abandoned attempt above
  const { ctx, page } = await open("/upwork/setup");
  shreeya = await enrollInBrowser(page, "Shreeya");
  await page.waitForSelector("#app:not([hidden])");
  assert.match(await page.textContent("#devices"), /Aakash[\s\S]*Shreeya/);
  await ctx.close();

  // Fresh browser: Shreeya's phone alone unlocks it (next time step, since the setup code was used).
  const b = await open();
  await b.page.fill("#code", fresh(shreeya));
  await b.page.click("#unlock");
  await b.page.waitForSelector("#app:not([hidden])", { timeout: 10000 });
  await b.ctx.close();

  // And Aakash's phone, in another fresh browser.
  const c = await open();
  await c.page.fill("#code", fresh(aakash));
  await c.page.click("#unlock");
  await c.page.waitForSelector("#app:not([hidden])", { timeout: 10000 });
  await c.ctx.close();
});

test("a wrong code and a reused code do not unlock", async () => {
  const one = await open();
  await one.page.fill("#code", "000000");
  await one.page.click("#unlock");
  await one.page.waitForSelector("#lock-status:not(:empty)");
  assert.match(await one.page.textContent("#lock-status"), /not right/i);
  const code = fresh(aakash);
  await one.page.fill("#code", code);
  await one.page.click("#unlock");
  await one.page.waitForSelector("#app:not([hidden])", { timeout: 10000 });
  await one.ctx.close();

  const two = await open(); // same code again, in a new browser
  await two.page.fill("#code", code);
  await two.page.click("#unlock");
  await two.page.waitForSelector("#lock-status:not(:empty)");
  assert.match(await two.page.textContent("#lock-status"), /not right/i);
  assert.equal(await two.page.isHidden("#app"), true);
  await two.ctx.close();
});

test("removing an authenticator ends its access", async () => {
  const { ctx, page } = await open();
  await page.fill("#code", fresh(shreeya));
  await page.click("#unlock");
  await page.waitForSelector("#app:not([hidden])");
  await page.click('button[aria-label="Remove the authenticator for Shreeya"]');
  // This session belongs to Shreeya's authenticator, so removing it locks the page again.
  await page.waitForSelector("#lock:not([hidden])", { timeout: 10000 });
  const r = await fetch(site.origin + "/api/upwork");
  assert.equal(r.status, 401);
  await ctx.close();
});

test("dashboard filters change the numbers", { skip: !REAL }, async () => {
  const { ctx, page, problems } = await open();
  await page.fill("#code", fresh(aakash));
  await page.click("#unlock");
  await page.waitForSelector("#app:not([hidden])", { timeout: 10000 });
  const text = async (sel) => (await page.innerText(sel)).replace(/\s+/g, " ").trim();
  assert.match(await text("#connects-cards"), /Spent 300/i);
  assert.match(await text("#money-cards"), /\$8\.49/i);
  await page.selectOption("#f-period", "nov");
  assert.match(await text("#connects-cards"), /Spent 727/i);
  assert.match(await text("#money-cards"), /\$63\.67/i);
  await page.selectOption("#f-period", "all");
  assert.match(await text("#connects-cards"), /Spent 1,119/i);
  await page.selectOption("#f-period", "custom");
  await page.fill("#f-from", "2026-12-10");
  await page.fill("#f-to", "2026-12-12");
  await page.dispatchEvent("#f-to", "change");
  assert.match(await text("#notice"), /no complete month/i);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test("account filter: All plus each account, earnings by month per account, no applications table", { skip: !REAL }, async () => {
  const { ctx, page, problems } = await open();
  await page.fill("#code", fresh(aakash));
  await page.click("#unlock");
  await page.waitForSelector("#app:not([hidden])", { timeout: 10000 });
  const text = async (sel) => (await page.innerText(sel)).replace(/\s+/g, " ").trim();
  const options = await page.$$eval("#f-account option", (o) => o.map((x) => x.textContent));
  assert.deepEqual(options, ["All accounts", "Aakash Remesh", "Shreeya", "Sanskar", "Juhi"]);
  assert.equal(await page.inputValue("#f-account"), "all");
  assert.equal(await page.locator("#apps-table").count(), 0, "applications table is gone");
  assert.equal(await page.locator("#takeaway").count(), 0, "no written summary sentence");

  // All accounts: only Aakash has synced data, so totals match his; balances add what is known.
  assert.match(await text("#connects-cards"), /Spent 300/i);
  assert.match(await text("#connects-cards"), /Connects balance 420/i);
  assert.match(await text("#connects-cards"), /known for 2 of 4 accounts/i);
  assert.match(await text("#notice"), /No synced Connects or earnings yet for Shreeya, Sanskar, Juhi/);
  const head = await text("#earn-table thead");
  assert.match(head, /Month Aakash Remesh Shreeya Sanskar Juhi Total, net/i);
  assert.match(await text("#earn-table tbody"), /October 2026 \$675\.07 — — — \$675\.07/);
  assert.match(await text("#earn-table tbody"), /April 2026 \$0\.00 — — — \$0\.00/);
  assert.match(await text("#earn-table tbody"), /Subtotal, net earned \$2,883\.14 — — — \$2,883\.14/);
  assert.match(await text("#fees-table thead"), /Month Gross earnings Upwork fee Net earned Connects bought Connects cost/i);
  assert.match(await text("#fees-table tbody"), /November 2026 \$75\.00 −\$11\.25 \$63\.67 600 \$90\.00/);
  assert.match(await text("#fees-table tbody"), /Subtotal, all months shown \$3,396\.00 −\$509\.43 \$2,883\.14 2,970 \$445\.50/);
  assert.match(await text("#fees-table tbody"), /Subtotal, selected period \(1 month\) \$10\.00 −\$1\.50 \$8\.49 200 \$30\.00/);
  assert.match(await text("#money-cards"), /Connects purchased \$30\.00 200 Connects bought/i);
  const synced = await text("#synced");
  assert.match(synced, /Last synced · Aakash Remesh: \d{1,2} Dec 2026, \d{2}:\d{2} IST \(.*\) · Shreeya: balances only, 16 Dec 2026, 18:11 IST .* · Sanskar: never · Juhi: never/);

  await page.selectOption("#f-account", "aakash");
  assert.equal(await page.isHidden("#earn-acct-wrap"), true, "per-account table is only for several accounts");
  assert.match(await text("#fees-table thead"), /Month Gross earnings Upwork fee Net earned Connects bought Connects cost/i);
  assert.match(await text("#fees-table tbody"), /July 2026 \$1,641\.00 −\$246\.17 \$1,393\.19 0 \$0\.00/);
  assert.match(await text("#fees-table tbody"), /Subtotal, all months shown \$3,396\.00 −\$509\.43 \$2,883\.14 2,970 \$445\.50/);
  assert.match(await text("#synced"), /^Last synced: \d{1,2} Dec 2026, \d{2}:\d{2} IST \(.*\)$/);

  await page.selectOption("#f-period", "since");
  assert.match(await text("#money-cards"), /Connects purchased \$445\.50 2,970 Connects bought/i);
  assert.match(await text("#money-cards"), /Earned, net of fees \$2,883\.14/i);
  await page.selectOption("#f-period", "dec");

  await page.selectOption("#f-account", "shreeya");
  assert.match(await text("#connects-cards"), /Connects balance 311/i);
  assert.match(await text("#connects-cards"), /Spent —/i);
  assert.match(await text("#money-cards"), /Available to withdraw \$255\.85/i);
  assert.match(await text("#fees-table tbody"), /Not synced yet/);
  assert.match(await text("#synced"), /^Last synced: balances only, 16 Dec 2026, 18:11 IST/);

  await page.selectOption("#f-account", "juhi");
  assert.match(await text("#connects-cards"), /Connects balance —/i);
  assert.equal(await text("#synced"), "Never synced");
  assert.deepEqual(problems, []);
  await ctx.close();
});

test("report: balance movement counts every Connects line, clients are broken out, sections collapse", { skip: !REAL }, async () => {
  const { ctx, page, problems } = await open();
  await page.fill("#code", fresh(aakash));
  await page.click("#unlock");
  await page.waitForSelector("#app:not([hidden])", { timeout: 10000 });
  const text = async (sel) => (await page.innerText(sel)).replace(/\s+/g, " ").trim();

  // December: 131 at the start + 200 bought + 34 free + 44 refunded - 243 applications - 26 boosts - 31 badge = 109 (Upwork's balance)
  const bal = await text("#bal-table");
  assert.match(bal, /Opening balance 131/);
  assert.match(bal, /Purchased \+200 Free bonus and interview rewards \+34 Refunded \+44 Applications −243 Boost deposits and charges −26 Availability badge −31 Other 0/);
  assert.match(bal, /Net movement −22 Closing balance \(matches Upwork\) 109/i);
  assert.match(await text("#bal-note"), /a top-up is a purchase, never a refund/);
  assert.match(await text("#money-cards"), /Connects used, net of refunds 256/i);

  await page.selectOption("#f-period", "since");
  const clients = await text("#client-table tbody");
  // clients down the left, accounts across the top, one total per client (no month split)
  const head = await text("#client-table thead");
  assert.match(head, /^Client .*Aakash.* Total gross Upwork fee Net earned Share of gross$/i);
  assert.match(clients, /^Jason Berger \$2,280\.00 — — — \$2,280\.00 −\$342\.03 \$1,935\.67 67\.1%/);
  assert.match(clients, /Kevin Coons \$1,056\.00 — — — \$1,056\.00 −\$158\.40 \$896\.53 31\.1%/);
  assert.match(clients, /Total \$3,396\.00 \$0\.00 \$0\.00 \$0\.00 \$3,396\.00 −\$509\.43 \$2,883\.14 100%$/);
  // the gross total equals the gross earnings in the table above
  assert.match(await text("#fees-table"), /\$3,396\.00/);
  assert.equal(await page.locator("#client-month-table").count(), 0);

  // collapse and expand
  assert.equal(await page.locator("details.sec[open]").count(), 8);
  await page.click("#collapse-all");
  assert.equal(await page.locator("details.sec[open]").count(), 0);
  assert.equal(await page.isVisible("#bal-table"), false);
  await page.click("#h-bal");
  assert.equal(await page.isVisible("#bal-table"), true);
  await page.click("#expand-all");
  assert.equal(await page.locator("details.sec[open]").count(), 8);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test("passkey: added with the emailed code, then signs in after sign out", async () => {
  site.mem._map.delete("upwork/pending.json");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(String(e)));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(site.web + "/upwork/setup");
  await page.selectOption("#who", "Shreeya");
  await page.click("#send");
  await page.waitForSelector("#code8:visible");
  await page.fill("#code8", emailedCode());
  await page.click("#verify");
  await page.waitForSelector("#add-passkey:visible");
  await page.click("#add-passkey");
  await page.waitForURL("**/upwork", { timeout: 15000 });
  await page.waitForSelector("#app:not([hidden])", { timeout: 10000 });
  assert.match(await page.textContent("#devices"), /Shreeya \(passkey\), added/);
  await page.click("#logout");
  await page.waitForSelector("#lock:not([hidden])");
  await page.click("#pk-login");
  await page.waitForSelector("#app:not([hidden])", { timeout: 15000 });
  assert.deepEqual(problems, []);
  await ctx.close();
});

test("accessibility on the lock, setup and dashboard pages, light and dark, and no overflow on a phone", async () => {
  for (const colorScheme of ["light", "dark"]) {
    for (const path of ["/upwork", "/upwork/setup"]) {
      const { ctx, page } = await open(path, { colorScheme, viewport: { width: 390, height: 844 }, bypassCSP: true });
      await page.addScriptTag({ content: AXE });
      assert.deepEqual(await axe(page), [], `${path} (${colorScheme})`);
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1, `${path} overflows`);
      await ctx.close();
    }
    const { ctx, page } = await open("/upwork", { colorScheme, viewport: { width: 390, height: 844 }, bypassCSP: true });
    await page.fill("#code", fresh(aakash));
    await page.click("#unlock");
    await page.waitForSelector("#app:not([hidden])", { timeout: 10000 });
    await page.addScriptTag({ content: AXE });
    assert.deepEqual(await axe(page), [], `dashboard (${colorScheme})`);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1, "dashboard overflows");
    await ctx.close();
  }
});
