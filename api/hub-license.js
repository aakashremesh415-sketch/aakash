// /api/hub-license — licences for Upwork Hub.
//   Hub (no session):  { action: "enroll", code, deviceId, computer }       the app registers itself (no key); the owner can disable it
//                      { action: "activate", key, deviceId, computer }   a PC enters its key; it waits as "pending" until approved
//                      { action: "check", token }                         every few hours: a fresh token, or the reason it stopped
//   Owner (needs the /upwork sign-in session, the same one as the dashboard):
//                      { action: "admin-list" } · { action: "admin-create", name, email, months, maxDevices }
//                      { action: "admin-op", licenceId, deviceId, op, months }   approve | deny | remove | renew | revoke | restore | delete
import { sendHubLicenceRequest } from "./_lib/mail.js";
import { mailConfigured } from "./_lib/config.js";
import { clean, clientIp, json, limited, readJson, sameOrigin } from "./_lib/http.js";
import * as A from "./_lib/upwork-auth.js";
import * as L from "./_lib/hub-license.js";

export async function POST(req) {
  if (!A.configured()) return json(503, { ok: false, error: "Not set up yet." });
  const ip = clientIp(req);
  const { body, error } = await readJson(req);
  if (error) return error;
  if (typeof body.action !== "string") return json(400, { ok: false, error: "Bad request." });

  if (body.action === "enroll") {
    if (limited("hub-enroll", ip, 30)) return json(429, { ok: false, error: "Too many attempts. Try again in a few minutes." });
    const r = await L.enroll({ code: clean(body.code, 200), deviceId: clean(body.deviceId, 64), computer: clean(body.computer, 60), ip });
    return json(r.ok ? 200 : 403, r);
  }
  if (body.action === "activate") {
    if (limited("hub-activate", ip, 30)) return json(429, { ok: false, error: "Too many attempts. Try again in a few minutes." });
    const r = await L.activate({ key: clean(body.key, 40), deviceId: clean(body.deviceId, 64), computer: clean(body.computer, 60), ip });
    if (r.ok && r.isNew && mailConfigured()) { try { await sendHubLicenceRequest({ to: A.ENROLL_TO, licence: r.licenceName, computer: r.computer, ip }); } catch { /* the owner still sees it on the licences page */ } }
    const { licenceName, computer, isNew, ...out } = r;
    return json(r.ok ? 200 : 403, out);
  }
  if (body.action === "check") {
    if (limited("hub-check", ip, 60)) return json(429, { ok: false, error: "Too many requests." });
    const r = await L.refresh(String(body.token || ""), ip);
    return json(r.ok ? 200 : 403, r);
  }

  // owner actions
  if (!sameOrigin(req)) return json(403, { ok: false, error: "Forbidden." });
  // The licences page opens only with a passkey: an authenticator-app session is not enough here.
  const dev = await A.sessionDevice(req);
  if (!dev) return json(401, { ok: false, error: "Unlock with your passkey first." });
  if (!dev.passkey) return json(403, { ok: false, needsPasskey: true, error: "This page needs your passkey. Sign in with a passkey, or add one first." });
  if (body.action === "admin-list") return json(200, { ok: true, licences: await L.listLicences() });
  if (body.action === "admin-create") {
    const name = clean(body.name, 60);
    if (!name) return json(400, { ok: false, error: "Enter a name." });
    const r = await L.createLicence({ name, email: clean(body.email, 120), months: Number(body.months) || 12, maxDevices: Number(body.maxDevices) || 2 });
    return json(200, { ok: true, ...r });
  }
  if (body.action === "admin-op") return json(200, await L.adminOp({ licenceId: clean(body.licenceId, 64), deviceId: clean(body.deviceId, 64), op: clean(body.op, 12), months: Number(body.months) || 12 }));
  return json(400, { ok: false, error: "Unknown action." });
}
