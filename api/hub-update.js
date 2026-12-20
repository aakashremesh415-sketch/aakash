// /hub-update/<file> — Upwork Hub's update feed, for approved licences only.
// The releases live in a private GitHub repo; this endpoint holds the one read-only token (GH_RELEASES_TOKEN) so that no
// PC ever does. latest.yml is passed through; the installer is a short-lived redirect to GitHub's own download link.
import { clientIp, json, limited } from "./_lib/http.js";
import * as A from "./_lib/upwork-auth.js";
import * as L from "./_lib/hub-license.js";

const REPO = "aakashremesh415-sketch/upwork-hub-releases";
let ghFetch = (url, opt) => fetch(url, opt);
/** Tests inject a fake GitHub. */
export function useGithub(fn) { ghFetch = fn; }
const gh = (path, accept, token) => ghFetch(`https://api.github.com/repos/${REPO}${path}`, {
  headers: { authorization: `Bearer ${token}`, accept, "x-github-api-version": "2022-11-28", "user-agent": "aakashremesh-hub-update" }, redirect: "manual" });

export async function GET(req) {
  const ip = clientIp(req);
  if (limited("hub-update", ip, 60)) return json(429, { ok: false, error: "Too many requests." });
  if (!A.configured()) return json(503, { ok: false });
  const v = await L.verify(req.headers.get("x-license") || "", ip);
  if (!v.ok) return json(401, { ok: false, error: v.error || "Not licensed." });
  // Strip anything that is not part of a token (a pasted token can carry a hidden byte-order mark or a newline).
  const token = (process.env.GH_RELEASES_TOKEN || "").replace(/[^A-Za-z0-9_]/g, "");
  if (!token) return json(503, { ok: false, error: "Updates are not set up yet." });
  const file = new URL(req.url).searchParams.get("f") || "";
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(file)) return json(400, { ok: false, error: "Bad file name." });
  const rel = await gh("/releases/latest", "application/vnd.github+json", token);
  if (!rel.ok) return json(502, { ok: false, error: "Could not read the releases." });
  const asset = ((await rel.json()).assets || []).find((a) => a.name === file);
  if (!asset) return json(404, { ok: false, error: "No such file." });
  const dl = await gh(`/releases/assets/${asset.id}`, "application/octet-stream", token);
  const where = dl.headers.get("location");
  if (!where) return json(502, { ok: false, error: "Could not fetch the file." });
  if (file === "latest.yml") {
    const body = await ghFetch(where);
    return new Response(await body.text(), { status: 200, headers: { "content-type": "text/yaml; charset=utf-8", "cache-control": "no-store" } });
  }
  return new Response(null, { status: 302, headers: { location: where, "cache-control": "no-store" } });
}
