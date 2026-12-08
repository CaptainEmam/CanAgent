/* TOOLBOX AUDIT — جرد شامل + حالات حد لكل أداة أساسية (production audit).
 * يشتغل على نسخ dist وينادي tool.run مباشرة بـ ctx أدنى (approve allow).
 * الغطاء المطلوب من مراجعة الإنتاج:
 *   read: UTF-8 عربي، offset/limit، file-not-found bounce، حماية apiKey
 *   edit: bounce عند oldString غير موجود، تعديل ناجح
 *   grep: pattern ناقص / regex باطل → bounce واضح؛ ملف >2MB يتخطى ويُعدّ؛
 *         عربي في المحتوى؛ .gitignore غير محترم عمداً (dot files ظاهرة)
 *   glob: dot-dirs مخفية + شفافية العدّ؛ no-match message
 *   list/walk: skip dirs (node_modules/.git)
 *   bash: timeout إجباري (bashTimeoutOverrideMs) يقتل ويصرح؛ output ضخم
 *         (maxBuffer) يحلّ بلا تعليق
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TOOLS, pyrunTool } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const T = Object.fromEntries(TOOLS.map((t) => [t.spec.name, t]));
const WS = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-audit-"));
const ctx = {
  cwd: WS,
  approve: async () => true,
  requestApproval: async () => true,
  status() {},
  bashTimeoutOverrideMs: 10_000, // إجهاد الـ bash: قتل سريع مقصود
};

const wrap = (p) => async (fn) => {
  try { const r = await fn(); return { ok: true, r }; }
  catch (e) { return { ok: false, e }; }
};

(async () => {
  /* ── fixtures ── */
  fs.writeFileSync(path.join(WS, "arabic.py"), "# تعليق عربي\nvalue = 'قيمة'\nprint(value)\n", "utf8");
  fs.writeFileSync(path.join(WS, "app.py"), "def main():\n    return 42\n", "utf8");
  fs.writeFileSync(path.join(WS, ".env"), "API_KEY=sk-secret-123\nDB_HOST=localhost\n", "utf8");
  fs.mkdirSync(path.join(WS, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(WS, "node_modules", "pkg", "junk.py"), "HIT_SHOULD_NOT_APPEAR\n", "utf8");
  fs.writeFileSync(path.join(WS, "big.log"), ("x".repeat(120) + "\n").repeat(20_000)); // ~2.4MB > 2MB cap
  fs.writeFileSync(path.join(WS, "notes.txt"), "needle here\n", "utf8");
  fs.writeFileSync(path.join(WS, ".gitignore"), "notes.txt\n", "utf8");

  /* ── READ ── */
  {
    const r = await T.read.run({ path: "arabic.py" }, ctx);
    assert(r.output.includes("تعليق عربي") && r.output.includes("قيمة"), "read a) Arabic UTF-8 content intact");
    assert(/\[file: 3 lines total\]/.test(r.output), "read b) metadata line reports the line count");
    const r2 = await T.read.run({ path: "arabic.py", offset: 2, limit: 1 }, ctx);
    assert(r2.output.includes("value") && !r2.output.includes("تعليق"), "read c) offset/limit window works");
    const nf = await wrap()(async () => T.read.run({ path: "missing.py" }, ctx));
    assert(!nf.ok && nf.e.message.includes("File not found"), "read d) missing file → clear ToolError bounce");
    const secret = await T.read.run({ path: ".env" }, ctx);
    assert(!secret.output.includes("sk-secret-123") && secret.output.includes("[REDACTED]"), "read e) .env secret value REDACTED (key stays visible)");
    assert(secret.output.includes("DB_HOST=localhost"), "read e2) .env non-secret lines stay readable");

    /* AST_READ GATE (mechanical): >800 lines whole-file reads are refused; <=800 lines read whole */
    const medFile = path.join(WS, "medium.py");
    fs.writeFileSync(medFile, Array.from({ length: 400 }, (_, k) => `# line ${k + 1}`).join("\n"), "utf8");
    const medOk = await T.read.run({ path: "medium.py" }, ctx);
    assert(medOk.output.includes("line 400"), "read f0) 400-line file reads whole without refusal (limit=800)");
    const bigFile = path.join(WS, "hundreds.py");
    fs.writeFileSync(bigFile, Array.from({ length: 820 }, (_, k) => `# line ${k + 1}`).join("\n"), "utf8");
    const preview = await T.read.run({ path: "hundreds.py" }, ctx);
    assert(preview.truncated === true && preview.output.includes("line 220") && preview.output.includes("line 820") && preview.output.includes("ast_read"),
      "read f) >800-line whole-file read returns Head+Tail preview with ast_read hint");
    assert(preview.output.includes("allow_full"), "read f2) the preview names the explicit allow_full escape");
    const allowed = await T.read.run({ path: "hundreds.py", allow_full: true }, ctx);
    assert(allowed.output.includes("line 820"), "read g) allow_full: true → the whole file reads");
    const windowed = await T.read.run({ path: "hundreds.py", offset: 810, limit: 5 }, ctx);
    assert(windowed.output.includes("line 812"), "read h) offset/limit reads stay open (targeted windows)");
    const small = await T.read.run({ path: "arabic.py" }, ctx);
    assert(small.output.includes("تعليق عربي"), "read i) small files (<800 lines) read whole as before");
  }

  /* ── EDIT ── */
  {
    const miss = await wrap()(async () => T.edit.run({ path: "app.py", oldString: "return 43", newString: "return 44" }, ctx));
    assert(!miss.ok && miss.e.message.includes("oldString not found"), "edit a) oldString not found → honest bounce (never silent no-op)");
    const ok = await T.edit.run({ path: "app.py", oldString: "return 42", newString: "return 42  # audited" }, ctx);
    assert(ok.output.includes("app.py") && /Edited|1 replacement/.test(ok.output), "edit b) matching edit lands on disk");
    assert(fs.readFileSync(path.join(WS, "app.py"), "utf8").includes("# audited"), "edit c) the edit is really on disk");
    const dup = await wrap()(async () => T.edit.run({ path: "app.py", oldString: "return 42  # audited", newString: "return 42  # audited" }, ctx));
    assert(!dup.ok, "edit d) identical old==new → rejected (no-op protection)");
  }

  /* ── GREP ── */
  {
    const noPat = await wrap()(async () => T.grep.run({ path: "." }, ctx));
    assert(!noPat.ok && noPat.e.message.includes("MISSING PATTERN"), "grep a) missing pattern → helpful ToolError");
    const badRe = await wrap()(async () => T.grep.run({ pattern: "([unclosed", path: "." }, ctx));
    assert(!badRe.ok && badRe.e.message.includes("Invalid regex"), "grep b) invalid regex → clear ToolError");
    const ar = await T.grep.run({ pattern: "قيمة", include: "*.py", path: "." }, ctx);
    assert(ar.output.includes("arabic.py") && ar.output.includes("قيمة"), "grep c) Arabic content matches (UTF-8)");
    const big = await T.grep.run({ pattern: "x+", include: "*.log", path: "." }, ctx);
    assert(big.output.includes("ignored") && !big.output.includes("xxxxx"), "grep d) >2MB file skipped AND counted (never hangs)");
    const git = await T.grep.run({ pattern: "needle", path: "." }, ctx);
    assert(git.output.includes("notes.txt"), "grep e) .gitignore'd files ARE greppable (design: dot files visible — documented behavior)");
    const nm = await T.grep.run({ pattern: "HIT_SHOULD_NOT_APPEAR", path: "." }, ctx);
    assert(!nm.output.includes("node_modules"), "grep f) node_modules skipped");
  }

  /* ── GLOB ── */
  {
    const g = await T.glob.run({ pattern: "**/*.py", path: "." }, ctx);
    assert(g.output.includes("arabic.py") && !g.output.includes("node_modules"), "glob a) matches py files, node_modules skipped");
    const noMatch = await T.glob.run({ pattern: "**/*.nonexistent", path: "." }, ctx);
    assert(noMatch.output.includes("No files matched"), "glob b) no-match message is explicit");
  }

  /* ── LIST / WALK ── */
  {
    const l = await T.list.run({ path: "." }, ctx);
    assert(l.output.includes("arabic.py") && l.output.includes("big.log"), "list a) entries with sizes");
    const w = await T.walk.run({ path: "." }, ctx);
    assert(w.output.includes("arabic.py") && !w.output.includes("node_modules"), "walk a) tree skips node_modules");
  }

  /* ── BASH (stress: timeout + huge output) ── */
  {
    const t0 = Date.now();
    const slow = await T.bash.run({ command: "node -e \"setTimeout(function(){},30000)\"", timeout: 600 }, ctx);
    const dt = Date.now() - t0;
    assert(dt < 20_000, "bash a) timeout enforced fast (override cap) — killed in " + dt + "ms");
    assert(/timeout|killed|TIMEOUT/i.test(slow.output), "bash b) the kill is HONESTLY reported as a timeout");
    const huge = await T.bash.run({ command: "node -e \"console.log('x'.repeat(9000000))\"" }, ctx);
    assert(typeof huge.output === "string" && huge.output.length > 0, "bash c) maxBuffer overflow resolves (never hangs the round)");
  }

  console.log(fail === 0 ? `\nTOOLBOX AUDIT: ${pass} PASS / 0 FAIL` : `\nTOOLBOX AUDIT: ${pass} PASS / ${fail} FAIL`);
  try { fs.rmSync(WS, { recursive: true, force: true }); } catch { /* Windows may hold brief handles — best-effort cleanup */ }
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("AUDIT ERROR:", e.stack); process.exit(1); });
