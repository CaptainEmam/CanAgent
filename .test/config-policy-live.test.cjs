/* F9 live wiring (production hardening 2026-11-12): the config-secrets chain
 * against the REAL HTTP server (spawned twice on port 0):
 *   1. baseURL policy: plain-http remote REFUSED (config untouched);
 *      host change without confirm REFUSED; with confirmKeyMove ACCEPTED.
 *   2. at-rest sealing: POSTing an apiKey stores "enc1:..." in the FILE
 *      (never plaintext) and /api/state reports hasApiKey + apiKeySealed.
 *   3. migration: a SECOND server boot resolves the sealed key at load
 *      (hasApiKey true again — nothing for the user to re-enter).
 * The user's canagent.config.json is SAVED and RESTORED around the test
 * (the plugins-panel.test.cjs pattern). */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ROOT = path.join(__dirname, "..");
const CONFIG_FILE = path.join(ROOT, "canagent.config.json");
const HAD_CONFIG = fs.existsSync(CONFIG_FILE);
const CONFIG_BACKUP = HAD_CONFIG ? fs.readFileSync(CONFIG_FILE, "utf8") : null;
const restoreConfig = () => {
  if (HAD_CONFIG && CONFIG_BACKUP !== null) fs.writeFileSync(CONFIG_FILE, CONFIG_BACKUP, "utf8");
  else fs.rmSync(CONFIG_FILE, { force: true });
};
if (!HAD_CONFIG) {
  fs.writeFileSync(
    CONFIG_FILE,
    JSON.stringify({ baseURL: "http://localhost:8080/v1", apiKey: "", model: "mock-model" }, null, 2) + "\n",
    "utf8",
  );
}

function boot() {
  const child = spawn(process.execPath, [path.join(ROOT, "dist", "server", "server.js"), "--port", "0"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "test" },
    windowsHide: true,
  });
  let stderrTail = "";
  child.stderr.on("data", (d) => { stderrTail = (stderrTail + d).slice(-1200); });
  const ready = new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("ready timeout — " + stderrTail.slice(-200))), 25_000);
    child.stdout.on("data", (d) => {
      buf += d.toString();
      const port = /CANAGENT_SERVER_READY (\d+)/.exec(buf);
      const tok = /CANAGENT_API_TOKEN ([0-9a-f]+)/.exec(buf);
      if (port && tok) { clearTimeout(timer); resolve({ port: parseInt(port[1], 10), token: tok[1] }); }
    });
    child.on("exit", (c) => { clearTimeout(timer); reject(new Error("server exited early code=" + c + " " + stderrTail.slice(-300))); });
  });
  return { child, ready };
}

async function post(base, auth, body) {
  const r = await fetch(base + "/api/config", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
}

(async () => {
  try {
    // ── boot #1: policy + sealing ──
    const b1 = boot();
    const { port, token } = await b1.ready;
    assert(port > 0, "boot#1: server up on port " + port);
    const base = "http://127.0.0.1:" + port;
    const auth = { "X-CanAgent-Token": token };

    const before = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));

    // (0) seed a key FIRST — the host-change gate only arms when a key is stored
    const r0 = await post(base, auth, { apiKey: "sk-f9-live-test-0123456789" });
    assert(r0.ok === true && r0.hasApiKey === true, "seeding: key stored (hasApiKey true)");
    const seeded = fs.readFileSync(CONFIG_FILE, "utf8"); // baseline for the refusal check

    // (1a) plain http to a remote host — refused, file untouched
    const r1 = await post(base, auth, { baseURL: "http://evil.example.com/v1" });
    assert(r1.ok === false && /cleartext/.test(String(r1.error)), "policy: plain-http remote refused with the cleartext reason");
    const afterRefused = fs.readFileSync(CONFIG_FILE, "utf8");
    assert(afterRefused === seeded, "policy: refused patch left the config file UNTOUCHED");

    // (1b) host change without confirm — refused (stored key would move)
    const r2 = await post(base, auth, { baseURL: "https://api.newhost.example/v1" });
    assert(r2.ok === false && /save again to confirm/.test(String(r2.error)), "policy: host change without confirm refused (stored key would move)");

    // (1c) with confirmKeyMove — accepted
    const r3 = await post(base, auth, { baseURL: "https://api.newhost.example/v1", confirmKeyMove: true });
    assert(r3.ok === true, "policy: host change WITH confirmKeyMove accepted");

    // (2) sealing: the stored key is ENCRYPTED in the file
    const r4 = r0;
    assert(r4.apiKeySealed === true, "sealing: /api/config response carries apiKeySealed=true");
    const stored = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
    assert(typeof stored.apiKey === "string" && stored.apiKey.startsWith("enc1:"), "sealing: the FILE holds enc1:... — never plaintext");
    assert(!fs.readFileSync(CONFIG_FILE, "utf8").includes("sk-f9-live-test"), "sealing: the plaintext key appears NOWHERE in the file");
    const st = await (await fetch(base + "/api/state", { headers: auth })).json();
    assert(st.hasApiKey === true && st.apiKeySealed === true, "sealing: /api/state reports hasApiKey + apiKeySealed");

    b1.child.kill();
    await new Promise((r) => setTimeout(r, 500));

    // ── boot #2: the sealed key RESOLVES at load (transparent migration) ──
    const b2 = boot();
    const { port: port2, token: token2 } = await b2.ready;
    const st2 = await (await fetch("http://127.0.0.1:" + port2 + "/api/state", { headers: { "X-CanAgent-Token": token2 } })).json();
    assert(st2.hasApiKey === true, "migration: a fresh boot RESOLVES the sealed key (hasApiKey true — nothing to re-enter)");
    b2.child.kill();
  } finally {
    restoreConfig(); // restore or remove temporary clean-clone config
  }

  console.log(`\nconfig-policy-live: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  try { restoreConfig(); } catch { /* restore best-effort */ }
  console.error("FATAL", e && e.message);
  process.exit(1);
});
