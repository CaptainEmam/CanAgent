export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, string>;
  /** browser/computer = the native browser/desktop control plugins (mutating
   *  actions gate through the same approval flow as bash/write/edit).
   *  workflow = dynamic-workflow create/amend/fill — the script gets a formal
   *  confirmation window (permissions.workflow, default "ask"). */
  needsPermission?: "bash" | "write" | "edit" | "browser" | "computer" | "workflow" | "mcp";
  /** Internal tools are registered for dispatch but NEVER advertised in any
   *  protocol prompt or native tools: array (e.g. pyrun — a dispatch target
   *  for model attempts recovered from the reasoning channel). */
  internal?: boolean;
  /** Plugin (MCP) tools carry a full JSON Schema for their arguments,
   *  extracted from the plugin server via tools/list. When set, the native
   *  wire's toolSchemas() forwards it RAW instead of deriving properties
   *  from the simple `parameters` string map. */
  jsonSchema?: Record<string, unknown>;
}

export interface ToolContext {
  cwd: string;
  /** Ask the user for permission (only called when spec.needsPermission is set). */
  approve: (toolName: string, args: Record<string, unknown>) => Promise<boolean>;
  /** Safety-classifier escalation channel (deep audit 2026-11-04): the bash
   *  classifier and the AGENTS.md memory guard force an EXPLICIT user yes
   *  even when the config permission is "allow". Absent (e.g. the read-only
   *  subagent) → escalations are treated as denied. */
  requestApproval?: (reason: string) => Promise<boolean>;
  /** Live status callback while a tool runs. */
  status?: (msg: string) => void;
  /** ROADMAP 0.2: the turn's abort signal — long-running tools (bash/pyrun)
   *  MUST kill their processes when it fires, so a user Stop is immediate
   *  instead of waiting out the full command timeout. */
  signal?: AbortSignal;
  /** A1/HANG-WATCH: when the shell environment looks stuck (a command just
   *  hung to timeout), the Agent caps the NEXT bash attempts at a short
   *  fast-fail budget instead of burning 2 minutes per probe. */
  bashTimeoutOverrideMs?: number;
  /** SEMANTIC EDIT (ADR-003 phase 2): arms the edit tool's `anchor`
   *  parameter (tree-sitter scoped replacement + syntax gate). Armed from
   *  cfg.semanticEdit — default OFF, legacy string matching otherwise. */
  semanticEdit?: boolean;
  /** ENDPOINT-PORT SHIELD (live RCA 2026-11-12): ports the model endpoint
   *  itself listens on (from baseURL). The bash classifier DENIES any command
   *  that would LISTEN on one of them — a spawned server binding the endpoint
   *  port hijacks the LLM traffic (SO_REUSEADDR dual-bind on Windows). */
  protectedPorts?: number[];
  ownedPids?: number[];
  /** ROADMAP 2.3: read-only research subagent (wired by the Agent for the
   *  `explore` tool). Runs a bounded mini-loop with its own context budget
   *  over read/list/glob/grep/walk and returns a compact summary. */
  explore?: (
    task: string,
    status: (msg: string) => void,
    signal?: AbortSignal,
  ) => Promise<{ summary: string; rounds: number; aborted: boolean }>;
  /** Opt-in isolated Reviewer subagent (active when subagents.mode is sequential or parallel). */
  review?: (
    focus: string,
    status: (msg: string) => void,
    signal?: AbortSignal,
  ) => Promise<{ summary: string; rounds: number; aborted: boolean }>;
  /** Opt-in Parallel Coding Workers (active only when subagents.mode === "parallel"). */
  spawnWorkers?: (
    tasks: Array<{ name: string; task: string }>,
    status: (msg: string) => void,
    signal?: AbortSignal,
  ) => Promise<{
    summary: string;
    workers: Array<{ name: string; branch?: string; ok: boolean; rounds: number; diffSummary: string; summary: string }>;
  }>;
}

/** F1 (production hardening 2026-11-11): permission gate for workflow-run
 *  subagents. The host (Agent — shared by server + TUI) injects it via
 *  workflowEngine.configure() and resolves needsPermission EXACTLY like the
 *  main loop: config "deny" → false, "ask" → the SAME approval UI, "allow" →
 *  true; a safety-classifier `reason` forces an explicit user yes even under
 *  "allow". NO gate wired (bare engine hosts / old tests) → mutating tools
 *  are DENIED, never silently executed: approving a workflow script is not
 *  blanket consent for every call its subagents make. */
export type WorkflowPermissionGate = (req: {
  permKey: NonNullable<ToolSpec["needsPermission"]>;
  toolName: string;
  args: Record<string, unknown>;
  /** present when the call is a safety-classifier escalation (bashguard
   *  ask-verdict, AGENTS.md memory guard) rather than a plain config ask. */
  reason?: string;
}) => Promise<boolean>;

export class ToolError extends Error {}

export interface ToolResult {
  output: string;
  /** Typical tool output loses data (e.g. truncated files). */
  truncated?: boolean;
  /** Optional structured data forwarded to the desktop UI (e.g. diff rows). */
  meta?: object;
}

export type Tool = {
  spec: ToolSpec;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;
  match?: (args: Record<string, unknown>) => boolean;
};
