/* Batch 2 Operational Hardening Suite (2026-11-30):
 * Pins all 3 isolated operational fixes:
 *  1) subagent.ts: collision-proof makeWorktreeName + sequential fallback with
 *     explicit warning when git worktree isolation is unavailable for >1 worker
 *     (zero concurrent file races in shared cwd).
 *  2) workflow/engine.ts: atomic tmp+rename persist() with zero leftover .tmp
 *     files and clean loadPersisted() skipping stray .tmp files.
 *  3) snapledger.ts: lockfile-protected recordSnapshot/markVerdict, same-ms
 *     burst integrity, zero leftover .tmp/.lock files, and stale-lock recovery.
 */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { makeWorktreeName, runParallelWorkers } = require("../dist/agent/subagent.js");
const { recordSnapshot, markVerdict, loadLedger } = require("../dist/snapledger.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BASE_CFG = {
  model: "local/qwen3.6",
  baseURL: "http://127.0.0.1:9999",
  apiKey: "",
  maxIterations: 6,
  nativeTools: true,
  contextCharLimit: 200_000,
  subagents: { mode: "parallel", maxWorkers: 3, isolateWorktrees: true },
  permissions: { bash: "allow", write: "allow", edit: "allow" },
};

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-b2-"));
  try {
    // ── 1a) makeWorktreeName collision resistance (same-ms burst)
    {
      const seen = new Set();
      for (let i = 0; i < 100; i++) {
        seen.add(makeWorktreeName("worker", 0));
      }
      assert(seen.size === 100, `b2-1a: 100 same-ms makeWorktreeName calls are 100% unique (got ${seen.size})`);
      const n0 = makeWorktreeName("ui worker!", 0);
      const n1 = makeWorktreeName("ui worker!", 1);
      assert(n0.startsWith("ui-worker--0-") && n1.startsWith("ui-worker--1-"), `b2-1a: sanitized name + worker index embedded (${n0}, ${n1})`);
    }

    // ── 1b) runParallelWorkers sequential fallback on non-git workspace (no concurrent race!)
    {
      const nonGitDir = path.join(root, "non-git-ws");
      fs.mkdirSync(nonGitDir, { recursive: true });
      const statuses = [];
      let active = 0;
      let maxConcurrent = 0;
      const order = [];

      const res = await runParallelWorkers({
        cfg: BASE_CFG,
        cwd: nonGitDir,
        tasks: [
          { name: "alpha", task: "do alpha" },
          { name: "beta", task: "do beta" },
          { name: "gamma", task: "do gamma" },
        ],
        onStatus: (m) => statuses.push(m),
        providerFactory: () => ({
          chatTools: async (msgs) => {
            const taskText = String(msgs[1]?.content || "");
            active++;
            maxConcurrent = Math.max(maxConcurrent, active);
            order.push(`start:${taskText}`);
            await sleep(35);
            order.push(`end:${taskText}`);
            active--;
            return { content: `Finished ${taskText}`, finishReason: "stop", toolCalls: [] };
          },
        }),
      });

      assert(maxConcurrent === 1, `b2-1b: shared-workspace fallback ran strictly sequentially (maxConcurrent=${maxConcurrent})`);
      assert(
        statuses.some((s) => s.includes("git worktree isolation unavailable") && s.includes("sequentially")),
        "b2-1b: explicit warning emitted when falling back to sequential execution",
      );
      assert(
        res.workers.length === 3 &&
          res.workers[0].name === "alpha" &&
          res.workers[1].name === "beta" &&
          res.workers[2].name === "gamma" &&
          res.workers.every((w) => w.ok),
        "b2-1b: all 3 workers succeeded in exact original order",
      );
      assert(
        order[0] === "start:do alpha" && order[1] === "end:do alpha" && order[2] === "start:do beta",
        `b2-1b: no overlapping worker intervals (${order.join(" -> ")})`,
      );
    }

    // ── 2) workflowEngine atomic persist() + clean loadPersisted()
    {
      const wfDir = path.join(root, "wf-ws");
      const wfState = path.join(wfDir, "wf-state");
      fs.mkdirSync(wfDir, { recursive: true });
      process.env.CANAGENT_INSTALL_KEY = path.join(wfDir, "install.key");
      const { workflowEngine } = require("../dist/workflow/engine.js");
      workflowEngine.configure({
        tools: [],
        getCfg: () => BASE_CFG,
        getCwd: () => wfDir,
        emit: () => {},
        stateDir: wfState,
      });
      const fakeRun = {
        id: "wf-atomic-1",
        name: "atomic-test",
        scriptPath: "wf.ts",
        effectiveScript: "export default async () => {};",
        status: "done",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        journal: [],
        logs: [],
        phases: [],
        reports: [],
        artifacts: [],
        cacheValid: true,
      };
      workflowEngine["persist"](fakeRun);

      const runsDir = path.join(wfState, "runs");
      const files = fs.readdirSync(runsDir);
      assert(files.includes("wf-atomic-1.json"), "b2-2a: atomic persist created target run JSON");
      assert(!files.some((f) => f.endsWith(".tmp")), `b2-2a: zero leftover .tmp files (${JSON.stringify(files)})`);

      // Drop a simulated crashed stray .tmp file and ensure loadPersisted ignores it cleanly
      fs.writeFileSync(path.join(runsDir, ".wf-crashed.1234.tmp"), "{corrupt", "utf8");
      workflowEngine["runs"].clear();
      workflowEngine.loadPersisted();
      const loaded = workflowEngine.getRun("wf-atomic-1");
      assert(!!loaded && loaded.name === "atomic-test" && typeof loaded._sig === "string", "b2-2b: persisted run reloads with valid HMAC signature");
      assert(workflowEngine["integrity"](loaded) === "ok", "b2-2b: integrity check passes on atomically persisted run");
    }

    // ── 3) snapledger rapid same-ms burst + lockfile hygiene + stale lock recovery
    {
      const ledDir = path.join(root, "ledger-ws");
      fs.mkdirSync(ledDir, { recursive: true });
      for (let i = 1; i <= 20; i++) {
        recordSnapshot(ledDir, `hash-${i}`, `batch ${i}`, [`file_${i}.ts`]);
        markVerdict(ledDir, i % 2 === 0 ? "green" : "red");
      }
      const entries = loadLedger(ledDir);
      const canDirFiles = fs.readdirSync(path.join(ledDir, ".canagent"));
      assert(entries.length === 20 && entries[19].n === 20 && entries[19].verdict === "green", `b2-3a: 20 rapid same-ms updates preserved intact (len=${entries.length})`);
      assert(!canDirFiles.some((f) => f.endsWith(".tmp") || f.endsWith(".lock")), `b2-3a: zero leftover .tmp or .lock files (${JSON.stringify(canDirFiles)})`);

      // Stale lock recovery: plant a lockfile backdated 30s
      const staleLock = path.join(ledDir, ".canagent", "snapshots.ledger.lock");
      fs.writeFileSync(staleLock, "999999:0", "utf8");
      const oldTime = new Date(Date.now() - 30_000);
      fs.utimesSync(staleLock, oldTime, oldTime);

      recordSnapshot(ledDir, "hash-21", "after stale lock", ["recovered.ts"]);
      const after = loadLedger(ledDir);
      assert(after.length === 21 && after[20].hash === "hash-21", "b2-3b: stale lock automatically cleared and snapshot recorded");
      assert(!fs.existsSync(staleLock), "b2-3b: lockfile cleanly removed after operation");
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log(`\nBATCH 2 SUITE: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
