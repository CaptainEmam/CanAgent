/* F5 regression (production hardening 2026-11-12): shipping posture +
 * environment-override transparency.
 *   1. telemetry ships OFF (opt-in) — a commercial product's default is
 *      privacy; the old `telemetry: true` recorded every turn silently.
 *   2. describeEnvOverrides() names exactly which AGENT_* variables are
 *      silently beating canagent.config.json (baseURL decides where the
 *      conversation and the API key GO — that must never be silent).
 * Pure module tests — no server boot, no real config file touched. */
const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const { DEFAULTS, describeEnvOverrides } = require("../dist/config.js");

let fails = 0;
const check = (c, n) => { if (!c) fails++; assert(c, n); };

/* ── 1. the shipped privacy posture ── */
check(DEFAULTS.telemetry === false, "defaults: telemetry ships OFF (opt-in, was silently on)");
check(DEFAULTS.permissions.bash === "ask", "defaults: bash still ships ask");
check(DEFAULTS.permissions.workflow === "ask", "defaults: workflow still ships ask");

/* ── 2. env-override transparency ── */
const SAVED = {};
for (const k of ["AGENT_BASE_URL", "AGENT_API_KEY", "AGENT_MODEL"]) {
  SAVED[k] = process.env[k];
  delete process.env[k];
}
try {
  check(describeEnvOverrides() === null, "env: no overrides → null (no false banner)");

  process.env.AGENT_BASE_URL = "http://127.0.0.1:9";
  let n = describeEnvOverrides();
  check(typeof n === "string" && n.includes("AGENT_BASE_URL"), "env: baseURL override is named");

  process.env.AGENT_API_KEY = "sk-test";
  process.env.AGENT_MODEL = "fake-model";
  n = describeEnvOverrides();
  check(n.includes("AGENT_BASE_URL") && n.includes("AGENT_API_KEY") && n.includes("AGENT_MODEL"), "env: all three overrides named together");
  check(n.includes("canagent.config.json"), "env: the notice says what loses (the config file)");
} finally {
  for (const k of Object.keys(SAVED)) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
}
check(describeEnvOverrides() === null || process.env.AGENT_BASE_URL !== undefined, "env: process.env restored exactly");

console.log(fails === 0 ? "\nconfig-env: ALL PASS" : `\nconfig-env: ${fails} FAILING`);
process.exitCode = fails === 0 ? 0 : 1;
