// Encrypts the Upwork report data for /upwork.
//   UPWORK_PW='<password>' node tools/encrypt-upwork.mjs <data.json> [out=upwork/data.enc.json]
// The password is read from the environment only and is never written to disk or the repo.
// Format: PBKDF2-SHA256 (600k iterations) -> AES-256-GCM. The page decrypts it in the browser.
import { readFileSync, writeFileSync } from "node:fs";
import { webcrypto as crypto } from "node:crypto";

const [input, out = "upwork/data.enc.json"] = process.argv.slice(2);
const password = process.env.UPWORK_PW;
if (!input || !password) { console.error("usage: UPWORK_PW=... node tools/encrypt-upwork.mjs <data.json> [out]"); process.exit(1); }

const ITER = 600000;
const b64 = (u8) => Buffer.from(u8).toString("base64");
const salt = crypto.getRandomValues(new Uint8Array(16));
const iv = crypto.getRandomValues(new Uint8Array(12));
const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: ITER, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(readFileSync(input, "utf8")));
writeFileSync(out, JSON.stringify({ v: 1, kdf: "PBKDF2-SHA256", iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(new Uint8Array(ct)) }));
console.log(`wrote ${out} (${ct.byteLength} bytes encrypted)`);
