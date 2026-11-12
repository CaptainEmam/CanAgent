/* F14 regression (production hardening 2026-11-12): the SHELL-FOCUS gate.
 * Real keystrokes into a focused terminal/Run dialog ARE command execution
 * on the user's machine — computer_type and computer_key(Enter) now ask
 * through the SAME approval UI whenever the focused window classifies as a
 * shell, re-verify focus right before acting, and refuse on refusal or on
 * a post-approval focus change.
 * The classifier + focused-window reading are pure/observational — tested
 * here over dist (one LIVE focused-window read on Windows; read-only). */
const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const { isShellFocus, psFocusedWindow } = require("../dist/plugins/desktop/ps.js");

let fails = 0;
const check = (c, n) => { if (!c) fails++; assert(c, n); };

/* ── the classifier: dangerous focus (fail-safe direction) ── */
check(isShellFocus("WindowsTerminal", "pwsh — main") === true, "focus: WindowsTerminal → shell");
check(isShellFocus("cmd", "Command Prompt") === true, "focus: cmd / Command Prompt → shell");
check(isShellFocus("powershell", "Windows PowerShell") === true, "focus: powershell → shell");
check(isShellFocus("pwsh", "") === true, "focus: pwsh → shell");
check(isShellFocus("conhost", "") === true, "focus: conhost → shell");
check(isShellFocus("OpenConsole", "") === true, "focus: OpenConsole → shell");
check(isShellFocus("wsl", "Ubuntu-22.04") === true, "focus: wsl → shell");
check(isShellFocus("bash", "") === true, "focus: bash → shell");
check(isShellFocus("putty", "root@server") === true, "focus: putty ssh session → shell");
check(isShellFocus("ApplicationFrameHost", "Run") === true, "focus: the Win+R Run dialog → shell");
check(isShellFocus("explorer", "Run dialog") === true, "focus: a Run dialog title → shell");

/* ── the classifier: safe focus (no nagging over normal apps) ── */
check(isShellFocus("notepad", "Untitled - Notepad") === false, "focus: notepad → NOT a shell");
check(isShellFocus("chrome", "Google Search - Google Chrome") === false, "focus: chrome → NOT a shell");
check(isShellFocus("devenv", "Microsoft Visual Studio") === false, "focus: Visual Studio → NOT a shell");
check(isShellFocus("WINWORD", "Document1 - Word") === false, "focus: Word → NOT a shell");
check(isShellFocus("explorer", "File Explorer") === false, "focus: explorer → NOT a shell");
check(isShellFocus("", "") === false, "focus: empty observation → NOT a shell (gate stands down, config permission rules)");

/* ── LIVE read-only probe (Windows): the observation itself works ── */
if (process.platform === "win32") {
  psFocusedWindow()
    .then((f) => {
      check(typeof f.process === "string" && typeof f.title === "string", `live: focused-window read resolves (got process="${f.process.slice(0, 30)}" title="${f.title.slice(0, 40)}")`);
      finish();
    })
    .catch((e) => {
      check(false, "live: focused-window read failed — " + String(e && e.message).slice(0, 100));
      finish();
    });
} else {
  finish();
}

function finish() {
  console.log(fails === 0 ? "\nshell-focus: ALL PASS" : `\nshell-focus: ${fails} FAILING`);
  process.exitCode = fails === 0 ? 0 : 1;
}
