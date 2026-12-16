// Passkey (WebAuthn) helpers for the sign-in and setup pages. No libraries: the options arrive as base64url JSON
// from /api/upwork and the browser's answer goes back in the same JSON form.
(() => {
  const dec = (s) => { s = String(s).replace(/-/g, "+").replace(/_/g, "/"); s += "=".repeat((4 - (s.length % 4)) % 4); return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer; };
  const enc = (buf) => { let s = ""; new Uint8Array(buf).forEach((b) => { s += String.fromCharCode(b); }); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
  const supported = () => !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);

  async function create(o) {
    const cred = await navigator.credentials.create({ publicKey: {
      ...o, challenge: dec(o.challenge), user: { ...o.user, id: dec(o.user.id) },
      excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: dec(c.id) })),
    } });
    return {
      id: cred.id, rawId: enc(cred.rawId), type: cred.type, authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
      response: { clientDataJSON: enc(cred.response.clientDataJSON), attestationObject: enc(cred.response.attestationObject),
        transports: cred.response.getTransports ? cred.response.getTransports() : [] },
    };
  }

  async function get(o) {
    const a = await navigator.credentials.get({ publicKey: {
      ...o, challenge: dec(o.challenge), allowCredentials: (o.allowCredentials || []).map((c) => ({ ...c, id: dec(c.id) })),
    } });
    return {
      id: a.id, rawId: enc(a.rawId), type: a.type, authenticatorAttachment: a.authenticatorAttachment || undefined,
      clientExtensionResults: a.getClientExtensionResults ? a.getClientExtensionResults() : {},
      response: { clientDataJSON: enc(a.response.clientDataJSON), authenticatorData: enc(a.response.authenticatorData), signature: enc(a.response.signature),
        userHandle: a.response.userHandle ? enc(a.response.userHandle) : undefined },
    };
  }

  const message = (e) => (e && e.name === "NotAllowedError" ? "The passkey prompt was cancelled or timed out. Try again."
    : e && e.name === "InvalidStateError" ? "That passkey is already added on this device."
    : "This device could not use a passkey. Try another device, or use an authenticator app.");

  window.PK = { supported, create, get, message };
})();
