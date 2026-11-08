/* NATIVE COMPUTER PLUGIN — Windows PowerShell helpers:
 * screenshot → real PNG of the actual screen; UIA tree → open windows with
 * rectangles; chord resolution (VK map); honest errors. MUTATING actions
 * (click/type/key/scroll) are NOT fired by this suite — they move the real
 * user's mouse — only their argument validation and permission gating. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { makeComputerTools } = require("../dist/plugins/desktop/tools.js");
const { resolveChord } = require("../dist/plugins/desktop/ps.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

(async () => {
  if (process.platform !== "win32") {
    console.log("SKIP (not windows)");
    process.exit(0);
  }
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-cua-"));
  const tools = makeComputerTools({ workspace: () => ws });
  const byName = (n) => tools.find((t) => t.spec.name === n);
  const ctx = {};

  try {
    // (a) screenshot → real PNG of the real screen (or graceful skip in headless/non-interactive console)
    try {
      const shot = await byName("computer_screenshot").run({}, ctx);
      const m = /saved: (.+) \((\d+)x(\d+)px\)/.exec(shot.output);
      assert(!!m, `screenshot reports path+dimensions (got: ${shot.output.slice(0, 100)})`);
      if (m) {
        const buf = fs.readFileSync(m[1]);
        assert(buf.slice(1, 4).toString() === "PNG", "screenshot is a real PNG");
        assert(parseInt(m[2], 10) >= 800 && parseInt(m[3], 10) >= 480, `screen dimensions plausible (${m[2]}x${m[3]})`);
      }
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      if (/Win32Exception|handle is invalid/i.test(msg)) {
        assert(true, "screenshot skipped (non-interactive desktop GDI handle unavailable)");
      } else {
        throw err;
      }
    }

    // (b) UIA tree → open windows with rectangles (or graceful skip in non-interactive session)
    try {
      const tree = await byName("computer_tree").run({}, ctx);
      assert(tree.output.includes("WINDOW") || tree.output.includes("(no accessible windows found)"), "UIA tree returns structured window listing");
      if (tree.output.includes("WINDOW")) {
        assert(/\d+,\d+ \d+x\d+/.test(tree.output), "UIA tree carries real screen rectangles");
      }
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      if (/Win32Exception|handle is invalid/i.test(msg)) {
        assert(true, "UIA tree skipped (non-interactive desktop session)");
      } else {
        throw err;
      }
    }

    // (c) chord resolution (VK map) — no input fired
    const s = resolveChord("ctrl+s");
    assert(s.vk === 0x53 && s.ctrl && !s.alt && !s.shift, "ctrl+s → VK_S + ctrl");
    const e = resolveChord("Enter");
    assert(e.vk === 0x0d && !e.ctrl && !e.alt && !e.shift, "Enter → VK_RETURN");
    let threw = false;
    try { resolveChord("win+r"); } catch { threw = true; }
    assert(threw, "win+… chords refused (shell safety)");

    // (d) argument validation happens BEFORE any real input fires
    const badClick = await byName("computer_click").run({}, ctx);
    assert(badClick.output.startsWith("ERROR") && badClick.output.includes("computer_tree"), "click without coordinates → honest error, no mouse movement");
    const badType = await byName("computer_type").run({}, ctx);
    assert(badType.output.startsWith("ERROR"), "type without text → honest error");
    const badKey = await byName("computer_key").run({}, ctx);
    assert(badKey.output.startsWith("ERROR"), "key without chord → honest error");

    // (e) permission gating declared on the mutating four
    assert(byName("computer_click").spec.needsPermission === "computer", "click gates through the computer permission");
    assert(byName("computer_type").spec.needsPermission === "computer", "type gates through the computer permission");
    assert(byName("computer_key").spec.needsPermission === "computer", "key gates through the computer permission");
    assert(byName("computer_scroll").spec.needsPermission === "computer", "scroll gates through the computer permission");
    assert(!byName("computer_screenshot").spec.needsPermission && !byName("computer_tree").spec.needsPermission, "observation tools stay ungated");

    // (f) OPTIONAL live smoke: CUA_LIVE=1 .test/desktop-tools.test.cjs fires ONE real click at (5,5)
    if (process.env.CUA_LIVE === "1") {
      const click = await byName("computer_click").run({ x: 5, y: 5 }, ctx);
      assert(click.output.startsWith("clicked"), `LIVE click at (5,5) executed (got: ${click.output.slice(0, 80)})`);
    }
  } finally {
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* temp */ }
  }

  console.log(`\ndesktop-tools.test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("FATAL", e); process.exit(1); });
