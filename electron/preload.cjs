const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("canagent", {
  /** Native Windows folder picker (Explorer dialog). Resolves path | null. */
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  /** NATIVE CONTEXT MENU (2026-11-05 user request): right-click in the chat
   *  flow or composer → OS-grade Undo/Redo/Cut/Copy/Paste/Delete/Select-all
   *  popup (scoped by the renderer — sidebars never trigger it). */
  ctxMenu: (info) => ipcRenderer.send("ctx-menu", info),
  /** Chat-scoped "Select All": the main-process menu item fires this and the
   *  renderer selects ONLY the conversation (never the whole page). */
  onSelectAllChat: (cb) => ipcRenderer.on("ctx:select-all-chat", () => cb()),
  /** ROADMAP UX 1.0 — custom titlebar window controls (frameless window). */
  win: {
    minimize: () => ipcRenderer.send("win:minimize"),
    toggleMaximize: () => ipcRenderer.send("win:toggle-maximize"),
    close: () => ipcRenderer.send("win:close"),
    isMaximized: () => ipcRenderer.invoke("win:is-maximized"),
    onMaximizeChange: (cb) => {
      ipcRenderer.on("win:maximized-changed", (_e, max) => cb(max));
    },
  },
});
