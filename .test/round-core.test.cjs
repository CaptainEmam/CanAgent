/* ROUND-CORE unit tests (deep audit P2): src/agent/round-context.ts and
 * src/agent/round-guards.ts had ZERO test references — the prompt-window
 * builder and the per-round guard lifecycle were only ever exercised as a
 * side effect of 3983-line agent.ts via scripted mocks. These unit files
 * exist precisely so they can be tested directly (their own header docs say
 * so) — this file finally does that. */
const { compressToolMsg, sanitizeToolPairs, buildRoundContext, buildRoundBase, estimateRoundTokens } = require("./../dist/agent/round-context");
const { RoundGuards } = require("./../dist/agent/round-guards");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const M = (role, content, extra) => ({ role, content, ...(extra ?? {}) });

/* ── round-context: compressToolMsg ── */
{
  const short = "exit code 0";
  assert(compressToolMsg(short) === short, "compress: a short tool result passes through byte-identical");
  const long = "H".repeat(3000) + "\n" + "T".repeat(400) + "\nexit code 1: tests failed";
  const comp = compressToolMsg(long);
  assert(comp.length < long.length, "compress: a long tool result shrinks");
  assert(comp.startsWith("H".repeat(100)), "compress: keeps the HEAD");
  assert(comp.includes("chars of this old tool output compressed"), "compress: carries the omission marker");
  assert(comp.includes("exit code 1: tests failed"), "compress: ERROR-BEARING tail survives (exit-code lives at the end)");
}

/* ── round-context: sanitizeToolPairs ── */
{
  const orphan = sanitizeToolPairs([M("user", "hi"), M("tool", "result")]);
  assert(orphan.length === 1 && orphan[0].role === "user", "pairs: an orphan tool result with no assistant before it is DROPPED");

  const severed = sanitizeToolPairs([M("assistant", "call", { toolCalls: [{ id: "a", function: { name: "bash" } }] }), M("user", "next")]);
  assert(severed.length === 2 && severed[0].toolCalls === undefined, "pairs: an assistant toolCall with NO result row is severed gracefully (harmony template law)");

  const paired = sanitizeToolPairs([
    M("assistant", "call", { toolCalls: [{ id: "a" }] }),
    M("tool", "ok"),
    M("user", "next"),
  ]);
  assert(paired.length === 3 && paired[1].role === "tool", "pairs: a proper assistant→tool pair survives untouched");

  const afterOrphan = sanitizeToolPairs([M("tool", "orphan"), M("assistant", "call", { toolCalls: [{ id: "a" }] }), M("tool", "ok")]);
  assert(afterOrphan.length === 2 && afterOrphan[0].role === "assistant", "pairs: leading orphan dropped, following pair intact");
}

/* ── round-context: buildRoundBase ── */
{
  const identityFit = async (history) => history.slice();
  const mk = (over) => buildRoundBase({
    history: [M("system", "SYS")],
    emergencyWindow: false,
    turnToolCalls: 0,
    sessionFiles: new Map(),
    taskState: null,
    anchor: "",
    tokenBudget: 100000,
    fitToBudget: identityFit,
    ...over,
  });

  (async () => {
    /* anchor splice */
    const withAnchor = await mk({ anchor: "[TASK STATE] objective..." });
    assert(withAnchor.length === 2 && withAnchor[0].role === "system" && withAnchor[1].content === "[TASK STATE] objective...",
      "base: the task-state anchor lands right under the system prompt");

    /* compaction anchor: base shorter than history + session files + no anchor */
    const history = [M("system", "SYS"), M("user", "task one"), M("assistant", "done one"), M("user", "task two")];
    const compacting = await buildRoundBase({
      history,
      emergencyWindow: false,
      turnToolCalls: 0,
      sessionFiles: new Map([["src/a.ts", "created"], ["src/b.ts", "edited"]]),
      taskState: null,
      anchor: "",
      tokenBudget: 1, // force compaction
      fitToBudget: async () => [M("system", "SYS"), M("user", "task two")], // pretend history got compacted away
    });
    const sfNote = compacting.find((m) => m.content.includes("SESSION FILES ON DISK"));
    assert(!!sfNote && sfNote.content.includes("src/a.ts (created)") && sfNote.content.includes("src/b.ts (edited)"),
      "base: compaction never erases session files — the anchor note lists created/edited paths");

    /* plan-required note */
    const needsPlan = await mk({ turnToolCalls: 3 });
    assert(needsPlan.some((m) => m.content.startsWith("[plan required]")),
      "base: tools ran + no recorded task state → [plan required] standing note injected");

    const planned = await mk({ turnToolCalls: 3, taskState: { objective: "x", files: "", nextStep: "", openIssue: "" } });
    assert(!planned.some((m) => m.content.startsWith("[plan required]")),
      "base: once taskState exists the plan-required note VANISHES");

    /* emergency window: keeps system + first real task + last 4 (tool msgs
     * compressed). The window must OPEN with a toolCall-bearing assistant or
     * sanitizeToolPairs drops the trailing tool result as an orphan — that
     * ordering is itself the contract under test. */
    const TC = { toolCalls: [{ id: "a", function: { name: "bash", arguments: "{}" } }] };
    const em = await buildRoundBase({
      history: [
        M("system", "SYS"),
        M("user", "[context block]"),
        M("user", "the real task"),
        M("assistant", "work", TC),
        M("tool", "exit code 0"),
        M("assistant", "more work", TC),
        M("tool", "L".repeat(5000)),
        M("assistant", "third", TC),
        M("tool", "exit code 0"),
      ],
      emergencyWindow: true,
      turnToolCalls: 0,
      sessionFiles: new Map(),
      taskState: null,
      anchor: "",
      tokenBudget: 100000,
      fitToBudget: identityFit,
    });
    assert(em[0].content === "SYS", "emergency: system prompt survives first");
    assert(em.some((m) => m.content === "the real task"), "emergency: the FIRST real task user message is kept (anchor tier)");
    const compressed = em.find((m) => m.role === "tool" && m.content.includes("compressed"));
    assert(!!compressed, "emergency: oversized tool results inside the window are compressed");
    const toolAfter = em.find((m) => m.role === "tool" && m.content === "exit code 0");
    assert(!!toolAfter, "emergency: short tool results stay verbatim");
    assert(em.length === 6 && em[0].content === "SYS" && em[1].content === "the real task",
      "emergency: window shape = system + first real task + the sanitized last-4 tail");

    assert(Number.isFinite(estimateRoundTokens([M("user", "hello world")])), "estimateRoundTokens: finite number for a plain window");
    assert(estimateRoundTokens([M("user", "x".repeat(4000))]) > estimateRoundTokens([M("user", "hi")]),
      "estimateRoundTokens: grows with content size");
  })().then(finish);
}

/* ── round-guards: the R5/R7 lifecycle ── */
{
  const g = new RoundGuards();
  assert(g.budget(30) === 30, "guards: budget starts at the configured base (no bonus)");

  assert(g.greenGrant(30).granted === 0, "guards: a green run with NO armed red spends nothing");

  g.armRed();
  const grant1 = g.greenGrant(30);
  assert(grant1.granted === Math.max(4, Math.ceil(30 * 0.2)), "guards: grant = max(4, +20% of base)");
  assert(grant1.applied === grant1.granted && g.budget(30) === 36, "guards: first grant applies in full (under the +50% cap)");

  g.armRed();
  const grant2 = g.greenGrant(30);
  assert(grant2.granted === 6 && grant2.applied === 6 && g.budget(30) === 42,
    "guards: the second grant also applies in full (12 ≤ +50% cap of 15)");

  g.armRed();
  const grant3 = g.greenGrant(30);
  assert(grant3.granted === 6 && grant3.applied === 3 && g.budget(30) === 45,
    "guards: the +50% cap CLAMPS the applied delta (granted stays raw for the warn text)");

  g.armRed();
  const grant4 = g.greenGrant(30);
  assert(grant4.granted === 6 && grant4.applied === 0 && g.budget(30) === 45,
    "guards: at the cap a fresh grant applies NOTHING");

  /* R5 churn freeze ladder */
  const r1 = g.churnRedirect("src/loop.ts");
  assert(r1 === "arm" && g.freezePending.has("src/loop.ts") && !g.frozenFiles.has("src/loop.ts"),
    "R5: first churn redirect ARMS the freeze (pending, not frozen)");
  const r2 = g.churnRedirect("src/loop.ts");
  assert(r2 === "freeze" && !g.freezePending.has("src/loop.ts") && g.frozenFiles.has("src/loop.ts"),
    "R5: second redirect HARD-FREEZES the file");
  g.frozenFiles.add("src/other.ts");
  g.liftFreezes();
  assert(g.frozenFiles.size === 0, "R5: a green verification lifts ALL freezes");

  /* reset restores the per-turn contract */
  g.armRed();
  g.reset();
  assert(g.budget(30) === 30 && g.greenGrant(30).granted === 0 && g.frozenFiles.size === 0 && g.freezePending.size === 0,
    "guards: reset() restores the fresh-per-turn contract (bonus, arm, freezes all cleared)");
}

function finish() {
  console.log(`\nround-core: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
