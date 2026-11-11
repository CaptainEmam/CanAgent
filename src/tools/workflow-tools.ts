/* DYNAMIC WORKFLOWS — the agent-facing orchestration tools.
 *
 * These register the authoring surface the bundled dynamic-workflows skill
 * teaches: create_workflow (≈CreateWorkflow), amend_workflow (≈AmendWorkflow),
 * eval_workflow_snippet (≈EvalWorkflowSnippet), fill_workflow_hole
 * (≈FillWorkflowHole), plus the run-lifecycle tools CanAgent's synchronous
 * tool loop needs (wait_workflow replaces ZCode's background completion
 * notification: the orchestrating agent BLOCKS on a run to deliver its
 * result inside the same turn, and hole fills happen through the same loop).
 *
 * The engine (../workflow/engine) holds the actual runtime; this file is the
 * tool-schema shell. CanAgent tool names are snake_case — the skill's
 * CreateWorkflow etc. map 1:1 onto these. */
"use strict";

import path from "node:path";
import { ToolError, type Tool, type ToolContext } from "../types";
import { workflowEngine } from "../workflow/engine";

function s(args: Record<string, unknown>, key: string, required = true): string {
  const v = args[key];
  if (v === undefined || v === null) {
    if (required) throw new ToolError(`Missing required parameter: "${key}"`);
    return "";
  }
  if (typeof v !== "string") throw new ToolError(`Parameter "${key}" must be a string`);
  return v;
}
function optNum(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ToolError(`Parameter "${key}" must be a number`);
  return n;
}
function optJson<T>(args: Record<string, unknown>, key: string): T | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "object") return v as T;
  if (typeof v !== "string") throw new ToolError(`Parameter "${key}" must be JSON`);
  try { return JSON.parse(v) as T; } catch (e) { throw new ToolError(`Parameter "${key}" is not valid JSON: ${(e as Error).message}`); }
}

function fmtDiagnostics(ds: Array<{ file: string; line: number; col: number; message: string }>): string {
  return ds.map((d) => `${d.file}:${d.line}:${d.col} ${d.message}`).join("\n");
}

/** Block until the run settles / parks at a hole or question / the turn is stopped. */
async function waitForRun(runId: string, timeoutSec: number, ctx: ToolContext): Promise<string> {
  const deadline = Date.now() + Math.min(900, Math.max(1, timeoutSec)) * 1000;
  for (;;) {
    const snap = workflowEngine.snapshot(runId);
    if (!snap) return `workflow run "${runId}" not found`;
    const status = snap.status as string;
    // an outcome surfaced to the agent counts as reported (no background note at next turn)
    if (status !== "running" && status !== "pending") workflowEngine.markReported(runId);
    if (status === "waiting-question") {
      const q = snap.pendingQuestion as { questionId: string; question: string };
      return (
        `WORKFLOW ESCALATION — the subagent asks the USER a decision and is parked until it is answered.\n` +
        `run_id: ${runId}\nquestion_id: ${q.questionId}\nquestion:\n${q.question}\n\n` +
        `Next: relay the question to the user, then call answer_workflow_question with run_id + question_id + the user's ` +
        `answer verbatim (as the answer string). The run replays from its journal at zero cost and continues.`
      );
    }
    if (status === "waiting-hole") {
      const hole = snap.waitingHole as { holeId: string; name: string; prompt: string };
      return (
        `WORKFLOW WAITING AT A HOLE — the run is parked until you fill it.\n` +
        `run_id: ${runId}\nhole_id: ${hole.holeId}\nhole name: ${hole.name}\n` +
        `hole prompt (the values the decision needs):\n${hole.prompt}\n\n` +
        `Next: write ONLY the body's statements (they are compiled where the hole stands, seeing every binding ` +
        `declared before it), call fill_workflow_hole with run_id + hole_id + script. The body may end in a new ` +
        `hole instead of returning.`
      );
    }
    if (status === "completed" || status === "errored" || status === "stopped") {
      const arts = (snap.artifacts as Array<{ id: string; kind: string; title?: string; primary?: boolean }>) ?? [];
      const artLines = arts.length
        ? "\nartifacts:\n" + arts.map((a) => `  - ${a.id} (${a.kind}${a.primary ? ", primary" : ""})${a.title ? ` — ${a.title}` : ""}`).join("\n")
        : "";
      if (status === "completed") {
        return `WORKFLOW COMPLETED.\nresult:\n${JSON.stringify(snap.result, null, 1).slice(0, 8000)}${artLines}`;
      }
      if (status === "errored") {
        return `WORKFLOW ERRORED: ${snap.error}\nEdit the run's script file (${snap.scriptPath}) and call amend_workflow with that path.${artLines}`;
      }
      return `WORKFLOW STOPPED (user). Resume with resume_workflow_run when asked.${artLines}`;
    }
    if (Date.now() >= deadline) {
      return `WORKFLOW STILL RUNNING after the wait window (status: ${status}, phase: ${snap.currentPhase ?? "—"}, ` +
        `journal: ${snap.journalSize} recorded steps). The run continues in the background — ` +
        `call wait_workflow again, or get_workflow_run for a snapshot.`;
    }
    if (ctx.signal?.aborted) {
      return `The turn was stopped; the workflow run ${runId} CONTINUES in the background ` +
        `(status: ${status}). Inspect it later with get_workflow_run.`;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
}

export const workflowTools: Tool[] = [
  {
    spec: {
      name: "create_workflow",
      description:
        "CreateWorkflow — typecheck a dynamic-workflow script (TypeScript against the facade: agent(), world.run, files/git, " +
        "channel/future, hole, phase, report, artifact), show it to the user and start the run. Read dynamic-workflows/SKILL.md " +
        "FIRST. On compile diagnostics nothing ran — fix the named draft file and resubmit with path. A run is confirmed by " +
        "the workflow's own tool permission; the script's world.run commands execute without per-command approval.",
      needsPermission: "workflow",
      parameters: {
        name: "short run label in the user's language",
        script: "the whole workflow script inline (omit when path is given)",
        path: "a script file on disk (usually a previous result's draft) — omit when script is given",
        saved_name: "run a saved workflow by name (list_saved_workflows) instead of script/path",
        args: "JSON object of run arguments for a saved workflow's declared arguments",
        max_concurrency: "optional cap on concurrent subagents (1-64)",
      },
    },
    run: async (args, ctx) => {
      const name = s(args, "name", false) || "workflow";
      const script = s(args, "script", false);
      const pathv = s(args, "path", false);
      const savedName = s(args, "saved_name", false);
      if (!script && !pathv && !savedName) return { output: "ERROR: pass one of script | path | saved_name." };
      if (script && pathv) return { output: "ERROR: script and path are mutually exclusive — pass one." };
      try {
        const r = await workflowEngine.create({
          name,
          script: script || undefined,
          path: pathv || undefined,
          savedName: savedName || undefined,
          args: optJson<Record<string, unknown>>(args, "args"),
          maxConcurrency: optNum(args, "max_concurrency"),
        });
        if (!r.ok) {
          return {
            output:
              `COMPILE FAILED — nothing ran. Fix the file and resubmit with path (do NOT paste the script again):\n` +
              `${r.draftPath ?? ""}\n\n` + fmtDiagnostics(r.diagnostics),
            meta: { diagnostics: r.diagnostics },
          };
        }
        return {
          output:
            `RUN STARTED — id: ${r.runId}\n` +
            `The run executes in the background. Call wait_workflow (run_id "${r.runId}") to block until it settles; ` +
            `do NOT poll other tools in a loop.`,
          meta: { runId: r.runId },
        };
      } catch (e) {
        return { output: `ERROR: ${e instanceof Error ? e.message : String(e)}` };
      }
    },
  },
  {
    spec: {
      name: "wait_workflow",
      description:
        "Block until a workflow run settles (completed/errored/stopped), parks at a hole, or a subagent escalates a question " +
        "to the user. The completion result comes back here; a hole comes back with its id and prompt so you can write the " +
        "fill; an escalation comes back with its question_id so you can relay it to the user and answer_workflow_question. " +
        "The turn's Stop does not stop the run.",
      parameters: {
        run_id: "the workflow run id (from create_workflow / amend_workflow)",
        timeout_seconds: "max wait per call (default 600, cap 900) — call again if it reports still-running",
      },
    },
    run: async (args, ctx) => {
      const runId = s(args, "run_id");
      return { output: await waitForRun(runId, optNum(args, "timeout_seconds") ?? 600, ctx) };
    },
  },
  {
    spec: {
      name: "fill_workflow_hole",
      description:
        "FillWorkflowHole — splice the body statements into the hole a run is waiting at and replay the run (finished work " +
        "settles from the journal at zero cost). Send ONLY the body's statements: no hole() call, no arrow; return a value of " +
        "the hole's type or end in a new tail hole. Diagnostics mean nothing was spliced — fix the fill file and resubmit with path.",
      needsPermission: "workflow",
      parameters: {
        run_id: "the workflow run id",
        hole_id: "the hole site id from wait_workflow (hole#xxxxxxxx)",
        script: "the body's statements inline (omit when path is given)",
        path: "a fill file on disk after an edit — omit when script is given",
      },
    },
    run: async (args) => {
      const runId = s(args, "run_id");
      const holeId = s(args, "hole_id");
      const script = s(args, "script", false);
      const pathv = s(args, "path", false);
      if (!script && !pathv) return { output: "ERROR: pass one of script | path." };
      if (script && pathv) return { output: "ERROR: script and path are mutually exclusive." };
      let bodySource: string | undefined;
      if (pathv) {
        try { bodySource = await (await import("node:fs/promises")).readFile(workflowEngine.resolveWorkspace(pathv), "utf8"); }
        catch (e) { return { output: `ERROR reading fill file: ${(e as Error).message}` }; }
      }
      const r = await workflowEngine.fillHole(runId, holeId, bodySource ?? script ?? "");
      if (!r.ok) {
        if (r.diagnostics?.length) {
          return { output: `COMPILE FAILED — nothing was spliced, the hole still waits. Fix the fill file and resubmit with path:\n${fmtDiagnostics(r.diagnostics)}`, meta: { diagnostics: r.diagnostics } };
        }
        return { output: `ERROR: ${r.error}` };
      }
      return {
        output:
          `HOLE FILLED — the run resumed from its journal.\n` +
          (r.phasesAdded?.length ? `phases added: ${r.phasesAdded.join(", ")}\n` : "") +
          `effective script (for later amend_workflow): ${r.draftPath}\n` +
          `Call wait_workflow (run_id "${runId}") for the next outcome.`,
        meta: { phasesAdded: r.phasesAdded, draftPath: r.draftPath },
      };
    },
  },
  {
    spec: {
      name: "answer_workflow_question",
      description:
        "ResolveWorkflowQuestion — answer a question a workflow subagent escalated mid-run (wait_workflow reported " +
        "waiting-question with its question_id). Records the answer and replays the run from its journal: finished work " +
        "settles from cache, the askUser site returns this answer, the run continues.",
      parameters: {
        run_id: "the workflow run id",
        question_id: "the question site id from wait_workflow (question#xxxxxxxx)",
        answer: "the user's answer, verbatim, as a plain string",
      },
    },
    run: async (args) => {
      const runId = s(args, "run_id");
      const questionId = s(args, "question_id");
      const answer = s(args, "answer");
      const r = await workflowEngine.answerQuestion(runId, questionId, answer);
      if (!r.ok) return { output: `ERROR: ${r.error}` };
      return {
        output: `ANSWER RECORDED — the run replays from its journal and continues.\nCall wait_workflow (run_id "${runId}") for the next outcome.`,
      };
    },
  },
  {
    spec: {
      name: "amend_workflow",
      description:
        "AmendWorkflow — revise ANY existing run (running/completed/errored/stopped): starts a new run that supersedes it and " +
        "imports its finished work as a cache, so only the changed part re-runs. Edit the run's script file and pass path; " +
        "omit script/path entirely to change only name/max_concurrency. A stopped run you want UNCHANGED is resume_workflow_run instead.",
      needsPermission: "workflow",
      parameters: {
        run_id: "the run to amend",
        script: "revised script inline (omit when path is given)",
        path: "the run's script file after an edit (the usual form)",
        name: "new display label (optional)",
        max_concurrency: "new concurrency cap (optional)",
      },
    },
    run: async (args) => {
      const runId = s(args, "run_id");
      const script = s(args, "script", false);
      const pathv = s(args, "path", false);
      if (script && pathv) return { output: "ERROR: script and path are mutually exclusive." };
      let bodySource: string | undefined;
      if (pathv) {
        try { bodySource = await (await import("node:fs/promises")).readFile(workflowEngine.resolveWorkspace(pathv), "utf8"); }
        catch (e) { return { output: `ERROR reading script file: ${(e as Error).message}` }; }
      }
      const r = await workflowEngine.amend(runId, {
        script: bodySource ?? (script || undefined),
        path: undefined,
        name: s(args, "name", false) || undefined,
        maxConcurrency: optNum(args, "max_concurrency"),
      });
      if (!r.ok) {
        if (r.diagnostics?.length) {
          return { output: `COMPILE FAILED — nothing was stopped and nothing started. Fix the draft and resubmit with path:\n${r.draftPath ?? ""}\n${fmtDiagnostics(r.diagnostics)}`, meta: { diagnostics: r.diagnostics } };
        }
        return { output: `ERROR: ${r.error}` };
      }
      return {
        output: `AMENDED — new run id: ${r.newRunId} (supersedes ${runId}; its finished work imported as cache).\n` +
          `Effective script: ${r.draftPath}\nCall wait_workflow (run_id "${r.newRunId}") for the outcome.`,
        meta: { newRunId: r.newRunId },
      };
    },
  },
  {
    spec: {
      name: "resume_workflow_run",
      description:
        "Resume a STOPPED run unchanged (same id, journal, script). A completed/errored run is not resumable — amend it. " +
        "Rides the workflow permission like create/amend: the user explicitly confirms the resumption, because the replay " +
        "re-executes the run's remaining work.",
      needsPermission: "workflow",
      parameters: { run_id: "the stopped run's id" },
    },
    run: async (args) => {
      const r = await workflowEngine.resume(s(args, "run_id"));
      return r.ok
        ? { output: `RUN RESUMED — call wait_workflow for the outcome.` }
        : { output: `ERROR: ${r.error}` };
    },
  },
  {
    spec: {
      name: "get_workflow_run",
      description: "Instant snapshot of one workflow run: status, phases, recent logs, artifacts, result/error, waiting hole. Never blocks.",
      parameters: { run_id: "the run id" },
    },
    run: async (args) => {
      const snap = workflowEngine.snapshot(s(args, "run_id"));
      if (!snap) return { output: `ERROR: run not found` };
      const st = snap.status as string;
      if (st !== "running" && st !== "pending") workflowEngine.markReported(String(snap.id));
      return { output: JSON.stringify(snap, null, 1).slice(0, 12_000) };
    },
  },
  {
    spec: {
      name: "list_workflow_runs",
      description: "List this project's workflow runs (this and earlier sessions), newest first: id, name, status, timestamps.",
      parameters: {},
    },
    run: async () => {
      const runs = workflowEngine.listRuns();
      if (!runs.length) return { output: "No workflow runs yet." };
      return {
        output: runs.map((r) =>
          `${r.id} · ${r.status} · ${r.name} · created ${r.createdAt}${r.resumedFrom ? ` · amends ${r.resumedFrom}` : ""}`,
        ).join("\n"),
      };
    },
  },
  {
    spec: {
      name: "eval_workflow_snippet",
      description:
        "EvalWorkflowSnippet — compile and run a small snippet SYNCHRONOUSLY against the same compiler/sandbox/world-read path a " +
        "real run uses. Nothing persists. The test bench for fixed logic (what a glob returns, how a command's output parses) — " +
        "NOT for orchestration: no agent()/report()/artifact()/hole()/phase here.",
      needsPermission: "workflow",
      parameters: {
        code: "the snippet inline (omit when path is given)",
        path: "a file holding the snippet",
        timeout_seconds: "wall clock cap for the whole snippet (default 60, max 600)",
      },
    },
    run: async (args, ctx) => {
      const code = s(args, "code", false);
      const pathv = s(args, "path", false);
      if (!code && !pathv) return { output: "ERROR: pass one of code | path." };
      if (code && pathv) return { output: "ERROR: code and path are mutually exclusive." };
      let body = code;
      if (!body) {
        try { body = await (await import("node:fs/promises")).readFile(workflowEngine.resolveWorkspace(pathv), "utf8"); }
        catch (e) { return { output: `ERROR reading snippet file: ${(e as Error).message}` }; }
      }
      void ctx;
      const r = await workflowEngine.evalSnippet(body, Math.min(600, Math.max(5, optNum(args, "timeout_seconds") ?? 60)) * 1000);
      if (!r.ok && r.diagnostics?.length) {
        return { output: `COMPILE FAILED — nothing ran:\n${fmtDiagnostics(r.diagnostics)}`, meta: { diagnostics: r.diagnostics } };
      }
      return {
        output: (r.logs?.length ? r.logs.map((l) => `log: ${l}`).join("\n") + "\n" : "") +
          `result:\n${JSON.stringify(r.result, null, 1).slice(0, 8000)}`,
      };
    },
  },
  {
    spec: {
      name: "save_workflow",
      description:
        "SaveWorkflow — save a script with metadata to run again by name. NEVER unsolicited: suggest saving in one sentence and " +
        "wait for the user's yes, or only save when they ask directly.",
      parameters: {
        name: "file-safe identifier (letters, digits, dot, dash, underscore)",
        description: "one line saying what the workflow does — for a reader who has not seen this conversation",
        when_to_use: "when this workflow is the right answer",
        scope: '"project" (depends on this repository) or "global" (depends on nothing here)',
        script: "the script body (omit when script_path is given)",
        script_path: "a draft file from a previous result — saved without re-emitting it",
        args: "JSON object of argument declarations: { name: { type, description?, required?, default? } }",
      },
    },
    run: async (args) => {
      const name = s(args, "name");
      const description = s(args, "description");
      const scope = s(args, "scope");
      if (scope !== "project" && scope !== "global") return { output: 'ERROR: scope must be "project" or "global".' };
      const script = s(args, "script", false);
      const scriptPath = s(args, "script_path", false);
      if (!script && !scriptPath) return { output: "ERROR: pass one of script | script_path." };
      let bodySource = script;
      if (!bodySource) {
        try { bodySource = await (await import("node:fs/promises")).readFile(workflowEngine.resolveWorkspace(scriptPath), "utf8"); }
        catch (e) { return { output: `ERROR reading script_path: ${(e as Error).message}` }; }
        bodySource = bodySource.replace(/^\/\* zcode-workflow\n[\s\S]*?\n\*\/\n?/, ""); // metadata comes from this call
      }
      const r = workflowEngine.saveSaved({
        name, description, whenToUse: s(args, "when_to_use", false) || undefined,
        scope: scope as "project" | "global", source: bodySource ?? "",
        args: optJson<Record<string, Record<string, unknown>>>(args, "args"),
      });
      return r.ok ? { output: `SAVED: ${r.path}` } : { output: `ERROR: ${r.error}` };
    },
  },
  {
    spec: {
      name: "list_saved_workflows",
      description: "List saved workflow definitions (project + global). Check here before writing one from scratch.",
      parameters: {},
    },
    run: async () => {
      const list = workflowEngine.listSaved();
      if (!list.length) return { output: "No saved workflows." };
      return {
        output: list.map((w) => `#${w.name} — ${w.description ?? ""} (${w.scope ?? "?"})`).join("\n"),
      };
    },
  },
];
