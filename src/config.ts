import fs from "node:fs";
import path from "node:path";
import { setConfiguredDataDir } from "./util/installkey";
import { isSealedSecret, openSecret, resetSecretBoxCache, sealSecret } from "./util/secretbox";

export interface Permissions {
  /** "ask" = prompt in the TUI, "allow" = auto-approve, "deny" = block */
  bash: "ask" | "allow" | "deny";
  write: "ask" | "allow" | "deny";
  edit: "ask" | "allow" | "deny";
  /** native browser plugin — mutating actions (click/type/key/scroll) */
  browser?: "ask" | "allow" | "deny";
  /** native desktop plugin — mutating actions (click/type/key/scroll) */
  computer?: "ask" | "allow" | "deny";
  /** dynamic workflows — create/amend/fill START or REWRITE a run: the script
   *  gets a formal confirmation window (default "ask"). wait/get/list/eval are
   *  read-only and never gated. */
  workflow?: "ask" | "allow" | "deny";
  /** F10: EVERY third-party MCP tool — the old gate was a regex on the tool
   *  NAME, which the plugin author controls (read_run_command ran unattended).
   *  Factory default "ask". */
  mcp?: "ask" | "allow" | "deny";
}

/** ROADMAP C5 / plugins — external plugin + skill loading.
 *  enabled=false keeps local skills working but loads no plugins.
 *  allow SEMANTICS: PRESENT array = the absolute list (even [] = none —
 *  this is what the settings panel writes per-checkbox); absent = all. */
export interface PluginsConfig {
  enabled?: boolean;
  /** Explicit plugin names; F10: ABSENT (undefined) = default-DENY at the
   *  execution layer (the settings panel always writes an explicit array). */
  allow?: string[];
  /** F10: approved plugin-server identities (sha256[16] of command+args).
   *  A server whose identity is absent asks once through the approval UI. */
  approvedServers?: string[];
  /** F11: approved WORKSPACE skills — pinned per (name + content hash), so
   *  editing the file after approval re-asks. Plugin/local skills are
   *  app-curated and auto-load without this. */
  approvedSkills?: Array<{ name: string; hash: string }>;
  /** Cap (chars) for a skill body returned by the `skill` tool. */
  skillMaxChars?: number;
  /** Local/workspace skill names explicitly enabled by the user in Settings
   *  (opt-in / default-OFF when absent or empty, matching plugins.allow). */
  allowSkills?: string[];
  /** Include the 11 built-in dynamic-workflow tool schemas (default OFF / false
   *  when absent; set true in Settings to opt into dynamic workflows). */
  workflowsEnabled?: boolean;
  /** Headless-first: the managed browser runs INVISIBLE and its ONLY UI is
   *  the interactive Browser side panel (no external window). Set false to
   *  also pop a real browser window. */
  browserHeadless?: boolean;
}

/** Optional server-side token & USD spend guard (disabled by default; local
 *  endpoints default to $0 unless explicit rates are set). */
export interface BudgetConfig {
  /** Hard cap on cumulative session tokens (in + out). Null/0 = unlimited. */
  maxSessionTokens?: number | null;
  /** Hard cap on estimated cumulative session spend (USD). Null/0 = unlimited. */
  maxSessionUsd?: number | null;
  /** Optional explicit rate override ($ per 1M input tokens). */
  inputUsdPerMillion?: number;
  /** Optional explicit rate override ($ per 1M output tokens). */
  outputUsdPerMillion?: number;
  /** Warning ratio (0..1, default 0.8 = warn at 80% of ceiling). */
  warnRatio?: number;
}

export interface AgentConfig {
  /** Wire protocol for tool calls — UNIFIED CONTRACT:
   *  ALL models run OpenAI-standard NATIVE `tool_calls` (`tools` schema) by
   *  default (`nativeTools !== false`). Setting `nativeTools: false` explicitly
   *  opts into the legacy `<mtool>` text protocol (for older backends without
   *  `--jinja` / tool support, and legacy text-protocol tests). */
  nativeTools?: boolean;
  /** Tool-schema exposure profile for native tool_calls:
   *  - "smart" (default): exposes the ~12 sharp core tools + conditional tools
   *    (pyrun on Python repos, AST/symbol nav on large repos, plus active
   *    plugins/subagents), cutting wire schema bloat ~40% for local models.
   *  - "all": exposes every registered non-internal tool schema unconditionally. */
  toolProfile?: "smart" | "all";
  /** Per-round generation ceiling for NATIVE-tools requests. MUST stay well
   *  below the serving --contextsize: proven live (KoboldCpp, ctx 16384) that
   *  a 32768 request triggers "max_length near max_context_length" — the
   *  server truncates the PROMPT and burns whole 13108-token rounds of pure
   *  analysis before stopping. 8192 fits a 16k context with prompt headroom */
  nativeMaxTokens?: number;
  /** Sampling overrides sent on EVERY chat request. Only included in the wire
   *  payload when set — unset fields let the backend use its own defaults
   *  (KoboldCpp applies whatever its UI sampler section has). temperature
   *  defaults to 0.2 (coding wants low variance). repeatPenalty maps to the
   *  Kobold alias "rep_pen". */
  /** Sampling control mode: "server" omits all sampling fields so the backend's
   *  own CLI/UI defaults (e.g. llama-server --temp / --min-p / --top-p) win;
   *  "manual" sends explicitly configured numeric overrides below. Absent = legacy
   *  behavior (temperature defaults to 0.2 + any set overrides). */
  samplingMode?: "server" | "manual";
  temperature?: number;
  topP?: number;
  topK?: number;
  /** gpt-oss reasoning effort (low/medium/high) sent as reasoning_effort on harmony
   *  models. DEFAULT "medium": balanced planning — "low" thinks too shallowly (panic
   *  refusals on big tasks), "high" burned 708s/round (live 30/10). */
  reasoningEffort?: "low" | "medium" | "high";
  /** REASONING CONTROLLER (model-agnostic) — off/low/medium/high mapped
   *  per-backend in the wire builder: reasoning_effort standard field
   *  (self-heals off if a backend rejects it), vLLM chat_template_kwargs,
   *  and model soft-switches (qwen → /no_think) prompt-side. Falls back to
   *  the legacy reasoningEffort when absent. */
  reasoning?: { level?: "off" | "low" | "medium" | "high" };
  minP?: number;
  repeatPenalty?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  /** ROADMAP 0.3: HTTP retries on transient failures (429/5xx/network).
   *  attempts = EXTRA attempts after the first (default 2 → 3 total),
   *  baseMs = exponential backoff base with full jitter (default 800ms). */
  retryAttempts?: number;
  retryBaseMs?: number;
  model: string;
  baseURL: string;
  apiKey: string;
  maxIterations: number;
  requestTimeoutMs: number;
  maxTokens: number | null;
  /** Optional explicit context window in TOKENS (null/absent = Auto: uses
   *  probed server n_ctx on local backends, falls back to contextCharLimit/4). */
  contextTokens?: number | null;
  contextCharLimit: number;
  permissions: Permissions;
  autoSession: boolean;
  /** Persisted workspace folder chosen in the desktop app ("" = not chosen yet). */
  workspace: string;
  /** Optional custom per-install AppData directory (install.key + stealth browser-profile).
   *  Empty/absent = OS default (or env override via CANAGENT_DATA_DIR / LOCALAPPDATA). */
  dataDir?: string;
  /** Optional server-side session token/USD budget guard (opt-in, off by default). */
  budget?: BudgetConfig;
}

/** BROWSER ENGINE SETTINGS (browser upgrade request 2026-11-04):
 *  engine "stealth" (default) = CanAgent's own Playwright-Chromium with the
 *  stealth layer; engine "cdp" = attach to the USER'S running Chrome at
 *  cdpEndpoint (their cookies + login sessions — never closed by CanAgent). */
export interface BrowserConfig {
  engine?: "stealth" | "cdp";
  /** Headless window (side panel is the only UI). false = also show the window. */
  headless?: boolean;
  cdpEndpoint?: string;
}

/** OPT-IN SUBAGENTS & MULTI-AGENT CONFIG (local-first default = "explorer"):
 *  - "explorer"   : main agent + read-only `explore` only (0 extra tools/tokens)
 *  - "sequential" : adds isolated neutral `review` subagent (safe for -np 1 local)
 *  - "parallel"   : adds `review` + `spawn_workers` (2-3 parallel git worktree workers) */
export interface SubagentsConfig {
  mode?: "explorer" | "sequential" | "parallel";
  maxWorkers?: 2 | 3;
  isolateWorktrees?: boolean;
  reviewerReadOnly?: boolean;
}

/** Phase 3 — ROLE ROUTING (refactor plan, session RCA 10/11): a dedicated
 *  endpoint/model for a SUPPORTING role. Absent → that role uses the main
 *  model exactly as before. The main coding loop is NEVER routed — only the
 *  seams that already talk to a second endpoint (rescue advice, the
 *  read-only exploration subagent). The wire-protocol law still applies:
 *  each role's model family decides its own native/text mode. */
export interface RoleRef {
  baseURL?: string;
  apiKey?: string;
  model?: string;
  /** Optional reasoning-level override for this role (works even on the same local model). */
  reasoningLevel?: "off" | "low" | "medium" | "high";
}

export interface RolesConfig {
  /** dead-round rescue/advice calls (agent/rescue.ts). When fully specified
   *  it is its own opt-in gate — no `fallback` block required. */
  advisor?: RoleRef;
  /** read-only exploration subagent (agent/subagent.ts). */
  explorer?: RoleRef;
  /** Phase 4.2: architectural contract planner (pre-execution blueprint). */
  planner?: RoleRef;
  /** Phase 4.2: fresh-context pre-delivery code & contract reviewer. */
  reviewer?: RoleRef;
}

/** Phase 4.2 — Opt-in Dual-Role Planner/Reviewer + Executor mode.
 *  Uses a stronger endpoint (roles.planner/reviewer or fallback/advisor) OR an
 *  elevated reasoning level on the local model strictly at two high-leverage
 *  points (pre-execution cross-file contract planning + fresh-context pre-delivery
 *  review), while the fast local model handles all execution and iteration. */
export interface DualRoleConfig {
  /** Enable dual-role Planner/Reviewer + Executor orchestration (default false). */
  enabled?: boolean;
  /** Run a single-shot architectural contract planner before substantial builds (default true when enabled). */
  planContracts?: boolean;
  /** Automatically run a fresh-context Reviewer before concluding multi-file builds (default true when enabled). */
  preDeliveryReview?: boolean;
  /** Fall back to `roles.advisor` or enabled `fallback` endpoint when `roles.planner`/`roles.reviewer` are unset (default true). */
  useFallbackEndpoint?: boolean;
  /** Reasoning level override for Planner & Reviewer passes (default "high"). */
  reasoningLevel?: "low" | "medium" | "high";
}

export interface Config {
  /** Wire protocol — see AgentConfig.nativeTools. DEFAULT = native tool_calls. */
  nativeTools?: boolean;
  /** Tool-schema exposure profile for native tool_calls:
   *  - "smart" (default): exposes the ~12 sharp core tools + conditional tools
   *    (pyrun on Python repos, AST/symbol nav on large repos, plus active
   *    plugins/subagents), cutting wire schema bloat ~40% for local models.
   *  - "all": exposes every registered non-internal tool schema unconditionally. */
  toolProfile?: "smart" | "all";
  /** Browser engine settings — see BrowserConfig. */
  browser?: BrowserConfig;
  /** Per-round generation ceiling for NATIVE-tools requests. See AgentConfig. */
  nativeMaxTokens?: number;
  /** Sampling overrides — see AgentConfig for wire semantics. */
  /** Sampling control mode: "server" omits all sampling fields so the backend's
   *  own CLI/UI defaults (e.g. llama-server --temp / --min-p / --top-p) win;
   *  "manual" sends explicitly configured numeric overrides below. Absent = legacy
   *  behavior (temperature defaults to 0.2 + any set overrides). */
  samplingMode?: "server" | "manual";
  temperature?: number;
  topP?: number;
  topK?: number;
  /** gpt-oss reasoning effort (low/medium/high) sent as reasoning_effort on harmony
   *  models. DEFAULT "medium" (also mirrored in reasoning.level below) — the
   *  original live bench (30/10: 708s thinking rounds) argued for "low", but the
   *  shipped default is medium; agents tune it per model via the settings. */
  reasoningEffort?: "low" | "medium" | "high";
  /** REASONING CONTROLLER (model-agnostic) — off/low/medium/high mapped
   *  per-backend in the wire builder. Falls back to legacy reasoningEffort. */
  reasoning?: { level?: "off" | "low" | "medium" | "high" };
  minP?: number;
  repeatPenalty?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  /** ROADMAP 0.3 — see AgentConfig.retryAttempts. */
  retryAttempts?: number;
  retryBaseMs?: number;
  /** ROADMAP 2.4 — opt-in cloud rescue for dead rounds (advice-mode). OFF by
   *  default; every field required before it ever fires. Local-first product. */
  fallback?: { enabled?: boolean; baseURL?: string; apiKey?: string; model?: string };
  /** Phase 3 — role routing (see RolesConfig). Absent → every supporting
   *  role rides the main model. Deep-merged like fallback. */
  roles?: RolesConfig;
  /** Phase 4.2 — opt-in Dual-Role Planner/Reviewer + Executor orchestration. Default OFF. */
  dualRole?: DualRoleConfig;
  /** External plugins + skills (see PluginsConfig). Deep-merged like fallback. */
  plugins?: PluginsConfig;
  /** Opt-in Subagents & Multi-Agent mode (see SubagentsConfig). Default "explorer". */
  subagents?: SubagentsConfig;
  /** Optional server-side session token/USD budget guard (see BudgetConfig). Default OFF. */
  budget?: BudgetConfig;
  /** ROADMAP 2.2 — record every chat turn (tools/warns/outcome/usage) as an
   *  append-only JSONL under .sessions/.telemetry/. Local-only data. */
  telemetry?: boolean;
  /** ADAPTIVE THINKING (المقترح أ — bench 0, 2026-11-13): suppress the thinking
   *  channel on consecutive clean mechanical rounds (post-tool, failure-free);
   *  keep it ON for exploration and after ANY failure (sticky). OFF by default —
   *  measured opt-in (bench: control vs treatment, n=10 each) until the numbers
   *  justify flipping it. */
  adaptiveThinking?: boolean;
  /** GOAL ANCHOR V2 (معالجة انجراف الهدف — bench 0, 2026-11-14): rotate the
   *  pinned objective to the LATEST user message per turn + a COMPLETED
   *  TASKS line + a corrected Tier2 ledger objective. Single-task sessions
   *  are byte-identical (latest == first). ON by default since the final
   *  audit (2026-11-15) — the legacy anchor IS the documented drift bug, and
   *  the rotated state now persists in the session sidecar. */
  goalAnchorV2?: boolean;
  /** OBJECTIVE GUARD (معالجة انجراف الهدف — phase 2, 2026-11-14): عند اكتمال
   *  turn تُقارَن أسماء الملفات/الدوال المستخرجة من رسالة المستخدم بأحداث
   *  الـ turn (write/edit/bash/pyrun)؛ اكتمال بلا أي دليل → إشعار واحد
   *  (سقف 2 للجلسة) + قيد في سجل المهام. لا rollback ولا لمس للـ prompt.
   *  OFF by default — measured opt-in (bench: false-completed 2/3 → 0/3). */
  objectiveGuard?: boolean;
  /** SEMANTIC EDIT (ADR-003 phase 2, 2026-11-14): tree-sitter scoped edits —
   *  edit's `anchor` parameter constrains oldString matching INSIDE the named
   *  symbol and bounces syntax-breaking replacements. OFF by default: legacy
   *  string matching otherwise. Read-only ast_read works regardless. */
  semanticEdit?: boolean;
  /** COMPACTION PRESSURE TEST (bench 0, 2026-11-14): test-only override that
   *  makes the agent BUDGET as if the server context were this many tokens,
   *  while the real server keeps its full window. Forces fitToBudget/Tier1/
   *  Tier2 compaction to fire deterministically without touching Kobold.
   *  Set via AGENT_CTX_TOKENS (bench harness) — never a user setting. */
  ctxTokensOverride?: number;
  model: string;
  baseURL: string;
  apiKey: string;
  maxIterations: number;
  requestTimeoutMs: number;
  maxTokens: number | null;
  /** Optional explicit context window in TOKENS (null/absent = Auto: uses
   *  probed server n_ctx on local backends, falls back to contextCharLimit/4). */
  contextTokens?: number | null;
  contextCharLimit: number;
  /** F8: wall-clock cap for one workflow run (resume/amend restart it). */
  workflowRunTimeoutMs: number;
  permissions: Permissions;
  autoSession: boolean;
  /** Persisted workspace folder chosen in the desktop app ("" = not chosen yet). */
  workspace: string;
  /** Optional custom per-install AppData directory (install.key + stealth browser-profile).
   *  Empty/absent = OS default (or env override via CANAGENT_DATA_DIR / LOCALAPPDATA). */
  dataDir?: string;
  /** Persisted UI display language ("ar" | "en"). */
  lang?: "ar" | "en";
  /** Persisted UI color mode ("dark" | "light" | "system"). */
  theme?: "dark" | "light" | "system";
  /** Persisted UI visual theme preset ("monolith" | "editorial" | "mission"). */
  themeStyle?: "monolith" | "editorial" | "mission";
  /** Persisted timeline card layout ("rail" | "stack" | "bento" | "story"). */
  timelineStyle?: "rail" | "stack" | "bento" | "story";
  /** Auto-collapse turn work cards when a turn finishes. */
  timelineAutoCollapse?: boolean;
  /** Mask Bearer tokens and API keys inside timeline card previews. */
  maskSecrets?: boolean;
}

/** Factory defaults — exported as a test seam: the shipped privacy posture
 *  (telemetry OFF, permission gates) is a CONTRACT, not an implementation
 *  detail. */
export const DEFAULTS: Config = {
  nativeTools: true,
  samplingMode: "server",
  temperature: 0.2,
  reasoningEffort: "medium" as const,
  reasoning: { level: "medium" as const },
  model: "qwen2.5-coder:7b",
  baseURL: "http://localhost:8080/v1",
  apiKey: "",
  maxIterations: 120,
  requestTimeoutMs: 300_000,
  // ROADMAP 0.3 transport retry defaults — these used to exist ONLY as inline
  // fallbacks in providers/openai.ts; they live here now so the config file is
  // the single source of truth (deep audit P1-4). The inline `??` fallbacks
  // stay as belt-and-braces for hand-built partial Configs in tests.
  retryAttempts: 2,
  retryBaseMs: 800,
  maxTokens: null,
  contextCharLimit: 200_000,
  // F8: a workflow run may not burn model spend forever — 30 min per run,
  // stopped through the same path as a user stop (config-raised freely).
  workflowRunTimeoutMs: 1_800_000,
  permissions: {
    bash: "ask",
    write: "allow",
    edit: "allow",
    // the MANAGED browser is a CanAgent-dedicated Chromium profile — its
    // clicks/typing act inside that sandbox only (like bash-allow above),
    // and per-action prompts made real browsing unusable (15 approvals for
    // one search, live). computer stays "ask": it drives the REAL desktop.
    browser: "allow",
    computer: "ask",
    // dynamic workflows: starting/rewriting a run shows the script in the
    // approval window first (the formal confirmation the runs center rides on)
    workflow: "ask",
    // F10: third-party MCP tools — the plugin author controls tool NAMES, so
    // they all gate here regardless of what they call themselves.
    mcp: "ask",
  },
  autoSession: true,
  // Local-only session replay telemetry (never leaves device; redacted at write
  // time). Toggleable anytime in Settings → General → Local telemetry.
  telemetry: true,
  // ADAPTIVE THINKING: OFF by default (measured opt-in — see interface note).
  adaptiveThinking: false,
  // GOAL ANCHOR V2 (final audit P1, 2026-11-15): the rotation fix ships ON.
  // The legacy first-message anchor is the documented drift bug (bench 0:
  // compaction re-steered the model to task 1 → false-completed 2/3); V2
  // (anchor = the LATEST user message + honest UNFINISHED list) is now
  // default, and the rotated state persists in the session sidecar.
  goalAnchorV2: true,
  objectiveGuard: false,
  semanticEdit: false,
  toolProfile: "smart",
  workspace: "",
  lang: "en",
  theme: "system",
  themeStyle: "editorial",
  timelineStyle: "rail",
  timelineAutoCollapse: true,
  maskSecrets: true,
  // Balanced out-of-the-box defaults: managed browser + CanAgent guide plugin,
  // plus 5 lightweight cross-platform core coding skills (all toggleable in Settings).
  // browserHeadless: the embedded side panel IS the browser UI — no
  // external window pops up (the user asked for embedded-only).
  plugins: {
    enabled: true,
    allow: ["browser", "canagent-guide"],
    allowSkills: ["code-writing", "debugging", "testing", "refactor", "git-workflow"],
    skillMaxChars: 12_000,
    browserHeadless: true,
  },
  // stealth Playwright-Chromium, headless (the side panel is the UI) — the
  // CDP connect mode (engine:"cdp") rides the user's own Chrome on demand.
  browser: { engine: "stealth", headless: true, cdpEndpoint: "http://localhost:9222" },
  subagents: { mode: "explorer", maxWorkers: 2, isolateWorktrees: true, reviewerReadOnly: true },
};

/** Where the bundled app resources live (next to package.json / dist: plugins/, skills/, ui/). */
export function projectRoot(): string {
  // dist/config.js -> project root is two levels up
  let dir = __dirname;
  if (path.basename(dir) === "dist") dir = path.dirname(dir);
  else if (dir.includes(`${path.sep}dist${path.sep}`)) {
    dir = dir.slice(0, dir.indexOf(`${path.sep}dist${path.sep}`));
  }
  return dir;
}

export function configPath(): string {
  const overrideDir = process.env.CANAGENT_CONFIG_DIR?.trim();
  if (overrideDir) return path.join(overrideDir, "canagent.config.json");
  return path.join(projectRoot(), "canagent.config.json");
}

export function loadConfig(): Config {
  const file = configPath();
  let raw: Partial<Config> = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    const isFirstPackagedBoot =
      Boolean(process.env.CANAGENT_CONFIG_DIR?.trim()) &&
      (e as NodeJS.ErrnoException)?.code === "ENOENT";
    if (!isFirstPackagedBoot) {
      // DEEP AUDIT P2-4: a JSON typo used to fall through SILENTLY — the agent
      // booted on pure defaults (localhost:1234 / qwen2.5-coder) and the user
      // only saw "cannot reach". Make the failure loud.
      console.error(
        `[config] FAILED to parse ${file}: ${e instanceof Error ? e.message : String(e)} — ` +
          "running on DEFAULTS until the JSON is fixed.",
      );
    }
  }
  // DEEP AUDIT P2-4: hand-edited numeric fields as strings ("4096") were
  // serialized verbatim into the wire body. Coerce the known numerics.
  for (const k of ["maxTokens", "nativeMaxTokens", "maxIterations", "requestTimeoutMs", "contextTokens", "contextCharLimit", "workflowRunTimeoutMs", "retryAttempts", "retryBaseMs"] as const) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) {
      (raw as Record<string, unknown>)[k] = Number(v);
    }
  }

  const cfg: Config = {
    ...DEFAULTS,
    ...raw,
    permissions: { ...DEFAULTS.permissions, ...(raw.permissions ?? {}) },
    // deep-merge the nested opt-in fallback so a partial user object survives
    fallback: { ...(raw.fallback ?? {}) },
    // Phase 3 — role routing deep-merge (same survival semantics)
    roles: {
      ...(raw.roles ?? {}),
      ...(raw.roles?.advisor ? { advisor: { ...(raw.roles.advisor) } } : {}),
      ...(raw.roles?.explorer ? { explorer: { ...(raw.roles.explorer) } } : {}),
      ...(raw.roles?.planner ? { planner: { ...(raw.roles.planner) } } : {}),
      ...(raw.roles?.reviewer ? { reviewer: { ...(raw.roles.reviewer) } } : {}),
    },
    dualRole: raw.dualRole ? { ...raw.dualRole } : undefined,
    // REASONING CONTROLLER — deep-merged like fallback
    reasoning: { ...(DEFAULTS.reasoning ?? {}), ...(raw.reasoning ?? {}) },
    // deep-merge the plugin/skill config the same way
    plugins: { ...(DEFAULTS.plugins ?? {}), ...(raw.plugins ?? {}) },
    // deep-merge the browser engine config the same way
    browser: { ...(DEFAULTS.browser ?? {}), ...(raw.browser ?? {}) },
    // deep-merge opt-in subagents config (default "explorer" = zero local overhead)
    subagents: { ...(DEFAULTS.subagents ?? {}), ...(raw.subagents ?? {}) },
  };

  // Apply custom per-install AppData directory (if configured) BEFORE unsealing
  // stored secrets so openSecret() reads install.key from the configured location.
  setConfiguredDataDir(typeof cfg.dataDir === "string" ? cfg.dataDir : null);
  resetSecretBoxCache();

  // F9: the stored key may be SEALED at rest ("enc1:..." — AES-256-GCM under
  // the per-install key). Resolve it for runtime use; a key sealed on a
  // DIFFERENT machine/install cannot be opened here — fail loud and empty
  // (the user re-enters it in Settings), never half-usable.
  if (typeof cfg.apiKey === "string" && isSealedSecret(cfg.apiKey)) {
    const opened = openSecret(cfg.apiKey);
    if (opened !== null) cfg.apiKey = opened;
    else {
      console.warn(
        "[config] the stored API key was sealed on a different machine/install and could not be decrypted here — " +
          "re-enter it in Settings (it will be re-sealed for this install).",
      );
      cfg.apiKey = "";
    }
  }

  // final-audit 4 P1: role refs may carry their own SEALED apiKey — open it
  // the same way as the top-level key (unopenable → empty; that role then
  // falls back to the main model instead of failing with a sealed string).
  for (const role of ["advisor", "explorer", "planner", "reviewer"] as const) {
    const ref = cfg.roles?.[role];
    if (ref && typeof ref.apiKey === "string" && isSealedSecret(ref.apiKey)) {
      ref.apiKey = openSecret(ref.apiKey) ?? "";
    }
  }

  // Environment overrides (handy when pointing at a cloud API without editing the file)
  if (process.env.AGENT_BASE_URL) cfg.baseURL = process.env.AGENT_BASE_URL;
  if (process.env.AGENT_API_KEY) cfg.apiKey = process.env.AGENT_API_KEY;
  if (process.env.AGENT_MODEL) cfg.model = process.env.AGENT_MODEL;
  // ADAPTIVE THINKING (bench harness): "1"/"true" arms the measured opt-in.
  if (process.env.AGENT_ADAPTIVE_THINKING) {
    cfg.adaptiveThinking = /^(1|true|on)$/i.test(process.env.AGENT_ADAPTIVE_THINKING);
  }
  // COMPACTION PRESSURE (bench harness): test-only budget override.
  if (process.env.AGENT_CTX_TOKENS && Number(process.env.AGENT_CTX_TOKENS) >= 4096) {
    cfg.ctxTokensOverride = Number(process.env.AGENT_CTX_TOKENS);
  }

  // Normalize baseURL (no trailing slash)
  cfg.baseURL = cfg.baseURL.replace(/\/+$/, "");

  // Validate permission enums so a typo ("alow", " ask ") never silently disables a gate
  const validPerms = new Set(["allow", "ask", "deny"]);
  for (const k of ["bash", "write", "edit", "browser", "computer", "workflow"] as const) {
    const val = String(cfg.permissions[k] ?? "").trim().toLowerCase();
    if (validPerms.has(val)) {
      cfg.permissions[k] = val as "allow" | "ask" | "deny";
    } else {
      const fallbackPerm = DEFAULTS.permissions[k] ?? "ask";
      console.warn(
        `[config] invalid permissions.${k} = ${JSON.stringify(cfg.permissions[k])} — falling back to "${fallbackPerm}"`,
      );
      cfg.permissions[k] = fallbackPerm;
    }
  }

  // Validate reasoning.level enum if present
  if (cfg.reasoning && cfg.reasoning.level !== undefined) {
    const validLevels = new Set(["off", "low", "medium", "high"]);
    const lvl = String(cfg.reasoning.level).trim().toLowerCase();
    if (validLevels.has(lvl)) {
      cfg.reasoning.level = lvl as "off" | "low" | "medium" | "high";
    } else {
      console.warn(`[config] invalid reasoning.level = ${JSON.stringify(cfg.reasoning.level)} — falling back to "medium"`);
      cfg.reasoning.level = "medium";
    }
  }

  return cfg;
}

/** F5 (production hardening 2026-11-12): environment overrides silently win
 *  over canagent.config.json in loadConfig (AGENT_BASE_URL / AGENT_API_KEY /
 *  AGENT_MODEL above) — including a retargeted baseURL, which decides where
 *  the conversation and the API key go. Every boot entry point prints this
 *  notice and the server exposes it on /api/state so the UI can surface it.
 *  Null when nothing is overridden. */
export function describeEnvOverrides(): string | null {
  const active: string[] = [];
  if (process.env.AGENT_BASE_URL) active.push("AGENT_BASE_URL");
  if (process.env.AGENT_API_KEY) active.push("AGENT_API_KEY");
  if (process.env.AGENT_MODEL) active.push("AGENT_MODEL");
  if (process.env.AGENT_ADAPTIVE_THINKING) active.push("AGENT_ADAPTIVE_THINKING");
  if (process.env.AGENT_CTX_TOKENS) active.push("AGENT_CTX_TOKENS");
  return active.length
    ? `model traffic overridden by environment (${active.join(", ")}) — these fields win over canagent.config.json`
    : null;
}

/** ENDPOINT-PORT SHIELD (live RCA 2026-11-12): the port the model endpoint
 *  itself listens on, parsed from baseURL (explicit port, else the scheme's
 *  default). The bash guard refuses commands that would LISTEN on it — a
 *  static server binding the endpoint's port dual-bind-hijacks the LLM
 *  traffic (python http.server + Windows SO_REUSEADDR) and the next model
 *  round dies. Null when baseURL is unparseable (shield then inert). */
export function endpointPort(baseURL: string | undefined): number | null {
  if (!baseURL) return null;
  try {
    const url = new URL(baseURL);
    if (url.port) return Number(url.port);
    if (url.protocol === "https:") return 443;
    if (url.protocol === "http:") return 80;
    return null;
  } catch {
    return null;
  }
}

/** F9: baseURL change policy — the stored key is sent as Bearer to whatever
 *  baseURL says, so a silent host change is a credential-theft vector (any
 *  local process that can reach the settings API could repoint traffic and
 *  harvest the next request). Rules:
 *   1. plain http:// is refused for any non-local host (cleartext key+chat);
 *   2. a host CHANGE while a key is stored requires confirmKeyMove:true —
 *      the Settings UI arms it automatically on the second save, so a human
 *      confirms once and a blind API attacker cannot. */
export function validateBaseURLChange(
  currentBaseURL: string,
  nextBaseURL: string,
  opts: { hasApiKey: boolean; confirmKeyMove?: boolean },
): { ok: true } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(nextBaseURL);
  } catch {
    return { ok: false, error: "baseURL must be a valid http(s) URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "baseURL must be a valid http(s) URL" };
  }
  const host = url.hostname.toLowerCase();
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  if (url.protocol === "http:" && !isLocal) {
    return { ok: false, error: "refused: plain http:// sends the API key and your conversation in cleartext — use https:// (localhost may stay http)" };
  }
  if (opts.hasApiKey) {
    let curHost = "";
    try {
      curHost = new URL(currentBaseURL || "", "http://127.0.0.1").hostname.toLowerCase();
    } catch { /* unparseable current → treat as a host change */ }
    if (curHost !== host && opts.confirmKeyMove !== true) {
      return {
        ok: false,
        error:
          "baseURL host changed while an API key is stored — the stored key would be sent to the new host. " +
          "Review the new endpoint and save again to confirm.",
      };
    }
  }
  return { ok: true };
}

/** F9: what the config FILE currently stores for apiKey — sealed at rest? */
export function storedApiKeyIsSealed(): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath(), "utf8")) as { apiKey?: unknown };
    return isSealedSecret(parsed.apiKey);
  } catch {
    return false;
  }
}

export function saveConfigPartial(patch: Partial<Config>): void {
  const file = configPath();
  let current: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        current = parsed as Record<string, unknown>;
      }
    } catch {
      // Do NOT overwrite an existing config file with `{}` on a transient read/parse failure
      return;
    }
  }
  // F9: the file stores the API key SEALED — a plaintext key arriving through
  // ANY write path (settings PATCH carries the in-memory plaintext) is sealed
  // here, the single write door. The in-memory cfg keeps the plaintext for
  // provider calls; /api/state still redacts it wholesale.
  const sealedPatch: Record<string, unknown> = { ...patch };
  if (typeof sealedPatch.apiKey === "string" && sealedPatch.apiKey !== "" && !isSealedSecret(sealedPatch.apiKey)) {
    sealedPatch.apiKey = sealSecret(sealedPatch.apiKey);
  }
  // final-audit 4 P1: role refs (advisor/explorer) carry their own optional
  // apiKey — seal it at the same single write door the top-level key uses.
  if (sealedPatch.roles && typeof sealedPatch.roles === "object" && !Array.isArray(sealedPatch.roles)) {
    sealedPatch.roles = Object.fromEntries(
      Object.entries(sealedPatch.roles as Record<string, unknown>).map(([role, ref]) => {
        const key = (ref as { apiKey?: unknown } | null)?.apiKey;
        if (
          !ref || typeof ref !== "object" || typeof key !== "string" ||
          key === "" || isSealedSecret(key)
        ) {
          return [role, ref];
        }
        return [role, { ...(ref as Record<string, unknown>), apiKey: sealSecret(key) }];
      }),
    );
  }
  const body = JSON.stringify({ ...current, ...sealedPatch }, null, 2) + "\n";
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { /* best-effort */ }
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, body, "utf8");
    fs.renameSync(tmp, file);
  } catch {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    fs.writeFileSync(file, body, "utf8");
  }
}
