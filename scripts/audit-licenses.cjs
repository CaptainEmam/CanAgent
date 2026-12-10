/* Automated license & third-party notices compliance auditor (AGENTS.md #1, #4, #5).
 * Verifies:
 *   1) Root LICENSE file exists.
 *   2) THIRD-PARTY-NOTICES.md classifies Node.js as shipped, documents the MIT
 *      election for jszip, and references THIRD-PARTY-INVENTORY.md.
 *   3) Every package in shipped trees (.tools/office-engines/node_modules and
 *      node_modules) carries an approved permissive license (or an explicitly
 *      audited MIT branch on a dual-licensed package); ZERO GPL-only/LGPL/AGPL.
 *   4) Every package in .tools/office-engines/node_modules (when present) is
 *      recorded in THIRD-PARTY-INVENTORY.md.
 *
 * Usage:
 *   node scripts/audit-licenses.cjs                   (audit mode, exits 1 on violation)
 *   node scripts/audit-licenses.cjs --write-inventory (regenerates THIRD-PARTY-INVENTORY.md) */
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

const ALLOWED_SINGLE = new Set([
  "MIT",
  "MIT/X11",
  "ISC",
  "Apache-2.0",
  "Apache 2.0",
  "BSD",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "Unlicense",
  "CC0-1.0",
  "CC-BY-4.0",
  "BlueOak-1.0.0",
  "Zlib",
  "WTFPL",
  "Python-2.0",
  "PSF-2.0",
]);

/** Explicit audited elections / legacy metadata overrides (pinned by package name). */
const AUDITED_OVERRIDES = {
  "jszip": {
    expectedRaw: "(MIT OR GPL-3.0-or-later)",
    elected: "MIT (elected from MIT OR GPL-3.0-or-later)",
  },
  "buffers": {
    expectedRaw: "UNKNOWN",
    elected: "MIT/X11 (legacy 2011 package.json omits license field; upstream substack/node-buffers is MIT/X11)",
  },
};

function normalizeLicenseField(pkg) {
  if (typeof pkg.license === "string" && pkg.license.trim()) return pkg.license.trim();
  if (pkg.license && typeof pkg.license === "object" && typeof pkg.license.type === "string") {
    return pkg.license.type.trim();
  }
  if (Array.isArray(pkg.licenses) && pkg.licenses.length) {
    return "(" + pkg.licenses.map((l) => (typeof l === "string" ? l : l && l.type ? l.type : "UNKNOWN")).join(" OR ") + ")";
  }
  return "UNKNOWN";
}

/** Check if an SPDX expression is permissively compliant (no GPL-only/LGPL/AGPL/SSPL). */
function evaluateLicense(name, rawLicense) {
  const override = AUDITED_OVERRIDES[name];
  if (override && rawLicense === override.expectedRaw) {
    return { ok: true, effective: override.elected };
  }
  const clean = rawLicense.replace(/^\(+|\)+$/g, "").trim();
  if (ALLOWED_SINGLE.has(clean)) {
    return { ok: true, effective: clean };
  }
  // Dual-licensed `A OR B`: compliant ONLY if at least one branch is strictly permissive
  if (/\s+OR\s+/i.test(clean) && !/\s+AND\s+/i.test(clean)) {
    const branches = clean.split(/\s+OR\s+/i).map((b) => b.replace(/^\(+|\)+$/g, "").trim());
    const permissive = branches.find((b) => ALLOWED_SINGLE.has(b));
    if (permissive) {
      return { ok: true, effective: `${permissive} (elected from ${rawLicense})` };
    }
  }
  // Conjunctive `A AND B`: compliant ONLY if EVERY branch is strictly permissive
  if (/\s+AND\s+/i.test(clean) && !/\s+OR\s+/i.test(clean)) {
    const branches = clean.split(/\s+AND\s+/i).map((b) => b.replace(/^\(+|\)+$/g, "").trim());
    if (branches.every((b) => ALLOWED_SINGLE.has(b))) {
      return { ok: true, effective: clean };
    }
  }
  return { ok: false, effective: rawLicense };
}

function scanNodeModules(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (entry.name.startsWith("@")) {
      const scopeDir = path.join(dir, entry.name);
      for (const sub of fs.readdirSync(scopeDir, { withFileTypes: true })) {
        if (!sub.isDirectory()) continue;
        const pkgFile = path.join(scopeDir, sub.name, "package.json");
        if (!fs.existsSync(pkgFile)) continue;
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
          results.push({
            name: pkg.name || `${entry.name}/${sub.name}`,
            version: pkg.version || "0.0.0",
            rawLicense: normalizeLicenseField(pkg),
          });
        } catch {
          results.push({ name: `${entry.name}/${sub.name}`, version: "?", rawLicense: "PARSE_ERROR" });
        }
      }
    } else {
      const pkgFile = path.join(dir, entry.name, "package.json");
      if (!fs.existsSync(pkgFile)) continue;
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
        results.push({
          name: pkg.name || entry.name,
          version: pkg.version || "0.0.0",
          rawLicense: normalizeLicenseField(pkg),
        });
      } catch {
        results.push({ name: entry.name, version: "?", rawLicense: "PARSE_ERROR" });
      }
    }
  }
  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}

function renderInventoryMarkdown(pkgs) {
  const lines = [
    "# THIRD-PARTY TRANSITIVE INVENTORY — CanAgent",
    "",
    "Auto-generated inventory of shipped third-party packages bundled in",
    "`.tools/office-engines/node_modules/` (loaded at runtime by the built-in",
    "`docx`, `xlsx`, `pptx`, `pdf`, and terminal engines). Verified automatically",
    "by `npm run audit:licenses` (`scripts/audit-licenses.cjs`).",
    "",
    `- **Total packages**: ${pkgs.length}`,
    "- **Policy**: Permissive licenses only (MIT / Apache-2.0 / BSD / ISC / 0BSD / Zlib / Unlicense / BlueOak-1.0.0). Zero GPL-only, LGPL, or AGPL dependencies.",
    "- **Dual-license election**: `jszip` (`MIT OR GPL-3.0-or-later`) is used strictly under the **MIT** license.",
    "",
    "| Package | Version | Effective License |",
    "|---|---|---|",
  ];
  for (const p of pkgs) {
    const ev = evaluateLicense(p.name, p.rawLicense);
    lines.push(`| \`${p.name}\` | ${p.version} | ${ev.effective} |`);
  }
  lines.push("");
  return lines.join("\n");
}

function runAudit(rootDir = ROOT, opts = {}) {
  const errors = [];
  const licensePath = path.join(rootDir, "LICENSE");
  const noticesPath = path.join(rootDir, "THIRD-PARTY-NOTICES.md");
  const inventoryPath = path.join(rootDir, "THIRD-PARTY-INVENTORY.md");

  if (!fs.existsSync(licensePath) || fs.readFileSync(licensePath, "utf8").trim().length < 50) {
    errors.push("Missing or empty root LICENSE file.");
  }

  if (!fs.existsSync(noticesPath)) {
    errors.push("Missing THIRD-PARTY-NOTICES.md.");
  } else {
    const notices = fs.readFileSync(noticesPath, "utf8");
    const devSectionMatch = /##\s+Toolchain\s*\(development-time only[\s\S]*?(?=\n##\s|$)/i.exec(notices);
    const devSection = devSectionMatch ? devSectionMatch[0] : "";
    if (!/###\s*Node\.js/i.test(notices) || /Node\.js/i.test(devSection)) {
      errors.push("THIRD-PARTY-NOTICES.md must classify Node.js as a shipped runtime (not development-time only).");
    }
    if (!/jszip/i.test(notices) || !/MIT\s+(?:branch|license)/i.test(notices)) {
      errors.push("THIRD-PARTY-NOTICES.md must explicitly document jszip and the MIT license election.");
    }
    if (!notices.includes("THIRD-PARTY-INVENTORY.md")) {
      errors.push("THIRD-PARTY-NOTICES.md must reference THIRD-PARTY-INVENTORY.md.");
    }
  }

  const officeDir = path.join(rootDir, ".tools", "office-engines", "node_modules");
  const nmDir = path.join(rootDir, "node_modules");
  const officePkgs = scanNodeModules(officeDir);
  const nmPkgs = scanNodeModules(nmDir);

  if (opts.writeInventory) {
    const sourcePkgs = officePkgs.length ? officePkgs : nmPkgs;
    fs.writeFileSync(inventoryPath, renderInventoryMarkdown(sourcePkgs), "utf8");
  }

  for (const [label, list] of [
    [".tools/office-engines/node_modules", officePkgs],
    ["node_modules", nmPkgs],
  ]) {
    for (const p of list) {
      const ev = evaluateLicense(p.name, p.rawLicense);
      if (!ev.ok) {
        errors.push(`Disallowed/unreviewed license in ${label}: ${p.name}@${p.version} -> ${p.rawLicense}`);
      }
    }
  }

  if (!fs.existsSync(inventoryPath)) {
    errors.push("Missing THIRD-PARTY-INVENTORY.md (run `node scripts/audit-licenses.cjs --write-inventory`).");
  } else if (officePkgs.length > 0) {
    const invText = fs.readFileSync(inventoryPath, "utf8");
    const missing = officePkgs.filter((p) => !invText.includes(`\`${p.name}\``));
    if (missing.length > 0) {
      errors.push(
        `THIRD-PARTY-INVENTORY.md is missing ${missing.length} shipped package(s) from .tools/office-engines/node_modules: ` +
          missing.slice(0, 8).map((m) => m.name).join(", "),
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    counts: { officeEngines: officePkgs.length, nodeModules: nmPkgs.length },
  };
}

if (require.main === module) {
  const writeInv = process.argv.includes("--write-inventory");
  const res = runAudit(ROOT, { writeInventory: writeInv });
  if (res.ok) {
    console.log(
      `LICENSE AUDIT OK (office-engines=${res.counts.officeEngines}, node_modules=${res.counts.nodeModules}, violations=0)`,
    );
    process.exit(0);
  } else {
    console.error("LICENSE AUDIT FAILED:");
    for (const e of res.errors) console.error("  - " + e);
    process.exit(1);
  }
}

module.exports = { runAudit, evaluateLicense, scanNodeModules };
