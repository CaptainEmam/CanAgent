/* ── NATIVE COMPUTER PLUGIN — PowerShell/.NET helper layer ─────────────
 * Real desktop control (mouse/keyboard/screen) on Windows with ZERO
 * dependencies: every helper is a generated .ps1 executed by the OS-shipped
 * Windows PowerShell 5.1. Native input goes through user32 (SetCursorPos /
 * mouse_event / SendInput) declared once via Add-Type; screenshots via
 * System.Drawing CopyFromScreen; the text window tree via UI Automation.
 * Scripts are written to a temp dir and run as FILES (no -Command quoting
 * hell), parameters baked in at generation time. */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ToolError } from "../../types";

const PS_DIR = path.join(os.tmpdir(), "canagent-cua");

const CSHARP_HELPERS = `
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class CuaNative {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  public const uint LEFTDOWN = 0x0002, LEFTUP = 0x0004, RIGHTDOWN = 0x0008, RIGHTUP = 0x0010;
  public const uint MIDDLEDOWN = 0x0020, MIDDLEUP = 0x0040, WHEEL = 0x0800;

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint type; public INPUTUNION u; }

  public const uint INPUT_KEYBOARD = 1;
  public const uint KEYEVENTF_KEYUP = 0x0002;
  public const uint KEYEVENTF_UNICODE = 0x0004;

  public static void TypeText(string text) {
    foreach (char c in text) {
      if (c == '\\n') { Tap(0x0D, false, false, false); Thread.Sleep(8); continue; }
      if (c == '\\t') { Tap(0x09, false, false, false); Thread.Sleep(8); continue; }
      INPUT[] inp = new INPUT[2];
      inp[0].type = INPUT_KEYBOARD; inp[0].u.ki = new KEYBDINPUT { wScan = c, dwFlags = KEYEVENTF_UNICODE };
      inp[1].type = INPUT_KEYBOARD; inp[1].u.ki = new KEYBDINPUT { wScan = c, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP };
      SendInput(2, inp, Marshal.SizeOf(typeof(INPUT)));
      Thread.Sleep(4);
    }
  }

  public static void Tap(ushort vk, bool ctrl, bool alt, bool shift) {
    if (ctrl) keybd(0x11, false); if (alt) keybd(0x12, false); if (shift) keybd(0x10, false);
    keybd(vk, false); keybd(vk, true);
    if (shift) keybd(0x10, true); if (alt) keybd(0x12, true); if (ctrl) keybd(0x11, true);
  }
  private static void keybd(ushort vk, bool up) {
    INPUT[] inp = new INPUT[1];
    inp[0].type = INPUT_KEYBOARD;
    inp[0].u.ki = new KEYBDINPUT { wVk = vk, dwFlags = up ? KEYEVENTF_KEYUP : 0 };
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void Click(int x, int y, string button, bool dbl) {
    SetCursorPos(x, y);
    Thread.Sleep(40);
    uint down, up;
    if (button == "right") { down = RIGHTDOWN; up = RIGHTUP; }
    else if (button == "middle") { down = MIDDLEDOWN; up = MIDDLEUP; }
    else { down = LEFTDOWN; up = LEFTUP; }
    int taps = dbl ? 2 : 1;
    for (int i = 0; i < taps; i++) {
      mouse_event(down, 0, 0, 0, UIntPtr.Zero);
      mouse_event(up, 0, 0, 0, UIntPtr.Zero);
      if (dbl) Thread.Sleep(60);
    }
  }
}
`;

function psQuote(v: string | number | boolean): string {
  return "'" + String(v).replace(/'/g, "''") + "'";
}

/** Run one generated .ps1 file with Windows PowerShell; stdout trimmed. */
export async function runPs(script: string, timeoutMs = 30_000): Promise<string> {
  if (process.platform !== "win32") {
    throw new ToolError("desktop control is Windows-only (this runtime is " + process.platform + ")");
  }
  fs.mkdirSync(PS_DIR, { recursive: true });
  const file = path.join(PS_DIR, `cua-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ps1`);
  // UTF-8 BOM is MANDATORY: Windows PowerShell 5.1 reads BOM-less files in the
  // system ANSI codepage, so any non-ASCII parameter baked into the script
  // (computer_type with Arabic/Cyrillic/…) arrived MOJIBAKED (live 5.0: typed
  // "سطر عربي" landed as "Ø³Ø·Ø±"). The BOM forces UTF-8 parsing.
  fs.writeFileSync(file, "\uFEFF" + script, "utf8");
  try {
    return await new Promise<string>((resolve, reject) => {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file],
        { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" },
        (err, stdout, stderr) => {
          if (err) {
            const tail = String(stderr || err.message).trim().split("\n").slice(-3).join(" | ");
            reject(new ToolError(`PowerShell failed: ${tail.slice(0, 400)}`));
            return;
          }
          resolve(String(stdout ?? "").trim());
        },
      );
    });
  } finally {
    try { fs.unlinkSync(file); } catch { /* temp cleanup best-effort */ }
  }
}

const BOOT = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
${CSHARP_HELPERS.trim()}
'@
`;

/** Full-screen PNG → outPath. Returns real dimensions. */
export async function psScreenshot(outPath: string): Promise<{ width: number; height: number }> {
  const script = BOOT + `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b=[System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height
$g=[System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.X,$b.Y,0,0,$bmp.Size)
$bmp.Save(${psQuote(outPath)},[System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose();$bmp.Dispose()
Write-Output ("OK $($b.Width) $($b.Height)")
`;
  const out = await runPs(script, 30_000);
  const m = /OK (\d+) (\d+)/.exec(out);
  if (!m) throw new ToolError("screenshot produced no dimensions: " + out.slice(0, 120));
  return { width: parseInt(m[1], 10), height: parseInt(m[2], 10) };
}

export async function psClick(x: number, y: number, button: "left" | "right" | "middle", double: boolean): Promise<void> {
  const script = BOOT + `
[CuaNative]::Click(${Math.round(x)}, ${Math.round(y)}, ${psQuote(button)}, ${double ? "$true" : "$false"})
Write-Output "OK"
`;
  await runPs(script, 15_000);
}

export async function psType(text: string): Promise<void> {
  const script = BOOT + `
[CuaNative]::TypeText(${psQuote(text)})
Write-Output "OK"
`;
  await runPs(script, Math.max(15_000, 20_000 + text.length * 25));
}

export async function psKey(vk: number, ctrl: boolean, alt: boolean, shift: boolean): Promise<void> {
  // PS literals MUST be $true/$false — bare true/false are not booleans in
  // expression mode and broke EVERY computer_key call (live 5.0 acceptance).
  const b = (v: boolean) => (v ? "$true" : "$false");
  const script = BOOT + `
[CuaNative]::Tap(${vk}, ${b(ctrl)}, ${b(alt)}, ${b(shift)})
Write-Output "OK"
`;
  await runPs(script, 15_000);
}

export async function psScroll(x: number, y: number, direction: "up" | "down", amount: number): Promise<void> {
  const delta = (direction === "down" ? -1 : 1) * 120 * amount;
  const script = BOOT + `
[CuaNative]::SetCursorPos(${Math.round(x)}, ${Math.round(y)}) | Out-Null
Start-Sleep -Milliseconds 60
[CuaNative]::mouse_event([CuaNative]::WHEEL, 0, 0, ${delta}, [UIntPtr]::Zero)
Write-Output "OK"
`;
  await runPs(script, 15_000);
}

/** F14: the FOCUSED window's process name + title — the shell-focus gate's
 *  observation (real keystrokes into a terminal ARE command execution). */
export interface FocusedWindow {
  process: string;
  title: string;
}

export async function psFocusedWindow(): Promise<FocusedWindow> {
  const script = `\$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class FgWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder t, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
'@
\$h=[FgWin]::GetForegroundWindow()
\$sb=New-Object System.Text.StringBuilder 512
[void][FgWin]::GetWindowText(\$h,\$sb,512)
\$pidOut=0
[void][FgWin]::GetWindowThreadProcessId(\$h,[ref]\$pidOut)
\$p=Get-Process -Id \$pidOut -ErrorAction SilentlyContinue
Write-Output ((\$(if (\$p) { \$p.ProcessName } else { '' })) + '|' + \$sb.ToString())
`;
  const out = await runPs(script, 15_000);
  const i = out.indexOf("|");
  if (i < 0) return { process: "", title: out };
  return { process: out.slice(0, i).trim(), title: out.slice(i + 1).trim() };
}

/* ── F14: the SHELL-FOCUS classifier (pure, unit-tested) ────────────────
 * Real keystrokes into a focused terminal/Run dialog ARE command execution
 * on the user's machine — those windows force the approval gate. Fail-safe
 * direction: an over-match costs one confirmation, an under-match costs a
 * compromised machine. */
const SHELL_PROCESS_RE = /terminal|cmd|powershell|pwsh|conhost|openconsole|bash|zsh|sh$|wsl|ssh|putty|cmder|alacritty|wezterm|kitty/i;
const SHELL_TITLE_RE = /command prompt|windows powershell|developer command prompt|terminal|^run$|run dialog|shell|git bash/i;

export function isShellFocus(processName: string, title: string): boolean {
  const p = String(processName ?? "").toLowerCase().trim();
  const t = String(title ?? "").toLowerCase().trim();
  if (SHELL_PROCESS_RE.test(p)) return true;
  if (SHELL_TITLE_RE.test(t)) return true;
  return false;
}

/** UI Automation text tree of the OPEN WINDOWS (depth-capped) — the
 *  vision-free observation channel for the model: element types + names +
 *  real screen rectangles it can click. */
export async function psTree(maxLines = 120): Promise<string> {
  const script = `\$ErrorActionPreference='Continue'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
\$root=[System.Windows.Automation.AutomationElement]::RootElement
\$walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
\$script:count=0
\$max=${maxLines}
\$out=New-Object System.Collections.Generic.List[string]
function DumpEl(\$el,\$depth) {
  if (\$script:count -ge \$max) { return }
  \$c=\$el.Current
  \$r=\$c.BoundingRectangle
  \$type=(\$c.ControlType.ProgrammaticName -replace 'ControlType\\.','')
  \$name=(\$c.Name -replace '\\s+',' ').Trim()
  \$hasRect=(-not \$r.IsEmpty)
  if ((\$name -and \$depth -le 3) -or (\$hasRect -and \$depth -le 3)) {
    \$rect=''
    if (\$hasRect) { \$rect='(' + [int]\$r.X + ',' + [int]\$r.Y + ' ' + [int]\$r.Width + 'x' + [int]\$r.Height + ')' }
    \$line=('  ' * \$depth) + \$type
    if (\$name) { \$line=\$line + ' [' + \$name.Substring(0,[Math]::Min(60,\$name.Length)) + ']' }
    if (\$rect) { \$line=\$line + ' ' + \$rect }
    \$out.Add(\$line)
    \$script:count++
  }
  if (\$depth -ge 3) { return }
  \$child=\$walker.GetFirstChild(\$el)
  while ((\$null -ne \$child) -and (\$script:count -lt \$max)) {
    DumpEl \$child (\$depth+1)
    \$child=\$walker.GetNextSibling(\$child)
  }
}
\$wins=\$root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
foreach (\$w in \$wins) {
  if (\$script:count -ge \$max) { break }
  \$c=\$w.Current
  \$r=\$c.BoundingRectangle
  if (\$r.IsEmpty) { continue }
  \$type=(\$c.ControlType.ProgrammaticName -replace 'ControlType\\.','')
  \$name=(\$c.Name -replace '\\s+',' ').Trim()
  \$line='WINDOW ' + \$type + ' pid=' + \$c.ProcessId
  if (\$name) { \$line=\$line + ' [' + \$name.Substring(0,[Math]::Min(70,\$name.Length)) + ']' }
  \$line=\$line + ' (' + [int]\$r.X + ',' + [int]\$r.Y + ' ' + [int]\$r.Width + 'x' + [int]\$r.Height + ')'
  \$out.Add(\$line)
  \$script:count++
  \$child=\$walker.GetFirstChild(\$w)
  while ((\$null -ne \$child) -and (\$script:count -lt \$max)) {
    DumpEl \$child 1
    \$child=\$walker.GetNextSibling(\$child)
  }
}
\$out | ForEach-Object { Write-Output \$_ }
if (\$out.Count -eq 0) { Write-Output '(no accessible windows found)' }
`;
  const out = await runPs(script, 45_000);
  if (!out) return "(no accessible windows found)";
  return out;
}

/* ── key chords → VK codes (compact table; extends on demand) ── */

const VK_SPECIAL: Record<string, number> = {
  enter: 0x0d, return: 0x0d, tab: 0x09, escape: 0x1b, esc: 0x1b, backspace: 0x08, space: 0x20,
  delete: 0x2e, del: 0x2e, insert: 0x2d, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  arrowup: 0x26, up: 0x26, arrowdown: 0x28, down: 0x28, arrowleft: 0x25, left: 0x25,
  arrowright: 0x27, right: 0x27, win: 0x5b, meta: 0x5b, apps: 0x5d, printscreen: 0x2c,
  volumeup: 0xaf, volumedown: 0xae, volumemute: 0xad, nexttrack: 0xb0, prevtrack: 0xb1,
  playpause: 0xb3, browserback: 0xa6, browserforward: 0xa7, browserrefresh: 0xa8,
};

export function resolveChord(chord: string): { vk: number; ctrl: boolean; alt: boolean; shift: boolean } {
  let ctrl = false, alt = false, shift = false;
  let key = chord.trim();
  const parts = key.split("+").map((p) => p.trim()).filter(Boolean);
  key = parts[parts.length - 1] ?? "Enter";
  for (const p of parts.slice(0, -1)) {
    const low = p.toLowerCase();
    if (low === "ctrl" || low === "control") ctrl = true;
    else if (low === "alt") alt = true;
    else if (low === "shift") shift = true;
    else if (low === "win" || low === "meta") { throw new ToolError("win/meta chords are not supported (shell safety)"); }
    else throw new ToolError(`unknown modifier "${p}" in chord "${chord}"`);
  }
  const low = key.toLowerCase();
  let vk = VK_SPECIAL[low];
  if (vk === undefined) {
    if (/^f([1-9]|1[0-2])$/.test(low)) vk = 0x6f + parseInt(low.slice(1), 10);
    else if (/^[a-z0-9]$/.test(low)) vk = low.toUpperCase().charCodeAt(0);
    else throw new ToolError(`unsupported key "${key}" — use Enter/Tab/Esc/arrows/F1-F12/a-z/0-9 or ctrl+… chords`);
  }
  return { vk, ctrl, alt, shift };
}
