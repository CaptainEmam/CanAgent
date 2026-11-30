/* Dual-path TypeScript build & typecheck runner for CanAgent.
 * Primary path: vendored `.tools/typescript` + `.tools/node-types` (offline-safe).
 * Clean-clone / CI fallback: `node_modules/typescript` + `node_modules/@types/node`.
 * Usage:
 *   node scripts/build.cjs          (compile src/ -> dist/)
 *   node scripts/build.cjs --noEmit (strict typecheck only) */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const extraArgs = process.argv.slice(2);

const vendoredTsc = path.join(ROOT, ".tools", "typescript", "bin", "tsc");
const vendoredTypes = path.join(ROOT, ".tools", "node-types");
const nmTsc = path.join(ROOT, "node_modules", "typescript", "bin", "tsc");

let tscPath = null;
let tscArgs = [];

if (fs.existsSync(vendoredTsc)) {
  tscPath = vendoredTsc;
  if (fs.existsSync(vendoredTypes)) {
    tscArgs = ["--typeRoots", vendoredTypes, "--types", "node"];
  }
} else if (fs.existsSync(nmTsc)) {
  tscPath = nmTsc;
} else {
  console.error(
    "ERROR: TypeScript compiler not found.\n" +
      "  Expected either vendored .tools/typescript/bin/tsc or node_modules/typescript/bin/tsc.\n" +
      "  Run `npm install` on a clean clone to install devDependencies (typescript + @types/node).",
  );
  process.exit(1);
}

const r = spawnSync(process.execPath, [tscPath, ...tscArgs, ...extraArgs], {
  cwd: ROOT,
  stdio: "inherit",
});

process.exit(typeof r.status === "number" ? r.status : 1);
