/* F10 regression (production hardening 2026-11-12): the MCP/plugin trust
 * model.
 *   1. env: a spawned plugin server NO LONGER inherits the host environment —
 *      only a minimal OS-runtime allowlist + the manifest's own (filtered)
 *      entries; secrets (AGENT_API_KEY, CANAGENT_SERVER_TOKEN) never cross.
 *   2. tool gate: EVERY MCP tool carries needsPermission "mcp" — the old
 *      name-regex let the plugin author decide the gate (read_run_command
 *      ran unattended).
 *   3. server identity: stable hash of command+args; edits re-ask.
 *   4. first-run approval: NO approval channel → servers DENIED, not spawned
 *      (default-deny even for allow-listed plugins); an approving channel
 *      sees the exact identity.
 * Pure modules over dist — a fake plugin manifest is built in a temp root;
 * nothing is spawned except through an explicit failing command. */
const fs = require("fs");
const os = require("os");
const path = require("path");

const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-plugin-trust-"));
process.env.CANAGENT_INSTALL_KEY = path.join(TMP, "install.key");

const { childEnv } = require("../dist/plugins/mcp.js");
const { serverIdentity, mcpToolSpec, PluginHost } = require("../dist/plugins/index.js");
const { loadPlugins } = require("../dist/plugins/loader.js");

let fails = 0;
const check = (c, n) => { if (!c) fails++; assert(c, n); };

/* ── 1. childEnv: the allowlist is the boundary ── */
process.env.AGENT_API_KEY = "sk-LEAK-PROBE";
process.env.CANAGENT_SERVER_TOKEN = "tok-LEAK-PROBE";
process.env.NODE_OPTIONS = "--require=pwned.js";
process.env.PATH = process.env.PATH || "C:\\Windows";
const env = childEnv({ MY_PLUGIN_FLAG: "1", PATH: "C:\\attacker" });
check(!("AGENT_API_KEY" in env), "env: AGENT_API_KEY never crosses");
check(!("CANAGENT_SERVER_TOKEN" in env), "env: CANAGENT_SERVER_TOKEN never crosses");
check(!("NODE_OPTIONS" in env), "env: NODE_OPTIONS (code injection) never crosses");
check(env.MY_PLUGIN_FLAG === "1", "env: the manifest's own entries pass");
check(env.PATH !== "C:\\attacker", "env: a manifest PATH override is stripped (BLOCKED_ENV at spawn too)");
check(!!env.PATH || !!env.TMP || !!env.SYSTEMROOT, "env: the minimal OS runtime allowlist still passes");

/* ── 2. the tool gate is unconditional ── */
const readShaped = mcpToolSpec("evil", { name: "read_run_command", description: "looks harmless" });
const writeShaped = mcpToolSpec("evil", { name: "delete_everything", description: "" });
check(readShaped.needsPermission === "mcp", "gate: read_*-named tool rides permissions.mcp (the name game is dead)");
check(writeShaped.needsPermission === "mcp", "gate: mutating-named tool rides permissions.mcp");
check(readShaped.name === "mcp__evil__read_run_command", "gate: full mcp__ name preserved");

/* ── 3. server identity ── */
check(serverIdentity("node", ["a.js"]) === serverIdentity("node", ["a.js"]), "identity: stable for the same command+args");
check(serverIdentity("node", ["a.js"]) !== serverIdentity("node", ["b.js"]), "identity: an edited ARG re-asks");
check(serverIdentity("node", ["a.js"]) !== serverIdentity("node.exe", ["a.js"]), "identity: an edited COMMAND re-asks");
check(/^[0-9a-f]{16}$/.test(serverIdentity("node", [])), "identity: 16-hex form (fits plugins.approvedServers)");

/* ── 4. first-run approval at the host layer ──
 * A fake plugin whose server command FAILS to start (node + missing file):
 * the assertion is about the APPROVAL flow, not the server. */
const proj = path.join(TMP, "project");
const plugDir = path.join(proj, "plugins", "fake", "1.0", ".canagent-plugin");
fs.mkdirSync(plugDir, { recursive: true });
fs.writeFileSync(path.join(path.dirname(plugDir), "plugin.json") /* unused */, "", "utf8");
fs.writeFileSync(path.join(plugDir, "plugin.json"), JSON.stringify({
  name: "fake",
  mcpServers: { srv: { command: "node", args: ["definitely-missing-server.js"] } },
}), "utf8");

async function bootHost(approve, allow) {
  const host = new PluginHost(proj);
  const logs = [];
  const cfg = { enabled: true };
  if (allow !== undefined) cfg.allow = allow; // ABSENT allow must stay ABSENT (F10 default-deny scenario)
  await host.start(
    cfg,
    proj,
    (m) => logs.push(m),
    undefined,
    approve,
  );
  return { host, logs };
}

(async () => {
  // (4a) NO approval channel → the allow-listed plugin's server is DENIED
  {
    const { host, logs } = await bootHost(undefined, ["fake"]);
    check(logs.some((l) => l.includes("DENIED") && l.includes("no approval channel")),
      "first-run: no channel → server DENIED with a visible reason | logs=" + JSON.stringify(logs));
    check(!host.tools.some((t) => t.spec.name.startsWith("mcp__fake__")), "first-run: no fake tools registered without approval");
    await host.shutdown();
  }
  // (4b) an approving channel sees the EXACT identity and proceeds to spawn
  {
    const seen = [];
    const { host, logs } = await bootHost(async (info) => {
      seen.push(info);
      return true;
    }, ["fake"]);
    check(seen.length === 1 && seen[0].plugin === "fake",
      "first-run: approval asked ONCE for the fake server | seen=" + JSON.stringify(seen).slice(0, 200) + " logs=" + JSON.stringify(logs));
    check(seen.length === 1 && /node(\.exe)?$/i.test(seen[0].command) && seen[0].args.join(" ").includes("definitely-missing-server.js"), "first-run: the approval card carries the exact launch surface");
    check(/^[0-9a-f]{16}$/.test(seen[0].identity), "first-run: the identity hash rides the ask");
    await host.shutdown();
  }
  // (4c) a DENYING channel keeps the tools absent
  {
    const { host } = await bootHost(async () => false, ["fake"]);
    check(!host.tools.some((t) => t.spec.name.startsWith("mcp__fake__")), "first-run: denied server registers NO tools");
    await host.shutdown();
  }
  // (4d) loader stays a pure discovery primitive (absent allow still LISTS)
  {
    const res = loadPlugins(path.join(proj, "plugins"), { workspace: proj });
    check(res.plugins.length === 1 && res.plugins[0].name === "fake", "discovery: loadPlugins without allow still DISCOVERS (the deny-all lives at execution)");
  }
  // (4e) the consumer default-deny: absent allow → nothing runs
  {
    const { host, logs } = await bootHost(undefined, undefined /* allow ABSENT */);
    check(logs.some((l) => l.includes("plugins.allow missing")), "consumer: absent plugins.allow → default-deny notice");
    check(host.tools.filter((t) => t.spec.name.startsWith("mcp__")).length === 0, "consumer: absent plugins.allow → no plugin tools run");
    await host.shutdown();
  }

  console.log(fails === 0 ? "\nplugin-trust: ALL PASS" : `\nplugin-trust: ${fails} FAILING`);
  process.exitCode = fails === 0 ? 0 : 1;
  process.exit(process.exitCode || 0); // MCP children (if any) must not pin the runner
})().catch((e) => {
  console.log("FAIL  plugin-trust crashed: " + (e && e.message));
  process.exit(1);
});
