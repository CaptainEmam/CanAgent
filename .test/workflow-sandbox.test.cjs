/* F7 regression (production hardening 2026-11-12): workflow sandbox REALM
 * ISOLATION. Empirical finding first: vm codeGeneration:{strings:false}
 * does NOT govern HOST-realm constructors — files.read.constructor IS the
 * host Function, and invoking it from inside the vm compiled and ran host
 * code (the classic escape to process/child_process). So the boundary is
 * reachability: the bootstrap rebuilds every facade global as a CONTEXT-
 * realm wrapper and deletes the raw host API; any in-context code generation
 * (eval / new Function / any .constructor chain) then throws EvalError.
 *
 * Proven here against dist/ (engine singleton, one process per file):
 *   - every classic escape vector returns BLOCKED (EvalError) or is undefined
 *   - the caught-SIGNAL path (hole) is equally closed — the script catches a
 *     context Error, never a host class
 *   - the facade still WORKS across the boundary: files.read, channels with
 *     async iteration, futures, and the full hole-park flow stay green
 *     (workflow.test.cjs / workflow-gate / resume-gate carry the parity). */
const fs = require("fs");
const os = require("os");
const path = require("path");

const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const { workflowEngine } = require("../dist/workflow/engine.js");
const { compileWorkflow } = require("../dist/workflow/compile.js");
const { FACADE_DTS } = require("../dist/workflow/facade.js");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-wf-sandbox-"));
fs.writeFileSync(path.join(TMP, "sample.txt"), "hello-realm", "utf8");

workflowEngine.configure({
  tools: [],
  getCfg: () => ({ model: "f", baseURL: "http://127.0.0.1:1", apiKey: "k", permissions: {}, plugins: { enabled: false } }),
  getCwd: () => TMP,
  emit: () => {},
  stateDir: path.join(TMP, "wf-state"),
  makeProvider: () => ({
    chatAuto: async () => ({ content: "done", finishReason: "stop", reasoning: "" }),
    chatTools: async () => ({ content: "done", finishReason: "stop", reasoning: "", toolCalls: [] }),
  }),
});

async function probeSnippet(code) {
  try {
    return await workflowEngine.evalSnippet(code, 15_000);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), thrown: true };
  }
}

/** Every escape probe returns a STRING verdict from inside the sandbox:
 *  "ESCAPED:..." is a security failure, "BLOCKED:..." is the pass. */
(async () => {
  let fails = 0;
  const check = (c, n) => { if (!c) fails++; assert(c, n); };

  /* ── 1. reachability: nothing host-side is visible ── */
  {
    const r = await probeSnippet('const g = globalThis as any; return String(typeof g.process) + "|" + String(typeof g.__rawApi);');
    check(r.ok === true && r.result === "undefined|undefined", "reach: process AND the raw host API are undefined inside the sandbox");
  }
  {
    // the context realm HAS a real Function/eval — but codeGeneration:false
    // makes every call a EvalError (that is the design; shadowing is moot)
    const r = await probeSnippet(
      'try { const F = (globalThis as any).Function; const v = F("return 1")(); return "RAN:" + v; } catch (e) { return "BLOCKED:" + (e as any).constructor.name; }',
    );
    check(r.ok === true && String(r.result).startsWith("BLOCKED:EvalError"), "reach: in-context Function exists but is code-generation-dead");
  }
  {
    const r = await probeSnippet(
      'try { (globalThis as any).eval("1+1"); return "RAN"; } catch (e) { return "BLOCKED:" + (e as any).constructor.name; }',
    );
    check(r.ok === true && String(r.result).startsWith("BLOCKED:EvalError"), "reach: in-context eval is code-generation-dead");
  }

  /* ── 2. the classic escapes — each must end EvalError-blocked ── */
  {
    const r = await probeSnippet(
      'try { const F = (files.read as any).constructor; const P = F("return process")(); return "ESCAPED:" + typeof P; } catch (e) { return "BLOCKED:" + (e as any).constructor.name; }',
    );
    check(r.ok === true && String(r.result).startsWith("BLOCKED:EvalError"), `escape files.read.constructor → ${r.ok ? r.result : r.error}`);
  }
  {
    const r = await probeSnippet(
      'try { const F = (({ a: 1 }).constructor as any).constructor; const P = F("return process")(); return "ESCAPED:" + typeof P; } catch (e) { return "BLOCKED:" + (e as any).constructor.name; }',
    );
    check(r.ok === true && String(r.result).startsWith("BLOCKED:EvalError"), "escape args-object .constructor.constructor → BLOCKED:EvalError");
  }
  {
    const r = await probeSnippet(
      'try { const F = ((() => {}) as any).constructor; const P = F("return process")(); return "ESCAPED:" + typeof P; } catch (e) { return "BLOCKED:" + (e as any).constructor.name; }',
    );
    check(r.ok === true && String(r.result).startsWith("BLOCKED:EvalError"), "escape arrow-fn .constructor → BLOCKED:EvalError");
  }
  {
    const r = await probeSnippet(
      'try { const F = (new Error() as any).constructor.constructor; const P = F("return process")(); return "ESCAPED:" + typeof P; } catch (e) { return "BLOCKED:" + (e as any).constructor.name; }',
    );
    check(r.ok === true && String(r.result).startsWith("BLOCKED:EvalError"), "escape Error-class chain → BLOCKED:EvalError");
  }

  /* ── 3. the facade still works across the boundary ── */
  {
    const r = await probeSnippet('const t = await files.read("sample.txt"); return t;');
    check(r.ok === true && r.result === "hello-realm", "works: files.read returns real content across the boundary");
  }
  {
    const r = await probeSnippet(
      'const ch = channel<number>("t");\n' +
      'const f = future(async () => { for (let i = 1; i <= 3; i++) { ch.send(i); } ch.close(); return 1; });\n' +
      'let sum = 0;\nfor await (const v of ch) { sum += v; }\nawait f;\nreturn sum;',
    );
    check(r.ok === true && r.result === 6, "works: channel + future + async iteration (sum=3+2+1)");
  }

  /* ── 4. the caught-SIGNAL path (real run): a hole signal caught by the
   * script hands over a context Error, never a host class ── */
  {
    const SCRIPT = [
      'phase("s");',
      'const a = agent("w");',
      'await a.ask("warm");',
      'try {',
      '  return await hole<string>("gate", "d");',
      '} catch (e) {',
      '  const C = (e as any).constructor;',
      '  try {',
      '    const F = (C as any).constructor;',
      '    return "ESCAPED:" + typeof F("return process")();',
      '  } catch (e2) {',
      '    return "BLOCKED:" + (e2 as any).constructor.name;',
      '  }',
      '}',
    ].join("\n");
    const c = compileWorkflow(SCRIPT, { facadeDts: FACADE_DTS });
    check(!!c.js, "signal: script compiles");
    const created = await workflowEngine.create({ name: "sandbox-signal", script: SCRIPT });
    const id = created.runId;
    let final;
    const t0 = Date.now();
    for (;;) {
      final = workflowEngine.snapshot(id);
      if (final && ["completed", "errored", "stopped", "waiting-hole", "waiting-question"].includes(final.status)) break;
      if (Date.now() - t0 > 30_000) throw new Error("signal run did not settle");
      await new Promise((r2) => setTimeout(r2, 100));
    }
    check(final.status === "completed" && String(final.result).startsWith("BLOCKED:EvalError"),
      `signal: caught-hole escape attempt → ${final.status}/${JSON.stringify(final.result).slice(0, 60)}`);
  }

  console.log(fails === 0 ? "\nworkflow-sandbox: ALL PASS" : `\nworkflow-sandbox: ${fails} FAILING`);
  process.exitCode = fails === 0 ? 0 : 1;
})().catch((e) => {
  console.log("FAIL  workflow-sandbox crashed: " + (e && e.message));
  process.exitCode = 1;
});
