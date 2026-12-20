// /api/upwork — authenticator-app login for the private Upwork dashboard.
//   GET   -> the report data (needs the session cookie) or 401
//   POST  { action: "login-passkey-options" }             a challenge for the enrolled passkeys
//         { action: "login-passkey-finish", challengeId, response }   the browser's signed answer
//         { action: "login", code }                       6-digit code from an enrolled authenticator app
//         { action: "enroll-start", name }                emails an 8-digit code to the owner
//         { action: "enroll-verify", code }               checks that code: now a passkey or an authenticator app may be added
//         { action: "enroll-passkey-options" } / { action: "enroll-passkey-finish", response }   add a passkey
//         { action: "enroll-totp" } / { action: "enroll-confirm", code }   add an authenticator app (QR, then its first code)
//         { action: "remove", id } / { action: "logout" } needs a session (remove) / clears it
import { mailConfigured } from "./_lib/config.js";
import { sendUpworkEnrollmentCode } from "./_lib/mail.js";
import { clean, clientIp, json, limited, readJson, sameOrigin } from "./_lib/http.js";
import * as A from "./_lib/upwork-auth.js";
import * as L from "./_lib/hub-license.js";

/** A Hub PC proves itself with its licence token (preferred) or the shared publishing key (older versions). */
async function hubAllowed(req, ip) {
  const lic = req.headers.get("x-license");
  if (lic !== null) return (await L.verify(lic, ip)).ok;
  return A.ingestKeyOk(req.headers.get("x-ingest-key"));
}
const isHub = (req) => req.headers.get("x-license") !== null || req.headers.get("x-ingest-key") !== null;

const secureReq = (req) => new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
const withCookie = (res, cookie) => { res.headers.append("Set-Cookie", cookie); return res; };

export async function GET(req) {
  if (!A.configured()) return json(503, { ok: false, error: "The dashboard is not set up yet." });
  // Upwork Hub reads the merged report back with its publishing key, so every PC shows every account.
  if (isHub(req)) {
    if (limited("upwork-pull", clientIp(req), 60)) return json(429, { ok: false, error: "Too many requests." });
    if (!(await hubAllowed(req, clientIp(req)))) return json(401, { ok: false, error: "Not allowed." });
    const d = await A.loadData();
    return d ? json(200, { ok: true, data: d }) : json(500, { ok: false, error: "The report data could not be read." });
  }
  const dev = await A.sessionDevice(req);
  if (!dev) return json(401, { ok: false });
  const data = await A.loadData();
  if (!data) return json(500, { ok: false, error: "The report data could not be read." });
  return json(200, { ok: true, who: dev, devices: await A.listDevices(), data });
}

async function ingest(req, ip) {
  if (limited("upwork-ingest", ip, 20)) return json(429, { ok: false, error: "Too many requests." });
  if (!(await hubAllowed(req, ip))) return json(401, { ok: false, error: "Not allowed." });
  const text = await req.text();
  if (text.length > 4_000_000) return json(413, { ok: false, error: "Report too large." });
  let report;
  try { report = JSON.parse(text); } catch { return json(400, { ok: false, error: "Invalid JSON." }); }
  if (!A.validReport(report)) return json(400, { ok: false, error: "That does not look like a report." });
  const merged = await A.saveData(report);
  return json(200, { ok: true, accounts: merged.accounts.length, bytes: text.length });
}

export async function POST(req) {
  if (!sameOrigin(req)) return json(403, { ok: false, error: "Forbidden." });
  if (!A.configured()) return json(503, { ok: false, error: "The dashboard is not set up yet." });
  const ip = clientIp(req);
  // Upwork Hub publishes a fresh report here every few hours (header key, not a browser session).
  if (isHub(req)) return ingest(req, ip);
  if (limited("upwork", ip, 30)) return json(429, { ok: false, error: "Too many requests. Try again in a few minutes." });
  const { body, error } = await readJson(req);
  if (error) return error;
  const secure = secureReq(req);

  switch (body.action) {
    case "login": {
      const r = await A.login(String(body.code || ""));
      if (r.ok) return withCookie(json(200, { ok: true }), A.sessionCookie(A.makeSession(r.device.id), secure));
      if (r.locked) return json(429, { ok: false, error: `Too many wrong codes. Try again in ${r.retryMin} minutes.` });
      if (r.none) return json(401, { ok: false, needsSetup: true, error: "No authenticator is set up yet." });
      return json(401, { ok: false, error: "That code is not right or has expired." });
    }

    case "login-passkey-options": {
      const r = await A.passkeyLoginOptions();
      if (r.ok) return json(200, { ok: true, options: r.options, challengeId: r.challengeId });
      if (r.locked) return json(429, { ok: false, error: `Too many failed attempts. Try again in ${r.retryMin} minutes.` });
      return json(401, { ok: false, needsSetup: r.none === "all", error: r.none === "all" ? "No passkey is set up yet." : "No passkey is set up yet. Use your authenticator code, or add a passkey from the setup page." });
    }

    case "login-passkey-finish": {
      const r = await A.passkeyLoginFinish(String(body.challengeId || ""), body.response);
      if (r.ok) return withCookie(json(200, { ok: true }), A.sessionCookie(A.makeSession(r.device.id), secure));
      if (r.locked) return json(429, { ok: false, error: `Too many failed attempts. Try again in ${r.retryMin} minutes.` });
      if (r.expired) return json(410, { ok: false, error: "That sign-in took too long. Try again." });
      return json(401, { ok: false, error: "That passkey was not accepted." });
    }

    case "enroll-start": {
      if (!mailConfigured()) return json(503, { ok: false, error: "Email is not available right now." });
      const name = clean(body.name, 30);
      if (!name) return json(400, { ok: false, error: "Choose or type a name for this authenticator." });
      if (limited("upwork-enroll", ip, 3)) return json(429, { ok: false, error: "Too many requests. Try again later." });
      const q = await A.enrollAllowed(ip);
      if (!q.ok) {
        return json(429, { ok: false, error: q.why === "ip"
          ? `A setup code can only be requested ${A.ENROLL_IP.max} times from one network. Try again in about ${q.retryHours} hour${q.retryHours === 1 ? "" : "s"}, or ask Aakash.`
          : "Too many setup codes were requested today. Try again tomorrow, or ask Aakash." });
      }
      const r = await A.enrollStart(name);
      if (r.error === "full") return json(409, { ok: false, error: `Up to ${A.MAX_DEVICES} authenticators can be added. Remove one first.` });
      if (r.error === "wait") return json(429, { ok: false, error: "A code was just sent. Wait a minute before asking for another." });
      try {
        await sendUpworkEnrollmentCode({ to: A.ENROLL_TO, code: r.code, name: r.name, ip });
      } catch (err) {
        console.error("[upwork] enrollment email failed", err);
        return json(502, { ok: false, error: "The email could not be sent. Try again." });
      }
      await A.enrollCount(ip); // a code was sent: counts toward this IP's limit
      return json(200, { ok: true });
    }

    case "enroll-verify": {
      const r = await A.enrollVerify(String(body.code || ""));
      if (r.ok) return json(200, { ok: true, name: r.name });
      if (r.expired) return json(410, { ok: false, error: "That code expired. Ask for a new one." });
      return json(401, { ok: false, error: "That code is not right." });
    }

    case "enroll-passkey-options": {
      const r = await A.passkeyRegisterOptions();
      if (r.ok) return json(200, { ok: true, name: r.name, options: r.options });
      return json(410, { ok: false, error: "Setup timed out. Start again." });
    }

    case "enroll-passkey-finish": {
      const r = await A.passkeyRegisterFinish(body.response);
      if (r.ok) return withCookie(json(200, { ok: true }), A.sessionCookie(A.makeSession(r.device.id), secure));
      if (r.error === "full") return json(409, { ok: false, error: "The limit of sign-in methods was reached." });
      if (r.error === "exists") return json(409, { ok: false, error: "That passkey is already added." });
      if (r.expired) return json(410, { ok: false, error: "Setup timed out. Start again." });
      return json(401, { ok: false, error: "The passkey could not be verified. Try again." });
    }

    case "enroll-totp": {
      const r = await A.enrollTotp();
      if (r.ok) return json(200, { ok: true, name: r.name, secret: r.secret, uri: r.uri });
      return json(410, { ok: false, error: "Setup timed out. Start again." });
    }

    case "enroll-confirm": {
      const r = await A.enrollConfirm(String(body.code || ""));
      if (r.ok) return withCookie(json(200, { ok: true }), A.sessionCookie(A.makeSession(r.device.id), secure));
      if (r.error === "full") return json(409, { ok: false, error: "The limit of authenticators was reached." });
      if (r.expired) return json(410, { ok: false, error: "Setup timed out. Start again." });
      return json(401, { ok: false, error: "That code is not right. Check the time on your phone and try the next code." });
    }

    case "remove": {
      if (!(await A.sessionDevice(req))) return json(401, { ok: false });
      const id = clean(body.id, 24);
      if (!(await A.removeDevice(id))) return json(404, { ok: false, error: "Not found." });
      const res = json(200, { ok: true, devices: await A.listDevices() });
      // Removing the authenticator you are signed in with ends this session.
      return (await A.sessionDevice(req)) ? res : withCookie(res, A.clearCookie(secure));
    }

    case "logout":
      return withCookie(json(200, { ok: true }), A.clearCookie(secure));

    default:
      return json(400, { ok: false, error: "Unknown request." });
  }
}
