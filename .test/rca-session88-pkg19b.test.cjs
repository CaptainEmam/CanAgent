/* Package 19 Phase B (TDD RED -> GREEN):
 * Deep RCA fix for `lintWindowsCommandWith` falsely rejecting legitimate
 * Windows `cmd.exe` `for /f "tokens=5" %a in ('netstat ...')` commands as
 * POSIX single-quoted arguments (FleetPulse v5 live run r42 @ 776.34s).
 *
 * Tests:
 *  1. MANDATORY POSITIVE: `for /f "tokens=5" %a in ('netstat -ano ^| findstr :8006') do echo %a`
 *     is NOT rejected by `lintWindowsCommand` and real `for /f ... in ('...')` executes
 *     cleanly on Windows cmd.exe via `bashTool`.
 *  2. POSITIVE: Safe `for /f` with `dir` and `tasklist` passes lint and bashguard (`allow`).
 *  3. SECURITY / NEGATIVE: Dangerous `for /f` commands (`del /f /q C:\*`, `format C:`)
 *     are strictly blocked by `classifyBashCommand` and `bashTool` (NEVER executed).
 *  4. REGRESSION: Genuine POSIX single-quoted arguments outside `for /f`
 *     (`echo 'hello'`, `python -c 'print(1)'`) are STILL rejected by `lintWindowsCommand`.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { lintWindowsCommand, TOOLS } = require("../dist/tools/index.js");
const { classifyBashCommand } = require("../dist/tools/bashguard.js");

let pass = 0;
let fail = 0;
const assert = (cond, msg) => {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
};

const bashTool = TOOLS.find((t) => t.spec.name === "bash");

(async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-pkg19b-"));
  const ctxDeny = { cwd: ws, approve: async () => false };

  try {
    /* ── 1) MANDATORY POSITIVE: for /f with netstat passes lint AND executes on Windows cmd.exe ── */
    {
      const netstatCmd = 'for /f "tokens=5" %a in (\'netstat -ano ^| findstr :8006\') do echo %a';
      const lintErr = lintWindowsCommand(netstatCmd);
      assert(
        lintErr === null,
        `MANDATORY POSITIVE: lintWindowsCommand accepts Windows cmd.exe for /f netstat command (err=${JSON.stringify(lintErr)})`,
      );

      if (process.platform === "win32") {
        let execOut = "";
        let execErr = "";
        try {
          const r = await bashTool.run({ command: 'for /f "tokens=1" %a in (\'echo OK_FOR_F\') do @echo GOT_%a' }, ctxDeny);
          execOut = r.output;
        } catch (e) {
          execErr = e instanceof Error ? e.message : String(e);
        }
        assert(
          !execErr && execOut.includes("GOT_OK_FOR_F") && /exit code:\s*0/i.test(execOut),
          `MANDATORY POSITIVE: real for /f ... in ('...') executes cleanly on Windows cmd.exe (err=${execErr}, out=${execOut.slice(0, 140)})`,
        );
      } else {
        assert(true, "non-Windows platform: skipped live cmd.exe exec");
      }
    }

    /* ── 2) POSITIVE: Safe for /f with dir and tasklist allowed ── */
    {
      const dirCmd = 'for /f "tokens=*" %a in (\'dir /b\') do echo %a';
      const tlCmd = 'for /f "tokens=1" %a in (\'tasklist /NH\') do echo %a';
      assert(
        lintWindowsCommand(dirCmd) === null && classifyBashCommand(dirCmd, ws).verdict === "allow",
        `positive: safe for /f with dir passes lint & bashguard (lint=${lintWindowsCommand(dirCmd)}, verdict=${classifyBashCommand(dirCmd, ws).verdict})`,
      );
      assert(
        lintWindowsCommand(tlCmd) === null && classifyBashCommand(tlCmd, ws).verdict === "allow",
        `positive: safe for /f with tasklist passes lint & bashguard (lint=${lintWindowsCommand(tlCmd)}, verdict=${classifyBashCommand(tlCmd, ws).verdict})`,
      );
    }

    /* ── 3) SECURITY / NEGATIVE: dangerous for /f commands (del /f /q C:\*, format C:) MUST be rejected ── */
    {
      const delCmd = 'for /f "tokens=*" %a in (\'del /f /q C:\\*\') do echo %a';
      const fmtCmd = 'for /f "tokens=*" %a in (\'format C:\') do echo %a';

      const delVerdict = classifyBashCommand(delCmd, ws);
      const fmtVerdict = classifyBashCommand(fmtCmd, ws);

      assert(
        delVerdict.verdict === "deny" || delVerdict.verdict === "ask",
        `security: for /f with 'del /f /q C:\\*' is blocked by bashguard (verdict=${delVerdict.verdict}, reason=${delVerdict.reason})`,
      );
      assert(
        fmtVerdict.verdict === "deny",
        `security: for /f with 'format C:' is denied by bashguard (verdict=${fmtVerdict.verdict}, reason=${fmtVerdict.reason})`,
      );

      // Verify bashTool refuses both when user does not approve!
      let delBlocked = false;
      try {
        const r = await bashTool.run({ command: delCmd }, ctxDeny);
        if (/BLOCKED|REJECTED|refused/i.test(r.output)) delBlocked = true;
      } catch {
        delBlocked = true;
      }
      let fmtBlocked = false;
      try {
        const r = await bashTool.run({ command: fmtCmd }, ctxDeny);
        if (/BLOCKED|REJECTED|refused/i.test(r.output)) fmtBlocked = true;
      } catch {
        fmtBlocked = true;
      }
      assert(delBlocked && fmtBlocked, `security: bashTool refuses both dangerous for /f commands (delBlocked=${delBlocked}, fmtBlocked=${fmtBlocked})`);
    }

    /* ── 4) REGRESSION: genuine POSIX single-quoted args outside for /f are STILL rejected ── */
    {
      const posix1 = lintWindowsCommand("echo 'hello world'");
      const posix2 = lintWindowsCommand("python -c 'print(1)'");
      assert(
        posix1 !== null && /single-quoted/i.test(posix1) && posix2 !== null && /single-quoted/i.test(posix2),
        `regression: genuine POSIX single-quoted args outside for /f still rejected (posix1=${Boolean(posix1)}, posix2=${Boolean(posix2)})`,
      );
    }
  } finally {
    try {
      fs.rmSync(ws, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  console.log(`\nrca-session88-pkg19b.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
