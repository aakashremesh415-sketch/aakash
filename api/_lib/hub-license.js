// Upwork Hub licences: a licence key per person, each PC (device) that uses it is approved by hand.
//   key (shown once)  ->  stored only as a SHA-256 hash
//   device            ->  pending until the owner approves it; every IP it connects from is logged
//   token             ->  what an approved device holds: sealed with the server secret, valid for up to TOKEN_DAYS,
//                         renewed on every check; stops being renewed when the licence expires or is revoked
// Everything is one encrypted document in the blob store (hub/licences.json): it holds names, emails and IPs.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { rawStore } from "./store.js";
import { ingestKeyOk, openWith, sealWith } from "./upwork-auth.js";

const PATH = "hub/licences.json";
const DAY = 86_400_000;
export const TOKEN_DAYS = 14;
export const MAX_IPS = 15;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const normKey = (k) => String(k || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const hashKey = (k) => createHash("sha256").update(normKey(k)).digest("hex");
export const DEVICE_RE = /^[a-f0-9-]{16,64}$/;

async function load() {
  const t = await (await rawStore()).read(PATH);
  if (!t) return { v: 1, licences: [] };
  try { const d = openWith("hub-licences", JSON.parse(t).data); if (d && Array.isArray(d.licences)) return d; } catch { /* unreadable: start empty rather than lock everyone out of the admin page */ }
  return { v: 1, licences: [] };
}
async function save(doc) { await (await rawStore()).put(PATH, JSON.stringify({ v: 1, data: sealWith("hub-licences", doc) })); }

function newKey() {
  const b = randomBytes(16);
  const chars = Array.from(b, (x) => ALPHABET[x % ALPHABET.length]).join("");
  return `UH-${chars.match(/.{4}/g).join("-")}`;
}

/** Notes where a device connected from: first/last time and how often, newest first, capped. */
function trackIp(dev, ip, now) {
  const i = dev.ips.find((x) => x.ip === ip);
  if (i) { i.last = now; i.n++; } else dev.ips.unshift({ ip, first: now, last: now, n: 1 });
  dev.ips.sort((a, b) => b.last - a.last);
  dev.ips.length = Math.min(dev.ips.length, MAX_IPS);
  dev.lastSeen = now; dev.lastIp = ip;
}
const usable = (lic, now) => lic && !lic.revoked && lic.expiresAt > now;
const issue = (lic, dev, now) => {
  const validUntil = Math.min(lic.expiresAt, now + TOKEN_DAYS * DAY);
  return { token: sealWith("hub-token", { l: lic.id, d: dev.id, exp: validUntil }), validUntil };
};
const view = (lic) => ({ id: lic.id, name: lic.name, email: lic.email, hint: lic.hint, createdAt: lic.createdAt, expiresAt: lic.expiresAt,
  revoked: !!lic.revoked, maxDevices: lic.maxDevices, devices: lic.devices.map((d) => ({ id: d.id, computer: d.computer, status: d.status, firstSeen: d.firstSeen, lastSeen: d.lastSeen, lastIp: d.lastIp, ips: d.ips })) });

// ---- owner side ----
export async function listLicences() { return (await load()).licences.map(view); }
export async function createLicence({ name, email = "", months = 12, maxDevices = 2 }, now = Date.now()) {
  const doc = await load();
  const key = newKey();
  const lic = { id: randomUUID(), name: String(name).slice(0, 60), email: String(email).slice(0, 120), keyHash: hashKey(key), hint: key.slice(-4), createdAt: now,
    expiresAt: now + Math.max(1, Math.min(60, months)) * 30.4375 * DAY, revoked: false, maxDevices: Math.max(1, Math.min(10, maxDevices)), devices: [] };
  doc.licences.push(lic);
  await save(doc);
  return { licence: view(lic), key };
}
/** op: approve | deny | remove (a device) · renew | revoke | restore | delete (a licence). */
export async function adminOp({ licenceId, deviceId, op, months = 12 }, now = Date.now()) {
  const doc = await load();
  const lic = doc.licences.find((l) => l.id === licenceId);
  if (!lic) return { ok: false, error: "Licence not found." };
  if (["approve", "deny", "remove"].includes(op)) {
    const dev = lic.devices.find((d) => d.id === deviceId);
    if (!dev) return { ok: false, error: "Device not found." };
    if (op === "remove") lic.devices = lic.devices.filter((d) => d !== dev); else { dev.status = op === "approve" ? "approved" : "denied"; dev.decidedAt = now; }
  } else if (op === "renew") lic.expiresAt = Math.max(lic.expiresAt, now) + Math.max(1, Math.min(60, months)) * 30.4375 * DAY;
  else if (op === "revoke") lic.revoked = true;
  else if (op === "restore") lic.revoked = false;
  else if (op === "delete") doc.licences = doc.licences.filter((l) => l !== lic);
  else return { ok: false, error: "Unknown action." };
  await save(doc);
  return { ok: true };
}

// ---- open access (no keys): every PC that has the app enrols itself, is logged by IP, and can be disabled by the owner ----
export const OPEN_ID = "open-access";
const FAR = 4102444800000; // 1 Jan 2100
function openLicence(doc, now) {
  let lic = doc.licences.find((l) => l.id === OPEN_ID);
  if (!lic) { lic = { id: OPEN_ID, name: "Upwork Hub PCs", email: "", keyHash: "", hint: "open", createdAt: now, expiresAt: FAR, revoked: false, maxDevices: 200, devices: [] }; doc.licences.unshift(lic); }
  return lic;
}
/** A PC starts the app: it joins automatically (approved) unless the owner has disabled it. The IP is logged. */
export async function enroll({ code, deviceId, computer, ip }, now = Date.now()) {
  if (!ingestKeyOk(code)) return { ok: false, error: "This copy of Upwork Hub is not recognised. Install the current version from Aakash." };
  if (!DEVICE_RE.test(String(deviceId || ""))) return { ok: false, error: "Bad device id." };
  const doc = await load();
  const lic = openLicence(doc, now);
  let dev = lic.devices.find((d) => d.id === deviceId);
  if (!dev) {
    if (lic.devices.length >= lic.maxDevices) return { ok: false, error: "Too many PCs are registered. Ask Aakash." };
    dev = { id: deviceId, computer: String(computer || "").slice(0, 60), status: "approved", firstSeen: now, lastSeen: now, ips: [] };
    lic.devices.push(dev);
  }
  trackIp(dev, ip, now);
  await save(doc);
  if (dev.status === "denied") return { ok: false, error: "This app has been disabled by the owner." };
  return { ok: true, status: "approved", name: "", expiresAt: lic.expiresAt, ...issue(lic, dev, now) };
}

// ---- device side ----
/** A PC enters its key. First time: it joins as "pending" until approved. Approved: it gets a token. */
export async function activate({ key, deviceId, computer, ip }, now = Date.now()) {
  if (!DEVICE_RE.test(String(deviceId || ""))) return { ok: false, error: "Bad device id." };
  const doc = await load();
  const h = hashKey(key);
  const lic = doc.licences.find((l) => l.keyHash === h);
  if (!lic) return { ok: false, error: "That licence key is not recognised." };
  if (lic.revoked) return { ok: false, error: "This licence has been revoked." };
  if (!usable(lic, now)) return { ok: false, error: "This licence has expired. Ask Aakash to renew it." };
  let dev = lic.devices.find((d) => d.id === deviceId), isNew = false;
  if (!dev) {
    if (lic.devices.length >= lic.maxDevices) return { ok: false, error: `This licence is already on ${lic.maxDevices} device${lic.maxDevices > 1 ? "s" : ""}. Ask Aakash to remove one.` };
    dev = { id: deviceId, computer: String(computer || "").slice(0, 60), status: "pending", firstSeen: now, lastSeen: now, ips: [] };
    lic.devices.push(dev); isNew = true;
  }
  trackIp(dev, ip, now);
  await save(doc);
  const base = { ok: true, isNew, name: lic.name, expiresAt: lic.expiresAt, licenceName: lic.name, computer: dev.computer };
  if (dev.status === "denied") return { ...base, ok: false, error: "This device was not approved." };
  if (dev.status !== "approved") return { ...base, status: "pending" };
  return { ...base, status: "approved", ...issue(lic, dev, now) };
}
/** Verifies a token and that its licence and device are still good. Logs the IP (at most every 10 minutes, or when it changes). */
export async function verify(token, ip, now = Date.now()) {
  let p; try { p = openWith("hub-token", String(token || "")); } catch { return { ok: false }; }
  if (!p || !(p.exp > now)) return { ok: false, error: "Licence token expired." };
  const doc = await load();
  const lic = doc.licences.find((l) => l.id === p.l);
  const dev = lic && lic.devices.find((d) => d.id === p.d);
  if (!usable(lic, now) || !dev || dev.status !== "approved") return { ok: false, error: !lic || lic.revoked ? "Access revoked." : !usable(lic, now) ? "Access expired." : dev && dev.status === "denied" ? "This app has been disabled by the owner." : "Device not approved." };
  if (dev.lastIp !== ip || now - dev.lastSeen > 600_000) { trackIp(dev, ip, now); await save(doc); }
  return { ok: true, licence: lic, device: dev };
}
/** The periodic check: a fresh token while everything is in order, else the reason. */
export async function refresh(token, ip, now = Date.now()) {
  const v = await verify(token, ip, now);
  if (!v.ok) return { ok: false, error: v.error || "Not allowed." };
  return { ok: true, status: "approved", name: v.licence.name, expiresAt: v.licence.expiresAt, ...issue(v.licence, v.device, now) };
}
