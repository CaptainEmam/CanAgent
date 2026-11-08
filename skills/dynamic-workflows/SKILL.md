# SKILL: dynamic-workflows — model-driven orchestration with typed control flow
<!-- Trigger: workflow script, CreateWorkflow / create_workflow, fan-out over files, parallel subagents, hole, amend_workflow, retry loop with a gate, workflow run id -->

Read this file BEFORE calling `create_workflow`. A workflow is TypeScript that
orchestrates subagents with real control flow — it is typechecked before
anything runs, and a refused script costs nothing.

## WHEN TO REACH FOR A WORKFLOW
Use one when the task needs several model-driven steps arranged by code:
- FAN-OUT: one subagent per item (changed file, test failure, module), all in parallel.
- GATING: a real command decides the next step — loop "build → fix → rebuild" until green.
- TYPED RESULTS: each subagent answer is parsed as JSON against an interface you write.
- HUMAN DECISIONS: park mid-run, let the user pick, continue with the answer.
- HOLES: leave a typed gap in the script and write the body once earlier findings are in.
Do NOT use one for a single tool call, a straight question, or fixed logic —
fixed logic belongs in a plain script; try it with `eval_workflow_snippet`.

## HOW A SCRIPT WORKS
A script is plain TypeScript with a final `return`. You get a facade of
globals (no imports — everything you need is built in):

- `agent(name?, persona?)` creates a subagent; `.ask(instructions)` gives it
  one task. `ask<T>()` with a type argument naming an interface DEFINED IN THE
  SCRIPT parses the reply as JSON against that interface (its JSDoc becomes
  the field guidance the subagent reads). Without a type argument, the answer
  is the reply text. Same name = same subagent within the run; asks serialize
  first-in-first-out per agent.
- `world.run(cmd, args, opts?)` runs one fixed-argv command (compile-time
  string literal for `cmd`, values in `args`). It RESOLVES on a nonzero exit;
  it rejects only on spawn failure or timeout.
- `files.glob/read/grep` and `git.changedFiles/diff/status/log` are recorded
  read-only views; there is no write — writing is a subagent's job.
- `phase("...")`, `log(...)`, `report(item)` mark progress; `artifact.*`
  publishes markdown/file deliverables or declares chart/table/metrics/board
  preset dashboards.
- `channel<T>()` + `future(body)` build producer/consumer stages; `askUser(q)`
  escalates; `hole<T>(name, prompt?)` parks the run until you write the body.
- `args` holds the run's arguments; `run.id` / `run.resumedFrom` identify the run.

Plain control flow — `for`, `while`, `if`, `Promise.all`, `try/catch` — is the
point. Typed intermediate results flow between steps as ordinary variables.

## AUTHORING RULES (the compiler refuses violations before anything runs)
1. No imports, no exports. The output is the script's final `return`.
2. At least one `phase("...")`; each phase's following statements must contain
   at least one `.ask()` / `askUser()` / `world.run` — plain logic is not a stage.
3. `world.run`'s command must be a string literal — never interpolate runtime
   values into the command; put them in the args array.
4. Duplicate literal `agent("name")` fails the run — give fan-out members
   computed names (`agent(`check-${i}`)`).
5. `hole<T>()` needs an explicit type argument, a unique literal name, must be
   awaited as its own statement (or `return await hole<T>(...)`), and must
   never sit inside an array-method callback.
6. Preset artifacts (`chart/table/metrics/board`) are declared ONCE at the top
   level, never inside a loop, branch or callback. Artifact ids are literals,
   1-64 characters of `[A-Za-z0-9_.-]`; one `primary: true` artifact per run.
7. `report(item, artifactId?)`'s tag must be a literal naming a declared preset.
8. An unforgotten `channel.close()` matters: a reader nobody can unblock dies
   with a DeadlockDetected error naming the channel. Send/close inside
   `future(async () => …)` while you consume.

## LIFECYCLE: confirm → background run → settle
1. `create_workflow` (name + script, or `path` to a draft file) shows the run
   to the user and starts it after the workflow permission. On compile
   diagnostics NOTHING ran — the draft is written to disk; fix the file and
   resubmit with `path` (never re-paste the script).
2. The run executes in the background. `wait_workflow` blocks and delivers the
   next outcome; do not poll other tools in a loop.
3. Settling outcomes: COMPLETED (result + artifacts), ERRORED (error message),
   WAITING-HOLE (write a fill), WAITING-QUESTION (relay and answer), STOPPED.
   A run that settles unobserved is re-surfaced at the next turn — it is never
   lost. A stopped turn does not stop the run.

## REVISING A RUN
- ERRORED: edit the run's script file (the error names it) and call
  `amend_workflow` with `path`. A NEW run starts, supersedes the old one, and
  imports its finished work as a cache — only the changed part re-runs.
  Amending a RUNNING run stops it gracefully first (in-flight work finishes
  and is journaled). Omit script/path to change only name or concurrency.
- WAITING-HOLE: `wait_workflow` returns `hole_id` + prompt. Write ONLY the
  body's statements — no `hole()` call, no arrow. `fill_workflow_hole` splices
  the body where the hole stands (it sees every binding declared before it),
  and the run replays: earlier steps settle from the journal at zero cost.
  The body may end in a new tail hole.
- WAITING-QUESTION: relay the question to the user verbatim, then
  `answer_workflow_question` records the reply and the run continues.
- STOPPED and you want it UNCHANGED: `resume_workflow_run` (same id, same
  script). Completed/errored runs are not resumable — amend instead.
- Inspect anytime: `get_workflow_run` (instant snapshot), `list_workflow_runs`.
- Rehearse fixed logic first with `eval_workflow_snippet` — synchronous, no
  persistence, but no `agent`/`hole`/`report`/`artifact`/`phase`/`askUser`.
- Saving a reusable script (`save_workflow`) is NEVER unsolicited: suggest it
  in one sentence and wait for a yes.

## DEEPER DOCUMENTATION
- `skills/dynamic-workflows/README.md` — the full tool surface and file layout.
- `skills/dynamic-workflows/patterns.md` — fan-out, gating loops, holes, cache replay.
- `skills/dynamic-workflows/examples.md` — complete runnable example workflows.
