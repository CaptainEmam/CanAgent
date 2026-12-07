/* ── PLUGIN SYSTEM — host facade ───────────────────────────────────────
 * Owns the plugin pipeline end to end for the Agent:
 *   loadPlugins() → one lazy McpStdioClient per resolved server → Tool
 *   wrappers (mcp__<plugin>__<tool>) whose spec carries the REAL JSON
 *   Schema extracted from the server via tools/list, plus the unified
 *   SkillRegistry (plugin + local skills) and the `skill` tool.
 * The Agent registers host.tools() into its normal registry, so plugin
 * calls flow through the proven execToolCall guards unchanged. Plugin
 * tools are read-only in this pilot (viewer/inspection surface) — no
 * permission gate; write-capable plugins come with a permission policy
 * later. Children are killed on process exit via a sync hook. */

import path from "node:path";
import crypto from "node:crypto";
import type { Tool, ToolResult } from "../types";
import type { PluginsConfig } from "../config";
import { loadPlugins, type DiscoveredPlugin } from "./loader";
import { McpStdioClient, type McpToolDef } from "./mcp";
import { SkillRegistry, makeSkillTool } from "./skills";
import { makeBrowserTools } from "./browser/tools";
import { shutdownBrowser } from "./browser/tools";
import { makeComputerTools, shutdownDesktopApps } from "./desktop/tools";
import { makePdfTools } from "./pdf/tools";
import { makeXlsxTools } from "./xlsx/tools";
import { makeDocxTools } from "./docx/tools";
import { makePptxTools } from "./pptx/tools";

/** Built-in native plugins — REAL executable surfaces implemented inside the
 *  engine (no npm, no external servers), registered under the same
 *  plugins.allow gate as store plugins so the settings panel toggles them
 *  individually. */

/* ── F10 (production hardening 2026-11-12): MCP TRUST MODEL ─────────────
 * Two holes closed:
 *
 * 1. THE PERMISSION GATE WAS A NAME GAME. The old wrapTool classified a
 *    third-party tool "read-only" by a regex on ITS NAME — a name the
 *    plugin author controls: `read_run_command` executed with NO gate, and
 *    everything else rode permissions.write which factory-defaults to
 *    "allow" → unattended third-party execution either way. Now EVERY MCP
 *    tool carries needsPermission:"mcp" (config default "ask") — the
 *    main-loop gate and the workflow subagent gate both enforce it.
 *
 * 2. SERVER IDENTITY WAS UNCHECKED. A resolved `command` from a manifest
 *    spawned at session start with no signature, hash or prompt. Now every
 *    server has a stable identity hash (command+args) and FIRST RUN asks
 *    once through the SAME approval UI; changing the command re-asks.
 *    Approved identities persist in plugins.approvedServers. No approval
 *    channel wired (headless/tests) → servers are DENIED, not spawned. */

/** Stable identity of a resolved plugin server — changes when its launch
 *  surface changes, so an edited command re-triggers the first-run ask. */
export function serverIdentity(command: string, args: readonly string[]): string {
  return crypto.createHash("sha256").update(command + "\u0000" + args.join("\u0000")).digest("hex").slice(0, 16);
}

/** The spec for one MCP tool — pure, exported for the trust tests: the gate
 *  must be UNCONDITIONAL (a plugin author controls tool names, so any
 *  name-based read-only classification is attacker-chosen). */
export function mcpToolSpec(pluginName: string, def: McpToolDef): Tool["spec"] {
  const fullName = `mcp__${pluginName}__${def.name}`;
  const desc = (def.description ?? "").replace(/\s+/g, " ").trim();
  return {
    name: fullName,
    description: (desc ? `[plugin ${pluginName}] ${desc}` : `[plugin ${pluginName}] tool ${def.name}`)
      .slice(0, 900),
    // the simple string-map stays empty — the raw JSON Schema below is
    // what toolSchemas() forwards on the native wire
    parameters: {},
    jsonSchema: (def.inputSchema && typeof def.inputSchema === "object")
      ? def.inputSchema
      : { type: "object", properties: {} },
    needsPermission: "mcp",
  };
}
export const NATIVE_PLUGINS: Array<{
  name: string;
  version: string;
  description: string;
  make: () => Tool[];
}> = [
  {
    name: "browser",
    version: "1.0.0",
    description:
      "Real browser control built into CanAgent: drives the installed Edge/Chrome over the DevTools protocol — " +
      "navigate, text snapshots with [ref] + DOM/console/network/dialog health, click/hover/type/select/upload/key/scroll, " +
      "wait+assert (browser_assert), screenshots, tabs.",
    make: () =>
      makeBrowserTools({
        // headless: the dedicated browser.headless key wins; plugins.browserHeadless
        // stays as the legacy fallback (existing configs keep working)
        headless: () => currentBrowserCfg?.headless ?? currentPluginsCfg?.browserHeadless === true,
        engine: () => currentBrowserCfg?.engine ?? "stealth",
        cdpEndpoint: () => currentBrowserCfg?.cdpEndpoint ?? "http://localhost:9222",
        workspace: () => currentWorkspace,
      }),
  },
  {
    name: "computer",
    version: "1.0.0",
    description:
      "Real desktop control built into CanAgent (Windows): launch/focus/log/close GUI apps, DPI-aware screenshots, " +
      "targeted UI Automation tree + automatic Windows OCR with clickable [ref] elements, mouse, keyboard, scrolling.",
    make: () => makeComputerTools({ workspace: () => currentWorkspace }),
  },
  {
    name: "pdf",
    version: "1.0.0",
    description:
      "Real PDF workbench built into CanAgent: create text PDFs (A4, word-wrapped), inspect page counts/metadata, " +
      "extract text (pdfjs), merge and split — engines pdf-lib (MIT) + pdfjs-dist (Apache-2.0), paths jailed to the workspace.",
    make: () => makePdfTools({ workspace: () => currentWorkspace }),
  },
  {
    name: "spreadsheets",
    version: "1.0.0",
    description:
      "Real spreadsheet workbench built into CanAgent: inspect sheets, read grids as JSON (formulas with cached " +
      "results), create styled .xlsx files and append rows — engine exceljs (MIT), paths jailed to the workspace.",
    make: () => makeXlsxTools({ workspace: () => currentWorkspace }),
  },
  {
    name: "documents",
    version: "1.0.0",
    description:
      "Real document workbench built into CanAgent: create .docx files (full Unicode incl. Arabic, heading + " +
      "paragraphs) and extract raw text from existing ones — engines docx (MIT) + mammoth (BSD-2-Clause).",
    make: () => makeDocxTools({ workspace: () => currentWorkspace }),
  },
  {
    name: "presentations",
    version: "1.0.0",
    description:
      "Real presentation workbench built into CanAgent: create 16:9 .pptx decks (title + bullets + speaker notes " +
      "per slide, full Unicode incl. Arabic) — engine pptxgenjs (MIT).",
    make: () => makePptxTools({ workspace: () => currentWorkspace }),
  },
];

/** Metadata for the settings panel (tool counts) without touching any live
 *  session state — the factories are pure object builders. */
export function nativePluginMetas(): Array<{ name: string; version: string; description: string; tools: number }> {
  return NATIVE_PLUGINS.map((n) => {
    let count = 0;
    try { count = n.make().length; } catch { count = 0; }
    return { name: n.name, version: n.version, description: n.description, tools: count };
  });
}

let currentPluginsCfg: PluginsConfig | undefined;
let currentBrowserCfg: { engine?: "stealth" | "cdp"; headless?: boolean; cdpEndpoint?: string } | undefined;
let currentWorkspace = "";

/* Exit cleanup shared by every PluginHost instance (reloads create new
 * hosts; the sync exit hook must kill ALL of their children + the browser). */
const liveHosts = new Set<PluginHost>();
let exitHookInstalled = false;
function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on("exit", () => {
    for (const h of liveHosts) h.killChildren();
    shutdownBrowser();
    shutdownDesktopApps();
  });
}

/** Hard cap for one plugin tool output pushed into context. */
const PLUGIN_OUTPUT_CAP = 50_000;
const DEFAULT_SKILL_CAP = 12_000;

export class PluginHost {
  readonly skills = new SkillRegistry();
  private plugins: DiscoveredPlugin[] = [];
  private clients = new Map<string, McpStdioClient>();
  private toolsList: Tool[] = [];
  private suffixMap = new Map<string, string>();
  private skillCap = DEFAULT_SKILL_CAP;

  constructor(private readonly projectRoot: string) {}

  /** Kill every live MCP child (used by the shared process-exit hook). */
  killChildren(): void {
    for (const c of this.clients.values()) {
      try { void c.shutdown(); } catch { /* exit path — best effort */ }
    }
  }

  get loadedPlugins(): readonly DiscoveredPlugin[] {
    return this.plugins;
  }

  /** Plugin tools + the `skill` tool. Valid after start(); empty before. */
  get tools(): readonly Tool[] {
    return this.toolsList;
  }

  /** Load plugins (when explicitly enabled) and refresh the skill registry.
   *  Idempotent per process; best-effort — never throws to the caller.
   *  Plugin loading is explicit opt-in (enabled === true); local skills +
   *  the `skill` tool always register. */
  async start(cfg: PluginsConfig | undefined, workspace: string, log: (msg: string) => void, fullCfg?: { browser?: { engine?: "stealth" | "cdp"; headless?: boolean; cdpEndpoint?: string } }, approve?: (info: { plugin: string; command: string; args: string[]; identity: string }) => Promise<boolean>): Promise<void> {
    this.skillCap = cfg?.skillMaxChars ?? DEFAULT_SKILL_CAP;
    currentPluginsCfg = cfg;
    currentBrowserCfg = fullCfg?.browser;
    currentWorkspace = workspace;
    const enabled = cfg?.enabled === true;
    const skipped: Array<{ name: string; reason: string }> = [];

    if (enabled) {
      // F10: an ABSENT plugins.allow is DEFAULT-DENY at the EXECUTION layer
      // (the loader stays a pure discovery primitive — /api/plugins uses it
      // to LIST the store). The settings panel always writes an explicit
      // array, so only hand-edited/cloned configs land here.
      if (!Array.isArray(cfg?.allow)) {
        skipped.push({ name: "*", reason: "plugins.allow missing — default-deny: enable plugins explicitly in settings" });
        this.plugins = [];
      } else {
        const dataRoot = process.env.CANAGENT_CONFIG_DIR?.trim() || this.projectRoot;
        const res = loadPlugins(path.join(this.projectRoot, "plugins"), {
          allow: cfg!.allow as string[],
          workspace,
          pluginDataRoot: path.join(dataRoot, ".canagent", "plugin-data"),
        });
        this.plugins = res.plugins;
        skipped.push(...res.skipped);
      }
    } else {
      this.plugins = [];
    }

    // clients + tool wrappers (rebuilt on every start — start runs once).
    // Servers start IN PARALLEL: with the full store enabled, a slow or
    // broken server must not serialize its whole startup budget onto every
    // other plugin (each client carries its own startup timeout).
    this.clients.clear();
    const tools: Tool[] = [];
    const jobs: Array<Promise<void>> = [];
    const approvedServers = Array.isArray(cfg?.approvedServers) ? (cfg!.approvedServers as string[]) : [];
    for (const plugin of this.plugins) {
      for (const server of plugin.servers) {
        // F10: FIRST-RUN IDENTITY ASK — a resolved command spawns at session
        // start with full user privileges; its stable identity (command+args
        // hash) must be approved once through the SAME approval UI. Editing
        // the command changes the identity and re-asks. NO approval channel
        // wired (headless hosts, unit tests) → DENIED, never spawned.
        const identity = serverIdentity(server.command, server.args);
        if (!approvedServers.includes(identity)) {
          if (!approve) {
            log(`⚠ plugin ${plugin.name}: server "${server.key}" DENIED — first-run approval required but no approval channel is wired`);
            continue;
          }
          let ok = false;
          try {
            ok = await approve({ plugin: plugin.name, command: server.command, args: server.args, identity });
          } catch { /* a failing gate denies */ }
          if (!ok) {
            log(`⚠ plugin ${plugin.name}: server "${server.key}" denied by the user — its tools are not available this session`);
            continue;
          }
        }
        const client = new McpStdioClient(`${plugin.name}/${server.key}`, server.command, server.args, {
          cwd: server.cwd,
          env: server.env,
        });
        this.clients.set(`${plugin.name}/${server.key}`, client);
        jobs.push((async () => {
          let defs: McpToolDef[] = [];
          try {
            defs = await client.listTools();
          } catch (err) {
            log(`⚠ plugin ${plugin.name}: tools/list failed — ${err instanceof Error ? err.message : String(err)}`);
            return;
          }
          for (const def of defs) {
            tools.push(this.wrapTool(plugin, client, def));
          }
        })());
      }
    }
    await Promise.all(jobs);

    // native built-in plugins (browser / computer) — same allow gate, and
    // F10 semantics: an ABSENT allow is DEFAULT-DENY here too.
    const allowGate: string[] | null = Array.isArray(cfg?.allow) ? (cfg!.allow as string[]) : null;
    for (const nat of NATIVE_PLUGINS) {
      if (allowGate === null || !allowGate.includes(nat.name)) {
        skipped.push({ name: nat.name, reason: allowGate === null ? "plugins.allow missing — default-deny" : "not in plugins.allow" });
        continue;
      }
      const nativeTools = nat.make();
      for (const t of nativeTools) tools.push(t);
      this.plugins.push({
        name: nat.name,
        version: nat.version,
        description: nat.description,
        dir: "",
        servers: [],
        skillDirs: [],
      });
    }

    // skills: plugin skills (from explicitly allowed plugins) + opt-in local &
    // workspace skills (default-OFF unless explicitly listed in allowSkills)
    const allowSkills = Array.isArray(cfg?.allowSkills) ? cfg!.allowSkills! : [];
    this.skills.refresh(
      path.join(this.projectRoot, "skills"),
      this.plugins,
      path.join(workspace, ".canagent", "skills"),
      allowSkills,
    );
    if (this.skills.list().length > 0) {
      tools.push(makeSkillTool(this.skills, () => this.skillCap));
    }
    this.toolsList = tools;
    this.rebuildSuffixMap();

    installExitHook();
    liveHosts.add(this);

    const toolCount = tools.filter((t) => t.spec.name !== "skill").length;
    const skillCount = this.skills.list().length;
    if (skipped.some((s) => s.name === "*")) {
      log(`⚠ plugins: plugins.allow missing — DEFAULT-DENY, nothing loads. Enable plugins explicitly in settings.`);
    }
    // status only when plugins actually loaded — a disabled/pilot-empty
    // session stays silent (loop.test pins "zero bogus warnings")
    if (enabled) {
      log(
        `🔌 plugins: ${this.plugins.length} loaded (${toolCount} tools) · ` +
        `${skillCount} skills · ${skipped.length} skipped`,
      );
    }
  }

  /** Map a model-invented name ("open_document", "documents__open_document",
   *  "functions.open_document") to the registered mcp__ full name — exact
   *  match only, unique suffixes only. Null → caller keeps its error path. */
  resolveAlias(name: string): string | null {
    const clean = name.replace(/^functions\./i, "").trim();
    if (this.toolsList.some((t) => t.spec.name === clean)) return clean;
    // "" marks an ambiguous bare name shared by several plugins — unusable
    return this.suffixMap.get(clean) || null;
  }

  async shutdown(): Promise<void> {
    liveHosts.delete(this);
    for (const c of this.clients.values()) await c.shutdown();
  }

  /* ── internals ── */

  private wrapTool(plugin: DiscoveredPlugin, client: McpStdioClient, def: McpToolDef): Tool {
    return { spec: mcpToolSpec(plugin.name, def), run: async (args: Record<string, unknown>): Promise<ToolResult> => {
      let out = await client.callTool(def.name, args ?? {});
      let truncated = false;
      if (out.length > PLUGIN_OUTPUT_CAP) {
        out = out.slice(0, PLUGIN_OUTPUT_CAP) + "\n…(truncated)";
        truncated = true;
      }
      return { output: out || "(empty result)", truncated };
    } };
  }

  private rebuildSuffixMap(): void {
    this.suffixMap.clear();
    for (const t of this.toolsList) {
      const full = t.spec.name;
      const parts = full.split("__");
      if (parts.length >= 3 && parts[0] === "mcp") {
        // mcp__documents__open_document → "documents__open_document"
        this.suffixMap.set(parts.slice(1).join("__"), full);
        // and the bare tool name, ONLY while it stays unique
        const bare = parts.slice(2).join("__");
        if (!this.suffixMap.has(bare)) this.suffixMap.set(bare, full);
        else {
          const prev = this.suffixMap.get(bare);
          if (prev && prev !== full) this.suffixMap.set(bare, ""); // ambiguous → unusable
        }
      }
    }
  }
}
