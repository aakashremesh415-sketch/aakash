(() => {
  const $ = (s) => document.querySelector(s);
  const IST = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  const when = (t) => (t ? IST.format(new Date(t)) + " IST" : "never");
  const day = (t) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }).format(new Date(t));
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 2 ? "just now" : m < 120 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
  const api = async (body) => { const r = await fetch("/api/hub-license", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); let j = {}; try { j = await r.json(); } catch {} j.http = r.status; return j; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const say = (id, t) => { $(id).textContent = t || ""; };

  function button(label, cls, fn) { const b = el("button", `btn btn--sm ${cls || ""}`, label); b.type = "button"; b.addEventListener("click", async () => { b.disabled = true; await fn(); b.disabled = false; }); return b; }
  async function op(licenceId, deviceId, o, months) {
    const r = await api({ action: "admin-op", licenceId, deviceId, op: o, months });
    say("#s-main", r.ok ? "Saved." : r.error || "Something went wrong.");
    await refresh();
  }

  function deviceBlock(lic, d, withActions) {
    const box = el("div", "lic__dev");
    const top = el("div", "lic__top");
    top.append(el("b", "", d.computer || "Unknown PC"), el("span", `tag ${d.status === "approved" ? "tag--ok" : d.status === "denied" ? "tag--bad" : "tag--wait"}`, d.status === "pending" ? "waiting for approval" : d.status));
    box.append(top, el("div", "muted", `IP ${d.lastIp || "?"} · first seen ${when(d.firstSeen)} · last seen ${when(d.lastSeen)} (${ago(d.lastSeen)})`));
    if ((d.ips || []).length) {
      const det = el("details"); det.append(el("summary", "", `${d.ips.length} IP address${d.ips.length > 1 ? "es" : ""} seen`));
      const ul = el("ul"); for (const i of d.ips) ul.append(el("li", "", `${i.ip}: ${i.n} time${i.n > 1 ? "s" : ""}, last ${when(i.last)}`)); det.append(ul); box.append(det);
    }
    if (withActions) {
      const a = el("div", "lic__acts");
      if (d.status !== "approved") a.append(button("Approve", "", () => op(lic.id, d.id, "approve")));
      if (d.status === "pending") a.append(button("Deny", "btn--bad", () => op(lic.id, d.id, "deny")));
      if (d.status !== "pending") a.append(button("Remove PC", "btn--ghost", () => op(lic.id, d.id, "remove")));
      box.append(a);
    }
    return box;
  }

  function render(list) {
    const pend = $("#pending"), all = $("#list"); pend.replaceChildren(); all.replaceChildren();
    let n = 0;
    for (const lic of list) for (const d of lic.devices) if (d.status === "pending") {
      n++; const row = el("div", "lic__row"); row.append(el("div", "lic__top", `${lic.name}`), deviceBlock(lic, d, true)); pend.append(row);
    }
    if (!n) pend.append(el("p", "muted", "Nothing waiting."));
    $("#pend-n").textContent = String(n);
    if (!list.length) all.append(el("p", "muted", "No licences yet."));
    for (const lic of list) {
      const expired = lic.expiresAt < Date.now(), row = el("div", "lic__row"), top = el("div", "lic__top");
      top.append(el("b", "", lic.name), el("span", `tag ${lic.revoked || expired ? "tag--bad" : "tag--ok"}`, lic.revoked ? "revoked" : expired ? "expired" : "active"),
        el("span", "muted", `key …${lic.hint} · ${lic.devices.length}/${lic.maxDevices} PCs · ${expired ? "expired" : "expires"} ${day(lic.expiresAt)}${lic.email ? " · " + lic.email : ""}`));
      row.append(top);
      for (const d of lic.devices) row.append(deviceBlock(lic, d, false));
      const a = el("div", "lic__acts");
      a.append(button("Renew +1 year", "", () => op(lic.id, "", "renew", 12)), button("Renew +6 months", "btn--ghost", () => op(lic.id, "", "renew", 6)));
      a.append(lic.revoked ? button("Restore", "btn--ghost", () => op(lic.id, "", "restore")) : button("Revoke", "btn--bad", () => { if (confirm(`Revoke ${lic.name}? Their PCs stop working at the next check.`)) return op(lic.id, "", "revoke"); }));
      a.append(button("Delete", "btn--bad", () => { if (confirm(`Delete ${lic.name} and all its PCs?`)) return op(lic.id, "", "delete"); }));
      row.append(a); all.append(row);
    }
  }

  async function refresh() {
    const r = await api({ action: "admin-list" });
    if (r.http === 401 || r.http === 403) { $("#signin").hidden = false; $("#app").hidden = true; if (r.http === 403) say("#s-lock", r.error); return; }
    $("#signin").hidden = true; $("#app").hidden = false;
    render(r.licences || []);
  }

  $("#new").addEventListener("submit", async (e) => {
    e.preventDefault(); say("#s-new", "");
    const r = await api({ action: "admin-create", name: $("#n-name").value, email: $("#n-email").value, months: +$("#n-months").value, maxDevices: +$("#n-max").value });
    if (!r.ok) { say("#s-new", r.error || "Something went wrong."); return; }
    $("#made-key").textContent = r.key; $("#made").hidden = false; $("#new").reset(); $("#n-months").value = 12; $("#n-max").value = 2;
    await refresh();
  });
  $("#copy").addEventListener("click", async () => { try { await navigator.clipboard.writeText($("#made-key").textContent); say("#s-new", "Copied."); } catch { say("#s-new", "Select the key and copy it."); } });
  const site = async (action, extra = {}) => { const r = await fetch("/api/upwork", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) }); let b = {}; try { b = await r.json(); } catch {} return b; };
  $("#pk-login").addEventListener("click", async () => {
    const btn = $("#pk-login"); say("#s-lock", "");
    if (!window.PK || !PK.supported()) { say("#s-lock", "This browser cannot use passkeys."); return; }
    btn.disabled = true;
    try {
      const o = await site("login-passkey-options");
      if (!o.ok) { say("#s-lock", o.error || "Could not start sign-in."); return; }
      const f = await site("login-passkey-finish", { challengeId: o.challengeId, response: await PK.get(o.options) });
      if (!f.ok) { say("#s-lock", f.error || "Sign-in failed."); return; }
      await refresh();
    } catch (e) { say("#s-lock", PK.message(e)); } finally { btn.disabled = false; }
  });
  refresh();
  setInterval(refresh, 60000);
})();
