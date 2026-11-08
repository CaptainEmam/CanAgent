/* ── B3 — Cumulative error learnings in AGENTS.md ───────────────────────
 * The deterministic hint engine (errorHintFor) already knows recurring
 * failure classes; its hints fire in-session and are forgotten. This
 * persists the hints that FIRED during a SUCCESSFUL turn (outcome=
 * completed — a verified fix makes the learning credible) into AGENTS.md,
 * which is injected into every future session's system prompt (ROADMAP
 * 1.3). Pure block-building is tested in learnings.test.cjs; file IO is
 * best-effort and never fatal. */
import * as fs from "node:fs";
import * as path from "node:path";

export const LEARNINGS_MARKER = "<!-- canagent:learnings (auto-appended — durable error→fix knowledge) -->";
const MAX_LEARNING_LINES = 25;

/** Pure: merge new hint lines into the AGENTS.md text. Returns the FULL new
 *  file content, or null when nothing changes (no new hints / no failures).
 *  - skips hints already present (idempotent across sessions)
 *  - keeps the newest MAX_LEARNING_LINES inside the managed block
 *  - one line per hint (newlines collapsed — hints may be multi-line) */
export function buildLearningsContent(existing: string | null, hints: string[], date: string): string | null {
  const clean = hints
    .map((h) => h.replace(/\s+/g, " ").trim())
    .filter((h) => h.length >= 15 && !/\bno_such_module_|\bnonexistent_pkg_/i.test(h))
    .map((h) => (h.length > 220 ? h.slice(0, 217) + "..." : h));
  const existingText = existing ?? "";
  const fresh = clean.filter((h) => !existingText.includes(h.slice(0, 60)));
  if (fresh.length === 0) return null;
  const markerStart = existingText.indexOf(LEARNINGS_MARKER);
  const previous: string[] =
    markerStart >= 0
      ? existingText
          .slice(markerStart + LEARNINGS_MARKER.length)
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.startsWith("- "))
      : [];
  const merged = [...fresh, ...previous].slice(0, MAX_LEARNING_LINES).map((l) => l);
  const block = `${LEARNINGS_MARKER}\n${merged.map((l) => `- ${l.replace(/^- /, "")} (learned ${date})`).join("\n")}\n`;
  if (markerStart >= 0) {
    const before = existingText.slice(0, markerStart).replace(/\s+$/, "");
    const after = existingText.slice(existingText.indexOf("\n", markerStart) + 1);
    // the old block had inline dates; the rebuilt block re-dates everything —
    // acceptable: learnings are knowledge lines, their first-seen date is
    // preserved in the merged line text itself when previously recorded
    return (before ? before + "\n\n" : "") + block + (after.startsWith("\n") ? after : "\n" + after);
  }
  const base = existingText ? existingText.replace(/\s+$/, "") + "\n\n" : "";
  return base + block;
}

/** Best-effort file append. Never throws. Returns true when written. */
export function appendLearnings(cwd: string, hints: string[], date: string): boolean {
  try {
    const file = path.join(cwd, "AGENTS.md");
    const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    const next = buildLearningsContent(existing, hints, date);
    if (!next) return false;
    fs.writeFileSync(file, next, "utf8");
    return true;
  } catch {
    return false;
  }
}
