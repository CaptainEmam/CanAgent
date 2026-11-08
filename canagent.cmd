@echo off
rem ── CanAgent launcher ────────────────────────────────────────────
rem Uses the Node.js bundled in .tools\ — no system-wide install needed.
rem
rem Usage:
rem   canagent.cmd                                   start the desktop app
rem   canagent.cmd tui                               interactive terminal UI
rem   canagent.cmd check                             connectivity test
rem   canagent.cmd --dir "D:\projects\my-app"        work on another project folder
rem   canagent.cmd --prompt "task text"              one-shot task (no UI)
rem   canagent.cmd --dir "D:\proj" --prompt "task"   both
rem   canagent.cmd serve [port]                      HTTP server only (no window)
rem   canagent.cmd build                             recompile TypeScript
set "ROOT=%~dp0"
set "PATH=%ROOT%.tools\node-v22.17.0-win-x64;%PATH%"

if "%1"=="build" goto :build
if "%1"=="check" goto :check
if "%1"=="app"   goto :app
if "%1"=="serve" goto :serve
if "%1"=="tui"   goto :tui
if "%1"=="prompt" goto :prompt
goto :tui

:build
rem Build from the VENDORED compiler (.tools/typescript) — node_modules has
rem rotted/vanished repeatedly on this machine (documented 7 losses); the
rem vendored copy is the durable primary, node_modules is the fallback.
if exist "%ROOT%.tools\typescript\bin\tsc" (
  node "%ROOT%.tools\typescript\bin\tsc" --typeRoots "%ROOT%.tools\node-types" --types node
) else (
  node "%ROOT%node_modules\typescript\bin\tsc"
)
goto :eof

:check
node "%ROOT%dist\main.js" --check
goto :eof

:serve
node "%ROOT%dist\server\server.js" %2
goto :eof

:prompt
rem One-shot task: everything after the word "prompt" is the task text.
rem (old code shifted twice and passed %1 %2 — both already consumed, so the
rem task text was silently dropped and the agent fell back to the TUI).
shift
node "%ROOT%dist\main.js" --prompt %*
goto :eof

:app
rem ══ VENDORED ELECTRON ════════════════════════════════════════════════
rem The electron runtime is VENDORED in .tools\electron so node_modules is
rem NOT needed to run the desktop app.
if exist "%ROOT%.tools\electron\dist\electron.exe" goto :apprun
if exist "%ROOT%node_modules\electron\dist\electron.exe" goto :appnm
echo Electron runtime not found.
echo   vendored copy expected at: %ROOT%.tools\electron\dist\electron.exe
echo   repair (safe, no wipe): npm install electron@45.2.2 in a SCRATCH folder,
echo   then copy node_modules\electron\dist here.
goto :eof
:appnm
set "APPDIR=%ROOT%"
if "%APPDIR:~-1%"=="\" set "APPDIR=%APPDIR:~0,-1%"
call "%ROOT%node_modules\.bin\electron.cmd" "%APPDIR%"
goto :eof
:apprun
set "APPDIR=%ROOT%"
if "%APPDIR:~-1%"=="\" set "APPDIR=%APPDIR:~0,-1%"
start "" "%ROOT%.tools\electron\dist\electron.exe" "%APPDIR%"
goto :eof

:tui
if not exist "%ROOT%dist\main.js" (
  echo Building...
  node "%ROOT%node_modules\typescript\bin\tsc" || goto :eof
)
node "%ROOT%dist\main.js" %*
goto :eof
