/**
 * Workspace mapping, project-memory (AGENTS.md), smart-tool probing, and
 * prompt/compaction text utilities extracted from agent.ts in Phase 3.
 */
import fs from "node:fs";
import path from "node:path";
import type { ChatMessage } from "../providers/openai";

const AGENTS_MEMORY_CAP = 4000;

export function readAgentsMemory(cwd: string): string {
  try {
    const p = path.join(cwd, "AGENTS.md");
    if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return "";
    let text = fs.readFileSync(p, "utf8").trim();
    if (!text) return "";
    if (text.length > AGENTS_MEMORY_CAP) {
      text = text.slice(0, AGENTS_MEMORY_CAP) + "\n…(truncated — keep AGENTS.md under ~100 lines)";
    }
    return `\n\n# PROJECT MEMORY (AGENTS.md — auto-injected from the workspace root; update it with write/edit when you learn something durable)\n${text}`;
  } catch {
    return "";
  }
}

const WMAP_MAX_CHARS = 6000;
const WMAP_MAX_DEPTH = 6;
const WMAP_MAX_SIGS = 120;
const WMAP_EXCLUDES = new Set([
  "node_modules", "__pycache__", ".venv", "venv", ".git", ".canagent", ".sessions",
  ".pytest_cache", ".mypy_cache", ".history", ".trash", "dist", "build", ".idea", ".vscode", ".run",
]);
const WMAP_CODE_EXT = /\.(py|ts|tsx|js|jsx|mjs|cjs|go|rs|java|rb|php|cs)$/i;

function wmapSignature(dir: string, name: string): string {
  try {
    const p = path.join(dir, name);
    if (fs.statSync(p).size > 200_000) return "";
    const fd = fs.openSync(p, "r");
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, 8192, 0);
    fs.closeSync(fd);
    const head = buf.toString("utf8", 0, n);
    const imports: string[] = [];
    const defs: string[] = [];
    const isPy = /\.py$/i.test(name);
    for (const line of head.split("\n")) {
      const t = line.trim();
      if (isPy) {
        let m = /^from\s+([\w.]+)/.exec(t) || /^import\s+([\w.]+)/.exec(t);
        if (m && imports.length < 3) imports.push(m[1].split(".")[0]);
        m = /^(?:async\s+)?def\s+(\w+)/.exec(t) || /^class\s+(\w+)/.exec(t);
        if (m && defs.length < 8) defs.push(m[1]);
      } else {
        let m = /^import\s+.*from\s+['"]([^'"]+)/.exec(t) || /^const\s+.*=\s*require\(['"]([^'"]+)/.exec(t);
        if (m && imports.length < 3) imports.push(m[1].split("/").pop()!.replace(/\W/g, ""));
        m = /^export\s+(?:default\s+)?(?:class|function|const|async function)\s+(\w+)/.exec(t);
        if (m && defs.length < 8) defs.push(m[1]);
      }
      if (imports.length >= 3 && defs.length >= 8) break;
    }
    const parts: string[] = [];
    if (imports.length) parts.push(`imports: ${imports.join(",")}`);
    if (defs.length) parts.push(`${isPy ? "defs" : "exports"}: ${defs.join(",")}`);
    if (!parts.length) return "";
    const sig = ` — ${parts.join(" | ")}`;
    return sig.length > 180 ? sig.slice(0, 177) + "…" : sig;
  } catch {
    return "";
  }
}

export function buildWorkspaceMap(
  cwd: string,
  sessionFiles?: ReadonlyMap<string, "created" | "edited">,
): string {
  let outLen = 0;
  let truncated = false;
  let sigBudget = WMAP_MAX_SIGS;
  let hasPreExistingCode = false;
  const hasSessionScope = Boolean(sessionFiles && sessionFiles.size > 0);
  const lines: string[] = [];
  const push = (line: string): boolean => {
    if (outLen + line.length > WMAP_MAX_CHARS) { truncated = true; return false; }
    lines.push(line);
    outLen += line.length + 1;
    return true;
  };
  const walk = (dir: string, prefix: string, depth: number): void => {
    if (depth > WMAP_MAX_DEPTH) { truncated = true; return; }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (WMAP_EXCLUDES.has(e.name)) continue;
        if (!push(`${prefix}${e.name}/`)) return;
        walk(path.join(dir, e.name), `${prefix}  `, depth + 1);
        if (truncated && outLen > WMAP_MAX_CHARS - 200) return;
      } else if (e.isFile()) {
        if (e.name.endsWith(".bak") || /\.task$/.test(e.name) || /^__canagent_pyrun_/.test(e.name)) continue;
        const rel = path.relative(cwd, path.join(dir, e.name)).replace(/\\/g, "/");
        const inSession = hasSessionScope && sessionFiles!.has(rel);
        if (hasSessionScope && !inSession && WMAP_CODE_EXT.test(e.name)) hasPreExistingCode = true;
        const tag = inSession ? " [this session]" : "";
        let sig = "";
        if (sigBudget > 0 && WMAP_CODE_EXT.test(e.name) && !/\.min\.|package-lock/.test(e.name)) {
          sig = wmapSignature(dir, e.name);
          if (sig) sigBudget--;
        }
        if (!push(`${prefix}${e.name}${tag}${sig}`)) return;
      }
    }
  };
  walk(cwd, "", 0);
  if (!lines.length) return "\n\n# WORKSPACE MAP\n(empty workspace — no files yet)";
  let out = lines.join("\n");
  if (truncated) out += "\n(+ entries beyond the map cap — use list/walk for the full detail)";
  const scopeNote = hasSessionScope && hasPreExistingCode
    ? "; files tagged [this session] belong to your current task — ignore untagged leftover files/tests from older projects"
    : "";
  return `\n\n# WORKSPACE MAP (auto-generated THIS round — structure ground truth; for file CONTENT use read${scopeNote})\n${out}`;
}

/** Fast, bounded workspace probe used by `toolProfile: "smart"` to decide
 *  whether specialized tools (`pyrun`, `ast_read`/`find_symbol`/`find_references`)
 *  should be advertised on the wire. Always fast (<2ms, depth <= 2, capped). */
export function probeSmartWorkspace(cwd: string): { isPython: boolean; isLargeCode: boolean } {
  const IGNORE = new Set([".git", "node_modules", ".canagent", ".sessions", "__pycache__", ".venv", "venv", "dist", "build"]);
  const CODE_EXTS = new Set([".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".go", ".rs", ".java", ".cs", ".cpp", ".c"]);
  let isPython = false;
  let codeFiles = 0;
  let hasHugeFile = false;

  const walkShallow = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (codeFiles > 14 && isPython && hasHugeFile) return;
      const name = e.name;
      if (IGNORE.has(name)) continue;
      const full = path.join(dir, name);
      if (e.isDirectory()) {
        if (depth < 2) walkShallow(full, depth + 1);
        continue;
      }
      const low = name.toLowerCase();
      if (low === "pyproject.toml" || low === "requirements.txt" || low === "setup.py" || low === "pipfile" || low.endsWith(".py")) {
        isPython = true;
      }
      const ext = path.extname(low);
      if (CODE_EXTS.has(ext)) {
        codeFiles++;
        if (!hasHugeFile) {
          try {
            if (fs.statSync(full).size > 28_000) hasHugeFile = true;
          } catch { /* ignore */ }
        }
      }
    }
  };
  if (cwd) walkShallow(cwd, 0);
  return { isPython, isLargeCode: codeFiles > 12 || hasHugeFile };
}

export const DUPLICATE_FEEDBACK =
  "ERROR: you just issued the SAME tool call that already failed in this same reply (blocked automatically).\n" +
  "Repeating an identical call can NEVER succeed. Change strategy NOW:\n" +
  "- \"oldString not found\" → the text you gave is not in the file. READ the exact region first, then make the edit on a SMALLER unique snippet.\n" +
  "- \"oldString and newString are identical\" → your edit does nothing; you must write ACTUAL different new text.\n" +
  "- \"File not found\" → the PATH is wrong. Run a listing first (e.g. `dir /s /b *.py`) and use the real path from its output.\n" +
  "Do not re-issue the same call. Different approach, or stop and ask the user.";

export const DUPLICATE_SUCCESS_FEEDBACK =
  "ERROR: you just issued the SAME tool call that ALREADY RAN and SUCCEEDED earlier (blocked automatically).\n" +
  "Repeating a successful call adds nothing:\n" +
  "- pip install → packages are already installed; go straight to writing the code files and running the tests.\n" +
  "- read/list/walk → you already have the previous output above; use THAT information instead of re-reading.\n" +
  "Proceed with the NEXT uncompleted step of your plan.";

export const CHURN_PAUSE = (file: string): string =>
  "PAUSE: your last 3 write/edit rounds on \"" + file + "\" ran WITHOUT a passing verification in between — writes \"succeeding\" is not progress.\n" +
  "Run ONE decisive diagnostic NOW (bash) and READ its real output. " +
  "If it passes, the task is DONE — reply with your final summary instead of writing again. " +
  "The next edit must target the exact file:line:field that diagnostic names — any further unchanged-strategy edit is churn.\n" +
  "SCOPE (item 4): verify the REQUESTED property ONLY. A failure that existed BEFORE your change is REPORTED in your summary as a pre-existing failure — do NOT fix it and do NOT alter unrelated user code.";

export const COMPACT_SYSTEM =
  "You compact a coding-agent transcript into a compact STATE LEDGER that a future agent instance will continue from.\n" +
  "Output EXACTLY these five sections, one line each (max 3 lines for FILES), written in the SAME language the END USER wrote in (Arabic if the user wrote Arabic — section labels stay English):\n" +
  "OBJECTIVE: <what the user originally asked for>\n" +
  "FILES: <each file path + its state: created/edited/verified/test-RED>\n" +
  "DECISIONS: <firm choices: architecture, commands that work, constraints>\n" +
  "OPEN ISSUES: <the latest error and what was being attempted>\n" +
  "NEXT STEP: <the single next concrete action>\n" +
  "Hard limits: under 1500 characters total. NEVER invent facts absent from the transcript. No preamble, no closing remarks — the ledger only.";

export function lastRealUserText(history: Array<{ role: string; content: string }>): string {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m.role !== "user") continue;
    const c = m.content;
    if (c.startsWith("<mresult") || c.startsWith("[")) continue;
    return c;
  }
  return "";
}

export function langTail(history: Array<{ role: string; content: string }>): string {
  const last = lastRealUserText(history);
  const arabic = /[\u0600-\u06FF]/.test(last);
  return arabic
    ? "\n\n[language law] Mirror the user's language: the user's latest message is in ARABIC — write your plan fields, narration, and final reply in ARABIC. English system notices never change your reply language."
    : "\n\n[language law] Mirror the user's language: the user's latest message is in ENGLISH — write ALL reasoning, plan fields, narration, and your final reply in ENGLISH ONLY.";
}

export function droppedTranscript(dropped: ChatMessage[]): string {
  const parts: string[] = [];
  let total = 0;
  for (const m of dropped) {
    let line = `[${m.role}] ` + m.content.replace(/\s+/g, " ").trim();
    if (line.length > 300) line = line.slice(0, 300) + "…";
    total += line.length;
    if (total > 12_000) { parts.push("(transcript truncated)"); break; }
    parts.push(line);
  }
  return parts.join("\n");
}

export function normPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

/** Canonical automated harness notice formatter (single prefix owner). */
export function harnessNotice(
  tag: string,
  body: string,
  history?: Array<{ role: string; content: string }>,
): string {
  const prefix = `[system harness notice: automated guard, NOT user text] [${tag}] `;
  return history ? prefix + body + langTail(history) : prefix + body;
}
