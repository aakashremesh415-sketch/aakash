// /upwork/setup — add a way to sign in: name -> emailed code -> a passkey (recommended) or an authenticator app (QR).
import qrcode from "qrcode-generator";

const $ = (s) => document.querySelector(s);
const NS = "http://www.w3.org/2000/svg";
const show = (name) => document.querySelectorAll("[data-step]").forEach((e) => { e.hidden = e.dataset.step !== String(name); });
const say = (id, msg) => { $(id).textContent = msg || ""; };

const call = async (action, extra = {}) => {
  const res = await fetch("/api/upwork", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
  let body = {}; try { body = await res.json(); } catch { /* keep empty */ }
  return body;
};
const busy = (btn, on, label) => { btn.disabled = on; btn.textContent = on ? "Please wait…" : label; };
const done = () => { show("done"); setTimeout(() => { location.href = "/upwork"; }, 1200); };

function drawQr(host, text) {
  const qr = qrcode(0, "M");
  qr.addData(text); qr.make();
  const n = qr.getModuleCount(), pad = 2;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${n + pad * 2} ${n + pad * 2}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "QR code to add the authenticator. The same key is written below as text.");
  const bg = document.createElementNS(NS, "rect");
  for (const [k, v] of Object.entries({ width: n + pad * 2, height: n + pad * 2, fill: "#ffffff" })) bg.setAttribute(k, v);
  svg.append(bg);
  const path = document.createElementNS(NS, "path");
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + pad} ${r + pad}h1v1h-1z`;
  path.setAttribute("d", d); path.setAttribute("fill", "#000000");
  svg.append(path);
  host.replaceChildren(svg);
}

const nameSel = $("#who"), other = $("#who-other");
nameSel.addEventListener("change", () => { other.hidden = nameSel.value !== "other"; if (!other.hidden) other.focus(); });

$("#form-name").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const name = nameSel.value === "other" ? other.value.trim() : nameSel.value;
  const btn = $("#send"); busy(btn, true); say("#s1", "");
  const r = await call("enroll-start", { name });
  busy(btn, false, "Email me a code");
  if (!r.ok) { say("#s1", r.error || "Something went wrong."); return; }
  $("#sent-name").textContent = name;
  show(2); $("#code8").focus();
});

$("#form-code").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const btn = $("#verify"); busy(btn, true); say("#s2", "");
  const r = await call("enroll-verify", { code: $("#code8").value });
  busy(btn, false, "Continue");
  if (!r.ok) { say("#s2", r.error || "Something went wrong."); if (/expired/i.test(r.error || "")) show(1); return; }
  $("#who-label").textContent = r.name;
  $("#who-label2").textContent = r.name;
  if (!window.PK || !PK.supported()) { $("#add-passkey").disabled = true; say("#s3", "This browser cannot create passkeys. Use an authenticator app instead."); }
  show("choose");
});

// Passkey: the browser asks for a fingerprint, face or device PIN and makes the key pair; only the public key is sent.
$("#add-passkey").addEventListener("click", async () => {
  const btn = $("#add-passkey"); busy(btn, true); say("#s3", "");
  try {
    const o = await call("enroll-passkey-options");
    if (!o.ok) { say("#s3", o.error || "Something went wrong."); if (/timed out/i.test(o.error || "")) show(1); return; }
    const response = await PK.create(o.options);
    const f = await call("enroll-passkey-finish", { response });
    if (!f.ok) { say("#s3", f.error || "Something went wrong."); return; }
    done();
  } catch (e) { say("#s3", PK.message(e)); } finally { busy(btn, false, "Add a passkey"); }
});

// Authenticator app: a QR code, then the app's first code.
$("#use-app").addEventListener("click", async () => {
  const btn = $("#use-app"); busy(btn, true); say("#s3", "");
  const r = await call("enroll-totp");
  busy(btn, false, "Use an authenticator app instead");
  if (!r.ok) { say("#s3", r.error || "Something went wrong."); return; }
  drawQr($("#qr"), r.uri);
  $("#secret").textContent = r.secret.replace(/(.{4})/g, "$1 ").trim();
  show("app"); $("#code6").focus();
});

$("#form-confirm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const btn = $("#confirm"); busy(btn, true); say("#s4", "");
  const r = await call("enroll-confirm", { code: $("#code6").value });
  busy(btn, false, "Finish");
  if (!r.ok) { say("#s4", r.error || "Something went wrong."); if (/timed out/i.test(r.error || "")) show(1); return; }
  done();
});
