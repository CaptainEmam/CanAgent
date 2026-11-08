/* PLUGIN SYSTEM — loader: manifest discovery, version picking, allow-list
 * gate, host bootstrap → plain node rewrite, template expansion, and
 * skills/ directory discovery.
 * First-party store (2026-11-06): the real plugins/ tree holds ONLY
 * canagent-* plugins; the loader mechanics that need an mcpServers manifest
 * run against the first-party FIXTURE store in .test/fixtures/plugins/. */
const path = require("node:path");
const fs = require("node:fs");
const { loadPlugins } = require("../dist/plugins/loader.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ROOT = path.join(__dirname, "..");
const PLUGINS = path.join(ROOT, "plugins");                   // real first-party store
const FIXTURES = path.join(__dirname, "fixtures", "plugins"); // first-party fixtures

(() => {
  // (a) fixture store: allow-gated load → highest version wins (0.1.0 + 0.2.0)
  const r = loadPlugins(FIXTURES, { allow: ["fixture-host"], workspace: ROOT });
  assert(r.plugins.length === 1 && r.plugins[0].name === "fixture-host", `loader: allow=["fixture-host"] → exactly fixture-host (got ${r.plugins.map((p) => p.name).join(",")})`);
  const fx = r.plugins[0];
  assert(fx.version === "0.2.0", `loader: highest version picked (got ${fx.version})`);

  // (b) the host bootstrap (`node ${ZCODE_PLUGIN_ROOT}/dist/server.mjs`) is
  // resolved to this runtime's node with templates expanded
  const srv = fx.servers[0];
  assert(srv && srv.command === process.execPath, "loader: command resolved to this runtime's node");
  assert(srv.args.length === 1 && /dist[/\\]server\.mjs$/.test(srv.args[0]), `loader: args → [dist/server.mjs] (got ${JSON.stringify(srv.args)})`);
  assert(srv.env.ZCODE_WORKSPACE_ROOT === ROOT, "loader: ${ZCODE_PROJECT_DIR} expanded in env");
  assert(srv.env.ZCODE_PLUGIN_ID === "fixture-host@local", "loader: plugin id injected");
  assert(srv.cwd === ROOT, "loader: cwd expanded to the workspace");
  assert(srv.env.ELECTRON_RUN_AS_NODE === undefined, "loader: ELECTRON_RUN_AS_NODE stripped");

  // (c) skills discovered from the PICKED version's skills dir (0.2.0 → beta)
  const skillNames = fx.skillDirs.map((d) => path.basename(d)).sort();
  assert(skillNames.join(",") === "beta-skill", `loader: picked version's skills discovered (got ${skillNames.join(",")})`);

  // (d) REAL first-party store: canagent-guide gated load → its 3 skills
  const g = loadPlugins(PLUGINS, { allow: ["canagent-guide"], workspace: ROOT });
  assert(g.plugins.length === 1 && g.plugins[0].name === "canagent-guide", `loader: allow=["canagent-guide"] → exactly canagent-guide (got ${g.plugins.map((p) => p.name).join(",")})`);
  const gSkills = g.plugins[0].skillDirs.map((d) => path.basename(d)).sort().join(",");
  assert(gSkills === "canagent-authoring,canagent-config,canagent-diagnostics", `loader: canagent-guide skills discovered (got ${gSkills})`);

  // (e) un-gated load: every first-party plugin discoverable, none vanish
  const all = loadPlugins(PLUGINS, { workspace: ROOT });
  assert(all.plugins.length >= 10, `loader: all first-party plugins discovered (got ${all.plugins.length})`);
  // Store-agnostic honesty property: every discovered plugin must land in
  // `plugins` OR be reported in `skipped` — none may vanish silently.
  const discovered = all.plugins.map((p) => p.name).concat(all.skipped.map((s) => s.name));
  const onDisk = fs.readdirSync(PLUGINS, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => e.name);
  const vanished = onDisk.filter((n) => !discovered.includes(n));
  assert(vanished.length === 0, `loader: every discovered plugin accounted for (vanished: ${vanished.join(",") || "none"})`);

  // (f) the allow gate skip reason is honest
  assert(g.skipped.some((s) => s.name === "canagent-pdf" && s.reason.includes("not in plugins.allow")), "loader: canagent-pdf skipped with 'not in plugins.allow'");

  // (f2) allow SEMANTICS (settings panel contract): a PRESENT array is the
  // absolute truth — even empty ([] = NOTHING loads); absent = everything
  const none = loadPlugins(PLUGINS, { allow: [], workspace: ROOT });
  assert(none.plugins.length === 0, `loader: explicit allow [] → nothing loads (got ${none.plugins.length})`);
  const gated = loadPlugins(PLUGINS, { allow: ["canagent-guide", "canagent-pdf"], workspace: ROOT });
  assert(gated.plugins.length === 2, `loader: explicit allow list → exactly those (got ${gated.plugins.map((p) => p.name).join(",")})`);

  // (g) a serverless+skillless manifest is recorded as skipped, never an
  // empty shell (fixture: no mcpServers, no skills)
  const sl = loadPlugins(FIXTURES, { workspace: ROOT });
  assert(!sl.plugins.some((p) => p.name === "fixture-skillless"), "loader: serverless+skillless fixture not surfaced as an empty shell");
  assert(sl.skipped.some((s) => s.name === "fixture-skillless" && s.reason.includes("no stdio servers or skills")), "loader: skillless fixture skipped with the honest reason");

  console.log(`\nplugins-loader.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
