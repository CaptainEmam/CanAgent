import path from "node:path";

let workspaceOverride: string | null = null;

/** Set an explicit workspace folder (server mode / --dir). */
export function setWorkspace(dir: string): void {
  const abs = path.resolve(dir);
  const stat = require("node:fs").statSync(abs);
  if (!stat.isDirectory()) throw new Error(`not a directory: ${abs}`);
  workspaceOverride = abs;
}

/** Project root = directory the CLI launched from, unless overridden. */
export function getCwd(): string {
  return workspaceOverride ?? process.cwd();
}

/** Ensure paths we print are relative & slash-normalized. */
export function prettyPath(p: string): string {
  const rel = path.relative(getCwd(), p);
  if (!rel || rel.startsWith("..")) return p;
  return rel.replace(/\\/g, "/");
}
