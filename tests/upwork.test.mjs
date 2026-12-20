// /upwork authenticator login: TOTP math, emailed enrollment code, sessions, replay and lockout.
// Run: npm test
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.SMTP_HOST = "127.0.0.1";
process.env.MAIL_FROM = "Aakash Remesh <hello@aakashremesh.com>";
process.env.OWNER_EMAIL = "owner@example.com";
process.env.BOOKING_SECRET = "test-secret-0123456789abcdef";
process.env.UPWORK_SECRET = "upwork-test-secret-0123456789abcdef";

const totp = await import("../api/_lib/totp.js");
const { softAuthenticator } = await import("./helpers/softauth.mjs");
const store = await import("../api/_lib/store.js");
const mail = await import("../api/_lib/mail.js");
const A = await import("../api/_lib/upwork-auth.js");
const { GET, POST } = await import("../api/upwork.js");

A.useData({ accounts: [{ id: "x", name: "Test", role: "Freelancer" }] });
let sent, mem, ipn = 0;
mail.useTransport({ async sendMail(m) { sent.push(m); return { messageId: "x" }; } });
beforeEach(() => { sent = []; mem = store.memoryStore(); store.useStore(mem); });

const post = (body, cookie, ip) => POST(new Request("https://www.aakashremesh.com/api/upwork", {
  method: "POST",
  headers: { "content-type": "application/json", origin: "https://www.aakashremesh.com", "x-real-ip": ip || `10.7.0.${++ipn % 250}`, ...(cookie ? { cookie } : {}) },
  body: JSON.stringify(body),
}));
const get = (cookie) => GET(new Request("https://www.aakashremesh.com/api/upwork", { headers: cookie ? { cookie } : {} }));
const cookieOf = (res) => (res.headers.get("set-cookie") || "").split(";")[0];
const emailedCode = () => /Code: (\d{4}) (\d{4})/.exec(sent.at(-1).text).slice(1).join("");

// Enrolls one authenticator the way a person would; returns its secret and the session cookie.
async function enroll(name = "Aakash") {
  assert.equal((await post({ action: "enroll-start", name })).status, 200);
  const v = await (await post({ action: "enroll-verify", code: emailedCode() })).json();
  assert.ok(v.ok && v.name === name && !v.secret, "the emailed code alone gives no secret");
  const t = await (await post({ action: "enroll-totp" })).json();
  assert.ok(t.ok && t.secret && t.uri.startsWith("otpauth://totp/"));
  const secret = totp.unbase32(t.secret);
  const res = await post({ action: "enroll-confirm", code: totp.hotp(secret, totp.stepOf()) });
  assert.equal(res.status, 200);
  return { secret, cookie: cookieOf(res) };
}

test("TOTP matches the RFC 6238 test vector and base32 round-trips", () => {
  const secret = Buffer.from("12345678901234567890");
  assert.equal(totp.hotp(secret, Math.floor(59 / 30), 8), "94287082");
  assert.equal(totp.hotp(secret, Math.floor(1111111109 / 30), 8), "07081804");
  assert.equal(totp.base32(secret), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.deepEqual(totp.unbase32("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"), secret);
  assert.equal(totp.verifyTotp(secret, "287082", { now: 59_000 }), 1);
  assert.equal(totp.verifyTotp(secret, "287082", { now: 59_000, after: 1 }), null, "used step is refused");
  assert.equal(totp.verifyTotp(secret, "287082", { now: 59_000 + 5 * 30_000 }), null, "far-future code is refused");
});

test("nothing is readable without a session", async () => {
  assert.equal((await get()).status, 401);
  assert.equal((await get("up_session=forged.value")).status, 401);
});

test("enrollment emails the code to the owner's Gmail, then a QR key, then the app's first code", async () => {
  assert.equal((await post({ action: "enroll-start", name: "Shreeya" })).status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to.address, "aakashremesh415@gmail.com");
  assert.match(sent[0].text, /Shreeya/);
  assert.match(emailedCode(), /^\d{8}$/);
  mem._map.delete("upwork/pending.json"); // clear the one-minute cooldown for the next enrollment
  const { cookie } = await enroll("Aakash");
  const r = await get(cookie);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.data.accounts[0].name, "Test");
  assert.deepEqual(j.devices.map((d) => d.name), ["Aakash"]);
});

test("a wrong emailed code is refused and five misses burn it", async () => {
  await post({ action: "enroll-start", name: "Aakash" });
  const good = emailedCode();
  for (let i = 0; i < 5; i++) assert.equal((await post({ action: "enroll-verify", code: "00000000" })).status, 401);
  assert.equal((await post({ action: "enroll-verify", code: good })).status, 410, "burned after five misses");
});

test("the emailed code expires and a second request is rate-limited", async () => {
  await post({ action: "enroll-start", name: "Aakash" });
  assert.equal((await post({ action: "enroll-start", name: "Aakash" })).status, 429);
  const r = await A.enrollVerify(emailedCode(), Date.now() + 11 * 60_000);
  assert.equal(r.expired, true);
});

test("the first code from the app must be right to activate", async () => {
  await post({ action: "enroll-start", name: "Aakash" });
  await post({ action: "enroll-verify", code: emailedCode() });
  await post({ action: "enroll-totp" });
  assert.equal((await post({ action: "enroll-confirm", code: "000000" })).status, 401);
  assert.deepEqual(await A.listDevices(), []);
});

test("login works for any enrolled authenticator, once per code, and sets a session", async () => {
  const a = await enroll("Aakash");
  mem._map.delete("upwork/pending.json");
  // second authenticator (Shreeya) enrolled a minute later
  await post({ action: "enroll-start", name: "Shreeya" }).then(() => {});
  const p = JSON.parse(mem._map.get("upwork/pending.json")); p.sentAt -= 120_000; mem._map.set("upwork/pending.json", JSON.stringify(p));
  assert.equal((await post({ action: "enroll-start", name: "Shreeya" })).status, 200);
  await post({ action: "enroll-verify", code: emailedCode() });
  const v = await (await post({ action: "enroll-totp" })).json();
  const s2 = totp.unbase32(v.secret);
  // confirming consumed step N; next step is a fresh code
  const step = totp.stepOf() + 1;
  const ok2 = await A.enrollConfirm(totp.hotp(s2, step), Date.now() + 30_000);
  assert.equal(ok2.ok, true);
  assert.equal((await A.listDevices()).length, 2);

  const later = Date.now() + 90_000;
  const code = totp.hotp(a.secret, totp.stepOf(later));
  const r = await A.login(code, later);
  assert.equal(r.ok, true);
  assert.equal((await A.login(code, later)).ok, false, "same code cannot be used twice");
  const r2 = await A.login(totp.hotp(s2, totp.stepOf(later + 60_000)), later + 60_000);
  assert.equal(r2.ok, true, "the second authenticator works too");
  assert.equal(r2.device.name, "Shreeya");
});

test("eight wrong codes lock logins for a while, even with the right code", async () => {
  const a = await enroll();
  for (let i = 0; i < 8; i++) assert.equal((await post({ action: "login", code: "000000" })).status, 401);
  const res = await post({ action: "login", code: totp.hotp(a.secret, totp.stepOf() + 1) });
  assert.equal(res.status, 429);
});

test("login with no authenticator enrolled says setup is needed", async () => {
  const r = await post({ action: "login", code: "123456" });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).needsSetup, true);
});

test("removing an authenticator ends its sessions", async () => {
  const a = await enroll("Aakash");
  assert.equal((await get(a.cookie)).status, 200);
  const id = (await A.listDevices())[0].id;
  assert.equal((await post({ action: "remove", id })).status, 401, "needs a session");
  const res = await post({ action: "remove", id }, a.cookie);
  assert.equal(res.status, 200);
  assert.equal((await get(a.cookie)).status, 401);
});

test("a tampered or expired session cookie is refused", async () => {
  const a = await enroll();
  const [payload, mac] = a.cookie.split("=")[1].split(".");
  assert.equal((await get(`up_session=${payload}.${mac.slice(0, -2)}xx`)).status, 401);
  const old = A.makeSession("nope", Date.now() - 13 * 3600_000);
  assert.equal((await get(`up_session=${old}`)).status, 401);
});

test("secrets never appear in storage in the clear, and cross-site posts are refused", async () => {
  const a = await enroll();
  const stored = mem._map.get("upwork/auth.json");
  assert.ok(!stored.includes(totp.base32(a.secret)) && !stored.includes(a.secret.toString("base64")));
  const r = await POST(new Request("https://www.aakashremesh.com/api/upwork", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: "{}" }));
  assert.equal(r.status, 403);
});

// ---- Upwork Hub publishes a fresh report ----
process.env.UPWORK_INGEST_KEY = "ingest-key-0123456789abcdef0123";
const report = (name = "Hub Account") => ({
  generated: "2026-12-17T08:00:00Z",
  accounts: [{ id: "h1", name, role: "Freelancer", synced: true, synced_at: "2026-12-17T08:00:00Z", ledger: [], proposals: [], earnings: [], purchases: [], snapshot: {} }],
});
const publish = (body, key = process.env.UPWORK_INGEST_KEY) => POST(new Request("https://www.aakashremesh.com/api/upwork", {
  method: "POST", headers: { "content-type": "application/json", "x-ingest-key": key, "x-real-ip": `10.8.0.${++ipn % 250}` }, body: typeof body === "string" ? body : JSON.stringify(body),
}));

test("Hub can publish a report with the key; the page then serves the newest one", async () => {
  const a = await enroll("Aakash");
  A.useData(null); // use the stored report, not the test override
  try {
    assert.equal((await publish(report("Published By Hub"))).status, 200);
    const j = await (await get(a.cookie)).json();
    assert.equal(j.data.accounts[0].name, "Published By Hub");
    assert.ok(!mem._map.get("upwork/data.json").includes("Published By Hub"), "stored encrypted");
  } finally { A.useData({ accounts: [{ id: "x", name: "Test", role: "Freelancer" }] }); }
});

test("publishing is refused without the right key, for a wrong shape, or when too large", async () => {
  assert.equal((await publish(report(), "wrong-key-0123456789abcdef01234")).status, 401);
  assert.equal((await publish({ accounts: "no" })).status, 400);
  assert.equal((await publish("not json")).status, 400);
  assert.equal((await publish({ ...report(), pad: "x".repeat(4_100_000) })).status, 413);
  assert.equal(mem._map.has("upwork/data.json"), false, "nothing stored");
});

// ---- limits on asking for a setup code ----
const startFrom = (ip, name = "Aakash") => post({ action: "enroll-start", name }, undefined, ip);
const clearPending = () => mem._map.delete("upwork/pending.json"); // skip the one-minute cooldown between codes

test("a setup code can be requested only twice from one IP, then it is refused", async () => {
  assert.equal((await startFrom("203.0.113.7")).status, 200); clearPending();
  assert.equal((await startFrom("203.0.113.7", "Shreeya")).status, 200); clearPending();
  const third = await startFrom("203.0.113.7");
  assert.equal(third.status, 429);
  assert.match((await third.json()).error, /only be requested 2 times from one network/);
  assert.equal(sent.length, 2, "no third email was sent");
  assert.equal((await startFrom("203.0.113.8")).status, 200, "another IP is not affected");
});

test("the IP limit lifts after 24 hours, and stored IPs are hashed", async () => {
  await startFrom("203.0.113.9"); clearPending(); await startFrom("203.0.113.9"); clearPending();
  assert.equal((await startFrom("203.0.113.9")).status, 429);
  assert.equal((await A.enrollAllowed("203.0.113.9", Date.now() + 25 * 3600_000)).ok, true);
  assert.ok(![...mem._map.keys()].some((k) => k.includes("203.0.113.9")), "the IP itself is never stored");
});

test("at most 6 setup codes a day in total, whatever the IPs", async () => {
  for (let i = 1; i <= 6; i++) { assert.equal((await startFrom(`198.51.100.${i}`)).status, 200); clearPending(); }
  const r = await startFrom("198.51.100.99");
  assert.equal(r.status, 429);
  assert.match((await r.json()).error, /requested today/);
});

// ---- passkeys ----
const ORIGIN = "https://www.aakashremesh.com", RPID = "aakashremesh.com";
async function addPasskey(dev, name = "Aakash") {
  await post({ action: "enroll-start", name });
  assert.equal((await post({ action: "enroll-verify", code: emailedCode() })).status, 200);
  const o = await (await post({ action: "enroll-passkey-options" })).json();
  assert.ok(o.ok && o.options.challenge && o.options.rp.id === RPID && o.options.authenticatorSelection.userVerification === "required");
  const res = await post({ action: "enroll-passkey-finish", response: dev.register(o.options) });
  return { res, cookie: cookieOf(res) };
}
const signIn = async (dev, o) => {
  const opt = await (await post({ action: "login-passkey-options" })).json();
  if (!opt.ok) return { opt };
  const res = await post({ action: "login-passkey-finish", challengeId: opt.challengeId, response: dev.authenticate(opt.options, o) });
  return { opt, res };
};

test("passkey: the emailed code lets a passkey be added, and it signs in", async () => {
  const dev = softAuthenticator(RPID, ORIGIN);
  const a = await addPasskey(dev);
  assert.equal(a.res.status, 200);
  assert.equal((await get(a.cookie)).status, 200);
  const j = await (await get(a.cookie)).json();
  assert.deepEqual(j.devices.map((d) => [d.name, d.type]), [["Aakash", "passkey"]]);
  const r = await signIn(dev);
  assert.equal(r.res.status, 200);
  assert.equal((await get(cookieOf(r.res))).status, 200);
  assert.ok(!mem._map.get("upwork/auth.json").includes("privateKey"));
});

test("passkey: a stolen response cannot be replayed, and other sites or keys are refused", async () => {
  const dev = softAuthenticator(RPID, ORIGIN);
  await addPasskey(dev);
  const opt = await (await post({ action: "login-passkey-options" })).json();
  const good = dev.authenticate(opt.options);
  assert.equal((await post({ action: "login-passkey-finish", challengeId: opt.challengeId, response: good })).status, 200);
  assert.equal((await post({ action: "login-passkey-finish", challengeId: opt.challengeId, response: good })).status, 410, "a challenge works once");
  assert.equal((await signIn(dev, "https://evil.example")).res.status, 401, "wrong origin");
  const stranger = softAuthenticator(RPID, ORIGIN);
  assert.equal((await signIn(stranger)).res.status, 401, "a passkey that was never added");
});

test("passkey: the emailed code is required, and a wrong site is refused when adding", async () => {
  const dev = softAuthenticator(RPID, ORIGIN);
  assert.equal((await post({ action: "enroll-passkey-options" })).status, 410, "no code, no passkey");
  await post({ action: "enroll-start", name: "Aakash" });
  assert.equal((await post({ action: "enroll-passkey-options" })).status, 410, "code not entered yet");
  await post({ action: "enroll-verify", code: emailedCode() });
  const o = await (await post({ action: "enroll-passkey-options" })).json();
  const bad = await post({ action: "enroll-passkey-finish", response: dev.register(o.options, "https://evil.example") });
  assert.equal(bad.status, 401);
  assert.deepEqual(await A.listDevices(), []);
  assert.equal((await post({ action: "enroll-passkey-finish", response: dev.register(o.options) })).status, 200);
});

test("passkey and authenticator app can both be enrolled; each signs in", async () => {
  const dev = softAuthenticator(RPID, ORIGIN);
  const app = await enroll("Shreeya");
  mem._map.delete("upwork/pending.json");
  await addPasskey(dev, "Aakash");
  assert.deepEqual((await A.listDevices()).map((d) => d.type).sort(), ["authenticator", "passkey"]);
  assert.equal((await signIn(dev)).res.status, 200);
  const later = Date.now() + 90_000;
  assert.equal((await A.login(totp.hotp(app.secret, totp.stepOf(later)), later)).ok, true);
});

test("passkey sign-in with no passkey enrolled says so; failed passkeys count toward the lockout", async () => {
  const none = await post({ action: "login-passkey-options" });
  assert.equal(none.status, 401);
  assert.equal((await none.json()).needsSetup, true);
  const dev = softAuthenticator(RPID, ORIGIN);
  await addPasskey(dev);
  const stranger = softAuthenticator(RPID, ORIGIN);
  for (let i = 0; i < 8; i++) assert.equal((await signIn(stranger)).res.status, 401);
  assert.equal((await post({ action: "login-passkey-options" })).status, 429);
});

// ---- two PCs publish: the report is merged per account, never replaced ----
const acct = (name, id, synced, at, extra = {}) => ({ id, name, role: "Freelancer", synced, synced_at: at, ledger: [], proposals: [], earnings: [], purchases: [], snapshot: { as_of: at }, ...extra });
const rep = (accounts, gen = "2026-12-20T10:00:00Z") => ({ generated: gen, connects_from: "2026-10-28", connects_to: "2026-12-20", accounts });
const pull = (key = process.env.UPWORK_INGEST_KEY) => GET(new Request("https://www.aakashremesh.com/api/upwork", { headers: { "x-ingest-key": key, "x-real-ip": `10.9.0.${++ipn % 250}` } }));

test("a second PC's balance-only copy never replaces an account the first PC synced", async () => {
  mem._map.delete("upwork/data.json"); A.useData(null);
  try {
    const earn = [{ key: "2026-12", from: "2026-12-01", to: "2026-12-31", billed: 100 }];
    assert.equal((await publish(rep([acct("Aakash Remesh", "a1", true, "2026-12-20T08:00:00Z", { earnings: earn }), acct("Shreeya", "a2", false, "2026-12-20T07:00:00Z")]))).status, 200);
    // Shreeya's PC: knows only her account as synced, others are balances only (and numbers them differently)
    assert.equal((await publish(rep([acct("aakash  remesh", "z9", false, "2026-12-20T09:30:00Z"), acct("Shreeya", "z1", true, "2026-12-20T09:00:00Z", { earnings: earn })]))).status, 200);
    const d = (await (await pull()).json()).data;
    assert.equal(d.accounts.length, 2, "same account is not duplicated");
    const a = d.accounts.find((x) => x.name === "Aakash Remesh"), s = d.accounts.find((x) => x.name === "Shreeya");
    assert.equal(a.synced, true); assert.equal(a.earnings.length, 1, "Aakash's synced data survived");
    assert.equal(s.synced, true, "Shreeya's fresh read replaced the balance-only copy");
    assert.deepEqual(d.accounts.map((x) => x.id), ["aakash-remesh", "shreeya"], "ids are the same on every PC");
  } finally { A.useData({ accounts: [{ id: "x", name: "Test", role: "Freelancer" }] }); }
});

test("when both PCs synced the same account, the newer read wins, in either order", async () => {
  mem._map.delete("upwork/data.json"); A.useData(null);
  try {
    const mk = (at, n) => acct("Sanskar", "s", true, at, { proposals: Array.from({ length: n }, (_, i) => ({ id: i })) });
    await publish(rep([mk("2026-12-20T10:00:00Z", 5)]));
    await publish(rep([mk("2026-12-20T06:00:00Z", 2)]));   // older read arrives later (laptop was offline)
    assert.equal((await (await pull()).json()).data.accounts[0].proposals.length, 5);
    await publish(rep([mk("2026-12-20T11:00:00Z", 7)]));
    assert.equal((await (await pull()).json()).data.accounts[0].proposals.length, 7);
    assert.ok(mem._map.has("upwork/data.prev.json"), "the previous report is kept for rollback");
  } finally { A.useData({ accounts: [{ id: "x", name: "Test", role: "Freelancer" }] }); }
});

test("reading the merged report needs the publishing key", async () => {
  assert.equal((await pull("wrong-key-0123456789abcdef01234")).status, 401);
  assert.equal((await get()).status, 401, "still needs a session without the key header");
});
