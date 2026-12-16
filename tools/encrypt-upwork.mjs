// Encrypts the Upwork report data for the server (api/_lib/upwork-data.enc.json).
//   UPWORK_SECRET='<server secret>' node tools/encrypt-upwork.mjs <data.json>
// UPWORK_SECRET is the same value set in Vercel. Only the server (and this tool) can open the file.
import { readFileSync, writeFileSync } from "node:fs";
import { createCipheriv, createHash, randomBytes } from "node:crypto";

const [input, out = "api/_lib/upwork-data.enc.json"] = process.argv.slice(2);
const secret = process.env.UPWORK_SECRET || "";
if (!input || secret.length < 24) { console.error("usage: UPWORK_SECRET=<24+ chars> node tools/encrypt-upwork.mjs <data.json> [out]"); process.exit(1); }

const key = createHash("sha256").update(`${secret}:upwork-data`).digest();
const iv = randomBytes(12);
const c = createCipheriv("aes-256-gcm", key, iv);
const data = Buffer.concat([c.update(readFileSync(input, "utf8"), "utf8"), c.final()]);
writeFileSync(out, JSON.stringify({ v: 1, data: Buffer.concat([iv, c.getAuthTag(), data]).toString("base64url") }));
console.log(`wrote ${out}`);
