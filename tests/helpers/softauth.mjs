// A software passkey for tests: makes a P-256 key pair and answers registration and sign-in the way a real
// authenticator does ("none" attestation, user verified), so the server's WebAuthn checks run for real.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const b64u = (b) => Buffer.from(b).toString("base64url");
const head = (major, n) => (n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
const text = (s) => { const b = Buffer.from(s); return Buffer.concat([head(3, b.length), b]); };
const bytes = (b) => Buffer.concat([head(2, b.length), b]);
const int = (n) => (n >= 0 ? head(0, n) : head(1, -1 - n));
const map = (pairs) => Buffer.concat([head(5, pairs.length), ...pairs.flat()]);

export function softAuthenticator(rpId, origin) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const credId = randomBytes(32);
  let counter = 0;
  const cose = map([[int(1), int(2)], [int(3), int(-7)], [int(-1), int(1)], [int(-2), bytes(Buffer.from(jwk.x, "base64url"))], [int(-3), bytes(Buffer.from(jwk.y, "base64url"))]]);
  const rpHash = createHash("sha256").update(rpId).digest();
  const clientData = (type, challenge, o = origin) => Buffer.from(JSON.stringify({ type, challenge, origin: o, crossOrigin: false }));
  return {
    id: b64u(credId),
    register(options, o) {
      const authData = Buffer.concat([rpHash, Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), Buffer.from([credId.length >> 8, credId.length & 255]), credId, cose]);
      const att = map([[text("fmt"), text("none")], [text("attStmt"), map([])], [text("authData"), bytes(authData)]]);
      return { id: b64u(credId), rawId: b64u(credId), type: "public-key", clientExtensionResults: {},
        response: { clientDataJSON: b64u(clientData("webauthn.create", options.challenge, o)), attestationObject: b64u(att), transports: ["internal"] } };
    },
    authenticate(options, o) {
      counter += 1;
      const cd = clientData("webauthn.get", options.challenge, o);
      const cnt = Buffer.alloc(4); cnt.writeUInt32BE(counter);
      const authData = Buffer.concat([rpHash, Buffer.from([0x05]), cnt]);
      const signature = sign("sha256", Buffer.concat([authData, createHash("sha256").update(cd).digest()]), { key: privateKey, dsaEncoding: "der" });
      return { id: b64u(credId), rawId: b64u(credId), type: "public-key", clientExtensionResults: {},
        response: { clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(signature) } };
    },
  };
}
