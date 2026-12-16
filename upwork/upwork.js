// /upwork — password-protected Upwork dashboard.
// The report data is stored encrypted (AES-GCM, key from PBKDF2) in data.enc.json. The password is never
// stored or sent anywhere: the browser derives the key from what is typed and decrypts locally.
const $ = (s) => document.querySelector(s);
const NS = "http://www.w3.org/2000/svg";
const usd = (v) => (v < 0 ? "−$" : "$") + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const int = (v) => Number(v).toLocaleString("en-US");
const signed = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toLocaleString("en-US");
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const prettyDay = (d) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const addDays = (d, n) => { const t = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8)) + n * 864e5; return new Date(t).toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8))) / 864e5);

let DATA = null;

async function decrypt(password) {
  const res = await fetch("/upwork/data.enc.json", { cache: "no-store" });
  if (!res.ok) throw new Error("data");
  const pkg = await res.json();
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: b64(pkg.salt), iterations: pkg.iter, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(pkg.iv) }, key, b64(pkg.ct));
  return JSON.parse(new TextDecoder().decode(plain));
}

// ---------- periods ----------
function periods() {
  const end = DATA.connects_to;
  return [
    { id: "dec", label: "December 2026 (to date)", start: "2026-12-01", end },
    { id: "nov", label: "November 2026", start: "2026-11-01", end: "2026-11-30" },
    { id: "oct", label: "October 2026 (Connects from 28 Oct)", start: "2026-10-01", end: "2026-10-31" },
    { id: "l7", label: "Last 7 days", start: addDays(end, -6), end },
    { id: "l30", label: "Last 30 days", start: addDays(end, -29), end },
    { id: "all", label: `All Connects history (${prettyDay(DATA.connects_from)} to ${prettyDay(end)})`, start: DATA.connects_from, end },
    { id: "custom", label: "Custom range…", start: null, end: null },
  ];
}

function currentRange() {
  const p = periods().find((x) => x.id === $("#f-period").value) || periods()[0];
  if (p.id !== "custom") return { ...p };
  let s = $("#f-from").value || DATA.connects_from;
  let e = $("#f-to").value || DATA.connects_to;
  if (s > e) [s, e] = [e, s];
  return { id: "custom", label: `${prettyDay(s)} to ${prettyDay(e)}`, start: s, end: e };
}

// ---------- element helpers ----------
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const card = (label, big, sub, bigCls) => {
  const c = el("div", "card");
  c.append(el("div", "label", label), el("div", "big" + (bigCls ? " " + bigCls : ""), big));
  if (sub) c.append(el("div", "sub", sub));
  return c;
};
const fill = (sel, nodes) => { const t = $(sel); t.replaceChildren(...nodes); };
const rowOf = (cells) => {
  const tr = el("tr");
  cells.forEach(([text, cls]) => tr.append(el("td", cls || "", text)));
  return tr;
};

// ---------- computation ----------
function compute(acct, r) {
  const L = acct.ledger.filter((x) => x.day >= r.start && x.day <= r.end);
  const sum = (rows) => rows.reduce((s, x) => s + Number(x.amount), 0);
  const by = (c) => L.filter((x) => x.category === c);
  const spent = -sum(L.filter((x) => x.amount < 0));
  const refunded = sum(by("Refund"));
  const bought = sum(by("Purchase"));
  const bonus = sum(by("Free bonus")) + sum(by("Interview reward"));
  const apps = by("Application");
  const props = acct.proposals.filter((p) => p.day >= r.start && p.day <= r.end);
  const boosted = props.filter((p) => p.boosted);
  const months = acct.earnings.filter((e) => e.from >= r.start && e.to <= r.end);
  const earnings = months.length ? {
    earned: months.reduce((s, e) => s + e.earned, 0),
    billed: months.reduce((s, e) => s + e.billed, 0),
    fee: months.reduce((s, e) => s + e.fee, 0),
    months: months.length,
  } : null;
  const cats = {};
  L.forEach((x) => { const c = (cats[x.category] = cats[x.category] || { category: x.category, entries: 0, connects: 0 }); c.entries++; c.connects += Number(x.amount); });
  const costUsd = (spent - refunded) * DATA.connect_usd;
  return {
    L, spent, refunded, bought, bonus, added: bought + bonus, net: bought + bonus + refunded - spent,
    apps, appCount: apps.length, avgApp: apps.length ? -sum(apps) / apps.length : 0,
    badge: -sum(by("Availability badge")), deposits: -sum(by("Boost deposit")) - sum(by("Boost charge")),
    sent: props.length, viewed: props.filter((p) => p.viewed).length, boosted: boosted.length, boostedViewed: boosted.filter((p) => p.viewed).length,
    earnings, costUsd, cats: Object.values(cats).sort((a, b) => a.connects - b.connects),
  };
}

// ---------- render ----------
function render() {
  const acct = DATA.accounts.find((a) => a.id === $("#f-account").value) || DATA.accounts[0];
  const isClient = acct.role === "Client";
  $("#fl").hidden = isClient; $("#cl").hidden = !isClient;
  $("#period-field").hidden = isClient;
  const r = currentRange();
  $("#custom-from").hidden = $("#custom-to").hidden = isClient || r.id !== "custom";
  if (isClient) { renderClient(acct); return; }
  const m = compute(acct, r);
  const snap = acct.snapshot;
  const days = daysBetween(r.start, r.end) + 1;

  $("#meta").textContent = `${acct.name}, ${acct.role.toLowerCase()} account · ${prettyDay(r.start)} to ${prettyDay(r.end)} · times in UTC`;

  const notes = [];
  if (r.start < DATA.connects_from) notes.push(`Connects history in this report starts ${prettyDay(DATA.connects_from)}; earlier days are not counted.`);
  if (!m.earnings) notes.push("Upwork reports earnings by calendar month. This range has no complete month, so earnings show as a dash.");
  else if (m.earnings.months) notes.push(`Earnings cover ${m.earnings.months} complete calendar month${m.earnings.months > 1 ? "s" : ""} inside this range.`);
  const n = $("#notice"); n.hidden = !notes.length; n.textContent = notes.join(" ");

  $("#takeaway").textContent = m.L.length || m.sent
    ? `You spent ${int(m.spent)} Connects on ${m.appCount} application${m.appCount === 1 ? "" : "s"}, got ${int(m.refunded)} back in refunds` +
      (m.earnings ? `, and earned ${usd(m.earnings.earned)} net from invoiced work.` : ".")
    : "There is no Connects activity in this range.";

  fill("#connects-cards", [
    card("Spent", int(m.spent), "Applications, boosts and the availability badge"),
    card("Received back", int(m.refunded), "Refunds for cancelled jobs and ended boost auctions", "pos"),
    card("Free and bought", int(m.added), `${int(m.bought)} bought, ${int(m.bonus)} free bonus`),
    card("Net change", signed(m.net), `Balance now: ${int(snap.connects_balance)} Connects`),
  ]);

  const money = [
    card("Earned, net of fees", m.earnings ? usd(m.earnings.earned) : "—", m.earnings ? `${usd(m.earnings.billed)} billed, ${usd(m.earnings.fee)} Upwork fee. Invoiced work only` : "No complete month in range"),
    card("Connects cost after refunds", usd(m.costUsd), `Valued at ${usd(DATA.connect_usd)} per Connect, Upwork's list price`),
    card("Pending release", usd(snap.pending_net), `${usd(snap.pending_gross)} gross. Current, not filtered`),
    card("Available to withdraw", usd(snap.available), `Settled balance as of ${prettyDay(snap.as_of.slice(0, 10))}`),
  ];
  fill("#money-cards", money);

  fill("#cat-table tbody", m.cats.length
    ? m.cats.map((c) => rowOf([[c.category], [int(c.entries), "n"], [signed(c.connects), "n"]]))
    : [rowOf([["No entries in this range"]])]);

  fill("#pipe-cards", [
    card("Viewed by client", `${m.viewed} of ${m.sent}`, "Proposals sent in this range"),
    card("Boosted proposals", `${m.boostedViewed} of ${m.boosted}`, `viewed. Boost deposits: ${int(m.deposits)}`),
    card("Average per application", m.appCount ? m.avgApp.toFixed(1) : "—", "Connects, boost deposit not included"),
    card("Availability badge", int(m.badge), `Connects in range. ${snap.badge_connects_per_week} per week`),
    card("Active contracts", String(snap.active_contracts), `Invitations ${snap.open_invitations} · Offers ${snap.open_offers}. Current`),
  ]);

  const appRows = m.apps.map((a) => {
    const p = acct.proposals.find((x) => x.title === a.job);
    return [[a.day.slice(5)], [a.job, "job"], [String(-a.amount), "n"], [p ? (p.boosted ? "Yes" : "No") : "—"], [p ? (p.viewed ? "Yes" : "No") : "—"]];
  });
  fill("#apps-table tbody", appRows.length ? appRows.map(rowOf) : [rowOf([["No applications in this range"]])]);

  fill("#earn-table tbody", acct.earnings.map((e) => rowOf([[e.label], [usd(e.billed), "n"], [usd(-e.fee), "n"], [usd(e.earned), "n"]])));

  $("#notes-text").textContent =
    "Connects come from the Upwork Connects ledger. Spent is every negative entry. Received back is refunds only; free bonus and interview rewards are counted with the Connects you bought. " +
    `The dollar cost uses ${usd(DATA.connect_usd)} per Connect, Upwork's list price, which is an assumption: the price paid for each Connects purchase was not in the data. ` +
    "Earnings cover invoiced billings only; hours logged and not yet invoiced are missing, and pending money is shown separately as of the last read. " +
    "Viewed counts use the proposals sent inside the range. Applications without a matching proposal in the list show a dash. " +
    `Report generated ${prettyDay(DATA.generated.slice(0, 10))}; it is a snapshot and does not update by itself.`;

  drawChart(m, r, days);
}

function drawChart(m, r, days) {
  const host = $("#chart");
  const start = r.start < DATA.connects_from ? DATA.connects_from : r.start;
  const n = daysBetween(start, r.end) + 1;
  if (n < 1 || !m.L.length) { host.replaceChildren(el("p", "empty", "No Connects activity in this range.")); return; }
  const rows = [];
  for (let i = 0; i < n; i++) rows.push({ day: addDays(start, i), spent: 0, refunded: 0 });
  const idx = Object.fromEntries(rows.map((d, i) => [d.day, i]));
  m.L.forEach((x) => { const d = rows[idx[x.day]]; if (!d) return; if (x.amount < 0) d.spent += -x.amount; if (x.category === "Refund") d.refunded += x.amount; });

  const w = Math.max(280, host.clientWidth), h = 260;
  const mg = { t: 8, r: 8, b: 28, l: 38 };
  const ymax = Math.max(1, ...rows.map((d) => Math.max(d.spent, d.refunded)));
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200].find((s) => ymax / s <= 5) || 200;
  const top = Math.ceil(ymax / step) * step;
  const y = (v) => h - mg.b - (v / top) * (h - mg.b - mg.t);
  const bw = (w - mg.l - mg.r) / n;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Bar chart of Connects spent and refunded per day, ${prettyDay(start)} to ${prettyDay(r.end)}`);
  const mk = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v)); if (text != null) e.textContent = text; svg.append(e); return e; };
  for (let v = 0; v <= top; v += step) {
    mk("line", { class: "grid-line", x1: mg.l, x2: w - mg.r, y1: y(v), y2: y(v) });
    mk("text", { x: mg.l - 6, y: y(v) + 4, "text-anchor": "end" }, String(v));
  }
  const every = Math.max(1, Math.ceil(n / Math.floor((w - mg.l) / 34)));
  const tip = el("div", "tip"); tip.hidden = true;
  rows.forEach((d, i) => {
    const x0 = mg.l + i * bw, inner = bw * 0.8, off = bw * 0.1, half = inner / 2;
    if (d.spent) mk("rect", { class: "bar0", x: x0 + off, y: y(d.spent), width: Math.max(1, half - 1), height: y(0) - y(d.spent), rx: 2 });
    if (d.refunded) mk("rect", { class: "bar1", x: x0 + off + half, y: y(d.refunded), width: Math.max(1, half - 1), height: y(0) - y(d.refunded), rx: 2 });
    if (i % every === 0) mk("text", { x: x0 + bw / 2, y: h - 8, "text-anchor": "middle" }, n > 31 ? `${Number(d.day.slice(8))}/${Number(d.day.slice(5, 7))}` : String(Number(d.day.slice(8))));
    const hit = mk("rect", { class: "hit", x: x0, y: mg.t, width: bw, height: h - mg.t - mg.b });
    hit.addEventListener("pointermove", (ev) => {
      const b = host.getBoundingClientRect();
      tip.textContent = `${prettyDay(d.day)}: ${d.spent} spent, ${d.refunded} back`;
      tip.hidden = false;
      tip.style.left = Math.max(0, Math.min(ev.clientX - b.left + 10, b.width - 190)) + "px";
      tip.style.top = Math.max(0, ev.clientY - b.top - 36) + "px";
    });
    hit.addEventListener("pointerleave", () => { tip.hidden = true; });
  });
  host.replaceChildren(svg, tip);
}

function renderClient(acct) {
  const c = acct.client;
  $("#meta").textContent = `${acct.name}, ${acct.role.toLowerCase()} account · read ${prettyDay(DATA.generated.slice(0, 10))} · times in UTC`;
  const n = $("#notice"); n.hidden = false;
  n.textContent = "This is a hiring account. Connects and earnings belong to the freelancer account, so period filters do not apply here.";
  $("#cl-takeaway").textContent = c.open_jobs || c.active_contracts || c.pending_offers
    ? `${acct.name} has ${c.open_jobs} open job posts, ${c.active_contracts} active contracts and ${c.pending_offers} pending offers.`
    : `${acct.name} has no open job posts, active contracts or pending offers.`;
  fill("#client-cards", [
    card("Open job posts", String(c.open_jobs), `${c.proposals_received} proposals received`),
    card("Active contracts", String(c.active_contracts), "Contracts currently running"),
    card("Pending offers", String(c.pending_offers), "No offers on record"),
    card("Messages awaiting your reply", String(c.messages_awaiting), c.last_message),
    card("Plan", c.plan, "Renewal date is not available from Upwork"),
  ]);
  $("#notes-text").textContent = "Read from the Upwork client dashboard, contract search and offers list. Spend is not shown: the account has no contracts or offers on record. It is a snapshot and does not update by itself.";
}

// ---------- setup ----------
function setup() {
  fill("#f-account", DATA.accounts.map((a) => { const o = el("option", "", `${a.name} (${a.role})`); o.value = a.id; return o; }));
  fill("#f-period", periods().map((p) => { const o = el("option", "", p.label); o.value = p.id; return o; }));
  $("#f-from").min = $("#f-to").min = DATA.connects_from;
  $("#f-from").max = $("#f-to").max = DATA.connects_to;
  $("#f-from").value = DATA.connects_from; $("#f-to").value = DATA.connects_to;
  ["#f-account", "#f-period"].forEach((s) => $(s).addEventListener("change", render));
  ["#f-from", "#f-to"].forEach((s) => $(s).addEventListener("change", () => { if ($(s).value && $(s).validity.valid) render(); }));
  let t; window.addEventListener("resize", () => { clearTimeout(t); t = setTimeout(() => { if (DATA) render(); }, 150); });
}

$("#lock-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const status = $("#lock-status"), btn = $("#unlock"), pw = $("#pw");
  status.textContent = ""; btn.disabled = true; btn.textContent = "Checking…";
  try {
    DATA = await decrypt(pw.value);
  } catch (e) {
    status.textContent = e.message === "data" ? "The report could not be loaded. Try again." : "That password is not right.";
    btn.disabled = false; btn.textContent = "Unlock"; pw.select();
    return;
  }
  pw.value = "";
  setup();
  $("#lock").hidden = true; $("#app").hidden = false;
  render();
});

$("#lock-again").addEventListener("click", () => { DATA = null; $("#app").hidden = true; $("#lock").hidden = false; $("#unlock").disabled = false; $("#unlock").textContent = "Unlock"; $("#pw").focus(); });
