/* ═══════════════════════════════════════════════════════════════════════════
 * CanAgent — Model-Agnostic Task Plan Canonicalizer & Boundary-Safe Matcher
 * Normalizes ANY LLM's free-form `plan.files` output (colons, em-dashes,
 * hyphens, checkboxes, markdown bold/code, tree glyphs, comma lists, arrays,
 * folder header lines like `project: foo/`) into a single canonical format
 * (`path: status`) and matches relative/absolute/subfolder paths safely.
 * Author: CanAgent
 * ═══════════════════════════════════════════════════════════════════════════ */

export interface PlanFileEntry {
  path: string;   // Clean workspace-relative display path (e.g. "engine/activations.py")
  key: string;    // Lowercased normalized match key
  status: string; // Canonical status ("pending" | "in_progress" | "created" | "edited" | "done" | "verified" | error string)
}

const KNOWN_EXTENSIONLESS =
  /^(?:makefile|dockerfile|procfile|license|readme|gemfile|rakefile|vagrantfile|jenkinsfile|caddyfile|cmakelists|justfile|taskfile|brewfile|pipfile|authors|notice|changelog)$/i;

const HEADER_WORDS =
  /^(?:project|root|dir|directory|folder|workspace|package|files|structure|layout|module|app|repo|repository|tree)$/i;

const PLACEHOLDER_ISSUE_RE =
  /^(?:none(?:\s+yet|\s+so\s+far|\s+currently)?|n\/a|null|nil|no(?:\s+(?:open\s+|blocking\s+|current\s+)?issues?(?:\s+yet)?)?|nothing(?:\s+yet)?|empty|-+|—+|لا\s*يوجد(?:\s+حالياً|\s+حاليًا|\s+بعد)?|لا)\.?\s*$/i;

const TERMINAL_DONE_RE = /^(?:verified|done|pass(?:ed)?|complete(?:d)?|finished)$/i;
const SKIPPED_REMOVED_RE = /^(?:skipped|removed|omitted|dropped|merged|consolidated|n\/a)$/i;

/** Strip workspace prefix + markdown/list decorations from a raw file path. */
export function normalizePlanPath(raw: string, workspace?: string): string {
  let s = String(raw || "")
    .trim()
    // Tree-drawing glyphs (├──, └──, │)
    .replace(/^[│├└─┬┼┌┐┘┴\s]+/, "")
    // List bullets (-, *, •, +) and numbered markers (1., 2))
    .replace(/^[-*•+]+\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    // Markdown task checkboxes ([ ], [x], [✓])
    .replace(/^\[[^\]]*\]\s*/, "")
    // Surrounding backticks / quotes / single-star italics
    .replace(/^[`"']+|[`"']+$/g, "")
    // Symmetric Markdown bold ONLY (**...** or __...__) — preserves Python dunder
    // filenames like __init__.py and __main__.py (Package 12 Phase B)
    .replace(/^\*\*(.+)\*\*$/, "$1")
    .replace(/^__(.+)__$/, "$1")
    .replace(/^\*(.+)\*$/, "$1")
    .replace(/^[`"']+|[`"']+$/g, "")
    .trim()
    .replace(/\\/g, "/");
  if (!s || /^[-*•.,:;_\s]+$/.test(s)) return "";
  if (workspace) {
    const ws = String(workspace).trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (ws && s.toLowerCase().startsWith(ws.toLowerCase() + "/")) {
      s = s.slice(ws.length + 1);
    }
  }
  return s.replace(/^\.\//, "").trim();
}

export function normalizeOpenIssueText(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s || PLACEHOLDER_ISSUE_RE.test(s)) return "";
  return s;
}

/** Find the earliest description/status separator AFTER index 1 (preserving Windows drive letters like C:\). */
function splitPathAndRest(chunk: string): { rawPath: string; rest: string } {
  const s = chunk.trim();
  let bestIdx = -1;
  let bestLen = 0;

  // 1) Colon separator (not a Windows drive letter like C:\ or C:/)
  for (let i = 2; i < s.length; i++) {
    if (s[i] === ":") {
      const next = s[i + 1] ?? "";
      if (next !== "\\" && next !== "/") {
        bestIdx = i;
        bestLen = 1;
        break;
      }
    }
  }

  // 2) Spaced dash / em-dash / en-dash / pipe (preserves hyphenated paths like my-app/foo-bar.py)
  const dashMatch = /\s+(?:—|–|-|\|)\s+/.exec(s);
  if (dashMatch && dashMatch.index > 1 && (bestIdx < 0 || dashMatch.index < bestIdx)) {
    bestIdx = dashMatch.index;
    bestLen = dashMatch[0].length;
  }

  // 3) Trailing parenthetical status/description: `app/main.py (pending)`
  const parenMatch = /\s+\(([^)]*)\)\s*$/.exec(s);
  if (parenMatch && parenMatch.index > 1 && (bestIdx < 0 || parenMatch.index < bestIdx)) {
    return {
      rawPath: s.slice(0, parenMatch.index).trim(),
      rest: parenMatch[1].trim(),
    };
  }

  if (bestIdx > 1) {
    return {
      rawPath: s.slice(0, bestIdx).trim(),
      rest: s.slice(bestIdx + bestLen).trim(),
    };
  }
  return { rawPath: s, rest: "" };
}

function isLikelyFilePath(cleanPath: string, rest: string): boolean {
  if (!cleanPath) return false;
  if (cleanPath.endsWith("/")) return false; // directory entry
  if (/\s/.test(cleanPath) && !cleanPath.includes("/") && !/\.[a-z0-9]{1,8}$/i.test(cleanPath)) {
    return false; // prose sentence, not a filename
  }
  // Filter header lines like `project: neural_network_studio/` or `root: app/`
  if (HEADER_WORDS.test(cleanPath) && (rest.endsWith("/") || !cleanPath.includes("."))) {
    return false;
  }
  const base = cleanPath.split("/").pop() || "";
  if (!base || /^\d+(?:\.\d+)+$/.test(base)) return false;
  // Require either a file extension (foo.py, .env, .gitignore) or a known extensionless filename
  if (base.includes(".") || KNOWN_EXTENSIONLESS.test(base)) return true;
  return false;
}

function looksLikePlanItemStart(segment: string, workspace?: string): boolean {
  const stripped = segment
    .trim()
    .replace(/^[│├└─┬┼┌┐┘┴\s]+/, "")
    .replace(/^[-*•+]+\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/^\[[^\]]*\]\s*/, "")
    .trim();
  if (!stripped || /^[-*•.,:;_\s]+$/.test(stripped)) return false;
  const { rawPath, rest } = splitPathAndRest(stripped);
  const clean = normalizePlanPath(rawPath, workspace);
  return isLikelyFilePath(clean, rest);
}

/** Split comma-separated file entries (`a.txt: pending, b.py: pending`,
 *  `a.py (pending), b.py (done)`, `a.py, b.py`) while preserving prose commas
 *  inside descriptions (`app.py: login, auth, signup`). */
function expandCommaEntries(chunk: string, workspace?: string): string[] {
  if (!chunk.includes(",")) return [chunk];
  const rawParts = chunk.split(",").map((p) => p.trim()).filter(Boolean);
  if (rawParts.length <= 1 || !looksLikePlanItemStart(rawParts[0], workspace)) return [chunk];
  const merged: string[] = [rawParts[0]];
  let splitCount = 0;
  for (let i = 1; i < rawParts.length; i++) {
    if (looksLikePlanItemStart(rawParts[i], workspace)) {
      merged.push(rawParts[i]);
      splitCount++;
    } else {
      merged[merged.length - 1] += ", " + rawParts[i];
    }
  }
  return splitCount > 0 ? merged : [chunk];
}

function canonicalizeStatus(rest: string, checkboxDone: boolean): string {
  const r = String(rest || "").trim();
  const low = r.toLowerCase();
  if (/(?:fail|red|error|broken|blocked)/i.test(low)) return r;
  if (/^(?:skipped|removed|omitted|dropped|merged|consolidated|n\/a)\b/i.test(low)) {
    return /^removed\b/i.test(low) ? "removed" : "skipped";
  }
  if (checkboxDone || /^(?:verified|done|pass(?:ed)?|complete(?:d)?|finished)\b/i.test(low)) {
    return /^done\b/i.test(low) ? "done" : "verified";
  }
  if (/^(?:in[_ -]?progress|working|editing|writing|running|active|fixing)\b/i.test(low)) {
    return "in_progress";
  }
  if (/^(?:created|added)\b/i.test(low)) return "created";
  if (/^(?:edited|updated|modified|written)\b/i.test(low)) return "edited";
  return "pending";
}

/** Parse ANY model's `plan.files` (string or string[]) into clean, deduplicated PlanFileEntry[].
 *  Package 12 Phase B: supports indented multi-level directory trees via a path
 *  stack (e.g. `app/` -> `  models/` -> `    __init__.py: pending`) while
 *  preserving flat (unindented) plans identically and keying `byKey` strictly
 *  by normalized full path so same-basename files in different folders never merge. */
export function parseCanonicalPlanFiles(rawFiles: unknown, workspace?: string): PlanFileEntry[] {
  let text = "";
  if (Array.isArray(rawFiles)) {
    text = rawFiles.map((x) => String(x ?? "")).filter((x) => x.trim()).join("\n");
  } else if (typeof rawFiles === "string") {
    text = rawFiles;
  }
  if (!text.trim()) return [];

  // Split by newlines FIRST to preserve per-line indentation for nested trees,
  // then split semicolons and commas inside each line (legacy flat compatibility).
  const rawLines = text.split(/\r?\n/);
  const dirStack: Array<{ indent: number; dir: string }> = [];
  const entries: PlanFileEntry[] = [];
  const byKey = new Map<string, number>();

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) continue;
    const expandedTabs = rawLine.replace(/\t/g, "  ");
    const indent = (/^(\s*)/.exec(expandedTabs)?.[1] ?? "").length;
    const semiChunks = rawLine.split(";").map((c) => c.trim()).filter(Boolean);

    for (const semi of semiChunks) {
      const expanded = expandCommaEntries(semi, workspace);
      for (const chunk of expanded) {
        // Detect markdown checkbox completion before stripping decorations
        const strippedLead = chunk
          .replace(/^[│├└─┬┼┌┐┘┴\s]+/, "")
          .replace(/^[-*•+]+\s+/, "")
          .replace(/^\d+[.)]\s+/, "");
        const cbMatch = /^\[([xX✓✔])\]\s*/.exec(strippedLead);
        const checkboxDone = Boolean(cbMatch);
        const withoutCb = strippedLead.replace(/^\[[^\]]*\]\s*/, "").trim();
        if (!withoutCb || /^[-*•.,:;_\s]+$/.test(withoutCb)) continue;

        const { rawPath, rest } = splitPathAndRest(withoutCb);
        let cleanPath = normalizePlanPath(rawPath, workspace);
        if (!cleanPath) continue;

        // Pop any directory stack entries at the same or deeper indentation
        while (dirStack.length > 0 && dirStack[dirStack.length - 1].indent >= indent) {
          dirStack.pop();
        }

        // Directory header line (ends with `/`) → push onto path stack
        if (cleanPath.endsWith("/")) {
          const cleanDir = cleanPath.replace(/\/+$/, "");
          if (cleanDir) {
            const parent = dirStack.length > 0 ? dirStack[dirStack.length - 1].dir : "";
            const fullDir =
              parent && !cleanDir.toLowerCase().startsWith(parent.toLowerCase() + "/")
                ? `${parent}/${cleanDir}`
                : cleanDir;
            dirStack.push({ indent, dir: fullDir });
          }
          continue;
        }

        if (!isLikelyFilePath(cleanPath, rest)) continue;

        // If indented under a directory on the stack, join with parent full path
        if (dirStack.length > 0) {
          const parent = dirStack[dirStack.length - 1].dir;
          if (parent && !cleanPath.toLowerCase().startsWith(parent.toLowerCase() + "/")) {
            cleanPath = `${parent}/${cleanPath}`;
          }
        }

        const status = canonicalizeStatus(rest, checkboxDone);
        // Full-path deduplication key (never merges same-basename files in different folders)
        const key = cleanPath.toLowerCase();
        const item: PlanFileEntry = { path: cleanPath, key, status };
        if (byKey.has(key)) {
          entries[byKey.get(key)!] = item;
        } else {
          byKey.set(key, entries.length);
          entries.push(item);
        }
      }
    }
  }
  return entries;
}

export function formatCanonicalPlanFiles(entries: PlanFileEntry[]): string {
  return entries.map((e) => `${e.path}: ${e.status}`).join("\n");
}

/** Boundary-safe path match:
 *  1) Exact normalized relative path (`engine/activations.py === engine/activations.py`)
 *  2) Subfolder-prefixed write (`neural_network_studio/engine/activations.py` ends with `/engine/activations.py`)
 *  3) Reverse suffix match when plan includes project prefix and target has a dir segment or unique basename. */
export function matchesPlanEntry(
  planKey: string,
  targetKey: string,
  basenameCounts: Map<string, number>,
): boolean {
  if (!planKey || !targetKey) return false;
  if (targetKey === planKey) return true;
  if (targetKey.endsWith("/" + planKey)) return true;
  if (planKey.endsWith("/" + targetKey)) {
    if (targetKey.includes("/")) return true;
    const base = targetKey.split("/").pop() || "";
    if (base && (basenameCounts.get(base) ?? 0) === 1) return true;
  }
  return false;
}

export function isSkippedOrRemovedStatus(status: string): boolean {
  return SKIPPED_REMOVED_RE.test(String(status || "").trim());
}

export function isTerminalDoneStatus(status: string): boolean {
  const s = String(status || "").trim();
  return TERMINAL_DONE_RE.test(s) || SKIPPED_REMOVED_RE.test(s);
}
