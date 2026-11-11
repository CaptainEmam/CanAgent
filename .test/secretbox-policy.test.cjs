/* F9 regression (production hardening 2026-11-12): at-rest secret sealing +
 * the baseURL change policy.
 *   - secrets: AES-256-GCM under an HKDF-derived install-key subkey; exact
 *     roundtrip; tamper/cross-key/garbage → null (never a throw)
 *   - policy: plain http to a remote host refused (cleartext key+chat); a
 *     host CHANGE while a key is stored requires confirmKeyMove; same-host
 *     and keyless changes pass
 * Pure module tests — key path redirected via CANAGENT_INSTALL_KEY. */
const fs = require("fs");
const os = require("os");
const path = require("path");

const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-secretbox-"));
process.env.CANAGENT_INSTALL_KEY = path.join(TMP, "install.key");

const { sealSecret, openSecret, isSealedSecret, _resetForTests } = require("../dist/util/secretbox.js");
const installkey = require("../dist/util/installkey.js");
const { validateBaseURLChange } = require("../dist/config.js");

let fails = 0;
const check = (c, n) => { if (!c) fails++; assert(c, n); };

/* ── sealing ── */
const secret = "sk-live-abcdef1234567890";
const sealed = sealSecret(secret);
check(isSealedSecret(sealed) && sealed.startsWith("enc1:"), "seal: value is sealed (enc1: prefix)");
check(openSecret(sealed) === secret, "seal: exact roundtrip");
check(!sealed.includes("sk-live"), "seal: the plaintext never appears in the sealed blob");
check(sealSecret(secret) !== sealed, "seal: fresh IV — two sealings differ");
const tampered = sealed.slice(0, -4) + (sealed.endsWith("AAAA") ? "BBBB" : "AAAA");
check(openSecret(tampered) === null, "seal: tampered blob → null (GCM tag)");
check(openSecret("enc1:not-base64!!!") === null, "seal: garbage blob → null");
check(openSecret("enc1:") === null, "seal: empty blob → null");
check(openSecret("sk-live-abcdef1234567890") === null, "seal: a PLAINTEXT value is not openable (wrong API use)");
check(isSealedSecret("enc1:x") === true && isSealedSecret("sk-plain") === false, "seal: prefix detection exact");

/* ── cross-install: a key sealed elsewhere does not open here ── */
const otherKeyDir = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-otherkey-"));
const sealedHere = sealed;
process.env.CANAGENT_INSTALL_KEY = path.join(otherKeyDir, "install.key");
installkey._resetForTests(); // BOTH caches: the root key AND the derived subkey
_resetForTests();
check(openSecret(sealedHere) === null, "cross-install: a blob sealed under ANOTHER install key → null");
check(openSecret(sealSecret("other-machine-secret")) === "other-machine-secret", "cross-install: this install's own sealings still open");
// restore the primary key for the policy tests
process.env.CANAGENT_INSTALL_KEY = path.join(TMP, "install.key");
installkey._resetForTests();
_resetForTests();

/* ── baseURL policy ── */
const ok = (v) => v.ok === true;
const err = (v) => String(v.error || "");
check(ok(validateBaseURLChange("https://api.openai.com/v1", "https://api.openai.com/v1", { hasApiKey: true })), "policy: same host + stored key → allowed");
check(ok(validateBaseURLChange("https://api.openai.com/v1", "https://api.newhost.com/v1", { hasApiKey: true, confirmKeyMove: true })), "policy: host change + confirmKeyMove → allowed");
check(!ok(validateBaseURLChange("https://api.openai.com/v1", "https://api.newhost.com/v1", { hasApiKey: true })), "policy: host change + stored key WITHOUT confirm → REFUSED");
check(err(validateBaseURLChange("https://a.com", "https://b.com", { hasApiKey: true })).includes("save again to confirm"), "policy: the refusal tells the user what confirms it");
check(ok(validateBaseURLChange("https://api.openai.com/v1", "https://api.newhost.com/v1", { hasApiKey: false })), "policy: host change with NO stored key → allowed (nothing to steal)");
check(!ok(validateBaseURLChange("https://api.openai.com/v1", "http://evil.example.com/v1", { hasApiKey: false, confirmKeyMove: true })), "policy: plain http to a REMOTE host refused even keyless+confirmed");
check(!ok(validateBaseURLChange("https://api.openai.com/v1", "http://localhost:1234/v1", { hasApiKey: true })), "policy: a host change to localhost STILL needs confirm (a local listener is a key sink too)");
check(ok(validateBaseURLChange("https://api.openai.com/v1", "http://localhost:1234/v1", { hasApiKey: true, confirmKeyMove: true })), "policy: http LOCALHOST allowed once confirmed (loopback is not cleartext-on-the-wire)");
check(!ok(validateBaseURLChange("https://a.com", "ftp://x.com", { hasApiKey: false })), "policy: non-http(s) scheme refused");
check(!ok(validateBaseURLChange("https://a.com", "not a url", { hasApiKey: false })), "policy: garbage refused");

console.log(fails === 0 ? "\nsecretbox-policy: ALL PASS" : `\nsecretbox-policy: ${fails} FAILING`);
process.exitCode = fails === 0 ? 0 : 1;
