# Dynamic workflows

A dynamic workflow is a TypeScript script that orchestrates subagents with
plain control flow — loops, fan-out, conditionals — and typed intermediate
results. Before anything runs, the script is typechecked against a fixed
facade of globals (`agent()`, `world.run`, `files`, `git`, `channel`,
`future`, `hole`, `phase`, `report`, `artifact`, `askUser`). The run then
executes in a background sandbox; the orchestrating agent blocks on it with
`wait_workflow` and handles whatever it parks on.

Pipeline in this repo:

| Piece | File |
|---|---|
| Runtime engine (journal, sandbox, subagent loop, holes, amend/resume) | `src/workflow/engine.ts` |
| Facade declarations (the typechecked globals) | `src/workflow/facade.ts` |
| Compiler (typecheck, structural rules, schema rewrite) | `src/workflow/compile.ts` |
| Agent-facing tools | `src/tools/workflow-tools.ts` |
| End-to-end tests against the real engine | `.test/workflow.test.cjs` |
| UI routes | `src/server/server.ts` — `GET /api/workflows`, `POST /api/workflows/stop`, `GET /api/workflows/:id` |

Docs: `SKILL.md` (agent-facing), `patterns.md` (authoring patterns),
`examples.md` (complete example workflows).

## The tools

All names and parameters below are as registered in
`src/tools/workflow-tools.ts` (CanAgent tool names are snake_case).

### `create_workflow`
Typecheck a workflow script, show it to the user and start the run. Requires
the `workflow` permission. Exactly one of `script` | `path` | `saved_name`.
On compile diagnostics nothing ran; a draft file is written — fix it and
resubmit with `path`.
- `name` — short run label in the user's language.
- `script` — the whole workflow script inline (omit when `path` is given).
- `path` — a script file on disk (usually a previous result's draft).
- `saved_name` — run a saved workflow by name (see `list_saved_workflows`).
- `args` — JSON object of run arguments for a saved workflow's declared arguments.
- `max_concurrency` — optional cap on concurrent subagents (1-64).

### `wait_workflow`
Block until a run settles (completed / errored / stopped), parks at a hole, or
a subagent escalates a question. The outcome comes back here: a hole arrives
with its `hole_id` and prompt; an escalation arrives with its `question_id`.
Default timeout 600s, cap 900 — call again if it reports still-running.
- `run_id` — the workflow run id (from `create_workflow` / `amend_workflow`).
- `timeout_seconds` — max wait per call.

### `fill_workflow_hole`
Splice body statements into the hole a run is waiting at and replay the run
(finished work settles from the journal). Requires the `workflow` permission.
Exactly one of `script` | `path`; compile failure means nothing was spliced.
- `run_id` — the workflow run id.
- `hole_id` — the hole site id from `wait_workflow` (`hole#xxxxxxxx`).
- `script` — the body's statements inline (no `hole()` call, no arrow).
- `path` — a fill file on disk after an edit.

### `answer_workflow_question`
Answer a question a subagent escalated mid-run; the recorded answer is
replayed and the run continues.
- `run_id` — the workflow run id.
- `question_id` — the question site id (`question#xxxxxxxx`).
- `answer` — the user's answer, verbatim, as a plain string.

### `amend_workflow`
Revise ANY existing run (running / completed / errored / stopped): starts a
new run that supersedes it and imports its finished work as a cache, so only
the changed part re-runs. Requires the `workflow` permission. A stopped run
you want UNCHANGED is `resume_workflow_run` instead.
- `run_id` — the run to amend.
- `script` — revised script inline (omit when `path` is given).
- `path` — the run's script file after an edit (the usual form).
- `name` — new display label (optional).
- `max_concurrency` — new concurrency cap (optional).

### `resume_workflow_run`
Resume a STOPPED run unchanged (same id, journal, script). A completed or
errored run is not resumable — amend it.
- `run_id` — the stopped run's id.

### `get_workflow_run`
Instant snapshot of one run: status, phases, recent logs, artifacts,
result/error, waiting hole or pending question. Never blocks.
- `run_id` — the run id.

### `list_workflow_runs`
List this project's workflow runs (this and earlier sessions), newest first.
Takes no parameters.

### `eval_workflow_snippet`
Compile and run a small snippet synchronously against the same compiler,
sandbox and world-read path a real run uses. Nothing persists. The test bench
for fixed logic — NOT for orchestration: `agent`, `report`, `artifact`,
`hole`, `phase`, `model` and `askUser` are refused with dedicated diagnostics.
- `code` — the snippet inline (omit when `path` is given).
- `path` — a file holding the snippet.
- `timeout_seconds` — wall clock cap for the whole snippet (default 60, max 600).

### `save_workflow`
Save a script with metadata to run again by name. NEVER called unsolicited —
suggest saving in one sentence and wait for the user's yes.
- `name` — file-safe identifier (letters, digits, dot, dash, underscore).
- `description` — one line saying what the workflow does.
- `when_to_use` — when this workflow is the right answer.
- `scope` — `"project"` (depends on this repository) or `"global"`.
- `script` — the script body (omit when `script_path` is given).
- `script_path` — a draft file from a previous result.
- `args` — JSON object of argument declarations:
  `{ name: { type, description?, required?, default? } }`.

### `list_saved_workflows`
List saved workflow definitions (project + global). Check here before writing
one from scratch. Takes no parameters.

## How runs are journaled and cached

Every facade call with a recordable outcome appends an entry to the run's
journal: subagent asks, `world.run` results, `files.*` and `git.*` reads, and
escalation answers. Each entry carries a deterministic key (agent name plus
ask ordinal plus prompt hash, command plus args hash, and so on).

A re-execution replays the journal: when a run is re-run after a hole fill, a
resume, or an amend, a call whose key is already journaled returns the
recorded result instead of running again — finished work settles from cache at
zero cost. The cache stays valid while the run is only replaying and reading;
the first LIVE `world.run` or subagent write (write/edit/bash) invalidates it,
so everything after the change point runs for real. A user's `answer` is
input, not a write — it never invalidates the cache.

An amend imports the predecessor's journal and artifacts into a new run
(`resumedFrom` links them); an unchanged script therefore re-runs nothing.
Reports recorded before a mid-run failure survive it.

## Where files live

State lives under `.canagent/workflows/` in the workspace:
- `runs/<id>.json` — one persisted record per run (status, journal, artifacts).
  Runs that were mid-flight when the process died are reloaded as `stopped`.
- `drafts/<id>.ts` — the effective script of each run (the file you edit for
  an amend; the run's `scriptPath`).
- `artifacts/<runId>/` — published artifact bytes, versioned on disk.
- `saved/*.dwf.ts` — project-saved workflows; global ones live in
  `~/.canagent/workflows/saved/`. Each file opens with a `zcode-workflow`
  metadata comment (name, description, whenToUse, args).

Statuses a run takes: `running`, `waiting-hole`, `waiting-question`,
`completed`, `errored`, `stopped`.
