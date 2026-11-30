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
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  // DPI-AWARENESS FIX (RCA 2026-11-30): PowerShell 5.1 starts DPI-unaware,
  // so VirtualScreen/CopyFromScreen/SetCursorPos used logical pixels (e.g.
  // 1707x1067 at 150%) while UIA returned physical pixels (2560x1600).
  // Calling PER_MONITOR_AWARE_V2 (-4) BEFORE loading WinForms/UIA unifies
  // screenshots, UIA rectangles, and mouse coordinates into physical pixels.
  public static void EnableDpiAwareness() {
    try {
      if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware();
    } catch {
      try { SetProcessDPIAware(); } catch {}
    }
  }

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
[CuaNative]::EnableDpiAwareness()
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
  pid?: number;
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
Write-Output ((\$pidOut.ToString()) + '|' + (\$(if (\$p) { \$p.ProcessName } else { '' })) + '|' + \$sb.ToString())
`;
  const out = await runPs(script, 15_000);
  const first = out.indexOf("|");
  if (first < 0) return { process: "", title: out };
  const second = out.indexOf("|", first + 1);
  if (second >= 0) {
    const pidVal = Number(out.slice(0, first).trim());
    return {
      pid: Number.isFinite(pidVal) && pidVal > 0 ? Math.trunc(pidVal) : undefined,
      process: out.slice(first + 1, second).trim(),
      title: out.slice(second + 1).trim(),
    };
  }
  return { process: out.slice(0, first).trim(), title: out.slice(first + 1).trim() };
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

export interface WindowInfo {
  pid: number;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface UiRefEntry {
  ref: number;
  type: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  pid: number;
  source: "uia" | "ocr";
}

export interface PsTreeOptions {
  maxLines?: number;
  depth?: number;
  pid?: number;
  title?: string;
}

export interface PsTreeResult {
  text: string;
  refs: UiRefEntry[];
  matchedWindow?: WindowInfo;
  namedControls: number;
}

const DPI_INLINE_CS = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CuaDpiOnce {
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public static void Enable() {
    try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); }
    catch { try { SetProcessDPIAware(); } catch {} }
  }
}
'@
[CuaDpiOnce]::Enable()
`;

/** Structured UI Automation tree with optional window filtering (pid/title),
 *  deeper traversal, and clickable [ref=N] markers in physical screen pixels. */
export async function psTreeDetailed(opts: PsTreeOptions = {}): Promise<PsTreeResult> {
  const targeted = typeof opts.pid === "number" || Boolean(opts.title && opts.title.trim());
  const maxLines = Math.max(20, Math.min(400, opts.maxLines ?? (targeted ? 240 : 120)));
  const maxDepth = Math.max(1, Math.min(12, opts.depth ?? (targeted ? 8 : 3)));
  const filterPid = typeof opts.pid === "number" && Number.isFinite(opts.pid) ? Math.trunc(opts.pid) : 0;
  const filterTitle = (opts.title ?? "").trim();

  const script = `\$ErrorActionPreference='Continue'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
${DPI_INLINE_CS}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
\$root=[System.Windows.Automation.AutomationElement]::RootElement
\$walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
\$script:count=0
\$script:refId=0
\$max=${maxLines}
\$maxDepth=${maxDepth}
\$filterPid=${filterPid}
\$filterTitle=${psQuote(filterTitle)}
\$interactiveTypes=@('Button','Edit','TabItem','MenuItem','CheckBox','RadioButton','ComboBox','ListItem','Slider','Hyperlink','TreeItem','Document','Text','SplitButton','DataItem')
\$out=New-Object System.Collections.Generic.List[string]
function DumpEl(\$el,\$depth,\$winPid) {
  if (\$script:count -ge \$max) { return }
  \$c=\$el.Current
  \$r=\$c.BoundingRectangle
  \$type=(\$c.ControlType.ProgrammaticName -replace 'ControlType\\.','')
  \$name=(\$c.Name -replace '\\s+',' ').Trim()
  \$aid=(\$c.AutomationId -replace '\\s+',' ').Trim()
  \$hasRect=(-not \$r.IsEmpty) -and (\$r.Width -gt 0) -and (\$r.Height -gt 0)
  \$isInteractive=(\$interactiveTypes -contains \$type)
  \$show=(\$name -and \$depth -le \$maxDepth) -or (\$hasRect -and (\$depth -le 3 -or \$isInteractive))
  if (\$show) {
    \$rect=''
    \$refTag=''
    if (\$hasRect) {
      \$rx=[int]\$r.X; \$ry=[int]\$r.Y; \$rw=[int]\$r.Width; \$rh=[int]\$r.Height
      \$rect='(' + \$rx + ',' + \$ry + ' ' + \$rw + 'x' + \$rh + ')'
      if (\$isInteractive -or (\$name -and \$depth -ge 1)) {
        \$script:refId++
        \$refTag=' [ref=' + \$script:refId + ']'
        \$safeName=\$name.Substring(0,[Math]::Min(60,\$name.Length)) -replace '\\|',' '
        Write-Output ('__REF__|' + \$script:refId + '|' + \$type + '|' + \$rx + '|' + \$ry + '|' + \$rw + '|' + \$rh + '|' + \$winPid + '|' + \$safeName)
      }
    }
    \$line=('  ' * \$depth) + \$type + \$refTag
    if (\$name) { \$line=\$line + ' [' + \$name.Substring(0,[Math]::Min(60,\$name.Length)) + ']' }
    if (\$aid -and \$aid -ne \$name -and \$aid.Length -le 36) { \$line=\$line + ' id=' + \$aid }
    if (-not \$c.IsEnabled) { \$line=\$line + ' (disabled)' }
    if (\$rect) { \$line=\$line + ' ' + \$rect }
    \$out.Add(\$line)
    \$script:count++
  }
  if (\$depth -ge \$maxDepth) { return }
  \$child=\$walker.GetFirstChild(\$el)
  while ((\$null -ne \$child) -and (\$script:count -lt \$max)) {
    DumpEl \$child (\$depth+1) \$winPid
    \$child=\$walker.GetNextSibling(\$child)
  }
}
\$wins=\$root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
foreach (\$w in \$wins) {
  if (\$script:count -ge \$max) { break }
  \$c=\$w.Current
  \$r=\$c.BoundingRectangle
  if (\$r.IsEmpty) { continue }
  \$wPid=[int]\$c.ProcessId
  \$name=(\$c.Name -replace '\\s+',' ').Trim()
  if (\$filterPid -gt 0 -and \$wPid -ne \$filterPid) { continue }
  if (\$filterTitle -and (\$name.ToLower().IndexOf(\$filterTitle.ToLower()) -lt 0)) { continue }
  \$type=(\$c.ControlType.ProgrammaticName -replace 'ControlType\\.','')
  \$rx=[int]\$r.X; \$ry=[int]\$r.Y; \$rw=[int]\$r.Width; \$rh=[int]\$r.Height
  \$safeTitle=\$name -replace '\\|',' '
  Write-Output ('__WIN__|' + \$wPid + '|' + \$rx + '|' + \$ry + '|' + \$rw + '|' + \$rh + '|' + \$safeTitle)
  \$line='WINDOW ' + \$type + ' pid=' + \$wPid
  if (\$name) { \$line=\$line + ' [' + \$name.Substring(0,[Math]::Min(70,\$name.Length)) + ']' }
  \$line=\$line + ' (' + \$rx + ',' + \$ry + ' ' + \$rw + 'x' + \$rh + ')'
  \$out.Add(\$line)
  \$script:count++
  \$child=\$walker.GetFirstChild(\$w)
  while ((\$null -ne \$child) -and (\$script:count -lt \$max)) {
    DumpEl \$child 1 \$wPid
    \$child=\$walker.GetNextSibling(\$child)
  }
}
\$out | ForEach-Object { Write-Output \$_ }
if (\$out.Count -eq 0) { Write-Output '(no accessible windows found)' }
`;
  const raw = await runPs(script, 45_000);
  const refs: UiRefEntry[] = [];
  const textLines: string[] = [];
  let matchedWindow: WindowInfo | undefined;
  let namedControls = 0;

  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith("__WIN__|")) {
      const p = line.split("|");
      if (!matchedWindow && p.length >= 7) {
        matchedWindow = {
          pid: parseInt(p[1], 10) || 0,
          x: parseInt(p[2], 10) || 0,
          y: parseInt(p[3], 10) || 0,
          w: parseInt(p[4], 10) || 0,
          h: parseInt(p[5], 10) || 0,
          title: p.slice(6).join("|"),
        };
      }
      continue;
    }
    if (line.startsWith("__REF__|")) {
      const p = line.split("|");
      if (p.length >= 9) {
        const ref = parseInt(p[1], 10);
        const type = p[2];
        const rx = parseInt(p[3], 10);
        const ry = parseInt(p[4], 10);
        const rw = parseInt(p[5], 10);
        const rh = parseInt(p[6], 10);
        const pid = parseInt(p[7], 10);
        const name = p.slice(8).join("|").trim();
        if (name) namedControls++;
        refs.push({
          ref,
          type,
          name,
          x: Math.round(rx + rw / 2),
          y: Math.round(ry + rh / 2),
          w: rw,
          h: rh,
          pid,
          source: "uia",
        });
      }
      continue;
    }
    textLines.push(line);
  }
  const text = textLines.join("\n").trim() || "(no accessible windows found)";
  return { text, refs, matchedWindow, namedControls };
}

/** UI Automation text tree of the OPEN WINDOWS (depth-capped) — backwards-
 *  compatible helper returning the plain text tree. */
export async function psTree(maxLines = 120): Promise<string> {
  const res = await psTreeDetailed({ maxLines });
  return res.text;
}

/** Run native Windows.Media.Ocr on an existing PNG file and return clickable
 *  UiRefEntry[] lines mapped into physical screen coordinates (offsetX/Y). */
export async function psOcrImage(
  imagePath: string,
  offsetX = 0,
  offsetY = 0,
  startRef = 1,
  pid = 0,
): Promise<UiRefEntry[]> {
  const script = `\$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
\$asTaskGeneric=([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { \$_.Name -eq 'AsTask' -and \$_.GetParameters().Count -eq 1 -and \$_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function AwaitWinRT(\$op,\$resultType) {
  \$t=\$asTaskGeneric.MakeGenericMethod(\$resultType).Invoke(\$null,@(\$op))
  \$t.Wait() | Out-Null
  return \$t.Result
}
\$null=[Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
\$null=[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
\$null=[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
\$null=[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
\$null=[Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
\$file=AwaitWinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync(${psQuote(path.resolve(imagePath))})) ([Windows.Storage.StorageFile])
\$stream=AwaitWinRT (\$file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
try {
  \$dec=AwaitWinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync(\$stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  \$sb=AwaitWinRT (\$dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  \$eng=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if (\$null -eq \$eng) {
    \$lang=[Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Select-Object -First 1
    if (\$null -ne \$lang) { \$eng=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage(\$lang) }
  }
  if (\$null -eq \$eng) { Write-Output 'OCR_UNAVAILABLE'; exit 0 }
  \$res=AwaitWinRT (\$eng.RecognizeAsync(\$sb)) ([Windows.Media.Ocr.OcrResult])
  foreach (\$ln in \$res.Lines) {
    \$x0=999999; \$y0=999999; \$x1=0; \$y1=0
    foreach (\$w in \$ln.Words) {
      \$r=\$w.BoundingRect
      if (\$r.X -lt \$x0) { \$x0=\$r.X }
      if (\$r.Y -lt \$y0) { \$y0=\$r.Y }
      if ((\$r.X + \$r.Width) -gt \$x1) { \$x1=\$r.X + \$r.Width }
      if ((\$r.Y + \$r.Height) -gt \$y1) { \$y1=\$r.Y + \$r.Height }
    }
    \$txt=(\$ln.Text -replace '[\\r\\n|]+',' ').Trim()
    if (\$txt -and \$x1 -gt \$x0 -and \$y1 -gt \$y0) {
      Write-Output ('OCR|' + [int]\$x0 + '|' + [int]\$y0 + '|' + [int](\$x1-\$x0) + '|' + [int](\$y1-\$y0) + '|' + \$txt)
    }
  }
} finally {
  \$stream.Dispose()
}
`;
  const raw = await runPs(script, 30_000);
  const out: UiRefEntry[] = [];
  let nextRef = startRef;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("OCR|")) continue;
    const p = line.split("|");
    if (p.length < 6) continue;
    const rx = parseInt(p[1], 10);
    const ry = parseInt(p[2], 10);
    const rw = parseInt(p[3], 10);
    const rh = parseInt(p[4], 10);
    const name = p.slice(5).join("|").trim();
    if (!name || rw <= 0 || rh <= 0) continue;
    out.push({
      ref: nextRef++,
      type: "OcrText",
      name,
      x: Math.round(offsetX + rx + rw / 2),
      y: Math.round(offsetY + ry + rh / 2),
      w: rw,
      h: rh,
      pid,
      source: "ocr",
    });
  }
  return out;
}

/** Capture a physical screen rectangle (DPI-aware) and run native Windows OCR
 *  on it — gives vision-less models clickable text + physical coordinates even
 *  on custom-rendered Tk/CustomTkinter/Pygame/Canvas apps invisible to UIA. */
export async function psOcrRegion(
  x: number,
  y: number,
  w: number,
  h: number,
  startRef = 1,
  pid = 0,
): Promise<UiRefEntry[]> {
  fs.mkdirSync(PS_DIR, { recursive: true });
  const tmpPng = path.join(PS_DIR, `ocr-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`);
  const capScript = BOOT + `
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
\$vs=[System.Windows.Forms.SystemInformation]::VirtualScreen
\$cx=[Math]::Max(\$vs.X, ${Math.round(x)})
\$cy=[Math]::Max(\$vs.Y, ${Math.round(y)})
\$cw=[Math]::Min(${Math.max(1, Math.round(w))}, (\$vs.X + \$vs.Width) - \$cx)
\$ch=[Math]::Min(${Math.max(1, Math.round(h))}, (\$vs.Y + \$vs.Height) - \$cy)
if (\$cw -le 4 -or \$ch -le 4) { Write-Output 'EMPTY'; exit 0 }
\$bmp=New-Object System.Drawing.Bitmap \$cw,\$ch
\$g=[System.Drawing.Graphics]::FromImage(\$bmp)
\$g.CopyFromScreen(\$cx,\$cy,0,0,\$bmp.Size)
\$bmp.Save(${psQuote(tmpPng)},[System.Drawing.Imaging.ImageFormat]::Png)
\$g.Dispose();\$bmp.Dispose()
Write-Output ("CAP|" + \$cx + "|" + \$cy + "|" + \$cw + "|" + \$ch)
`;
  try {
    const capOut = await runPs(capScript, 20_000);
    const m = /CAP\|(-?\d+)\|(-?\d+)\|(\d+)\|(\d+)/.exec(capOut);
    if (!m || !fs.existsSync(tmpPng)) return [];
    const ox = parseInt(m[1], 10);
    const oy = parseInt(m[2], 10);
    return await psOcrImage(tmpPng, ox, oy, startRef, pid);
  } finally {
    try { fs.unlinkSync(tmpPng); } catch { /* best effort */ }
  }
}

/** Find a visible top-level window by PID (optionally matching descendant
 *  processes of a shell wrapper like cmd.exe → python.exe) or title substring. */
export async function psFindWindow(opts: {
  pid?: number;
  title?: string;
  includeChildren?: boolean;
}): Promise<WindowInfo | null> {
  const pid = typeof opts.pid === "number" && Number.isFinite(opts.pid) ? Math.trunc(opts.pid) : 0;
  const title = (opts.title ?? "").trim();
  const incChildren = opts.includeChildren === true ? "$true" : "$false";
  const script = `\$ErrorActionPreference='Continue'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
${DPI_INLINE_CS}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CuaWinFind {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
}
'@
\$targetPids=New-Object System.Collections.Generic.HashSet[int]
if (${pid} -gt 0) {
  [void]\$targetPids.Add(${pid})
  if (${incChildren}) {
    \$all=Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Select-Object ProcessId,ParentProcessId
    \$added=\$true
    while (\$added) {
      \$added=\$false
      foreach (\$p in \$all) {
        if (\$targetPids.Contains([int]\$p.ParentProcessId) -and -not \$targetPids.Contains([int]\$p.ProcessId)) {
          [void]\$targetPids.Add([int]\$p.ProcessId)
          \$added=\$true
        }
      }
    }
  }
}
\$titleNeedle=${psQuote(title)}.ToLower()
\$procs=Get-Process -ErrorAction SilentlyContinue | Where-Object { \$_.MainWindowHandle -ne [IntPtr]::Zero }
foreach (\$pr in \$procs) {
  if (\$targetPids.Count -gt 0 -and -not \$targetPids.Contains(\$pr.Id)) { continue }
  \$t=(\$pr.MainWindowTitle -replace '[\\r\\n|]+',' ').Trim()
  if (\$titleNeedle -and \$t.ToLower().IndexOf(\$titleNeedle) -lt 0) { continue }
  if (-not [CuaWinFind]::IsWindowVisible(\$pr.MainWindowHandle)) { continue }
  \$rect=New-Object CuaWinFind+RECT
  [void][CuaWinFind]::GetWindowRect(\$pr.MainWindowHandle,[ref]\$rect)
  \$rw=\$rect.Right - \$rect.Left; \$rh=\$rect.Bottom - \$rect.Top
  if (\$rw -le 0 -or \$rh -le 0) { continue }
  Write-Output ('FOUND|' + \$pr.Id + '|' + \$rect.Left + '|' + \$rect.Top + '|' + \$rw + '|' + \$rh + '|' + \$t)
  exit 0
}
Write-Output 'NONE'
`;
  const out = await runPs(script, 15_000);
  const m = /FOUND\|(\d+)\|(-?\d+)\|(-?\d+)\|(\d+)\|(\d+)\|(.*)/.exec(out);
  if (!m) return null;
  return {
    pid: parseInt(m[1], 10),
    x: parseInt(m[2], 10),
    y: parseInt(m[3], 10),
    w: parseInt(m[4], 10),
    h: parseInt(m[5], 10),
    title: (m[6] ?? "").trim(),
  };
}

/** Restore and bring a target window (by PID or title substring) to the
 *  foreground using AttachThreadInput + SetForegroundWindow, then verify via
 *  GetForegroundWindow() so the model gets honest confirmation. */
export async function psFocusWindow(opts: {
  pid?: number;
  title?: string;
}): Promise<{ ok: boolean; window?: WindowInfo; focused: boolean; note: string }> {
  const pid = typeof opts.pid === "number" && Number.isFinite(opts.pid) ? Math.trunc(opts.pid) : 0;
  const title = (opts.title ?? "").trim();
  const script = `\$ErrorActionPreference='Continue'
[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
${DPI_INLINE_CS}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CuaFocus {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  public static bool Focus(IntPtr hWnd) {
    if (IsIconic(hWnd)) ShowWindow(hWnd, 9);
    IntPtr fg = GetForegroundWindow();
    uint curTid = GetCurrentThreadId();
    uint tmp;
    uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out tmp) : 0;
    uint targetTid = GetWindowThreadProcessId(hWnd, out tmp);
    bool attachedFg = fgTid != 0 && fgTid != curTid && AttachThreadInput(curTid, fgTid, true);
    bool attachedTarget = targetTid != 0 && targetTid != curTid && AttachThreadInput(curTid, targetTid, true);
    try {
      // Brief Alt tap satisfies Windows foreground-lock heuristic without triggering menus
      keybd_event(0x12, 0, 0, UIntPtr.Zero);
      keybd_event(0x12, 0, 2, UIntPtr.Zero);
      BringWindowToTop(hWnd);
      SetForegroundWindow(hWnd);
    } finally {
      if (attachedTarget) AttachThreadInput(curTid, targetTid, false);
      if (attachedFg) AttachThreadInput(curTid, fgTid, false);
    }
    System.Threading.Thread.Sleep(80);
    return GetForegroundWindow() == hWnd;
  }
}
'@
\$titleNeedle=${psQuote(title)}.ToLower()
\$procs=Get-Process -ErrorAction SilentlyContinue | Where-Object { \$_.MainWindowHandle -ne [IntPtr]::Zero }
\$match=\$null
foreach (\$pr in \$procs) {
  if (${pid} -gt 0 -and \$pr.Id -ne ${pid}) { continue }
  \$t=(\$pr.MainWindowTitle -replace '[\\r\\n|]+',' ').Trim()
  if (\$titleNeedle -and \$t.ToLower().IndexOf(\$titleNeedle) -lt 0) { continue }
  \$match=\$pr; break
}
if (\$null -eq \$match) { Write-Output 'NOT_FOUND'; exit 0 }
\$ok=[CuaFocus]::Focus(\$match.MainWindowHandle)
\$rect=New-Object CuaFocus+RECT
[void][CuaFocus]::GetWindowRect(\$match.MainWindowHandle,[ref]\$rect)
\$rw=\$rect.Right - \$rect.Left; \$rh=\$rect.Bottom - \$rect.Top
\$t=(\$match.MainWindowTitle -replace '[\\r\\n|]+',' ').Trim()
\$okFlag='0'; if (\$ok) { \$okFlag='1' }
Write-Output ('FOCUSED|' + \$okFlag + '|' + \$match.Id + '|' + \$rect.Left + '|' + \$rect.Top + '|' + \$rw + '|' + \$rh + '|' + \$t)
`;
  const out = await runPs(script, 15_000);
  if (out.includes("NOT_FOUND")) {
    return { ok: false, focused: false, note: `window not found (${pid ? `pid=${pid}` : `title~="${title}"`})` };
  }
  const m = /FOCUSED\|([01])\|(\d+)\|(-?\d+)\|(-?\d+)\|(\d+)\|(\d+)\|(.*)/.exec(out);
  if (!m) {
    return { ok: false, focused: false, note: `focus probe returned unexpected output: ${out.slice(0, 120)}` };
  }
  const focused = m[1] === "1";
  const win: WindowInfo = {
    pid: parseInt(m[2], 10),
    x: parseInt(m[3], 10),
    y: parseInt(m[4], 10),
    w: parseInt(m[5], 10),
    h: parseInt(m[6], 10),
    title: (m[7] ?? "").trim(),
  };
  return {
    ok: true,
    window: win,
    focused,
    note: focused
      ? `focused [${win.title}] pid=${win.pid} (${win.x},${win.y} ${win.w}x${win.h})`
      : `restored [${win.title}] pid=${win.pid} (${win.x},${win.y} ${win.w}x${win.h}) — foreground lock active; click its titlebar at (${Math.round(win.x + win.w / 2)},${win.y + 15}) if needed`,
  };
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
