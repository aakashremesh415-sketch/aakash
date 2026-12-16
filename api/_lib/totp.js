// Time-based one-time passwords (RFC 6238, SHA-1, 6 digits, 30 s) as used by Google Authenticator,
// Microsoft Authenticator, Authy, 1Password and similar apps.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const PERIOD = 30;

export function base32(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function unbase32(text) {
  let bits = 0, value = 0;
  const out = [];
  for (const ch of String(text).toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    value = (value << 5) | ALPHABET.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newSecret = () => randomBytes(20);

export function hotp(secret, counter, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", secret).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, "0");
}

export const stepOf = (ms = Date.now()) => Math.floor(ms / 1000 / PERIOD);

/**
 * The time step a code belongs to (within ±`window` steps of now), or null.
 * `after` rejects steps already used, so a code works once.
 */
export function verifyTotp(secret, code, { now = Date.now(), window = 1, after = -1 } = {}) {
  const given = Buffer.from(String(code || "").replace(/\s/g, ""));
  if (!/^\d{6}$/.test(given.toString())) return null;
  const current = stepOf(now);
  let hit = null;
  for (let s = current - window; s <= current + window; s++) {
    const want = Buffer.from(hotp(secret, s));
    if (timingSafeEqual(given, want) && s > after) hit = s;
  }
  return hit;
}

export function otpauthUri(secret, label, issuer = "Aakash Remesh Upwork") {
  const q = new URLSearchParams({ secret: base32(secret), issuer, algorithm: "SHA1", digits: "6", period: String(PERIOD) });
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(label)}?${q.toString()}`;
}
