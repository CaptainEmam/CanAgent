/* PLUGINS SETTINGS PANEL — API + live reload contract against the REAL
 * HTTP server (spawned on port 0):
 *   GET /api/plugins  → every plugin with its OWN active flag + native ones
 *   POST /api/config  → full explicit allow array accepted (per-plugin
 *                       checkboxes), persisted, and honored by a reload
 * The user's canagent.config.json is SAVED and RESTORED around the test. */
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

(async () => {
  const child = spawn(process.execPath, [path.join(ROOT, "dist", "server", "server.js"), "--port", "0"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "test" },
    windowsHide: true,
  });
  let stderrTail = "";
  child.stderr.on("data", (d) => { stderrTail = (stderrTail + d).slice(-1500); });

  try {
    // wait for the ready line (+ the F3 API token — this test is a NON-browser
    // client, so it authenticates with X-CanAgent-Token like any script)
    const { port, token } = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("server ready line timeout — " + stderrTail.slice(-200))), 20_000);
      child.stdout.on("data", (d) => {
        buf += d.toString();
        const ready = /CANAGENT_SERVER_READY (\d+)/.exec(buf);
        const tok = /CANAGENT_API_TOKEN ([0-9a-f]+)/.exec(buf);
        if (ready && tok) { clearTimeout(timer); resolve({ port: parseInt(ready[1], 10), token: tok[1] }); }
      });
      child.on("exit", (c) => { clearTimeout(timer); reject(new Error("server exited early code=" + c + " " + stderrTail.slice(-300))); });
    });
    assert(port > 0, `server booted on port ${port}`);
    const base = `http://127.0.0.1:${port}`;
    const auth = { "X-CanAgent-Token": token };

    // (a) GET /api/plugins — the full catalog with per-plugin active flags
    const r1 = await fetch(`${base}/api/plugins`, { headers: auth });
    const d1 = await r1.json();
    assert(Array.isArray(d1.plugins) && d1.plugins.length >= 10, `catalog lists all discoverable first-party plugins (got ${d1.plugins && d1.plugins.length})`);
    const doc = d1.plugins.find((p) => p.name === "canagent-guide");
    assert(doc && doc.servers === 0 && doc.kind === "skills", "canagent-guide listed as a skills plugin (no MCP servers)");
    const browser = d1.plugins.find((p) => p.name === "browser");
    const computer = d1.plugins.find((p) => p.name === "computer");
    assert(browser && browser.kind === "native" && browser.tools === 9, `native browser plugin listed (9 tools, got ${browser && browser.tools})`);
    assert(computer && computer.kind === "native" && computer.tools === 7, `native computer plugin listed (7 tools, got ${computer && computer.tools})`);
    assert(typeof d1.allowAll === "boolean" && Array.isArray(d1.skipped), "allowAll flag + skipped reasons present");
    // ACTIVE FLAGS MIRROR THE USER'S LIVE CONFIG (the panel is the truth —
    // the user may have trimmed the list from the UI at any time)
    for (const p of d1.plugins) {
      const expected = d1.allowAll ? true : d1.allow.includes(p.name);
      if (p.active !== expected) {
        assert(false, `active flag consistent for ${p.name} (got ${p.active}, expected ${expected})`);
      }
    }
    assert(d1.plugins.every((p) => p.active === (d1.allowAll ? true : d1.allow.includes(p.name))), "every active flag mirrors the user's allow list");

    // (b) per-plugin toggle: write an EXPLICIT partial list (2 checkboxes)
    const r2 = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ plugins: { enabled: true, allow: ["canagent-guide", "browser"] } }),
    });
    const d2 = await r2.json();
    assert(d2.ok === true, "POST /api/config accepts the explicit plugins allow array");

    // (c) the panel read-back honors it EXACTLY (individual switches)
    const r3 = await fetch(`${base}/api/plugins`, { headers: auth });
    const d3 = await r3.json();
    const act = (n) => (d3.plugins.find((p) => p.name === n) || {}).active;
    assert(act("canagent-guide") === true, "canagent-guide → active (checked)");
    assert(act("browser") === true, "browser → active (checked)");
    assert(act("canagent-pdf") === false, "canagent-pdf → INACTIVE (unchecked)");
    assert(act("computer") === false, "computer → INACTIVE (unchecked)");
    const persisted = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
    assert(Array.isArray(persisted.plugins.allow) && persisted.plugins.allow.length === 2, "config file persisted the explicit array");

    // (d) empty allow = NOTHING active (the all-unchecked panel state)
    const r4 = await fetch(`${base}/api/config`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ plugins: { enabled: true, allow: [] } }),
    });
    assert((await r4.json()).ok === true, "empty allow accepted (every checkbox off)");
    const r5 = await fetch(`${base}/api/plugins`, { headers: auth });
    const d5 = await r5.json();
    assert(d5.plugins.every((p) => p.active === false), "empty allow → every plugin inactive");
  } finally {
    restoreConfig(); // restore or remove temporary clean-clone config
    child.kill();
  }

  console.log(`\nplugins-panel.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  try { restoreConfig(); } catch { /* restore best-effort */ }
  console.error("FATAL", e);
  process.exit(1);
});
