/**
 * Phase 4.2 Dual-Role (Planner/Reviewer + Executor) Tests:
 *  1) Default-OFF parity: absent dualRole resolves byte-identically to main cfg.
 *  2) Role resolver precedence: roles.planner/reviewer > roles.advisor > enabled fallback > main,
 *     plus local-only reasoning boost (`useFallbackEndpoint: false`).
 *  3) createReviewerSubagent & createContractPlanner: endpoint routing, elevated reasoning,
 *     degenerate output rejection, and graceful offline null fallback.
 *  4) End-to-end Agent.run() with dualRole enabled:
 *     - Scenario A: Planner contract injected before round 1 + Pre-Delivery Reviewer PASS.
 *     - Scenario B: Pre-Delivery Reviewer catches ISSUES FOUND -> unlocks FILE LOCKED ->
 *       Executor fixes & re-verifies -> completes cleanly (bounded 1× auto-review).
 *     - Scenario C: Default-OFF parity (0 planner & 0 auto-review calls).
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { Agent } = require("../dist/agent/agent.js");
const {
  resolvePlanner,
  resolveReviewer,
  buildRoleConfig,
  dualRolePlannerEnabled,
  dualRolePreDeliveryReviewEnabled,
} = require("../dist/agent/roles.js");
const { createContractPlanner, createReviewerSubagent } = require("../dist/agent/subagent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
}

const BASE_CFG = {
  model: "qwen3-local",
  baseURL: "http://127.0.0.1:8080/v1",
  apiKey: "local-key",
  nativeTools: false,
  maxIterations: 12,
  requestTimeoutMs: 60_000,
  maxTokens: null,
  contextCharLimit: 200_000,
  permissions: { bash: "allow", write: "allow", edit: "allow" },
  autoSession: false,
  workspace: "",
};

const mkUi = () => ({
  warns: [],
  statuses: [],
  assistantStreamStart: () => ({ onDelta() {}, end() {} }),
  toolStarted() {},
  toolStatus(m) { this.statuses.push(m); },
  toolDone() {},
  toolError() {},
  warn(m) { this.warns.push(m); },
  approveTool: async () => true,
  renderMarkdown() {},
});

(async () => {
  // ── 1) Default-OFF parity & Resolver precedence ──────────────────────────
  {
    assert(dualRolePlannerEnabled(BASE_CFG) === false, "1a: dualRolePlannerEnabled is false by default");
    assert(dualRolePreDeliveryReviewEnabled(BASE_CFG) === false, "1b: dualRolePreDeliveryReviewEnabled is false by default");

    const p0 = resolvePlanner(BASE_CFG);
    const r0 = resolveReviewer(BASE_CFG);
    assert(
      p0.model === "qwen3-local" && p0.reasoningLevel === undefined &&
        r0.model === "qwen3-local" && r0.reasoningLevel === undefined,
      "1c: absent dualRole/roles resolves byte-identically to main cfg",
    );

    // Local-only dualRole: same endpoint, elevated reasoningLevel = "high"
    const localDual = { ...BASE_CFG, dualRole: { enabled: true } };
    assert(dualRolePlannerEnabled(localDual) && dualRolePreDeliveryReviewEnabled(localDual), "1d: dualRole.enabled arms both planner and pre-delivery review");
    const pLoc = resolvePlanner(localDual);
    assert(pLoc.model === "qwen3-local" && pLoc.reasoningLevel === "high", "1e: local dualRole elevates reasoningLevel to high");

    // Fallback borrowing when enabled
    const withFb = {
      ...BASE_CFG,
      fallback: { enabled: true, baseURL: "https://cloud/v1", apiKey: "fb-k", model: "cloud-big" },
      dualRole: { enabled: true, reasoningLevel: "medium" },
    };
    const pFb = resolvePlanner(withFb);
    const rFb = resolveReviewer(withFb);
    assert(
      pFb.model === "cloud-big" && pFb.reasoningLevel === "medium" &&
        rFb.model === "cloud-big" && rFb.baseURL === "https://cloud/v1",
      "1f: dualRole borrows enabled fallback endpoint with configured reasoningLevel",
    );

    // useFallbackEndpoint: false stays on local endpoint
    const noFb = { ...withFb, dualRole: { enabled: true, useFallbackEndpoint: false, reasoningLevel: "high" } };
    const pNoFb = resolvePlanner(noFb);
    assert(pNoFb.model === "qwen3-local" && pNoFb.reasoningLevel === "high", "1g: useFallbackEndpoint=false keeps local endpoint while boosting reasoning");

    // Explicit roles.planner / roles.reviewer win over advisor and fallback
    const explicit = {
      ...withFb,
      roles: {
        advisor: { baseURL: "https://adv/v1", apiKey: "a-k", model: "adv-m" },
        planner: { baseURL: "https://plan/v1", apiKey: "p-k", model: "plan-m", reasoningLevel: "high" },
        reviewer: { model: "rev-m" },
      },
    };
    const pExp = resolvePlanner(explicit);
    const rExp = resolveReviewer(explicit);
    assert(pExp.model === "plan-m" && pExp.baseURL === "https://plan/v1", "1h: explicit roles.planner overrides advisor & fallback");
    assert(rExp.model === "rev-m" && rExp.baseURL === "https://adv/v1", "1i: partial roles.reviewer fills missing endpoint fields from advisor");

    const built = buildRoleConfig(BASE_CFG, pExp);
    assert(
      built.model === "plan-m" && built.reasoning?.level === "high" && built.reasoningEffort === "high" &&
        BASE_CFG.model === "qwen3-local",
      "1j: buildRoleConfig derives isolated role config without mutating base cfg",
    );
  }

  // ── 2) createReviewerSubagent & createContractPlanner ────────────────────
  {
    const revCfg = {
      ...BASE_CFG,
      roles: { reviewer: { baseURL: "https://rev/v1", apiKey: "rk", model: "reviewer-pro", reasoningLevel: "high" } },
    };
    const rev = createReviewerSubagent({ cfg: revCfg, focus: "check", cwd: process.cwd() });
    assert(
      rev.provider.cfg.model === "reviewer-pro" &&
        rev.provider.cfg.baseURL === "https://rev/v1" &&
        rev.provider.cfg.reasoning?.level === "high",
      "2a: createReviewerSubagent rides roles.reviewer endpoint & reasoning level",
    );

    const planner = createContractPlanner({
      cfg: { ...BASE_CFG, dualRole: { enabled: true }, roles: { planner: { baseURL: "https://plan/v1", apiKey: "pk", model: "planner-pro" } } },
      task: "Build a books library web app with search and dark mode",
      workspaceMap: "(empty workspace)",
      cwd: process.cwd(),
    });
    assert(planner.provider.cfg.model === "planner-pro", "2b: createContractPlanner rides roles.planner endpoint");

    // Scripted valid contract
    planner.provider = {
      chatAuto: async () => ({
        content: "1. FILES: index.html, app.js\n2. SHARED CONTRACTS: #search-input, [data-theme=\"dark\"]\n3. VERIFICATION: test search & theme",
      }),
    };
    const contract = await planner.run();
    assert(contract && contract.includes("#search-input"), "2c: createContractPlanner returns valid contract");

    // Degenerate or too-short output rejected cleanly
    planner.provider = { chatAuto: async () => ({ content: "too short" }) };
    assert((await planner.run()) === null, "2d: createContractPlanner rejects <40 char stub");

    planner.provider = { chatAuto: async () => ({ content: "1. FILES: index.html <|mask_start|> corrupted degenerate output text here" }) };
    assert((await planner.run()) === null, "2e: createContractPlanner rejects degenerate special-token output");

    // Offline / throwing endpoint degrades gracefully to null
    planner.provider = { chatAuto: async () => { throw new Error("ECONNREFUSED"); } };
    assert((await planner.run()) === null, "2f: createContractPlanner returns null gracefully when offline");
  }

  // ── 3) End-to-end Agent.run() with dualRole enabled ──────────────────────
  const prevCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-dual-"));
  setWorkspace(ws);
  try {
    // Scenario A: Planner injects contract + Pre-Delivery Reviewer returns PASS
    {
      const ui = mkUi();
      const agent = new Agent({ ...BASE_CFG, dualRole: { enabled: true } }, ui);
      let plannerCalls = 0;
      let reviewerCalls = 0;
      let sawContractInRound1 = false;

      agent.runContractPlanner = async () => {
        plannerCalls++;
        return "1. FILES: a.js, b.js\n2. SHARED CONTRACTS: export computeTotal(items)\n3. VERIFICATION: node -e check";
      };
      agent.spawnReviewer = async () => {
        reviewerCalls++;
        return { summary: "PASS: cross-file contracts and tests verified cleanly.", rounds: 1, aborted: false };
      };

      const script = [
        `<mtool>{"name":"write","args":{"path":"a.js","content":"exports.computeTotal = (xs) => xs.reduce((a,b)=>a+b, 0);\\n"}}</mtool>`,
        `<mtool>{"name":"write","args":{"path":"b.js","content":"const { computeTotal } = require('./a'); console.log(computeTotal([2,3]));\\n"}}</mtool>`,
        `<mtool>{"name":"bash","args":{"command":"node b.js"}}</mtool>`,
        "Created a.js and b.js and verified output is 5.",
      ];
      let idx = 0;
      agent.provider = {
        chatAuto: async (msgs) => {
          if (idx === 0) {
            sawContractInRound1 = msgs.some((m) => m.content && m.content.includes("<architectural_contract>") && m.content.includes("computeTotal"));
          }
          return { content: script[idx++] ?? "Done." };
        },
        resetOneShots() {},
      };

      await agent.run("Build a two-file Node calculator module a.js and b.js and verify it works.");
      assert(plannerCalls === 1 && sawContractInRound1, "3a-1: Planner ran once and injected <architectural_contract> before Executor round 1");
      assert(reviewerCalls === 1, `3a-2: Pre-Delivery Reviewer ran automatically once on 2 modified files (got ${reviewerCalls})`);
      assert(agent.turnOutcome === "completed", `3a-3: Scenario A completed cleanly after Reviewer PASS (got ${agent.turnOutcome})`);
    }

    // Scenario B: Pre-Delivery Reviewer flags ISSUES FOUND -> unlocks FILE LOCKED -> Executor fixes & re-verifies
    {
      const ws2 = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-dual-b-"));
      setWorkspace(ws2);
      try {
        const ui = mkUi();
        const agent = new Agent({ ...BASE_CFG, dualRole: { enabled: true, planContracts: false } }, ui);
        let plannerCalls = 0;
        let reviewerCalls = 0;
        agent.runContractPlanner = async () => { plannerCalls++; return "should not run"; };
        agent.spawnReviewer = async () => {
          reviewerCalls++;
          return {
            summary: "ISSUES FOUND:\n- c.js:1 missing export `multiply` referenced by d.js",
            rounds: 1,
            aborted: false,
          };
        };

        const script = [
          `<mtool>{"name":"write","args":{"path":"c.js","content":"exports.add = (a,b) => a+b;\\n"}}</mtool>`,
          `<mtool>{"name":"write","args":{"path":"d.js","content":"const c = require('./c'); console.log(c.add(1,2));\\n"}}</mtool>`,
          `<mtool>{"name":"bash","args":{"command":"node -e \\"const c=require('./c'); if(c.add(1,2)!==3) process.exit(1); console.log('PASS');\\""}}</mtool>`,
          // Executor tries to conclude -> Dual-Role Reviewer flags ISSUES FOUND -> unlocks c.js!
          "Initial build done.",
          // Executor edits c.js (MUST NOT hit FILE LOCKED!) and re-verifies
          `<mtool>{"name":"edit","args":{"path":"c.js","oldString":"exports.add = (a,b) => a+b;","newString":"exports.add = (a,b) => a+b;\\nexports.multiply = (a,b) => a*b;"}}</mtool>`,
          `<mtool>{"name":"bash","args":{"command":"node -e \\"const c=require('./c'); if(c.multiply(2,3)!==6) process.exit(1); console.log('PASS');\\""}}</mtool>`,
          "Fixed missing multiply export in c.js and re-verified.",
        ];
        let idx = 0;
        agent.provider = {
          chatAuto: async () => ({ content: script[idx++] ?? "Done." }),
          resetOneShots() {},
        };

        await agent.run("Create c.js and d.js math helpers.");
        const allMsgs = agent.visibleMessages().map((m) => m.content).join("\n");
        const cDisk = fs.readFileSync(path.join(ws2, "c.js"), "utf8");
        assert(plannerCalls === 0, "3b-1: planContracts=false skipped Planner");
        assert(reviewerCalls === 1, `3b-2: Pre-Delivery Reviewer ran strictly once (got ${reviewerCalls})`);
        assert(!allMsgs.includes("FILE LOCKED"), "3b-3: Reviewer ISSUES FOUND unlocked verifiedFiles so fix edit was not blocked");
        assert(cDisk.includes("exports.multiply"), "3b-4: Executor applied the Reviewer-requested fix to c.js");
        assert(agent.turnOutcome === "completed", `3b-5: Scenario B completed cleanly after fix + re-verify (got ${agent.turnOutcome})`);
      } finally {
        fs.rmSync(ws2, { recursive: true, force: true });
      }
    }

    // Scenario C: Default-OFF parity (0 planner & 0 auto-review calls)
    {
      const ws3 = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-dual-c-"));
      setWorkspace(ws3);
      try {
        const ui = mkUi();
        const agent = new Agent({ ...BASE_CFG }, ui);
        let plannerCalls = 0;
        let reviewerCalls = 0;
        agent.runContractPlanner = async () => { plannerCalls++; return "x"; };
        agent.spawnReviewer = async () => { reviewerCalls++; return { summary: "PASS", rounds: 1, aborted: false }; };
        const script = [
          `<mtool>{"name":"write","args":{"path":"x.js","content":"module.exports = 1;\\n"}}</mtool>`,
          `<mtool>{"name":"write","args":{"path":"y.js","content":"module.exports = 2;\\n"}}</mtool>`,
          "Done writing x.js and y.js.",
        ];
        let idx = 0;
        agent.provider = {
          chatAuto: async () => ({ content: script[idx++] ?? "Done." }),
          resetOneShots() {},
        };
        await agent.run("Create two small helper files x.js and y.js in this workspace.");
        assert(plannerCalls === 0 && reviewerCalls === 0, "3c: Default-OFF dualRole runs 0 planner and 0 auto-reviewer calls");
      } finally {
        fs.rmSync(ws3, { recursive: true, force: true });
      }
    }
  } finally {
    setWorkspace(prevCwd);
    fs.rmSync(ws, { recursive: true, force: true });
  }

  console.log(`\nphase4-dual-role.test: ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
