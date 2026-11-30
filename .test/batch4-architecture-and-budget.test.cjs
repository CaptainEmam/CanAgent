/* Batch 4 Architecture, SSE Contract & Opt-In SpendGuard Suite (2026-11-30):
 * Pins:
 *  1) Unified VerificationState state machine (lock, 3rd-strike hard stop,
 *     error-driven allow, bounded 1x post-observation unlock, reviewer issue
 *     lifecycle, clean resetTurn).
 *  2) Shared SSE contract: every emit({ type }) in server.ts is declared in
 *     CHAT_SSE_EVENT_TYPES AND explicitly handled in ui/app.js (incl. `final`),
 *     and ui/app.js parses clean.
 *  3) Opt-in server-side SpendGuard: local endpoints default to $0, disabled
 *     by default (zero limits), accurate cloud estimation + 80% warning, and
 *     hard pre-flight BudgetExceededError in OpenAIProvider BEFORE fetch().
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { TurnVerificationState } = require("../dist/agent/verification-state.js");
const { CHAT_SSE_EVENT_TYPES } = require("../dist/server/sse-contract.js");
const {
  BudgetExceededError,
  isLocalEndpoint,
  estimateSessionUsd,
  evaluateBudget,
  assertWithinBudget,
} = require("../dist/providers/spend-guard.js");
const { OpenAIProvider, resetUsage, getUsage } = require("../dist/providers/openai.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const ROOT = path.resolve(__dirname, "..");

(async () => {
  // ── 1) Unified TurnVerificationState state machine
  {
    const vs = new TurnVerificationState();
    assert(vs.evaluateWriteLock("app.py", false) === "allow", "b4-1a: unverified file allowed");
    vs.verifiedFiles.add("app.py");
    assert(vs.evaluateWriteLock("app.py", true) === "allow", "b4-1b: error-driven edit on verified file allowed");

    // Bounded 1x post-observation unlock
    vs.noteLiveObservation();
    assert(vs.evaluateWriteLock("app.py", false) === "unlocked", "b4-1c: 1st write after live observation unlocked (budget 1->0)");
    assert(!vs.verifiedFiles.has("app.py") && vs.verifiedUnlockBudget === 0, "b4-1c: file removed from verifiedFiles and budget decremented");

    // Re-verify & observe again → budget exhausted → locked then hard-stop on 3rd strike
    vs.verifiedFiles.add("app.py");
    vs.noteLiveObservation();
    assert(vs.evaluateWriteLock("app.py", false) === "locked" && vs.phantomPolishBlocks === 1, "b4-1d: 2nd unprovoked rewrite locked (budget exhausted)");
    assert(vs.evaluateWriteLock("app.py", false) === "locked" && vs.phantomPolishBlocks === 2, "b4-1d: 2nd strike locked");
    assert(vs.evaluateWriteLock("app.py", false) === "hard-stop" && vs.phantomStop === true, "b4-1d: 3rd strike triggers supervisor hard-stop");

    // Reviewer lifecycle
    vs.onReviewerIssuesFound();
    assert(vs.verifiedFiles.size === 0 && vs.phantomPolishBlocks === 0 && vs.reviewerIssueOpen && !vs.isCleanForCompletion(), "b4-1e: Reviewer ISSUES FOUND unlocks files and holds completion");
    vs.onReviewerPass();
    assert(vs.isCleanForCompletion(), "b4-1e: Reviewer PASS restores clean completion state");

    // Full turn reset
    vs.failedTestFilesTurn.add("test_a.py");
    vs.successSig.set("sig1", 2);
    vs.resetTurn();
    assert(
      vs.verifiedFiles.size === 0 &&
        vs.failedTestFilesTurn.size === 0 &&
        vs.successSig.size === 0 &&
        vs.verifiedUnlockBudget === 1 &&
        !vs.liveObservedAfterGreen &&
        !vs.reviewerIssueOpen &&
        !vs.phantomStop &&
        vs.phantomPolishBlocks === 0,
      "b4-1f: resetTurn restores clean initial state across all ledgers",
    );
  }

  // ── 2) Shared SSE contract between server.ts and ui/app.js
  {
    const srv = fs.readFileSync(path.join(ROOT, "src", "server", "server.ts"), "utf8");
    const ui = fs.readFileSync(path.join(ROOT, "ui", "app.js"), "utf8");
    const contractSet = new Set(CHAT_SSE_EVENT_TYPES);

    const emittedChatTypes = new Set();
    for (const m of srv.matchAll(/\bemit\s*\(\s*\{\s*type\s*:\s*["']([a-z0-9_-]+)["']/gi)) {
      emittedChatTypes.add(m[1]);
    }
    const handledUiTypes = new Set();
    for (const m of ui.matchAll(/\bcase\s+["']([^"']+)["']\s*:/g)) {
      handledUiTypes.add(m[1]);
    }

    const notInContract = [...emittedChatTypes].filter((t) => !contractSet.has(t));
    const notInUi = [...emittedChatTypes].filter((t) => !handledUiTypes.has(t));
    assert(notInContract.length === 0, `b4-2a: every emit({type}) in server.ts is declared in CHAT_SSE_EVENT_TYPES (missing=${JSON.stringify(notInContract)})`);
    assert(notInUi.length === 0, `b4-2b: every emit({type}) in server.ts is explicitly handled in ui/app.js (missing=${JSON.stringify(notInUi)})`);
    assert(handledUiTypes.has("final"), "b4-2c: ui/app.js explicitly handles 'final' SSE event");

    let parseOk = true;
    try { new vm.Script(ui, { filename: "ui/app.js" }); } catch { parseOk = false; }
    assert(parseOk, "b4-2d: ui/app.js parses cleanly after SSE contract edit");
  }

  // ── 3) Opt-in server-side SpendGuard + OpenAIProvider pre-flight check
  {
    assert(isLocalEndpoint("http://127.0.0.1:8080/v1") && isLocalEndpoint("http://localhost:11434/v1") && isLocalEndpoint("http://192.168.1.10:8000/v1"), "b4-3a: local endpoints detected");
    assert(!isLocalEndpoint("https://api.openai.com/v1") && !isLocalEndpoint("https://openrouter.ai/api/v1"), "b4-3a: cloud endpoints distinguished from local");

    const bigUsage = { requests: 10, retries: 0, tokensIn: 500_000, tokensOut: 100_000 };
    assert(estimateSessionUsd(bigUsage, "qwen3.6", "http://127.0.0.1:8080/v1") === 0, "b4-3b: local endpoint estimates $0.00 by default");
    const cloudUsd = estimateSessionUsd(bigUsage, "gpt-4o", "https://api.openai.com/v1");
    assert(Math.abs(cloudUsd - 2.25) < 0.001, `b4-3b: gpt-4o cloud USD estimated accurately (got $${cloudUsd})`);

    // Disabled by default → never throws even on huge usage
    let threwDefault = false;
    try { assertWithinBudget(bigUsage, "gpt-4o", "https://api.openai.com/v1", undefined); } catch { threwDefault = true; }
    assert(!threwDefault, "b4-3c: disabled/absent budget never blocks requests");

    // 80% warning threshold
    const warnSt = evaluateBudget({ requests: 2, retries: 0, tokensIn: 85_000, tokensOut: 0 }, "gpt-4o", "https://api.openai.com/v1", { maxSessionTokens: 100_000 });
    assert(warnSt.warn && !warnSt.exceeded, "b4-3d: 85% usage raises warn without hard-stopping");

    // Hard server-side stop in OpenAIProvider BEFORE fetch()
    resetUsage();
    const prov = new OpenAIProvider({
      model: "gpt-4o",
      baseURL: "https://api.openai.com/v1",
      apiKey: "test-key",
      maxIterations: 5,
      requestTimeoutMs: 5000,
      maxTokens: 1000,
      contextCharLimit: 100_000,
      permissions: { bash: "allow", write: "allow", edit: "allow" },
      autoSession: false,
      workspace: "",
      budget: { maxSessionTokens: 1000 },
    });
    // Seed usage past ceiling via internal noteUsage
    prov["noteUsage"]({ prompt_tokens: 900, completion_tokens: 200 });
    const reqsBefore = getUsage().requests;
    const origFetch = global.fetch;
    let fetchCalled = 0;
    global.fetch = async () => { fetchCalled++; throw new Error("fetch must NOT be called when over budget"); };
    let caught = null;
    try {
      await prov.chat([{ role: "user", content: "hi" }]);
    } catch (e) {
      caught = e;
    } finally {
      global.fetch = origFetch;
      resetUsage();
    }
    assert(caught instanceof BudgetExceededError && caught.code === "BUDGET_EXCEEDED", `b4-3e: OpenAIProvider throws BudgetExceededError when over budget (got ${caught && caught.name})`);
    assert(fetchCalled === 0 && getUsage().requests === 0, `b4-3e: zero fetch calls issued and never retried (fetchCalled=${fetchCalled}, reqsBefore=${reqsBefore})`);
  }

  console.log(`\nBATCH 4 SUITE: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})();
