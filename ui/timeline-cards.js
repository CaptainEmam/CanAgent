/* ═══════════════════════════════════════════════════════════════════════════
   CanAgent 2.0 — Zero-Leak Timeline Model & 4-Style Pluggable Card Renderer
   Author: CanAgent (original, zero dependencies)
   Styles: "rail" (Detached Rail) | "stack" (Wallet Deck)
           "bento" (Bento Spotlight) | "story" (Milestone Story)
   Contract:
     - ZERO raw outputs, thoughts, retries, or tool noise leak outside cards.
     - Every distinct step/category renders as its OWN separate card.
     - Switching timelineStyle re-renders all decks in #chat live (no reload).
   ═══════════════════════════════════════════════════════════════════════════ */
(function (root) {
  "use strict";

  const SVG_ICONS = {
    browser: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c1.8 1.6 2.6 3.6 2.6 6s-.8 4.4-2.6 6c-1.8-1.6-2.6-3.6-2.6-6S6.2 3.6 8 2z"/></svg>',
    desktop: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="1.8" y="2.5" width="12.4" height="8.5" rx="1.4"/><path d="M5.5 13.5h5M8 11v2.5"/></svg>',
    review: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M5.4 8.2 7.2 10 10.8 6.2"/></svg>',
    api: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 11.5 2 8l2.5-3.5M11.5 4.5 14 8l-2.5 3.5M9.5 3.2 6.5 12.8"/></svg>',
    terminal: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M4.8 6.2 7 8l-2.2 1.8M8.5 10h2.8"/></svg>',
    edit: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.4 2.4a1.6 1.6 0 0 1 2.2 2.2L6.2 12l-3.1.9.9-3.1 7.4-7.4z"/></svg>',
    explore: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.2" cy="7.2" r="4.6"/><path d="m10.8 10.8 2.8 2.8"/></svg>',
    plan: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 4.2h6M7.5 8.2h6M7.5 12.2h6"/><path d="M2.4 4.3l1.1 1.1 2-2.1M2.4 8.3l1.1 1.1 2-2.1M2.4 12.3l1.1 1.1 2-2.1"/></svg>',
    tool: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="2.2" width="5" height="5" rx="1"/><rect x="8.8" y="8.8" width="5" height="5" rx="1"/><path d="M8.8 4.7h2a1.5 1.5 0 011.5 1.5v2M4.7 8.8v2a1.5 1.5 0 001.5 1.5h2"/></svg>',
    symbol: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4L2 8l3 4M11 4l3 4-3 4M9.2 3.2L6.8 12.8"/></svg>',
    refs: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="4" cy="4" r="1.8"/><circle cx="12" cy="4" r="1.8"/><circle cx="8" cy="12" r="1.8"/><path d="M5.6 5.2l1.6 5M10.4 5.2l-1.6 5"/></svg>',
    diagnostics: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8.5h2.8l1.6-4.2 2.4 7.4 1.6-3.2H14"/></svg>',
    worktree: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="6" r="1.5"/><path d="M4.5 5v6M4.5 9c0-1.6 1.5-2.5 5.5-2.8"/></svg>',
    thought: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2 9.2 6l3.8 1.2-3.8 1.2L8 12.2 6.8 8.4 3 7.2 6.8 6 8 2.2z"/></svg>',
    ok: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.2"/><path d="M5.4 8.2 7.2 10 10.8 6.2"/></svg>',
    phase: '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2 13.8 5.5 8 8.8 2.2 5.5 8 2.2z"/><path d="M2.2 8.4 8 11.7l5.8-3.3M2.2 11.2 8 14.5l5.8-3.3"/></svg>',
    warn: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.3 14 13H2L8 2.3z"/><path d="M8 6.5v3M8 11.4h.01"/></svg>',
    err: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="8" cy="8" r="6.2"/><path d="M5.7 5.7 10.3 10.3M10.3 5.7 5.7 10.3"/></svg>',
    spin: '<svg class="ca-spin" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="8" cy="8" r="6" opacity="0.22"/><path d="M14 8a6 6 0 0 0-6-6" stroke-linecap="round"/></svg>',
    chev: '<svg class="ct-chev" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.5 8 10l3.5-3.5"/></svg>',
  };

  function escHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function clipText(s, n) {
    const t = String(s ?? "").trim();
    return t.length > n ? t.slice(0, n) + "…" : t;
  }

  function formatSec(ms) {
    const sec = Math.max(0, ms / 1000);
    if (sec < 10) return sec.toFixed(1) + "s";
    if (sec < 60) return Math.round(sec) + "s";
    const m = Math.floor(sec / 60);
    const r = Math.round(sec % 60);
    return m + "m " + r + "s";
  }

  function shouldMask() {
    return !root.S || root.S.maskSecrets !== false;
  }

  /** Redact Bearer tokens, Authorization headers, and API keys for safe card display. */
  function maskSecrets(text) {
    const s = String(text ?? "");
    if (!shouldMask()) return s;
    return s
      .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{6,}/gi, "$1••••••••")
      .replace(/((?:api[_-]?key|x-api-key|authorization|token)["']?\s*[:=]\s*["']?)[A-Za-z0-9._\-+/=]{8,}/gi, "$1••••••••")
      .replace(/\b(sk-[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{10,}|AIza[A-Za-z0-9_-]{16,})\b/g, "••••••••");
  }

  function lang() {
    return (root.S && root.S.lang === "en") ? "en" : "ar";
  }

  function t(ar, en) {
    return lang() === "en" ? en : ar;
  }

  /** Parse a bash command to detect HTTP/curl API probes vs normal shell runs. */
  function parseBashSummary(cmd) {
    const raw = String(cmd ?? "").trim();
    if (!raw) return { kind: "terminal", title: t("أمر تيرمنال", "Shell command"), subtitle: "" };
    // Strip leading `cd <dir> &&` / `cd /d <dir> &&` for a clean scannable headline
    // (the full command with `cd` stays intact inside the expandable drawer).
    const stripped = raw.replace(/^\s*cd(?:\s+\/d)?\s+(?:"[^"]+"|'[^']+'|\S+)\s*(?:&&|;)\s*/i, "").trim() || raw;
    if (/\bcurl\b/i.test(stripped)) {
      const mMatch = stripped.match(/(?:-X|--request)\s+([A-Z]+)/i);
      const method = (mMatch && mMatch[1]) ? mMatch[1].toUpperCase() : (/\s-d\s|--data/.test(stripped) ? "POST" : "GET");
      const urlMatch = stripped.match(/https?:\/\/[^\s"'\\]+/i);
      let pathPart = "";
      if (urlMatch) {
        try {
          const u = new URL(urlMatch[0]);
          pathPart = u.pathname + (u.search ? u.search.slice(0, 24) : "");
        } catch {
          pathPart = urlMatch[0].slice(0, 48);
        }
      }
      return {
        kind: "api",
        title: pathPart ? `${method} ${pathPart}` : t("طلب API عبر curl", "HTTP request via curl"),
        subtitle: clipText(maskSecrets(stripped), 92),
        method,
        pathPart,
      };
    }
    const firstLine = stripped.split("\n")[0].trim();
    return {
      kind: "terminal",
      title: clipText(maskSecrets(firstLine), 76),
      subtitle: stripped.includes("\n") ? `${stripped.split("\n").length} lines` : t("تيرمنال", "Terminal"),
    };
  }

  function extractHttpStatus(out) {
    const s = String(out ?? "");
    const m = s.match(/HTTP_CODE:(\d{3})/) || s.match(/HTTP\/[\d.]+\s+(\d{3})/) || s.match(/\bstatus[":\s]+(\d{3})\b/i);
    return m ? Number(m[1]) : null;
  }

  function classifyTool(name, args) {
    const n = String(name || "").toLowerCase();
    if (n === "write" || n === "edit") return "edit";
    if (n.startsWith("browser_") || n === "browser") return "browser";
    if (n.startsWith("computer_")) return "desktop";
    if (n === "review") return "review";
    if (n === "bash" || n === "pyrun") {
      const parsed = parseBashSummary(args?.command || args?.code || "");
      return parsed.kind;
    }
    if (n === "read" || n === "grep" || n === "glob" || n === "list" || n === "walk" || n === "explore" || n === "ast_read" || n === "find_symbol" || n === "find_references") {
      return "explore";
    }
    if (n === "plan" || n === "todo" || n === "task" || n.includes("plan")) {
      return "plan";
    }
    return "tool";
  }

  function kindLabel(kind) {
    switch (kind) {
      case "browser": return t("المتصفح", "Browser");
      case "desktop": return t("واجهة سطح المكتب", "Desktop GUI");
      case "review": return t("مراجعة الكود", "Code Review");
      case "api": return "API";
      case "terminal": return t("تيرمنال", "Terminal");
      case "edit": return t("تعديل كود", "Code Edit");
      case "explore": return t("استكشاف", "Explore");
      case "plan": return t("خطة", "Plan");
      case "thought": return t("التفكير الداخلي", "Reasoning");
      default: return t("أداة", "Tool");
    }
  }

  function humanGenericTool(name, args) {
    const cleanName = String(name || "tool").replace(/_/g, " ");
    const a = args && typeof args === "object" ? args : {};
    if (name === "diagnostics") {
      const target = a.path ? String(a.path).replace(/\\/g, "/").split("/").slice(-2).join("/") : t("المشروع", "workspace");
      return {
        title: `${t("فحص ثابت", "Diagnostics")} · ${clipText(target, 48)}`,
        subtitle: t("فحص الصياغة والأنواع فقط", "Static syntax & type check"),
        iconKey: "diagnostics",
      };
    }
    if (name === "worktree") {
      const act = a.action ? String(a.action) : "list";
      const wt = a.name ? ` · ${a.name}` : "";
      return {
        title: `${t("صندوق معزول", "Worktree")} · ${act}${wt}`,
        subtitle: a.name ? `canagent/wt-${a.name}` : t("إدارة الفروع المعزولة", "Isolated git worktrees"),
        iconKey: "worktree",
      };
    }
    if (name === "run_tests") {
      const target = a.path ? String(a.path).replace(/\\/g, "/").split("/").slice(-2).join("/") : (a.full ? t("كل الاختبارات", "full suite") : t("المشروع", "suite"));
      return {
        title: `${t("تشغيل الاختبارات", "Run tests")} · ${clipText(target, 48)}`,
        subtitle: "run_tests",
        iconKey: "terminal",
      };
    }
    if (name === "review") {
      return {
        title: t("مراجعة مستقلة · Subagent Reviewer", "Subagent · Reviewer"),
        subtitle: clipText(String(a.focus || a.task || t("فحص التغييرات والاختبارات", "Impartial diff & test review")), 72),
        iconKey: "ok",
      };
    }
    if (name === "spawn_workers") {
      const list = Array.isArray(a.tasks) ? a.tasks : [];
      const names = list.map((x) => x && x.name).filter(Boolean).slice(0, 3).join(", ");
      return {
        title: `${t("وكلاء متوازون", "Parallel Workers")} (${list.length || "?"})`,
        subtitle: names || t("تشغيل مهام مستقلة في worktrees معزولة", "Concurrent isolated git worktrees"),
        iconKey: "worktree",
      };
    }
    if (Array.isArray(a.steps) && a.steps.length) {
      return {
        title: a.title ? String(a.title) : t("تحديث خطة التنفيذ", "Update execution plan"),
        subtitle: `${a.steps.length} ${t("خطوات", "steps")}`,
      };
    }
    const hint = a.title || a.task || a.name || a.path || a.file || a.url || a.query || a.action || a.summary || "";
    const keys = Object.keys(a).filter((k) => a[k] !== undefined && a[k] !== null && a[k] !== "");
    return {
      title: hint ? `${cleanName}: ${clipText(String(hint), 56)}` : cleanName,
      subtitle: keys.length ? keys.slice(0, 3).map((k) => `${k}=${clipText(String(typeof a[k] === "object" ? JSON.stringify(a[k]) : a[k]), 24)}`).join(" · ") : cleanName,
    };
  }

  function humanBrowserAction(name, args) {
    const clean = String(name || "").replace(/^browser_/, "");
    const target = args?.url || args?.selector || args?.text || "";
    const mapAr = {
      navigate: "فتح صفحة",
      open: "فتح المتصفح",
      snapshot: "التقاط بنية الصفحة",
      screenshot: "لقطة شاشة",
      scroll: "تمرير الصفحة",
      click: "نقر على عنصر",
      type: "كتابة نص",
      fill: "تعبئة حقل",
      wait: "انتظار التحميل",
      eval: "تنفيذ سكربت",
    };
    const mapEn = {
      navigate: "Navigate",
      open: "Open browser",
      snapshot: "Page snapshot",
      screenshot: "Screenshot",
      scroll: "Scroll page",
      click: "Click element",
      type: "Type text",
      fill: "Fill input",
      wait: "Wait",
      eval: "Evaluate script",
    };
    const verb = (lang() === "en" ? mapEn[clean] : mapAr[clean]) || clean || "browser";
    return target ? `${verb} · ${clipText(String(target), 42)}` : verb;
  }

  function humanExploreAction(name, args) {
    const target = String(args?.name || args?.path || args?.pattern || args?.task || args?.dir || ".");
    const shortTarget = target.replace(/\\/g, "/").split("/").slice(-2).join("/");
    const v = {
      read: t("قراءة", "Read"),
      ast_read: t("بنية", "AST"),
      find_symbol: t("تعريف رمز", "Symbol"),
      find_references: t("مراجع رمز", "Refs"),
      grep: t("بحث", "Grep"),
      glob: t("مطابقة", "Glob"),
      list: t("استعراض", "List"),
      walk: t("مسح", "Walk"),
      explore: t("استكشاف", "Explore"),
    }[name] || name;
    return `${v} ${shortTarget}`;
  }

  /* ═══════════════════════════════════════════════════════════════════════
     TurnDeck: holds ONE Phase / Cycle's sealed separate cards (zero leaks!)
     Long multi-round runs automatically split into clean numbered Phases
     (Phase 1, Phase 2, Phase 3...) so one project never jams into one giant card.
     ═══════════════════════════════════════════════════════════════════════ */
  let deckSeq = 0;
  let turnPhaseNum = 0;
  const MAX_TOOLS_PER_PHASE = 4;

  class TurnDeck {
    constructor(opts = {}) {
      this.id = "td_" + (++deckSeq);
      this.phaseNum = opts.phaseNum || (++turnPhaseNum);
      this.startedAt = Date.now();
      this.finishedAt = null;
      this.live = opts.live !== false;
      this.cards = [];          // array of structured card models
      this.cardByToolId = new Map();
      this.streamEditCards = new Map(); // key -> live streaming write/edit card (collapsed by default)
      this.thoughtCard = null;  // ONE sealed Reasoning card per phase
      this.pendingNarrative = ""; // quiet milestone text for Story mode
      this.liveStatus = "";       // live step status while next tool is streaming
      this.expanded = opts.expanded !== undefined ? opts.expanded : true;
      this.openCardIds = new Set();
      this.bentoIdx = 0;
      this.el = document.createElement("div");
      this.el.className = "ct-deck";
      this.el.dataset.deckId = this.id;
      this._timer = null;
      this._dirty = false;
      this._raf = 0;
      this._pointerHeld = false;
      this._deferredRender = false;
      this._seenIds = new Set(); // tracks cards already animated once (ZERO flicker)
      // CLICK-SAFE RENDER DEFERRAL: never wipe `this.el.innerHTML` between
      // pointerdown and click during high-frequency streaming, so clicks on any
      // Phase header or card ALWAYS land on the first try across all 4 styles.
      if (typeof window !== "undefined" && this.el && typeof this.el.addEventListener === "function") {
        this.el.addEventListener("pointerdown", () => {
          this._pointerHeld = true;
          let released = false;
          const release = () => {
            if (released) return;
            released = true;
            this._pointerHeld = false;
            window.removeEventListener("pointerup", release, true);
            window.removeEventListener("pointercancel", release, true);
            window.removeEventListener("blur", release);
            if (this._deferredRender) {
              this._deferredRender = false;
              setTimeout(() => { if (this.el.isConnected) this.scheduleRender(); }, 0);
            }
          };
          window.addEventListener("pointerup", release, true);
          window.addEventListener("pointercancel", release, true);
          window.addEventListener("blur", release);
          setTimeout(release, 1500); // hard safety cap so _pointerHeld can never stick
        }, true);
      }
    }

    get style() {
      return (root.S && root.S.timelineStyle) || "rail";
    }

    get elapsedMs() {
      return (this.finishedAt || Date.now()) - this.startedAt;
    }

    /** Hide synthetic `0.0s` durations on synchronously replayed historical
     *  sessions (restored from disk without per-phase timestamps). */
    elapsedText() {
      if (!this.live && this.elapsedMs < 100) return "";
      return formatSec(this.elapsedMs);
    }

    elapsedSpanHtml(prefix = "") {
      const txt = this.elapsedText();
      return txt ? `${prefix}<span class="ct-elapsed mono tabular" dir="ltr">${txt}</span>` : "";
    }

    startClock() {
      if (this._timer || !this.live) return;
      this._timer = setInterval(() => {
        if (!this.el.isConnected) { this.stopClock(); return; }
        const tEl = this.el.querySelector(".ct-elapsed");
        if (tEl) tEl.textContent = this.elapsedText();
        updateMissionStrip(this);
      }, 500);
    }

    stopClock() {
      if (this._timer) { clearInterval(this._timer); this._timer = null; }
    }

    noteMilestoneNarrative(text) {
      const clean = String(text || "").replace(/^(?:→|->|▸)\s*/, "").trim();
      if (!clean) return;
      this.pendingNarrative = clipText(clean.split("\n")[0], 130);
    }

    setLiveStatus(text) {
      const clean = String(text || "").replace(/^(?:→|->|▸)\s*/, "").replace(/\s+/g, " ").trim();
      if (!clean) return;
      const next = clipText(clean, 96);
      if (this.liveStatus === next) return;
      this.liveStatus = next;
      this.startClock();
      // ZERO-FLICKER IN-PLACE PATCH: if header already exists, update text node directly!
      if (!this._patchLiveHeaderInPlace()) this.scheduleRender();
    }

    clearLiveStatus() {
      if (!this.liveStatus) return;
      this.liveStatus = "";
      this.scheduleRender();
    }

    hasToolCards() {
      return this.cards.some((c) => c.kind !== "thought");
    }

    toolCardCount() {
      return this.cards.filter((c) => c.kind !== "thought").length;
    }

    /** In-place DOM patch for high-frequency streaming deltas (thinking / liveStatus)
     *  so cards NEVER unmount or flicker during 60fps token streaming. */
    _patchLiveHeaderInPlace() {
      const mText = this.el.querySelector(".ct-m-text, .ct-df-title, .ct-sf-title");
      if (!mText) return false;
      const { headline } = this.summaryMeta();
      if (mText.textContent !== headline) mText.textContent = headline;
      return true;
    }

    _patchThoughtCardInPlace() {
      if (!this.thoughtCard) return false;
      const cardEl = this.el.querySelector(`[data-card-id="${this.thoughtCard.id}"]`);
      if (!cardEl) return false;
      const sub = cardEl.querySelector(".ct-card-sub");
      if (sub) sub.textContent = this.thoughtCard.subtitle || "";
      if (cardEl.classList.contains("open")) {
        const body = cardEl.querySelector(".ct-card-body");
        if (body) {
          body.innerHTML = "";
          body.appendChild(this._buildCardDetail(this.thoughtCard));
        }
      }
      return true;
    }

    _patchStreamingEditCardInPlace(card) {
      if (!card) return false;
      const cardEl = this.el.querySelector(`[data-card-id="${card.id}"]`);
      if (!cardEl) return false;
      const addEl = cardEl.querySelector(".ct-b-diff-live .t-add");
      const remEl = cardEl.querySelector(".ct-b-diff-live .t-rem");
      if (addEl) addEl.textContent = `+${card.meta.added ?? 0}`;
      if (remEl) remEl.textContent = `-${card.meta.removed ?? 0}`;
      const titleEl = cardEl.querySelector(".ct-card-title, .ct-bc-title");
      if (titleEl && titleEl.textContent !== card.title) titleEl.textContent = card.title;
      const timeEl = cardEl.querySelector(".ct-time");
      if (timeEl && card.durationMs) timeEl.textContent = formatSec(card.durationMs);
      // Only touch the drawer DOM if the user manually clicked this card open
      if (cardEl.classList.contains("open")) {
        const body = cardEl.querySelector(".ct-card-body");
        if (body) {
          body.innerHTML = "";
          body.appendChild(this._buildCardDetail(card));
          const scroller = body.querySelector(".ct-stream-diff");
          if (scroller) scroller.scrollTop = scroller.scrollHeight;
        }
      } else if (this.style === "bento" && this.cards[this.bentoIdx] === card) {
        const spot = this.el.querySelector(".ct-spotlight");
        if (spot) {
          const oldDetail = spot.querySelector(".ct-detail-box");
          const nextDetail = this._buildCardDetail(card);
          if (oldDetail) spot.replaceChild(nextDetail, oldDetail);
          else spot.appendChild(nextDetail);
          const scroller = nextDetail.querySelector(".ct-stream-diff");
          if (scroller) scroller.scrollTop = scroller.scrollHeight;
        }
      }
      return true;
    }

    /** Receive a throttled live streaming diff preview for an in-flight `write`/`edit`
     *  tool_call. Cards ALWAYS start collapsed with a live `+N -M` badge beside the
     *  filename; the diff body renders ONLY when the user clicks to open it. */
    updateStreamingEdit(ev) {
      if (!ev || !ev.key || !ev.path) return;
      this.liveStatus = "";
      const p = String(ev.path).replace(/\\/g, "/").replace(/^\.\//, "");
      const base = p.split("/").pop() || p;
      const added = typeof ev.added === "number" ? ev.added : 0;
      const removed = typeof ev.removed === "number" ? ev.removed : 0;
      const bytes = typeof ev.bytes === "number" ? ev.bytes : 0;
      const rows = Array.isArray(ev.previewRows) ? ev.previewRows : [];
      const verb = ev.name === "write"
        ? (ev.append ? t("إلحاق ", "Appending ") : t("إنشاء ", "Creating "))
        : t("تعديل ", "Editing ");
      const existing = this.streamEditCards.get(ev.key);

      if (existing) {
        existing.title = verb + base;
        existing.meta.added = added;
        existing.meta.removed = removed;
        existing.meta.bytes = bytes;
        existing.meta.append = !!ev.append;
        existing.meta.previewRows = rows;
        existing.badge = `+${added} -${removed}`;
        existing.durationMs = Math.max(100, Date.now() - existing.startedAt);
        if (!this.expanded) return;
        if (!this._patchStreamingEditCardInPlace(existing)) this.scheduleRender();
        return;
      }

      const now = Date.now();
      const entry = {
        id: "__stream_" + ev.key,
        name: ev.name,
        args: { path: p },
        label: verb + base,
        status: "running",
        output: "",
        error: "",
        startedAt: now,
        durationMs: 0,
      };
      const card = {
        id: this.id + "_c_" + (this.cards.length + 1),
        toolId: null,
        kind: "edit",
        iconKey: null,
        title: verb + base,
        subtitle: p,
        badge: `+${added} -${removed}`,
        badgeTone: "ok",
        status: "running",
        startedAt: now,
        durationMs: 0,
        entries: [entry],
        meta: {
          path: p,
          added,
          removed,
          bytes,
          name: ev.name,
          append: !!ev.append,
          streaming: true,
          streamKey: ev.key,
          previewRows: rows,
          args: { path: p },
          serverMeta: null,
        },
        narrativeBefore: this.pendingNarrative || "",
      };
      this.pendingNarrative = "";
      const tIdx = this.thoughtCard ? this.cards.indexOf(this.thoughtCard) : -1;
      if (tIdx >= 0) this.cards.splice(tIdx, 0, card);
      else this.cards.push(card);

      this.streamEditCards.set(ev.key, card);
      this.bentoIdx = this.cards.indexOf(card);
      this.startClock();
      this.scheduleRender();
    }

    /** Record an internal diagnostic / failure-reflection note
     *  strictly into this phase's Reasoning card with dedup (NEVER leaks outside cards!). */
    recordDiagnostic(text) {
      const body = String(text || "").trim();
      if (!body) return;
      if (!this.thoughtCard) {
        this.thoughtCard = {
          id: this.id + "_thought",
          kind: "thought",
          title: t("التفكير الداخلي والتحليل", "Internal Reasoning & Analysis"),
          subtitle: "",
          status: "done",
          rounds: 1,
          startedAt: Date.now(),
          totalMs: 0,
          entries: [],
          activeText: "",
          narrativeBefore: "",
        };
        this.cards.push(this.thoughtCard);
      }
      const c = this.thoughtCard;
      const norm = body.replace(/\s+/g, " ").slice(0, 200);
      const last = c.entries[c.entries.length - 1];
      if (last && last.text.replace(/\s+/g, " ").slice(0, 200) === norm) return; // dedup repeated reflections
      c.entries.push({ round: Math.max(1, c.rounds || c.entries.length + 1), text: body, sec: 0, kind: "reflection" });
      c.status = "done";
      const n = c.entries.length;
      c.subtitle = t(`${n} ${n === 1 ? "جولة تحليل واستدلال" : "جولات تحليل واستدلال"} مدمجة`, `${n} reasoning / analysis note${n === 1 ? "" : "s"} sealed`);
      if (!this._patchThoughtCardInPlace()) this.scheduleRender();
    }

    /** Ensure or update the phase's single sealed Reasoning card. */
    startThought(roundId) {
      this.liveStatus = "";
      const existed = !!this.thoughtCard;
      if (!this.thoughtCard) {
        this.thoughtCard = {
          id: this.id + "_thought",
          kind: "thought",
          title: t("التفكير الداخلي للوكيل", "Internal Reasoning"),
          subtitle: t("جاري التفكير…", "Thinking…"),
          status: "running",
          rounds: 0,
          startedAt: Date.now(),
          totalMs: 0,
          entries: [], // { round, text, sec }
          activeText: "",
          narrativeBefore: "",
        };
        this.cards.push(this.thoughtCard);
      }
      const c = this.thoughtCard;
      c.status = "running";
      c.rounds += 1;
      c._roundStart = Date.now();
      c._roundId = roundId || ("r" + c.rounds);
      c.activeText = "";
      c.subtitle = t(`جولة ${c.rounds} · جاري الاستدلال…`, `Round ${c.rounds} · Reasoning…`);
      this.startClock();
      if (!existed || !this._patchThoughtCardInPlace()) this.scheduleRender();
    }

    appendThoughtDelta(text) {
      if (!this.thoughtCard) this.startThought();
      const c = this.thoughtCard;
      c.activeText = (c.activeText + String(text || "")).slice(-5000);
      const preview = clipText(c.activeText.replace(/\s+/g, " ").trim(), 70);
      if (preview) c.subtitle = preview;
      // ZERO-FLICKER: when the phase is collapsed, the reasoning card is not in
      // the DOM and the header does not show its subtitle — skip 60fps rebuilds!
      if (!this.expanded) return;
      // Patch ONLY the thought subtitle in place — never rebuild all cards!
      if (!this._patchThoughtCardInPlace()) this.scheduleRender();
    }

    finishThought(fullText) {
      if (!this.thoughtCard) {
        if (!fullText) return;
        this.startThought();
      }
      const c = this.thoughtCard;
      const body = String(fullText || c.activeText || "").trim();
      // Idempotent guard: if already stopped and no new body text arrived, skip
      if (c.status !== "running" && !body) return;
      if (c._roundStart) {
        const dt = Math.max(200, Date.now() - c._roundStart);
        c.totalMs += dt;
        c._roundStart = null;
        if (body) {
          const last = c.entries[c.entries.length - 1];
          if (!last || last.text !== body) {
            c.entries.push({ round: c.rounds || 1, text: body, sec: Math.max(1, Math.round(dt / 1000)) });
          }
        }
      } else if (body) {
        // Late full reasoning body arriving on assistant-round after stopThinking already froze status
        const last = c.entries[c.entries.length - 1];
        if (!last || last.text !== body) {
          if (last && last.round === (c.rounds || 1)) last.text = body;
          else c.entries.push({ round: c.rounds || 1, text: body, sec: 1 });
        }
      }
      c.activeText = "";
      c.status = "done";
      const n = Math.max(1, c.entries.length || c.rounds);
      c.subtitle = t(`${n} ${n === 1 ? "جولة استدلال" : "جولات استدلال"} مدمجة`, `${n} reasoning round${n === 1 ? "" : "s"} sealed`);
      this.scheduleRender();
    }

    /** Add a tool call as a clean, separate typed card (merging consecutive browser/explore calls). */
    addTool(id, name, args, opts = {}) {
      this.liveStatus = "";
      const kind = classifyTool(name, args);
      const safeArgs = args || {};
      const lastCard = this._lastNonThoughtCard();

      // Merge consecutive browser or explore calls into one clean dedicated card of that category
      if ((kind === "browser" || kind === "explore") && lastCard && lastCard.kind === kind && !this.pendingNarrative) {
        const entry = {
          id,
          name,
          args: safeArgs,
          label: kind === "browser" ? humanBrowserAction(name, safeArgs) : humanExploreAction(name, safeArgs),
          status: opts.restored ? "done" : "running",
          output: "",
          error: "",
          startedAt: Date.now(),
          durationMs: 0,
        };
        lastCard.entries.push(entry);
        lastCard.status = opts.restored ? (lastCard.status === "error" ? "error" : "done") : "running";
        lastCard.title = kind === "browser"
          ? t(`فحص وتفاعل مع المتصفح`, `Browser inspection & actions`)
          : t(`استكشاف وقراءة ملفات المشروع`, `Explore & read workspace files`);
        lastCard.subtitle = `${lastCard.entries.length} ${kind === "browser" ? t("عمليات متصفح", "browser actions") : t("عمليات فحص", "file checks")}`;
        this.cardByToolId.set(id, { card: lastCard, entry });
        this.bentoIdx = this.cards.indexOf(lastCard);
        this.startClock();
        this.scheduleRender();
        return lastCard;
      }

      // Adopt a matching live-streaming edit card in place (zero duplicate cards, preserves open/collapsed state)
      if (kind === "edit" && !opts.restored && this.streamEditCards.size > 0) {
        const normP = String(safeArgs.path || "").replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
        const normBase = normP.split("/").pop() || normP;
        let matchedKey = null;
        let matchedCard = null;
        for (const [k, sc] of this.streamEditCards.entries()) {
          if (sc.meta.name !== name) continue;
          const sp = String(sc.meta.path || "").toLowerCase();
          if (sp === normP || (normBase && sp.split("/").pop() === normBase)) {
            matchedKey = k;
            matchedCard = sc;
            break;
          }
        }
        if (matchedCard && matchedKey !== null) {
          this.streamEditCards.delete(matchedKey);
          const p = String(safeArgs.path || matchedCard.meta.path || "(unknown file)").replace(/\\/g, "/");
          const base = p.split("/").pop() || p;
          const added = name === "write"
            ? countLinesLocal(safeArgs.content)
            : Array.isArray(safeArgs.edits)
              ? safeArgs.edits.reduce((s, e) => s + countLinesLocal(e?.newString), 0)
              : countLinesLocal(safeArgs.newString);
          const removed = name === "edit"
            ? Array.isArray(safeArgs.edits)
              ? safeArgs.edits.reduce((s, e) => s + countLinesLocal(e?.oldString), 0)
              : countLinesLocal(safeArgs.oldString)
            : 0;
          matchedCard.toolId = id;
          matchedCard.title = (name === "write"
            ? (safeArgs.append ? t("إلحاق ", "Append ") : t("إنشاء ", "Create "))
            : t("تعديل ", "Edit ")) + base;
          matchedCard.subtitle = p;
          matchedCard.meta.path = p;
          matchedCard.meta.added = added;
          matchedCard.meta.removed = removed;
          matchedCard.meta.args = safeArgs;
          matchedCard.badge = `+${added} -${removed}`;
          const entry = matchedCard.entries[0] || {
            id, name, args: safeArgs, label: matchedCard.title, status: "running",
            output: "", error: "", startedAt: matchedCard.startedAt, durationMs: 0,
          };
          entry.id = id;
          entry.name = name;
          entry.args = safeArgs;
          entry.label = matchedCard.title;
          entry.status = "running";
          matchedCard.entries = [entry];
          this.cardByToolId.set(id, { card: matchedCard, entry });
          this.bentoIdx = this.cards.indexOf(matchedCard);
          this.startClock();
          this.scheduleRender();
          return matchedCard;
        }
      }

      // Build a brand-new separate card
      let title = "", subtitle = "", badge = "", meta = {}, iconKey = null;
      if (kind === "edit") {
        const p = String(safeArgs.path || "(unknown file)").replace(/\\/g, "/");
        const base = p.split("/").pop() || p;
        const added = name === "write"
          ? countLinesLocal(safeArgs.content)
          : Array.isArray(safeArgs.edits)
            ? safeArgs.edits.reduce((s, e) => s + countLinesLocal(e?.newString), 0)
            : countLinesLocal(safeArgs.newString);
        const removed = name === "edit"
          ? Array.isArray(safeArgs.edits)
            ? safeArgs.edits.reduce((s, e) => s + countLinesLocal(e?.oldString), 0)
            : countLinesLocal(safeArgs.oldString)
          : 0;
        title = (name === "write"
          ? (safeArgs.append ? t("إلحاق ", "Append ") : t("إنشاء ", "Create "))
          : t("تعديل ", "Edit ")) + base;
        subtitle = p;
        badge = `+${added} -${removed}`;
        meta = { path: p, added, removed, name, args: safeArgs, serverMeta: null };
      } else if (kind === "api" || kind === "terminal") {
        const parsed = parseBashSummary(safeArgs.command || safeArgs.code || "");
        title = parsed.title;
        subtitle = parsed.subtitle;
        meta = { command: String(safeArgs.command || safeArgs.code || ""), output: "", httpStatus: null, exitOk: null };
      } else if (kind === "browser") {
        title = humanBrowserAction(name, safeArgs);
        subtitle = t("1 عملية متصفح", "1 browser action");
      } else if (kind === "explore") {
        title = humanExploreAction(name, safeArgs);
        subtitle = t("1 عملية فحص", "1 file check");
        if (name === "find_symbol" || name === "ast_read") iconKey = "symbol";
        else if (name === "find_references") iconKey = "refs";
      } else {
        const g = humanGenericTool(name, safeArgs);
        title = g.title;
        subtitle = g.subtitle;
        iconKey = g.iconKey || null;
        meta = { toolName: name, args: safeArgs, output: "" };
      }

      const entry = {
        id,
        name,
        args: safeArgs,
        label: kind === "browser" ? humanBrowserAction(name, safeArgs) : kind === "explore" ? humanExploreAction(name, safeArgs) : title,
        status: opts.restored ? "done" : "running",
        output: "",
        error: "",
        startedAt: Date.now(),
        durationMs: 0,
      };

      const card = {
        id: this.id + "_c_" + (this.cards.length + 1),
        toolId: id,
        kind,
        iconKey,
        title,
        subtitle,
        badge,
        badgeTone: kind === "edit" ? "ok" : "dim",
        status: opts.restored ? "done" : "running",
        startedAt: Date.now(),
        durationMs: 0,
        entries: [entry],
        meta,
        narrativeBefore: this.pendingNarrative || "",
      };
      this.pendingNarrative = "";

      // Insert before thoughtCard so Reasoning always stays neatly at the bottom of the cards list
      const tIdx = this.thoughtCard ? this.cards.indexOf(this.thoughtCard) : -1;
      if (tIdx >= 0) this.cards.splice(tIdx, 0, card);
      else this.cards.push(card);

      this.cardByToolId.set(id, { card, entry });
      this.bentoIdx = this.cards.indexOf(card);
      this.startClock();
      this.scheduleRender();
      return card;
    }

    finishTool(id, meta, stateOverride, rawContent) {
      const ref = this.cardByToolId.get(id);
      if (!ref) return;
      const { card, entry } = ref;
      entry.durationMs = Math.max(100, Date.now() - entry.startedAt);
      const out = (meta && typeof meta.outputPreview === "string") ? meta.outputPreview : String(rawContent || "");
      if (out) entry.output = out;

      let failed = stateOverride === "fail";
      if (!failed && out && (/exit code:\s*(?:-[1-9]\d*|[1-9]\d*)\b/i.test(out) || /\(FAILED\)/i.test(out))) failed = true;
      entry.status = stateOverride === "held" ? "warn" : failed ? "error" : "done";

      if (card.kind === "edit") {
        if (card.meta) {
          card.meta.streaming = false;
          if (card.meta.streamKey) this.streamEditCards.delete(card.meta.streamKey);
        }
        if (meta) {
          card.meta.serverMeta = meta;
          if (typeof meta.add === "number" || typeof meta.del === "number") {
            card.meta.added = meta.add ?? card.meta.added;
            card.meta.removed = meta.del ?? card.meta.removed;
            card.badge = `+${card.meta.added} -${card.meta.removed}`;
          }
        }
      }

      if (card.kind === "api" || card.kind === "terminal") {
        card.meta.output = out;
        const code = extractHttpStatus(out);
        if (code) {
          card.meta.httpStatus = code;
          card.badge = code >= 200 && code < 300 ? `${code} OK` : String(code);
          card.badgeTone = code >= 200 && code < 300 ? "ok" : code >= 300 && code < 400 ? "warn" : "err";
        } else {
          card.badge = failed ? t("فشل", "Failed") : "exit 0";
          card.badgeTone = failed ? "err" : "ok";
        }
      } else if (card.kind === "browser" || card.kind === "explore") {
        const anyErr = card.entries.some((e) => e.status === "error");
        card.badge = anyErr ? t("تنبيه", "Warn") : `${card.entries.length} ✓`;
        card.badgeTone = anyErr ? "warn" : "ok";
      } else if (card.kind === "plan" || card.kind === "tool" || card.kind === "desktop" || card.kind === "review") {
        card.meta.output = out;
        card.badge = failed ? t("فشل", "Failed") : t("تم", "Done");
        card.badgeTone = failed ? "err" : "ok";
      }

      const anyRunning = card.entries.some((e) => e.status === "running");
      const anyErr = card.entries.some((e) => e.status === "error");
      const anyWarn = card.entries.some((e) => e.status === "warn");
      card.status = anyRunning ? "running" : anyErr ? "error" : anyWarn ? "warn" : "done";
      card.durationMs = card.entries.reduce((sum, e) => sum + (e.durationMs || 0), 0);
      this.scheduleRender();
    }

    errorTool(id, errorMsg) {
      const ref = this.cardByToolId.get(id);
      if (!ref) {
        // If a streaming write/edit failed before tool-start (e.g. truncated by maxTokens),
        // transition the latest unmatched streaming card cleanly to error state.
        if (this.streamEditCards.size > 0) {
          let lastKey = null;
          let lastCard = null;
          for (const [k, sc] of this.streamEditCards.entries()) { lastKey = k; lastCard = sc; }
          if (lastCard && lastKey !== null) {
            this.streamEditCards.delete(lastKey);
            lastCard.meta.streaming = false;
            lastCard.status = "error";
            lastCard.badge = t("خطأ", "Error");
            lastCard.badgeTone = "err";
            lastCard.durationMs = Math.max(100, Date.now() - lastCard.startedAt);
            if (lastCard.entries[0]) {
              lastCard.entries[0].status = "error";
              lastCard.entries[0].error = String(errorMsg || "error");
            }
            this.scheduleRender();
          }
        }
        return;
      }
      const { card, entry } = ref;
      if (card.meta) {
        card.meta.streaming = false;
        if (card.meta.streamKey) this.streamEditCards.delete(card.meta.streamKey);
      }
      entry.status = "error";
      entry.error = String(errorMsg || "error");
      entry.durationMs = Math.max(100, Date.now() - entry.startedAt);
      const anyRunning = card.entries.some((e) => e.status === "running");
      card.status = anyRunning ? "running" : "error";
      if (!anyRunning) {
        card.badge = t("خطأ", "Error");
        card.badgeTone = "err";
      }
      card.durationMs = card.entries.reduce((sum, e) => sum + (e.durationMs || 0), 0);
      this.scheduleRender();
    }

    /** Defensive sweep at `round-start`: every tool from the prior round has
     *  already settled server-side, so clear any orphaned `running` entry so a
     *  dropped event can never leave a stale `live` badge or freeze phase rotation. */
    settleStaleRunning() {
      let dirty = false;
      this.streamEditCards.clear();
      for (const c of this.cards) {
        if (c.kind === "thought") continue;
        if (c.meta && c.meta.streaming) {
          c.meta.streaming = false;
          dirty = true;
        }
        let cardHadStale = false;
        if (Array.isArray(c.entries)) {
          for (const e of c.entries) {
            if (e.status === "running") {
              e.status = "done";
              cardHadStale = true;
            }
          }
        }
        if (c.status === "running" || cardHadStale) {
          const anyErr = Array.isArray(c.entries) && c.entries.some((e) => e.status === "error");
          const anyWarn = Array.isArray(c.entries) && c.entries.some((e) => e.status === "warn");
          c.status = anyErr ? "error" : anyWarn ? "warn" : "done";
          if (c.kind === "explore" || c.kind === "browser") {
            c.badge = anyErr ? t("تنبيه", "Warn") : `${c.entries.length} ✓`;
            c.badgeTone = anyErr ? "warn" : "ok";
          } else if (!c.badge) {
            c.badge = anyErr ? t("خطأ", "Error") : t("تم", "Done");
            c.badgeTone = anyErr ? "err" : "ok";
          }
          dirty = true;
        }
      }
      if (dirty) this.scheduleRender();
    }

    finalize(opts = {}) {
      this.live = false;
      this.liveStatus = "";
      this.finishedAt = Date.now();
      this.stopClock();
      this.streamEditCards.clear();
      for (const c of this.cards) {
        if (c.meta && c.meta.streaming) c.meta.streaming = false;
        if (c.status === "running") c.status = "done";
        if (Array.isArray(c.entries)) {
          for (const e of c.entries) if (e.status === "running") e.status = "done";
        }
      }
      const autoCollapse = root.S ? root.S.timelineAutoCollapse !== false : true;
      if (opts.forceCollapse || autoCollapse) {
        this.expanded = false;
      }
      this.renderNow();
      updateMissionStrip(this);
    }

    _lastNonThoughtCard() {
      for (let i = this.cards.length - 1; i >= 0; i--) {
        if (this.cards[i].kind !== "thought") return this.cards[i];
      }
      return null;
    }

    summaryMeta() {
      const toolCards = this.cards.filter((c) => c.kind !== "thought");
      const count = this.cards.length;
      const runningTool = toolCards.find((c) => c.status === "running");
      const runningThought = this.thoughtCard && this.thoughtCard.status === "running" ? this.thoughtCard : null;
      const anyErr = this.cards.some((c) => c.status === "error");
      const status = (runningTool || runningThought || this.liveStatus) ? "running" : anyErr ? "error" : "done";

      const phasePrefix = t(`المرحلة ${this.phaseNum}`, `Phase ${this.phaseNum}`);
      let headline;
      if (this.liveStatus) {
        headline = `${phasePrefix} · ${this.liveStatus}`;
      } else if (runningTool) {
        headline = `${phasePrefix} · ${runningTool.title}`;
      } else if (toolCards.length === 1) {
        headline = `${phasePrefix} · ${toolCards[0].title}`;
      } else if (toolCards.length > 1) {
        const edits = toolCards.filter((c) => c.kind === "edit").map((c) => c.title.replace(/^(?:تعديل |إنشاء |إلحاق |Edit |Editing |Create |Creating |Append |Appending )/, ""));
        const uniqEdits = [...new Set(edits)];
        const hasTests = toolCards.some((c) => c.kind === "terminal" || c.kind === "api");
        if (uniqEdits.length && hasTests) {
          headline = `${phasePrefix} · ${uniqEdits.slice(0, 2).join(", ")} ${t("واختبار", "& test")}`;
        } else if (uniqEdits.length) {
          headline = `${phasePrefix} · ${t("تطوير ", "Build ")}${uniqEdits.slice(0, 2).join(", ")}`;
        } else {
          const kinds = [...new Set(toolCards.map((c) => kindLabel(c.kind)))];
          const errCount = toolCards.filter((c) => c.status === "error").length;
          const errSuffix = errCount > 0 ? ` (${errCount} ${t("فشل", "failed")})` : "";
          headline = `${phasePrefix} · ${kinds.slice(0, 3).join(" · ")}${errSuffix}`;
        }
      } else if (runningThought) {
        headline = `${phasePrefix} · ${t("جاري التحليل والتخطيط…", "Analyzing & planning…")}`;
      } else {
        headline = `${phasePrefix} · ${t("التحليل والاستدلال", "Analysis & Reasoning")}`;
      }
      return { count, status, headline, runningCard: runningTool || runningThought };
    }

    scheduleRender() {
      if (this._dirty) return;
      this._dirty = true;
      this._raf = requestAnimationFrame(() => {
        this._dirty = false;
        if (this._pointerHeld) {
          this._deferredRender = true;
          return;
        }
        this.renderNow();
        updateMissionStrip(this);
        if (typeof root.scrollBottom === "function") root.scrollBottom();
      });
    }

    renderNow() {
      const style = this.style;
      this.el.dataset.style = style;
      if (!this.cards.length && !this.liveStatus) {
        this.el.innerHTML = "";
        return;
      }
      if (style === "stack") this._renderStack();
      else if (style === "bento") this._renderBento();
      else if (style === "story") this._renderStory();
      else this._renderRail();
    }

    _renderBadgeHtml(c, fallbackText = "", compactRunning = false) {
      if (c.status === "running") {
        if (c.kind === "edit" && c.meta?.streaming) {
          const added = typeof c.meta.added === "number" ? c.meta.added : 0;
          const removed = typeof c.meta.removed === "number" ? c.meta.removed : 0;
          return `<span class="ct-badge ct-b-diff ct-b-diff-live" dir="ltr"><span class="ct-live-dot"></span><span class="t-add">+${added}</span><span class="t-rem">-${removed}</span></span>`;
        }
        return compactRunning
          ? `<span class="ct-badge ct-b-run" dir="ltr">${escHtml(t("جاري…", "live"))}</span>`
          : `<span class="ct-badge ct-b-run">${SVG_ICONS.spin}<span>${escHtml(t("جاري…", "live"))}</span></span>`;
      }
      if (c.kind === "edit" && c.status !== "error") {
        let added = typeof c.meta?.added === "number" ? c.meta.added : null;
        let removed = typeof c.meta?.removed === "number" ? c.meta.removed : null;
        if (added === null || removed === null) {
          const m = /^\+(\d+)\s+[-−](\d+)$/.exec(String(c.badge || "").trim());
          if (m) { added = Number(m[1]); removed = Number(m[2]); }
        }
        if (added !== null && removed !== null) {
          return `<span class="ct-badge ct-b-diff" dir="ltr"><span class="t-add">+${added}</span><span class="t-rem">-${removed}</span></span>`;
        }
      }
      const txt = c.badge || fallbackText;
      return txt ? `<span class="ct-badge ct-b-${c.badgeTone || "dim"}" dir="ltr">${escHtml(txt)}</span>` : "";
    }

    _buildCardNode(c) {
      const isOpen = this.openCardIds.has(c.id);
      const isNew = !this._seenIds.has(c.id);
      if (isNew) this._seenIds.add(c.id);
      const wrap = document.createElement("div");
      wrap.className = `ct-card ct-kind-${c.kind}${isNew ? " ct-born" : ""}${c.status === "running" ? " is-running" : ""}${isOpen ? " open" : ""}`;
      wrap.dataset.cardId = c.id;

      const iconSvg = SVG_ICONS[c.iconKey || c.kind] || SVG_ICONS.terminal;
      const badgeHtml = this._renderBadgeHtml(c);

      const durText = c.kind === "thought"
        ? (c.totalMs ? formatSec(c.totalMs) : "")
        : (c.durationMs ? formatSec(c.durationMs) : "");

      wrap.innerHTML =
        (c.status === "running" ? `<div class="ct-sweep"></div>` : "") +
        `<button type="button" class="ct-card-head">` +
          `<span class="ct-card-ico">${iconSvg}</span>` +
          `<span class="ct-card-main">` +
            `<span class="ct-card-top">` +
              `<span class="ct-card-title">${escHtml(c.title)}</span>` +
              `<span class="ct-kind-tag">${escHtml(kindLabel(c.kind))}</span>` +
            `</span>` +
            (c.subtitle ? `<span class="ct-card-sub mono" dir="ltr">${escHtml(c.subtitle)}</span>` : "") +
          `</span>` +
          `<span class="ct-card-right">` +
            badgeHtml +
            (durText ? `<span class="ct-time mono tabular" dir="ltr">${escHtml(durText)}</span>` : "") +
            SVG_ICONS.chev +
          `</span>` +
        `</button>` +
        `<div class="ct-card-body"></div>`;

      const headBtn = wrap.querySelector(".ct-card-head");
      const bodyEl = wrap.querySelector(".ct-card-body");

      const populateBody = () => {
        if (bodyEl.dataset.built === "1" && c.status !== "running") return;
        bodyEl.innerHTML = "";
        bodyEl.appendChild(this._buildCardDetail(c));
        bodyEl.dataset.built = "1";
      };
      if (isOpen) populateBody();

      headBtn.addEventListener("click", () => {
        if (this.openCardIds.has(c.id)) {
          this.openCardIds.delete(c.id);
          wrap.classList.remove("open");
        } else {
          this.openCardIds.add(c.id);
          populateBody();
          wrap.classList.add("open");
        }
      });

      return wrap;
    }

    _buildCardDetail(c) {
      const box = document.createElement("div");
      box.className = "ct-detail-box";

      if (c.kind === "edit") {
        if (c.meta?.streaming && !c.meta?.serverMeta) {
          const rows = Array.isArray(c.meta.previewRows) ? c.meta.previewRows : [];
          const pre = document.createElement("div");
          pre.className = "ct-stream-diff mono";
          pre.setAttribute("dir", "ltr");
          if (!rows.length) {
            pre.innerHTML = `<div class="ct-sd-empty">${escHtml(t("جارٍ استقبال التغييرات…", "Streaming changes…"))}</div>`;
          } else {
            pre.innerHTML = rows.map((r, idx) => {
              const isLast = idx === rows.length - 1;
              if (r.k === "sep") return `<div class="ct-sd-line ct-sd-sep">${escHtml(r.t)}</div>`;
              const cls = r.k === "add" ? "ct-sd-add" : "ct-sd-del";
              const sym = r.k === "add" ? "+" : "-";
              return `<div class="ct-sd-line ${cls}"><span class="ct-sd-sym">${sym}</span><span>${escHtml(r.t)}${isLast ? '<span class="ct-sd-caret"></span>' : ""}</span></div>`;
            }).join("");
          }
          box.appendChild(pre);
          return box;
        }
        if (typeof root.buildDiffDetail === "function") {
          const diffEl = root.buildDiffDetail(
            c.meta.name,
            c.meta.args || {},
            c.meta.serverMeta || null,
            c.meta.path
          );
          diffEl.classList.add("ct-inline-diff");
          box.appendChild(diffEl);
          return box;
        }
      }

      if (c.kind === "thought") {
        const list = document.createElement("div");
        list.className = "ct-thought-list";
        const entries = c.entries.length ? c.entries : (c.activeText ? [{ round: c.rounds || 1, text: c.activeText, sec: 0 }] : []);
        if (!entries.length) {
          const empty = document.createElement("div");
          empty.className = "ct-empty";
          empty.textContent = t("لا يوجد نص تفكير إضافي.", "No detailed reasoning text captured.");
          list.appendChild(empty);
        } else {
          for (const e of entries) {
            const row = document.createElement("div");
            row.className = "ct-thought-round";
            row.innerHTML =
              `<div class="ct-tr-meta">${escHtml(t("جولة " + e.round, "Round " + e.round))}${e.sec ? ` · ${e.sec}s` : ""}</div>` +
              `<div class="ct-tr-text">${escHtml(e.text)}</div>`;
            list.appendChild(row);
          }
        }
        box.appendChild(list);
        return box;
      }

      if (c.kind === "api" || c.kind === "terminal") {
        const cmd = maskSecrets(c.meta.command || "");
        const out = maskSecrets(c.meta.output || c.entries.map((e) => e.error || e.output).filter(Boolean).join("\n"));
        const pre = document.createElement("div");
        pre.className = "ct-term-box";
        pre.innerHTML =
          `<div class="ct-term-cmd mono" dir="ltr">$ ${escHtml(cmd)}</div>` +
          (out ? `<pre class="ct-term-out mono" dir="ltr">${escHtml(out)}</pre>` : `<div class="ct-empty">${escHtml(c.status === "running" ? t("جاري التنفيذ…", "Running…") : t("لا توجد مخرجات إضافية", "No additional output"))}</div>`);
        box.appendChild(pre);
        return box;
      }

      if (c.kind === "plan" || c.kind === "tool" || c.kind === "desktop" || c.kind === "review") {
        const a = c.meta && c.meta.args ? c.meta.args : {};
        const out = maskSecrets(c.meta?.output || c.entries.map((e) => e.error || e.output).filter(Boolean).join("\n"));
        const pre = document.createElement("div");
        pre.className = "ct-term-box";
        if (Array.isArray(a.steps) && a.steps.length) {
          const stepsText = a.steps.map((s, idx) => {
            if (typeof s === "string") return `${idx + 1}. ${s}`;
            const st = s.status === "done" || s.done ? "[✓]" : s.status === "in_progress" ? "[…]" : "[ ]";
            return `${st} ${s.title || s.text || s.step || JSON.stringify(s)}`;
          }).join("\n");
          pre.innerHTML = `<pre class="ct-term-out mono" dir="auto">${escHtml(stepsText)}</pre>`;
        } else {
          let argStr = "";
          try { argStr = Object.keys(a).length ? maskSecrets(JSON.stringify(a, null, 2)) : ""; } catch { argStr = ""; }
          pre.innerHTML =
            (argStr ? `<pre class="ct-term-out mono" dir="ltr">${escHtml(argStr)}</pre>` : "") +
            (out ? `<pre class="ct-term-out mono" dir="ltr">${escHtml(out)}</pre>` : (!argStr ? `<div class="ct-empty">${escHtml(c.meta?.toolName || c.title)}</div>` : ""));
        }
        box.appendChild(pre);
        return box;
      }

      // Browser or Explore grouped list
      const ul = document.createElement("div");
      ul.className = "ct-entry-list";
      for (const e of c.entries) {
        const row = document.createElement("div");
        row.className = "ct-entry-row";
        const stCls = e.status === "error" ? "err" : e.status === "running" ? "run" : "ok";
        row.innerHTML =
          `<span class="ct-dot ct-dot-${stCls}"></span>` +
          `<span class="ct-entry-lbl">${escHtml(e.label)}</span>` +
          (e.durationMs ? `<span class="ct-entry-time mono tabular" dir="ltr">${formatSec(e.durationMs)}</span>` : "");
        ul.appendChild(row);
        if (e.error) {
          const errDiv = document.createElement("div");
          errDiv.className = "ct-entry-err mono";
          errDiv.dir = "ltr";
          errDiv.textContent = maskSecrets(e.error);
          ul.appendChild(errDiv);
        }
      }
      box.appendChild(ul);
      return box;
    }

    /* ── STYLE 1: DETACHED RAIL (Master Pill + Separate Cards on 1px Vertical Rail) ── */
    _renderRail() {
      const { count, status, headline } = this.summaryMeta();
      const isRun = status === "running";
      const icon = isRun ? SVG_ICONS.spin : SVG_ICONS.phase;
      this.el.innerHTML = "";

      const master = document.createElement("button");
      master.type = "button";
      master.className = `ct-master-pill ${isRun ? "ct-st-running" : "ct-st-idle"}${this.expanded ? " open" : ""}`;
      master.innerHTML =
        `<span class="ct-m-ico">${icon}</span>` +
        `<span class="ct-m-text">${escHtml(headline)}</span>` +
        `<span class="ct-m-meta">` +
          `<span class="ct-m-cnt mono tabular" dir="ltr">${count}</span>` +
          this.elapsedSpanHtml() +
          `<span class="ct-m-act">${escHtml(this.expanded ? t("إخفاء", "Hide") : t("عرض", "Show"))}</span>` +
          SVG_ICONS.chev +
        `</span>`;
      master.addEventListener("click", () => {
        this.expanded = !this.expanded;
        this.renderNow();
      });
      this.el.appendChild(master);

      if (this.expanded) {
        const rail = document.createElement("div");
        rail.className = "ct-rail-list";
        for (const c of this.cards) rail.appendChild(this._buildCardNode(c));
        this.el.appendChild(rail);
      }
    }

    /* ── STYLE 2: STACKED WALLET DECK (Peeking Stacked Cards → Fans Out) ── */
    _renderStack() {
      const { count, status, headline } = this.summaryMeta();
      const isRun = status === "running";
      const icon = isRun ? SVG_ICONS.spin : SVG_ICONS.phase;
      this.el.innerHTML = "";

      if (!this.expanded) {
        const wrap = document.createElement("div");
        wrap.className = "ct-deck-wrap";
        const kindsLine = [...new Set(this.cards.map((c) => kindLabel(c.kind)))].join(" · ");
        wrap.innerHTML =
          (count >= 3 ? `<div class="ct-deck-peek ct-deck-peek-2"></div>` : "") +
          (count >= 2 ? `<div class="ct-deck-peek ct-deck-peek-1"></div>` : "") +
          `<button type="button" class="ct-deck-front ${isRun ? "ct-st-running" : "ct-st-idle"}">` +
            (status === "running" ? `<div class="ct-sweep"></div>` : "") +
            `<span class="ct-df-ico">${icon}</span>` +
            `<span class="ct-df-main">` +
              `<span class="ct-df-title">${escHtml(headline)}</span>` +
              `<span class="ct-df-sub">${escHtml(kindsLine)} · ${escHtml(t("اضغط لفرد البطاقات", "Click to fan out cards"))}</span>` +
            `</span>` +
            `<span class="ct-df-right">` +
              `<span class="ct-df-count mono tabular" dir="ltr">${count} ${count === 1 ? "card" : "cards"}</span>` +
              this.elapsedSpanHtml() +
              SVG_ICONS.chev +
            `</span>` +
          `</button>`;
        wrap.querySelector(".ct-deck-front").addEventListener("click", () => {
          this.expanded = true;
          this.renderNow();
        });
        this.el.appendChild(wrap);
      } else {
        const bar = document.createElement("div");
        bar.className = "ct-stack-head";
        bar.innerHTML =
          `<span class="ct-sh-label">${escHtml(t(`${count} بطاقات مستقلة`, `${count} separate cards`))}${this.elapsedSpanHtml(" · ")}</span>` +
          `<button type="button" class="ct-fold-btn">${escHtml(t("تكديس البطاقات", "Stack cards"))} ▴</button>`;
        bar.querySelector(".ct-fold-btn").addEventListener("click", () => {
          this.expanded = false;
          this.renderNow();
        });
        this.el.appendChild(bar);

        const list = document.createElement("div");
        list.className = "ct-stack-list";
        for (const c of this.cards) list.appendChild(this._buildCardNode(c));
        this.el.appendChild(list);
      }
    }

    /* ── STYLE 3: BENTO SPOTLIGHT (Horizontal Separate Cards + Shared Detail Drawer) ── */
    _renderBento() {
      const { count, status, headline } = this.summaryMeta();
      const isRun = status === "running";
      const icon = isRun ? SVG_ICONS.spin : SVG_ICONS.phase;
      this.el.innerHTML = "";

      const top = document.createElement("div");
      top.className = "ct-bento-top";
      top.innerHTML =
        `<button type="button" class="ct-bento-toggle ${isRun ? "ct-st-running" : "ct-st-idle"}${this.expanded ? " open" : ""}">` +
          `<span class="ct-m-ico">${icon}</span>` +
          `<span class="ct-m-text">${escHtml(headline)}</span>` +
          `<span class="ct-m-meta">` +
            `<span class="ct-m-cnt mono tabular" dir="ltr">${count}</span>` +
            this.elapsedSpanHtml() +
            `<span class="ct-m-act">${escHtml(this.expanded ? t("إخفاء", "Hide") : t("عرض", "Show"))}</span>` +
            SVG_ICONS.chev +
          `</span>` +
        `</button>`;
      top.querySelector(".ct-bento-toggle").addEventListener("click", () => {
        this.expanded = !this.expanded;
        this.renderNow();
      });
      this.el.appendChild(top);

      if (!this.expanded) return;

      if (this.bentoIdx >= this.cards.length) this.bentoIdx = Math.max(0, this.cards.length - 1);
      const grid = document.createElement("div");
      grid.className = "ct-bento-grid";

      this.cards.forEach((c, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `ct-bento-card${idx === this.bentoIdx ? " selected" : ""}${c.status === "running" ? " is-running" : ""}`;
        btn.dataset.cardId = c.id;
        btn.title = c.title || "";
        const cardDurMs = c.durationMs || c.totalMs || 0;
        const badgeHtml = this._renderBadgeHtml(c, (!this.live && cardDurMs < 100) ? "" : formatSec(cardDurMs), true);
        btn.innerHTML =
          (c.status === "running" ? `<div class="ct-sweep"></div>` : "") +
          `<div class="ct-bc-top">` +
            `<span class="ct-bc-ico">${SVG_ICONS[c.iconKey || c.kind] || SVG_ICONS.terminal}</span>` +
            badgeHtml +
          `</div>` +
          `<div class="ct-bc-kind">${escHtml(kindLabel(c.kind))}</div>` +
          `<div class="ct-bc-title">${escHtml(c.title)}</div>`;
        btn.addEventListener("click", () => {
          this.bentoIdx = idx;
          this.renderNow();
        });
        grid.appendChild(btn);
      });
      this.el.appendChild(grid);

      const focused = this.cards[this.bentoIdx];
      if (focused) {
        const spot = document.createElement("div");
        spot.className = "ct-spotlight";
        spot.innerHTML =
          `<div class="ct-spot-head">` +
            `<span class="ct-bc-ico">${SVG_ICONS[focused.iconKey || focused.kind] || SVG_ICONS.terminal}</span>` +
            `<span class="ct-spot-title">${escHtml(focused.title)}</span>` +
            (focused.subtitle ? `<span class="ct-spot-sub mono" dir="ltr">${escHtml(focused.subtitle)}</span>` : "") +
          `</div>`;
        spot.appendChild(this._buildCardDetail(focused));
        this.el.appendChild(spot);
      }
    }

    /* ── STYLE 4: MILESTONE STORY (Independent Cards + Whisper Narrative + Collapse All) ── */
    _renderStory() {
      const { count, status, headline } = this.summaryMeta();
      const isRun = status === "running";
      const icon = isRun ? SVG_ICONS.spin : SVG_ICONS.phase;
      this.el.innerHTML = "";

      if (!this.expanded) {
        const bar = document.createElement("button");
        bar.type = "button";
        bar.className = `ct-story-folded ${isRun ? "ct-st-running" : "ct-st-idle"}`;
        bar.innerHTML =
          `<span class="ct-m-ico">${icon}</span>` +
          `<span class="ct-sf-title">${escHtml(headline)}</span>` +
          this.elapsedSpanHtml() +
          SVG_ICONS.chev;
        bar.addEventListener("click", () => {
          this.expanded = true;
          this.renderNow();
        });
        this.el.appendChild(bar);
        return;
      }

      const head = document.createElement("div");
      head.className = "ct-story-head";
      head.innerHTML =
        `<span class="ct-sh-label">${escHtml(t(`${count} مراحل تنفيذ`, `${count} execution steps`))}${this.elapsedSpanHtml(" · ")}</span>` +
        `<button type="button" class="ct-fold-btn">${escHtml(t("طي كل البطاقات", "Collapse all"))} ▴</button>`;
      head.querySelector(".ct-fold-btn").addEventListener("click", () => {
        this.expanded = false;
        this.renderNow();
      });
      this.el.appendChild(head);

      const flow = document.createElement("div");
      flow.className = "ct-story-flow";
      for (const c of this.cards) {
        if (c.narrativeBefore) {
          const p = document.createElement("div");
          p.className = "ct-story-note";
          p.textContent = c.narrativeBefore;
          flow.appendChild(p);
        }
        flow.appendChild(this._buildCardNode(c));
      }
      this.el.appendChild(flow);
    }
  }

  function countLinesLocal(v) {
    const s = String(v ?? "");
    return s === "" ? 0 : s.split("\n").length;
  }

  /* ── Mission Control Phase Strip (intentionally hidden for a clean header) ── */
  function updateMissionStrip() {
    const strip = document.getElementById("mission-strip");
    if (strip) strip.classList.add("hidden");
  }

  /* ── Global Controller Registry ── */
  const allDecks = [];
  let activeDeck = null;

  const CanTimeline = {
    SVG_ICONS,
    maskSecrets,

    reset() {
      for (const d of allDecks) d.stopClock();
      allDecks.length = 0;
      activeDeck = null;
      turnPhaseNum = 0;
      const strip = document.getElementById("mission-strip");
      if (strip) strip.classList.add("hidden");
    },

    resetTurnPhase() {
      turnPhaseNum = 0;
    },

    /** Rotate to a fresh numbered Phase Deck when the current phase completes a
     *  natural cycle (e.g., >= 4 tool cards, or after a test/bash cycle finishes
     *  and a new edit/build phase starts) — prevents 30+ cards piling into 1 group. */
    maybeRotatePhase(chatEl, nextToolName) {
      if (!activeDeck || !activeDeck.el.isConnected) return;
      const tc = activeDeck.toolCardCount();
      if (tc === 0) return;
      const anyRunning = activeDeck.cards.some((c) => c.kind !== "thought" && c.status === "running");
      if (anyRunning) return;
      const last = activeDeck._lastNonThoughtCard();
      const afterTestCycle = last && (last.kind === "terminal" || last.kind === "api") && tc >= 2 &&
        (nextToolName === "edit" || nextToolName === "write" || !nextToolName);
      if (tc >= MAX_TOOLS_PER_PHASE || afterTestCycle) {
        activeDeck.finalize({ forceCollapse: true });
        activeDeck = null;
      }
    },

    getActive() {
      return activeDeck && activeDeck.el.isConnected ? activeDeck : null;
    },

    isThinking() {
      return !!(activeDeck && activeDeck.el.isConnected && activeDeck.thoughtCard && activeDeck.thoughtCard.status === "running");
    },

    ensureDeck(chatEl, opts = {}) {
      if (activeDeck && activeDeck.el.isConnected) return activeDeck;
      const d = new TurnDeck({
        live: opts.live !== false,
        expanded: opts.expanded !== undefined ? opts.expanded : ((root.S && root.S.timelineStyle) !== "stack"),
      });
      chatEl.appendChild(d.el);
      allDecks.push(d);
      activeDeck = d;
      return d;
    },

    sealActive(opts = {}) {
      if (activeDeck) {
        activeDeck.finalize(opts);
        activeDeck = null;
      }
    },

    reRenderAll() {
      const style = (root.S && root.S.timelineStyle) || "rail";
      for (const d of allDecks) {
        if (!d.el.isConnected) continue;
        if (!d.live && root.S && root.S.timelineAutoCollapse !== false && style === "stack") {
          d.expanded = false;
        }
        d.renderNow();
      }
      const last = allDecks[allDecks.length - 1];
      if (last && last.el.isConnected) updateMissionStrip(last);
    },
  };

  root.CanTimeline = CanTimeline;
  if (typeof module !== "undefined" && module.exports) module.exports = { CanTimeline, maskSecrets, parseBashSummary };
})(typeof window !== "undefined" ? window : globalThis);
