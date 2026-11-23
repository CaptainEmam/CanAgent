/* PLUGIN SYSTEM — LIVE integration (the pilot loop-closer): PluginHost + the
 * Agent registry against a REAL MCP stdio server — the first-party fixture
 * (.test/fixtures/plugins/fixture-host/0.2.0/dist/server.mjs, zero-dep
 * JSON-RPC over stdio). Covers: schema extraction from tools/list, real
 * tools/call through the Tool wrapper, isError → ToolError with the server's
 * real message, alias rescue, the skill registry + `skill` tool, discovery
 * line rendering, and the agent-level skill wiring on the real canagent-*
 * store. First-party since 2026-11-06 (the store ships nothing external). */
const path = require("node:path");
const fs = require("node:fs");
const { PluginHost } = require("../dist/plugins/index.js");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ROOT = path.join(__dirname, "..");
const FIXTURE_ROOT = path.join(__dirname, "fixtures");
const mkUi = () => ({ assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} });
const cfg = { model: "koboldcpp/gpt-oss-20b-F16", baseURL: "http://127.0.0.1:9999", apiKey: "", maxIterations: 2, nativeTools: false, contextCharLimit: 200_000 };

(async () => {
  // ── (a) PluginHost live against the REAL fixture MCP server ──
  // F10: the fixture is a TRUSTED test server — the first-run identity gate
  // is auto-approved here (the gate itself is plugin-trust's subject).
  const host = new PluginHost(FIXTURE_ROOT);
  const warns = [];
  await host.start({ enabled: true, allow: ["fixture-host"], allowSkills: ["local-demo"], skillMaxChars: 12000 }, ROOT, (m) => warns.push(m), undefined, async () => true);

  const names = host.tools.map((t) => t.spec.name);
  assert(names.filter((n) => n.startsWith("mcp__fixture-host__")).length === 3, `host: MCP tools extracted from the live server (got ${names.filter((n) => n.startsWith("mcp__fixture-host__")).length})`);
  assert(names.includes("mcp__fixture-host__write_note") && names.includes("mcp__fixture-host__get_view") && names.includes("mcp__fixture-host__read_note"), "host: tools present with mcp__<plugin>__<tool> names");
  assert(names.includes("skill"), "host: the skill tool is registered");

  const writeNote = host.tools.find((t) => t.spec.name === "mcp__fixture-host__write_note");
  const schema = writeNote.spec.jsonSchema;
  assert(schema && schema.type === "object" && schema.properties && schema.properties.path && schema.properties.text, "host: REAL JSON Schema extracted via tools/list (path + text present)");

  // ── (b) REAL tools/call through the Tool wrapper ──
  const getView = host.tools.find((t) => t.spec.name === "mcp__fixture-host__get_view");
  const res = await getView.run({}, {});
  assert(res.output.includes("no note open"), `live tools/call round trip (got: ${res.output.slice(0, 90)})`);
  // the fixture server enforces workspace boundaries with MCP isError — the
  // wrapper surfaces it as a ToolError that execToolCall turns into an
  // honest "ERROR: …" tool result (never a crash, never a fake success)
  let bad = "";
  try { await writeNote.run({ path: "Z:/definitely/missing_9f3.txt", text: "x" }, {}); } catch (e) { bad = String(e.message ?? e); }
  assert(bad.includes("outside this workspace"), `live isError → ToolError with the server's real message (got: ${bad.slice(0, 90)})`);
  const saved = await writeNote.run({ path: "demo-note.txt", text: "hello fixture" }, {});
  assert(saved.output.includes("note saved"), `live tools/call state write (got: ${saved.output.slice(0, 90)})`);
  const view2 = await getView.run({}, {});
  assert(view2.output.includes("demo-note.txt") && view2.output.includes("hello fixture"), "live stateful read-back after write");

  // ── (c) alias rescue: bare + plugin-qualified names resolve ──
  assert(host.resolveAlias("write_note") === "mcp__fixture-host__write_note", "alias: bare tool name resolved");
  assert(host.resolveAlias("fixture-host__write_note") === "mcp__fixture-host__write_note", "alias: plugin-qualified name resolved");
  assert(host.resolveAlias("nonexistent_tool_xyz") === null, "alias: unknown name → null");

  // ── (d) skills: discovery + render + the skill tool ──
  assert(host.skills.list().some((s) => s.name === "beta-skill"), "skills: beta-skill discovered from the fixture plugin");
  const line = host.skills.discoveryLine();
  assert(line.includes("# AVAILABLE SKILLS") && line.includes("beta-skill") && line.includes("plugin:fixture-host"), "skills: discovery line names the plugin skills");
  assert(host.skills.list().some((s) => s.name === "local-demo" && s.source === "local"), "skills: local fixture skill in the same registry");
  const rendered = host.skills.render("beta-skill", 12000);
  assert(rendered && rendered.text.includes("skill dir:") && rendered.text.includes("Beta skill body"), "skills: render carries the absolute dir + body");
  const skillTool = host.tools.find((t) => t.spec.name === "skill");
  const badSkill = await skillTool.run({ name: "no_such_skill_xyz" }, {});
  assert(badSkill.output.startsWith("ERROR") && badSkill.output.includes("beta-skill"), "skill tool: unknown name → honest error listing available skills");
  const okSkill = await skillTool.run({ name: "beta-skill" }, {});
  assert(okSkill.output.includes("Beta skill body") && !okSkill.output.startsWith("---"), "skill tool: frontmatter stripped, body delivered");

  await host.shutdown();

  // ── (e) Agent-level integration on the REAL first-party canagent-* store ──
  const prevCwd = getCwd();
  const tmp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "canagent-plugins-"));
  setWorkspace(tmp);
  const agent = new Agent({ ...cfg, plugins: { enabled: true, allow: ["canagent-guide"] } }, mkUi());
  await agent.ensurePlugins();
  assert(agent.tools.has("skill"), "agent: skill tool registered");
  const schemas = agent.toolSchemas();
  assert(schemas.some((s) => s.function.name === "skill"), "agent: skill tool advertised on the native wire");
  const sys = agent.buildSystemPrompt();
  assert(sys.includes("# AVAILABLE SKILLS") && sys.includes("canagent-config"), "agent: skill discovery line injected into the system prompt");
  await agent.pluginHost.shutdown();

  // (f) enabled:false + absent allowSkills → default-OFF: no MCP tools, no local skills, no skill tool
  const agent2 = new Agent({ ...cfg, plugins: { enabled: false } }, mkUi());
  await agent2.ensurePlugins();
  assert(![...agent2.tools.keys()].some((n) => n.startsWith("mcp__")), "agent: plugins disabled → no MCP tools");
  assert(!agent2.tools.has("skill") && agent2.pluginHost.skills.list().length === 0, "agent: absent allowSkills → default-OFF (0 local skills, no skill tool)");
  await agent2.pluginHost.shutdown();

  // (g) enabled:false + explicit allowSkills → only the opted-in local skill loads
  const agent3 = new Agent({ ...cfg, plugins: { enabled: false, allowSkills: ["testing"] } }, mkUi());
  await agent3.ensurePlugins();
  assert(agent3.tools.has("skill") && agent3.pluginHost.skills.list().length === 1 && agent3.pluginHost.skills.list()[0].name === "testing", "agent: explicit allowSkills loads ONLY the opted-in local skill");
  await agent3.pluginHost.shutdown();

  setWorkspace(prevCwd);

  console.log(`\nplugins-live.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
