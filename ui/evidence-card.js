/* ── EVIDENCE CARD tracker (بند ب, 2026-11-13) ──────────────────────────────
 * Turn-end evidence built from TOOL EVENTS ONLY — the model's text is NEVER
 * a source of evidence (it only arms the Unverified badge as a suspicion).
 *   - per-file +N −M from write/edit meta (addedLines/removedLines — computed
 *     server-side IN CODE by the write/edit tools, never by the model);
 *   - verification = bash rows matching the verification-command families,
 *     with exit code + summary line from meta.outputPreview;
 *   - STALE when a mutation landed after the last green run;
 *   - Unverified badge: turnOutcome=unverified, or the final text CLAIMS
 *     success while no non-stale green evidence exists.
 * Browser global (window.EvidenceTracker) + Node test export. ── */
(function (root) {
  const VERIFY_CMD_RE = /\b(pytest|py\.test|unittest|nose2|tox|vitest|jest|mocha|playwright test|npm (?:run |ci )?test|yarn test|pnpm test|node --test|node --check|cargo test|go test|gradle test|mvn test|dotnet test|make test|compileall|py_compile|tsc|ruff check|eslint|mypy|flake8|(?:npm|yarn|pnpm) (?:run )?(?:typecheck|check|lint|build)|(?:vite|next|nuxt|webpack|esbuild|rollup) build)\b|\bnode\s+\S*test\S*|\bpython(?:3(?:\.\d+)?)?\s+["']?(?:[^\s"'&|;]*[\\/])?(?:test_[^\s\\/"'&|;]*\.py|[^\s\\/"'&|;]+_test\.py|runtests\.py)["']?(?=[\s&|;]|$)/i;
  const LOCAL_HTTP_VERIFY_RE = /\b(?:curl|iwr|Invoke-WebRequest)\b[^\n]*(?:127\.0\.0\.1|localhost|\[::1\])|\bpython(?:3(?:\.\d+)?)?\b[^\n]*(?:urllib\.request|urlopen|requests\.get|http\.client|httpx\.get)[^\n]*(?:127\.0\.0\.1|localhost|\[::1\])/i;
  const LOCAL_URL_RE = /(?:^|[\s"'=])(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])|file:\/\/)/i;
  // Tightened word-aware claim detector: never fires on substrings like "متكامل" or "abandoned"
  const SUCCESS_WORDS_RE = /(?:^|[\s،.:\-!()[\]])(?:تم\s+(?:إنجاز|إنشاء|تنفيذ|إصلاح|البناء|التعديل|التحقق|العمل|بناء|كتابة|إضافة)|تمت\s+بنجاح|بنجاح|انتهت|إنجاز|نجاح|اكتمل|اكتملت)(?:$|[\s،.:\-!()[\]])|\b(?:done|passed|successfully)\b/i;
  const EXIT_OK_RE = /exit code: 0 \(success\)/;
  // Piped verification commands (e.g. `pytest ... 2>&1 | findstr FAILED`) exit 0
  // because the pipe's final filter matched! Reject any output bearing real test
  // or runtime failure markers so a red run can NEVER show a green Verified card.
  const FAIL_OUTPUT_RE = /(?:===+\s*(?:FAILURES|ERRORS)\s*===+|\bFAILED\s*\(|\bFAILED\b|\bAssertionError\b|Traceback \(most recent call last\):|\b[1-9]\d*\s+failed\b|\b[1-9]\d*\s+errors?\b)/;
  const SUMMARY_RE = /(\d+ passed(?:, \d+ failed)?|\d+ failed|\d+ errors?|Ran \d+ tests?(?:\s+in\s+[\d.]+s)?)/;

  /** Package 22 Phase C: extract combined pytest summary counts (`failed`, `passed`,
   *  `error(s)`) even when separated by `N warnings` (e.g. `38 passed, 53 warnings,
   *  1 error in 9.40s` -> `38 passed, 1 error`), and prevent contradictory bare
   *  `Failed verification: N passed` banners when exitOk is false. */
  function extractTestSummary(out, ok) {
    const text = String(out || "");
    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const ln = lines[i];
      if (!/\b\d+\s+(?:failed|passed|errors?)\b/i.test(ln)) continue;
      if (/\b(?:assert|status_code)\b/i.test(ln)) continue;
      const tokens = [];
      const re = /\b(\d+\s+(?:failed|passed|errors?))\b/gi;
      let m;
      while ((m = re.exec(ln)) !== null) {
        tokens.push(m[1].replace(/\s+/g, " ").toLowerCase());
      }
      if (tokens.length > 0) {
        const joined = tokens.join(", ");
        if (!ok && !/\b(?:failed|errors?)\b/i.test(joined)) {
          return joined + ", failed";
        }
        return joined;
      }
    }
    const raw = (SUMMARY_RE.exec(text) || [""])[0];
    if (raw) {
      if (!ok && /^\d+\s+passed$/i.test(raw.trim())) {
        return raw.trim() + ", failed";
      }
      return raw;
    }
    return "";
  }

  /** Inspect real curl/HTTP tool stdout so a dead server (000) or 4xx/5xx
   *  response NEVER passes as verified even if curl exited 0 without -f. */
  function evalLocalHttpOutput(out) {
    const rawOk = EXIT_OK_RE.test(out);
    if (!rawOk) return { ok: false, summary: "HTTP check failed" };
    const clean = String(out || "").replace(/exit code:[^\n]*/gi, "");
    if (/Failed to connect|Connection refused|ConnectionRefusedError|Could not resolve|timed out|Empty reply|Traceback \(most recent call last\):|\b(?:HTTPError|URLError)\b/i.test(clean)) {
      return { ok: false, summary: "HTTP connection failed" };
    }
    const httpLine = /(?:HTTP\/[\d.]+\s+|Status:\s*)(\d{3})/i.exec(clean);
    const bareCode = /(?:^|\n)\s*(\d{3})\s*(?:\n|$)/.exec(clean);
    const code = httpLine ? Number(httpLine[1]) : bareCode ? Number(bareCode[1]) : null;
    if (code !== null) {
      if (code >= 200 && code < 400) return { ok: true, summary: "HTTP " + code };
      return { ok: false, summary: "HTTP " + code };
    }
    return { ok: true, summary: "HTTP check" };
  }

  function EvidenceTracker(workspace) {
    this.workspace = typeof workspace === "string" ? workspace.replace(/\\/g, "/").replace(/\/+$/, "") : "";
    this.reset();
  }

  EvidenceTracker.prototype.setWorkspace = function (ws) {
    this.workspace = typeof ws === "string" ? ws.replace(/\\/g, "/").replace(/\/+$/, "") : "";
  };

  EvidenceTracker.prototype.reset = function () {
    this.byId = {};            // tool id → {name, args}
    this.files = {};           // path → {added, removed, diff}
    this.fileOrder = [];
    this.verifications = [];   // {cmd, exitOk, summary, seq}
    this.lastMutSeq = 0;
    this.toolCount = 0;
    this.mutatedAny = false;
    this.browserNavLocal = false;
    this.guiLaunched = false;
    this.guiObserved = false;
    this.outcome = null;
    this.mode = null;
    this.finalText = "";
    this.lastFailPreview = ""; // the failing verification's real output (tail)
    this.lastFatal = "";       // runtime error (fatal event), never model text
    this.lastStopWarn = "";    // last guard/stop warning (explains abnormal stops)
  };

  EvidenceTracker.prototype._path = function (args) {
    let p = args && typeof args.path === "string" ? args.path.trim().replace(/\\/g, "/") : "";
    if (!p) return null;
    // Strip leading workspace prefix (case-insensitive for Windows drive letters)
    // so chips show clean relative paths ("neural_network/layers.py") and dedup
    // mixed absolute + relative edits to the same file.
    if (this.workspace) {
      const pref = this.workspace + "/";
      if (p.toLowerCase().startsWith(pref.toLowerCase())) {
        p = p.slice(pref.length);
      }
    }
    p = p.replace(/^\.\//, "");
    return p || null;
  };

  EvidenceTracker.prototype.feed = function (ev) {
    if (!ev || typeof ev !== "object" || !ev.type) return;
    if (ev.type === "tool-start") {
      this.toolCount++;
      if (ev.id) this.byId[ev.id] = { name: ev.name, args: ev.args ?? {} };
      return;
    }
    if (ev.type === "tool-done") {
      const info = ev.id ? this.byId[ev.id] : null;
      const name = info ? info.name : ev.name;
      const args = info ? info.args : (ev.args || {});
      const meta = ev.meta || {};
      if (name === "write" || name === "edit") {
        this.mutatedAny = true;
        const p = this._path(args);
        if (!p) return;
        if (!this.files[p]) { this.files[p] = { added: 0, removed: 0, diff: null, created: false }; this.fileOrder.push(p); }
        const f = this.files[p];
        // Newly created files report meta.add/meta.del; overwrites also report addedLines/removedLines
        const rawA = meta.addedLines !== undefined ? meta.addedLines : meta.add;
        const rawR = meta.removedLines !== undefined ? meta.removedLines : meta.del;
        const a = Number(rawA), r = Number(rawR);
        if (name === "write" && args && args.append === true) {
          if (Number.isFinite(a)) f.added += a;
          if (Number.isFinite(r)) f.removed += r;
        } else if (name === "edit" && f.created) {
          // A newly created file built incrementally via write + follow-up edits
          // has a true net diff of +(existing + a - r) -0 vs the pre-turn state.
          if (Number.isFinite(a) || Number.isFinite(r)) {
            const addN = Number.isFinite(a) ? a : 0;
            const remN = Number.isFinite(r) ? r : 0;
            f.added = Math.max(0, f.added + addN - remN);
            f.removed = 0;
          }
        } else {
          if (Number.isFinite(a)) f.added = a; // server-computed in code — never the model's claim
          if (Number.isFinite(r)) f.removed = r;
          if (name === "write") f.created = !Number.isFinite(r) || r === 0;
        }
        if (Array.isArray(meta.diff) && meta.diff.length) {
          f.diff = meta.diff.slice(0, 120);
        }
        this.lastMutSeq = ev.seq ?? this.lastMutSeq;
        return;
      }
      if (name === "browser_navigate") {
        const url = typeof args.url === "string" ? args.url : "";
        if (LOCAL_URL_RE.test(url)) this.browserNavLocal = true;
        return;
      }
      if ((name === "browser_snapshot" || name === "browser_screenshot") && this.browserNavLocal) {
        const out = typeof meta.outputPreview === "string" ? meta.outputPreview : "";
        const domFailed = meta.domHealthOk === false || /\[DOM HEALTH\]\s*ISSUES DETECTED/i.test(out);
        this.verifications.push({
          cmd: name,
          exitOk: !domFailed,
          summary: domFailed ? "DOM/console/network errors detected" : "browser check",
          seq: ev.seq ?? 0,
        });
        if (domFailed) this.lastFailPreview = out;
        return;
      }
      if (name === "browser_assert" && this.browserNavLocal) {
        const out = typeof meta.outputPreview === "string" ? meta.outputPreview : "";
        const failed = meta.domHealthOk === false || /^ASSERT FAIL:/i.test(out) || /^ERROR:/i.test(out);
        this.verifications.push({
          cmd: "browser_assert",
          exitOk: !failed,
          summary: failed ? (out.slice(0, 90) || "browser assert failed") : "browser assert passed",
          seq: ev.seq ?? 0,
        });
        if (failed) this.lastFailPreview = out;
        return;
      }
      if (name === "computer_window") {
        const act = String((args && args.action) || "").toLowerCase();
        const out = typeof meta.outputPreview === "string" ? meta.outputPreview : "";
        const hasCrash =
          /^(?:ERROR:|FAIL)/i.test(out) ||
          /exited early|Traceback \(most recent call last\):|\b(?:TclError|ValueError|TypeError|SyntaxError|ModuleNotFoundError|ImportError|AttributeError|NameError|KeyError|RuntimeError)\b/i.test(out);
        if (act === "launch") {
          if (hasCrash) {
            this.verifications.push({
              cmd: "computer_window launch",
              exitOk: false,
              summary: "GUI startup failed",
              seq: ev.seq ?? 0,
            });
            this.lastFailPreview = out;
          } else {
            this.guiLaunched = true;
          }
          return;
        }
        if (act === "log") {
          if (hasCrash) {
            this.verifications.push({
              cmd: "computer_window log",
              exitOk: false,
              summary: "GUI runtime error in log",
              seq: ev.seq ?? 0,
            });
            this.lastFailPreview = out;
          } else if (this.guiLaunched && this.guiObserved) {
            this.verifications.push({
              cmd: "computer_window log",
              exitOk: true,
              summary: "desktop GUI check (clean log)",
              seq: ev.seq ?? 0,
            });
          }
          return;
        }
        if (act === "close" && this.guiLaunched && this.guiObserved) {
          const prev = this.verifications.length ? this.verifications[this.verifications.length - 1] : null;
          if (!prev || prev.exitOk) {
            this.verifications.push({
              cmd: "computer_window close",
              exitOk: true,
              summary: "desktop GUI check",
              seq: ev.seq ?? 0,
            });
          }
          return;
        }
        return;
      }
      if ((name === "computer_tree" || name === "computer_screenshot") && this.guiLaunched) {
        this.guiObserved = true;
        return;
      }
      if (name === "run_tests") {
        const out = typeof meta.outputPreview === "string" ? meta.outputPreview : "";
        if (!out || out.indexOf("NO TEST FRAMEWORK DETECTED") !== -1) return;
        const ok = EXIT_OK_RE.test(out) && !FAIL_OUTPUT_RE.test(out);
        const failFallback = !ok && EXIT_OK_RE.test(out) ? "FAILED (piped exit 0)" : "";
        this.verifications.push({
          cmd: args && args.path ? `run_tests ${args.path}` : "run_tests",
          exitOk: ok,
          summary: extractTestSummary(out, ok) || failFallback || (out.match(/exit code: \d+[^\n]*/) || [""])[0].trim() || (ok ? "tests passed" : "tests failed"),
          seq: ev.seq ?? 0,
        });
        if (!ok) this.lastFailPreview = out;
        return;
      }
      if (name === "bash") {
        const cmd = (args && args.command) || "";
        const isCodeVerify = VERIFY_CMD_RE.test(cmd);
        const isHttpVerify = !isCodeVerify && LOCAL_HTTP_VERIFY_RE.test(cmd);
        if (!isCodeVerify && !isHttpVerify) return; // not a verification-class run
        const out = typeof meta.outputPreview === "string" ? meta.outputPreview : "";
        if (isHttpVerify) {
          const httpRes = evalLocalHttpOutput(out);
          this.verifications.push({
            cmd: cmd.length > 90 ? cmd.slice(0, 90) + "…" : cmd,
            exitOk: httpRes.ok,
            summary: httpRes.summary,
            seq: ev.seq ?? 0,
          });
          if (!httpRes.ok) this.lastFailPreview = out || httpRes.summary;
          return;
        }
        const ok = EXIT_OK_RE.test(out) && !FAIL_OUTPUT_RE.test(out);
        const failFallback = !ok && EXIT_OK_RE.test(out) ? "FAILED (piped exit 0)" : "";
        this.verifications.push({
          cmd: cmd.length > 90 ? cmd.slice(0, 90) + "…" : cmd,
          exitOk: ok,
          summary: extractTestSummary(out, ok) || failFallback || (out.match(/exit code: \d+[^\n]*/) || [""])[0].trim(),
          seq: ev.seq ?? 0,
        });
        if (!ok) this.lastFailPreview = out; // the REAL failure output (tail)
        return;
      }
      return;
    }
    if (ev.type === "warn") {
      const msg = String(ev.msg ?? "").trim();
      if (msg && /(?:stopped|stalled|timed out|collapsed|exhausted|budget)/i.test(msg)) {
        this.lastStopWarn = msg.slice(0, 200);
      }
      return;
    }
    if (ev.type === "fatal") {
      // runtime error (wire event) — a legitimate failure CAUSE, never model text
      this.lastFatal = String(ev.error ?? "").slice(0, 300);
      return;
    }
    if (ev.type === "done") {
      this.outcome = ev.outcome ?? null;
      if (ev.mode) this.mode = ev.mode;
      return;
    }
    if (ev.type === "final-text") { // suspicion-only channel (badge, never evidence)
      this.finalText = String(ev.text ?? "");
    }
  };

  /** Suspicion-only channel: the FINAL model text arms the Unverified badge;
   *  it can never create evidence. */
  EvidenceTracker.prototype.finalTextNote = function (text) {
    this.finalText = String(text ?? "");
  };

  /** Failure cause (≤200 chars) for failure-state cards — from TOOL/RUNTIME
   *  events only. null when there is nothing concrete to show. */
  EvidenceTracker.prototype.failureCause = function (kind) {
    const clip = (s) => {
      const t = String(s ?? "").trim();
      return t.length > 200 ? t.slice(0, 200) + "…" : t || null;
    };
    if (kind === "failed") return clip(this.lastFailPreview) || "verification exited non-zero (no captured output).";
    if (kind === "error") return clip(this.lastFatal) || "fatal runtime error.";
    if (this.outcome === "stopped") return this.lastFailPreview ? clip(this.lastFailPreview) : "Turn was stopped by the user.";
    if (kind === "none") {
      const mutated = this.mutatedAny || this.fileOrder.some((p) => this.files[p].added > 0 || this.files[p].removed > 0);
      if (mutated) return "Files were changed, but no automated test, build, or HTTP check ran afterwards.";
      if (this.outcome === "protocol-collapsed") return "Turn ended early: tool-call protocol collapsed.";
      if (this.outcome === "verification-stalled") return "Turn stopped after repeated failures without passing verification.";
      if (this.outcome === "max-iterations") return "Turn reached the maximum iteration budget before finishing.";
      if (this.outcome === "empty-response") return "Model returned an empty response after retries.";
      if (this.outcome === "environment-stalled") return "Shell commands timed out repeatedly.";
      if (this.outcome === "unverified") return "Turn ended without verification.";
      return null;
    }
    return null;
  };

  /** Turn-end snapshot: { status, kind, badge, cause, files:[{path,added,removed}], shouldShow } */
  EvidenceTracker.prototype.snapshot = function () {
    const last = this.verifications.length ? this.verifications[this.verifications.length - 1] : null;
    const mutated = this.mutatedAny || this.fileOrder.some((p) => this.files[p].added > 0 || this.files[p].removed > 0);
    const stale = !!last && this.lastMutSeq > last.seq;
    let status, kind;
    if (this.outcome === "fatal" || this.lastFatal) { status = "Error: " + (this.lastFatal.slice(0, 160) || "runtime error"); kind = "error"; }
    else if (this.outcome === "stopped") {
      status = "Stopped by user";
      kind = last && !last.exitOk ? "failed" : "none";
    }
    else if (this.outcome === "stream-error") { // synthesized card — the SSE stream broke before done arrived
      const greenLive = !!(last && last.exitOk && !stale);
      status = greenLive ? "Verified before the stream broke · exit 0" : "Interrupted: the stream broke before the turn ended";
      kind = greenLive ? "verified" : "error";
    }
    else if (last && last.exitOk && !stale) { status = "Verified: " + (last.summary || "green run") + " · exit 0"; kind = "verified"; }
    else if (last && last.exitOk && stale) { status = "Stale: edited after last green run"; kind = "stale"; }
    else if (last && !last.exitOk) {
      status = "Failed verification: " + (last.summary || "exit ≠ 0") + (stale ? " · edited since last run" : "");
      kind = "failed";
    }
    else { status = "No verification run"; kind = "none"; }
    const greenLive = !!(last && last.exitOk && !stale);
    const claims = SUCCESS_WORDS_RE.test(this.finalText);
    const badge =
      this.outcome === "unverified" ? "Unverified" :
        (!greenLive && claims) ? "Unverified (claim without evidence)" :
          null;
    const files = this.fileOrder
      .map((p) => ({ path: p, added: this.files[p].added, removed: this.files[p].removed, diff: this.files[p].diff || null }))
      .filter((f) => f.added > 0 || f.removed > 0);
    const cause = kind === "verified" ? null : this.failureCause(kind);
    const abnormalOutcome = Boolean(this.outcome && this.outcome !== "completed");
    let stopReason = null;
    if (abnormalOutcome && this.outcome !== "stopped" && this.outcome !== "unverified") {
      if (this.lastStopWarn) stopReason = this.lastStopWarn;
      else if (this.outcome === "verification-stalled") stopReason = "Stopped after repeated failures without passing verification.";
      else if (this.outcome === "protocol-collapsed") stopReason = "Turn ended early: tool-call protocol collapsed.";
      else if (this.outcome === "environment-stalled") stopReason = "Shell commands timed out repeatedly.";
      else if (this.outcome === "max-iterations") stopReason = "Turn reached the maximum iteration budget before finishing.";
      else if (this.outcome === "empty-response") stopReason = "Model returned an empty response after retries.";
    }
    // Plan mode is read-only: when nothing was mutated and no verification or
    // hard runtime error occurred, never show a spurious "No verification run" card.
    const suppressPlanNoWork =
      this.mode === "plan" &&
      !mutated &&
      this.verifications.length === 0 &&
      kind !== "error" &&
      (this.outcome === "completed" || this.outcome === "unverified" || !this.outcome);
    // Only surface the Evidence Card when there is real workspace work,
    // a verification run, or an abnormal/error outcome — never on pure chat
    // ("مساء الخير") or clean read-only exploration / Plan mode turns!
    const shouldShow = !suppressPlanNoWork && (mutated || this.verifications.length > 0 || kind === "error" || abnormalOutcome);
    return { status, kind, badge, cause, stopReason, files, greenLive, stale, outcome: this.outcome, shouldShow };
  };

  root.EvidenceTracker = EvidenceTracker;
  if (typeof module !== "undefined" && module.exports) module.exports = { EvidenceTracker };
})(typeof window !== "undefined" ? window : globalThis);
