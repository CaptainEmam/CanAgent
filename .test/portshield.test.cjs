/* ENDPOINT-PORT SHIELD (live RCA 2026-11-12) — the teardown ownership half.
 * The live incident: the agent's bash spawned `python -m http.server 8080`
 * ON the model endpoint's port (llama-server default). Python's http.server
 * sets SO_REUSEADDR → on Windows it DUAL-BINDS the occupied port, so netstat
 * saw TWO listeners on 8080 — and the old teardown taskkilled BOTH, murdering
 * the user's llama-server. Every test below pins one half of the fix. */
const {
  findBindPorts,
} = require("../dist/tools/bashguard.js");
const {
  pidsListeningOnPort,
  spawnSignatureTokens,
  commandLineMatchesSpawn,
  teardownSpawnedWith,
} = require("../dist/agent/teardown.js");
const { endpointPort } = require("../dist/config.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {

/* ── findBindPorts: per-segment bind harvesting ─────────────────────────── */
const INCIDENT = 'cd C:\\proj && start "" /B cmd /c "python -m http.server 8080 > .run.log 2>&1 < NUL" && ping -n 3 127.0.0.1 > nul && curl -s http://127.0.0.1:8080/index.html';
assert(eq(findBindPorts(INCIDENT), [8080]), "findBindPorts: the incident command → [8080]");
assert(eq(findBindPorts("curl -s http://127.0.0.1:8080/index.html"), []), "findBindPorts: curl-only harvests NOTHING (read, not bind)");
assert(eq(findBindPorts("uvicorn main:app --port 8000"), [8000]), "findBindPorts: uvicorn --port 8000");
assert(eq(findBindPorts('node -e "http.createServer(h).listen(3000)"'), [3000]), "findBindPorts: node .listen(3000)");
assert(eq(findBindPorts("pytest -q && git status"), []), "findBindPorts: everyday work harvests nothing");
assert(eq(findBindPorts("pip install uvicorn"), []), "findBindPorts: pip install is not a launch (no port)");

/* ── endpointPort: baseURL → shielded port ──────────────────────────────── */
assert(endpointPort("http://localhost:8080/v1") === 8080, "endpointPort: explicit port 8080");
assert(endpointPort("https://api.example.com") === 443, "endpointPort: https default 443");
assert(endpointPort("http://localhost/v1") === 80, "endpointPort: http default 80");
assert(endpointPort("not a url") === null && endpointPort(undefined) === null, "endpointPort: unparseable → null (shield inert)");

/* ── ownership: command-line match ──────────────────────────────────────── */
const REGISTERED = 'python -m http.server 8080';
assert(commandLineMatchesSpawn("C:\\py\\python.exe -m http.server 8080", REGISTERED) === true, "ownership: OUR python http.server matches");
assert(commandLineMatchesSpawn("C:\\llama\\llama-server.exe -m model.gguf --host 127.0.0.1 --port 8080", REGISTERED) === false, "ownership: llama-server (foreign listener) does NOT match");
assert(commandLineMatchesSpawn("node C:\\app\\server.js", 'start "" /B node server.js') === true, "ownership: registered-command token (server.js) recognizes our node listener");
assert(commandLineMatchesSpawn("", REGISTERED) === true, "ownership: unreadable cmdline → fallback to old stop behavior");
assert(eq(spawnSignatureTokens('cd C:\\proj && start "" /B cmd /c "python -m http.server 8080 > .run.log 2>&1 < NUL" && curl http://127.0.0.1:8080/').filter(t => t.includes("8080") || t === "curl" || t === "ping"), []), "tokens: IPs/ports/URLs/shell-plumbing excluded");

/* ── teardownSpawnedWith: kill OURS, spare the foreign listener ─────────── */
const fakeNetstat = [
  "  TCP    127.0.0.1:8080        0.0.0.0:0              LISTENING       111",
  "  TCP    127.0.0.1:8080        0.0.0.0:0              LISTENING       222",
  "  TCP    127.0.0.1:8080        8.8.8.8:443            ESTABLISHED     8888",
].join("\r\n");
const CMDS = {
  111: "C:\\py\\python.exe -m http.server 8080",
  222: "C:\\llama\\llama-server.exe -m model.gguf --host 127.0.0.1 --port 8080",
};
let killed = [];
const runner = async (cmd) => {
  const m = /ProcessId=(\d+)/.exec(cmd);
  if (m) return CMDS[Number(m[1])] ?? ""; // the command-line probe
  if (/taskkill/.test(cmd)) { killed.push(cmd); return ""; }
  return fakeNetstat; // the netstat sweep
};
const registry = new Map([[8080, REGISTERED]]);
const summary = await teardownSpawnedWith(runner, registry);
assert(killed.some(c => c.includes("PID 111")), "teardown: OUR listener (python, PID 111) is stopped by exact PID");
assert(!killed.some(c => c.includes("PID 222")), "teardown: the FOREIGN listener (llama-server, PID 222) is NEVER killed");
assert(!killed.some(c => c.includes("8888")), "teardown: ESTABLISHED (non-listener) pid untouched");
assert(summary.includes("111") && summary.includes("not agent-spawned"), "teardown: the spared foreign listener is reported");

/* probe failure keeps the old cleanup guarantee (kill by port match) */
killed.length = 0;
const blindRunner = async (cmd) => {
  if (/ProcessId=/.test(cmd)) return ""; // the probe fails → unreadable cmdline
  if (/taskkill/.test(cmd)) { killed.push(cmd); return ""; }
  return fakeNetstat;
};
const summary2 = await teardownSpawnedWith(blindRunner, registry);
assert(killed.some(c => c.includes("PID 111")) && killed.some(c => c.includes("PID 222")), "teardown: unreadable cmdlines fall back to the old stop-all behavior");

/* legacy array form still works */
killed.length = 0;
const legacyRunner = async (cmd) => {
  if (/ProcessId=/.test(cmd)) return "";
  if (/taskkill/.test(cmd)) { killed.push(cmd); return ""; }
  return fakeNetstat;
};
await teardownSpawnedWith(legacyRunner, [8080]);
assert(killed.some(c => c.includes("PID 111")) && killed.some(c => c.includes("PID 222")), "teardown: legacy number[] form → no registered command → old behavior");

console.log(`\nPORT-SHIELD TESTS: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);

})().catch((e) => { console.error("CRASH", e); process.exit(1); });
