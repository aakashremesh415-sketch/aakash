// Upwork Hub access: open registration, IP log, disable/enable per PC, plus the older licence-key tests, access-gated updates.
// Run: npm test
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.SMTP_HOST = "127.0.0.1";
process.env.MAIL_FROM = "Aakash Remesh <hello@aakashremesh.com>";
process.env.OWNER_EMAIL = "owner@example.com";
process.env.BOOKING_SECRET = "test-secret-0123456789abcdef";
process.env.UPWORK_SECRET = "upwork-test-secret-0123456789abcdef";

const { softAuthenticator } = await import("./helpers/softauth.mjs");
const totp = await import("../api/_lib/totp.js");
const store = await import("../api/_lib/store.js");
const mail = await import("../api/_lib/mail.js");
const A = await import("../api/_lib/upwork-auth.js");
const L = await import("../api/_lib/hub-license.js");
const { POST: UP_POST, GET: UP_GET } = await import("../api/upwork.js");
const { POST: LIC_POST } = await import("../api/hub-license.js");
const UPD = await import("../api/hub-update.js");

let sent, mem, ipn = 0;
mail.useTransport({ async sendMail(m) { sent.push(m); return { messageId: "x" }; } });
beforeEach(() => { sent = []; mem = store.memoryStore(); store.useStore(mem); });

const ORIGIN = "https://www.aakashremesh.com";
const req = (path, body, headers) => new Request(`${ORIGIN}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, "x-real-ip": `10.6.0.${++ipn % 250}`, ...headers }, body: JSON.stringify(body) });
const up = (body, cookie) => UP_POST(req("/api/upwork", body, cookie ? { cookie } : {}));
const lic = (body, cookie, ip) => LIC_POST(req("/api/hub-license", body, { ...(cookie ? { cookie } : {}), ...(ip ? { "x-real-ip": ip } : {}) }));
const cookieOf = (res) => (res.headers.get("set-cookie") || "").split(";")[0];
const emailedCode = () => /Code: (\d{4}) (\d{4})/.exec(sent.at(-1).text).slice(1).join("");

async function signIn(dev = softAuthenticator("aakashremesh.com", ORIGIN)) { // adds a passkey the way a person would and returns its session cookie
  await up({ action: "enroll-start", name: "Aakash" });
  await up({ action: "enroll-verify", code: emailedCode() });
  const o = await (await up({ action: "enroll-passkey-options" })).json();
  return cookieOf(await up({ action: "enroll-passkey-finish", response: dev.register(o.options) }));
}
async function authenticatorCookie() {
  await up({ action: "enroll-start", name: "Shreeya" });
  await up({ action: "enroll-verify", code: emailedCode() });
  const t = await (await up({ action: "enroll-totp" })).json();
  return cookieOf(await up({ action: "enroll-confirm", code: totp.hotp(totp.unbase32(t.secret), totp.stepOf()) }));
}
const DEV = "a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab";
const makeLicence = async (cookie, extra = {}) => (await lic({ action: "admin-create", name: "Shreeya", email: "s@example.com", ...extra }, cookie)).json();
async function approvedToken(cookie, extra) {
  const made = await makeLicence(cookie, extra);
  await lic({ action: "activate", key: made.key, deviceId: DEV, computer: "A" });
  await lic({ action: "admin-op", licenceId: made.licence.id, deviceId: DEV, op: "approve" }, cookie);
  const r = await (await lic({ action: "activate", key: made.key, deviceId: DEV, computer: "A" })).json();
  return { made, token: r.token };
}

test("licence admin actions need a passkey sign-in; an authenticator-app session is refused", async () => {
  assert.equal((await lic({ action: "admin-list" })).status, 401);
  assert.equal((await lic({ action: "admin-create", name: "x" })).status, 401);
  const app = await authenticatorCookie();
  const r = await lic({ action: "admin-list" }, app);
  assert.equal(r.status, 403);
  assert.equal((await r.json()).needsPasskey, true);
  assert.equal((await lic({ action: "admin-create", name: "x" }, app)).status, 403);
  const pk = await signIn();
  assert.equal((await lic({ action: "admin-list" }, pk)).status, 200);
});

test("a new PC waits for approval, the owner is emailed, every IP is logged, approval releases a token", async () => {
  const cookie = await signIn();
  sent = [];
  const made = await makeLicence(cookie);
  assert.match(made.key, /^UH-[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  const stored = [...mem._map.values()].join("");
  assert.ok(!stored.includes(made.key) && !stored.includes("Shreeya"), "key and names are not stored in the clear");

  const first = await (await lic({ action: "activate", key: made.key, deviceId: DEV, computer: "SHREEYA-LAPTOP" }, undefined, "203.0.113.50")).json();
  assert.deepEqual([first.ok, first.status, first.token], [true, "pending", undefined]);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /Shreeya wants to use a new PC/);
  await lic({ action: "activate", key: made.key, deviceId: DEV, computer: "SHREEYA-LAPTOP" }, undefined, "203.0.113.51");
  assert.equal(sent.length, 1, "only the first request emails");

  const list = (await (await lic({ action: "admin-list" }, cookie)).json()).licences;
  const dev = list[0].devices[0];
  assert.equal(dev.status, "pending");
  assert.deepEqual(dev.ips.map((i) => i.ip).sort(), ["203.0.113.50", "203.0.113.51"]);

  assert.equal((await (await lic({ action: "admin-op", licenceId: list[0].id, deviceId: dev.id, op: "approve" }, cookie)).json()).ok, true);
  const ok = await (await lic({ action: "activate", key: made.key, deviceId: DEV, computer: "SHREEYA-LAPTOP" })).json();
  assert.equal(ok.status, "approved");
  assert.ok(ok.token && ok.validUntil > Date.now());
  assert.equal((await lic({ action: "check", token: ok.token })).status, 200);
});

test("wrong key, full licence, denied PC, revoked and expired licences are refused; renewing extends", async () => {
  const cookie = await signIn();
  const made = await makeLicence(cookie, { maxDevices: 1 });
  assert.equal((await lic({ action: "activate", key: "UH-AAAA-AAAA-AAAA-AAAA", deviceId: DEV, computer: "x" })).status, 403);
  await lic({ action: "activate", key: made.key, deviceId: DEV, computer: "A" });
  const two = await lic({ action: "activate", key: made.key, deviceId: "b1b2c3d4-e5f6-4a7b-8c9d-0123456789ab", computer: "B" });
  assert.equal(two.status, 403);
  assert.match((await two.json()).error, /already on 1 device/);
  const id = made.licence.id;
  await lic({ action: "admin-op", licenceId: id, deviceId: DEV, op: "deny" }, cookie);
  assert.equal((await lic({ action: "activate", key: made.key, deviceId: DEV, computer: "A" })).status, 403);
  await lic({ action: "admin-op", licenceId: id, deviceId: DEV, op: "approve" }, cookie);
  const t = (await (await lic({ action: "activate", key: made.key, deviceId: DEV, computer: "A" })).json()).token;
  await lic({ action: "admin-op", licenceId: id, op: "revoke" }, cookie);
  assert.equal((await lic({ action: "check", token: t })).status, 403, "revoked licence stops at the next check");
  await lic({ action: "admin-op", licenceId: id, op: "restore" }, cookie);
  assert.equal((await lic({ action: "check", token: t })).status, 200);
  const later = Date.now() + 400 * 86400000;
  assert.equal((await L.verify(t, "1.1.1.1", later)).ok, false, "a year on, without renewal, it is over");
  await lic({ action: "admin-op", licenceId: id, op: "renew", months: 12 }, cookie);
  assert.equal((await L.activate({ key: made.key, deviceId: DEV, computer: "A", ip: "1.1.1.1" }, later)).status, "approved", "renewed: works again");
});

test("a licence token can publish and read the report; none or a bad one cannot", async () => {
  const cookie = await signIn();
  const { token } = await approvedToken(cookie);
  A.useData(null);
  try {
    const h = (t) => ({ "x-license": t, "x-real-ip": `10.5.0.${++ipn % 250}` });
    const report = { generated: "2026-12-20T00:00:00Z", accounts: [{ id: "h", name: "By Licence", role: "Freelancer", synced: true, synced_at: "2026-12-20T00:00:00Z", ledger: [], proposals: [], earnings: [], purchases: [], snapshot: {} }] };
    assert.equal((await UP_POST(req("/api/upwork", report, h(token)))).status, 200);
    assert.equal((await UP_POST(req("/api/upwork", report, h("garbage")))).status, 401);
    const pulled = await UP_GET(new Request(`${ORIGIN}/api/upwork`, { headers: h(token) }));
    assert.equal((await pulled.json()).data.accounts[0].name, "By Licence");
  } finally { A.useData({ accounts: [{ id: "x", name: "Test", role: "Freelancer" }] }); }
});

test("updates are served only to a licensed PC; the GitHub token stays on the server", async () => {
  const cookie = await signIn();
  const { token } = await approvedToken(cookie);
  const seen = [];
  UPD.useGithub(async (url, opt = {}) => {
    seen.push([url, opt.headers && opt.headers.authorization]);
    if (url.endsWith("/releases/latest")) return new Response(JSON.stringify({ assets: [{ name: "latest.yml", id: 1 }, { name: "Hub-Setup.exe", id: 2 }] }), { status: 200 });
    if (url.endsWith("/assets/1")) return new Response(null, { status: 302, headers: { location: "https://blob.example/yml?sig=1" } });
    if (url.endsWith("/assets/2")) return new Response(null, { status: 302, headers: { location: "https://blob.example/exe?sig=2" } });
    return new Response("version: 9.9.9\n", { status: 200 });
  });
  process.env.GH_RELEASES_TOKEN = "ghp_server_only_token";
  const get1 = (f, t) => UPD.GET(new Request(`${ORIGIN}/hub-update/${f}?f=${f}`, { headers: { ...(t ? { "x-license": t } : {}), "x-real-ip": `10.4.0.${++ipn % 250}` } }));
  assert.equal((await get1("latest.yml")).status, 401, "no token, no update");
  assert.equal((await get1("latest.yml", "nope")).status, 401);
  const y = await get1("latest.yml", token);
  assert.equal(y.status, 200);
  assert.equal(await y.text(), "version: 9.9.9\n");
  const x = await get1("Hub-Setup.exe", token);
  assert.equal(x.status, 302);
  assert.equal(x.headers.get("location"), "https://blob.example/exe?sig=2");
  assert.equal((await get1("..%2Fetc", token)).status, 400);
  assert.ok(seen.some(([, a]) => a === "Bearer ghp_server_only_token"), "the server used its own token");
  assert.ok(!seen.some(([u, a]) => u.includes("blob.example") && a), "the signed download link is fetched without credentials");
  delete process.env.GH_RELEASES_TOKEN;
});

test("a GitHub token pasted with a hidden BOM or newline still works", async () => {
  const cookie = await signIn();
  const { token } = await approvedToken(cookie);
  const seen = [];
  UPD.useGithub(async (url, opt = {}) => {
    seen.push(opt.headers && opt.headers.authorization);
    if (url.endsWith("/releases/latest")) return new Response(JSON.stringify({ assets: [{ name: "latest.yml", id: 1 }] }), { status: 200 });
    if (url.endsWith("/assets/1")) return new Response(null, { status: 302, headers: { location: "https://blob.example/y" } });
    return new Response("version: 1.0.0\n", { status: 200 });
  });
  process.env.GH_RELEASES_TOKEN = "﻿github_pat_ABC123\r\n";
  const r = await UPD.GET(new Request(`${ORIGIN}/hub-update/latest.yml?f=latest.yml`, { headers: { "x-license": token, "x-real-ip": "10.3.0.1" } }));
  assert.equal(r.status, 200);
  assert.ok(seen.includes("Bearer github_pat_ABC123"), "header carries the clean token");
  delete process.env.GH_RELEASES_TOKEN;
});

test("open access: a PC registers itself with the app code, its IPs are logged, the owner can disable and re-enable it", async () => {
  process.env.UPWORK_INGEST_KEY = "ingest-test-key-0123456789abcdefghij";
  const dev = "d".repeat(32);
  assert.equal((await lic({ action: "enroll", code: "wrong", deviceId: dev, computer: "PC-1" })).status, 403, "a copy without the right code is refused");
  const r1 = await (await lic({ action: "enroll", code: process.env.UPWORK_INGEST_KEY, deviceId: dev, computer: "PC-1" }, null, "10.9.0.1")).json();
  assert.ok(r1.ok && r1.token, "a new PC is allowed straight away");
  const c = await (await lic({ action: "check", token: r1.token }, null, "10.9.0.2")).json();
  assert.ok(c.ok, "the token renews");

  const cookie = await signIn();
  const list = async () => (await (await lic({ action: "admin-list" }, cookie)).json()).licences;
  let open = (await list()).find((l) => l.id === "open-access");
  const d = open.devices[0];
  assert.deepEqual(d.ips.map((i) => i.ip).sort(), ["10.9.0.1", "10.9.0.2"], "every IP is logged");

  await lic({ action: "admin-op", licenceId: "open-access", deviceId: d.id, op: "deny" }, cookie);
  const off = await lic({ action: "check", token: c.token }, null, "10.9.0.2");
  assert.equal(off.status, 403);
  assert.match((await off.json()).error, /disabled by the owner/);
  const again = await lic({ action: "enroll", code: process.env.UPWORK_INGEST_KEY, deviceId: dev, computer: "PC-1" });
  assert.equal(again.status, 403, "a disabled PC cannot register again");

  await lic({ action: "admin-op", licenceId: "open-access", deviceId: d.id, op: "approve" }, cookie);
  assert.ok((await (await lic({ action: "enroll", code: process.env.UPWORK_INGEST_KEY, deviceId: dev, computer: "PC-1" })).json()).ok, "enabled again");
});
