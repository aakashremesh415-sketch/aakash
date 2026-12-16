// /upwork: password gate, filters, and no console/CSP errors. The real password is never stored in the repo,
// so the unlock tests run only when UPWORK_PW is set:  UPWORK_PW='...' npm run test:e2e
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";
import { startServer } from "./server.mjs";

const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const CHROME = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
  .find((p) => p && existsSync(p));
const PW = process.env.UPWORK_PW;

let site, browser;
before(async () => { site = await startServer(); browser = await chromium.launch({ executablePath: CHROME }); });
after(async () => { await browser?.close(); await site?.close(); });

async function open(colorScheme = "light", viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ colorScheme, viewport });
  const page = await ctx.newPage();
  const problems = [];
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(String(e)));
  await page.goto(site.origin + "/upwork");
  return { ctx, page, problems };
}

test("the report data is not readable without the password", async () => {
  const html = readFileSync(new URL("../../upwork/data.enc.json", import.meta.url), "utf8");
  assert.ok(!/Aakash|Connects|Berger|Application|ledger/i.test(html), "ciphertext must not contain plain report words");
  const page = readFileSync(new URL("../../upwork/index.html", import.meta.url), "utf8") + readFileSync(new URL("../../upwork/upwork.js", import.meta.url), "utf8");
  if (PW) assert.ok(!page.includes(PW), "the password must not appear in the page source");
});

test("wrong password is refused and nothing is shown", async () => {
  const { ctx, page } = await open();
  await page.fill("#pw", "not-the-password");
  await page.click("#unlock");
  await page.waitForSelector("#lock-status:not(:empty)", { timeout: 20000 });
  assert.match(await page.textContent("#lock-status"), /not right/);
  assert.equal(await page.isHidden("#app"), true);
  await ctx.close();
});

test("the lock screen has no accessibility violations", async () => {
  for (const scheme of ["light", "dark"]) {
    const { ctx, page } = await open(scheme);
    await ctx.close();
    const c2 = await browser.newContext({ colorScheme: scheme, bypassCSP: true });
    const p2 = await c2.newPage();
    await p2.goto(site.origin + "/upwork");
    await p2.addScriptTag({ content: AXE });
    const v = await p2.evaluate(async () => (await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } })).violations.map((x) => x.id + ": " + x.nodes.map((n) => n.target.join(" ")).join(" | ")));
    assert.deepEqual(v, [], `lock screen (${scheme})`);
    await c2.close();
  }
});

test("right password unlocks; filters change the numbers", { skip: !PW }, async () => {
  const { ctx, page, problems } = await open();
  await page.fill("#pw", PW);
  await page.click("#unlock");
  await page.waitForSelector("#app:not([hidden])", { timeout: 30000 });
  const text = async (sel) => (await page.innerText(sel)).replace(/\s+/g, " ").trim();

  // December (default): 300 spent, 44 back, 16 applications, $8.49 earned.
  const dec = await text("#connects-cards");
  assert.match(dec, /Spent 300/i);
  assert.match(dec, /Received back 44/i);
  assert.match(await text("#takeaway"), /300 Connects on 16 applications, got 44 back/i);
  assert.match(await text("#money-cards"), /\$8\.49/i);
  assert.equal(await page.locator("#apps-table tbody tr").count(), 16);

  await page.selectOption("#f-period", "nov");
  assert.match(await text("#connects-cards"), /Spent 727/i);
  assert.match(await text("#takeaway"), /35 applications/i);
  assert.match(await text("#money-cards"), /\$63\.67/i);

  await page.selectOption("#f-period", "all");
  assert.match(await text("#connects-cards"), /Spent 1,119/i);

  await page.selectOption("#f-period", "custom");
  await page.fill("#f-from", "2026-12-10");
  await page.fill("#f-to", "2026-12-12");
  await page.dispatchEvent("#f-to", "change");
  assert.match(await text("#notice"), /no complete month/i);
  assert.ok((await page.locator("#chart svg rect.bar0").count()) > 0);

  await page.selectOption("#f-period", "oct");
  assert.match(await text("#notice"), /starts 28 Oct 2026/i);

  assert.deepEqual(problems, [], "no console errors or CSP violations");
  await ctx.close();
});

test("the client account is a second user", { skip: !PW }, async () => {
  const { ctx, page, problems } = await open();
  await page.fill("#pw", PW);
  await page.click("#unlock");
  await page.waitForSelector("#app:not([hidden])", { timeout: 30000 });
  await page.selectOption("#f-account", "veracious");
  assert.match(await page.innerText("#cl-takeaway"), /Veracious Accounting has no open job posts/i);
  assert.equal(await page.isHidden("#fl"), true);
  assert.equal(await page.isHidden("#period-field"), true);
  await page.selectOption("#f-account", "aakash");
  assert.equal(await page.isVisible("#fl"), true);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test("unlocked dashboard: no overflow on a phone, no accessibility violations", { skip: !PW }, async () => {
  for (const scheme of ["light", "dark"]) {
    const ctx = await browser.newContext({ colorScheme: scheme, viewport: { width: 390, height: 844 }, bypassCSP: true });
    const page = await ctx.newPage();
    await page.goto(site.origin + "/upwork");
    await page.fill("#pw", PW);
    await page.click("#unlock");
    await page.waitForSelector("#app:not([hidden])", { timeout: 30000 });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(over <= 1, `horizontal overflow ${over}px (${scheme})`);
    await page.addScriptTag({ content: AXE });
    const v = await page.evaluate(async () => (await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } })).violations.map((x) => x.id + ": " + x.nodes.slice(0, 5).map((n) => n.target.join(" ")).join(" | ")));
    assert.deepEqual(v, [], `dashboard (${scheme})`);
    await ctx.close();
  }
});
