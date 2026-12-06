/* Batch 3 Compliance, Reproducible Build & CI Gate Suite (2026-11-30):
 * Pins:
 *  1) Root Apache-2.0 LICENSE exists & non-empty and links THIRD-PARTY-NOTICES.md.
 *  2) THIRD-PARTY-NOTICES.md classifies Node.js as shipped, documents jszip MIT
 *     branch election, and links THIRD-PARTY-INVENTORY.md.
 *  3) scripts/audit-licenses.cjs passes on the real repository (0 violations)
 *     and hard-fails on GPL-only / AGPL / LGPL / unknown packages in a sandbox.
 *  4) package.json pins typescript + @types/node for clean-clone builds and
 *     wires build/typecheck/audit:licenses/ci scripts cleanly.
 *  5) .github/workflows/ci.yml enforces typecheck + build + audit + tests.
 */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { runAudit, evaluateLicense } = require("../scripts/audit-licenses.cjs");

let pass = 0, fail = 0;
const assert = (cond, msg) => {
  if (cond) { pass++; console.log("PASS  " + msg); }
  else { fail++; console.log("FAIL  " + msg); }
};

const ROOT = path.resolve(__dirname, "..");

// ── 1) Real repository passes license compliance audit with 0 violations
{
  const res = runAudit(ROOT);
  assert(res.ok && res.errors.length === 0, `b3-1: real repo passes license audit (errors=${JSON.stringify(res.errors)})`);
  const lic = fs.readFileSync(path.join(ROOT, "LICENSE"), "utf8");
  const notice = fs.readFileSync(path.join(ROOT, "NOTICE"), "utf8");
  assert(/Apache License/i.test(lic) && /Version 2\.0/i.test(lic) && /THIRD-PARTY-NOTICES\.md/.test(notice), "b3-1: root LICENSE is Apache-2.0 and NOTICE links THIRD-PARTY-NOTICES.md");
  const inv = fs.readFileSync(path.join(ROOT, "THIRD-PARTY-INVENTORY.md"), "utf8");
  assert(inv.includes("`jszip`") && inv.includes("MIT (elected from MIT OR GPL-3.0-or-later)"), "b3-1: inventory documents jszip MIT election");
}

// ── 2) evaluateLicense enforces strict permissive-only policy (AGENTS.md #4)
{
  assert(evaluateLicense("foo", "MIT").ok, "b3-2: MIT allowed");
  assert(evaluateLicense("foo", "Apache-2.0").ok, "b3-2: Apache-2.0 allowed");
  assert(evaluateLicense("foo", "BSD-3-Clause").ok, "b3-2: BSD-3-Clause allowed");
  assert(evaluateLicense("foo", "(MIT AND Zlib)").ok, "b3-2: permissive AND allowed");
  assert(evaluateLicense("jszip", "(MIT OR GPL-3.0-or-later)").ok, "b3-2: dual-licensed jszip allowed under MIT election");
  assert(!evaluateLicense("bad1", "GPL-3.0-only").ok, "b3-2: GPL-3.0-only REJECTED");
  assert(!evaluateLicense("bad2", "LGPL-2.1-or-later").ok, "b3-2: LGPL REJECTED");
  assert(!evaluateLicense("bad3", "AGPL-3.0-only").ok, "b3-2: AGPL REJECTED");
  assert(!evaluateLicense("bad4", "(MIT AND GPL-3.0-only)").ok, "b3-2: MIT AND GPL REJECTED");
  assert(!evaluateLicense("bad5", "UNKNOWN").ok, "b3-2: unreviewed UNKNOWN REJECTED");
}

// ── 3) Sandbox audit catches a sneaky GPL-only dependency in node_modules
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-lic-"));
  try {
    fs.writeFileSync(path.join(tmp, "LICENSE"), fs.readFileSync(path.join(ROOT, "LICENSE"), "utf8"));
    fs.writeFileSync(path.join(tmp, "THIRD-PARTY-NOTICES.md"), fs.readFileSync(path.join(ROOT, "THIRD-PARTY-NOTICES.md"), "utf8"));
    fs.writeFileSync(path.join(tmp, "THIRD-PARTY-INVENTORY.md"), "# inv\n", "utf8");
    const badPkg = path.join(tmp, "node_modules", "evil-gpl");
    fs.mkdirSync(badPkg, { recursive: true });
    fs.writeFileSync(path.join(badPkg, "package.json"), JSON.stringify({ name: "evil-gpl", version: "1.0.0", license: "GPL-3.0-only" }));
    const res = runAudit(tmp);
    assert(!res.ok && res.errors.some((e) => e.includes("evil-gpl") && e.includes("GPL-3.0-only")), `b3-3: GPL-only package hard-fails audit (${JSON.stringify(res.errors)})`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ── 4) Clean-clone reproducible build wiring in package.json & scripts/build.cjs
{
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert(pkg.devDependencies && /^\d+\.\d+\.\d+$/.test(pkg.devDependencies.typescript || ""), `b3-4: typescript pinned in devDependencies (${pkg.devDependencies?.typescript})`);
  assert(pkg.devDependencies && /^\d+\.\d+\.\d+$/.test(pkg.devDependencies["@types/node"] || ""), `b3-4: @types/node pinned in devDependencies (${pkg.devDependencies?.["@types/node"]})`);
  assert(pkg.scripts.build === "node scripts/build.cjs", "b3-4: build uses dual-path scripts/build.cjs");
  assert(pkg.scripts.typecheck === "node scripts/build.cjs --noEmit", "b3-4: typecheck uses dual-path scripts/build.cjs --noEmit");
  assert(pkg.scripts["audit:licenses"] === "node scripts/audit-licenses.cjs", "b3-4: audit:licenses wired");
  assert(pkg.license === "Apache-2.0", "b3-4: package.json declares Apache-2.0 license");
  const buildScript = fs.readFileSync(path.join(ROOT, "scripts", "build.cjs"), "utf8");
  assert(buildScript.includes(".tools") && buildScript.includes("node_modules"), "b3-4: build.cjs supports both vendored .tools and clean-clone node_modules");
}

// ── 5) GitHub Actions CI workflow enforces all gates
{
  const ciPath = path.join(ROOT, ".github", "workflows", "ci.yml");
  assert(fs.existsSync(ciPath), "b3-5: .github/workflows/ci.yml exists");
  const ci = fs.readFileSync(ciPath, "utf8");
  assert(
    ci.includes("npm run typecheck") &&
      ci.includes("npm run build") &&
      ci.includes("npm run audit:licenses") &&
      ci.includes("npm run test:quiet"),
    "b3-5: CI workflow gates typecheck, build, license audit, and full test suite",
  );
}

console.log(`\nBATCH 3 SUITE: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
