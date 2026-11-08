/* C2 — research tool: PARALLEL read-only fan-out over the wired explore bus.
 * 2-4 questions run AT ONCE (wall = max, not sum), merged with per-question
 * headers; one failing subagent never fails the batch; >4 capped; single
 * question takes the direct path. */
const { researchTool } = require("../dist/tools/index.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const mkCtx = (explore) => ({ cwd: ".", approve: async () => true, explore });

(async () => {
  // (a) unwired context → clear, honest error
  const r0 = await researchTool.run({ questions: ["a", "b"] }, { cwd: ".", approve: async () => true });
  assert(r0.output.includes("RESEARCH UNAVAILABLE"), "research: unwired bus → honest error");

  // (b) 3 questions → all called, merged with headers, parallel timing
  const called = [];
  const t0 = Date.now();
  const ctx3 = mkCtx(async (task) => {
    called.push(task);
    await new Promise((r) => setTimeout(r, 120)); // each takes 120ms
    return { summary: `ANSWER for ${task}`, rounds: 1, aborted: false };
  });
  const r1 = await researchTool.run(
    { questions: ["auth flow?", "db models?", "test layout?"] },
    ctx3,
  );
  const wallMs = Date.now() - t0;
  assert(called.length === 3, "research: all 3 questions dispatched");
  assert(r1.output.includes("Q1: auth flow?") && r1.output.includes("Q2: db models?") && r1.output.includes("Q3: test layout?"), "research: per-question headers present");
  assert(r1.output.includes("ANSWER for auth flow?") && r1.output.includes("ANSWER for db models?"), "research: summaries merged");
  assert(wallMs < 300, `research: PARALLEL timing (3×120ms sequential would be ≥360ms; got ${wallMs}ms)`);
  assert(r1.output.includes("3/3 answered"), "research: honest answered count");

  // (c) one subagent fails → batch survives with a FAILED note
  const ctxF = mkCtx(async (task) => {
    if (task === "boom?") throw new Error("subagent exploded");
    return { summary: `ok: ${task}`, rounds: 1, aborted: false };
  });
  const r2 = await researchTool.run({ questions: ["fine one?", "boom?", "fine two?"] }, ctxF);
  assert(r2.output.includes("2/3 answered") && r2.output.includes("FAILED — subagent exploded"), "research: one failure → FAILED note, batch survives");
  assert(r2.output.includes("ok: fine one?") && r2.output.includes("ok: fine two?"), "research: healthy answers intact");

  // (d) >4 questions capped to 4
  const called4 = [];
  const ctx4 = mkCtx(async (t) => { called4.push(t); return { summary: "s", rounds: 1, aborted: false }; });
  await researchTool.run({ questions: ["1", "2", "3", "4", "5", "6"] }, ctx4);
  assert(called4.length === 4, "research: fan-out bounded at 4");

  // (e) single question → direct explore path (no fan-out header)
  const r3 = await researchTool.run({ questions: ["only one"] }, mkCtx(async (t) => ({ summary: `direct ${t}`, rounds: 2, aborted: false })));
  assert(r3.output === "direct only one" && !String(r3.output).includes("[research]"), "research: single question → direct path");

  // (f) empty/invalid questions → actionable guidance
  const r4 = await researchTool.run({}, mkCtx(async () => ({ summary: "s", rounds: 1, aborted: false })));
  assert(r4.output.includes("JSON array"), "research: empty → actionable guidance");

  console.log(`\nresearch: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
