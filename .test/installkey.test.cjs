/* F8 regression (production hardening 2026-11-12): the per-install signing
 * key + its bashguard shield.
 *   - the key is generated once per machine, persists, and is user-private
 *   - HMAC verify is exact (payload byte → false; key swap → false)
 *   - bashguard DENIES install.key outright (reads AND writes): the model
 *     must never reach the key, or run-record signatures are forgeable
 * Pure module tests — key path redirected via CANAGENT_INSTALL_KEY. */
const fs = require("fs");
const os = require("os");
const path = require("path");

const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-installkey-"));
process.env.CANAGENT_INSTALL_KEY = path.join(TMP, "install.key");

const { installKeyPath, getInstallKey, hmacHex, verifyHmacHex } = require("../dist/util/installkey.js");
const { classifyBashCommand } = require("../dist/tools/bashguard.js");

let fails = 0;
const check = (c, n) => { if (!c) fails++; assert(c, n); };

/* ── key lifecycle ── */
check(installKeyPath() === process.env.CANAGENT_INSTALL_KEY, "path: the env override is honored");
const k1 = getInstallKey();
check(Buffer.isBuffer(k1) && k1.length === 32, "key: 32 random bytes");
const k2 = getInstallKey();
check(k1.equals(k2), "key: cached — same key across calls in-process");
check(fs.existsSync(installKeyPath()), "key: persisted to disk");
check(/^[0-9a-f]{64}\n?$/.test(fs.readFileSync(installKeyPath(), "utf8")), "key: file holds the hex form");

/* ── HMAC correctness ── */
const payload = JSON.stringify({ id: "dwf-x", journal: [1, 2, 3] });
const sig = hmacHex(payload);
check(/^[0-9a-f]{64}$/.test(sig), "hmac: 64-hex signature");
check(verifyHmacHex(payload, sig) === true, "hmac: exact payload verifies");
check(verifyHmacHex(payload + " ", sig) === false, "hmac: one-byte payload change → false");
check(verifyHmacHex(payload, "0".repeat(64)) === false, "hmac: wrong signature → false");
check(verifyHmacHex(payload, "short") === false, "hmac: malformed signature → false (no throw)");
check(verifyHmacHex(payload, "") === false, "hmac: empty signature → false");

/* ── bashguard: the key never reaches the model ── */
const deny = (cmd) => classifyBashCommand(cmd, TMP).verdict === "deny";
check(deny('type "%LOCALAPPDATA%\\CanAgent\\install.key"'), "bashguard: reading the key from LOCALAPPDATA is DENIED");
check(deny("cat ~/.canagent/install.key"), "bashguard: reading the key from POSIX home is DENIED");
check(deny("del install.key"), "bashguard: deleting the key is DENIED");
check(deny('powershell -c "Get-Content C:\\x\\install.key"'), "bashguard: powershell read of the key is DENIED");
check(classifyBashCommand("dir install.keys", TMP).verdict !== "deny", "bashguard: a similarly-NAMED file (install.keys) is not false-positived");
check(classifyBashCommand("node build.js", TMP).verdict === "allow", "bashguard: normal commands unaffected");

console.log(fails === 0 ? "\ninstallkey: ALL PASS" : `\ninstallkey: ${fails} FAILING`);
process.exitCode = fails === 0 ? 0 : 1;
