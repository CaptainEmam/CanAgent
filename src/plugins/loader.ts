/* ── PLUGIN SYSTEM — schema/manifest loader ────────────────────────────
 * Walks the plugin store (plugins/<name>/<version>/, a ZCode cache layout)
 * and reads each plugin's manifest (.zcode-plugin/plugin.json, falling back
 * to the .claude-plugin shim). Plugins do NOT declare agent tools in the
 * manifest — their executable surface is MCP servers (inline `mcpServers`
 * or a sibling `.mcp.json`). This loader resolves those servers to concrete
 * spawn specs and discovers skills/ directories for the skill system.
 *
 * Two manifest realities are normalized here:
 *  1. The ZCode-host bootstrap (command = ZCode.exe + `__zcode-plugin-host`
 *     + server path) is rewritten to a plain `node <server.mjs>` spawn —
 *     the bundled servers are standalone (verified live: zero electron
 *     references, only ZCODE_WORKSPACE_ROOT is read).
 *  2. Template variables (${ZCODE_PLUGIN_ROOT}, ${ZCODE_PROJECT_DIR},
 *     ${ZCODE_PLUGIN_DATA}) are expanded to this runtime's real paths.
 * Pilot scope: stdio servers only; http MCP (auth-gated) is a later phase. */

import fs from "node:fs";
import path from "node:path";

export interface McpServerDef {
  type?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  url?: string;
  timeoutMs?: number;
  enabled?: boolean;
  [k: string]: unknown;
}

export interface PluginManifest {
  name?: string;
  version?: string;
  description?: string;
  skills?: string;
  commands?: string;
  agents?: string;
  mcpServers?: Record<string, McpServerDef>;
  [k: string]: unknown;
}

export interface ResolvedServer {
  key: string;
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface DiscoveredPlugin {
  name: string;
  version: string;
  description: string;
  /** Version directory (the plugin payload root). */
  dir: string;
  servers: ResolvedServer[];
  /** Directories of skills/<skill> that contain a SKILL.md. */
  skillDirs: string[];
}

export interface LoadResult {
  plugins: DiscoveredPlugin[];
  skipped: Array<{ name: string; reason: string }>;
}

export interface LoadOptions {
  /** PRESENT array = the absolute allow list (even empty → nothing loads);
   *  absent/undefined = every discovered plugin. The settings panel always
   *  writes an explicit array. */
  allow?: string[];
  workspace: string;
  /** Per-plugin writable data dir root (expands ${ZCODE_PLUGIN_DATA}). */
  pluginDataRoot?: string;
}

function readJson(file: string, parseErrors?: string[]): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch (e) {
    // a PRESENT-but-corrupt manifest must be distinguishable from an absent
    // one — otherwise the plugin vanishes with "no manifest" as the reason
    if (parseErrors && fs.existsSync(file)) {
      parseErrors.push(`${path.basename(file)}: ${String((e as Error)?.message ?? e)}`);
    }
    return null;
  }
}

/** Compare dotted numeric versions ("0.10.0" > "0.9.1"). Non-numeric parts
 *  fall back to string compare — good enough for cache layout picking. */
function newerVersion(a: string, b: string): boolean {
  const pa = a.split(".");
  const pb = b.split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = parseInt(pa[i] ?? "0", 10);
    const nb = parseInt(pb[i] ?? "0", 10);
    if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na > nb;
    if ((pa[i] ?? "") !== (pb[i] ?? "")) return (pa[i] ?? "") > (pb[i] ?? "");
  }
  return false;
}

function expandTemplate(value: string, vars: Record<string, string>): string {
  return value.replace(/\$\{([A-Z_]+)\}/g, (whole, key: string) => vars[key] ?? whole);
}

/** F10: code-injection & host-override env keys never reach a plugin server
 *  — filtered at resolve time (the primary door) and RE-filtered at spawn
 *  time by mcp.ts's childEnv (defense in depth). */
export const BLOCKED_ENV = /^(?:ELECTRON_RUN_AS_NODE|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_.*|PYTHONPATH|PYTHONSTARTUP|PYTHONHOME|PATH|PATHEXT|COMSPEC)$/i;

/** Rewrite a manifest server def into a concrete spawn spec for THIS runtime. */
function resolveServer(
  key: string,
  def: McpServerDef,
  pluginDir: string,
  pluginName: string,
  opts: LoadOptions,
): ResolvedServer | { error: string } {
  if (def.type === "http" || (!def.command && def.url)) {
    return { error: "http MCP server (unsupported in this phase)" };
  }
  if (def.enabled === false) return { error: "disabled in manifest" };
  if (typeof def.command !== "string" || !def.command) return { error: "no command" };

  const vars: Record<string, string> = {
    ZCODE_PLUGIN_ROOT: pluginDir,
    ZCODE_PROJECT_DIR: opts.workspace,
    ZCODE_PLUGIN_DATA: path.join(opts.pluginDataRoot ?? path.join(pluginDir, ".data"), pluginName),
    ZCODE_PLUGIN_ID: `${pluginName}@local`,
  };

  let command = def.command;
  let args = (def.args ?? []).map((a) => expandTemplate(String(a), vars));

  // ZCode-host bootstrap → plain node on the bundled server. The host arg
  // shape is: <zcode.cjs> __zcode-plugin-host <path/to/dist/server.mjs>.
  if (/__zcode-plugin-host/.test(args.join(" "))) {
    const serverPath = [...args].reverse().find((a) => /\.(mjs|cjs|js)$/i.test(a));
    if (!serverPath) return { error: "__zcode-plugin-host bootstrap without a server path" };
    command = process.execPath;
    args = [serverPath];
  } else if (/(^|\\|\/)node(\.exe)?$/i.test(command)) {
    // bare `node` → THIS runtime's node (the bundled v22 when run via it)
    command = process.execPath;
  }
  if (/\$\{/.test(command)) command = expandTemplate(command, vars);

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(def.env ?? {})) {
    if (BLOCKED_ENV.test(k)) continue; // block code-injection & host-override env keys
    env[k] = expandTemplate(String(v), vars);
  }
  env.ZCODE_PLUGIN_ID = vars.ZCODE_PLUGIN_ID;

  const cwdRaw = typeof def.cwd === "string" && def.cwd ? def.cwd : "${ZCODE_PROJECT_DIR}";
  const cwd = expandTemplate(cwdRaw, vars);

  return { key, command, args, cwd, env };
}

function discoverSkillDirs(pluginDir: string, manifest: PluginManifest): string[] {
  const skillsDir = typeof manifest.skills === "string" && manifest.skills
    ? path.resolve(pluginDir, manifest.skills)
    : path.join(pluginDir, "skills");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(skillsDir, e.name, "SKILL.md")))
    .map((e) => path.join(skillsDir, e.name));
}

/** Discover plugins under pluginsRoot and resolve their stdio servers.
 *  Never throws — every per-plugin failure becomes a `skipped` entry. */
export function loadPlugins(pluginsRoot: string, opts: LoadOptions): LoadResult {
  const result: LoadResult = { plugins: [], skipped: [] };
  let names: string[];
  try {
    names = fs.readdirSync(pluginsRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith("."))
      .map((e) => e.name);
  } catch (err) {
    result.skipped.push({ name: "*", reason: `plugins root unreadable: ${String(err)}` });
    return result;
  }

  for (const name of names) {
    try {
      const pluginRoot = path.join(pluginsRoot, name);
      const versions = fs.readdirSync(pluginRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory() && /^\d+(\.\d+)*$/.test(e.name))
        .map((e) => e.name);
      if (!versions.length) {
        result.skipped.push({ name, reason: "no version directories" });
        continue;
      }
      const version = versions.reduce((best, v) => (newerVersion(v, best) ? v : best), versions[0]);
      const dir = path.join(pluginRoot, version);

      const manifestErrors: string[] = [];
      const raw =
        readJson(path.join(dir, ".canagent-plugin", "plugin.json"), manifestErrors) ??
        readJson(path.join(dir, ".zcode-plugin", "plugin.json"), manifestErrors) ??
        readJson(path.join(dir, ".claude-plugin", "plugin.json"), manifestErrors) ??
        readJson(path.join(dir, "manifest.json"), manifestErrors);
      if (!raw) {
        result.skipped.push({ name, reason: manifestErrors.length ? `corrupt manifest — ${manifestErrors[0]}` : "no plugin.json manifest" });
        continue;
      }
      const manifest = raw as unknown as PluginManifest;

      // allow-list (panel gate). SEMANTICS: an PRESENT allow array is the
      // absolute truth — even empty ([] = nothing loads, exactly what the
      // settings panel writes when every checkbox is off); an ABSENT allow
      // (undefined) = every discovered plugin (backward compat).
      if (Array.isArray(opts.allow) && !opts.allow.includes(name)) {
        result.skipped.push({ name, reason: "not in plugins.allow" });
        continue;
      }

      // mcpServers: inline, else .mcp.json sibling
      let serversRaw = manifest.mcpServers;
      if (!serversRaw) {
        const mcpJson = readJson(path.join(dir, ".mcp.json")) as { mcpServers?: Record<string, McpServerDef> } | null;
        serversRaw = mcpJson?.mcpServers;
      }
      const servers: ResolvedServer[] = [];
      for (const [key, def] of Object.entries(serversRaw ?? {})) {
        const resolved = resolveServer(key, def, dir, name, opts);
        if ("error" in resolved) {
          result.skipped.push({ name: `${name}/${key}`, reason: resolved.error });
        } else {
          servers.push(resolved);
        }
      }

      // A plugin that offers NOTHING to this runtime (no usable stdio
      // server, no skills — e.g. a pure-http plugin) is recorded as skipped
      // instead of polluting the loaded list as an empty shell.
      const skillDirs = discoverSkillDirs(dir, manifest);
      if (!servers.length && !skillDirs.length) {
        result.skipped.push({ name, reason: "no stdio servers or skills usable by this runtime" });
        continue;
      }

      result.plugins.push({
        name,
        version,
        description: String(manifest.description ?? ""),
        dir,
        servers,
        skillDirs,
      });
    } catch (err) {
      result.skipped.push({ name, reason: String(err) });
    }
  }
  return result;
}
