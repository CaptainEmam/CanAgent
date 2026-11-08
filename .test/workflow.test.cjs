/* harness: dynamic-workflows engine — compile, journal replay, holes, amend,
 * artifacts, eval snippets. Runs against dist/ with a SCRIPTED provider, so
 * no model is needed (the loop.test.cjs pattern). */
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const { workflowEngine } = require("../dist/workflow/engine.js");
const { compileWorkflow } = require("../dist/workflow/compile.js");
const { FACADE_DTS } = require("../dist/workflow/facade.js");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-wf-"));
const cfg = {
  model: "fake-model", baseURL: "http://127.0.0.1:1", apiKey: "k",
  maxIterations: 10, requestTimeoutMs: 30000, maxTokens: null,
  contextCharLimit: 100000, permissions: { bash: "allow", write: "allow", edit: "allow" },
  plugins: { enabled: false },
};

let providerCalls = 0;
function makeScriptedProvider(replies) {
  // replies: array of final answers (one per subagent ask, in order)
  const it = { i: 0 };
  return {
    calls: it,
    chatAuto: async (messages) => {
      providerCalls++;
      const reply = replies[Math.min(it.i++, replies.length - 1)] ?? "{}";
      return { content: reply, finishReason: "stop", reasoning: "" };
    },
    chatTools: async (messages) => {
      providerCalls++;
      const reply = replies[Math.min(it.i++, replies.length - 1)] ?? "{}";
      return { content: reply, finishReason: "stop", reasoning: "", toolCalls: [] };
    },
    chatStream: async (messages, onToken) => {
      providerCalls++;
      const reply = replies[Math.min(it.i++, replies.length - 1)] ?? "";
      onToken(reply);
      return { content: reply, finishReason: "stop", reasoning: "" };
    },
  };
}

workflowEngine.configure({
  tools: [],
  getCfg: () => cfg,
  getCwd: () => process.cwd(),
  emit: () => {},
  stateDir: path.join(TMP, "wf-state"),
});

async function settled(id, timeoutMs = 120000) {
  const t0 = Date.now();
  for (;;) {
    const s = workflowEngine.snapshot(id);
      if (s && (s.status === "completed" || s.status === "errored" || s.status === "stopped" || s.status === "waiting-hole" || s.status === "waiting-question")) return s;
    if (Date.now() - t0 > timeoutMs) throw new Error("run did not settle in time: " + id);
    await new Promise((r) => setTimeout(r, 150));
  }
}

(async () => {
  /* ── 1. compile: a good script produces JS + interfaces + schema rewrite ── */
  {
    const src = [
      "interface Verdict {",
      "  /** Whether it holds. */",
      "  ok: boolean;",
      "}",
      'phase("check");',
      'const a = agent("judge");',
      "const v = await a.ask<Verdict>(\"Judge it.\");",
      "return { ok: v.ok };",
    ].join("\n");
    const c = compileWorkflow(src, { facadeDts: FACADE_DTS });
    assert(!!c.js && c.diagnostics.length === 0, "compile: clean script produces JS");
    assert(!!c.interfaces.Verdict && c.interfaces.Verdict.includes("Whether it holds."), "compile: interface schema extracted with JSDoc");
    assert(c.js.includes('"Verdict"'), "compile: ask<T> type argument travels to runtime");
  }

  /* ── 2. compile: type errors map to user line numbers ── */
  {
    const src = [
      'phase("check");',
      "const x: number = \"not a number\";",
      "return x;",
    ].join("\n");
    const c = compileWorkflow(src, { facadeDts: FACADE_DTS });
    assert(c.js === null && c.diagnostics.length > 0, "compile: type error blocks the run");
    assert(c.diagnostics.some((d) => d.line === 2), "compile: diagnostic line maps to the user's line 2");
  }

  /* ── 3. full E2E: ask + world.run + report + artifact.markdown ── */
  let runId1 = "";
  {
    const provider = makeScriptedProvider([
      '```json\n{ "summary": "found the bug in src/a.ts" }\n```',
    ]);
    workflowEngine.configure({ makeProvider: () => provider });
    providerCalls = 0;
    const r = await workflowEngine.create({
      name: "e2e",
      script: [
        'interface Finding { summary: string }',
        'phase("Investigate");',
        'const finder = agent("finder", "You find things.");',
        'const f = await finder.ask<Finding>("Find the bug.");',
        'phase("Gate on a real command");',
        'const gate = await world.run("node", ["-e", "console.log(40+2)"]);',
        "report({ finding: f.summary });",
        'await artifact.markdown("report", "# found\\n" + f.summary, { title: "Report" });',
        "return { verdict: f.summary, gate: gate.stdout.trim(), gateCode: gate.exitCode };",
      ].join("\n"),
    });
    assert(r.ok, "create: e2e run started");
    if (!r.ok) throw new Error("e2e failed to start");
    runId1 = r.runId;
    const s = await settled(runId1);
    assert(s.status === "completed", "e2e: run completed (got " + s.status + " " + (s.error || "") + ")");
    assert(s.result && s.result.verdict === "found the bug in src/a.ts", "e2e: typed ask parsed as JSON");
    assert(s.result && s.result.gate === "42" && s.result.gateCode === 0, "e2e: world.run executed for real");
    assert(s.reports === 1, "e2e: report recorded");
    const md = s.artifacts.find((a) => a.id === "report");
    assert(md && md.path && fs.existsSync(md.path), "e2e: markdown artifact written to disk");
    assert(providerCalls === 1, "e2e: exactly one live subagent ask");
  }

  /* ── 4. amend with unchanged script: journal replay, zero new asks ── */
  {
    const run = workflowEngine.getRun(runId1);
    providerCalls = 0;
    const r = await workflowEngine.amend(runId1, {});
    assert(r.ok && r.newRunId, "amend: unchanged script accepted (cache import)");
    const s = await settled(r.newRunId);
    assert(s.status === "completed", "amend: replay completed");
    assert(providerCalls === 0, "amend: finished work settled from cache (0 provider calls)");
    assert(s.result && s.result.gate === "42", "amend: cached world.run result replayed");
  }

  /* ── 5. hole: park → fill → resume with journal replay ── */
  {
    const provider = makeScriptedProvider([
      '```json\n{ "dirs": ["src"] }\n```',
      '```json\n{ "chapters": 1 }\n```',
    ]);
    workflowEngine.configure({ makeProvider: () => provider });
    providerCalls = 0;
    const r = await workflowEngine.create({
      name: "hole-flow",
      script: [
        'interface Survey { dirs: string[] }',
        'interface Guide { title: string }',
        'phase("Survey");',
        'const surveyor = agent("surveyor");',
        'const survey = await surveyor.ask<Survey>("List dirs.");',
        'return await hole<Guide>("decide-guide", `survey: ${JSON.stringify(survey)}`);',
      ].join("\n"),
    });
    assert(r.ok, "hole: run started");
    if (!r.ok) throw new Error("hole run failed to start");
    const parked = await settled(r.runId);
    assert(parked.status === "waiting-hole" && parked.waitingHole, "hole: run parked at the hole");
    assert(parked.waitingHole.prompt.includes("survey"), "hole: the prompt carries the survey values");
    const holeId = parked.waitingHole.holeId;

    const fill = await workflowEngine.fillHole(r.runId, holeId, [
      'interface GuideOut { chapters: number }',
      'phase("Write the guide");',
      'const writer = agent("writer");',
      'const g = await writer.ask<GuideOut>("Write the guide.");',
      'await artifact.markdown("guide", "# guide", { title: "Guide", primary: true });',
      "return { title: \"Guide\", chapters: g.chapters };",
    ].join("\n"));
    assert(fill.ok, "hole: fill spliced + resumed" + (fill.diagnostics ? " — " + JSON.stringify(fill.diagnostics) : ""));
    const done = await settled(r.runId);
    assert(done.status === "completed", "hole: run completed after fill");
    assert(done.result && done.result.chapters === 1, "hole: the fill's result is the run's result");
    assert(providerCalls === 2, "hole: pre-hole ask replayed from journal (only the fill's ask ran live) — got " + providerCalls);
    const primary = done.artifacts.find((a) => a.primary);
    assert(primary && primary.id === "guide", "hole: primary artifact marked");
  }

  /* ── 6. report salvage: a mid-run failure keeps the reported items ── */
  {
    const provider = makeScriptedProvider(['```json\n{ "n": 1 }\n```']);
    workflowEngine.configure({ makeProvider: () => provider });
    const r = await workflowEngine.create({
      name: "salvage",
      script: [
        'phase("Work");',
        'const w = agent("worker");',
        'await w.ask("produce one item");',
        "report({ item: 1 });",
        "report({ item: 2 });",
        'throw new Error("mid-run logic failure");',
      ].join("\n"),
    });
    assert(r.ok, "salvage: run started");
    if (!r.ok) throw new Error("salvage failed to start");
    const s = await settled(r.runId);
    assert(s.status === "errored", "salvage: run errored honestly");
    assert(s.reports === 2, "salvage: reported items survive the failure");
  }

  /* ── 7. channel + future pipeline ── */
  {
    const r = await workflowEngine.create({
      name: "pipeline",
      script: [
        'phase("Run the pipeline");',
        'const ch = channel<number>("nums");',
        "const out: number[] = [];",
        "const producer = future(async () => {",
        "  try {",
        "    for (const n of [1, 2, 3]) ch.send(n);",
        "  } finally { ch.close(); }",
        "});",
        "const consumer = future(async () => {",
        "  for await (const n of ch) out.push(n);",
        "});",
        "await Promise.all([producer, consumer]);",
        'const gate = await world.run("node", ["-v"]);',
        "return { sum: out.reduce((a, b) => a + b, 0), count: out.length, gate: gate.exitCode };",
      ].join("\n"),
    });
    assert(r.ok, "pipeline: run started");
    if (!r.ok) throw new Error("pipeline failed to start");
    const s = await settled(r.runId);
    assert(s.status === "completed" && s.result.sum === 6 && s.result.count === 3, "pipeline: channel delivers FIFO, close ends the stream");
  }

  /* ── 8. files.glob (recorded read, real workspace) ── */
  {
    const r = await workflowEngine.create({
      name: "files",
      script: [
        'phase("Read the tree and gate on a command");',
        'const paths = await files.glob("src/workflow/*.ts");',
        'const gate = await world.run("node", ["-v"]);',
        'return { count: paths.length, hasEngine: paths.some((p) => p.includes("engine.ts")), gate: gate.exitCode };',
      ].join("\n"),
    });
    assert(r.ok, "files: run started");
    if (!r.ok) throw new Error("files run failed to start");
    const s = await settled(r.runId);
    assert(s.status === "completed" && s.result.hasEngine === true && s.result.count >= 2, "files: glob finds the workflow modules");
  }

  /* ── 9. eval snippet: world read works, agent() is refused ── */
  {
    const good = await workflowEngine.evalSnippet([
      "const paths = await files.glob(\"src/workflow/*.ts\");",
      "log(\"found \" + paths.length);",
      "return { n: paths.length };",
    ].join("\n"));
    assert(good.ok && good.result.n >= 2 && good.logs.length === 1, "snippet: world read + log work");
    const bad = await workflowEngine.evalSnippet("return agent(\"x\").ask(\"hi\");");
    assert(!bad.ok && bad.diagnostics.some((d) => d.message.includes("not available")), "snippet: agent() refused with a dedicated diagnostic");
  }

  /* ── 10. stop: a running workflow aborts and is resumable ── */
  {
    const provider = makeScriptedProvider(['```json\n{"slow":true}\n```']);
    workflowEngine.configure({ makeProvider: () => provider });
    const r = await workflowEngine.create({
      name: "stoppable",
      script: [
        'phase("Long work");',
        'const a = agent("worker");',
        'await a.ask("do it");',
        'await world.run("node", ["-e", "setTimeout(()=>{}, 6000)"], { timeoutMs: 30000 });',
        "return { done: true };",
      ].join("\n"),
    });
    assert(r.ok, "stop: run started");
    if (!r.ok) throw new Error("stop run failed to start");
    await new Promise((res) => setTimeout(res, 1200)); // let the ask start
    await workflowEngine.stop(r.runId);
    const s = await settled(r.runId, 20000);
    assert(s.status === "stopped", "stop: running run stops promptly");
    const rr = await workflowEngine.resume(r.runId);
    assert(rr.ok, "stop: stopped run resumes");
    const s2 = await settled(r.runId, 120000);
    assert(s2.status === "completed", "stop: resumed run completes — got " + s2.status + " " + (s2.error || "") + " result=" + JSON.stringify(s2.result));
  }

  /* ── 11. structural analyzer ── */
  {
    const bad = (src) => (compileWorkflow(src, { facadeDts: FACADE_DTS }).diagnostics || []).map((d) => d.message).join(" | ");
const c1 = compileWorkflow('phase(\"g\"); const u = await world.run(varName); return 1;', { facadeDts: FACADE_DTS });
    assert(c1.diagnostics.some((d) => d.message.includes("compile-time string literal")), "analyzer: world.run command must be a literal");
const c2 = compileWorkflow('phase(\"g\"); const a = agent(\"dup\"); const b = agent(\"dup\"); return 1;', { facadeDts: FACADE_DTS });
    assert(c2.diagnostics.some((d) => d.message.includes("created twice")), "analyzer: duplicate literal agent name refused");
const c3 = compileWorkflow('phase(\"g\"); await hole(\"h\", \"p\"); return 1;', { facadeDts: FACADE_DTS });
    assert(c3.diagnostics.some((d) => d.message.includes("explicit type argument")), "analyzer: hole requires an explicit type argument");
const c4 = compileWorkflow('phase(\"g\"); const h = hole<Guide2>(\"h\", \"p\"); return h;', { facadeDts: FACADE_DTS });
    assert(c4.diagnostics.some((d) => d.message.includes("must be awaited")), "analyzer: hole must be awaited");
const c5 = compileWorkflow('phase(\"g\"); const xs = [1].map(() => hole<Guide2>(\"h\", \"p\")); return 1;', { facadeDts: FACADE_DTS });
    assert(c5.diagnostics.some((d) => d.message.includes("fan-out callback")), "analyzer: hole inside a fan-out callback refused");
const c6 = compileWorkflow('phase(\"setup only\"); const n = 1 + 1; return n;', { facadeDts: FACADE_DTS });
    assert(c6.diagnostics.some((d) => d.message.includes("at least one subagent ask or one world.run")), "analyzer: phase without ask/world.run refused");
const c7 = compileWorkflow('phase(\"g\"); const r = report({ a: 1 }, tagVar); return r;', { facadeDts: FACADE_DTS });
    assert(c7.diagnostics.some((d) => d.message.includes("compile-time string literal")), "analyzer: report tag must be a literal");
const c8 = compileWorkflow('phase(\"g\"); const x = [1].map((i) => { artifact.chart(\"c\", { x: { field: \"a\" }, y: { field: \"b\" } }); return i; }); return x;', { facadeDts: FACADE_DTS });
    assert(c8.diagnostics.some((d) => d.message.includes("top level")), "analyzer: preset artifact inside a callback refused");
const good = compileWorkflow('phase(\"g\"); const a = agent(\"w\"); await a.ask(\"do it\"); await world.run(\"node\", [\"-v\"]); return 1;', { facadeDts: FACADE_DTS });
    assert(good.js && good.diagnostics.length === 0, "analyzer: the well-formed script still compiles clean");
  }

  /* ── 12. deadlock watchdog: a forgotten close() dies with a diagnosis ── */
  {
    const src = [
      'phase("drain");',
      'const gate = await world.run("node", ["-v"]);',
      'const ch = channel<number>("lonely");',
      'const out: number[] = [];',
      'for await (const n of ch) out.push(n);',
      'return out;',
    ].join("\n");
    const r = await workflowEngine.create({ name: "deadlock", script: src });
    const s = await settled(r.runId, 30000);
    assert(
      s.status === "errored" && String(s.error).includes("DeadlockDetected") && String(s.error).includes("lonely"),
      "watchdog: a forgotten close() dies with DeadlockDetected naming the channel",
    );
  }

  /* ── 13. deadlock watchdog must NOT fire on a healthy producer/consumer ── */
  {
    const src = [
      'phase("pump");',
      'const ch = channel<number>("pipe");',
      'const got: number[] = [];',
      'const producer = future(async () => {',
      '  try { for (const n of [1, 2, 3]) { await world.run("node", ["-e", "1"]); ch.send(n); } } finally { ch.close(); }',
      '});',
      'const consumer = future(async () => { for await (const n of ch) got.push(n); });',
      'await Promise.all([producer, consumer]);',
      'return got;',
    ].join("\n");
    const r = await workflowEngine.create({ name: "healthy", script: src });
    const s = await settled(r.runId, 60000);
    assert(
      s.status === "completed" && JSON.stringify(s.result) === "[1,2,3]",
      "watchdog: healthy producer/consumer completes untouched (no false deadlock)",
    );
  }

  /* ── 14. escalation: askUser parks the run, the answer replays from journal ── */
  {
    const provider = makeScriptedProvider(["worker done"]);
    workflowEngine.configure({ makeProvider: () => provider });
    const src = [
      'phase("decide");',
      'const answer = await askUser("Which color should the primary button be?");',
      'phase("work");',
      'const a = agent("worker");',
      'const reply = await a.ask("Do the small task.");',
      'return { answer, reply };',
    ].join("\n");
    const r = await workflowEngine.create({ name: "escalate", script: src });
    const s1 = await settled(r.runId, 30000);
    assert(
      s1.status === "waiting-question" && typeof s1.pendingQuestion?.questionId === "string" && s1.pendingQuestion.questionId.startsWith("question#"),
      "escalation: askUser parks the run as waiting-question with a site id",
    );
    assert(
      String(s1.pendingQuestion?.question).includes("Which color"),
      "escalation: the question text travels to the snapshot",
    );
    // wrong question id is refused
    const bad = await workflowEngine.answerQuestion(r.runId, "question#nope", "x");
    assert(!bad.ok && String(bad.error).includes("question_not_waiting"), "escalation: a mismatched question id is refused");
    const a = await workflowEngine.answerQuestion(r.runId, s1.pendingQuestion.questionId, "blue");
    assert(a.ok, "escalation: answerQuestion records the answer and replays");
    const s2 = await settled(r.runId, 60000);
    assert(
      s2.status === "completed" && s2.result && s2.result.answer === "blue",
      "escalation: the replayed run returns the recorded answer",
    );
    // the subagent ask ran live exactly once (the replay settled it from cache, not a second provider call)
    assert(provider.calls.i === 1, "escalation: the replay settled the earlier ask from cache (one provider call)");
    assert(s2.result && s2.result.reply === "worker done", "escalation: untyped ask returns the reply text (facade contract)");
  }

  /* ── 15. compile: askUser counts as stage content and is banned in snippets ── */
  {
    const ok = compileWorkflow('phase("g"); const a = await askUser("pick one"); return a;', { facadeDts: FACADE_DTS });
    assert(!!ok.js && ok.diagnostics.length === 0, "escalation: askUser satisfies the phase-coverage rule and compiles clean");
    const sn = compileWorkflow('const a = await askUser("pick"); return a;', { facadeDts: FACADE_DTS, virtualName: "snippet.ts", forbid: ["agent", "askUser"] });
    assert(sn.diagnostics.some((d) => d.message.toLowerCase().includes("askuser")), "escalation: askUser is refused inside a snippet");
    // regression: an ask<T> INSIDE a hole<T>(…, body) callback still gets its
    // schema name (the hole rewrite used to short-circuit the traversal)
    const nested = compileWorkflow(
      [
        'interface Guide { title: string }',
        'phase("g");',
        'return await hole<Guide>("d", "p", async () => {',
        '  interface Out { title: string; chapters: number }',
        '  const w = agent("w");',
        '  const r = await w.ask<Out>("Write.");',
        '  return r;',
        '});',
      ].join("\n"),
      { facadeDts: FACADE_DTS },
    );
    assert(!!nested.js && nested.js.includes('"Out"'), "compile: ask<T> inside a hole body callback keeps its schema name");
  }

  /* ── 16. amend drains the in-flight work (agent resume mid-request) ── */
  {
    const src = [
      'phase("slow gate");',
      'const gate = await world.run("node", ["-e", "setTimeout(()=>console.log(42),1200)"]);',
      'return { v: gate.stdout.trim() };',
    ].join("\n");
    const r = await workflowEngine.create({ name: "drain", script: src });
    // amend while the long world.run is IN FLIGHT (300ms into a 1200ms command)
    await new Promise((res) => setTimeout(res, 300));
    const am = await workflowEngine.amend(r.runId, {
      script: src.replace("return { v: gate.stdout.trim() };", "return { v2: gate.stdout.trim() };"),
    });
    assert(am.ok && am.newRunId, "drain: amend accepted mid-flight");
    // the drained predecessor journaled the completed in-flight world.run
    const prev = workflowEngine.getRun(r.runId);
    assert(prev.status === "stopped", "drain: predecessor stopped after the drain");
    assert(prev.journal.some((e) => e.kind === "world" && e.key.startsWith("world:node")), "drain: the in-flight world.run COMPLETED and was journaled (not aborted mid-request)");
    const s = await settled(am.newRunId, 30000);
    assert(s.status === "completed" && s.result && s.result.v2 === "42", "drain: amended run replays the drained work from cache");
  }

  /* ── 17. background notifications: unobserved settlements surface once ── */
  {
    const src = [
      'phase("quick");',
      'const gate = await world.run("node", ["-v"]);',
      "return { ok: true };",
    ].join("\n");
    const r = await workflowEngine.create({ name: "notify", script: src });
    await settled(r.runId, 30000);
    const notes = workflowEngine.drainSettledNotifications();
    assert(notes.some((n) => n.id === r.runId && n.status === "completed"), "notify: an unobserved completed run surfaces in drainSettledNotifications");
    assert(!workflowEngine.drainSettledNotifications().some((n) => n.id === r.runId), "notify: each settlement surfaces exactly once");
    // an observed run does NOT re-surface: markReported clears it
    const r2 = await workflowEngine.create({ name: "notify2", script: src });
    await settled(r2.runId, 30000);
    workflowEngine.markReported(r2.runId);
    assert(!workflowEngine.drainSettledNotifications().some((n) => n.id === r2.runId), "notify: a run the agent observed (markReported) never surfaces");
  }

  console.log("DONE");
  process.exit(0);
})().catch((e) => { console.log("FAIL  harness crashed — " + (e && e.stack || e)); process.exit(1); });
