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
    { id: "since", label: `Since ${prettyDay(DATA.history_from || DATA.connects_from)} (earnings, fees, purchases)`, start: DATA.history_from || DATA.connects_from, end },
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
// A Connects top-up shows in the ledger as a plus line. If Upwork's invoices list a purchase of the same size on the same
// day, that line is a purchase, so it can never be counted as a refund.
function ledgerOf(a) {
  if (a._ledger) return a._ledger;
  const buys = (a.purchases || []).map((p) => ({ ...p, used: false }));
  a._ledger = a.ledger.map((x) => {
    if (x.amount > 0 && x.category !== "Purchase") {
      const b = buys.find((p) => !p.used && p.day === x.day && p.connects === x.amount);
      if (b) { b.used = true; return { ...x, category: "Purchase" }; }
    }
    return x;
  });
  return a._ledger;
}

function compute(accts, r) {
  const live = syncedOf(accts);
  const L = live.flatMap((a) => ledgerOf(a)).filter((x) => x.day >= r.start && x.day <= r.end);
  const sum = (rows) => rows.reduce((s, x) => s + Number(x.amount), 0);
  const by = (c) => L.filter((x) => x.category === c);
  const spent = -sum(L.filter((x) => x.amount < 0));
  const refunded = sum(by("Refund"));
  const bought = sum(by("Purchase"));
  const buys = live.flatMap((a) => a.purchases || []).filter((x) => x.day >= r.start && x.day <= r.end);
  const purchasedConnects = buys.reduce((n, x) => n + x.connects, 0);
  const purchasedUsd = buys.reduce((n, x) => n + x.usd, 0);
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
    nodata: live.length === 0, purchasedConnects, purchasedUsd, L, spent, refunded, bought, bonus, added: bought + bonus, net: bought + bonus + refunded - spent,
    appCount: apps.length, avgApp: apps.length ? -sum(apps) / apps.length : 0,
    badge: -sum(by("Availability badge")), deposits: -sum(by("Boost deposit")) - sum(by("Boost charge")),
    sent: props.length, viewed: props.filter((p) => p.viewed).length, boosted: boosted.length, boostedViewed: boosted.filter((p) => p.viewed).length,
    earnings, costUsd, cats: Object.values(cats).sort((a, b) => a.connects - b.connects),
  };
}

// Earnings by month. A table of net earned per account (only when several accounts are shown), then the
// gross / fee / net table with Connects bought, each with a subtotal under it.
function renderEarnings(accts, r) {
  const live = syncedOf(accts);
  const byKey = new Map();
  live.forEach((a) => a.earnings.forEach((e) => { if (!byKey.has(e.key)) byKey.set(e.key, { key: e.key, label: e.label, from: e.from, to: e.to }); }));
  const months = [...byKey.values()].sort((x, y) => x.from.localeCompare(y.from));
  const pick = (key, f) => live.reduce((sum, a) => { const e = a.earnings.find((x) => x.key === key); return sum + (e ? Number(e[f]) : 0); }, 0);
  const th = (t, cls) => el("th", cls || "", t);
  const multi = accts.length > 1;

  $("#earn-acct-wrap").hidden = !multi;
  $("#h-fees").hidden = !multi;
  if (multi) {
    $("#earn-table thead tr").replaceChildren(th("Month"), ...accts.map((a) => th(a.name, "n")), th("Total, net", "n"));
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
    const per = accts.map((a) => (a.synced ? usd(a.earnings.reduce((s, e) => s + e.earned, 0)) : "—"));
    const grand = live.reduce((s, a) => s + a.earnings.reduce((t, e) => t + e.earned, 0), 0);
    const foot = rowOf([["Subtotal, net earned"], ...per.map((t) => [t, "n"]), [usd(grand), "n"]]);
    foot.className = "total";
    fill("#earn-table tbody", [...rows, foot]);
  }

  $("#fees-table thead tr").replaceChildren(th("Month"), th("Gross earnings", "n"), th("Upwork fee", "n"), th("Net earned", "n"), th("Connects bought", "n"), th("Connects cost", "n"));
  if (!live.length) { fill("#fees-table tbody", [rowOf([["Not synced yet"], ["—", "n"], ["—", "n"], ["—", "n"], ["—", "n"], ["—", "n"]])]); return; }
  const sum = (list, f) => list.reduce((n, mo) => n + pick(mo.key, f), 0);
  const line = (label, list, cls) => {
    const tr = rowOf([[label], [usd(sum(list, "billed")), "n"], [usd(-sum(list, "fee")), "n"], [usd(sum(list, "earned")), "n"], [int(sum(list, "connects_bought")), "n"], [usd(sum(list, "connects_cost")), "n"]]);
    if (cls) tr.className = cls;
    return tr;
  };
  const rows = months.map((mo) => line(mo.label, [mo]));
  const inRange = months.filter((mo) => mo.from >= r.start && mo.to <= r.end);
  const tail = [line("Subtotal, all months shown", months, "total")];
  if (inRange.length && inRange.length < months.length) tail.push(line(`Subtotal, selected period (${inRange.length} month${inRange.length > 1 ? "s" : ""})`, inRange, "total sub"));
  fill("#fees-table tbody", [...rows, ...tail]);
}

// ---------- Connects balance movement ----------
function renderBalance(accts, r, m) {
  const live = syncedOf(accts), tb = $("#bal-table tbody"), note = $("#bal-note");
  if (!live.length) { fill("#bal-table tbody", [rowOf([["Not synced yet"], ["—", "n"]])]); note.textContent = ""; return; }
  const L = live.flatMap((a) => ledgerOf(a));
  const inR = L.filter((x) => x.day >= r.start && x.day <= r.end);
  const sum = (rows, f) => rows.filter(f).reduce((s, x) => s + Number(x.amount), 0);
  const cat = (c) => sum(inR, (x) => x.category === c);
  const rows = [
    ["Purchased", cat("Purchase")], ["Free bonus and interview rewards", cat("Free bonus") + cat("Interview reward")], ["Refunded", cat("Refund")],
    ["Applications", cat("Application")], ["Boost deposits and charges", cat("Boost deposit") + cat("Boost charge")], ["Availability badge", cat("Availability badge")], ["Other", cat("Other")],
  ];
  const net = rows.reduce((s, x) => s + x[1], 0);
  const bals = live.map((a) => a.snapshot && a.snapshot.connects_balance);
  const haveBal = bals.every((b) => b != null);
  const now = haveBal ? bals.reduce((s, b) => s + b, 0) : null;
  const after = L.filter((x) => x.day > r.end).reduce((s, x) => s + Number(x.amount), 0);
  const closing = now == null ? null : now - after;
  const canOpen = closing != null && r.start >= DATA.connects_from;
  const out = [];
  if (canOpen) out.push(rowOf([["Opening balance"], [int(closing - net), "n"]]));
  rows.forEach(([label, v]) => { const tr = rowOf([[label], [signed(v), "n"]]); if (v < 0) tr.className = "neg"; out.push(tr); });
  const tot = rowOf([["Net movement"], [signed(net), "n"]]); tot.className = "total sub"; out.push(tot);
  if (canOpen) { const c = rowOf([[r.end >= DATA.connects_to ? "Closing balance (matches Upwork)" : "Closing balance"], [int(closing), "n"]]); c.className = "total"; out.push(c); }
  fill("#bal-table tbody", out);
  const bits = ["Every Connects line counts once: a top-up is a purchase, never a refund."];
  if (!canOpen) bits.push(r.start < DATA.connects_from ? `Opening and closing balances need the full history, which starts ${prettyDay(DATA.connects_from)}.` : "Balances show once every synced account's balance is known.");
  if (live.length < accts.length) bits.push("Accounts that are not synced are left out.");
  note.textContent = bits.join(" ");
}

// ---------- earnings by client ----------
function renderClients(accts, r) {
  const live = syncedOf(accts), th = (t, c) => el("th", c || "", t);
  const mon = new Map();
  live.forEach((a) => a.earnings.forEach((e) => { if (!mon.has(e.key)) mon.set(e.key, e); }));
  const all = live.flatMap((a) => (a.clients || []).map((c) => ({ ...c, account: a.name })));
  const multi = accts.length > 1;
  const inRange = all.filter((c) => { const e = mon.get(c.key); return e && e.from >= r.start && e.to <= r.end; });
  const money = (v) => (v == null ? "—" : usd(v));
  $("#client-table thead tr").replaceChildren(th("Client"), ...(multi ? [th("Account")] : []), th("Gross earnings", "n"), th("Upwork fee", "n"), th("Net earned", "n"), th("Share of net", "n"));
  if (!live.length) { fill("#client-table tbody", [rowOf([["Not synced yet"]])]); }
  else if (!inRange.length) { fill("#client-table tbody", [rowOf([["No complete month with earnings in this range"]])]); }
  else {
    const g = new Map();
    inRange.forEach((c) => { const k = c.client + "|" + (multi ? c.account : ""); const o = g.get(k) || { client: c.client, account: c.account, billed: 0, fee: 0, earned: 0, known: true }; if (c.billed == null) o.known = false; else { o.billed += c.billed; o.fee += c.fee; } o.earned += c.earned; g.set(k, o); });
    const list = [...g.values()].sort((x, y) => y.earned - x.earned);
    const total = list.reduce((s, x) => s + x.earned, 0);
    const rows = list.map((x) => rowOf([[x.client], ...(multi ? [[x.account]] : []), [x.known ? money(x.billed) : "—", "n"], [x.known ? money(-x.fee) : "—", "n"], [usd(x.earned), "n"], [total ? `${(x.earned / total * 100).toFixed(1)}%` : "—", "n"]]));
    const allKnown = list.every((x) => x.known);
    const foot = rowOf([["Total"], ...(multi ? [[""]] : []), [allKnown ? usd(list.reduce((s, x) => s + x.billed, 0)) : "—", "n"], [allKnown ? usd(-list.reduce((s, x) => s + x.fee, 0)) : "—", "n"], [usd(total), "n"], ["100%", "n"]]);
    foot.className = "total";
    fill("#client-table tbody", [...rows, foot]);
  }
  // by month
  const clients = [...new Set(all.map((c) => c.client))].sort();
  const months = [...mon.values()].sort((x, y) => x.from.localeCompare(y.from));
  $("#client-month-table thead tr").replaceChildren(th("Month"), ...clients.map((c) => th(c, "n")), th("Total, net", "n"));
  if (!live.length || !clients.length) { fill("#client-month-table tbody", [rowOf([[live.length ? "No client detail yet" : "Not synced yet"]])]); return; }
  const cell = (key, c) => all.filter((x) => x.key === key && x.client === c).reduce((s, x) => s + x.earned, 0);
  const body = months.map((mo) => { const vals = clients.map((c) => cell(mo.key, c)); return rowOf([[mo.label], ...vals.map((v) => [v ? usd(v) : "—", "n"]), [usd(vals.reduce((s, v) => s + v, 0)), "n"]]); });
  const totals = clients.map((c) => months.reduce((s, mo) => s + cell(mo.key, c), 0));
  const foot = rowOf([["Subtotal"], ...totals.map((v) => [usd(v), "n"]), [usd(totals.reduce((s, v) => s + v, 0)), "n"]]);
  foot.className = "total";
  fill("#client-month-table tbody", [...body, foot]);
}

// ---------- last synced ----------
// "Last synced" is shown in India time (IST), whatever time zone the browser is in.
const IST = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const stamp = (iso) => `${IST.format(new Date(iso)).replace(",", ",")} IST`;
const agoText = (iso) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 2 ? "just now" : m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
function renderSynced(accts) {
  const when = (a) => (a.synced ? "" : "balances only, ") + `${stamp(a.synced_at)} (${agoText(a.synced_at)})`;
  if (accts.length === 1) {
    const a = accts[0];
    $("#synced").textContent = a.synced_at ? `Last synced: ${when(a)}` : "Never synced";
    return;
  }
  $("#synced").textContent = "Last synced · " + accts.map((a) => `${a.name}: ${a.synced_at ? when(a) : "never"}`).join(" · ");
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
  renderSynced(accts);

  const notes = [];
  const waiting = accts.filter((a) => !a.synced);
  if (waiting.length) notes.push(`No synced Connects or earnings yet for ${names(waiting)}. They appear once Upwork Hub syncs that account.`);
  if (!m.nodata && r.start < DATA.connects_from) notes.push(`Connects history in this report starts ${prettyDay(DATA.connects_from)}; earlier days are not counted.`);
  if (!m.nodata && !m.earnings) notes.push("Upwork reports earnings by calendar month. This range has no complete month, so earnings show as a dash.");
  else if (m.earnings) notes.push(`Earnings cover ${m.earnings.months} complete calendar month${m.earnings.months > 1 ? "s" : ""} inside this range.`);
  const n = $("#notice"); n.hidden = !notes.length; n.textContent = notes.join(" ");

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
    card("Connects used, net of refunds", m.nodata ? "—" : int(m.spent - m.refunded), m.nodata ? "Not synced yet" : `Spent minus refunded, worth ${usd(m.costUsd)} at ${usd(DATA.connect_usd)} each. Cash paid is Connects purchased`),
    card("Connects purchased", m.nodata ? "—" : usd(m.purchasedUsd), m.nodata ? "Not synced yet" : `${int(m.purchasedConnects)} Connects bought in range, at the price on Upwork's invoices`),
    card("Pending release", pend.value == null ? "—" : usd(pend.value), pendG.value == null ? (pend.value == null ? "Not synced yet" : "Current, not filtered") : `${usd(pendG.value)} gross. Current, not filtered`),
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

  renderEarnings(accts, r);
  renderBalance(accts, r, m);
  renderClients(accts, r);

  $("#notes-text").textContent =
    "Connects come from the Upwork Connects ledger. Spent is every negative entry. Received back is refunds only; free bonus and interview rewards are counted with the Connects you bought. " +
    `The dollar cost uses ${usd(DATA.connect_usd)} per Connect, Upwork's list price, which is an assumption: the price paid for each Connects purchase was not in the data. ` +
    "Earnings cover invoiced billings only; hours logged and not yet invoiced are missing, and pending money is shown separately as of the last read. " +
    "The Connects balance movement counts every line once: purchases, free Connects, refunds and what was spent add up to the change in balance. Clients come from each month's earnings. Choosing All accounts adds up every account that has synced; accounts that have not synced are left out and named above, and balances show how many accounts they cover. " +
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
    li.append(el("span", "", `${d.name} (${d.type === "passkey" ? "passkey" : "authenticator app"}), added ${prettyDay(d.addedAt.slice(0, 10))}`));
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

// ---------- collapsible sections (open/closed is remembered in this browser) ----------
const SEC_KEY = "upwork-sections";
const secState = () => { try { return JSON.parse(localStorage.getItem(SEC_KEY) || "{}"); } catch { return {}; } };
function setupSections() {
  const st = secState();
  document.querySelectorAll("details.sec").forEach((d) => {
    if (st[d.dataset.sec] === false) d.open = false;
    d.addEventListener("toggle", () => { try { const o = secState(); o[d.dataset.sec] = d.open; localStorage.setItem(SEC_KEY, JSON.stringify(o)); } catch { /* storage unavailable */ } });
  });
  const all = (open) => document.querySelectorAll("details.sec").forEach((d) => { d.open = open; });
  $("#expand-all").addEventListener("click", () => all(true));
  $("#collapse-all").addEventListener("click", () => all(false));
}

// ---------- setup ----------
function setup() {
  fill("#f-account", [["all", "All accounts"], ...DATA.accounts.map((a) => [a.id, a.name])].map(([v, t]) => { const o = el("option", "", t); o.value = v; return o; }));
  fill("#f-period", periods().map((p) => { const o = el("option", "", p.label); o.value = p.id; return o; }));
  $("#f-from").min = $("#f-to").min = DATA.history_from || DATA.connects_from;
  $("#f-from").max = $("#f-to").max = DATA.connects_to;
  $("#f-from").value = DATA.connects_from; $("#f-to").value = DATA.connects_to;
  ["#f-account", "#f-period"].forEach((s) => $(s).addEventListener("change", render));
  ["#f-from", "#f-to"].forEach((s) => $(s).addEventListener("change", () => { if ($(s).value && $(s).validity.valid) render(); }));
  let t; window.addEventListener("resize", () => { clearTimeout(t); t = setTimeout(() => { if (DATA) render(); }, 150); });
}

let sectionsReady = false;
function showApp(report) {
  DATA = report.data;
  setup();
  if (!sectionsReady) { setupSections(); sectionsReady = true; }
  renderDevices(report.devices);
  $("#lock").hidden = true; $("#app").hidden = false;
  render();
}
function showLock() {
  DATA = null; $("#app").hidden = true; $("#lock").hidden = false;
  $("#unlock").disabled = false; $("#unlock").textContent = "Unlock"; $("#code").value = ""; $("#code").focus();
}

$("#pk-login").addEventListener("click", async () => {
  const status = $("#lock-status"), btn = $("#pk-login");
  status.textContent = "";
  if (!window.PK || !PK.supported()) { status.textContent = "This browser cannot use passkeys. Use your authenticator code."; return; }
  btn.disabled = true;
  try {
    const o = await call("login-passkey-options");
    if (!o.body.ok) { status.textContent = o.body.error || "Could not start sign-in."; return; }
    const response = await PK.get(o.body.options);
    const f = await call("login-passkey-finish", { challengeId: o.body.challengeId, response });
    const report = f.body.ok ? await fetchReport() : null;
    if (!report) { status.textContent = f.body.error || "The report could not be loaded. Try again."; return; }
    showApp(report);
  } catch (e) { status.textContent = PK.message(e); } finally { btn.disabled = false; }
});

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
