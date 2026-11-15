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
  const VERIFY_CMD_RE = /\b(pytest|py\.test|unittest|nose2|tox|vitest|jest|mocha|npm (run |ci )?test|yarn test|node --test|cargo test|go test|gradle test|mvn test|dotnet test|make test|compileall|py_compile|tsc|ruff check)\b|\bnode\s+\S*test\S*/;
  const SUCCESS_WORDS_RE = /(تم|بنجاح|انتهت|إنجاز|نجاح|done|passed|successfully)/i;
  const EXIT_OK_RE = /exit code: 0 \(success\)/;
  const SUMMARY_RE = /(\d+ passed(?:, \d+ failed)?|\d+ failed|\d+ errors?)/;

  function EvidenceTracker() { this.reset(); }

  EvidenceTracker.prototype.reset = function () {
    this.byId = {};            // tool id → {name, args}
    this.files = {};           // path → {added, removed}
    this.fileOrder = [];
    this.verifications = [];   // {cmd, exitOk, summary, seq}
    this.lastMutSeq = 0;
    this.outcome = null;
    this.finalText = "";
    this.lastFailPreview = ""; // the failing verification's real output (tail)
    this.lastFatal = "";       // runtime error (fatal event), never model text
  };

  EvidenceTracker.prototype._path = function (args) {
    const p = args && typeof args.path === "string" ? args.path.replace(/\\/g, "/") : "";
    return p || null;
  };

  EvidenceTracker.prototype.feed = function (ev) {
    if (!ev || typeof ev !== "object" || !ev.type) return;
    if (ev.type === "tool-start") {
      if (ev.id) this.byId[ev.id] = { name: ev.name, args: ev.args ?? {} };
      return;
    }
    if (ev.type === "tool-done") {
      const info = ev.id ? this.byId[ev.id] : null;
      const name = info ? info.name : ev.name;
      const meta = ev.meta || {};
      if (name === "write" || name === "edit") {
        const p = this._path(info ? info.args : ev.args);
        if (!p) return;
        if (!this.files[p]) { this.files[p] = { added: 0, removed: 0 }; this.fileOrder.push(p); }
        const f = this.files[p];
        const a = Number(meta.addedLines), r = Number(meta.removedLines);
        if (Number.isFinite(a)) f.added = a; // server-computed in code — never the model's claim
        if (Number.isFinite(r)) f.removed = r;
        this.lastMutSeq = ev.seq ?? this.lastMutSeq;
        return;
      }
      if (name === "bash") {
        const cmd = (info && info.args && info.args.command) || "";
        if (!VERIFY_CMD_RE.test(cmd)) return; // not a verification-class run
        const out = typeof meta.outputPreview === "string" ? meta.outputPreview : "";
        this.verifications.push({
          cmd: cmd.length > 90 ? cmd.slice(0, 90) + "…" : cmd,
          exitOk: EXIT_OK_RE.test(out),
          summary: (SUMMARY_RE.exec(out) || [""])[0] || (out.match(/exit code: \d+[^\n]*/) || [""])[0].trim(),
          seq: ev.seq ?? 0,
        });
        if (!EXIT_OK_RE.test(out)) this.lastFailPreview = out; // the REAL failure output (tail)
        return;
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
    if (kind === "none") return "No verification-class tool run exists in this turn — the success claim has no tool evidence.";
    return null;
  };

  /** Turn-end snapshot: { status, kind, badge, cause, files:[{path,added,removed}] } */
  EvidenceTracker.prototype.snapshot = function () {
    const last = this.verifications.length ? this.verifications[this.verifications.length - 1] : null;
    const mutated = this.fileOrder.some((p) => this.files[p].added > 0 || this.files[p].removed > 0);
    const stale = !!last && this.lastMutSeq > last.seq;
    let status, kind;
    if (this.outcome === "fatal" || this.lastFatal) { status = "Error: " + (this.lastFatal.slice(0, 160) || "runtime error"); kind = "error"; }
    else if (this.outcome === "stream-error") { // synthesized card — the SSE stream broke before done arrived
      const greenLive = !!(last && last.exitOk && !stale);
      status = greenLive ? "Verified before the stream broke · exit 0" : "Interrupted: the stream broke before the turn ended";
      kind = greenLive ? "verified" : "error";
    }
    else if (last && last.exitOk && !stale) { status = "Verified: " + (last.summary || "green run") + " · exit 0"; kind = "verified"; }
    else if (last && last.exitOk && stale) { status = "Stale: edited after last green run"; kind = "stale"; }
    else if (last && !last.exitOk) { status = "Failed verification: " + (last.summary || "exit ≠ 0"); kind = "failed"; }
    else { status = "No verification run"; kind = "none"; }
    const greenLive = !!(last && last.exitOk && !stale);
    const claims = SUCCESS_WORDS_RE.test(this.finalText);
    const badge =
      this.outcome === "unverified" ? "Unverified" :
      (!greenLive && claims) ? "Unverified (claim without evidence)" :
      null;
    const files = this.fileOrder
      .map((p) => ({ path: p, added: this.files[p].added, removed: this.files[p].removed }))
      .filter((f) => f.added > 0 || f.removed > 0);
    const cause = kind === "verified" ? null : this.failureCause(kind);
    return { status, kind, badge, cause, files, greenLive, stale };
  };

  root.EvidenceTracker = EvidenceTracker;
  if (typeof module !== "undefined" && module.exports) module.exports = { EvidenceTracker };
})(typeof window !== "undefined" ? window : globalThis);
