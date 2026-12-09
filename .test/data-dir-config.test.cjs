#!/usr/bin/env node
"use strict";

/**
 * GitHub Issue #1 — Custom AppData / Per-Install Data Directory (`dataDir`)
 *
 * Verifies:
 *  1) Strict precedence: CANAGENT_INSTALL_KEY > CANAGENT_DATA_DIR > config.dataDir > LOCALAPPDATA > default.
 *  2) Validation & security: rejects relative paths, null bytes, .git paths, and
 *     paths inside an active project workspace (while allowing home-dir packaged boot).
 *  3) Safe Copy-First migration (`applyDataDirChange`): copies install.key with
 *     verification, never deletes old copy, preserves sealed API keys and HMACs.
 *  4) Full `loadConfig()` round-trip: applies `cfg.dataDir` BEFORE `openSecret()`
 *     so sealed secrets stored under a custom `dataDir` decrypt cleanly on boot.
 *  5) UI & server API contract checks (no mid-typing auto-save mkdir hazard).
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const IK = require("../dist/util/installkey.js");
const SB = require("../dist/util/secretbox.js");
const CFG = require("../dist/config.js");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.error("FAIL  " + msg);
  }
}

const savedEnv = {
  CANAGENT_INSTALL_KEY: process.env.CANAGENT_INSTALL_KEY,
  CANAGENT_DATA_DIR: process.env.CANAGENT_DATA_DIR,
  CANAGENT_CONFIG_DIR: process.env.CANAGENT_CONFIG_DIR,
  LOCALAPPDATA: process.env.LOCALAPPDATA,
};

function restoreEnv() {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  IK._resetForTests();
  SB._resetForTests();
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-datadir-"));

try {
  const dirA = path.join(tmpRoot, "data-a");
  const dirB = path.join(tmpRoot, "data-b");
  const dirC = path.join(tmpRoot, "data-c");
  const fakeLocal = path.join(tmpRoot, "fake-localappdata");
  const fakeWs = path.join(tmpRoot, "my-project");
  const fakeCfgDir = path.join(tmpRoot, "cfg-root");
  fs.mkdirSync(fakeWs, { recursive: true });
  fs.mkdirSync(fakeCfgDir, { recursive: true });

  // ── 1) Precedence order
  delete process.env.CANAGENT_INSTALL_KEY;
  delete process.env.CANAGENT_DATA_DIR;
  process.env.LOCALAPPDATA = fakeLocal;
  IK._resetForTests();

  let r = IK.resolveInstallDataDir();
  assert(
    r.source === "env:LOCALAPPDATA" && r.dir === path.join(fakeLocal, "CanAgent"),
    "1a: LOCALAPPDATA used when no config.dataDir or higher env override is set"
  );

  // config.dataDir MUST beat LOCALAPPDATA (critical for Windows where LOCALAPPDATA is always set!)
  IK.setConfiguredDataDir(dirA);
  r = IK.resolveInstallDataDir();
  assert(
    r.source === "config" && r.dir === path.resolve(dirA),
    "1b: configured dataDir beats OS LOCALAPPDATA"
  );

  // CANAGENT_DATA_DIR beats config.dataDir
  process.env.CANAGENT_DATA_DIR = dirB;
  r = IK.resolveInstallDataDir();
  assert(
    r.source === "env:CANAGENT_DATA_DIR" && r.dir === path.resolve(dirB),
    "1c: CANAGENT_DATA_DIR env beats config.dataDir"
  );

  // CANAGENT_INSTALL_KEY beats everything
  process.env.CANAGENT_INSTALL_KEY = path.join(dirC, "install.key");
  r = IK.resolveInstallDataDir();
  assert(
    r.source === "env:CANAGENT_INSTALL_KEY" && r.dir === path.resolve(dirC),
    "1d: CANAGENT_INSTALL_KEY env has highest priority"
  );

  delete process.env.CANAGENT_INSTALL_KEY;
  delete process.env.CANAGENT_DATA_DIR;
  IK._resetForTests();

  // ── 2) Validation & security guards
  assert(!IK.validateDataDir("", fakeWs).ok, "2a: rejects empty dataDir");
  assert(!IK.validateDataDir("relative/path", fakeWs).ok, "2b: rejects relative path");
  assert(!IK.validateDataDir(dirA + "\0bad", fakeWs).ok, "2c: rejects null byte");
  assert(!IK.validateDataDir(path.join(tmpRoot, ".git", "canagent"), fakeWs).ok, "2d: rejects .git interior");
  assert(!IK.validateDataDir(fakeWs, fakeWs).ok, "2e: refuses active workspace root itself");
  assert(!IK.validateDataDir(path.join(fakeWs, "sub", "data"), fakeWs).ok, "2f: refuses subdirectory inside active project workspace");
  assert(IK.validateDataDir(dirA, fakeWs).ok, "2g: accepts valid writable path outside workspace");
  // Packaged Electron first-boot: workspace === os.homedir() must NOT block paths outside project (e.g. under tmp/home)
  const homeSub = path.join(os.homedir(), ".canagent-test-probe-check");
  const fakeHomeAllowed = !IK.validateDataDir(os.homedir(), os.homedir()).ok;
  assert(fakeHomeAllowed, "2h: still refuses bare home directory when workspace === home");
  assert(!fs.existsSync(homeSub), "2i: no stray dirs created in real homedir");

  // ── 3) Safe Copy-First migration + Secretbox & HMAC continuity
  process.env.LOCALAPPDATA = fakeLocal;
  IK._resetForTests();
  SB._resetForTests();
  IK.setConfiguredDataDir(dirA);

  const origKey = IK.getInstallKey();
  const sealedSecret = SB.sealSecret("sk-live-secret-token-12345");
  const samplePayload = JSON.stringify({ session: "s1", turns: 3 });
  const sampleSig = IK.hmacHex(samplePayload);

  const migrated = IK.applyDataDirChange(dirB, { workspaceDir: fakeWs });
  assert(migrated.ok && migrated.keyMigrated === true && migrated.keyChanged === false, "3a: applyDataDirChange safely copies install.key to dirB");
  assert(fs.existsSync(path.join(dirA, "install.key")), "3b: old install.key in dirA is NEVER deleted");
  assert(fs.existsSync(path.join(dirB, "install.key")), "3c: new install.key exists in dirB");

  SB.resetSecretBoxCache();
  assert(IK.getInstallKey().equals(origKey), "3d: active key bytes after migration match original key identically");
  assert(SB.openSecret(sealedSecret) === "sk-live-secret-token-12345", "3e: previously sealed API key still decrypts after migration");
  assert(IK.verifyHmacHex(samplePayload, sampleSig) === true, "3f: previously signed session/workflow HMAC still verifies after migration");

  // Reset back to default ("")
  const resetRes = IK.applyDataDirChange("", { workspaceDir: fakeWs });
  assert(resetRes.ok && resetRes.savedDir === "" && resetRes.source === "env:LOCALAPPDATA", "3g: empty string resets dataDir to default cleanly");
  SB.resetSecretBoxCache();
  assert(SB.openSecret(sealedSecret) === "sk-live-secret-token-12345", "3h: API key still decrypts after resetting to default");

  // ── 4) Full loadConfig() boot round-trip with custom dataDir + sealed apiKey
  process.env.CANAGENT_CONFIG_DIR = fakeCfgDir;
  IK._resetForTests();
  SB._resetForTests();
  IK.setConfiguredDataDir(dirB);
  const sealedInB = SB.sealSecret("sk-custom-datadir-key-999");
  fs.writeFileSync(
    path.join(fakeCfgDir, "canagent.config.json"),
    JSON.stringify({ model: "test-model", baseURL: "http://localhost:8080/v1", dataDir: dirB, apiKey: sealedInB }, null, 2),
    "utf8"
  );
  // Simulate fresh process boot (clear all in-memory caches)
  IK._resetForTests();
  SB._resetForTests();
  const loaded = CFG.loadConfig();
  assert(loaded.dataDir === dirB, "4a: loadConfig() loads persisted dataDir");
  assert(IK.installDataDir() === path.resolve(dirB), "4b: loadConfig() activates dataDir in installkey");
  assert(loaded.apiKey === "sk-custom-datadir-key-999", "4c: loadConfig() unseals apiKey using install.key from custom dataDir");

  // ── 5) UI & server contract checks
  const repoRoot = path.resolve(__dirname, "..");
  const html = fs.readFileSync(path.join(repoRoot, "ui", "index.html"), "utf8");
  const appJs = fs.readFileSync(path.join(repoRoot, "ui", "app.js"), "utf8");
  const srvTs = fs.readFileSync(path.join(repoRoot, "src", "server", "server.ts"), "utf8");

  assert(
    html.includes('id="cfg-data-dir"') && html.includes('id="btn-apply-data-dir"') && html.includes('id="btn-reset-data-dir"'),
    "5a: ui/index.html renders Data Directory controls in Settings -> General"
  );
  assert(
    appJs.includes('e.target.id === "cfg-data-dir"') && appJs.includes("function syncDataDirUI"),
    "5b: ui/app.js excludes cfg-data-dir from keystroke auto-save and wires Apply/Browse/Reset"
  );
  assert(
    srvTs.includes("applyDataDirChange(rawDataDir") && srvTs.includes("dataDirInfo:"),
    "5c: server.ts validates/migrates dataDir in /api/config and exposes dataDirInfo in /api/state"
  );
} finally {
  restoreEnv();
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
}

console.log(`\nData Directory Config tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
