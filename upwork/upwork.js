// /upwork — private Upwork dashboard. Access is by an authenticator-app code (see /upwork/setup).
// The report is served by /api/upwork only after a valid session; nothing readable is stored in this page.
const $ = (s) => document.querySelector(s);
const NS = "http://www.w3.org/2000/svg";
const usd = (v) => (v < 0 ? "−$" : "$") + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const int = (v) => Number(v).toLocaleString("en-US");
const signed = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toLocaleString("en-US");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const prettyDay = (d) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const addDays = (d, n) => { const t = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8)) + n * 864e5; return new Date(t).toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8))) / 864e5);

let DATA = null;

const call = async (action, extra = {}) => {
  const res = await fetch("/api/upwork", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
  let body = {}; try { body = await res.json(); } catch { /* keep empty */ }
  return { status: res.status, body };
};
const fetchReport = async () => {
  const res = await fetch("/api/upwork", { cache: "no-store" });
  if (res.status !== 200) return null;
  return res.json();
};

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

// ---------- accounts ----------
const ALL = "all";
const selected = () => {
  const id = $("#f-account").value;
  return id === ALL ? DATA.accounts : DATA.accounts.filter((a) => a.id === id);
};
const syncedOf = (accts) => accts.filter((a) => a.synced);
const names = (accts) => accts.map((a) => a.name).join(", ");

// Current balances: sums the accounts that have a value; null when none do.
function snapField(accts, key) {
  const known = accts.map((a) => a.snapshot && a.snapshot[key]).filter((v) => v != null);
  return { value: known.length ? known.reduce((s, v) => s + Number(v), 0) : null, known: known.length, of: accts.length };
}
const partial = (f) => (f.value != null && f.known < f.of ? `Known for ${f.known} of ${f.of} accounts` : "");

// ---------- computation ----------
function compute(accts, r) {
  const live = syncedOf(accts);
  const L = live.flatMap((a) => a.ledger).filter((x) => x.day >= r.start && x.day <= r.end);
  const sum = (rows) => rows.reduce((s, x) => s + Number(x.amount), 0);
  const by = (c) => L.filter((x) => x.category === c);
  const spent = -sum(L.filter((x) => x.amount < 0));
  const refunded = sum(by("Refund"));
  const bought = sum(by("Purchase"));
  const bonus = sum(by("Free bonus")) + sum(by("Interview reward"));
  const apps = by("Application");
  const props = live.flatMap((a) => a.proposals).filter((p) => p.day >= r.start && p.day <= r.end);
  const boosted = props.filter((p) => p.boosted);
  const months = live.flatMap((a) => a.earnings).filter((e) => e.from >= r.start && e.to <= r.end);
  const monthKeys = new Set(months.map((e) => e.key));
  const earnings = months.length ? {
    earned: months.reduce((s, e) => s + e.earned, 0),
    billed: months.reduce((s, e) => s + e.billed, 0),
    fee: months.reduce((s, e) => s + e.fee, 0),
    months: monthKeys.size,
  } : null;
  const cats = {};
  L.forEach((x) => { const c = (cats[x.category] = cats[x.category] || { category: x.category, entries: 0, connects: 0 }); c.entries++; c.connects += Number(x.amount); });
  const costUsd = (spent - refunded) * DATA.connect_usd;
  return {
    nodata: live.length === 0, L, spent, refunded, bought, bonus, added: bought + bonus, net: bought + bonus + refunded - spent,
    appCount: apps.length, avgApp: apps.length ? -sum(apps) / apps.length : 0,
    badge: -sum(by("Availability badge")), deposits: -sum(by("Boost deposit")) - sum(by("Boost charge")),
    sent: props.length, viewed: props.filter((p) => p.viewed).length, boosted: boosted.length, boostedViewed: boosted.filter((p) => p.viewed).length,
    earnings, costUsd, cats: Object.values(cats).sort((a, b) => a.connects - b.connects),
  };
}

// Earnings by month: one account shows billed / fee / net; several show net per account and a total.
function renderEarnings(accts) {
  const head = $("#earn-table thead tr");
  const byKey = new Map();
  accts.forEach((a) => a.earnings.forEach((e) => { if (!byKey.has(e.key)) byKey.set(e.key, { key: e.key, label: e.label, from: e.from }); }));
  const months = [...byKey.values()].sort((x, y) => x.from.localeCompare(y.from));
  const th = (t, cls) => el("th", cls || "", t);
  if (accts.length === 1) {
    head.replaceChildren(th("Month"), th("Billed", "n"), th("Upwork fee", "n"), th("Earned, net", "n"));
    const a = accts[0];
    if (!a.synced) { fill("#earn-table tbody", [rowOf([["Not synced yet"], ["—", "n"], ["—", "n"], ["—", "n"]])]); return; }
    fill("#earn-table tbody", a.earnings.map((e) => rowOf([[e.label], [usd(e.billed), "n"], [usd(-e.fee), "n"], [usd(e.earned), "n"]])));
    return;
  }
  head.replaceChildren(th("Month"), ...accts.map((a) => th(a.name, "n")), th("Total, net", "n"));
  const rows = months.map((mo) => {
    let total = 0;
    const cells = accts.map((a) => {
      if (!a.synced) return ["—", "n"];
      const e = a.earnings.find((x) => x.key === mo.key);
      const v = e ? e.earned : 0; total += v;
      return [usd(v), "n"];
    });
    return rowOf([[mo.label], ...cells, [usd(total), "n"]]);
  });
  const totals = accts.map((a) => (a.synced ? usd(a.earnings.reduce((s, e) => s + e.earned, 0)) : "—"));
  const grand = syncedOf(accts).reduce((s, a) => s + a.earnings.reduce((t, e) => t + e.earned, 0), 0);
  const foot = rowOf([["All months"], ...totals.map((t) => [t, "n"]), [usd(grand), "n"]]);
  foot.className = "total";
  fill("#earn-table tbody", [...rows, foot]);
}

// ---------- render ----------
function render() {
  const accts = selected();
  const label = $("#f-account").value === ALL ? "All accounts" : accts[0].name;
  const r = currentRange();
  $("#custom-from").hidden = $("#custom-to").hidden = r.id !== "custom";
  const m = compute(accts, r);
  const days = daysBetween(r.start, r.end) + 1;
  const dash = (v, f) => (m.nodata ? "—" : f(v));

  $("#meta").textContent = `${label} · ${prettyDay(r.start)} to ${prettyDay(r.end)} · times in UTC`;

  const notes = [];
  const waiting = accts.filter((a) => !a.synced);
  if (waiting.length) notes.push(`No synced Connects or earnings yet for ${names(waiting)}. They appear once Upwork Hub syncs that account.`);
  if (!m.nodata && r.start < DATA.connects_from) notes.push(`Connects history in this report starts ${prettyDay(DATA.connects_from)}; earlier days are not counted.`);
  if (!m.nodata && !m.earnings) notes.push("Upwork reports earnings by calendar month. This range has no complete month, so earnings show as a dash.");
  else if (m.earnings) notes.push(`Earnings cover ${m.earnings.months} complete calendar month${m.earnings.months > 1 ? "s" : ""} inside this range.`);
  const n = $("#notice"); n.hidden = !notes.length; n.textContent = notes.join(" ");

  $("#takeaway").textContent = m.nodata ? `${label} has no synced data yet. Current balances show below where they are known.`
    : m.L.length || m.sent
      ? `${label}: ${int(m.spent)} Connects spent on ${m.appCount} application${m.appCount === 1 ? "" : "s"}, ${int(m.refunded)} back in refunds` +
        (m.earnings ? `, and ${usd(m.earnings.earned)} earned net from invoiced work.` : ".")
      : "There is no Connects activity in this range.";

  const bal = snapField(accts, "connects_balance");
  fill("#connects-cards", [
    card("Spent", dash(m.spent, int), "Applications, boosts and the availability badge"),
    card("Received back", dash(m.refunded, int), "Refunds for cancelled jobs and ended boost auctions", "pos"),
    card("Free and bought", dash(m.added, int), m.nodata ? "" : `${int(m.bought)} bought, ${int(m.bonus)} free bonus`),
    card("Connects balance", bal.value == null ? "—" : int(bal.value), [m.nodata ? "" : `Net change in range: ${signed(m.net)}`, partial(bal)].filter(Boolean).join(". ")),
  ]);

  const pend = snapField(accts, "pending_net"), pendG = snapField(accts, "pending_gross"), avail = snapField(accts, "available");
  const asOf = accts.map((a) => a.snapshot && a.snapshot.as_of).filter(Boolean).sort().at(-1);
  fill("#money-cards", [
    card("Earned, net of fees", m.earnings ? usd(m.earnings.earned) : "—", m.earnings ? `${usd(m.earnings.billed)} billed, ${usd(m.earnings.fee)} Upwork fee. Invoiced work only` : (m.nodata ? "Not synced yet" : "No complete month in range")),
    card("Connects cost after refunds", dash(m.costUsd, usd), `Valued at ${usd(DATA.connect_usd)} per Connect, Upwork's list price`),
    card("Pending release", pend.value == null ? "—" : usd(pend.value), pendG.value == null ? "Not synced yet" : `${usd(pendG.value)} gross. Current, not filtered`),
    card("Available to withdraw", avail.value == null ? "—" : usd(avail.value), [asOf ? `Read ${prettyDay(asOf.slice(0, 10))}` : "Not synced yet", partial(avail)].filter(Boolean).join(". ")),
  ]);

  fill("#cat-table tbody", m.cats.length
    ? m.cats.map((c) => rowOf([[c.category], [int(c.entries), "n"], [signed(c.connects), "n"]]))
    : [rowOf([[m.nodata ? "Not synced yet" : "No entries in this range"]])]);

  const badge = snapField(accts, "badge_connects_per_week"), contracts = snapField(accts, "active_contracts");
  const inv = snapField(accts, "open_invitations"), off = snapField(accts, "open_offers");
  fill("#pipe-cards", [
    card("Viewed by client", m.nodata ? "—" : `${m.viewed} of ${m.sent}`, "Proposals sent in this range"),
    card("Boosted proposals", m.nodata ? "—" : `${m.boostedViewed} of ${m.boosted}`, m.nodata ? "" : `viewed. Boost deposits: ${int(m.deposits)}`),
    card("Average per application", m.appCount ? m.avgApp.toFixed(1) : "—", "Connects, boost deposit not included"),
    card("Availability badge", dash(m.badge, int), badge.value == null ? "Connects in range" : `Connects in range. ${badge.value} per week`),
    card("Active contracts", contracts.value == null ? "—" : String(contracts.value), contracts.value == null ? "Not synced yet" : `Invitations ${inv.value ?? "—"} · Offers ${off.value ?? "—"}. Current`),
  ]);

  renderEarnings(accts);

  $("#notes-text").textContent =
    "Connects come from the Upwork Connects ledger. Spent is every negative entry. Received back is refunds only; free bonus and interview rewards are counted with the Connects you bought. " +
    `The dollar cost uses ${usd(DATA.connect_usd)} per Connect, Upwork's list price, which is an assumption: the price paid for each Connects purchase was not in the data. ` +
    "Earnings cover invoiced billings only; hours logged and not yet invoiced are missing, and pending money is shown separately as of the last read. " +
    "Choosing All accounts adds up every account that has synced; accounts that have not synced are left out and named above, and balances show how many accounts they cover. " +
    "Viewed counts use the proposals sent inside the range. " +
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

function renderDevices(devices) {
  fill("#devices", devices.map((d) => {
    const li = el("li");
    li.append(el("span", "", `${d.name}, added ${prettyDay(d.addedAt.slice(0, 10))}`));
    const b = el("button", "link", "Remove");
    b.type = "button";
    b.setAttribute("aria-label", `Remove the authenticator for ${d.name}`);
    b.addEventListener("click", async () => {
      b.disabled = true;
      const r = await call("remove", { id: d.id });
      if (r.status === 401) { showLock(); return; }
      if (r.body.ok) renderDevices(r.body.devices);
      if (!(await fetchReport())) showLock();
    });
    li.append(b);
    return li;
  }));
}

// ---------- setup ----------
function setup() {
  fill("#f-account", [["all", "All accounts"], ...DATA.accounts.map((a) => [a.id, a.name])].map(([v, t]) => { const o = el("option", "", t); o.value = v; return o; }));
  fill("#f-period", periods().map((p) => { const o = el("option", "", p.label); o.value = p.id; return o; }));
  $("#f-from").min = $("#f-to").min = DATA.connects_from;
  $("#f-from").max = $("#f-to").max = DATA.connects_to;
  $("#f-from").value = DATA.connects_from; $("#f-to").value = DATA.connects_to;
  ["#f-account", "#f-period"].forEach((s) => $(s).addEventListener("change", render));
  ["#f-from", "#f-to"].forEach((s) => $(s).addEventListener("change", () => { if ($(s).value && $(s).validity.valid) render(); }));
  let t; window.addEventListener("resize", () => { clearTimeout(t); t = setTimeout(() => { if (DATA) render(); }, 150); });
}

function showApp(report) {
  DATA = report.data;
  setup();
  renderDevices(report.devices);
  $("#lock").hidden = true; $("#app").hidden = false;
  render();
}
function showLock() {
  DATA = null; $("#app").hidden = true; $("#lock").hidden = false;
  $("#unlock").disabled = false; $("#unlock").textContent = "Unlock"; $("#code").value = ""; $("#code").focus();
}

$("#lock-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const status = $("#lock-status"), btn = $("#unlock"), input = $("#code");
  status.textContent = ""; btn.disabled = true; btn.textContent = "Checking…";
  const r = await call("login", { code: input.value });
  const report = r.body.ok ? await fetchReport() : null;
  if (!report) {
    status.textContent = r.body.error || "The report could not be loaded. Try again.";
    btn.disabled = false; btn.textContent = "Unlock"; input.select();
    return;
  }
  showApp(report);
});

$("#logout").addEventListener("click", async () => { await call("logout"); showLock(); });

// A valid session cookie skips the code.
fetchReport().then((report) => { if (report) showApp(report); });
