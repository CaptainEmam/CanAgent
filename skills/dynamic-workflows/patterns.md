# Authoring patterns

Recurring shapes that the engine and facade are built around. Every snippet
uses the real facade names and compiles against the rules the compiler
enforces (literals where required, phases with stage content, awaited holes).

## 1. Fan-out over files or git

**What it is.** One subagent per item — changed files, matches, failures —
all dispatched at once with `Promise.all`, each member a distinctly named
agent so the journal can key its work.

**When to use.** Any embarrassingly parallel survey: summarize everything the
diff touched, triage each match of a grep, review a list of modules. Cap the
item list; each member is a full subagent run.

```ts
phase("Survey the diff");
const changed = (await git.changedFiles("HEAD")).slice(0, 12);
const verdicts = await Promise.all(changed.map((p, i) =>
  agent(`reviewer-${i}`).ask<FileVerdict>(   // computed names — never two literals
    `Read ${p} and judge whether the uncommitted change there is risky.`
  )
));
for (const v of verdicts) report({ path: v.path, risk: v.risk });
```

The fan-out callback may hold asks; it must NOT hold a `hole()` — a hole owed
per item would be owed while the items already run.

## 2. Gating loops on run state

**What it is.** A real command decides control flow: run it, check
`exitCode`, loop with a bounded attempt count until green or out of tries.

**When to use.** Fix-build loops, "make the test pass" cycles, waiting for a
server to come up. Always bound the loop.

```ts
phase("Build and fix");        // literal phase names — use log() for dynamic text
let gate = await world.run("npm", ["run", "build"], { output: { tail: 4000 } });
for (let attempt = 1; gate.exitCode !== 0 && attempt <= 3; attempt++) {
  log(`build failed (exit ${gate.exitCode}), attempt ${attempt}`);
  const fixer = agent(`fixer-${attempt}`);
  const plan = await fixer.ask<FixPlan>(
    `The build failed:\n${gate.stderr || gate.stdout}\nFind the cause and fix it.`
  );
  report({ attempt, change: plan.change });
  gate = await world.run("npm", ["run", "build"], { output: { tail: 4000 } });
}
return { green: gate.exitCode === 0 };
```

A completed process resolves even on nonzero exit — check `exitCode`, do not
rely on exceptions. Interpolate runtime values into `args`, never into the
command string.

## 3. Typed subagent results

**What it is.** Declare an interface IN the script and pass its name as the
type argument: `ask<T>()`. The compiler sends the interface's source (JSDoc
included) to the subagent as the answer format, parses the reply's JSON, and
gives you a typed value. Without a type argument, the answer is the reply text.

**When to use.** Whenever the next step consumes fields, not prose. One repair
round happens automatically if the JSON does not parse; two failures error the run.

```ts
interface Triage {
  /** The file this triage is about. */
  path: string;
  /** "fix" | "wontfix" | "unsure". */
  verdict: "fix" | "wontfix" | "unsure";
  /** One sentence of reasoning. */
  why: string;
}
const t = await agent("triage").ask<Triage>("Triage the TODO in src/a.ts.");
if (t.verdict === "fix") report({ path: t.path, why: t.why });
```

Keep field JSDoc short and concrete — it is literally what the subagent reads.

## 4. Holes: code you write later

**What it is.** `await hole<T>("name", prompt)` parks the branch as
`waiting-hole`. You later write ONLY the body's statements; the fill is
spliced where the hole stands, sees every binding declared before it, and the
run replays — earlier steps settle from the journal at zero cost.

**When to use.** A decision that needs the earlier steps' findings (which
module to document, what the guide should cover). The prompt is where you
carry those values. A tail hole — `return await hole<T>(...)` — hands the
whole run to the fill.

```ts
phase("Survey");
const survey = await agent("surveyor").ask<Survey>("Map the modules.");
return await hole<Guide>("choose-guide",
  `survey: ${JSON.stringify(survey)}\nDecide what the guide covers.`
);
// the fill body arrives later via fill_workflow_hole:
//   const g = await agent("writer").ask<GuideOut>(`Write the guide for ${survey}.`);
//   await artifact.markdown("guide", g.text, { primary: true });
//   return g;
```

Rules the compiler enforces: explicit `hole<T>()`, unique literal name,
awaited as its own statement or as a tail return, never inside a fan-out
callback. The body may end in a new tail hole.

## 5. Escalation questions

**What it is.** `await askUser(question)` parks the run as
`waiting-question`; the orchestrating agent relays the question to the user,
`answer_workflow_question` records the reply, and the site returns it on
replay. The answer is journaled as input — the cache stays valid.

**When to use.** Only decisions the data cannot make: a preference, a
confirmation, a naming choice. Never a fact a subagent or `world.run` can
look up.

```ts
phase("Decide scope");
const answer = await askUser("Publish the report as Markdown or JSON?");
const format = answer.toLowerCase().includes("json") ? "json" : "markdown";
```

## 6. Amend / resume semantics

**What it is.** `amend_workflow` revises any run: it stops the predecessor
gracefully (in-flight work finishes and journals itself), starts a NEW run
with the revised script, and imports the old journal as cache — the unchanged
prefix settles from cache, only the changed part runs live. A compile failure
means nothing was stopped and nothing started.
`resume_workflow_run` continues a STOPPED run unchanged, same id.

**When to use.** Amend after an error (edit the run's script file, pass
`path`), or to tweak a finished run. Resume only when the user wants the same
run back verbatim.

```ts
// errored run — the tool output names the script file; edit it, then:
// amend_workflow { run_id, path: "<the run's scriptPath>" }
// → new run id, resumedFrom the old one; finished steps replay free.
```

Keep `run.id` and `run.resumedFrom` OUT of ask text, personas and command
arguments — those are cache keys; embedding the run id would break replay.

## 7. Cache replay

**What it is.** The journal is the spine. Asks, `world.run`, `files.*`,
`git.*` reads and answers are recorded with deterministic keys. On any
re-execution (fill, resume, amend), a matching key returns its recorded
result. The first live `world.run` or subagent write invalidates the cache —
everything after the change point runs for real.

**When to use.** Design scripts so the expensive prefix is stable: fixed
agent names, stable prompts, literal commands with values only in `args`.
That is what makes an amended run cheap.

```ts
// Replay-friendly: named agent, stable prompt, fixed command
const audit = await agent("auditor").ask<Findings>(`Audit ${area}.`);
const probe = await world.run("node", ["--version"]);
```

Unnamed subagents never reuse cached work — name anything you might re-run.

## 8. Producer/consumer pipeline (channel + future)

**What it is.** `channel<T>()` is an unbounded FIFO stream; `future(body)`
starts a concurrent stage immediately. One stage sends and closes in a
`finally`; another drains it with `for await`; each item reaches exactly one
receiver.

**When to use.** Streaming work between two stages that run at different
speeds. A reader nobody can unblock dies with a DeadlockDetected error naming
the channel — so every producer path must end with `close()`.

```ts
phase("Pump findings");
const ch = channel<Finding>("findings");
const producer = future(async () => {
  try {
    const paths = (await files.glob("src/**/*.ts")).slice(0, 20);
    for (let i = 0; i < paths.length; i++) {
      const f = await agent(`scan-${i}`).ask<Finding>(`Scan ${paths[i]}.`);
      ch.send(f);
    }
  } finally { ch.close(); }   // forgetting close() = deadlock
});
const got: Finding[] = [];
const consumer = future(async () => { for await (const f of ch) got.push(f); });
await Promise.all([producer, consumer]);
return { count: got.length };
```
