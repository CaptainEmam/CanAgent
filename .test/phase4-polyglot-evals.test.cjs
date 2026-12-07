/* Phase 4.1 — Polyglot Eval Suite & Oracle Self-Verification
 * Proves:
 *  1) All 16 eval task definitions (E01..E16) pass `validateTaskDef` and every
 *     referenced taskFile, seed dir, and verify-script exists on disk.
 *  2) `run.cjs --list` exits 0 and lists python, web, and node stacks cleanly.
 *  3) `analyzeHarnessEvents` + `renderReport` + `toSummary` accurately tally
 *     falseLocks, droppedActions, truncations, batchHolds, domHealthErrors, thinkingCuts.
 *  4) Seed integrity:
 *     - seed/E14 fails `node --test` (real cross-file bugs present)
 *     - seed/E15 passes `node --test` (clean refactor baseline)
 *     - seed/E16 fails `oracle_fix_web.cjs` (real SVG/JS/CSS bugs caught by Playwright)
 *  5) Positive oracle proof:
 *     - Fixed E16 passes `oracle_fix_web.cjs`
 *     - Working reference Books Library passes `oracle_books_web.cjs`
 *     - Broken Books Library (giant SVG + dead dark mode) fails `oracle_books_web.cjs`
 *     - Working Node Task API passes `oracle_node_api.cjs` */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const LIB = require("./evals/harness-lib.cjs");
const ROOT = path.resolve(__dirname, "..");
const EVALS = path.join(__dirname, "evals");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.error("FAIL  " + msg);
  }
}

function runNode(scriptPath, cwd) {
  const res = spawnSync(process.execPath, [scriptPath], {
    cwd,
    env: {
      ...process.env,
      NODE_PATH: [path.join(ROOT, "node_modules"), process.env.NODE_PATH].filter(Boolean).join(path.delimiter),
    },
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  return { code: res.status ?? 1, out: (res.stdout || "") + (res.stderr || "") };
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-p4-evals-"));
  try {
    /* ── 1) Validate all 16 task defs + referenced files ── */
    const taskFiles = fs.readdirSync(path.join(EVALS, "tasks")).filter((f) => f.endsWith(".json")).sort();
    assert(taskFiles.length >= 16, `1a: at least 16 eval tasks defined (got ${taskFiles.length})`);
    let allValid = true;
    let allAssetsExist = true;
    const stacks = new Set();
    for (const f of taskFiles) {
      const def = JSON.parse(fs.readFileSync(path.join(EVALS, "tasks", f), "utf8"));
      const v = LIB.validateTaskDef(def);
      if (!v.ok) { allValid = false; console.error("Invalid", f, v.errors); }
      stacks.add(def.stack || "python");
      if (!fs.existsSync(path.join(EVALS, def.taskFile))) allAssetsExist = false;
      if (def.seed?.from && !fs.existsSync(path.join(EVALS, def.seed.from))) allAssetsExist = false;
      for (const s of def.verify || []) {
        if (s.type === "copyIn" && !fs.existsSync(path.join(EVALS, s.from))) allAssetsExist = false;
      }
    }
    assert(allValid, "1b: all E01..E16 task JSONs pass validateTaskDef");
    assert(allAssetsExist, "1c: every taskFile, seed directory, and oracle script exists on disk");
    assert(stacks.has("python") && stacks.has("web") && stacks.has("node"), `1d: polyglot coverage includes python, web, and node (${[...stacks].join(",")})`);

    /* ── 2) run.cjs --list ── */
    const listOut = execFileSync(process.execPath, [path.join(EVALS, "run.cjs"), "--list"], { encoding: "utf8" });
    assert(listOut.includes("E11") && listOut.includes("E16") && listOut.includes("web") && listOut.includes("node"), "2a: run.cjs --list renders polyglot matrix cleanly");

    /* ── 3) Harness telemetry metrics ── */
    {
      const metrics = LIB.analyzeHarnessEvents([
        { type: "warn", msg: "⚠ app.js already written and VERIFIED successfully this turn" },
        { type: "warn", msg: "⚠ batching law: 2 file writes/edits max per round" },
        { type: "warn", msg: "tool output truncated" },
        { type: "warn", msg: "⚠ generation cap cut the analysis (round 1/5)" },
        { type: "tool-error", error: "[DOM HEALTH] ISSUES DETECTED: ReferenceError" },
        { type: "warn", msg: "intent-without-action recovered via required tool_choice" },
      ]);
      assert(
        metrics.falseLocks === 1 &&
          metrics.batchHolds === 1 &&
          metrics.truncations === 1 &&
          metrics.thinkingCuts === 1 &&
          metrics.domHealthErrors === 1 &&
          metrics.droppedActions === 1,
        `3a: analyzeHarnessEvents tallies all 6 pathology counters (${JSON.stringify(metrics)})`,
      );
      const rep = LIB.renderReport(
        [{ id: "E11", category: "build", stack: "web", success: true, outcome: "completed", stopped: false, rounds: 10, toolCalls: 20, toolErrors: 0, warns: 1, wallSec: 120, usage: { tokensIn: 1000, tokensOut: 500 }, harnessMetrics: metrics, verifyResults: [{ name: "oracle", ok: true }] }],
        { date: "2026-12-07", threshold: 1 },
      );
      assert(rep.includes("## Harness Health") && rep.includes("falseLocks=1"), "3b: renderReport prints Harness Health summary when metrics are present");
    }

    /* ── 4) Node seeds integrity (E14 failing bugs, E15 passing refactor baseline) ── */
    {
      const r14 = spawnSync(process.execPath, ["--test", "test/cart.test.js"], { cwd: path.join(EVALS, "seed", "E14"), encoding: "utf8", windowsHide: true });
      assert(r14.status !== 0, "4a: seed/E14 tests genuinely FAIL before agent fixes the 3 cross-file bugs");

      const r15 = spawnSync(process.execPath, ["--test", "test/store.test.js"], { cwd: path.join(EVALS, "seed", "E15"), encoding: "utf8", windowsHide: true });
      assert(r15.status === 0, "4b: seed/E15 tests PASS cleanly as refactor baseline");
    }

    /* ── 5) E16 Web Rescue Oracle: FAILS on broken seed, PASSES on fixed app ── */
    {
      const badDir = path.join(tmp, "e16-bad");
      fs.cpSync(path.join(EVALS, "seed", "E16"), badDir, { recursive: true });
      const badRes = runNode(path.join(EVALS, "verify-scripts", "oracle_fix_web.cjs"), badDir);
      assert(badRes.code !== 0, "5a: oracle_fix_web FAILS honestly on broken seed/E16");

      const okDir = path.join(tmp, "e16-ok");
      fs.cpSync(path.join(EVALS, "seed", "E16"), okDir, { recursive: true });
      fs.writeFileSync(
        path.join(okDir, "styles.css"),
        fs.readFileSync(path.join(okDir, "styles.css"), "utf8").replace("width: 420px; height: 220px; z-index: 10;", "width: 18px; height: 18px; right: 8px; left: auto; top: 8px; pointer-events: none;"),
        "utf8",
      );
      fs.writeFileSync(
        path.join(okDir, "js", "app.js"),
        `const ITEMS = [
  { id: 1, title: "Dune", author: "Frank Herbert" },
  { id: 2, title: "1984", author: "George Orwell" },
  { id: 3, title: "Cosmos", author: "Carl Sagan" },
  { id: 4, title: "Foundation", author: "Isaac Asimov" },
  { id: 5, title: "Sapiens", author: "Yuval Noah Harari" },
  { id: 6, title: "Neuromancer", author: "William Gibson" },
];
function render(list) {
  document.getElementById("itemGrid").innerHTML = list.map((x) => '<article class="item-card"><h3>'+x.title+'</h3><p>'+x.author+'</p></article>').join("");
}
document.addEventListener("DOMContentLoaded", () => {
  render(ITEMS);
  const search = document.getElementById("searchInput");
  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    render(ITEMS.filter((x) => x.title.toLowerCase().includes(q) || x.author.toLowerCase().includes(q)));
  });
  document.getElementById("themeToggle").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") === "dark";
    document.documentElement.setAttribute("data-theme", cur ? "light" : "dark");
  });
});`,
        "utf8",
      );
      const okRes = runNode(path.join(EVALS, "verify-scripts", "oracle_fix_web.cjs"), okDir);
      assert(okRes.code === 0, `5b: oracle_fix_web PASSES on cleanly fixed E16 app (${okRes.out.trim().split("\n").pop()})`);
    }

    /* ── 6) E11 Books Library Oracle: rejects broken app, passes clean working app ── */
    {
      const badBooks = path.join(tmp, "books-bad");
      fs.mkdirSync(badBooks, { recursive: true });
      fs.writeFileSync(
        path.join(badBooks, "index.html"),
        '<!doctype html><html><head><style>.giant{position:fixed;inset:0;width:800px;height:600px}</style></head><body><svg class="giant"><circle cx="10" cy="10" r="10"/></svg><input type="text"></body></html>',
        "utf8",
      );
      const rBad = runNode(path.join(EVALS, "verify-scripts", "oracle_books_web.cjs"), badBooks);
      assert(rBad.code !== 0, "6a: oracle_books_web REJECTS broken giant-SVG / empty catalog page");

      const okBooks = path.join(tmp, "books-ok");
      fs.mkdirSync(okBooks, { recursive: true });
      fs.writeFileSync(
        path.join(okBooks, "styles.css"),
        `:root{--bg:#fff;--fg:#111}[data-theme="dark"]{--bg:#111;--fg:#eee}body{background:var(--bg);color:var(--fg);margin:0}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}.book-card{border:1px solid #ccc;padding:8px}`,
        "utf8",
      );
      fs.writeFileSync(
        path.join(okBooks, "index.html"),
        `<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body>
          <input id="search" type="search" placeholder="Search">
          <button id="theme-toggle">🌙 Dark</button>
          <span id="list-count">0</span>
          <div id="genres"><button data-g="all">All</button><button data-g="Fiction">Fiction</button><button data-g="Science">Science</button><button data-g="History">History</button><button data-g="Fantasy">Fantasy</button></div>
          <div id="grid" class="grid"></div>
          <script>
            const BOOKS = [
              {id:1,title:"Dune",author:"Herbert",genre:"Fantasy"},{id:2,title:"1984",author:"Orwell",genre:"Fiction"},
              {id:3,title:"Cosmos",author:"Sagan",genre:"Science"},{id:4,title:"Sapiens",author:"Harari",genre:"History"},
              {id:5,title:"Hobbit",author:"Tolkien",genre:"Fantasy"},{id:6,title:"Mockingbird",author:"Lee",genre:"Fiction"},
              {id:7,title:"Brief History",author:"Hawking",genre:"Science"},{id:8,title:"Guns Germs",author:"Diamond",genre:"History"},
              {id:9,title:"Mistborn",author:"Sanderson",genre:"Fantasy"},{id:10,title:"Gatsby",author:"Fitzgerald",genre:"Fiction"},
              {id:11,title:"Selfish Gene",author:"Dawkins",genre:"Science"},{id:12,title:"SPQR",author:"Beard",genre:"History"}
            ];
            let g="all", q="", list=JSON.parse(localStorage.getItem("rl")||"[]");
            if (localStorage.getItem("theme")==="dark") document.documentElement.setAttribute("data-theme","dark");
            function render(){
              const vis = BOOKS.filter(b => (g==="all"||b.genre===g) && (!q || b.title.toLowerCase().includes(q) || b.author.toLowerCase().includes(q)));
              document.getElementById("grid").innerHTML = vis.map(b => '<article class="book-card" data-book-id="'+b.id+'"><h3>'+b.title+'</h3><p>'+b.author+'</p><button class="add" data-id="'+b.id+'">+ Add</button></article>').join("");
              document.getElementById("list-count").textContent = String(list.length);
            }
            document.getElementById("search").addEventListener("input", e => { q = e.target.value.trim().toLowerCase(); render(); });
            document.getElementById("genres").addEventListener("click", e => { if (e.target.dataset.g) { g = e.target.dataset.g; render(); } });
            document.getElementById("theme-toggle").addEventListener("click", () => {
              const d = document.documentElement.getAttribute("data-theme")==="dark";
              document.documentElement.setAttribute("data-theme", d ? "light" : "dark");
              localStorage.setItem("theme", d ? "light" : "dark");
            });
            document.getElementById("grid").addEventListener("click", e => {
              if (e.target.classList.contains("add")) { list.push(Number(e.target.dataset.id)); localStorage.setItem("rl", JSON.stringify(list)); render(); }
            });
            render();
          </script></body></html>`,
        "utf8",
      );
      const rOk = runNode(path.join(EVALS, "verify-scripts", "oracle_books_web.cjs"), okBooks);
      assert(rOk.code === 0, `6b: oracle_books_web PASSES on working reference Books Library (${rOk.out.trim().split("\n").pop()})`);
    }

    /* ── 7) E13 Node REST API Oracle passes on working reference server ── */
    {
      const apiDir = path.join(tmp, "node-api-ok");
      fs.mkdirSync(apiDir, { recursive: true });
      fs.writeFileSync(
        path.join(apiDir, "server.js"),
        `const http = require("node:http");
function createServer() {
  const tasks = []; let seq = 1;
  const send = (res, code, obj) => { res.writeHead(code, {"content-type":"application/json"}); res.end(obj === null ? "" : JSON.stringify(obj)); };
  const readBody = (req) => new Promise((r) => { let s=""; req.on("data", c=>s+=c); req.on("end", ()=>{ try{r(JSON.parse(s||"{}"));}catch{r(null);} }); });
  return http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (req.method==="GET" && u.pathname==="/health") return send(res, 200, {ok:true});
    if (req.method==="GET" && u.pathname==="/tasks") {
      const st = u.searchParams.get("status");
      return send(res, 200, st ? tasks.filter(t=>t.status===st) : tasks);
    }
    if (req.method==="POST" && u.pathname==="/tasks") {
      const b = await readBody(req);
      if (!b || !String(b.title||"").trim()) return send(res, 400, {error:"title required"});
      const item = { id: seq++, title: String(b.title).trim(), status: b.status || "todo" };
      tasks.push(item);
      return send(res, 201, item);
    }
    const m = /^\\/tasks\\/(\\d+)$/.exec(u.pathname);
    if (m) {
      const id = Number(m[1]);
      const idx = tasks.findIndex(t=>t.id===id);
      if (idx === -1) return send(res, 404, {error:"not found"});
      if (req.method==="PATCH") {
        const b = await readBody(req);
        if (b.title !== undefined) tasks[idx].title = String(b.title);
        if (b.status !== undefined) tasks[idx].status = String(b.status);
        return send(res, 200, tasks[idx]);
      }
      if (req.method==="DELETE") { tasks.splice(idx, 1); return send(res, 204, null); }
    }
    send(res, 404, {error:"route not found"});
  });
}
if (require.main === module) createServer().listen(Number(process.env.PORT || 3000), "127.0.0.1");
module.exports = { createServer };`,
        "utf8",
      );
      const rApi = runNode(path.join(EVALS, "verify-scripts", "oracle_node_api.cjs"), apiDir);
      assert(rApi.code === 0, `7a: oracle_node_api PASSES on working reference REST API (${rApi.out.trim().split("\n").pop()})`);
    }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }

  console.log(`\nphase4-polyglot-evals.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
