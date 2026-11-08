/* ROADMAP 1.4 — WORKSPACE MAP: compact tree + signatures in the system
 * prompt, excludes hold, caps hold, and it REFRESHES every round. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setWorkspace, getCwd } = require("../dist/runtime.js");
const { Agent } = require("../dist/agent/agent.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const mkUi = () => ({ assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} });
const cfg = { model: "koboldcpp/gpt-oss-20b-F16", baseURL: "http://127.0.0.1:9999", apiKey: "", maxIterations: 2, nativeTools: false, contextCharLimit: 200_000, permissions: { bash: "allow", write: "allow", edit: "allow" } };

const MAP_SPLIT = "WORKSPACE MAP (auto-generated THIS round";

(async () => {
  const prevCwd = getCwd();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-wmap-"));
  setWorkspace(cwd);

  try {
    // fixture: app/ package + junk that must be excluded
    fs.mkdirSync(path.join(cwd, "app", "routers"), { recursive: true });
    fs.mkdirSync(path.join(cwd, "node_modules", "pkg"), { recursive: true });
    fs.mkdirSync(path.join(cwd, "__pycache__"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "app", "main.py"), "import fastapi\nfrom sqlalchemy import create_async_engine\n\nclass App:\n    pass\n\nasync def startup():\n    pass\n", "utf8");
    fs.writeFileSync(path.join(cwd, "app", "routers", "auth.py"), "from fastapi import APIRouter\n\nasync def login():\n    pass\n", "utf8");
    fs.writeFileSync(path.join(cwd, "app", "models.ts"), "import { x } from './x';\nexport class User {}\nexport function makeUser() {}\n", "utf8");
    fs.writeFileSync(path.join(cwd, "node_modules", "pkg", "index.js"), "module.exports = 1;", "utf8");
    fs.writeFileSync(path.join(cwd, "requirements.txt"), "fastapi\n", "utf8");

    const g = new Agent({ ...cfg }, mkUi());
    const sys = g.history[0].content;
    const mapSection = sys.split(MAP_SPLIT)[1] ?? "";

    // (a) tree structure present
    assert(sys.includes(MAP_SPLIT), "wmap: section injected");
    assert(mapSection.includes("app/"), "wmap: directory listed");
    assert(mapSection.includes("routers/"), "wmap: nested dir listed");
    assert(mapSection.includes("main.py"), "wmap: file listed");

    // (b) python signature extracted
    assert(/main\.py — imports: fastapi,sqlalchemy \| defs: App,startup/.test(sys), "wmap: py signature (imports + defs)");

    // (c) ts exports extracted
    assert(/models\.ts — imports: x \| exports: User,makeUser/.test(sys), "wmap: ts signature (imports + exports)");

    // (d) excludes hold (map section only — the base prompt may legitimately
    // mention these names in its cleanup laws)
    assert(!mapSection.includes("node_modules"), "wmap: node_modules excluded");
    assert(!mapSection.includes("__pycache__"), "wmap: __pycache__ excluded");

    // (e) non-code file listed WITHOUT a signature
    assert(/requirements\.txt(\n|$)/.test(mapSection), "wmap: non-code file listed bare");
    assert(!mapSection.match(/requirements\.txt — /), "wmap: non-code file has no signature");

    // (f) REFRESH: a file created AFTER agent construction appears in the
    // next built prompt (the round-start rebuild)
    fs.writeFileSync(path.join(cwd, "app", "tasks.py"), "from app.models import Task\n\nasync def list_tasks():\n    pass\n", "utf8");
    g.history[0].content = g.buildSystemPrompt();
    assert(g.history[0].content.includes("tasks.py"), "wmap: refresh picks up newly created files");
    assert(/tasks\.py — imports: app \| defs: list_tasks/.test(g.history[0].content), "wmap: new file's signature extracted");

    // (g) caps: 900 files → map stays ≤ ~6.5k chars with a truncation notice
    for (let k = 0; k < 900; k++) {
      const d = path.join(cwd, "bulk", `d${Math.floor(k / 50)}`);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, `f${k}.txt`), "x", "utf8");
    }
    const g2 = new Agent({ ...cfg }, mkUi());
    const map2 = g2.history[0].content.split(MAP_SPLIT)[1] ?? "";
    assert(map2.length > 0 && map2.length < 6500, `wmap: capped map ≤6.5k chars (got ${map2.length})`);
    assert(map2.includes("beyond the map cap"), "wmap: truncation notice present");

    // (h) empty workspace → honest marker
    setWorkspace(fs.mkdtempSync(path.join(os.tmpdir(), "canagent-wmap2-")));
    const g3 = new Agent({ ...cfg }, mkUi());
    assert(g3.history[0].content.includes("(empty workspace"), "wmap: empty workspace marked");
  } finally {
    setWorkspace(prevCwd);
  }

  console.log(fail === 0 ? `\nWMAP TESTS: ${pass} PASS / 0 FAIL` : `\nWMAP TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.stack); process.exit(1); });
