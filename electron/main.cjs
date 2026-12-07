/**
 * CanAgent — Electron main process.
 * Spawns the agent server (bundled Node runtime) and shows it in a window.
 */
const { app, BrowserWindow, shell, dialog, ipcMain, session, Menu } = require("electron");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const SERVER_TOKEN = crypto.randomBytes(24).toString("hex");

// The agent UI streams SSE to its own local server — a system proxy must
// NEVER intercept that traffic (proxies kill long-lived SSE connections
// mid-stream → "network error" while the agent keeps working).
app.commandLine.appendSwitch("no-proxy-server");
// (belt & braces: also force direct session proxy when the app is ready)
app.whenReady().then(() => {
  session.defaultSession.setProxy({ mode: "direct" }).catch(() => {});
});

// AUDIT E2 — SINGLE-INSTANCE LOCK: a second app instance spawns a second
// agent server pointing at the SAME local model — two GPU streams fight,
// both sessions degrade, and ports collide. Request the lock BEFORE
// anything starts; a second launch just focuses the existing window.
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
}

const USER_DATA_DIR = app.isPackaged ? app.getPath("userData") : null;
if (USER_DATA_DIR) {
  try { fs.mkdirSync(USER_DATA_DIR, { recursive: true }); } catch {}
}
const LOG_FILE = USER_DATA_DIR
  ? path.join(USER_DATA_DIR, "app.log")
  : path.join(__dirname, "..", ".app.log");

/* NATIVE CONTEXT MENU (2026-11-05 user request, SCOPED): the renderer only
 * sends ctx-menu when the right-click lands in the chat flow or the composer
 * — sidebars/panels never pop it. "Select All" differs by context: inside a
 * field it's the native role (selects THAT field's text); in the chat flow
 * it's a custom item that tells the renderer to select ONLY the conversation
 * (the old role:selectAll highlighted the whole page — sidebars included). */
ipcMain.on("ctx-menu", (_e, info) => {
  const editable = Boolean(info && info.editable);
  const hasSelection = Boolean(info && info.selection);
  const selectAllLabel = String((info && info.selectAllLabel) || "Select All");
  const sender = _e.sender;
  const template = [];
  if (editable) {
    template.push({ role: "undo" }, { role: "redo" }, { type: "separator" });
  }
  template.push({ role: "cut", enabled: editable && hasSelection });
  template.push({ role: "copy", enabled: hasSelection });
  if (editable) template.push({ role: "paste" }, { role: "delete", enabled: hasSelection });
  template.push({ type: "separator" });
  if (editable) {
    template.push({ role: "selectAll" });
  } else {
    template.push({
      label: selectAllLabel,
      accelerator: "CmdOrCtrl+A",
      click: () => sender.send("ctx:select-all-chat"),
    });
  }
  Menu.buildFromTemplate(template).popup({
    window: BrowserWindow.fromWebContents(sender) || undefined,
  });
});
// audit P3: keep the previous run's log instead of wiping it at boot —
// a crash history is needed exactly when the next boot happens.
try {
  if (fs.existsSync(LOG_FILE)) fs.copyFileSync(LOG_FILE, LOG_FILE + ".prev");
} catch {}
const log = (line) => {
  try { fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] ${line}\n`); } catch {}
};

let serverChild = null;
let port = null;
// DEEP AUDIT P1-14: `--port 0` gave a NEW random port on every supervisor
// respawn while the window kept polling the dead one — the UI never
// reconnected. A FIXED port (chosen once at boot) + an explicit window
// reload after respawn makes the reconnect real. 8971+13 ports; if every
// one is taken (16 parallel instances — nobody does that) fall back to 0.
const PORT_BASE = 8971;
function choosePort() {
  const net = require("node:net");
  for (let p = PORT_BASE; p < PORT_BASE + 13; p++) {
    try {
      const probe = net.createServer();
      probe.once("error", () => {});
      probe.listen(p, "127.0.0.1");
      probe.close();
      return p;
    } catch { /* taken — next */ }
  }
  return 0;
}
const chosenPort = choosePort();
let mainWindow = null;

const BUNDLED_WIN_NODE = path.join(__dirname, "..", ".tools", "node-v22.17.0-win-x64", "node.exe");
const NODE_EXE =
  !app.isPackaged && process.platform === "win32" && fs.existsSync(BUNDLED_WIN_NODE)
    ? BUNDLED_WIN_NODE
    : process.execPath; // packaged app & linux/mac: Electron runs server via ELECTRON_RUN_AS_NODE=1
const SERVER_JS = path.join(__dirname, "..", "dist", "server", "server.js");
const SERVER_CWD = app.isPackaged ? os.homedir() : path.join(__dirname, "..");

function startServer() {
  return new Promise((resolve, reject) => {
    const childEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      CANAGENT_SERVER_TOKEN: SERVER_TOKEN,
    };
    if (USER_DATA_DIR) childEnv.CANAGENT_CONFIG_DIR = USER_DATA_DIR;
    serverChild = spawn(NODE_EXE, [SERVER_JS, "--port", String(chosenPort)], {
      cwd: SERVER_CWD,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let buffer = "";
    const onData = (chunk) => {
      buffer += String(chunk);
      const m = buffer.match(/CANAGENT_SERVER_READY (\d+)/);
      if (m) {
        port = Number(m[1]);
        resolve(port);
      }
    };
    serverChild.stdout.on("data", onData);
    serverChild.stderr.on("data", (c) => process.stderr.write(String(c)));
    serverChild.on("exit", (code) => {
      if (port === null) reject(new Error(`agent server exited early (${code})`));
    });

    setTimeout(() => reject(new Error("agent server did not answer in 15s")), 15000);
  });
}

/* ROADMAP 0.8 — SERVER SUPERVISOR: a crashed/killed agent server used to
 * leave the window stuck on "Connecting…" forever. Now: unexpected exit →
 * exponential-backoff respawn (5 attempts: 2s→4s→8s→16s→30s) → the UI's own
 * health polling reconnects automatically once the new server binds. */
const SUPERVISOR_MAX = 5;
let supervisorAttempts = 0;
let shuttingDown = false;

function attachSupervisor() {
  if (!serverChild) return;
  serverChild.once("exit", (code) => {
    if (shuttingDown) return; // expected quit — stay quiet
    supervisorAttempts++;
    if (supervisorAttempts > SUPERVISOR_MAX) {
      log(`supervisor: giving up after ${SUPERVISOR_MAX} restarts (last exit ${code})`);
      dialog.showErrorBox(
        "CanAgent",
        `The agent server crashed ${SUPERVISOR_MAX} times and could not be restarted.\nPlease restart the app.`,
      );
      return;
    }
    const wait = Math.min(30_000, 2000 * 2 ** (supervisorAttempts - 1));
    log(`supervisor: server exited (${code}) — restart ${supervisorAttempts}/${SUPERVISOR_MAX} in ${wait}ms`);
    port = null; // the old port died with the child
    setTimeout(() => {
      startServer()
        .then(() => {
          log(`supervisor: server back on port ${port}`);
          supervisorAttempts = 0; // healthy again — reset the streak
          attachSupervisor(); // guard the NEW child
          // same port by construction — bring the window back to life
          try { mainWindow?.webContents.reload(); } catch {}
        })
        .catch((e) => log(`supervisor: restart failed: ${e?.message ?? e}`));
    }, wait);
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    show: false,
    backgroundColor: "#0e1013",
    title: "CanAgent",
    icon: path.join(
      __dirname,
      "..",
      "ui",
      process.platform === "win32" && fs.existsSync(path.join(__dirname, "..", "ui", "icon.ico"))
        ? "icon.ico"
        : "icon.png",
    ),
    autoHideMenuBar: true,
    frame: false, // UX 1.0: custom in-app titlebar (drag region + window buttons)
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // audit P2-24: localStorage works sandboxed — no reason to weaken the renderer
      spellcheck: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });

  win.once("ready-to-show", () => win.show());
  mainWindow = win; // supervisor reloads this on respawn (fixed-port contract)
  // F3 fix (deep dive 2026-11-15): the server no longer hands the ca_token
  // cookie to unauthenticated callers — the credential rides the URL FRAGMENT
  // (never sent to the server, never in history). The UI bootstraps its
  // cookie from it, then strips the fragment from the address bar.
  win.loadURL(`http://localhost:${port}/#token=${SERVER_TOKEN}`); // localhost, never 127.0.0.1 (proxy-prone)

  // UX 1.0 — window controls for the in-app titlebar
  ipcMain.on("win:minimize", () => win.minimize());
  ipcMain.on("win:toggle-maximize", () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
  ipcMain.on("win:close", () => win.close());
  ipcMain.handle("win:is-maximized", () => win.isMaximized());
  const emitMax = () => { try { win.webContents.send("win:maximized-changed", win.isMaximized()); } catch {} };
  win.on("maximize", emitMax);
  win.on("unmaximize", emitMax);

  // native folder picker for the renderer
  ipcMain.handle("pick-folder", async () => {
    try {
      const result = await dialog.showOpenDialog(win, {
        title: "CanAgent — Workspace",
        buttonLabel: "Select",
        defaultPath: require("node:os").homedir(),
        properties: ["openDirectory", "createDirectory", "dontAddToRecentDocs"],
        message: "Select project workspace folder",
      });
      log("folder picked: " + JSON.stringify(result.filePaths));
      return result.canceled ? null : result.filePaths[0];
    } catch (e) {
      log("pick-folder failed: " + e.message);
      return null;
    }
  });

  // external links → user's browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    const selfUrl = `http://localhost:${port}`;
    if (!url.startsWith(selfUrl) && !url.startsWith(`http://127.0.0.1:${port}`)) {
      // F4: scheme allowlist — only http(s) reaches the OS handler, fail-
      // closed if the safety module is unreadable. The old code handed ANY
      // url to shell.openExternal (file:, ms-msdt:, search-ms:, custom
      // protocol handlers) — a prompt-injection → OS-launch primitive the
      // moment the UI renders its first markdown link.
      try {
        const { isSafeExternalUrl } = require(path.join(__dirname, "..", "dist", "util", "launch-safety.js"));
        if (isSafeExternalUrl(url)) shell.openExternal(url);
      } catch (e) {
        log("openExternal refused (launch-safety unavailable): " + e.message);
      }
      return { action: "deny" };
    }
    return { action: "allow" };
  });
  return win;
}

app.whenReady().then(async () => {
  // (log rotation happens via copyFileSync at the LOG_FILE definition —
  // the old truncate-on-boot is gone so the previous crash history survives)
  log("electron starting");
  try {
    await startServer();
    log("server ready on port " + port);
    attachSupervisor(); // ROADMAP 0.8: guard the server from now on
  } catch (err) {
    log("server FAILED: " + (err?.message ?? err));
    dialog.showErrorBox("CanAgent", `Failed to start agent server:\n${err?.message ?? err}`);
    app.quit();
    return;
  }

  // sanity probe of static assets from the main process
  try {
    const r = await fetch(`http://127.0.0.1:${port}/app.js`);
    log(`GET /app.js -> ${r.status} (${(await r.text()).length} bytes)`);
  } catch (e) { log("self-fetch failed: " + e.message); }

  const win = createWindow();
  win.webContents.on("console-message", (e) => {
    const p = e ?? {};
    log(`[renderer] ${p.message ?? ""} @ ${p.sourceId ?? ""}:${p.lineNumber ?? ""}`);
  });
  win.webContents.on("did-finish-load", async () => {
    try {
      const probe = await win.webContents.executeJavaScript(
        "(()=>{try{return JSON.stringify({" +
          "document: !!document.body," +
          "btnSend: typeof document.getElementById('btn-send')," +
          "btnSendBound: !!document.getElementById('btn-send')?.onclick," +
          "appState: typeof S !== 'undefined'," +
          "initDone: typeof window.__initDone !== 'undefined'," +
          "folderApi: typeof window.canagent?.pickFolder," +
          "permButtons: document.querySelectorAll('.perm-seg button').length" +
        "})}catch(err){return 'PROBE_ERR '+err.message}})()",
      );
      log("DOM probe: " + probe);
    } catch (e) { log("probe failed: " + e.message); }
  });
  win.webContents.on("render-process-gone", (_e, details) => log("renderer GONE: " + JSON.stringify(details)));

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  shuttingDown = true; // ROADMAP 0.8: the supervisor must not respawn on quit
  serverChild?.kill();
  app.quit();
});
app.on("before-quit", () => {
  shuttingDown = true;
  serverChild?.kill();
});
