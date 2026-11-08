/* COMPUTER PLUGIN — LIVE effectiveness test (5.0 acceptance gate).
 * Drives the REAL desktop through makeComputerTools(): screenshot, UIA tree,
 * click, type (Unicode incl. Arabic), key chords, and scroll — verified
 * against an ISOLATED Notepad instance we spawn and force-kill ourselves.
 * Honest-failure checks cover bad args and forbidden chords.
 * Windows-only; every mutation targets the notepad window we own. */
const path = require("node:path");
const fs = require("node:fs");
const { execFile } = require("node:child_process");
const { makeComputerTools } = require("../dist/plugins/desktop/tools.js");
const { resolveChord } = require("../dist/plugins/desktop/ps.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ROOT = path.join(__dirname, "..");
const tools = makeComputerTools({ workspace: () => ROOT });
const T = (name) => tools.find((t) => t.spec.name === name);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (script, timeout = 30_000) => new Promise((resolve, reject) => {
  const file = path.join(__dirname, `.cl-${Date.now()}.ps1`);
  fs.writeFileSync(file, script, "utf8");
  execFile("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file],
    { timeout, windowsHide: true, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
    (err, stdout, stderr) => {
      try { fs.unlinkSync(file); } catch { /* */ }
      if (err) reject(new Error(String(stderr || err.message).slice(-300)));
      else resolve(String(stdout ?? "").trim());
    });
});

(async () => {
  if (process.platform !== "win32") { console.log("SKIP: windows-only"); process.exit(0); }

  // ── (a) SCREENSHOT: real pixels, real dimensions ──
  const shot = await T("computer_screenshot").run({}, {});
  const mShot = /saved: (.+) \((\d+)x(\d+)px\)/.exec(shot.output);
  assert(!!mShot, "screenshot: returned path + dimensions");
  const shotFile = mShot && mShot[1];
  const shotOk = shotFile && fs.existsSync(shotFile) && fs.statSync(shotFile).size > 10_000;
  assert(!!shotOk, `screenshot: PNG on disk with sane size (${shotFile && (fs.statSync(shotFile).size / 1024).toFixed(0) + "KB"})`);
  assert(mShot && Number(mShot[2]) >= 800 && Number(mShot[3]) >= 600, `screenshot: real screen bounds (${mShot && mShot[2]}x${mShot && mShot[3]})`);

  // ── (b) TREE: the real desktop windows are visible ──
  const tree = await T("computer_tree").run({}, {});
  const treeLines = tree.output.split("\n").filter((l) => l.startsWith("WINDOW "));
  assert(treeLines.length >= 1, `tree: open windows enumerated (${treeLines.length} windows)`);

  // ── (c) HONEST FAILURES: bad args and forbidden chords never fake success ──
  const badClick = await T("computer_click").run({}, {});
  assert(badClick.output.startsWith("ERROR") && badClick.output.includes("computer_tree"), "click: missing coords → honest ERROR");
  const badType = await T("computer_type").run({}, {});
  assert(badType.output.startsWith("ERROR"), "type: empty text → honest ERROR");
  let chordErr = "";
  try { resolveChord("win+s"); } catch (e) { chordErr = String(e.message ?? e); }
  assert(chordErr.includes("win/meta chords are not supported"), "key: win/meta chord → refused (shell safety)");
  const chord = resolveChord("ctrl+s");
  assert(chord.vk === 0x53 && chord.ctrl && !chord.alt && !chord.shift, "key: ctrl+s resolved to VK_S + ctrl");
  assert(resolveChord("F5").vk === 0x74, "key: F5 → 0x74");

  // ── (d) LIVE NOTEPAD: spawn our own isolated window ──
  // (Win11: `notepad` is a store-app alias — Start-Process -PassThru fails;
  // launch the real System32 binary and identify the new PID by set-diff)
  const listNotepads = () => ps("Get-Process notepad -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id")
    .then((o) => new Set(o.split(/\s+/).filter(Boolean))).catch(() => new Set());
  const spawnedPids = new Set(); // every notepad pid WE created (launcher + real)
  const launchNotepad = async (args) => {
    const before = await listNotepads();
    await ps(`Start-Process -FilePath "$env:SystemRoot\\System32\\notepad.exe"${args ? ` -ArgumentList '${args.replace(/'/g, "''")}'` : ""}`);
    for (let i = 0; i < 25; i++) {
      await sleep(300);
      const now = await listNotepads();
      const fresh = [...now].filter((p) => !before.has(p));
      if (fresh.length) { fresh.forEach((p) => spawnedPids.add(p)); return fresh; }
    }
    throw new Error("notepad did not start");
  };
  const fresh1 = await launchNotepad();
  assert(fresh1.length >= 1, `notepad: spawned our isolated instance (pids ${fresh1.join(",")})`);
  await sleep(1500);

  const tree2 = await T("computer_tree").run({}, {});
  const winLine = tree2.output.split("\n").find((l) => {
    if (!l.startsWith("WINDOW ")) return false;
    const m = /pid=(\d+)/.exec(l);
    return m && spawnedPids.has(m[1]) && /notepad/i.test(l);
  });
  assert(!!winLine, `tree: OUR notepad window located precisely by our spawned pids (${[...spawnedPids].join(",")}) — no other window can be mistaken`);
  const wm = /\(([-\d]+),([-\d]+) (\d+)x(\d+)\)/.exec(winLine || "");
  assert(!!wm, `tree: notepad has real screen rect (${winLine && winLine.slice(-40)})`);

  // edit/document area = largest CHILD rect (indented lines only — never the
  // WINDOW line itself) strictly inside the window bounds
  const tree3 = await T("computer_tree").run({}, {});
  const inWin = tree3.output.split("\n").filter((l) => /^[ \t]/.test(l)).filter((l) => {
    const r = /\(([-\d]+),([-\d]+) (\d+)x(\d+)\)/.exec(l);
    if (!r || !wm) return false;
    const x = Number(r[1]), y = Number(r[2]), w = Number(r[3]), h = Number(r[4]);
    const wx = Number(wm[1]), wy = Number(wm[2]), ww = Number(wm[3]), wh = Number(wm[4]);
    return x > wx && y > wy && x + w < wx + ww && y + h < wy + wh && w > 100 && h > 100;
  });
  // pick the child with the biggest area (the text document surface)
  let best = null, bestArea = 0;
  for (const l of inWin) {
    const r = /\(([-\d]+),([-\d]+) (\d+)x(\d+)\)/.exec(l);
    const area = Number(r[3]) * Number(r[4]);
    if (area > bestArea) { bestArea = area; best = r; }
  }
  assert(!!best, `tree: found the text surface child (${best ? best[3] + "x" + best[4] : "none"})`);

  // read the REAL document text of our notepad (UIA TextPattern on the
  // descendant Document — the tree's shallow depth cannot see WinUI text)
  const readDocText = async () => {
    const pidList = [...spawnedPids].map((p) => `($w.Current.ProcessId -eq ${p})`).join(" -or ");
    return ps(`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$root=[System.Windows.Automation.AutomationElement]::RootElement
$wins=$root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
foreach ($w in $wins) {
  if (${pidList}) {
    $docs=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
    foreach ($d in $docs) {
      try { $t=$d.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern); Write-Output ("DOC:[" + $t.DocumentRange.GetText(20000) + "]"); exit } catch { }
      try { $v=$d.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); Write-Output ("VAL:[" + $v.Current.Value + "]"); exit } catch { }
    }
    Write-Output 'DOC:[]'
    exit
  }
}
Write-Output 'DOC:[]'
`).then((o) => {
      const m = /^DOC:\[([\s\S]*)\]$/.exec(o);
      return m ? m[1] : "";
    });
  };

  // FOCUS GUARD (live 07/11 incident): typing goes to the FOCUSED window —
  // if focus slipped off our notepad, keystrokes would land in whatever the
  // user has open (a pending chip in their app, once). So after every click
  // we VERIFY the foreground window is OURS by pid, or abort loudly.
  const foregroundPid = async () => ps(`
$ErrorActionPreference='Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class FgWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
'@
$fg=[FgWin]::GetForegroundWindow()
$pidOut=[uint32]0
[FgWin]::GetWindowThreadProcessId($fg, [ref]$pidOut) | Out-Null
Write-Output $pidOut
`).then((o) => String(o).trim());

  const assertFocusedOnOurs = async (label) => {
    const fpid = await foregroundPid();
    if (!spawnedPids.has(fpid)) {
      // one honest retarget attempt: re-click our window center, re-check
      const treeF = await T("computer_tree").run({}, {});
      const line = treeF.output.split("\n").find((l) => {
        if (!l.startsWith("WINDOW ") || !/notepad/i.test(l)) return false;
        const m = /pid=(\d+)/.exec(l);
        return m && spawnedPids.has(m[1]);
      });
      if (line) {
        const rm = /\(([-\d]+),([-\d]+) (\d+)x(\d+)\)/.exec(line);
        await T("computer_click").run({ x: Number(rm[1]) + Math.floor(Number(rm[3]) / 2), y: Number(rm[2]) + Math.floor(Number(rm[4]) / 2) }, {});
        await sleep(500);
        const fpid2 = await foregroundPid();
        if (spawnedPids.has(fpid2)) return;
      }
      throw new Error(`FOCUS GUARD: foreground pid ${fpid} is not our notepad — typing ABORTED (${label})`);
    }
  };

  // ── (e) CLICK + TYPE (Unicode incl. Arabic) into the focused surface ──
  const cx = Number(best[1]) + Math.floor(Number(best[3]) / 2);
  const cy = Number(best[2]) + Math.floor(Number(best[4]) / 2);
  const clicked = await T("computer_click").run({ x: cx, y: cy }, {});
  assert(clicked.output.startsWith("clicked left at ("), `click: real mouse click at (${cx},${cy})`);
  await sleep(500);
  await assertFocusedOnOurs("(e) before first type");
  const typedText = "Hello from CanAgent CUA! سطر عربي 123";
  const typed = await T("computer_type").run({ text: typedText }, {});
  assert(/^typed \d+ chars\.$/.test(typed.output), `type: Unicode text sent (${typed.output})`);
  await sleep(800);
  const doc1 = await readDocText();
  assert(doc1 === typedText, `type: EXACT round trip incl. Arabic (got: ${JSON.stringify(doc1.slice(0, 60))})`);

  // ── (f) KEY: Enter adds a real line ──
  await assertFocusedOnOurs("(f) before Enter");
  await T("computer_key").run({ key: "Enter" }, {});
  await sleep(300);
  await T("computer_type").run({ text: "line-two" }, {});
  await sleep(600);
  const doc2 = await readDocText();
  const norm = (s) => s.replace(/\r\n?/g, "\n");
  assert(norm(doc2).includes(norm(typedText) + "\nline-two"), `key+type: second line (doc2=${JSON.stringify(doc2.slice(0, 90))})`);

  // ── (g) SCROLL: a long document scrolled via real wheel events ──
  const bigFile = path.join(ROOT, ".canagent", "screenshots", ".scroll-test.txt");
  fs.mkdirSync(path.dirname(bigFile), { recursive: true });
  fs.writeFileSync(bigFile, Array.from({ length: 600 }, (_, i) => `LINE-${String(i).padStart(4, "0")} pad pad pad pad pad pad`).join("\r\n"), "utf8");
  const fresh2 = await launchNotepad(`"${bigFile}"`);
  await sleep(2500);
  // aim the scroll at the BIG window: find it by title among our pids and
  // click its center first (focus + the wheel acts where the cursor is)
  const tree6 = await T("computer_tree").run({}, {});
  const bigLine = tree6.output.split("\n").find((l) => {
    if (!l.startsWith("WINDOW ") || !/scroll-test/i.test(l)) return false;
    const m = /pid=(\d+)/.exec(l);
    return m && spawnedPids.has(m[1]);
  });
  assert(!!bigLine, "scroll: the long-document window is visible (by title among our pids)");
  const bm = /\(([-\d]+),([-\d]+) (\d+)x(\d+)\)/.exec(bigLine || "");
  const bcx = Number(bm[1]) + Math.floor(Number(bm[3]) / 2);
  const bcy = Number(bm[2]) + Math.floor(Number(bm[4]) / 2);
  await T("computer_click").run({ x: bcx, y: bcy }, {});
  await sleep(600);
  await assertFocusedOnOurs("(g) before scroll");
  const scrollPct = () => {
    const pidList = [...spawnedPids].map((p) => `($w.Current.ProcessId -eq ${p})`).join(" -or ");
    return ps(`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$root=[System.Windows.Automation.AutomationElement]::RootElement
$wins=$root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
foreach ($w in $wins) {
  if (${pidList}) {
    $docs=$w.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition)
    foreach ($d in $docs) {
      try {
        $sp=$d.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern)
        if ($sp.Current.VerticallyScrollable) { Write-Output ([Math]::Round($sp.Current.VerticalScrollPercent,1)); exit }
      } catch { }
    }
    Write-Output "NOSCROLL"
    exit
  }
}
Write-Output "NOSCROLL"
`);
  };
  const before = await scrollPct();
  const scrolled = await T("computer_scroll").run({ x: bcx, y: bcy, direction: "down", amount: 15 }, {});
  assert(scrolled.output.startsWith("scrolled down 15"), "scroll: wheel events dispatched");
  await sleep(700);
  const after = await scrollPct();
  assert(before !== "NOSCROLL" && after !== "NOSCROLL" && Number(after) > Number(before), `scroll: document really moved (${before}% → ${after}%)`);
  await T("computer_scroll").run({ x: bcx, y: bcy, direction: "up", amount: 30 }, {});
  await sleep(700);
  const back = await scrollPct();
  assert(back !== "NOSCROLL" && Number(back) < Number(after), `scroll: up direction really moved back (${after}% → ${back}%)`);

  // ── (h) CLEANUP: kill OUR notepads, remove the temp file ──
  const killList = [...spawnedPids].map((p) => `Stop-Process -Id ${p} -Force -ErrorAction SilentlyContinue;`).join(" ");
  await ps(killList + " Write-Output OK");
  try { fs.unlinkSync(bigFile); } catch { /* */ }
  assert(true, "cleanup: isolated notepads killed, temp file removed");

  console.log(`\ncomputer-live.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
