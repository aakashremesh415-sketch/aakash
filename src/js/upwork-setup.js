// /upwork/setup — add an authenticator app: name -> emailed code -> QR -> first code.
import qrcode from "qrcode-generator";

const $ = (s) => document.querySelector(s);
const NS = "http://www.w3.org/2000/svg";
const show = (n) => document.querySelectorAll("[data-step]").forEach((e) => { e.hidden = e.dataset.step !== String(n); });
const say = (id, msg) => { $(id).textContent = msg || ""; };

const call = async (action, extra = {}) => {
  const res = await fetch("/api/upwork", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
  let body = {}; try { body = await res.json(); } catch { /* keep empty */ }
  return body;
};
const busy = (btn, on, label) => { btn.disabled = on; btn.textContent = on ? "Please wait…" : label; };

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
  drawQr($("#qr"), r.uri);
  $("#secret").textContent = r.secret.replace(/(.{4})/g, "$1 ").trim();
  $("#who-label").textContent = r.name;
  show(3); $("#code6").focus();
});

$("#form-confirm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const btn = $("#confirm"); busy(btn, true); say("#s3", "");
  const r = await call("enroll-confirm", { code: $("#code6").value });
  busy(btn, false, "Finish");
  if (!r.ok) { say("#s3", r.error || "Something went wrong."); if (/timed out/i.test(r.error || "")) show(1); return; }
  show(4);
  setTimeout(() => { location.href = "/upwork"; }, 1200);
});
