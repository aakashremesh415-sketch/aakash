// /api/upwork — authenticator-app login for the private Upwork dashboard.
//   GET   -> the report data (needs the session cookie) or 401
//   POST  { action: "login", code }                       6-digit code from any enrolled authenticator
//         { action: "enroll-start", name }                emails an 8-digit code to the owner
//         { action: "enroll-verify", code }               checks that code, returns the new secret for the QR
//         { action: "enroll-confirm", code }              first 6-digit code from the new app activates it
//         { action: "remove", id } / { action: "logout" } needs a session (remove) / clears it
import { mailConfigured } from "./_lib/config.js";
import { sendUpworkEnrollmentCode } from "./_lib/mail.js";
import { clean, clientIp, json, limited, readJson, sameOrigin } from "./_lib/http.js";
import * as A from "./_lib/upwork-auth.js";

const secureReq = (req) => new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
const withCookie = (res, cookie) => { res.headers.append("Set-Cookie", cookie); return res; };

export async function GET(req) {
  if (!A.configured()) return json(503, { ok: false, error: "The dashboard is not set up yet." });
  const dev = await A.sessionDevice(req);
  if (!dev) return json(401, { ok: false });
  const data = await A.loadData();
  if (!data) return json(500, { ok: false, error: "The report data could not be read." });
  return json(200, { ok: true, who: dev, devices: await A.listDevices(), data });
}

async function ingest(req, ip) {
  if (limited("upwork-ingest", ip, 20)) return json(429, { ok: false, error: "Too many requests." });
  if (!A.ingestKeyOk(req.headers.get("x-ingest-key"))) return json(401, { ok: false, error: "Not allowed." });
  const text = await req.text();
  if (text.length > 4_000_000) return json(413, { ok: false, error: "Report too large." });
  let report;
  try { report = JSON.parse(text); } catch { return json(400, { ok: false, error: "Invalid JSON." }); }
  if (!A.validReport(report)) return json(400, { ok: false, error: "That does not look like a report." });
  await A.saveData(report);
  return json(200, { ok: true, accounts: report.accounts.length, bytes: text.length });
}

export async function POST(req) {
  if (!sameOrigin(req)) return json(403, { ok: false, error: "Forbidden." });
  if (!A.configured()) return json(503, { ok: false, error: "The dashboard is not set up yet." });
  const ip = clientIp(req);
  // Upwork Hub publishes a fresh report here every few hours (header key, not a browser session).
  if (req.headers.get("x-ingest-key") !== null) return ingest(req, ip);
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
      if (r.ok) return json(200, { ok: true, name: r.name, secret: r.secret, uri: r.uri });
      if (r.expired) return json(410, { ok: false, error: "That code expired. Ask for a new one." });
      return json(401, { ok: false, error: "That code is not right." });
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
