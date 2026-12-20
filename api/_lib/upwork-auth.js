// Access control for /upwork: passkeys (WebAuthn) and authenticator-app (TOTP) login, enrollment by an emailed code, and the
// report data. Everything is keyed from one server secret (UPWORK_SECRET); nothing works without it.
//
// Blob store (private):
//   upwork/auth.json     -> enrolled authenticators; each TOTP secret is encrypted with UPWORK_SECRET
//   upwork/pending.json  -> the one enrollment in progress (hash of the emailed code, then the new secret)
//   upwork/fails.json    -> failed-login counter that locks logins for a while (stops code guessing)
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { rawStore } from "./store.js";
import { base32, newSecret, otpauthUri, unbase32, verifyTotp } from "./totp.js";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import encryptedData from "./upwork-data.enc.json" with { type: "json" };

export const COOKIE = "up_session";
export const SESSION_HOURS = 12;
export const MAX_DEVICES = 6;
export const CODE_MINUTES = 10;
export const CONFIRM_MINUTES = 15;
export const LOCK = { fails: 8, windowMin: 15 };
export const ENROLL_TO = (process.env.UPWORK_ENROLL_EMAIL || "aakashremesh415@gmail.com").trim();

const AUTH = "upwork/auth.json", PENDING = "upwork/pending.json", FAILS = "upwork/fails.json";

export const configured = () => (process.env.UPWORK_SECRET || "").length >= 24;
const key = (purpose) => createHash("sha256").update(`${process.env.UPWORK_SECRET}:${purpose}`).digest();
const b64u = (b) => Buffer.from(b).toString("base64url");

/** AES-256-GCM with a purpose-specific key. Output: base64url(iv | tag | ciphertext). */
export function sealWith(purpose, obj) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(purpose), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return b64u(Buffer.concat([iv, c.getAuthTag(), data]));
}
export function openWith(purpose, text) {
  try {
    const raw = Buffer.from(String(text), "base64url");
    const d = createDecipheriv("aes-256-gcm", key(purpose), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8"));
  } catch { return null; }
}

let clock = null;
/** Tests control the clock so authenticator time steps can be advanced without waiting. */
export function useClock(fn) { clock = fn; }
const nowMs = () => (clock ? clock() : Date.now());

// ---- report data -------------------------------------------------------------------------------
let dataOverride = null;
/** Tests inject plain report data. */
export function useData(d) { dataOverride = d; }
const DATA = "upwork/data.json";
/** The newest report: what Upwork Hub last published (blob store), else the file bundled with the site. */
export async function loadData() {
  if (dataOverride) return dataOverride;
  try {
    const t = await (await rawStore()).read(DATA);
    const d = t && openWith("upwork-data", JSON.parse(t).data);
    if (d && Array.isArray(d.accounts)) return d;
  } catch { /* fall back to the bundled snapshot */ }
  return openWith("upwork-data", encryptedData.data);
}
/** Stores a report published by Upwork Hub, merged into what is already there (encrypted with the server secret).
 *  Several PCs publish: each account keeps whichever copy was read last, and a balance-only copy never replaces a synced one.
 *  The previous report is kept once as upwork/data.prev.json so a bad publish can be rolled back. */
export async function saveData(report) {
  const store = await rawStore();
  let current = null;
  try { const t = await store.read(DATA); current = t ? { raw: t, data: openWith("upwork-data", JSON.parse(t).data) } : null; } catch { /* nothing usable stored yet */ }
  if (current && current.raw) { try { await store.put(PREV, current.raw); } catch { /* backup is best effort */ } }
  const merged = mergeReports(current && current.data, report);
  await store.put(DATA, JSON.stringify({ v: 1, at: new Date().toISOString(), data: sealWith("upwork-data", merged) }));
  return merged;
}
const PREV = "upwork/data.prev.json";
const nameKey = (n) => String(n || "").trim().toLowerCase().replace(/\s+/g, " ");
const slug = (n) => nameKey(n).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "account";
const stamp = (a) => Date.parse(a.synced_at || (a.snapshot && a.snapshot.as_of) || "") || 0;
/** Per account (matched by name, since each PC numbers its accounts itself): synced beats balance-only, then the newer read wins. */
export function mergeReports(current, incoming) {
  const old = current && Array.isArray(current.accounts) ? current.accounts : [];
  const byName = new Map();
  for (const a of old) byName.set(nameKey(a.name), a);
  const order = old.map((a) => nameKey(a.name));
  for (const b of incoming.accounts) {
    const k = nameKey(b.name), a = byName.get(k);
    if (!a) { byName.set(k, b); order.push(k); continue; }
    const aS = !!a.synced, bS = !!b.synced;
    const incomingWins = bS !== aS ? bS : stamp(b) >= stamp(a);
    byName.set(k, incomingWins ? b : a);
  }
  const accounts = order.map((k) => ({ ...byName.get(k), id: slug(byName.get(k).name) }));
  const days = accounts.flatMap((a) => (a.ledger || []).map((r) => r.day)).sort();
  return { ...incoming, accounts, connects_from: days.length ? days[0] : incoming.connects_from, connects_to: !current || incoming.connects_to > (current.connects_to || "") ? incoming.connects_to : current.connects_to };
}
/** True when the request carries the publishing key (set in Vercel as UPWORK_INGEST_KEY, and in Upwork Hub). */
export function ingestKeyOk(given) {
  const want = process.env.UPWORK_INGEST_KEY || "";
  if (want.length < 24 || typeof given !== "string") return false;
  const a = Buffer.from(createHash("sha256").update(given).digest()), b = Buffer.from(createHash("sha256").update(want).digest());
  return timingSafeEqual(a, b);
}
/** A report must look like one: a few accounts, each with the arrays the page reads. Anything else is refused. */
export function validReport(d) {
  if (!d || typeof d !== "object" || !Array.isArray(d.accounts) || d.accounts.length < 1 || d.accounts.length > 12) return false;
  const arr = (v, max) => Array.isArray(v) && v.length <= max;
  return typeof d.generated === "string" && d.accounts.every((a) => a && typeof a.id === "string" && typeof a.name === "string" &&
    arr(a.ledger, 30000) && arr(a.proposals, 5000) && arr(a.earnings, 200) && arr(a.purchases, 2000) && a.snapshot && typeof a.snapshot === "object");
}

// ---- small json documents in the blob store ----------------------------------------------------
async function readDoc(path, fallback) {
  const s = await rawStore();
  const t = await s.read(path);
  if (!t) return fallback;
  try { return JSON.parse(t); } catch { return fallback; }
}
async function writeDoc(path, doc) { await (await rawStore()).put(path, JSON.stringify(doc)); }
async function dropDoc(path) { await (await rawStore()).remove([path]); }

const readAuth = () => readDoc(AUTH, { v: 1, devices: [] });
export async function listDevices() {
  return (await readAuth()).devices.map((d) => ({ id: d.id, name: d.name, addedAt: d.addedAt, type: d.credentialId ? "passkey" : "authenticator" }));
}

// ---- sessions ----------------------------------------------------------------------------------
const sign = (payload) => b64u(createHmac("sha256", key("session")).update(payload).digest());
export function makeSession(deviceId, now = nowMs()) {
  const payload = b64u(JSON.stringify({ d: deviceId, exp: now + SESSION_HOURS * 3600_000 }));
  return `${payload}.${sign(payload)}`;
}
/** The enrolled device behind a valid session cookie, or null (also null once that device is removed). */
export async function sessionDevice(req, now = nowMs()) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.get("cookie") || "");
  if (!m) return null;
  const [payload, mac] = m[1].split(".");
  if (!payload || !mac) return null;
  const want = Buffer.from(sign(payload)), got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  let p; try { p = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
  if (!p || !(p.exp > now)) return null;
  const dev = (await readAuth()).devices.find((d) => d.id === p.d);
  return dev ? { id: dev.id, name: dev.name, passkey: !!dev.credentialId } : null;
}
export function sessionCookie(token, secure) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}${secure ? "; Secure" : ""}`;
}
export const clearCookie = (secure) => `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;

// ---- login -------------------------------------------------------------------------------------
async function lockState(now) {
  const f = await readDoc(FAILS, { n: 0, since: 0 });
  if (now - f.since > LOCK.windowMin * 60_000) return { n: 0, since: now, locked: false };
  return { ...f, locked: f.n >= LOCK.fails };
}

/** { ok, device? , locked?, none? } — checks a 6-digit code against every enrolled authenticator. */
export async function login(code, now = nowMs()) {
  const st = await lockState(now);
  if (st.locked) return { ok: false, locked: true, retryMin: Math.ceil((st.since + LOCK.windowMin * 60_000 - now) / 60_000) };
  const auth = await readAuth();
  if (!auth.devices.length) return { ok: false, none: true };
  for (const d of auth.devices) {
    const secret = Buffer.from(openWith("upwork-totp", d.secret)?.s || "", "base64");
    if (!secret.length) continue;
    const step = verifyTotp(secret, code, { now, after: d.lastStep ?? -1 });
    if (step !== null) {
      d.lastStep = step; // the same code cannot be used twice
      await writeDoc(AUTH, auth);
      if (st.n) await dropDoc(FAILS);
      return { ok: true, device: { id: d.id, name: d.name } };
    }
  }
  await writeDoc(FAILS, { n: st.n + 1, since: st.since || now });
  return { ok: false };
}

// ---- enrollment: emailed code -> QR / secret -> first code from the app ------------------------
const codeHash = (code) => createHmac("sha256", key("enroll")).update(String(code)).digest("hex");

// ---- limits on asking for a setup code (each one sends an email to the owner) ----
// At most ENROLL_IP.max emails per IP address per rolling ENROLL_IP.hours, and ENROLL_DAY_MAX in total per day.
// Kept in the blob store (hashed IP), so it holds across servers and restarts, not just in one instance's memory.
export const ENROLL_IP = { max: Number(process.env.UPWORK_ENROLL_PER_IP) || 2, hours: 24 };
export const ENROLL_DAY_MAX = 6;
const ipKey = (ip) => `upwork/enroll-ip/${createHash("sha256").update(`${ip}|${process.env.UPWORK_SECRET}`).digest("hex").slice(0, 32)}.json`;
const ENROLL_ALL = "upwork/enroll-all.json";
const recent = (doc, now, ms) => (doc.t || []).filter((t) => now - t < ms);

/** Read-only check: may this IP ask for another setup code right now? */
export async function enrollAllowed(ip, now = nowMs()) {
  const mine = recent(await readDoc(ipKey(ip), { t: [] }), now, ENROLL_IP.hours * 3600_000);
  if (mine.length >= ENROLL_IP.max) return { ok: false, why: "ip", retryHours: Math.ceil((mine[0] + ENROLL_IP.hours * 3600_000 - now) / 3600_000) };
  const all = recent(await readDoc(ENROLL_ALL, { t: [] }), now, 24 * 3600_000);
  if (all.length >= ENROLL_DAY_MAX) return { ok: false, why: "day" };
  return { ok: true };
}
/** Counts one sent code against the IP and the daily total. */
export async function enrollCount(ip, now = nowMs()) {
  const mine = recent(await readDoc(ipKey(ip), { t: [] }), now, ENROLL_IP.hours * 3600_000);
  const all = recent(await readDoc(ENROLL_ALL, { t: [] }), now, 24 * 3600_000);
  await writeDoc(ipKey(ip), { t: [...mine, now] });
  await writeDoc(ENROLL_ALL, { t: [...all, now] });
}

/** Starts enrollment: returns the code to email (never sent to the browser) or an error. */
export async function enrollStart(name, now = nowMs()) {
  const auth = await readAuth();
  if (auth.devices.length >= MAX_DEVICES) return { error: "full" };
  const p = await readDoc(PENDING, null);
  if (p && now - p.sentAt < 60_000) return { error: "wait" };
  const code = String(randomInt(0, 1e8)).padStart(8, "0");
  await writeDoc(PENDING, { phase: "code", name, hash: codeHash(code), sentAt: now, exp: now + CODE_MINUTES * 60_000, attempts: 0 });
  return { code, name };
}

/** Checks the emailed code. On success the person may add a passkey or an authenticator app (within 15 minutes). */
export async function enrollVerify(code, now = nowMs()) {
  const p = await readDoc(PENDING, null);
  if (!p || p.phase !== "code" || now > p.exp) return { ok: false, expired: true };
  if (p.attempts >= 5) return { ok: false, expired: true };
  const a = Buffer.from(codeHash(String(code || "").replace(/\s/g, ""))), b = Buffer.from(p.hash);
  if (!(a.length === b.length && timingSafeEqual(a, b))) {
    p.attempts += 1;
    if (p.attempts >= 5) await dropDoc(PENDING); else await writeDoc(PENDING, p);
    return { ok: false };
  }
  await writeDoc(PENDING, { phase: "verified", name: p.name, exp: now + CONFIRM_MINUTES * 60_000, attempts: 0 });
  return { ok: true, name: p.name };
}

/** Authenticator app: creates the secret and returns it once for the QR code. */
export async function enrollTotp(now = nowMs()) {
  const p = await readDoc(PENDING, null);
  if (!p || p.phase !== "verified" || now > p.exp) return { ok: false, expired: true };
  const secret = newSecret();
  await writeDoc(PENDING, { phase: "confirm", name: p.name, secret: sealWith("upwork-totp", { s: secret.toString("base64") }), exp: now + CONFIRM_MINUTES * 60_000, attempts: 0 });
  return { ok: true, name: p.name, secret: base32(secret), uri: otpauthUri(secret, p.name) };
}

/** The first code from the new authenticator app activates it. */
export async function enrollConfirm(code, now = nowMs()) {
  const p = await readDoc(PENDING, null);
  if (!p || p.phase !== "confirm" || now > p.exp) return { ok: false, expired: true };
  if (p.attempts >= 8) { await dropDoc(PENDING); return { ok: false, expired: true }; }
  const secret = Buffer.from(openWith("upwork-totp", p.secret)?.s || "", "base64");
  const step = verifyTotp(secret, code, { now });
  if (step === null) { p.attempts += 1; await writeDoc(PENDING, p); return { ok: false }; }
  const auth = await readAuth();
  if (auth.devices.length >= MAX_DEVICES) return { ok: false, error: "full" };
  const device = { id: randomBytes(6).toString("hex"), name: p.name, secret: p.secret, addedAt: new Date(now).toISOString(), lastStep: step };
  auth.devices.push(device);
  await writeDoc(AUTH, auth);
  await dropDoc(PENDING);
  return { ok: true, device: { id: device.id, name: device.name } };
}

// ---- passkeys (WebAuthn) ------------------------------------------------------------------------
// The browser makes the key pair; only the public key is stored here. Sign-in proves possession of the private key
// with the person's fingerprint / face / device PIN (user verification is required), so there is nothing to type or phish.
const rp = () => ({
  id: process.env.UPWORK_RP_ID || "aakashremesh.com",
  name: "Aakash Remesh",
  origins: (process.env.UPWORK_ORIGINS || "https://www.aakashremesh.com,https://aakashremesh.com").split(",").map((x) => x.trim()).filter(Boolean),
});
const CHALLENGES = "upwork/challenges.json";
const passkeysOf = (auth) => auth.devices.filter((d) => d.credentialId);

/** After the emailed code: the options the browser needs to create a passkey. */
export async function passkeyRegisterOptions(now = nowMs()) {
  const p = await readDoc(PENDING, null);
  if (!p || (p.phase !== "verified" && p.phase !== "passkey") || now > p.exp) return { ok: false, expired: true };
  const r = rp(), auth = await readAuth();
  const options = await generateRegistrationOptions({
    rpName: r.name, rpID: r.id, userName: p.name, userDisplayName: p.name, attestationType: "none", timeout: 120_000,
    excludeCredentials: passkeysOf(auth).map((d) => ({ id: d.credentialId, transports: d.transports })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  await writeDoc(PENDING, { phase: "passkey", name: p.name, challenge: options.challenge, exp: now + CONFIRM_MINUTES * 60_000, attempts: p.attempts || 0 });
  return { ok: true, name: p.name, options };
}

/** The browser's answer: verified against the challenge, this site's origin and user verification, then stored. */
export async function passkeyRegisterFinish(response, now = nowMs()) {
  const p = await readDoc(PENDING, null);
  if (!p || p.phase !== "passkey" || now > p.exp) return { ok: false, expired: true };
  if ((p.attempts || 0) >= 5) { await dropDoc(PENDING); return { ok: false, expired: true }; }
  const r = rp();
  let v = null;
  try { v = await verifyRegistrationResponse({ response, expectedChallenge: p.challenge, expectedOrigin: r.origins, expectedRPID: r.id, requireUserVerification: true }); } catch { v = null; }
  if (!v || !v.verified) { p.attempts = (p.attempts || 0) + 1; await writeDoc(PENDING, p); return { ok: false }; }
  const auth = await readAuth();
  if (auth.devices.length >= MAX_DEVICES) return { ok: false, error: "full" };
  const c = v.registrationInfo.credential;
  if (auth.devices.some((d) => d.credentialId === c.id)) return { ok: false, error: "exists" };
  const device = { id: randomBytes(6).toString("hex"), name: p.name, credentialId: c.id, publicKey: b64u(c.publicKey), counter: c.counter || 0, transports: c.transports || [], addedAt: new Date(now).toISOString() };
  auth.devices.push(device);
  await writeDoc(AUTH, auth);
  await dropDoc(PENDING);
  return { ok: true, device: { id: device.id, name: device.name } };
}

/** Sign in: a fresh challenge for the enrolled passkeys (kept 5 minutes, usable once). */
export async function passkeyLoginOptions(now = nowMs()) {
  const st = await lockState(now);
  if (st.locked) return { ok: false, locked: true, retryMin: Math.ceil((st.since + LOCK.windowMin * 60_000 - now) / 60_000) };
  const auth = await readAuth(), keys = passkeysOf(auth);
  if (!keys.length) return { ok: false, none: auth.devices.length ? "passkey" : "all" };
  const options = await generateAuthenticationOptions({ rpID: rp().id, userVerification: "required", timeout: 120_000, allowCredentials: keys.map((d) => ({ id: d.credentialId, transports: d.transports })) });
  const doc = await readDoc(CHALLENGES, { list: [] });
  const list = doc.list.filter((c) => c.exp > now).slice(-19);
  const id = randomBytes(12).toString("hex");
  list.push({ id, challenge: options.challenge, exp: now + 5 * 60_000 });
  await writeDoc(CHALLENGES, { list });
  return { ok: true, options, challengeId: id };
}

export async function passkeyLoginFinish(challengeId, response, now = nowMs()) {
  const st = await lockState(now);
  if (st.locked) return { ok: false, locked: true, retryMin: Math.ceil((st.since + LOCK.windowMin * 60_000 - now) / 60_000) };
  const doc = await readDoc(CHALLENGES, { list: [] });
  const ch = doc.list.find((c) => c.id === challengeId && c.exp > now);
  await writeDoc(CHALLENGES, { list: doc.list.filter((c) => c.id !== challengeId && c.exp > now) }); // a challenge works once
  const fail = async () => { await writeDoc(FAILS, { n: st.n + 1, since: st.since || now }); return { ok: false }; };
  if (!ch) return { ok: false, expired: true };
  const auth = await readAuth();
  const d = passkeysOf(auth).find((x) => x.credentialId === (response && response.id));
  if (!d) return fail();
  const r = rp();
  let v = null;
  try {
    v = await verifyAuthenticationResponse({
      response, expectedChallenge: ch.challenge, expectedOrigin: r.origins, expectedRPID: r.id, requireUserVerification: true,
      credential: { id: d.credentialId, publicKey: new Uint8Array(Buffer.from(d.publicKey, "base64url")), counter: d.counter || 0, transports: d.transports },
    });
  } catch { v = null; }
  if (!v || !v.verified) return fail();
  d.counter = v.authenticationInfo.newCounter;
  await writeDoc(AUTH, auth);
  if (st.n) await dropDoc(FAILS);
  return { ok: true, device: { id: d.id, name: d.name } };
}

export async function removeDevice(id) {
  const auth = await readAuth();
  const next = auth.devices.filter((d) => d.id !== id);
  if (next.length === auth.devices.length) return false;
  auth.devices = next;
  await writeDoc(AUTH, auth);
  return true;
}
