/* role-routing — Phase 3 contract tests: supporting roles (advisor /
 * explorer) ride their own endpoints ONLY when roles.* is configured;
 * absent roles resolve to the main config byte-identically. The main
 * coding loop is never routed. */
const { loadConfig } = require("../dist/config.js");
const { resolveAdvisor, resolveExplorer, advisorConfigured, rescueGateOpen } = require("../dist/agent/roles.js");
const { rescueEnabled, createRescuer } = require("../dist/agent/rescue.js");
const { createSubagent } = require("../dist/agent/subagent.js");

let pass = 0, fail = 0;
const assert = (c, n) => { if (c) { pass++; console.log("PASS  " + n); } else { fail++; console.log("FAIL  " + n); } };

const BASE_CFG = {
  model: "main-model",
  baseURL: "http://main:1234/v1",
  apiKey: "main-key",
  maxIterations: 8,
  requestTimeoutMs: 300_000,
  maxTokens: null,
  contextCharLimit: 200_000,
  permissions: { bash: "allow", write: "allow", edit: "allow" },
  autoSession: false,
  workspace: "",
};
const ADVISOR = { baseURL: "https://advisor/v1", apiKey: "adv-key", model: "advisor-model" };
const EXPLORER = { baseURL: "https://explorer/v1", apiKey: "exp-key", model: "explorer-model" };

(async () => {
  /* ── resolvers: absent roles → main config ──────────────────────────── */
  {
    const cfg = { ...BASE_CFG };
    const a = resolveAdvisor(cfg);
    assert(a.baseURL === BASE_CFG.baseURL && a.apiKey === BASE_CFG.apiKey && a.model === BASE_CFG.model,
      "resolver: absent advisor → main endpoint (default-off parity)");
    const e = resolveExplorer(cfg);
    assert(e.model === BASE_CFG.model && e.baseURL === BASE_CFG.baseURL,
      "resolver: absent explorer → main endpoint (default-off parity)");
    assert(advisorConfigured(cfg) === false, "gate: absent advisor NOT configured");
  }

  /* ── advisor resolution order: advisor > fallback > main ────────────── */
  {
    const cfg = { ...BASE_CFG, fallback: { enabled: true, baseURL: "https://fb/v1", apiKey: "fb-key", model: "fb-model" } };
    const a = resolveAdvisor(cfg);
    assert(a.model === "fb-model" && a.baseURL === "https://fb/v1", "resolver: fallback used when no advisor");
    const cfg2 = { ...cfg, roles: { advisor: ADVISOR } };
    const a2 = resolveAdvisor(cfg2);
    assert(a2.model === "advisor-model" && a2.apiKey === "adv-key", "resolver: advisor wins field-by-field over fallback");
    // partial advisor keeps fallback fields for the holes
    const cfg3 = { ...cfg, roles: { advisor: { model: "only-model" } } };
    const a3 = resolveAdvisor(cfg3);
    assert(a3.model === "only-model" && a3.baseURL === "https://fb/v1", "resolver: partial advisor fills holes from fallback");
  }

  /* ── the rescue gate: legacy OR advisor-complete ────────────────────── */
  {
    const cfg = { ...BASE_CFG };
    assert(rescueGateOpen(cfg) === false && rescueEnabled(cfg) === false, "gate: closed on bare config");
    assert(rescueEnabled({ ...BASE_CFG, fallback: { enabled: true } }) === false, "gate: fallback enabled but incomplete → closed (legacy test parity)");
    assert(rescueEnabled({ ...BASE_CFG, fallback: { enabled: true, baseURL: "https://x/v1", apiKey: "k", model: "m" } }) === true,
      "gate: legacy fallback path still works");
    assert(rescueEnabled({ ...BASE_CFG, roles: { advisor: ADVISOR } }) === true,
      "gate: fully-specified advisor is its own opt-in");
    assert(rescueEnabled({ ...BASE_CFG, roles: { advisor: { baseURL: ADVISOR.baseURL } } }) === false,
      "gate: partial advisor (no key/model) stays closed — explicit opt-in law");
  }

  /* ── config deep-merge survival ─────────────────────────────────────── */
  {
    // loadConfig with the real file (read-only) — roles absent must not crash
    const cfg = loadConfig();
    assert(typeof cfg.roles === "object", "loadConfig: roles deep-merged to an object (never undefined)");
  }

  /* ── explorer seam: subagent provider rides the resolved endpoint ───── */
  {
    const sub = createSubagent({ cfg: { ...BASE_CFG }, task: "t", cwd: process.cwd() });
    assert(sub.provider["cfg"].model === "main-model", "explorer seam: absent role → main model (parity)");
    const sub2 = createSubagent({ cfg: { ...BASE_CFG, roles: { explorer: EXPLORER } }, task: "t", cwd: process.cwd() });
    assert(sub2.provider["cfg"].model === "explorer-model" && sub2.provider["cfg"].baseURL === "https://explorer/v1",
      "explorer seam: roles.explorer → its own provider endpoint");
    // wire-protocol law on the RESOLVED model: a text-protocol explorer model
    // on a harmony main config must resolve its family from the explorer model
    const sub3 = createSubagent({
      cfg: { ...BASE_CFG, model: "gpt-oss-20b", nativeTools: true, roles: { explorer: { ...EXPLORER, model: "qwen2.5-coder:7b" } } },
      task: "t", cwd: process.cwd(),
    });
    assert(sub3.provider["cfg"].model === "qwen2.5-coder:7b", "explorer seam: family law resolves from the EXPLORER model");
  }

  /* ── rescuer: scripted provider path unchanged; graceful failure offline ─ */
  {
    const r = createRescuer({ ...BASE_CFG, roles: { advisor: ADVISOR } });
    let asked = 0;
    r.provider = { chat: async () => { asked++; return { content: "GIVE-UP: no way out" }; } };
    const advice = await r.rescue({ task: "t", taskState: "", symptom: "s", recentErrors: [] });
    assert(advice === "GIVE-UP: no way out" && asked === 1,
      "rescuer: GIVE-UP text passes through VERBATIM (the null-filter lives in agent.tryCloudRescue, not here)");
    // offline advisor endpoint → null, never a crash
    const r2 = createRescuer({ ...BASE_CFG, roles: { advisor: { ...ADVISOR, baseURL: "http://127.0.0.1:9/v1" } } });
    const advice2 = await r2.rescue({ task: "t", taskState: "", symptom: "s", recentErrors: [] });
    assert(advice2 === null, "rescuer: unreachable advisor → null (never crashes the turn)");
  }

  console.log(fail === 0 ? `\nALL ${pass} PASS` : `\n${fail} FAILED / ${pass} PASS`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
