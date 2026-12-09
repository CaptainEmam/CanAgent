/* ── PANEL STATE (hoisted to the top — 2026-11-04 TDZ lesson ×2: bindPanel()
 *  runs from the boot path long before the panel block below evaluates, and
 *  const/let there are temporal-dead-zone kills. Functions hoist; state does
 *  not. Every panel-section state lives HERE. ── */
const PTABS_KEY = "ca-panel-tabs";
/* UX polish 12/11 — open-tab chips use the ONE outline icon family (the same
 * SVGs as the panel rail) instead of emoji baked into the I18N labels. */
const PTAB_ICONS = {
  tree: `<svg viewBox="0 0 16 16" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" style="display:block;flex:none"><path d="M2 4.2A1.4 1.4 0 0 1 3.4 2.8h2.8l1.4 1.6h5A1.4 1.4 0 0 1 14 5.8v5.8A1.4 1.4 0 0 1 12.6 13H3.4A1.4 1.4 0 0 1 2 11.6V4.2z"/></svg>`,
  activity: `<svg viewBox="0 0 16 16" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" style="display:block;flex:none"><path d="M2 8.2h2.7l1.7-4.5 2.8 8.6 1.7-4.1H14"/></svg>`,
  browser: `<svg viewBox="0 0 16 16" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" style="display:block;flex:none"><circle cx="8" cy="8" r="5.8"/><path d="M2.2 8h11.6"/><path d="M8 2.2a8.2 8.2 0 0 1 2.4 5.8A8.2 8.2 0 0 1 8 13.8 8.2 8.2 0 0 1 5.6 8 8.2 8.2 0 0 1 8 2.2z"/></svg>`,
  terminal: `<svg viewBox="0 0 16 16" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" style="display:block;flex:none"><rect x="2" y="2.8" width="12" height="10.4" rx="2"/><path d="M4.8 6.2 6.8 8l-2 1.8"/><path d="M8.5 9.8h2.7"/></svg>`,
};
const TREE_COLLAPSE_SVG = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3.8 8 6.5l3-2.7"/><path d="M5 12.2 8 9.5l3 2.7"/></svg>`;
const TREE_EXPAND_SVG = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6.2 8 3.5l3 2.7"/><path d="M5 9.8 8 12.5l3-2.7"/></svg>`;
/* Studio Language Glyphs — clean-room original CanAgent 15px SVGs, zero emojis */
const TREE_CHEVRON_SVG = `<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5L10.5 8 6 12.5"/></svg>`;
function treeFolderColor(name) {
  const n = String(name || "").toLowerCase();
  if (n === "src" || n === "lib" || n === "core" || n === "app") return "#60a5fa";
  if (n === "ui" || n === "web" || n === "public" || n === "styles" || n === "components") return "#c084fc";
  if (n === "test" || n === "tests" || n === ".test" || n === "__tests__" || n === "spec") return "#34d399";
  if (n === "docs" || n === "doc") return "#f59e0b";
  if (n === "assets" || n === "images" || n === "img" || n === "media" || n === "icons") return "#f472b6";
  if (n === "config" || n === "scripts" || n === ".tools" || n === "tools") return "#fb923c";
  if (n === ".git" || n === ".github") return "#f97316";
  if (n === "dist" || n === "build" || n === "out") return "#94a3b8";
  return "#a8a29e";
}
function treeFileMeta(name) {
  const lower = String(name || "").toLowerCase();
  const ext = lower.includes(".") ? lower.split(".").pop() : "";
  if (lower === "dockerfile" || lower.startsWith("dockerfile.")) return { color: "#0ea5e9", kind: "docker", lang: "Docker" };
  if (lower === "package.json") return { color: "#ef4444", kind: "pkg", lang: "JSON" };
  if (lower === "package-lock.json" || lower === "yarn.lock" || lower === "pnpm-lock.yaml") return { color: "#94a3b8", kind: "lock", lang: "Lock" };
  if (lower === "tsconfig.json" || lower === "jsconfig.json") return { color: "#3b82f6", kind: "json", lang: "JSON" };
  if (lower === "makefile" || lower === "cmakelists.txt") return { color: "#fb923c", kind: "term", lang: "Make" };
  if (lower.startsWith(".env")) return { color: "#eab308", kind: "env", lang: "ENV" };
  if (lower === ".gitignore" || lower === ".gitattributes" || lower === ".gitmodules") return { color: "#f97316", kind: "git", lang: "Git" };
  if (lower === "license" || lower.startsWith("license.")) return { color: "#a8a29e", kind: "license", lang: "License" };
  switch (ext) {
    case "py": case "pyw": case "pyi": return { color: "#3b82f6", accent: "#facc15", kind: "py", lang: "Python" };
    case "js": case "mjs": case "cjs": return { color: "#eab308", kind: "js", lang: "JavaScript" };
    case "ts": case "mts": case "cts": return { color: "#3178c6", kind: "ts", lang: "TypeScript" };
    case "tsx": case "jsx": return { color: "#38bdf8", kind: "react", lang: ext.toUpperCase() };
    case "html": case "htm": return { color: "#f97316", kind: "html", lang: "HTML" };
    case "xml": return { color: "#f97316", kind: "html", lang: "XML" };
    case "css": return { color: "#38bdf8", kind: "css", lang: "CSS" };
    case "scss": case "sass": case "less": return { color: "#f472b6", kind: "css", lang: ext.toUpperCase() };
    case "json": case "jsonc": return { color: "#f59e0b", kind: "json", lang: "JSON" };
    case "md": case "mdx": return { color: "#60a5fa", kind: "md", lang: "Markdown" };
    case "txt": case "log": return { color: "#94a3b8", kind: "doc", lang: "Text" };
    case "sh": case "bash": case "zsh": case "ps1": case "bat": case "cmd": return { color: "#22c55e", kind: "term", lang: ext.toUpperCase() };
    case "yml": case "yaml": case "toml": case "ini": case "cfg": case "conf": return { color: "#f43f5e", kind: "yaml", lang: ext.toUpperCase() };
    case "sql": case "db": case "sqlite": return { color: "#10b981", kind: "db", lang: "SQL" };
    case "png": case "jpg": case "jpeg": case "gif": case "webp": case "bmp": case "ico": return { color: "#c084fc", kind: "img", lang: ext.toUpperCase() };
    case "svg": return { color: "#fb923c", kind: "img", lang: "SVG" };
    case "rs": return { color: "#fb923c", kind: "rs", lang: "Rust" };
    case "go": return { color: "#06b6d4", kind: "go", lang: "Go" };
    case "java": return { color: "#ef4444", kind: "badge", badge: "JV", lang: "Java" };
    case "kt": return { color: "#a855f7", kind: "badge", badge: "KT", lang: "Kotlin" };
    case "c": case "h": return { color: "#60a5fa", kind: "badge", badge: "C", lang: "C" };
    case "cpp": case "hpp": case "cc": case "cxx": return { color: "#38bdf8", kind: "badge", badge: "C+", lang: "C++" };
    case "cs": return { color: "#a855f7", kind: "badge", badge: "C#", lang: "C#" };
    case "php": return { color: "#818cf8", kind: "badge", badge: "PH", lang: "PHP" };
    case "rb": return { color: "#f43f5e", kind: "badge", badge: "RB", lang: "Ruby" };
    case "swift": return { color: "#fb923c", kind: "badge", badge: "SW", lang: "Swift" };
    case "dart": return { color: "#38bdf8", kind: "badge", badge: "DT", lang: "Dart" };
    case "csv": case "tsv": case "xlsx": return { color: "#10b981", kind: "sheet", lang: ext.toUpperCase() };
    case "pdf": return { color: "#ef4444", kind: "doc", lang: "PDF" };
    case "docx": case "doc": return { color: "#3b82f6", kind: "doc", lang: "DOCX" };
    case "pptx": case "ppt": return { color: "#f97316", kind: "doc", lang: "PPTX" };
    case "lock": return { color: "#94a3b8", kind: "lock", lang: "Lock" };
    default: return { color: "#94a3b8", kind: "file", lang: ext ? ext.toUpperCase() : "File" };
  }
}
function treeFileIcon(name, isDir, isOpen) {
  if (isDir) {
    const c = treeFolderColor(name);
    if (isOpen) {
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><path d="M1.5 4.2A1.3 1.3 0 0 1 2.8 2.9h2.9l1.4 1.4h5.7a1.3 1.3 0 0 1 1.3 1.3v1.1H2.4l-.9 5.5V4.2z" fill="${c}" fill-opacity="0.52"/><path d="M2.4 6.5h11.9l-1.15 5.8a1.2 1.2 0 0 1-1.18 1H2.75a1.1 1.1 0 0 1-1.08-1.3L2.4 6.5z" fill="${c}"/></svg>`;
    }
    return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><path d="M1.5 4.1A1.3 1.3 0 0 1 2.8 2.8h3l1.4 1.5h5.7a1.3 1.3 0 0 1 1.3 1.3v6.3a1.3 1.3 0 0 1-1.3 1.3H2.8a1.3 1.3 0 0 1-1.3-1.3V4.1z" fill="${c}" fill-opacity="0.9"/><path d="M1.5 6.2h12.7v5.7a1.3 1.3 0 0 1-1.3 1.3H2.8a1.3 1.3 0 0 1-1.3-1.3V6.2z" fill="#fff" fill-opacity="0.09"/></svg>`;
  }
  const m = treeFileMeta(name);
  const c = m.color;
  switch (m.kind) {
    case "ts":
      return `<svg viewBox="0 0 16 16" width="15" height="15" style="display:block"><rect x="1.8" y="1.8" width="12.4" height="12.4" rx="2.6" fill="#3178c6"/><text x="8.3" y="11.5" text-anchor="middle" font-size="6.8" font-weight="800" font-family="system-ui,sans-serif" fill="#ffffff">TS</text></svg>`;
    case "js":
      return `<svg viewBox="0 0 16 16" width="15" height="15" style="display:block"><rect x="1.8" y="1.8" width="12.4" height="12.4" rx="2.6" fill="#eab308"/><text x="8.3" y="11.5" text-anchor="middle" font-size="6.8" font-weight="800" font-family="system-ui,sans-serif" fill="#18181b">JS</text></svg>`;
    case "py":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><path d="M7.9 2C5.7 2 5.9 3 5.9 3v1.5h2.2v.5H4.4S2.5 4.8 2.5 7.4s1.6 2.5 1.6 2.5h1v-1.2s-.1-1.6 1.6-1.6h2.7s1.5 0 1.5-1.5V3.4S11.1 2 7.9 2z" fill="#3b82f6"/><circle cx="6.7" cy="3.4" r="0.65" fill="#ffffff"/><path d="M8.1 14c2.2 0 2-1 2-1v-1.5H7.9V11h3.7s1.9.2 1.9-2.4-1.6-2.5-1.6-2.5h-1v1.2s.1 1.6-1.6 1.6H6.6s-1.5 0-1.5 1.5v2.2S4.9 14 8.1 14z" fill="#facc15"/><circle cx="9.3" cy="12.6" r="0.65" fill="#1c1917"/></svg>`;
    case "react":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><circle cx="8" cy="8" r="1.4" fill="${c}"/><ellipse cx="8" cy="8" rx="6" ry="2.3" stroke="${c}" stroke-width="1.25" transform="rotate(30 8 8)"/><ellipse cx="8" cy="8" rx="6" ry="2.3" stroke="${c}" stroke-width="1.25" transform="rotate(-30 8 8)"/><ellipse cx="8" cy="8" rx="6" ry="2.3" stroke="${c}" stroke-width="1.25" transform="rotate(90 8 8)"/></svg>`;
    case "html":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><path d="M2.6 2.2h10.8l-1 10.4L8 14l-4.4-1.4-1-10.4z" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.25" stroke-linejoin="round"/><path d="M6.1 6 4.5 8l1.6 2M9.9 6l1.6 2-1.6 2" stroke="${c}" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    case "css":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><path d="M2.6 2.2h10.8l-1 10.4L8 14l-4.4-1.4-1-10.4z" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.25" stroke-linejoin="round"/><path d="M6.8 5.2 6 10.8M10 5.2l-.8 5.6M5 7h6.2M4.8 9.2H11" stroke="${c}" stroke-width="1.2" stroke-linecap="round"/></svg>`;
    case "json":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><path d="M5.8 2.8c-1.1 0-1.5.5-1.5 1.5v2.2c0 .9-.6 1.5-1.5 1.5.9 0 1.5.6 1.5 1.5v2.2c0 1 .4 1.5 1.5 1.5M10.2 2.8c1.1 0 1.5.5 1.5 1.5v2.2c0 .9.6 1.5 1.5 1.5-.9 0-1.5.6-1.5 1.5v2.2c0 1-.4 1.5-1.5 1.5" stroke="${c}" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="8" r="1.1" fill="${c}"/></svg>`;
    case "pkg":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><path d="M8 1.8 13.6 5v6L8 14.2 2.4 11V5L8 1.8z" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="1.3" stroke-linejoin="round"/><path d="M2.4 5 8 8.1 13.6 5M8 8.1v6.1" stroke="${c}" stroke-width="1.3"/></svg>`;
    case "md":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><rect x="1.8" y="3.2" width="12.4" height="9.6" rx="2" fill="${c}" fill-opacity="0.16" stroke="${c}" stroke-width="1.25"/><path d="M3.8 10.2V5.8l2 2.4 2-2.4v4.4M11.2 5.8v4.2M9.8 8.8l1.4 1.5 1.4-1.5" stroke="${c}" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    case "yaml":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><circle cx="3.8" cy="4.5" r="1.2" fill="${c}"/><path d="M6.8 4.5h6.2" stroke="${c}" stroke-width="1.4" stroke-linecap="round"/><circle cx="5.8" cy="8.2" r="1.2" fill="${c}" fill-opacity="0.8"/><path d="M8.8 8.2h4.2" stroke="${c}" stroke-opacity="0.8" stroke-width="1.4" stroke-linecap="round"/><circle cx="5.8" cy="11.8" r="1.2" fill="${c}"/><path d="M8.8 11.8h4.2" stroke="${c}" stroke-width="1.4" stroke-linecap="round"/></svg>`;
    case "db":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><ellipse cx="8" cy="4" rx="5" ry="1.9" fill="${c}" fill-opacity="0.28" stroke="${c}" stroke-width="1.3"/><path d="M3 4v8c0 1.05 2.24 1.9 5 1.9s5-.85 5-1.9V4M3 8c0 1.05 2.24 1.9 5 1.9s5-.85 5-1.9" stroke="${c}" stroke-width="1.3"/></svg>`;
    case "term":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2.2" fill="${c}" fill-opacity="0.16" stroke="${c}" stroke-width="1.3"/><path d="M4.6 6.2 7 8 4.6 9.8M8.2 10h3" stroke="${c}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    case "rs":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><circle cx="8" cy="8" r="5" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.4" stroke-dasharray="2.4 1.5"/><text x="8" y="10.3" text-anchor="middle" font-size="6.4" font-weight="800" font-family="system-ui,sans-serif" fill="${c}">R</text></svg>`;
    case "go":
      return `<svg viewBox="0 0 16 16" width="15" height="15" style="display:block"><rect x="1.8" y="3.4" width="12.4" height="9.2" rx="4.6" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="1.25"/><text x="8" y="10.3" text-anchor="middle" font-size="6" font-weight="800" font-family="system-ui,sans-serif" fill="${c}">GO</text></svg>`;
    case "badge":
      return `<svg viewBox="0 0 16 16" width="15" height="15" style="display:block"><rect x="1.8" y="1.8" width="12.4" height="12.4" rx="2.8" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="1.2"/><text x="8" y="10.7" text-anchor="middle" font-size="6.1" font-weight="800" font-family="system-ui,sans-serif" fill="${c}">${m.badge || "?"}</text></svg>`;
    case "img":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><rect x="2" y="2.6" width="12" height="10.8" rx="2" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="1.3"/><circle cx="5.8" cy="6" r="1.2" fill="${c}"/><path d="M2.6 11.6 6 8.3l2.4 2.2 2-2 3 3.1" stroke="${c}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    case "docker":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><path d="M2 8.5h10.8c-.2 2.7-2 4.5-5.3 4.5C4.2 13 2.2 11.2 2 8.5z" fill="${c}" fill-opacity="0.28" stroke="${c}" stroke-width="1.25" stroke-linejoin="round"/><rect x="3.5" y="5.7" width="2.2" height="2" rx=".4" fill="${c}"/><rect x="6.5" y="5.7" width="2.2" height="2" rx=".4" fill="${c}"/><rect x="9.5" y="5.7" width="2.2" height="2" rx=".4" fill="${c}"/><rect x="6.5" y="3" width="2.2" height="2" rx=".4" fill="${c}"/></svg>`;
    case "env":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><circle cx="5.8" cy="6.2" r="2.6" fill="${c}" fill-opacity="0.22" stroke="${c}" stroke-width="1.3"/><path d="M7.8 8.2 13 13.4M10.8 11.2l1.4-1.4M9.4 9.8l1.2-1.2" stroke="${c}" stroke-width="1.35" stroke-linecap="round"/></svg>`;
    case "git":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><rect x="4" y="4" width="8" height="8" rx="1.5" transform="rotate(45 8 8)" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="1.3"/><circle cx="8" cy="6.2" r="1" fill="${c}"/><circle cx="8" cy="10.2" r="1" fill="${c}"/><path d="M8 7.2v2" stroke="${c}" stroke-width="1.2"/></svg>`;
    case "lock":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><rect x="3.4" y="7" width="9.2" height="6.6" rx="1.6" fill="${c}" fill-opacity="0.22" stroke="${c}" stroke-width="1.3"/><path d="M5.4 7V5.2a2.6 2.6 0 0 1 5.2 0V7" stroke="${c}" stroke-width="1.3"/></svg>`;
    case "license":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><path d="M8 2 13 3.9v4c0 3.1-2.1 5.1-5 6.1-2.9-1-5-3-5-6.1v-4L8 2z" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="1.25" stroke-linejoin="round"/><path d="M5.8 8.1 7.3 9.6 10.3 6.5" stroke="${c}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    case "sheet":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><rect x="2.2" y="2.4" width="11.6" height="11.2" rx="1.8" fill="${c}" fill-opacity="0.16" stroke="${c}" stroke-width="1.25"/><path d="M2.2 6h11.6M2.2 9.8h11.6M6.4 6v7.6" stroke="${c}" stroke-width="1.15"/></svg>`;
    case "doc":
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><path d="M3.5 1.8h5.5L12.5 5.3v8.9c0 .6-.5 1.1-1.1 1.1H3.6c-.6 0-1.1-.5-1.1-1.1V2.9c0-.6.5-1.1 1-1.1z" fill="${c}" fill-opacity="0.15" stroke="${c}" stroke-width="1.25" stroke-linejoin="round"/><path d="M5 7.6h5.8M5 10.2h5.8M5 12.6h3.6" stroke="${c}" stroke-width="1.2" stroke-linecap="round"/></svg>`;
    default:
      return `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" style="display:block"><path d="M3.6 1.8h5.2L12.4 5.4v8.8H3.6V1.8z" fill="${c}" fill-opacity="0.14" stroke="${c}" stroke-width="1.25" stroke-linejoin="round"/><path d="M8.8 1.8v3.6h3.6" stroke="${c}" stroke-width="1.25"/></svg>`;
  }
}
const TREE_CTX_ICONS = {
  preview: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 8s2.4-4.2 6.5-4.2S14.5 8 14.5 8s-2.4 4.2-6.5 4.2S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>`,
  open: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M12 9v3.2a1.3 1.3 0 01-1.3 1.3H3.8a1.3 1.3 0 01-1.3-1.3V5.3A1.3 1.3 0 013.8 4H7"/></svg>`,
  edit: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z"/></svg>`,
  copy: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="8.5" height="8.5" rx="1.4"/><path d="M3.5 11H3a1.2 1.2 0 01-1.2-1.2V3A1.2 1.2 0 013 1.8h6.8A1.2 1.2 0 0111 3v.5"/></svg>`,
  paste: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 2.5h5v2h-5z"/><path d="M5.5 3.5H4a1.2 1.2 0 00-1.2 1.2v8.6c0 .7.5 1.2 1.2 1.2h8c.7 0 1.2-.5 1.2-1.2V4.7c0-.7-.5-1.2-1.2-1.2h-1.5"/></svg>`,
  trash: `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.6 8.5h4.8l.6-8.5"/></svg>`,
};
// i18n-aware (2026-11-05): tab titles follow the interface language
function ptabTitle(t) {
  const I = I18N[S.lang] || I18N.en;
  const label = I["ptab" + t.charAt(0).toUpperCase() + t.slice(1)] || t;
  return (PTAB_ICONS[t] || "") + " " + label;
}
let treeData = null;
let lastTreeSig = "";
let treePollTimer = null;
let treeRefreshDebounce = null;
let activeFileView = null; // { rel, mtimeMs, size, content, kind }
let browserViewMode = "fit"; // "fit" | "fill" | "zoom2x"
let browserFullscreen = false;
let preBrowserPanelW = null;
let autoWidenedForBrowser = false;
let browserAutoOpenedThisTurn = false;
const treeExpanded = new Set([""]);
const termSessions = []; // {id, cwd, dead, engine}
let termActiveId = null;
let termEs = null;
let termBase = "";   // committed output (inline terminal)
let termCaretPos = 0;
/* REAL PTY sessions (2026-11-05): id → {term, fit, lastSeq, ro}. Lives at
 * top scope because init() runs EARLY (applyTheme → syncXtermTheme reads it
 * before the terminal section's own top-level code executes). */
const xtermSessions = new Map();
/* ═══════════════════════════════════════════════════════════
   CanAgent desktop app logic — vanilla JS, zero dependencies
   ═══════════════════════════════════════════════════════════ */
"use strict";

/* ─── error trap (MUST be first — show every fatal error visibly) ── */
/* MEMORY CAP (final-audit 4 P3): one REUSED banner element — a repeating
 * error inside a fast interval used to stack a new fixed div per event. */
let jsErrorBanner = null;
window.addEventListener("error", (e) => {
  try {
    if (!jsErrorBanner || !jsErrorBanner.isConnected) {
      jsErrorBanner = document.createElement("div");
      jsErrorBanner.style.cssText =
        "position:fixed;bottom:8px;inset-inline-start:8px;z-index:999;max-width:60%;" +
        "background:#5f1f1f;color:#ffd7d7;border:1px solid #f87171;border-radius:10px;" +
        "padding:10px 14px;font-size:12px;font-family:monospace;direction:ltr";
      document.body.appendChild(jsErrorBanner);
    }
    jsErrorBanner.textContent = "JS error: " + (e.message || e.error);
  } catch { /* noop */ }
  console.error(e.error || e.message);
});
window.addEventListener("unhandledrejection", (e) => console.error("promise:", e.reason));

/* ─── safe storage (sandbox/permission-proof) ─────────────── */
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, String(v)); } catch { /* noop */ } },
};

/* ─── i18n ─────────────────────────────────────────────────── */
const I18N = {
  ar: {
    subtitle: "هندسة برمجية ذاتية", newSession: "محادثة جديدة", sessions: "الجلسات",
    modelSection: "الموديل",
    workspaceNone: "اختر مجلدًا للعمل…", needWorkspace: "أول حاجة اختار مجلد العمل اللي شغال فيه",
    fProvider: "مزود الخدمة",
    checking: "جارٍ الاتصال…", connected: "متصل", disconnected: "غير متصل",
    workspace: "مجلد العمل", workspaceLabel: "مساحة العمل", chooseFolder: "تغيير مساحة العمل", undoBtn: "تراجع", settings: "الإعدادات",
    recheckTitle: "تحديث الاتصال",
    running: "يعمل الآن", stop: "إيقاف", send: "<svg viewBox='0 0 16 16' width='16' height='16' fill='none' stroke='currentColor' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round' style='display:block'><path d='M14.2 1.8L7.3 14l-2.5-5.5L1.8 6l12.4-4.2z'/><path d='M14.2 1.8L4.8 8.5'/></svg>",
    welcomeTitle: "إيه اللي هنبنيه النهارده؟",
    welcomeSub: "تخطيط، بناء، تحقق، ومراجعة — مباشرة داخل مشروعك.",
    sugTour: "فهم بنية المشروع", sugTests: "كتابة وتشغيل اختبارات", sugRefactor: "تحسين وإعادة هيكلة", sugBug: "تشخيص وإصلاح عطل",
    needsApproval: "طلب إذن", approve: "✓ موافقة", deny: "✗ رفض",
    workflows: "سير العمل", workflowsTitle: "مركز تشغيلات سير العمل",
    // composer overhaul (12/11)
    composerHint: "Enter للإرسال · Shift+Enter سطر جديد",
    attachFile: "ملف", attachImage: "صورة", attachFolder: "مجلد",
    modelReasonTitle: "الموديل ومستوى التفكير",
    busyPlaceholder: "اكتب متابعة — هتدخل الطابور…",
    noModelsMatch: "مفيش موديل مطابق", modelsCount: (n) => `${n} موديل`,
    refreshModels: "تحديث", modelsError: "فشل تحميل الموديلات — اتأكد من سيرفر الموديل",
    recentLabel: "الأحدث", groupLocal: "محلي", groupApi: "API",
    reasoningLabel: "مستوى التفكير",
    reasoningDescLow: "أسرع وتفكير أقصر", reasoningDescMedium: "متوازن", reasoningDescHigh: "تفكير أعمق للمهام الصعبة",
    reasoningDescOff: "بلا تفكير — أسرع رد",
    noReasoning: "الموديل ده مفيهوش إعداد تفكير",
    wfcenterTitle: "▦ تشغيلات الـworkflow", wfcEmpty: "لا توجد تشغيلات workflow بعد.", wfcStop: "إيقاف التشغيل",
    inputPlaceholder: "اطلب من CanAgent يبني حاجة…",
    planPlaceholder: "وضع التخطيط — قراءة وتحليل فقط… (Enter للإرسال)",
    modeBuild: "وصول كامل",
    modePlan: "تخطيط (قراءة فقط)",
    modeBuildShort: "بناء",
    modePlanShort: "تخطيط",
    showFullCmd: "اعرض الأمر كاملًا ⌄",
    settingsTitle: "الإعدادات", cancel: "إلغاء", save: "حفظ",
    saved: "تم الحفظ ✓", savedNoRestart: "الإعدادات طبّقت فورًا بدون إعادة تشغيل",
    secAppearance: "المظهر واللغة", fLang: "اللغة", fTheme: "الإضاءة والمظهر",
    fTelemetry: "التسجيل المحلي (تيليمتري)", telOff: "معطّل", telOn: "مُفعّل",
    fDataDir: "مجلد بيانات التطبيق (AppData)",
    fDataDirDesc: "يخزّن مفتاح التثبيت (install.key) وبروفايل المتصفح المعزول — يُنسخ المفتاح بأمان تلقائيًا عند التغيير.",
    browseDir: "استعراض…", applyDir: "تطبيق", resetDefault: "افتراضي",
    dataDirActive: "المسار النشط:", dataDirMigrated: "تم حفظ المسار ونسخ install.key بأمان (بروفايل المتصفح يُطبّق عند إعادة تشغيل المتصفح).",
    dataDirSaved: "تم تحديث مجلد البيانات بنجاح.",
    dataDirEnvWarn: "ملاحظة: متغير البيئة يطغى حاليًا على هذا الإعداد:",
    permMcp: "أدوات البلوجنات الخارجية (MCP)",
    themeDark: "ليلي", themeLight: "نهاري", renameSession: "تسمية الجلسة",
    secConnection: "الاتصال", secGen: "التوليد والسياق", secPermissions: "الصلاحيات", secWorkspace: "مجلد العمل",
    fBaseURL: "عنوان الـ API (مع /v1)", fApiKey: "مفتاح API (للسحابة فقط)", fModel: "اسم الموديل",
    fContext: "حجم السياق (0 = تلقائي)", fMaxTokens: "أقصى توليد (0 = بلا حد)",
    fIterations: "أقصى خطوات الأدوات", fTimeout: "مهلة الطلب (ثانية)",
    fSampling: "معاملات التوليد (Sampling)",
    fSamplingDesc: "استخدم إعدادات السيرفر الافتراضية أو عدّلها يدويًا لكل طلب",
    samplingServer: "افتراضي السيرفر",
    samplingManual: "تعديل يدوي",
    samplingServerHint: "لا يرسل CanAgent أي قيم sampling — فيُطبّق السيرفر إعدادات تشغيل النموذج كما هي (مثل --temp و --min-p و --top-p).",
    fToolProtocol: "بروتوكول استدعاء الأدوات",
    fToolProtocolDesc: "استخدم OpenAI Native tool_calls القياسي مع كل النماذج، أو الوضع النصي القديم للسيرفرات التي لا تدعم --jinja",
    toolProtoNative: "قياسي (موصى به)",
    toolProtoText: "نصي قديم",
    toolProtoNativeHint: "يستخدم مصفوفة tools القياسية (llama-server --jinja، Ollama، LM Studio، وكل نماذج السحابة). إذا رفض السيرفر tools ينتقل تلقائيًا للوضع النصي.",
    toolProtoTextHint: "الوضع النصي القديم (<mtool> XML) — مفيد فقط للسيرفرات القديمة التي لا تدعم tool_calls.",
    fTemp: "Temperature", fTopP: "Top P", fMinP: "Min P", fRepPen: "Repeat penalty",
    permBash: "أوامر الشل (bash)", permWrite: "إنشاء ملفات (write)", permEdit: "تعديل ملفات (edit)",
    pAllow: "تلقائي", pAsk: "أسألني", pDeny: "ممنوع",
    chooseFolder2: "📂 اختر مجلدًا",
    wsHint: "كل قراءة/كتابة/تنفيذ مقيّد داخل هذا المجلد حصريًا.",
    emptySessions: "لا جلسات محفوظة بعد",
    confirmDelete: "حذف هذه الجلسة؟",
    noModel: "جرب الاتصال من ⚙️ الإعدادات",
    agentStopped: "⏹ تم الإيقاف",
    agentDone: "اكتملت المهمة",
    outEmpty: "⚠ الجولة وقفت: الموديل رجّع رد فاضي — المهمة مش مكملة. اضغط تشغيل عشان يكمّل.",
    outProtocol: "⚠ الجولة وقفت: الموديل كسر صيغة البروتوكول مرارًا — المهمة مش مكملة.",
    outUnverified: "⚠ الجولة انتهت والتحقق ما اتشغلش — الكود المكتوب غير مُتحقق منه.",
    filesTab: "الملفات", activityTab: "النشاط",
    browserTab: "المتصفح",
    ptabTree: "الملفات", ptabActivity: "النشاط", ptabBrowser: "المتصفح", ptabTerminal: "التيرمنال",
    newtabTitle: "تبويب جديد",
    ntTree: "الملفات", ntTreeHint: "شجرة مجلد مساحة العمل",
    ntActivity: "النشاط", ntActivityHint: "سجل أعمال الوكيل الحية",
    ntBrowser: "المتصفح", ntBrowserHint: "تصفح مواقع وتطبيقات بنفسك",
    ntTerminal: "التيرمنال", ntTerminalHint: "أوامر حية بمسارات متعددة",
    treeSearch: "بحث في الملفات…", treeNoResults: "لا نتائج مطابقة",
    secGeneral: "عام", secBrowser: "المتصفح", fFallbackShort: "إنقاذ سحابي",
    saveBtn: "حفظ", exitBtn: "خروج",
    browserHint: "المحرك الافتراضي: Chromium من Playwright بوضع التخفي (بدون راية الأتمتة) — وضع CDP يتصل بمتصفحك المفتوح بجلوسك ولا يغلق متصفحك أبدًا. للتشغيل: chrome.exe --remote-debugging-port=9222",
    browserEngine: "المحرك",
    browserEngineStealth: "Chromium مخفي التخفي (Playwright) — الافتراضي",
    browserEngineCdp: "Chrome الحقيقي عبر CDP (:9222) — لجلسات الدخول",
    browserCdpLabel: "عنوان CDP (لوضع cdp)", browserCdpPh: "http://localhost:9222",
    browserHeadless: "تشغيل بلا نافذة (Headless)",
    ctxPreview: "عرض الكود / معاينة", ctxOpen: "فتح بالنظام", ctxEdit: "تعديل خارجي", ctxCopy: "نسخ", ctxPaste: "لصق", ctxDelete: "حذف", ctxSelectAll: "تحديد الكل",
    treeAutoSync: "تحديث تلقائي كل 3 ثوانٍ", treeCollapseAll: "طي كل المجلدات", treeExpandAll: "فتح كل المجلدات",
    fvBack: "العودة للملفات", fvWrap: "التفاف الأسطر", fvCopy: "نسخ الكود", fvCopied: "تم النسخ",
    fvRefresh: "تحديث الملف", fvEdit: "فتح في المحرر الخارجي",
    fvBinary: "ملف ثنائي لا يمكن عرضه كنص", fvEmpty: "ملف فارغ", fvTruncated: "عرض أول 512 KB فقط",
    fvLines: "سطر",
    termPlaceholder: "اكتب أمرًا واضغط Enter…",
    browserStarting: "… جارٍ تشغيل المتصفح",
    termNewPath: "＋ مسار جديد", termNewPathTitle: "افتَح تيرمنال جديد (مسار مساحة العمل)",
    browserZoom2x: "تكبير ×2 (مرّر بالماوس)", browserZoomFit: "ملاءمة الصفحة",
    browserModeFit: "وضع الملاءمة (كامل الصفحة) — اضغط للتبديل",
    browserModeFill: "وضع ملء الارتفاع (بدون حواف سوداء) — Shift+عجلة للتمرير الأفقي",
    browserMode2x: "وضع التكبير ×2 — اضغط للعودة للملاءمة",
    browserFullscreen: "ملء الشاشة بالكامل", browserExitFullscreen: "الخروج من ملء الشاشة (Esc)",
    pickerFilter: "فلترة النماذج…",
    serverRow: "السيرفر",
    taglineA: "أنت تحلم و", taglineB: "يبنى. معاً",
    browserGo: "اذهب",
    browserClosedHint: "المتصفح المدمج يبدأ تلقائياً — انقر واكتب داخله مباشرة، أو اكتب عنواناً في الشريط أعلاه",
    filesPanel: "الملفات", activityPanel: "النشاط",
    pendingTag: "في الانتظار", attachMax: "أقصى عدد مرفقات: 10",
    pendingEdit: "تعديل الرسالة", pendingSendNow: "إرسال فورًا (يوقف المهمة الحالية)", pendingDelete: "حذف من الطابور",
    pendingSave: "حفظ التعديل", pendingCancelEdit: "إلغاء",
    attachTitle: "إرفاق ملف (أو اسحبه فوق الشات)",
    thinking: "يفكّر", thought: "تفكير", terminal: "تيرمنال", explore: "استكشاف", workedFor: "اشتغل لمدة",
    completed: "مكتمل", working: "الوكيل شغّال…", testsPassed: "الاختبارات عدّت",
    filesEmpty: "لا ملفات بعد — هتظهر لحظة إنشائها",
    activityEmpty: "سجل النشاط فاضي — التنبيهات والتوجيهات بتظهر هنا بدل الشات",
    approvalLog: "🔒 طلب إذن", fatalLog: "⛔ خطأ قاتل",
    replayTitle: "▶ إعادة تشغيل الجلسة", replayEmpty: "لا جولات مسجلة بعد — كل مهمة بتتسجل تلقائيًا هنا",
    replayLoading: "… جاري التحميل", replayTurnList: "اختار جولة لتشغيلها",
    fFallback: "إنقاذ سحابي للجولات الميتة (اختياري)",
    fFallbackOn: "مفعّل — عندما توشك الجولة المحلية على الموت، يُسأل الموديل السحابي عن توجيه واحد ويكمل المحلي التنفيذ",
    fFallbackURL: "عنوان الـ API السحابي (مع /v1)", fFallbackKey: "مفتاح الـ API السحابي", fFallbackModel: "اسم الموديل السحابي",
    fFallbackHint: "الخصوصية: يُرسل فقط نص المهمة + حالة المهمة + آخر رسالتَي خطأ (قد تحويان مقتطفات قصيرة) — لا يُرسل محتوى ملفات كامل. إنقاذ واحد كحد أقصى لكل جولة، وواضح المصدر في سجل النشاط.",
    retry: "إعادة المحاولة", sessionDeleted: "اتمسحت الجلسة", connBanner: "انقطع الاتصال بالسيرفر — شغّل السيرفر ثم أعد المحاولة",
    sendFailed: "فشل إرسال المهمة", streamBroken: "انقطع بث الجولة في نص الطريق — الوكيل غالبًا لسه شغال في الخلفية (الجلسات بتتحفظ تلقائيًا)",
    attachTooBig: "ملف كبير (>300KB)", attachTooBigExtract: "ملف كبير (>12MB)", attachUnsupported: "صيغة غير مدعومة", attachEmpty: "نص فاضي",
    copy: "نسخ", copied: "✓ اتنسخ", failed: "فشل", confirmYes: "تأكيد", undoTitle: "تراجع عن آخر دفعة للوكيل (snapshot)",
    secPlugins: "الإضافات والمهارات (Plugins & Skills)",
    secSkills: "المهارات المدمجة (Skills)",
    skillsHint: "المهارات البرمجية الأساسية مفعّلة افتراضيًا — تحكّم في تفعيل أو تعطيل أي مهارة لتوفير التوكنز ومنع الحقن التلقائي غير المرغوب.",
    skLocal: "محلية", skWorkspace: "مساحة العمل",
    secReasoning: "مستوى التفكير (Reasoning)",
    reasoningName: "جهد الاستدلال — off يطفئ التفكير للنماذج الداعمة",
    reasoningHint: "off = أسرع تنفيذ وأقل حيرة للنماذج الداعمة (Qwen عبر /no_think، vLLM مباشرة) — يُطبَّق فوراً على كل النماذج.",
    pluginsHint: "لكل إضافة مفتاح مستقل — أزل التحديد لإيقاف أدواتها (يُطبَّق فورًا على المحادثة التالية بدون إعادة تشغيل). استخدمها لتخفيف الحمولة عن النماذج ذات السياق الصغير.",
    pluginsLoading: "جارٍ تحميل قائمة الإضافات…", pluginsLoadFail: "تعذر تحميل قائمة الإضافات",
    plTools: "أداة", plSkills: "مهارة", plNative: "مدمجة", plUnavailable: "غير متاحة", plApplyNote: "سيتم تطبيق التغييرات عند بدء المحادثة التالية",
    searchSessionsPh: "بحث في الجلسات…",
    searchSettingsPh: "بحث في الإعدادات…",
    backWorkspace: "العودة للعمل",
    sgrpPrefs: "التخصيص والمظهر",
    sgrpIntel: "الذكاء والنماذج",
    sgrpTools: "التحكم والأدوات",
    secTimeline: "التايم لاين والبطاقات",
    secTimelineSub: "كل المخرجات والأوامر والتفكير معزولة داخل بطاقات منفصلة — اختر أسلوب العرض المفضل لك.",
    secAppearanceSub: "اختر فلسفة التصميم ووضع الإضاءة (ليلي / نهاري / النظام) — يُحفظ ويُطبَّق فورًا.",
    fThemeStyle: "ثيم الواجهة (Design System)",
    fThemeStyleDesc: "يُغيّر شخصية الأسطح والحدود والتخطيط بالكامل",
    tsMonolithDesc: "أحادي اللون فائق الدقة بحدود شعرية",
    tsEditorialDesc: "هدوء تحريري دافئ ولمسة Terracotta",
    tsMissionDesc: "غرفة عمليات مع شريط مراحل حيّ",
    fThemeDesc: "ليلي أو نهاري أو متزامن تلقائيًا مع نظام التشغيل",
    themeSystem: "النظام",
    fLangDesc: "تبديل لغة الواجهة مع دعم ذكي لاتجاه النص العربي والإنجليزي",
    fTelemetryDesc: "حفظ توقيت الجولات محليًا لتشغيل إعادة العرض Session Replay",
    cycleThemeTitle: "تبديل الوضع الليلي / النهاري / النظام",
    fTimelineStyle: "أسلوب بطاقات التايم لاين",
    fTimelineStyleDesc: "يُطبَّق فورًا على المحادثة الحالية والجلسات القادمة",
    tlRailTitle: "1. بطاقات منفصلة على مسار (Detached Rail)",
    tlRailDesc: "شريط طيّ علوي تتفرع تحته بطاقات منفصلة متصلة بخط مسار رأسي.",
    tlStackTitle: "2. كومة البطاقات المتراكبة (Wallet Deck)",
    tlStackDesc: "بطاقات مرصوصة بحواف بارزة تنفرش بضغطة واحدة لبطاقات مستقلة.",
    tlBentoTitle: "3. شبكة بطاقات + معاينة (Bento Spotlight)",
    tlBentoDesc: "بطاقات عرضية مصغّرة مع درج معاينة موحّد يحافظ على قِصَر الشات.",
    secSubagentsNav: "الوكلاء الفرعيون",
    secSubagentsTitle: "الوكلاء الفرعيون وتعدد الوكلاء",
    secSubagentsSub: "تحكّم في الوكلاء الفرعيين حسب بيئة التشغيل — أوقفهم للمحلي السريع أو فعّلهم للسحابي والمشاريع الكبيرة.",
    subBadgeExplorer: "افتراضي · محلي",
    subModeExplorerTitle: "باحث فقط (Explorer Only)",
    subModeExplorerDesc: "الوكيل الرئيسي + باحث القراءة فقط (explore). صفر عبء إضافي ومثالي لـ llama-server (-np 1).",
    subChipZeroOverhead: "0 توكنز زيادة",
    subBadgeSequential: "محلي + سحابي",
    subModeSequentialTitle: "متخصصون بالتتابع (Sequential)",
    subModeSequentialDesc: "وكيل واحد في كل لحظة بسياقات معزولة: يضيف وكيل مراجعة وتحقق محايد (review) للـ diff والاختبارات.",
    subBadgeParallel: "سحابي / متعدد الـ Slots",
    subModeParallelTitle: "وكلاء متوازون (Parallel)",
    subModeParallelDesc: "إطلاق 2–3 وكلاء كاتبين بالتوازي داخل git worktree معزولة لكل مهمة مستقلة.",
    subLocalWarn: "تنبيه السيرفر المحلي: وضع Parallel Workers يرسل عدة طلبات في نفس اللحظة؛ لو llama-server شغال بـ -np 1 الطلبات ستنتظر وتفقد الـ KV Cache. يُنصح بـ Sequential للمحلي، وParallel للـ Cloud API أو -np >= 2.",
    subMaxWorkers: "أقصى عدد للوكلاء المتوازين",
    subMaxWorkersDesc: "الحد الأقصى لعدد الوكلاء الكاتبين في نفس اللحظة داخل وضع Parallel.",
    subIsolateWt: "عزل الوكلاء في Git worktrees",
    subIsolateWtDesc: "كل وكيل متوازٍ يعدّل في فرع مؤقت مستقل حتى لا تتعارض الملفات.",
    subReviewerRo: "صلاحية قراءة فقط للمراجع",
    subReviewerRoDesc: "وكيل المراجعة (review) يفحص الـ git diff ويشغّل الاختبارات بدون تعديل ملفات الكود.",
    tlStoryTitle: "4. بطاقات مراحل مستقلة (Milestone Story)",
    tlStoryDesc: "بطاقات مستقلة بين سطور سرد هادئة مع زر «طي الكل» في الأعلى.",
    fAutoCollapse: "طيّ البطاقات تلقائيًا عند انتهاء الجولة",
    fAutoCollapseDesc: "يُبقي المحادثة هادئة ويطوي بطاقات العمل فور ظهور الإجابة النهائية",
    fMaskSecrets: "إخفاء التوكنات والمفاتيح داخل البطاقات",
    fMaskSecretsDesc: "يحجب قيم Bearer و API keys تلقائيًا في معاينات أوامر التيرمنال",
    secConnectionSub: "إعداد السيرفر المحلي (llama.cpp / LM Studio / Ollama) أو أي API سحابي متوافق مع OpenAI.",
    secGenSub: "ضبط سعة الذاكرة وحدود التوليد وعدد خطوات التنفيذ التلقائي في كل جولة.",
    secPermissionsSub: "تحكم في الأدوات التي تُنفَّذ تلقائيًا مقابل الأدوات التي تطلب موافقتك أولاً.",
    secWorkspaceSub: "مجلد المشروع النشط الذي يقرأ منه الوكيل الملفات وينفّذ فيه التعديلات والأوامر.",
    secBrowserSub: "ضبط محرك التصفح التلقائي والاتصال بجلسة Chrome عبر CDP.",
    secFallbackSub: "شبكة أمان اختيارية: إذا تعثّر النموذج المحلي، يقدم النموذج السحابي توجيهاً واحداً ويكمل المحلي العمل.",
    rDescOff: "أسرع تنفيذ مباشر بدون توكنز تفكير للنماذج الداعمة.",
    rDescLow: "تفكير خفيف وسريع للتعديلات والمهام اليومية.",
    rDescMedium: "توازن مثالي بين السرعة والعمق للمشاريع متعددة الملفات.",
    rDescHigh: "أقصى عمق للتخطيط الهندسي وحل الأعطال المعقدة.",
  },
  en: {
    subtitle: "Autonomous Engineering", newSession: "New chat", sessions: "Sessions",
    modelSection: "Model",
    workspaceNone: "Pick a workspace folder…", needWorkspace: "First, pick the workspace folder you're working in",
    fProvider: "API provider",
    checking: "Connecting…", connected: "Connected", disconnected: "Offline",
    workspace: "Workspace", workspaceLabel: "Workspace", chooseFolder: "Change workspace", undoBtn: "Undo", settings: "Settings",
    recheckTitle: "Reconnect / refresh",
    running: "Running", stop: "Stop", send: "<svg viewBox='0 0 16 16' width='16' height='16' fill='none' stroke='currentColor' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round' style='display:block'><path d='M14.2 1.8L7.3 14l-2.5-5.5L1.8 6l12.4-4.2z'/><path d='M14.2 1.8L4.8 8.5'/></svg>",
    welcomeTitle: "What are we shipping today?",
    welcomeSub: "Plan, build, verify, and review — right inside your workspace.",
    sugTour: "Map the codebase", sugTests: "Write & run tests", sugRefactor: "Refactor code", sugBug: "Diagnose & fix a bug",
    needsApproval: "Approval requested", approve: "✓ Approve", deny: "✗ Deny",
    workflows: "Workflows", workflowsTitle: "Workflow runs center",
    // composer overhaul (12/11)
    composerHint: "Enter to send · Shift+Enter for a new line",
    attachFile: "File", attachImage: "Image", attachFolder: "Folder",
    modelReasonTitle: "Model & reasoning effort",
    busyPlaceholder: "Keep typing to queue follow-up changes",
    noModelsMatch: "No models match", modelsCount: (n) => `${n} model${n === 1 ? "" : "s"}`,
    refreshModels: "Refresh", modelsError: "Couldn't load models — check the model server",
    recentLabel: "Recent", groupLocal: "Local", groupApi: "API",
    reasoningLabel: "Reasoning effort",
    reasoningDescLow: "faster, shorter thinking", reasoningDescMedium: "balanced", reasoningDescHigh: "deeper thinking for hard tasks",
    reasoningDescOff: "no thinking — fastest replies",
    noReasoning: "This model has no reasoning settings",
    wfcenterTitle: "▦ Workflow runs", wfcEmpty: "No workflow runs yet.", wfcStop: "Stop run",
    inputPlaceholder: "Ask CanAgent to build something…",
    planPlaceholder: "Plan mode — read-only: explore, analyze, ask… (Enter to send)",
    modeBuild: "Full access",
    modePlan: "Plan (read-only)",
    modeBuildShort: "Build",
    modePlanShort: "Plan",
    showFullCmd: "Show full command ⌄",
    settingsTitle: "Settings", cancel: "Cancel", save: "Save",
    saved: "Saved ✓", savedNoRestart: "Applied instantly — no restart needed",
    secAppearance: "Appearance & Language", fLang: "Language", fTheme: "Theme",
    fTelemetry: "Local telemetry", telOff: "Off", telOn: "On",
    fDataDir: "App Data Directory (AppData)",
    fDataDirDesc: "Stores the per-install signing key (install.key) and stealth browser profile — existing install.key is copied safely on change.",
    browseDir: "Browse…", applyDir: "Apply", resetDefault: "Reset",
    dataDirActive: "Active path:", dataDirMigrated: "Saved and safely copied install.key (browser profile applies on next browser launch).",
    dataDirSaved: "Data directory updated.",
    dataDirEnvWarn: "Note: currently overridden by environment variable:",
    permMcp: "External plugin tools (MCP)",
    themeDark: "Dark", themeLight: "Light", renameSession: "Rename session",
    secConnection: "Connection", secGen: "Generation & context", secPermissions: "Permissions", secWorkspace: "Workspace",
    fBaseURL: "API endpoint (with /v1)", fApiKey: "API key (cloud only)", fModel: "Model name",
    fContext: "Context size (0 = auto)", fMaxTokens: "Max generation (0 = unlimited)",
    fIterations: "Max tool iterations", fTimeout: "Request timeout (seconds)",
    fSampling: "Sampling overrides",
    fSamplingDesc: "Let the model server apply its own CLI/UI flags, or override them manually per request",
    samplingServer: "Server default",
    samplingManual: "Manual",
    samplingServerHint: "CanAgent omits all sampling fields so your server's own flags (e.g. llama-server --temp, --min-p, --top-p, --repeat-penalty) take effect unchanged.",
    fToolProtocol: "Tool calling protocol",
    fToolProtocolDesc: "Use standard OpenAI native tool_calls across all models, or legacy <mtool> text mode for older servers without --jinja",
    toolProtoNative: "Native (recommended)",
    toolProtoText: "Legacy text",
    toolProtoNativeHint: "Uses standard OpenAI tools schema (llama-server --jinja, Ollama, LM Studio, and all cloud APIs). Automatically falls back to text if a server rejects tools.",
    toolProtoTextHint: "Legacy <mtool> XML text protocol — only needed for older backends that do not support native tool_calls.",
    fTemp: "Temperature", fTopP: "Top P", fMinP: "Min P", fRepPen: "Repeat penalty",
    permBash: "Shell commands (bash)", permWrite: "Create files (write)", permEdit: "Edit files (edit)",
    pAllow: "Auto", pAsk: "Ask me", pDeny: "Deny",
    chooseFolder2: "📂 Choose folder",
    wsHint: "All read/write/execution is strictly confined to this folder.",
    emptySessions: "No saved sessions yet",
    confirmDelete: "Delete this session?",
    noModel: "Try connecting from ⚙️ Settings",
    agentStopped: "⏹ Stopped",
    agentDone: "Done",
    outEmpty: "⚠ Turn ended: the model returned an empty response — task NOT complete. Press Run to continue.",
    outProtocol: "⚠ Turn ended: the model broke the tool-call protocol repeatedly — task NOT complete.",
    outUnverified: "⚠ Turn ended without running verification — written code is UNVERIFIED.",
    filesTab: "Files", activityTab: "Activity",
    browserTab: "Browser",
    ptabTree: "Files", ptabActivity: "Activity", ptabBrowser: "Browser", ptabTerminal: "Terminal",
    newtabTitle: "New tab",
    ntTree: "Files", ntTreeHint: "workspace folder tree",
    ntActivity: "Activity", ntActivityHint: "live agent work log",
    ntBrowser: "Browser", ntBrowserHint: "browse websites and apps yourself",
    ntTerminal: "Terminal", ntTerminalHint: "live commands, multiple paths",
    treeSearch: "Search files…", treeNoResults: "no matches",
    secGeneral: "General", secBrowser: "Browser", fFallbackShort: "Cloud rescue",
    saveBtn: "Save", exitBtn: "Exit",
    browserHint: "Default engine: Playwright Chromium in stealth mode (no automation flag) — CDP mode attaches to YOUR running Chrome with your logins and never closes it. To enable: chrome.exe --remote-debugging-port=9222",
    browserEngine: "Engine",
    browserEngineStealth: "Stealth Chromium (Playwright) — default",
    browserEngineCdp: "Your real Chrome via CDP (:9222) — login sessions",
    browserCdpLabel: "CDP endpoint (cdp mode)", browserCdpPh: "http://localhost:9222",
    browserHeadless: "Run headless (no window)",
    ctxPreview: "Preview code / file", ctxOpen: "Open externally", ctxEdit: "Edit in Notepad", ctxCopy: "Copy", ctxPaste: "Paste", ctxDelete: "Delete", ctxSelectAll: "Select All",
    treeAutoSync: "Auto-refresh every 3s", treeCollapseAll: "Collapse all folders", treeExpandAll: "Expand all folders",
    fvBack: "Back to files", fvWrap: "Toggle word wrap", fvCopy: "Copy code", fvCopied: "Copied",
    fvRefresh: "Reload file", fvEdit: "Open in external editor",
    fvBinary: "Binary file cannot be previewed as text", fvEmpty: "Empty file", fvTruncated: "Showing first 512 KB",
    fvLines: "lines",
    termPlaceholder: "Type a command and press Enter…",
    browserStarting: "… starting the browser",
    termNewPath: "＋ New path", termNewPathTitle: "Open a new terminal (workspace path)",
    browserZoom2x: "Zoom ×2 (pan with the mouse)", browserZoomFit: "Fit page",
    browserModeFit: "Fit full page — click to switch view mode",
    browserModeFill: "Fill full height (no letterbox) — Shift+Wheel to pan horizontally",
    browserMode2x: "Zoom ×2 — click to return to Fit",
    browserFullscreen: "Fullscreen browser", browserExitFullscreen: "Exit fullscreen (Esc)",
    pickerFilter: "filter models…",
    serverRow: "Server",
    taglineA: "You dream it.", taglineB: "builds it. Together",
    browserGo: "Go",
    browserClosedHint: "The embedded browser starts automatically — click and type right inside it, or enter a URL above.",
    filesPanel: "Files", activityPanel: "Activity",
    pendingTag: "Pending", attachMax: "Max 10 attachments",
    pendingEdit: "Edit message", pendingSendNow: "Send now (stops the current task)", pendingDelete: "Remove from queue",
    pendingSave: "Save edit", pendingCancelEdit: "Cancel",
    attachTitle: "Attach a file (or drop it over the chat)",
    thinking: "Thinking", thought: "Thought", terminal: "Terminal", explore: "Explore", workedFor: "Worked for",
    completed: "Completed", working: "Agent working…", testsPassed: "Tests passed",
    filesEmpty: "No files yet — they appear the moment they're created",
    activityEmpty: "Activity log is empty — warnings & redirects land here instead of the chat",
    approvalLog: "🔒 Approval requested", fatalLog: "⛔ Fatal error",
    replayTitle: "▶ Session Replay", replayEmpty: "No recorded turns yet — every task is recorded here automatically",
    replayLoading: "… loading", replayTurnList: "Pick a turn to replay",
    fFallback: "Cloud rescue for dead rounds (optional)",
    fFallbackOn: "Enabled — when the local turn is about to die, the cloud model is asked for ONE directive and the local agent keeps executing",
    fFallbackURL: "Cloud API endpoint (with /v1)", fFallbackKey: "Cloud API key", fFallbackModel: "Cloud model name",
    fFallbackHint: "Privacy: only the task text + task state + the last two error lines are sent (short snippets possible) — never full file contents. Max one rescue per turn, clearly attributed in the activity log.",
    retry: "Retry", sessionDeleted: "Session deleted", connBanner: "Server connection lost — start the server and retry",
    sendFailed: "Failed to send the task", streamBroken: "The turn stream broke mid-way — the agent is likely still running in the background (sessions auto-save)",
    attachTooBig: "File too large (>300KB)", attachTooBigExtract: "File too large (>12MB)", attachUnsupported: "Unsupported format", attachEmpty: "Empty text",
    copy: "Copy", copied: "✓ Copied", failed: "Failed", confirmYes: "Confirm", undoTitle: "Undo the agent last batch (shadow snapshot)",
    secPlugins: "Plugins & Skills",
    secSkills: "Built-in Skills",
    skillsHint: "Core coding skills are ON by default — toggle any skill to tune token budget and avoid unwanted auto-injection.",
    skLocal: "built-in", skWorkspace: "workspace",
    secReasoning: "Reasoning",
    reasoningName: "Reasoning effort — off disables thinking on supporting models",
    reasoningHint: "off = faster execution, less confusion on supporting models (Qwen via /no_think, vLLM native) — applies to every model instantly.",
    pluginsHint: "Every plugin has its OWN independent switch — uncheck one to disable its tools (applies to the next conversation, no restart). Use it to lighten the load for small-context models.",
    pluginsLoading: "Loading plugin list…", pluginsLoadFail: "Could not load the plugin list",
    plTools: "tools", plSkills: "skills", plNative: "built-in", plUnavailable: "unavailable", plApplyNote: "Changes apply when the next conversation starts",
    searchSessionsPh: "Search sessions…",
    searchSettingsPh: "Filter settings…",
    backWorkspace: "Back to workspace",
    sgrpPrefs: "Preferences",
    sgrpIntel: "Intelligence",
    sgrpTools: "Security & Tools",
    secTimeline: "Timeline & Cards",
    secTimelineSub: "All tool outputs, shell runs, and reasoning stay sealed inside separate cards — pick your preferred layout.",
    secAppearanceSub: "Pick your visual design system and color mode (Dark / Light / System) — saved and applied instantly.",
    fThemeStyle: "Interface Theme",
    fThemeStyleDesc: "Changes surfaces, hairline geometry, and workspace layout style",
    tsMonolithDesc: "Monochrome precision with 1px hairlines",
    tsEditorialDesc: "Warm editorial calm with Terracotta accent",
    tsMissionDesc: "Engineering cockpit with live phase strip",
    fThemeDesc: "Dark, Light, or synced automatically with your OS",
    themeSystem: "System",
    fLangDesc: "Interface language with smart Arabic/English bidi flow",
    fTelemetryDesc: "Store local turn timings for Session Replay (never leaves device)",
    cycleThemeTitle: "Switch Dark / Light / System mode",
    fTimelineStyle: "Timeline Card Layout",
    fTimelineStyleDesc: "Applies instantly to the active chat and all future turns",
    tlRailTitle: "1. Detached Rail",
    tlRailDesc: "Master collapse pill branching into separate cards along a vertical rail.",
    tlStackTitle: "2. Stacked Wallet Deck",
    tlStackDesc: "Layered peeking card deck that fans out into separate cards on click.",
    tlBentoTitle: "3. Bento Spotlight",
    tlBentoDesc: "Compact horizontal category cards with a shared spotlight drawer below.",
    tlStoryTitle: "4. Milestone Story",
    tlStoryDesc: "Independent milestone cards between quiet narrative lines with Collapse All.",
    secSubagentsNav: "Subagents",
    secSubagentsTitle: "Subagents & Multi-Agent",
    secSubagentsSub: "Control subagent delegation by environment — keep lightweight for local servers or enable multi-agent for Cloud APIs.",
    subBadgeExplorer: "Default · Local",
    subModeExplorerTitle: "Explorer Only",
    subModeExplorerDesc: "Main agent + read-only explorer only. Zero extra token overhead — ideal for local llama-server (-np 1).",
    subChipZeroOverhead: "0 extra tokens",
    subBadgeSequential: "Local + Cloud",
    subModeSequentialTitle: "Sequential Specialists",
    subModeSequentialDesc: "One agent at a time in fresh isolated contexts: adds an impartial read-only Reviewer for git diff & tests.",
    subBadgeParallel: "Cloud / Multi-Slot",
    subModeParallelTitle: "Parallel Workers",
    subModeParallelDesc: "Run 2–3 autonomous coding workers concurrently inside isolated git worktrees for independent slices.",
    subLocalWarn: "Local server detected: Parallel Workers sends concurrent requests at once. If llama-server runs with -np 1, requests will queue and lose KV cache. Use Sequential Specialists for local single-slot servers, or Parallel Workers with Cloud APIs / -np >= 2.",
    subMaxWorkers: "Max parallel workers",
    subMaxWorkersDesc: "Upper cap on simultaneous coding workers in Parallel mode.",
    subIsolateWt: "Isolate workers in Git worktrees",
    subIsolateWtDesc: "Each parallel worker edits its own temporary branch so files never collide.",
    subReviewerRo: "Read-only Reviewer access",
    subReviewerRoDesc: "The review subagent inspects git diff and runs tests without modifying source files.",
    fAutoCollapse: "Auto-collapse work cards on turn end",
    fAutoCollapseDesc: "Keeps the feed calm by folding work cards once the final reply lands",
    fMaskSecrets: "Mask tokens & secrets in card previews",
    fMaskSecretsDesc: "Automatically redacts Bearer tokens and API keys in shell previews",
    secConnectionSub: "Configure your local inference server (llama.cpp, LM Studio, Ollama) or any OpenAI-compatible cloud API.",
    secGenSub: "Tune memory budget, generation limits, and autonomous tool step caps per turn.",
    secPermissionsSub: "Decide which actions CanAgent runs automatically versus asking your explicit approval first.",
    secWorkspaceSub: "Active project folder where CanAgent reads files, applies edits, and executes commands.",
    secBrowserSub: "Configure automated browser engine behavior and Chrome CDP attachment.",
    secFallbackSub: "Optional safety net: if a local model stalls mid-turn, a cloud model provides one directive and local resumes.",
    rDescOff: "Fastest direct execution — disables thinking tokens on supporting models.",
    rDescLow: "Light, fast reasoning for quick edits and routine coding steps.",
    rDescMedium: "Balanced speed and depth for multi-file features and debugging.",
    rDescHigh: "Deepest planning for complex architecture and root-cause fixes.",
  },
};

/* ─── state ────────────────────────────────────────────────── */
const baseFetch = (p, o) => fetch(p, o);   // same-origin API helper

const S = {
  lang: store.get("ca-lang") || "en",
  theme: store.get("ca-theme") || "system", // "dark" | "light" | "system"
  themeStyle: store.get("ca-theme-style") || "editorial", // "monolith" | "editorial" | "mission"
  timelineStyle: store.get("ca-timeline-style") || "rail", // "rail" | "stack" | "bento" | "story"
  timelineAutoCollapse: store.get("ca-timeline-collapse") !== "false",
  maskSecrets: store.get("ca-mask-secrets") !== "false",
  config: null,
  busy: false,
  mode: "build", // ROADMAP 1.5: build | plan (reflected from /api/state)
  activeSession: null,
  pendingApprovalId: null,
  attachments: [], // {name, text, loading?, error?} — chat message attachments
  cwd: "", // workspace path (terminal group cards show it)
};
window.S = S;

const $ = (id) => document.getElementById(id);
const chat = $("chat");
let assistantBuf = null;   // streaming assistant <div> (created LAZILY — see assistant-delta)
let assistantPending = ""; // raw deltas of the open text block, visible text not guaranteed yet
// R-A (live RCA 11/11, markdown-editor video): pre-tool narration renders
// as ONE compact line — the full round text collapses behind a click-open
// body INSIDE the bubble. Full prose is reserved for the FINAL answer.
let lastNarrBubble = null; // { el } — compact line eligible for done-time promotion
// DUPLICATE-BIRTH SHIELD (live RCA 2026-11-12): tool-start flushes the open
// stream bubble as a "→ narration" line — and the round-final assistant-round
// event then found assistantBuf null and lazy-birthed a TWIN of the same text
// AFTER the tool card (every tool round showed its narration twice). The
// flushed stream's id + element are recorded here so assistant-round updates
// THAT block in place (append-only law intact) instead of appending a copy.
let lastFlushedNarr = null;   // { id, el } — the stream block flushed at tool-start
let assistantStreamId = null; // server stream id ("sN") of the open/last text block
let heldStreamInDeck = null;  // { id, raw, diag } — streaming text held inside TurnDeck (never paints outside mid-turn)
let pendingFinalReply = null; // { id, text } — clean round text buffered until `done` proves no tool-start follows

/* ─── TL — one append-only timeline state (the "reducer" store) ────────
 * Every displayed timeline item = { id, kind, el }, kind ∈ thought/text/tool.
 * LAWS (user spec):
 *   1. APPEND-ONLY — each item is appended ONCE at the flow end; nothing
 *      ever moves, nothing is ever removed and re-added after display.
 *   2. IN-PLACE UPDATES ONLY — by stable id (TL.els), never by position.
 *   3. IDENTITY = SERVER ID, not index (the React `key` rule, DOM edition). */
const TL = { items: [], els: new Map() };
let tlTextSeq = 0;   // disambiguates text blocks opened within the same stream

function tlLast() { return TL.items[TL.items.length - 1] || null; }
/** The blinking cursor belongs to the LAST working text block ONLY — any
 *  element appended after it (new block, tool chip, thought) or the turn
 *  end retires it. (A frozen block must never keep a live cursor.) */
function tlKillStaleCursors() {
  document.querySelectorAll("#chat .cursor").forEach((c) => c.remove());
}
function tlRegister(kind, id, el) {
  TL.items.push({ id, kind, el });
  if (id) TL.els.set(id, el);
  return el;
}
function tlReset() {
  TL.items.length = 0;
  TL.els.clear();
  // MEMORY FIX (deep dive 2026-11-15): these Maps kept the dead chat's
  // detached DOM rows alive for the life of the page — clear them with the rest.
  toolChips.clear();
  toolMeta.clear();
  wfCards.clear();
  assistantBuf = null;
  assistantPending = "";
  lastNarrBubble = null;
  lastFlushedNarr = null;
  assistantStreamId = null;
  heldStreamInDeck = null;
  pendingFinalReply = null;
  if (window.CanTimeline) window.CanTimeline.reset();
}
/** THE placement rule — the whole ordering fix in one function.
 *  The open work group is reusable ONLY while it is literally the last
 *  cluster in #chat. Any content appended after it (a text bubble, a dim
 *  line) SEALS it: closeWorkGroup() first, and the next item lands BELOW.
 *  This kills both out-of-order paths: a new thought card slipping back
 *  into an old group ABOVE already-shown text, and chips stacking above
 *  narration. */
function tlHost(kind) {
  if (kind === "text") { closeWorkGroup(); return chat; }
  const groupIsLast = toolGroup && document.body.contains(toolGroup) && chat.lastElementChild === toolGroup;
  if (groupIsLast) return toolGroup.querySelector(".tg-body");
  closeWorkGroup();
  return ensureToolGroup().querySelector(".tg-body");
}

/* Activity persistence constants + merge-chain state live HERE (top scope):
   init() runs early (clearActivity/restoreActivity touch lastActEl) — any
   binding they reach that is declared below the boot call is TDZ-dead at
   that moment (live: "init failed: Cannot access 'lastActEl'" broke the
   whole init chain — this exact placement is the fix). */
const ACTIVITY_STORE_KEY = "canagent.activity.v1";
const ACTIVITY_KEEP = 100;
let lastActEl = null, lastActCount = 0;

/* ─── boot ─────────────────────────────────────────────────── */
init();

/** F3 FIX (deep dive 2026-11-15): the server no longer sets the ca_token
 *  cookie on unauthenticated GET / — the credential reaches the UI through
 *  the URL fragment Electron appends (#token=…, never sent on the wire).
 *  We persist it, plant the cookie every fetch/SSE rides on, and strip the
 *  fragment from the address bar. Reloads restore from localStorage. */
function authBootstrap() {
  const fromHash = (location.hash.match(/token=([A-Za-z0-9._-]+)/) || [])[1];
  let stored = null;
  try { stored = localStorage.getItem("ca_token"); } catch { /* sandboxed */ }
  if (fromHash) {
    try { localStorage.setItem("ca_token", fromHash); } catch { /* sandboxed */ }
    history.replaceState(null, "", location.pathname + location.search);
    stored = fromHash;
  }
  if (stored) document.cookie = "ca_token=" + stored + "; Path=/; SameSite=Strict";
}

async function init() {
  try {
    authBootstrap(); // F3: ca_token cookie from the #token= fragment (before ANY fetch)
    applyLang(S.lang);
    applyThemeStyle(S.themeStyle);
    applyTheme(S.theme);
    applyTimelineStyle(S.timelineStyle);
    bindSystemThemeWatcher();
    bindUI();
    window.__initDone = true;
    clearActivity();
    restoreActivity(); // Phase: activity survives restarts (localStorage, last 100 cards)
    void refreshFiles(); // panel refresh must never depend on the restore chain
    await refreshState();
    await loadHistory();
    void refreshFiles(); // again, in case the restored session reveals files
    refreshSessions();
    recheckConnection();
  } catch (err) {
    window.__initErr = String(err?.stack || err); // visible for diagnostics
    console.error("[canagent] init failed: " + (err?.stack || err));
  }
}

async function refreshState() {
  try {
    const r = await baseFetch("/api/state");
    const st = await r.json();
    S.config = st.config;
    // REDACTION FLAGS (2026-11-05): hasApiKey/hasFallbackApiKey live at the
    // STATE top level — S.config alone drops them, which made a SAVED key
    // look wiped in settings ("stored" placeholder never appeared).
    S.stateFlags = {
      hasApiKey: st.hasApiKey === true,
      hasFallbackApiKey: st.hasFallbackApiKey === true,
      serverCtxTokens: typeof st.serverCtxTokens === "number" ? st.serverCtxTokens : null,
      dataDirInfo: st.dataDirInfo || null,
    };
    // F5: environment overrides silently beat the config file — surface ONCE
    // per unique notice (a warn line in the activity feed).
    if (st.envOverride && S.envOverrideShown !== st.envOverride) {
      S.envOverrideShown = st.envOverride;
      addActivity("warn", "⚠ " + st.envOverride);
    }
    syncReasoningPill();
    if (st.config?.lang === "ar" || st.config?.lang === "en") {
      if (S.lang !== st.config.lang) applyLang(st.config.lang);
      store.set("ca-lang", st.config.lang);
    }
    if (st.config?.theme === "dark" || st.config?.theme === "light" || st.config?.theme === "system") {
      if (S.theme !== st.config.theme) applyTheme(st.config.theme);
      store.set("ca-theme", st.config.theme);
    }
    if (st.config?.themeStyle === "monolith" || st.config?.themeStyle === "editorial" || st.config?.themeStyle === "mission") {
      if (S.themeStyle !== st.config.themeStyle) applyThemeStyle(st.config.themeStyle);
      store.set("ca-theme-style", st.config.themeStyle);
    }
    if (st.config?.timelineStyle === "rail" || st.config?.timelineStyle === "stack" || st.config?.timelineStyle === "bento" || st.config?.timelineStyle === "story") {
      if (S.timelineStyle !== st.config.timelineStyle) applyTimelineStyle(st.config.timelineStyle);
      store.set("ca-timeline-style", st.config.timelineStyle);
    }
    if (typeof st.config?.timelineAutoCollapse === "boolean") {
      S.timelineAutoCollapse = st.config.timelineAutoCollapse;
      store.set("ca-timeline-collapse", String(S.timelineAutoCollapse));
    }
    if (typeof st.config?.maskSecrets === "boolean") {
      S.maskSecrets = st.config.maskSecrets;
      store.set("ca-mask-secrets", String(S.maskSecrets));
    }
    syncTopMeta();
    S.cwd = st.cwd || "";
    S.cwdChosen = st.cwdChosen === true;
    S.mode = st.mode === "plan" ? "plan" : "build";
    if (typeof $ !== "undefined" && $("mode-build")) {
      $("mode-build").classList.toggle("active", S.mode !== "plan");
      $("mode-plan").classList.toggle("active", S.mode === "plan");
    }
    document.querySelector(".composer-card")?.classList.toggle("plan-active", S.mode === "plan");
    renderTopRightTaskPlan(st.taskState || null, { autoOpen: false });
    // VIDEO-SPEC composer chrome: mode pill + model pill follow server truth
    if (typeof $ !== "undefined" && $("mode-pill")) syncModeChrome(S.mode);
    syncModelPill();
    // queue sync after a page refresh mid-turn: re-render pending cards
    // (server truth wins — the drain may have consumed some while away)
    document.querySelectorAll(".pending-card").forEach((el) => el.remove());
    for (const q of Array.isArray(st.queue) ? st.queue : []) addPendingBubble(q.id, q.text);
    prunePendingDock();
    const shown = S.cwdChosen ? st.cwd : I18N[S.lang].workspaceNone;
    // SIDEBAR shows the FOLDER NAME only (user spec) — the full path stays
    // on hover (title) and in Settings/header.
    const folder = S.cwdChosen ? (st.cwd.split(/[\\/]/).filter(Boolean).pop() || st.cwd) : shown;
    $("workspace-path").textContent = folder;
    $("workspace-path").title = S.cwdChosen ? st.cwd : "";
    $("settings-cwd").textContent = shown;
    const tc = $("top-cwd"); // removed (tagline) — null-safe
    if (tc) tc.textContent = shown;
    await refreshModels();
  } catch { /* offline */ }
}

async function loadHistory() {
  try {
    const r = await baseFetch("/api/history");
    const { messages } = await r.json();
    renderRestored(messages, S.activeSession);
    scrollBottom();
  } catch { /* fresh */ }
}

/* ─── UI wiring ────────────────────────────────────────────── */
  // ROADMAP 1.5 — agent mode toggle (build | plan)
  const setModeUi = (mode) => {
    $("mode-build").classList.toggle("active", mode !== "plan");
    $("mode-plan").classList.toggle("active", mode === "plan");
    document.querySelector(".composer-card")?.classList.toggle("plan-active", mode === "plan");
    $("input").placeholder = mode === "plan"
      ? I18N[S.lang].planPlaceholder
      : I18N[S.lang].inputPlaceholder;
    syncModeChrome(mode); // VIDEO-SPEC composer pill: 🛡 Full access | Plan
    syncTopMeta();
  };
  const switchMode = async (mode) => {
    try {
      const r = await baseFetch("/api/mode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }) });
      const j = await r.json().catch(() => ({}));
      if (j.ok) { setModeUi(j.mode); addActivity("info", mode === "plan" ? "📋 Plan mode — read-only exploration" : "🔨 Build mode — full access"); }
      else addActivity("warn", "Mode switch: " + (j.error || "failed"));
    } catch { addActivity("warn", "Mode switch failed — server unreachable"); }
  };
  $("mode-build").onclick = () => { if (S.mode !== "build") { S.mode = "build"; void switchMode("build"); } };
  $("mode-plan").onclick = () => { if (S.mode !== "plan") { S.mode = "plan"; void switchMode("plan"); } };
  // VIDEO-SPEC composer mode menu: 🛡 Full access ▾ opens a Build/Plan picker
  {
    const pill = $("mode-pill"), mlist = $("mode-menu-list");
    if (pill && mlist) {
      pill.onclick = (e) => { e.stopPropagation(); mlist.classList.toggle("hidden"); };
      document.addEventListener("click", (e) => {
        if (!mlist.classList.contains("hidden") && !mlist.contains(e.target) && e.target !== pill) mlist.classList.add("hidden");
      });
      mlist.querySelectorAll("button[data-m]").forEach((b) => {
        b.onclick = (e) => {
          e.stopPropagation();
          const m = b.getAttribute("data-m");
          mlist.classList.add("hidden");
          if (S.mode !== m) { S.mode = m; void switchMode(m); } else setModeUi(m);
        };
      });
    }
  }

function bindUI() {
  // ROADMAP 0.7: /api/new is busy-guarded server-side — a click mid-turn
  // stops the run first, waits for it to settle, then starts fresh.
  $("btn-new-chat").onclick = async () => {
    if (S.busy) {
      addActivity("info", "Stopping the running turn before starting a new chat…");
      await baseFetch("/api/stop", { method: "POST" }).catch(() => {});
      chatAbort?.abort(); // the old run must not render into the fresh timeline
      for (let i = 0; i < 40 && S.busy; i++) await new Promise((r) => setTimeout(r, 250));
    }
    await baseFetch("/api/new", { method: "POST" });
    chat.innerHTML = ""; tlReset(); S.activeSession = null; renderTopRightTaskPlan(null); showWelcome(); refreshSessions();
  };
  $("btn-settings").onclick = openSettings;
  $("btn-close-settings").onclick = closeSettings;
  $("btn-cancel-settings").onclick = closeSettings;
  $("btn-save-settings").onclick = saveSettings;
  $("btn-workflows").onclick = openWorkflowCenter;
  $("btn-close-wfcenter").onclick = closeWorkflowCenter;
  $("btn-workspace").onclick = chooseFolder;
  $("btn-workspace-2").onclick = chooseFolder;
  // ROADMAP 0.1 — shadow-git undo: revert the agent's LAST mutating batch.
  // Busy-guarded server-side (409); result is announced in the Activity panel
  // because undo runs between turns (no live SSE to carry a warn).
  $("btn-undo").onclick = async () => {
    if (S.busy) { addActivity("warn", "Stop the running turn before undoing"); return; }
    try {
      const r = await baseFetch("/api/undo", { method: "POST" });
      const j = await r.json().catch(() => ({}));
      if (j.ok) {
        addActivity("info", "↩ undone: " + (j.undone || "last batch"));
        void refreshFiles();
        void refreshTree({ force: true });
      } else {
        addActivity("warn", "↩ undo: " + (j.error || "nothing to undo"));
      }
    } catch { addActivity("warn", "↩ undo failed — server unreachable"); }
    void syncUndoState(); // re-arm/disable the button to match the repo state
  };
  void syncUndoState(); // initial disabled-when-nothing-to-undo pass
  if ($("btn-lang")) $("btn-lang").onclick = () => { const nl = S.lang === "ar" ? "en" : "ar"; applyLang(nl); store.set("ca-lang", nl); void quickSave({ lang: nl }); };
  if ($("btn-theme")) $("btn-theme").onclick = () => { const nt = S.theme === "dark" ? "light" : "dark"; applyTheme(nt); store.set("ca-theme", nt); void quickSave({ theme: nt }); };
  const cycleThemeMode = () => {
    const order = ["dark", "light", "system"];
    const nt = order[(order.indexOf(S.theme) + 1) % order.length];
    applyTheme(nt);
    store.set("ca-theme", nt);
    void quickSave({ theme: nt });
  };
  if ($("top-style-pill")) $("top-style-pill").onclick = cycleThemeMode;
  if ($("btn-theme-quick")) $("btn-theme-quick").onclick = cycleThemeMode;
  const sessSearch = $("session-search");
  if (sessSearch) {
    sessSearch.addEventListener("input", () => {
      const q = sessSearch.value.trim().toLowerCase();
      document.querySelectorAll("#sessions-list .session-item").forEach((row) => {
        const txt = (row.querySelector(".s-name")?.textContent || row.textContent || "").toLowerCase();
        row.style.display = !q || txt.includes(q) ? "" : "none";
      });
    });
  }
  $("btn-recheck").onclick = () => recheckConnection();
  // UNIFIED ACTION BUTTON: send (idle) ⇄ stop (running) — one button, no pill
  $("btn-send").onclick = async () => {
    if (S.busy) {
      userStoppedTurn = true;
      await baseFetch("/api/stop", { method: "POST" }).catch(() => {});
      // Let the server SSE stream deliver its honest `done` event (stopped:true)
      // before forcing a client-side abort; avoids fake "stream broke" cards.
      const abortRef = chatAbort;
      setTimeout(() => { if (chatAbort === abortRef) abortRef?.abort(); }, 1800);
      setTimeout(() => void refreshTree({ force: true }), 450);
      return;
    }
    send();
  };
  // ATTACH MENU (user spec 12/11): one [+] button → file / image / folder;
  // the clamp+counter chip is gone (chips above the box carry the state).
  $("btn-attach").onclick = (e) => {
    e.stopPropagation();
    $("attach-menu").classList.toggle("hidden");
  };
  document.addEventListener("click", (e) => {
    const menu = $("attach-menu");
    if (menu && !menu.classList.contains("hidden") && !menu.contains(e.target) && e.target !== $("btn-attach")) menu.classList.add("hidden");
  });
  document.querySelectorAll("#attach-menu button").forEach((b) => {
    b.onclick = () => {
      $("attach-menu").classList.add("hidden");
      $(b.dataset.act === "image" ? "image-input" : b.dataset.act === "folder" ? "folder-input" : "file-input").click();
    };
  });
  const handleFiles = async (e) => {
    const files = [...(e.target?.files ?? [])];
    for (const f of files) await addAttachmentFile(f);
    e.target.value = ""; // allow re-picking the same file later
  };
  $("file-input").onchange = handleFiles;
  $("image-input").onchange = handleFiles;
  // folder attach: every file inside arrives with a webkitRelativePath —
  // keep it as the chip name so nested structure stays readable
  $("folder-input").onchange = async (e) => {
    const files = [...(e.target?.files ?? [])];
    for (const f of files) await addAttachmentFile(f, f.webkitRelativePath || f.name);
    e.target.value = "";
  };
  bindDragDrop();
  $("btn-approve").onclick = () => answerApproval(true);
  $("btn-deny").onclick = () => answerApproval(false);
  $("btn-clear-activity").onclick = clearActivity;
  bindPanel(); // tabs + collapse + drag-resize
  // reasoning level is controlled inside the model·reasoning popover now
  // MODEL SELECT removed from the sidebar (5.4 UX): the composer pill's
  // picker is the single model surface — guard every legacy reference.
  const msEl = $("model-select");
  if (msEl) msEl.onchange = () => quickSave({ model: msEl.value });
  // MODEL PICKER wirings: the composer pill opens the FULL synced list
  // (was: a dead chevron that only opened Settings), and the Settings
  // Model-name field gets a ▾ browse button with the same list — both feed
  // the same onPick → quickSave → syncModelPill path, so all surfaces stay
  // in lockstep.
  $("model-pill").onclick = () => openModelPicker($("model-pill"), (m) => void quickSave({ model: m }),
    { withReasoning: true, closeOnPick: false }); // stay open to tune effort
  const cfgBrowse = $("cfg-model-browse");
  if (cfgBrowse) cfgBrowse.onclick = () => openModelPicker(cfgBrowse, (m) => {
    $("cfg-model").value = m;
    // AUTOSAVE (user spec: pick = save): a programmatic value set fires no
    // events — dispatch `change` so the live-save listener persists it.
    $("cfg-model").dispatchEvent(new Event("change", { bubbles: true }));
  }, { closeOnPick: true });

  const input = $("input");
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  });
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 180) + "px";
    updateSendEnabled(); // empty box + no attachments → Send greyed out
  });
  updateSendEnabled();
  document.addEventListener("keydown", (e) => {
    // Y key approval (like the TUI) — Escape moved to the unified handler (UX 1.0)
    if ((e.key === "y" || e.key === "Y" || e.key === "ن") && !document.activeElement.matches("input,textarea,select") && S.pendingApprovalId) answerApproval(true);
  });
  // NATIVE CONTEXT MENU (2026-11-05 user request, SCOPED): the Cut/Copy/
  // Paste/Select-all OS menu belongs ONLY to the two conversation surfaces —
  // the #chat message flow and the composer box. Right-clicks in the
  // sidebars / right panel / header do NOTHING (user spec: the menu must
  // not appear there).
  const inChatArea = (el) =>
    !!(el && (el.closest?.("#chat") || el.closest?.("footer.composer")));
  document.addEventListener("contextmenu", (e) => {
    const t = e.target;
    if (!inChatArea(t)) return; // outside chat + composer: no menu at all
    const editable = !!(t && (t.matches?.("input,textarea,[contenteditable='true'],[contenteditable='']") || t.isContentEditable));
    const sel = window.getSelection();
    const selection = !!(sel && String(sel).length > 0) || (editable && typeof t.selectionStart === "number" && t.selectionEnd > t.selectionStart);
    e.preventDefault();
    if (window.canagent?.ctxMenu) {
      window.canagent.ctxMenu({ editable, selection, selectAllLabel: I18N[S.lang].ctxSelectAll });
    }
  });
  // SELECT ALL = THE CONVERSATION ONLY (2026-11-05 user spec): Ctrl+A with
  // no field focused (and the menu's chat "Select All" item) selects the
  // #chat contents — NOT the whole page (old behavior highlighted the
  // sidebars, header and buttons too). Inside inputs the native per-field
  // select-all stays untouched.
  const selectAllChat = () => {
    const chatEl = $("chat");
    if (!chatEl) return;
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(chatEl);
    sel.removeAllRanges();
    sel.addRange(range);
  };
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a") {
      const a = document.activeElement;
      if (a && a.matches?.("input,textarea,[contenteditable='true'],[contenteditable=''],select")) return;
      e.preventDefault(); // beat Chromium's whole-page selectAll
      selectAllChat();
    }
  }, true);
  // menu item (main process) → chat-scoped select all
  if (window.canagent?.onSelectAllChat) window.canagent.onSelectAllChat(selectAllChat);
  // PASTE IMAGES / COPIED FILES straight into the composer (2026-11-05):
  // Ctrl+V with a screenshot or Explorer-copied files attaches them through
  // the SAME pipeline as the 📎 button; plain text paste stays native.
  const composerInput = $("input");
  composerInput.addEventListener("paste", async (e) => {
    const items = [...(e.clipboardData?.items ?? [])];
    const files = items.filter((i) => i.kind === "file").map((i) => i.getAsFile()).filter(Boolean);
    if (!files.length) return; // normal text paste — untouched
    e.preventDefault();
    for (const f of files) await addAttachmentFile(f);
  });
}

function applyLang(lang) {
  S.lang = lang;
  if (typeof syncPanelI18n === "function") syncPanelI18n(); // panel follows instantly
  const dict = I18N[lang];
  document.documentElement.lang = lang;
  document.documentElement.dataset.lang = lang;
  document.documentElement.dir = "ltr"; // layout pinned; text bidi via CSS
  // LAYOUT PINNED LTR: the sidebar stays LEFT and the panel stays RIGHT in
  // both languages — only the TEXT direction inside content changes (via
  // unicode-bidi: plaintext in CSS). The old dir-flip mirrored the whole
  // app, which read as broken (user report 29/10).
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const k = el.getAttribute("data-i18n");
    if (dict[k]) el.textContent = dict[k];
  });
  document.querySelectorAll("[data-i18n-ph]").forEach((el) => {
    const k = el.getAttribute("data-i18n-ph");
    if (dict[k]) el.setAttribute("placeholder", dict[k]);
  });
  document.querySelectorAll("select[data-i18n-options] option[data-i18n]").forEach((o) => {
    const k = o.getAttribute("data-i18n");
    if (dict[k]) o.textContent = dict[k];
  });
  const ph = document.querySelector("[data-i18n-placeholder]");
  if (ph && dict.inputPlaceholder) ph.placeholder = dict.inputPlaceholder;
  // VIDEO-SPEC composer chrome re-localizes (mode pill label + per-mode placeholder)
  if (typeof $ !== "undefined" && $("mode-pill") && typeof S !== "undefined") syncModeChrome(S.mode);
  // UX 1.0 — localized tooltips (aria-label mirrors the title so the pending
  // dock's icon-only buttons stay accessible in BOTH languages)
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    const k = el.getAttribute("data-i18n-title");
    if (dict[k]) {
      el.title = dict[k];
      if (el.getAttribute("aria-label")) el.setAttribute("aria-label", dict[k]);
    }
  });
  if ($("btn-lang")) $("btn-lang").textContent = lang === "ar" ? "EN" : "ع";
  document.querySelectorAll("#cfg-lang button").forEach((b) => {
    b.className = b.getAttribute("data-v") === lang ? "active" : "";
  });
  // live telemetry text follows the display language, and the send button
  // keeps its BUSY SHAPE (applyLang must not revert ⏹ → ➤ mid-run)
  document.querySelectorAll(".think-card .think-label").forEach((el) => { el.textContent = dict.thinking; });
  const sp = document.querySelector(".live-spinner span:last-child");
  if (sp) sp.textContent = dict.working;
  const bs = $("btn-send");
  if (bs && S.busy) bs.innerHTML = '<span class="stop-square"></span>';
  // WELCOME re-render (user spec): the welcome center must follow the
  // display language — rebuild it if it is still on screen (no messages yet)
  const w = $("welcome");
  if (w && !document.querySelector("#chat .msg")) {
    w.remove();
    showWelcome();
  }
  if (typeof refreshSessions === "function") refreshSessions();
  // TERMINAL strip follows the language too (the "+ New path" chip) —
  // same re-render the tab switch does, only when the pane is visible
  const termPane = document.querySelector("#pane-terminal");
  if (termPane && !termPane.classList.contains("hidden") && typeof initTerminal === "function") void initTerminal();
  if (typeof syncTopMeta === "function") syncTopMeta();
  if (window.CanTimeline) window.CanTimeline.reRenderAll();
}

function resolveThemeMode(mode) {
  if (mode === "system") {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return mode === "light" ? "light" : "dark";
}
function bindSystemThemeWatcher() {
  if (bindSystemThemeWatcher._bound || !window.matchMedia) return;
  bindSystemThemeWatcher._bound = true;
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (S.theme === "system") applyTheme("system");
  };
  if (typeof mq.addEventListener === "function") mq.addEventListener("change", onChange);
  else if (typeof mq.addListener === "function") mq.addListener(onChange);
}
function topModeIcon(modeKey) {
  if (modeKey === "light") {
    return '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="3"/><path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1 1M11.5 11.5l1 1M12.5 3.5l-1 1M4.5 11.5l-1 1"/></svg>';
  }
  if (modeKey === "dark") {
    return '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12.8 10.2A5.3 5.3 0 0 1 5.8 3.2a5.4 5.4 0 1 0 7 7z"/></svg>';
  }
  return '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="5.5"/><path d="M8 2.5v11A5.5 5.5 0 0 1 8 2.5z" fill="currentColor"/></svg>';
}

function syncTopMeta() {
  const pill = $("top-style-pill");
  if (pill) {
    const tName = { monolith: "Monolith", editorial: "Editorial", mission: "Mission" }[S.themeStyle] || "Editorial";
    const tlName = { rail: "Rail", stack: "Stack", bento: "Bento", story: "Story" }[S.timelineStyle] || "Rail";
    const modeKey = S.theme === "system" ? "system" : (S.theme === "light" ? "light" : "dark");
    const modeTag = modeKey === "system" ? "Auto" : (modeKey === "light" ? "Light" : "Dark");
    pill.innerHTML =
      `<span class="ts-ico">${topModeIcon(modeKey)}</span>` +
      `<span>${esc(tName)}</span>` +
      `<span class="ts-sep">·</span>` +
      `<span class="ts-mode">${esc(modeTag)}</span>` +
      `<span class="ts-sep">·</span>` +
      `<span>${esc(tlName)}</span>`;
  }
  const mb = $("top-mode-badge");
  if (mb) {
    mb.textContent = S.mode === "plan" ? (I18N[S.lang]?.modePlanShort || "Plan") : (I18N[S.lang]?.modeBuildShort || "Build");
    mb.classList.toggle("plan", S.mode === "plan");
  }
}
function applyTheme(theme) {
  const valid = theme === "dark" || theme === "light" || theme === "system" ? theme : "system";
  S.theme = valid;
  const resolved = resolveThemeMode(valid);
  document.documentElement.setAttribute("data-theme", resolved);
  document.documentElement.setAttribute("data-theme-mode", valid);
  document.querySelectorAll("#cfg-theme button").forEach((b) => {
    b.className = b.getAttribute("data-v") === valid ? "active" : "";
  });
  syncTopMeta();
  syncXtermTheme();
}
function applyThemeStyle(style) {
  const valid = style === "monolith" || style === "editorial" || style === "mission" ? style : "editorial";
  S.themeStyle = valid;
  document.documentElement.setAttribute("data-theme-style", valid);
  document.querySelectorAll("#cfg-theme-style .v-card").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-v") === valid);
  });
  syncTopMeta();
  syncXtermTheme();
}
function applyTimelineStyle(style) {
  const valid = style === "stack" || style === "bento" || style === "story" ? style : "rail";
  S.timelineStyle = valid;
  document.documentElement.setAttribute("data-timeline-style", valid);
  document.querySelectorAll("#cfg-timeline-style .v-card").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-v") === valid);
  });
  syncTopMeta();
  if (window.CanTimeline) window.CanTimeline.reRenderAll();
}
/** Paint every live xterm session with the CURRENT theme tokens (--term-bg /
 *  --term-fg from styles.css). Called on apply + on session creation. */
function syncXtermTheme() {
  if (!termXtermAvailable()) return;
  const cs = getComputedStyle(document.documentElement);
  const bg = (cs.getPropertyValue("--term-bg") || "#0d0d0d").trim();
  const fg = (cs.getPropertyValue("--term-fg") || "#d4d4d4").trim();
  for (const { term } of xtermSessions.values()) {
    term.options.theme = { background: bg, foreground: fg, cursor: fg };
  }
}

/* ─── chat flow (SSE) ──────────────────────────────────────── */
async function send(preset) {
  const input = $("input");
  // reject non-string presets (click events etc.) — fall back to the textarea
  const text = (typeof preset === "string" ? preset : input.value).trim();
  if (!text) return;
  // BUSY → STEERING QUEUE: the composer stays open during a run; the note is
  // queued server-side and injected as a real turn after the current one ends
  if (S.busy) { await queueSteer(text); input.value = ""; input.style.height = "auto"; return; }
  // first run, no workspace yet → prompt + open the native picker
  if (!S.cwdChosen && window.canagent?.pickFolder) {
    addDim(I18N[S.lang].needWorkspace);
    chooseFolder();
    return;
  }
  input.value = ""; input.style.height = "auto";
  hideWelcome();
  addUser(text);
  setBusy(true);
  // the server auto-creates the session file ~2s into the first turn — pick
  // it up right after so a brand-new conversation lands in the list immediately
  setTimeout(() => void refreshSessions(), 3000);
  const attachments = S.attachments; // consumed by runChat, cleared after
  S.attachments = [];
  renderAttachments();
  try {
    await runChat(text, attachments);
  } catch (err) {
    console.error("send failed: " + (err?.stack || err));
    // stream broke mid-turn (network/proxy kill). The agent server may STILL
    // be running the task in the background — tell the user what happened
    // and refresh the real busy state instead of a cryptic "network error".
    toast("⚠ " + I18N[S.lang].streamBroken, "error", 8000);
    showConnBanner(true, I18N[S.lang].connBanner);
    void refreshState();
  } finally {
    setBusy(false);
  }
}

/* ─── steering queue (pending notes while the agent works) ── */
async function queueSteer(text) {
  try {
    const r = await baseFetch("/api/queue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text }),
    });
    const j = await r.json();
    if (j.ok) addPendingBubble(j.id, text);
    else addDim("⚠ " + (j.error || "queue failed"));
  } catch { addDim("⚠ queue failed"); }
}

/* PENDING DOCK (UX redesign): queued notes no longer float as bubbles inside
 * the conversation — they live in a compact stack docked to the TOP CENTER of
 * the composer, each card mirroring the composer-card look, with icon-only
 * actions: edit · send-now · delete. */
const PC_ICONS = {
  hourglass: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22"/><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>',
  send: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  x: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
};

function pendingDock() {
  let dock = document.getElementById("pending-dock");
  if (!dock) {
    dock = document.createElement("div");
    dock.id = "pending-dock";
    const col = chat.closest(".chat-col") || chat.parentElement;
    // flow layout, inserted right BEFORE the composer footer → the stack sits
    // attached to the top-center of the chat box at any composer height
    const composer = col.querySelector(".composer");
    if (composer) col.insertBefore(dock, composer);
    else col.appendChild(dock);
  }
  return dock;
}

function pcButton(cls, icon, i18nKey, onclick) {
  const b = document.createElement("button");
  b.className = "pc-btn " + cls;
  // i18n LIVE: pass the I18N dict KEY (not resolved text) — the initial title
  // resolves from the current language, and data-i18n-title lets applyLang
  // re-localize every docked card the moment the language flips.
  b.setAttribute("data-i18n-title", i18nKey);
  const title = (I18N[S.lang] && I18N[S.lang][i18nKey]) || i18nKey;
  b.title = title;
  b.setAttribute("aria-label", title);
  b.innerHTML = icon;
  b.onclick = onclick;
  return b;
}

async function queueRemove(id) {
  try { await baseFetch("/api/queue/remove", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) }); } catch { /* ignore */ }
}

function addPendingBubble(id, text) {
  const dock = pendingDock();
  const card = document.createElement("div");
  card.className = "pending-card";
  card.dataset.qid = id;

  // compact single-row queue strip: status chip + single-line clamped preview + icon actions
  const row = document.createElement("div");
  row.className = "pc-row";
  const tag = document.createElement("span");
  tag.className = "pc-chip";
  // i18n LIVE: the label rides data-i18n so applyLang re-localizes existing
  // cards when the user flips the interface language (never baked at creation)
  const tagLabel = document.createElement("span");
  tagLabel.setAttribute("data-i18n", "pendingTag");
  tagLabel.textContent = I18N[S.lang].pendingTag || "في الانتظار";
  tag.innerHTML = PC_ICONS.hourglass;
  tag.append(tagLabel);

  const body = document.createElement("div");
  body.className = "pc-text";
  body.dir = "auto";
  // Compact 1-line preview in the dock; full multi-line text stays in hover title, edit textarea, and sendNow
  body.textContent = String(text || "").replace(/\s*\r?\n+\s*/g, " ").trim();
  body.title = String(text || "");

  const sendNow = () => sendPendingNow(id, text, card);
  const actions = document.createElement("div");
  actions.className = "pc-actions";
  actions.append(
    pcButton("pc-edit", PC_ICONS.pencil, "pendingEdit", () => startPendingEdit(card, id, text)),
    pcButton("pc-send", PC_ICONS.send, "pendingSendNow", sendNow),
    pcButton("pc-del", PC_ICONS.trash, "pendingDelete", async () => { await queueRemove(id); card.remove(); prunePendingDock(); }),
  );
  row.append(tag, body, actions);
  card.append(row);
  dock.append(card);
}

/** inline edit mode: text becomes a textarea + save/cancel icons */
function startPendingEdit(card, id, oldText) {
  if (card.querySelector(".pc-editing")) return;
  const body = card.querySelector(".pc-text");
  const actions = card.querySelector(".pc-actions");
  body.style.display = "none";
  actions.style.display = "none";
  const wrap = document.createElement("div");
  wrap.className = "pc-editing";
  const ta = document.createElement("textarea");
  ta.value = oldText;
  ta.rows = Math.min(4, oldText.split("\n").length + 1);
  const btns = document.createElement("div");
  btns.className = "pc-edit-btns";
  const apply = async () => {
    const next = ta.value.trim();
    if (!next || next === oldText) { cancelEdit(); return; }
    await queueRemove(id);
    try {
      const r = await baseFetch("/api/queue", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: next }) });
      const j = await r.json();
      card.remove(); prunePendingDock();
      if (j.ok) addPendingBubble(j.id, next);
    } catch { card.remove(); prunePendingDock(); }
  };
  const cancelEdit = () => { wrap.remove(); body.style.display = ""; actions.style.display = ""; };
  btns.append(
    pcButton("pc-save", PC_ICONS.check, "pendingSave", apply),
    pcButton("pc-cancel", PC_ICONS.x, "pendingCancelEdit", cancelEdit),
  );
  wrap.append(ta, btns);
  card.append(wrap);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); apply(); }
    if (e.key === "Escape") cancelEdit();
  };
}

/** SEND NOW: pull the note out of the queue, stop the running turn (if any),
 *  wait for the stream to settle, then fire it as a REAL message immediately. */
async function sendPendingNow(id, text, card) {
  await queueRemove(id);
  card.remove(); prunePendingDock();
  if (S.busy) {
    await baseFetch("/api/stop", { method: "POST" }).catch(() => {});
    chatAbort?.abort();
    for (let i = 0; i < 50 && S.busy; i++) await new Promise((r) => setTimeout(r, 100));
  }
  $("input").value = text;
  await send();
}

function prunePendingDock() {
  const dock = document.getElementById("pending-dock");
  if (dock && !dock.children.length) dock.remove();
}

/** A queued note just got injected as a real turn — promote its card. */
function promotePendingBubble(id, text) {
  const el = document.querySelector(`.pending-card[data-qid="${CSS.escape(id)}"]`);
  if (el) { el.remove(); prunePendingDock(); }
  addUser(text);
}

/* ─── attachments (📎 / drag & drop) ───────────────────────── */
const TEXT_EXTS = /\.(txt|md|py|js|mjs|ts|tsx|jsx|json|html|htm|css|scss|c|h|cpp|hpp|cs|go|rs|java|kt|rb|php|sh|bat|cmd|ps1|yml|yaml|xml|csv|tsv|ini|cfg|conf|env|sql|toml|log|vue|svelte|swift|gradle|properties)$/i;
const DOC_EXTS = /\.(pdf|docx)$/i;
const IMAGE_EXTS = /\.(png|jpe?g|webp|gif|bmp)$/i;
const MAX_FILE_BYTES = 300 * 1024;   // direct text read cap
const MAX_ATTACHMENTS = 10;

/** VISION ATTACHMENTS — decode + downscale to ≤1600px and re-encode so the
 *  base64 riding the vision wire stays sane (screenshots from modern
 *  displays arrive 4–8MB; the model needs a fraction of that). */
function downscaleImage(file, maxDim) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onerror = () => rej(new Error("read failed"));
    r.onload = () => {
      const img = new Image();
      img.onerror = () => rej(new Error("image decode failed"));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        // small enough already → pass the original data URL untouched
        if (scale >= 1 && file.size < 1_200_000) { res(String(r.result)); return; }
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        res(c.toDataURL(file.type === "image/png" ? "image/png" : "image/jpeg", 0.85));
      };
      img.src = String(r.result);
    };
    r.readAsDataURL(file);
  });
}

function renderAttachments() {
  const row = $("attachments-row");
  if (!row) return;
  row.innerHTML = "";
  row.classList.toggle("hidden", !S.attachments.length);
  updateSendEnabled(); // empty composer + no attachments → Send disabled
  for (const a of S.attachments) {
    const chip = document.createElement("div");
    chip.className = "attach-chip" + (a.error ? " bad" : "") + (a.loading ? " loading" : "");
    const ext = (a.name.split(".").pop() || "?").toLowerCase().slice(0, 4);
    const thumb = a.kind === "image" && a.dataUrl
      ? `<span class="a-thumb" style="background-image:url('${a.dataUrl}')"></span>`
      : `<span class="t-ext" style="background:${EXT_COLORS[ext] || "#64748b"}">${esc(ext)}</span>`;
    const sizeTxt = a.error ? esc(short(a.error, 40))
      : a.loading ? "…"
      : a.kind === "image" ? Math.ceil((a.dataUrl || "").length / 1024) + "K"
      : Math.ceil((a.text || "").length / 1024) + "K";
    // user spec 12/11: chip name ellipsizes in CSS — the FULL name lives in
    // the tooltip (no more 26-char truncation here)
    chip.innerHTML =
      thumb +
      `<span class="a-name" title="${escAttr(a.name)}">${esc(a.name)}</span>` +
      `<span class="a-size mono">${sizeTxt}</span>`;
    const del = document.createElement("button");
    del.className = "a-del";
    del.textContent = "✕";
    del.onclick = () => { S.attachments = S.attachments.filter((x) => x !== a); renderAttachments(); };
    chip.appendChild(del);
    row.appendChild(chip);
  }
}

async function addAttachmentFile(file, nameOverride) {
  if (S.attachments.length >= MAX_ATTACHMENTS) { addDim("⚠ " + (I18N[S.lang].attachMax || "أقصى عدد مرفقات: 10")); return; }
  const a = { name: nameOverride || file.name, text: "", loading: true };
  S.attachments.push(a);
  renderAttachments();
  try {
    if (IMAGE_EXTS.test(a.name)) {
      // VISION attachment — decoded, downscaled ≤1600px, sent as a data URL
      if (file.size > 12 * 1024 * 1024) throw new Error(I18N[S.lang].attachTooBigExtract);
      a.kind = "image";
      a.dataUrl = await downscaleImage(file, 1600);
    } else if (TEXT_EXTS.test(a.name)) {
      if (file.size > MAX_FILE_BYTES) throw new Error(I18N[S.lang].attachTooBig);
      a.text = await file.text();
    } else if (DOC_EXTS.test(a.name)) {
      if (file.size > 12 * 1024 * 1024) throw new Error(I18N[S.lang].attachTooBigExtract);
      const b64 = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(",")[1] || "");
        r.onerror = () => rej(new Error("read failed"));
        r.readAsDataURL(file);
      });
      const r = await baseFetch("/api/extract", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: a.name, dataB64: b64 }),
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "extract failed");
      a.text = j.text;
    } else {
      throw new Error(I18N[S.lang].attachUnsupported);
    }
    a.loading = false;
    if (a.kind !== "image" && !a.text.trim()) a.error = I18N[S.lang].attachEmpty;
  } catch (e) {
    a.loading = false;
    a.error = String(e?.message || e);
    toast(a.error, "error");
  }
  renderAttachments();
}

function bindDragDrop() {
  const chatEl = $("chat");
  let dragDepth = 0;
  chatEl.addEventListener("dragenter", (e) => { e.preventDefault(); dragDepth++; chatEl.classList.add("drag-over"); });
  chatEl.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; chatEl.classList.remove("drag-over"); } });
  chatEl.addEventListener("dragover", (e) => e.preventDefault());  chatEl.addEventListener("drop", async (e) => {
    e.preventDefault();
    dragDepth = 0; chatEl.classList.remove("drag-over");
    const files = [...(e.dataTransfer?.files ?? [])];
    for (const f of files) await addAttachmentFile(f);
  });
}

let chatAbort = null; // aborts the live /api/chat stream on stop / new chat
let userStoppedTurn = false; // distinguishes an explicit Stop click from an unexpected stream drop

async function runChat(message, attachments) {
  assistantBuf = null;
  assistantPending = "";
  userStoppedTurn = false;
  chatAbort = new AbortController();
  const ctrl = chatAbort;
  try {
    const resp = await baseFetch("/api/chat", {
      method: "POST",
      signal: ctrl.signal, // superseded runs must not keep rendering into a wiped timeline
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message,
        ...(attachments && attachments.length
          ? {
              attachments: attachments
                .filter((a) => a.text || a.dataUrl)
                .map((a) => (a.dataUrl ? { name: a.name, dataUrl: a.dataUrl } : { name: a.name, text: a.text })),
            }
          : {}),
      }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: "connection failed" }));
      addDim(err.error || "error");
      return;
    }

    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        let ev;
        try { ev = JSON.parse(payload); } catch { continue; }
        try {
          handleEvent(ev);
        } catch (err) {
          console.error("[canagent] event handler failed (" + ev?.type + "): " + (err?.stack || err));
        }
      }
    }
  } catch (e) {
    if (e?.name === "AbortError") return; // superseded by stop/new-chat — no error UI
    toast(I18N[S.lang].sendFailed + (e?.message ? ` — ${e.message}` : ""), "error");
    showConnBanner(true, I18N[S.lang].connBanner);
  } finally {
    if (chatAbort === ctrl) chatAbort = null;
    assistantBuf = null;
    assistantPending = "";
    $("approval").classList.add("hidden");
    S.pendingApprovalId = null;
    setBusy(false); // never leave the composer locked, whatever happens
    tlKillStaleCursors(); // a dead turn must not keep a blinking cursor
    // TIMER LEAK FIX: a stream that broke mid-thinking never hit stopThinking —
    // freeze the live 🧠 card honestly instead of leaving the timer running.
    if (thinkTimer) stopThinking();
    // Seal any still-spinning timeline phase card if the stream ended/aborted before `done`
    if (window.CanTimeline && window.CanTimeline.getActive && window.CanTimeline.getActive()) {
      try { window.CanTimeline.sealActive(); } catch { /* best-effort */ }
    }
    // EVIDENCE CARD RESILIENCE (deep dive 2026-11-15 + stop fix 2026-11-23):
    // if `done` never arrived, distinguish an explicit Stop click ("stopped")
    // from an unexpected SSE drop ("stream-error").
    if (evidenceTracker) {
      if (userStoppedTurn) {
        addDim("⏹ stopped");
        evidenceTracker.finalTextNote(lastAssistantText || "");
        evidenceTracker.feed({ type: "done", outcome: "stopped" });
      } else {
        addActivity("warn", "⚠ stream interrupted — turn ended without a final report");
        evidenceTracker.finalTextNote(lastAssistantText || "");
        evidenceTracker.feed({ type: "done", outcome: "stream-error" });
      }
      try { appendEvidenceCard(evidenceTracker.snapshot()); } catch { /* card is best-effort */ }
      evidenceTracker = null;
      document.querySelectorAll(".pending-card").forEach((el) => el.remove());
      prunePendingDock();
    }
    userStoppedTurn = false;
  }
}

function ensureAssistantStream(streamId) {
    if (streamId) assistantStreamId = streamId;
    if (!assistantBuf) {
      assistantBuf = document.createElement("div");
      assistantBuf.className = "msg assistant tl-text";
      assistantBuf.innerHTML = "<span class='cursor'></span>";
      collapsePastWork(); // agent moved on → close code views
      // TL placement: a text bubble always opens at the flow end and SEALS
      // the work group above it — later tools/thoughts open BELOW this text,
      // never back inside the group content has grown past.
      tlHost("text").appendChild(assistantBuf);
      tlRegister("text", streamId ? `${streamId}#${++tlTextSeq}` : null, assistantBuf);
      scrollBottom();
    }
    return assistantBuf;
  }

/* ─── OpenCode-style tool groups ───────────────────────────── */
let toolGroup = null;
const toolChips = new Map(); // tool id → row element

/* ROADMAP UX 1.0 — one consistent 16px line-icon set (inline SVG, currentColor)
 * replaces the emoji salad in tool rows. Zero assets, theme-aware. */
const TOOL_ICON_PATHS = {
  // user spec 12/11: redrawn to the lucide-style catalog the user picked
  // (file-text, file-search, folder-search, pencil, file-plus, terminal-2,
  // search, list-check, brain) — still OUR 16×16 outline family: inline
  // paths, stroke 1.4, round caps, currentColor; no asset, no upstream copy.
  read: '<path d="M3.5 1.8h5.2L12.2 5.3v8.9c0 .7-.6 1.3-1.3 1.3H3.5c-.7 0-1.3-.6-1.3-1.3V3.1c0-.7.6-1.3 1.3-1.3z"/><path d="M8.7 1.8v3.5h3.5"/><path d="M5.6 8.2h4.8M5.6 10.6h3.2"/>',
  grep: '<path d="M2.5 4h3.5M2.5 8h2.5M2.5 12h3.5"/><circle cx="10" cy="8" r="3"/><path d="M12.2 10.2l1.8 1.8"/>',
  list: '<path d="M5.5 4h8M5.5 8h8M5.5 12h8"/><circle cx="2.8" cy="4" r="0.9"/><circle cx="2.8" cy="8" r="0.9"/><circle cx="2.8" cy="12" r="0.9"/>',
  glob: '<path d="M1.8 4.1c0-.7.6-1.3 1.3-1.3h2.9l1.4 1.5h5.5c.7 0 1.3.6 1.3 1.3v6.2c0 .7-.6 1.3-1.3 1.3H3.1c-.7 0-1.3-.6-1.3-1.3V4.1z"/><circle cx="7.8" cy="8.4" r="2"/><path d="M9.2 9.8l1.8 1.8"/>',
  walk: '<path d="M8 14V8M8 8L4.5 4.5M8 8l3.5-3.5"/><circle cx="4" cy="4" r="1.6"/><circle cx="12" cy="4" r="1.6"/>',
  bash: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M4.5 6l2.5 2-2.5 2M8.5 10.5h3"/>',
  write: '<path d="M3.5 1.8h5.2L12.2 5.3v8.9c0 .7-.6 1.3-1.3 1.3H3.5c-.7 0-1.3-.6-1.3-1.3V3.1c0-.7.6-1.3 1.3-1.3z"/><path d="M8.7 1.8v3.5h3.5"/><path d="M8 6.6v4M6 8.6h4"/>',
  edit: '<path d="M10.9 2.3a1.7 1.7 0 012.4 2.4l-7.6 7.6-3.3.9.9-3.3z"/><path d="M9.8 3.4l2.4 2.4"/>',
  plan: '<path d="M9.5 4.2h4.3M9.5 8.2h4.3M9.5 12.2h4.3"/><path d="M2.6 4.5l1.2 1.2 2.2-2.4M2.6 8.5l1.2 1.2 2.2-2.4M2.6 12.5l1.2 1.2 2.2-2.4"/>',
  explore: '<circle cx="7.2" cy="7.2" r="4.6"/><path d="M10.5 10.5l3 3"/>',
  thought: '<path d="M8 13.2V3c-.4-.5-1-.8-1.7-.8-1.2 0-2.2.9-2.3 2.1-.9.3-1.6 1.2-1.6 2.2 0 .6.2 1.1.5 1.5-.3.4-.5 1-.5 1.5 0 1 .7 1.9 1.6 2.2.1 1.2 1.1 2.1 2.3 2.1.7 0 1.3-.3 1.7-.8z"/><path d="M8 13.2V3c.4-.5 1-.8 1.7-.8 1.2 0 2.2.9 2.3 2.1.9.3 1.6 1.2 1.6 2.2 0 .6-.2 1.1-.5 1.5.3.4.5 1 .5 1.5 0 1-.7 1.9-1.6 2.2-.1 1.2-1.1 2.1-2.3 2.1-.7 0-1.3-.3-1.7-.8z"/>',
  pyrun: '<path d="M6 3.5h4a2 2 0 012 2V8a2 2 0 01-2 2H6a2 2 0 01-2-2V5.5a2 2 0 012-2z"/><path d="M10 12.5H6"/>',
};
/* user spec 12/11: the timeline tool icons ARE the Lucide set — the official
 * 24-grid paths are vendored in ui/vendor/lucide-tool-icons.js (ISC, see
 * THIRD-PARTY-NOTICES.md) and rendered at 16px / stroke 2 so they look
 * exactly like the lucide.dev catalog. TOOL_ICON_PATHS above stays as the
 * offline fallback (and covers tools with no lucide equivalent). */
const TOOL_LUCIDE_NAME = {
  read: "file-text", edit: "pencil", write: "file-plus", bash: "square-terminal",
  explore: "search", glob: "folder-search", plan: "list-check",
  thought: "brain", grep: "text-search",
};
function toolIcon(name) {
  const lucide = window.LUCIDE_TOOL_ICONS?.[TOOL_LUCIDE_NAME[name] || name];
  if (lucide)
    return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;margin:auto 0">${lucide}</svg>`;
  const p = TOOL_ICON_PATHS[name] || TOOL_ICON_PATHS.bash;
  return `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" style="display:block;margin:auto 0">${p}</svg>`;
}

const EXT_COLORS = { js: "#eab308", mjs: "#eab308", ts: "#3b82f6", tsx: "#38bdf8", jsx: "#eab308", py: "#3b82f6", json: "#94a3b8", md: "#60a5fa", css: "#a78bfa", html: "#fb923c", c: "#65a30d", cpp: "#65a30d", h: "#65a30d", cs: "#22c55e", go: "#22d3ee", rs: "#f97316", java: "#f87171", sh: "#84cc16", cmd: "#84cc16", bat: "#84cc16" };

/** When the agent moves on, close code views (OpenCode behaviour keeps
 *  only the current step expanded) — chip stays clickable to reopen. */
function collapsePastWork() {
  document.querySelectorAll(".tl-row.open").forEach((el) => {
    delete el.dataset.autoOpen;
    el.classList.remove("open");
  });
}

let workTimer = null, workStart = 0;
function ensureToolGroup() {
  if (toolGroup && document.body.contains(toolGroup)) return toolGroup;
  collapsePastWork();
  const g = document.createElement("div");
  g.className = "tool-group";
  // UX 2.0 — Z.ai-style work summary header (live duration, collapsible)
  g.innerHTML =
    `<div class="tg-head">` +
    `<span class="tg-ico"><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M4.5 6l2.5 2-2.5 2M8.5 10.5h3"/></svg></span>` +
    `<span class="tg-label">${esc(I18N[S.lang].workedFor)}</span>` +
    `<span class="tg-time mono">0s</span>` +
    `<span class="tg-counts"></span>` +
    `<span class="tg-chevron">⌄</span></div>` +
    `<div class="tg-body"></div>`;
  g.querySelector(".tg-head").addEventListener("click", () => g.classList.toggle("collapsed"));
  chat.appendChild(g);
  toolGroup = g;
  workStart = Date.now();
  const timeEl = g.querySelector(".tg-time");
  if (workTimer) clearInterval(workTimer);
  workTimer = setInterval(() => {
    if (!timeEl.isConnected) { clearInterval(workTimer); workTimer = null; return; }
    timeEl.textContent = Math.round((Date.now() - workStart) / 1000) + "s";
  }, 500);
  return g;
}
/** UX 2.0 — freeze the work summary timer (turn end / new turn); rows stay visible. */
function closeWorkGroup() {
  if (workTimer) { clearInterval(workTimer); workTimer = null; }
  if (toolGroup && document.body.contains(toolGroup)) {
    const timeEl = toolGroup.querySelector(".tg-time");
    if (timeEl) timeEl.textContent = Math.round((Date.now() - workStart) / 1000) + "s";
  }
  toolGroup = null;
}

function updateGroupCounts(g) {
  const counts = {};
  g.querySelectorAll(".tg-body [data-label]").forEach((el) => {
    const l = el.dataset.label;
    counts[l] = (counts[l] || 0) + 1;
  });
  g.querySelector(".tg-counts").textContent =
    Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ");
}

function countLines(v) { const s = String(v ?? ""); return s === "" ? 0 : s.split("\n").length; }

const LANG_TOKEN_RE = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b|\b(const|let|var|function|return|if|else|elif|for|while|import|from|export|default|class|def|try|catch|except|finally|throw|new|delete|await|async|yield|this|self|null|undefined|true|false|None|True|False|and|or|not|in|is|of|typeof|instanceof|switch|case|break|continue)\b/g;

/** ODOM-safe syntax coloring for one code line (VSCode-dark palette). */
function highlightCodeLine(txt, container) {
  if (txt.length > 240) { container.textContent = txt; return; }
  const re = new RegExp(LANG_TOKEN_RE.source, "g");
  let last = 0, m;
  while ((m = re.exec(txt)) !== null) {
    if (m.index > last) container.appendChild(document.createTextNode(txt.slice(last, m.index)));
    const span = document.createElement("span");
    span.className = m[2] ? "tok-com" : m[1] ? "tok-str" : m[3] ? "tok-num" : "tok-kw";
    span.textContent = m[0];
    container.appendChild(span);
    last = m.index + m[0].length;
  }
  if (last < txt.length) container.appendChild(document.createTextNode(txt.slice(last)));
}

/* ─── GitHub-style Copy Code buttons ───────────────────────────────── */
const copyStore = new WeakMap(); // button → () => text

/** Small GitHub-styled button; getText is read lazily on click. */
function makeCopyBtn(getText, label) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "copy-btn";
  b.textContent = label || I18N[S.lang].copy;
  copyStore.set(b, getText);
  return b;
}

function copyTextToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).catch(() => copyViaTextarea(text));
  }
  return Promise.resolve(copyViaTextarea(text));
}

/** Fallback for renderers where the async clipboard API is unavailable. */
function copyViaTextarea(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); } catch { /* best effort */ }
  ta.remove();
}

// capture phase + stopPropagation: the Copy click must NOT toggle the chip
document.addEventListener("click", (e) => {
  const b = e.target.closest(".copy-btn");
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  const get = copyStore.get(b);
  if (!get) return;
  copyTextToClipboard(get()).then(() => {
    b.classList.add("ok");
    b.textContent = I18N[S.lang].copied;
    setTimeout(() => { b.classList.remove("ok"); b.textContent = I18N[S.lang].copy; }, 1200);
  });
}, true);

/** Wrap every bare <pre> inside a .cb shell with a floating Copy button. */
function enhanceCodeBlocks(root) {
  root.querySelectorAll("pre").forEach((pre) => {
    if (pre.parentElement && pre.parentElement.classList.contains("cb")) return;
    const wrap = document.createElement("div");
    wrap.className = "cb";
    pre.replaceWith(wrap);
    wrap.appendChild(pre);
    wrap.appendChild(makeCopyBtn(() => pre.textContent));
  });
}

/* ─── word-level diff highlighting (GitHub look) ───────────────────── */
const WORD_TOKEN_RE = /\s+|[A-Za-z0-9_$]+|[^\sA-Za-z0-9_$]/g;
function wordTokens(s) { return String(s ?? "").match(new RegExp(WORD_TOKEN_RE.source, "g")) || []; }

/** Token-level LCS between an aligned del/add line pair → per-token
 *  "changed" flags. Bounded: very long lines skip highlighting. */
function wordHlPair(delT, addT) {
  const a = wordTokens(delT), b = wordTokens(addT);
  const aHl = new Array(a.length).fill(true);
  const bHl = new Array(b.length).fill(true);
  const cap = 160;
  if (!a.length || !b.length || a.length > cap || b.length > cap) return { aHl, bHl };
  const w = b.length + 1;
  const dp = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j]
        ? dp[(i + 1) * w + j + 1] + 1
        : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { aHl[i] = false; bHl[j] = false; i++; j++; }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
    else j++;
  }
  return { aHl, bHl };
}

/** Pair each del-run with the add-run that follows it (unified diff order). */
function attachWordHl(rows) {
  let i = 0;
  while (i < rows.length) {
    if (rows[i].k !== "del") { i++; continue; }
    let dEnd = i; while (dEnd < rows.length && rows[dEnd].k === "del") dEnd++;
    let aEnd = dEnd; while (aEnd < rows.length && rows[aEnd].k === "add") aEnd++;
    const delRun = rows.slice(i, dEnd), addRun = rows.slice(dEnd, aEnd);
    const m = Math.min(delRun.length, addRun.length);
    for (let x = 0; x < m; x++) {
      const { aHl, bHl } = wordHlPair(delRun[x].t, addRun[x].t);
      delRun[x].hl = aHl;
      addRun[x].hl = bHl;
    }
    i = aEnd;
  }
}

function fillDiffTxt(txtEl, tokens, hl, hlClass) {
  let k = 0;
  while (k < tokens.length) {
    let j = k;
    while (j < tokens.length && hl[j] === hl[k]) j++;
    const seg = tokens.slice(k, j).join("");
    if (hl[k]) {
      const s = document.createElement("span");
      s.className = hlClass;
      s.textContent = seg;
      txtEl.appendChild(s);
    } else {
      txtEl.appendChild(document.createTextNode(seg));
    }
    k = j;
  }
}

const DIFF_TRUNC = (s) => (s ?? "").length > 240 ? s.slice(0, 240) + " …" : (s || " ");

function emitDiffRow(wrap, r) {
  const d = document.createElement("div");
  d.className = "dl " + r.k;
  if (r.k === "sep") { d.textContent = "⋯ " + r.t; wrap.appendChild(d); return; }
  // SINGLE line-number gutter (Z.ai-style): new-file line for ctx/add rows,
  // old-file line for del rows
  const ln = document.createElement("span");
  ln.className = "ln";
  ln.textContent = r.n ?? r.o ?? "";
  const t = document.createElement("span"); t.className = "txt";
  const text = DIFF_TRUNC(r.t);
  if (r.k === "ctx") {
    highlightCodeLine(text, t);
  } else if (r.hl) {
    fillDiffTxt(t, wordTokens(text), r.hl, r.k === "add" ? "w-add" : "w-del");
  } else {
    // VIDEO-SPEC: code is COLORED like the modern style — plain add blocks
    // (a whole new file) get the same syntax palette as context lines
    if (r.k === "add") highlightCodeLine(text, t);
    else t.textContent = text;
  }
  d.append(ln, t);
  wrap.appendChild(d);
}

function buildDiffDetail(name, args, meta, pathHint) {
  const wrap = document.createElement("div");
  wrap.className = "t-detail";

  // collect rows (+ counts) from either the server diff or naive fallback
  let rows = [], addN = 0, delN = 0, created = false;
  if (meta && Array.isArray(meta.diff) && meta.diff.length) {
    rows = meta.diff.map((r) => {
      const raw = String(r.t ?? "");
      return { k: r.k, o: r.o, n: r.n, t: raw, raw };
    });
    addN = meta.add ?? rows.filter((r) => r.k === "add").length;
    delN = meta.del ?? rows.filter((r) => r.k === "del").length;
    created = !!meta.created;
  } else if (name === "edit") {
    if (Array.isArray(args.edits) && args.edits.length) {
      rows = [];
      addN = 0; delN = 0;
      args.edits.forEach((ed, idx) => {
        if (idx > 0) rows.push({ k: "sep", t: `··· hunk ${idx + 1} ···`, raw: "" });
        const o = String(ed?.oldString ?? ""), nn = String(ed?.newString ?? "");
        const delLines = o ? o.split("\n").slice(-200) : [];
        const addLines = nn ? nn.split("\n").slice(0, 200) : [];
        for (const t of delLines) rows.push({ k: "del", o: "−", t, raw: t });
        addLines.forEach((t, i) => rows.push({ k: "add", n: delLines.length + i + 1, t, raw: t }));
        addN += countLines(nn); delN += countLines(o);
      });
    } else {
      const o = String(args.oldString ?? ""), nn = String(args.newString ?? "");
      const delLines = o.split("\n").slice(-400);
      rows = delLines.map((t) => ({ k: "del", o: "−", t, raw: t }))
        .concat(nn.split("\n").slice(0, 400).map((t, i) => ({ k: "add", n: delLines.length + i, t, raw: t })));
      addN = countLines(nn); delN = countLines(o);
    }
  } else if (name === "write") {
    const c = String(args.content ?? "");
    const lines = c.split("\n");
    rows = lines.slice(0, 400).map((t, i) => ({ k: "add", n: i + 1, t, raw: t }));
    if (lines.length > 400) rows.push({ k: "sep", t: `… ${lines.length - 400} more lines`, raw: "" });
    addN = countLines(c); delN = 0; created = true;
  }

  // GitHub file-header: [new] path | +adds −dels | Copy
  const head = document.createElement("div");
  head.className = "td-head";
  if (created) {
    const tag = document.createElement("span");
    tag.className = "td-new";
    tag.textContent = "new";
    head.appendChild(tag);
  }
  const pth = document.createElement("span");
  pth.className = "td-path";
  pth.dir = "ltr";
  pth.textContent = pathHint || (args && typeof args.path === "string" && args.path) || "";
  pth.title = pth.textContent;
  const cnt = document.createElement("span");
  cnt.className = "td-counts";
  cnt.innerHTML = `<span class="t-add">+${addN}</span><span class="t-rem"> −${delN}</span>`;
  head.append(pth, cnt, makeCopyBtn(() => rows.filter((r) => r.k !== "sep").map((r) => r.raw).join("\n")));
  wrap.appendChild(head);

  attachWordHl(rows);
  for (const r of rows) emitDiffRow(wrap, r);
  return wrap;
}
window.buildDiffDetail = buildDiffDetail;

/* UX 2.1 — Z.ai-style action rows: every call is ONE flat row
 * [icon] VERB · target [+X −Y] ⌄ — no merging, terminal rows expand into
 * their REAL output (meta.outputPreview from the agent). */
const VERB = { write: "Write", edit: "Edit", read: "Read", grep: "Grep", glob: "Glob", list: "List", walk: "Walk", bash: "Terminal", plan: "Plan", explore: "Explore", pyrun: "Run" };

function addToolChip(id, name, args, opts) {
  if (window.CanTimeline) {
    window.CanTimeline.maybeRotatePhase(chat, name);
    const deck = window.CanTimeline.ensureDeck(chat, { live: !(opts && opts.restored) });
    deck.addTool(id, name, args || {}, opts || {});
    scrollBottom();
    return;
  }
  collapsePastWork(); // previous step's code view closes as the next one starts
  // TL placement (supersedes the OPTION A narration-merge of 2026-11-10):
  // the chip joins the open group ONLY while that group is still the LAST
  // cluster in #chat; after any text/dim line the group is sealed and a
  // fresh one opens BELOW — chronology without ever re-parenting a row.
  const body = tlHost("tool");
  const g = body.closest(".tool-group");

  const row = document.createElement("div");
  row.dataset.label = VERB[name] || name;

  if ((name === "write" || name === "edit") && typeof args.path === "string" && args.path) {
    // edit row: ✏ [ext] name dir/ +X −Y — click = inline diff
    const ext = (args.path.split(".").pop() || "").toLowerCase();
    const norm = args.path.replace(/\\/g, "/");
    const base = norm.split("/").pop();
    const dir = norm.includes("/") ? norm.slice(0, norm.lastIndexOf("/")) + "/" : "";
    const added = name === "write" ? countLines(args.content) : countLines(args.newString);
    const removed = name === "edit" ? countLines(args.oldString) : 0;
    row.className = "tl-row tl-edit" + (S.busy ? " open" : "");
    if (S.busy) row.dataset.autoOpen = "1";
    row.dataset.path = args.path;
    row.innerHTML =
      `<span class="tl-line">` +
      `<span class="tl-act">${toolIcon(name)}</span>` +
      `<span class="tl-verb">${esc(VERB[name])}</span>` +
      `<span class="t-ext" style="background:${EXT_COLORS[ext] || "#64748b"}">${esc(ext.slice(0, 4) || "file")}</span>` +
      `<span class="tl-name" title="${escAttr(args.path)}">${esc(base || args.path)}</span>` +
      (dir ? `<span class="tl-dir" dir="ltr">${esc(dir)}</span>` : "") +
      `<span class="t-diff" dir="ltr"><span class="t-add">+${added}</span><span class="t-rem"> −${removed}</span></span>` +
      `<span class="tl-chev">⌄</span>` +
      `</span>`;
    const detail = buildDiffDetail(name, args, null);
    detail.classList.add("tl-diff-view");
    row.appendChild(detail);
    row.addEventListener("click", (e) => {
      if (e.target.closest(".t-detail")) return;
      delete row.dataset.autoOpen;
      row.classList.toggle("open");
      if (row.classList.contains("open")) scrollBottom();
    });
  } else if (name === "bash") {
    // terminal row: command inline, expands into the REAL output box
    const cmd = String(args.command ?? "");
    row.className = "tl-row tl-term";
    row.innerHTML =
      `<span class="tl-line">` +
      `<span class="tl-act">${toolIcon(name)}</span>` +
      `<span class="tl-verb">Terminal</span>` +
      `<span class="tl-target mono" dir="ltr" title="${escAttr(cmd)}">${cmd.trim() ? esc(short(cmd, 130)) : `<span class="tl-nocmd">(no command sent)</span>`}</span>` +
      `<span class="t-mark">⋯</span>` +
      `<span class="tl-chev">⌄</span>` +
      `</span>` +
      `<div class="t-detail t-out"></div>`;
    row.addEventListener("click", (e) => {
      if (e.target.closest(".t-detail")) return;
      delete row.dataset.autoOpen;
      row.classList.toggle("open");
      if (row.classList.contains("open")) scrollBottom();
    });
  } else {
    // generic read-only action row — plus the malformed-mutation case (live
    // RCA 2026-11-12): a write/edit call that parsed WITHOUT a path used to
    // render a bare mystery card. Label the hole honestly; the tool-error
    // mark below it carries the exact reason.
    const malformedEdit = (name === "write" || name === "edit") && !(typeof args.path === "string" && args.path);
    const target = malformedEdit
      ? "(malformed call — missing path)"
      : String(args.path ?? args.pattern ?? (name === "explore" ? args.task : args.depth ?? ""));
    row.className = "tl-row";
    row.innerHTML =
      `<span class="tl-line">` +
      `<span class="tl-act">${toolIcon(name)}</span>` +
      `<span class="tl-verb">${esc(VERB[name] || name)}</span>` +
      `<span class="tl-target mono" dir="ltr" title="${escAttr(target)}">${esc(short(target, 130))}</span>` +
      `<span class="t-mark">⋯</span>` +
      `</span>`;
  }
  body.appendChild(row);
  toolChips.set(id, row);
  tlRegister("tool", id, row);
  updateGroupCounts(g);
  scrollBottom();
}

/* ─── Right panel: tabs + collapse + drag-resize ─────────────── */
// var, NOT let (startup crash fix 2026-11-04): bindPanel() runs from the
// boot path (line ~352) BEFORE this line evaluates, and a saved Browser tab
// immediately calls startBrowserStream() — a `let` here threw a TDZ
// ReferenceError ("Cannot access 'browserStreamEs' before initialization")
// on every boot with that tab saved. `var` hoists+initializes safely.
var browserStreamEs = null;
/** HINT LIFECYCLE (5.4 polish): the hint now carries a spinner —
 *  `starting: true` shows it while Chromium launches, so the 10-20s boot
 *  reads ALIVE instead of a frozen line. Text goes to the inner span
 *  (data-i18n lives there now, so applyLang keeps it localized). */
function setBrowserHint(text, starting) {
  const hint = $("browser-hint");
  if (!hint) return;
  const t = $("browser-hint-text");
  if (t) t.textContent = text; else hint.textContent = text;
  hint.classList.toggle("starting", starting === true);
}
function startBrowserStream() {
  if (browserStreamEs) return;
  const img = $("browser-frame");
  const hint = $("browser-hint");
  const meta = $("browser-meta");
  const urlIn = $("browser-url");
  const es = new EventSource("/api/browser/stream");
  browserStreamEs = es;
  // STALL WATCHDOG (live 07/11: "ساعات بتسود" — the paint-driven screencast
  // emits nothing when a click causes no repaint, and a dead stream never
  // recovers on its own). If no frame for 9s while the tab is open, silently
  // reconnect once per stall instead of leaving a frozen picture.
  startBrowserStream.lastFrame = Date.now();
  const stall = setInterval(() => {
    if (browserStreamEs !== es) { clearInterval(stall); return; }
    if (Date.now() - (startBrowserStream.lastFrame || 0) > 9000) {
      startBrowserStream.lastFrame = Date.now();
      es.close();
      browserStreamEs = null;
      setTimeout(startBrowserStream, 400);
    }
  }, 3000);
  es.onmessage = (ev) => {
    let d = null;
    try { d = JSON.parse(ev.data); } catch { return; }
    if (!d) return;
    if (d.type === "frame" && d.data) {
      startBrowserStream.lastFrame = Date.now();
      img.src = "data:image/jpeg;base64," + d.data;
      hint.classList.add("hidden");
      hint.classList.remove("starting");
      startBrowserStream._retried = false;
    } else if (d.type === "meta") {
      meta.textContent = (d.title || "(untitled)") + " — " + d.url;
      if (document.activeElement !== urlIn && d.url) urlIn.value = d.url;
      // REAL viewport for click mapping (2026-11-05 fix) — the frame may be
      // scaled; the page underneath is not.
      if (d.vw && d.vh) S.browserVp = { w: d.vw, h: d.vh };
    } else if (d.type === "closed") {
      es.close();
      browserStreamEs = null;
      if (/not running/i.test(d.error || "") && !startBrowserStream._retried) {
        // the user OPENED the tab expecting the browser — start it for them
        startBrowserStream._retried = true;
        setBrowserHint(I18N[S.lang].browserStarting, true);
        hint.classList.remove("hidden");
        fetch("/api/browser/open", { method: "POST" })
          .then(() => setTimeout(startBrowserStream, 900))
          .catch(() => setBrowserHint(I18N[S.lang].browserClosedHint, false));
      } else {
        setBrowserHint(I18N[S.lang].browserClosedHint + (d.error ? " — " + d.error : ""), false);
        hint.classList.remove("hidden");
      }
    }
  };
  es.onerror = () => { /* server closed the stream — auto-reconnect on next tab switch */ };
}
/* the embedded browser is INTERACTIVE: panel clicks/wheel/keys are
 * forwarded as real page events over CDP (coordinates scaled from the
 * live frame image) — the panel is a true browser, not a screenshot */
function panelInput(payload) {
  return fetch("/api/browser/input", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}
function setBrowserViewMode(mode) {
  const wrap = document.querySelector("#pane-browser .browser-frame-wrap");
  const btn = $("btn-browser-zoom");
  const lbl = $("browser-zoom-lbl");
  const valid = mode === "fill" || mode === "zoom2x" ? mode : "fit";
  browserViewMode = valid;
  if (wrap) {
    wrap.classList.toggle("fill-h", valid === "fill");
    wrap.classList.toggle("zoom2x", valid === "zoom2x");
    wrap.scrollLeft = 0;
    wrap.scrollTop = 0;
  }
  if (lbl) lbl.textContent = valid === "fill" ? "Fill" : valid === "zoom2x" ? "×2" : "Fit";
  if (btn) {
    btn.classList.toggle("on", valid !== "fit");
    const I = I18N[S.lang] || I18N.en;
    btn.title = valid === "fill" ? I.browserModeFill : valid === "zoom2x" ? I.browserMode2x : I.browserModeFit;
  }
}
function setBrowserFullscreen(on) {
  const app = document.querySelector(".app");
  const btn = $("btn-browser-full");
  browserFullscreen = !!on;
  if (app) app.classList.toggle("browser-fullscreen", browserFullscreen);
  if (btn) {
    btn.classList.toggle("on", browserFullscreen);
    const I = I18N[S.lang] || I18N.en;
    btn.title = browserFullscreen ? I.browserExitFullscreen : I.browserFullscreen;
  }
}
function bindBrowserPanel() {
  const wrap = document.querySelector("#pane-browser .browser-frame-wrap");
  const img = $("browser-frame");
  const urlIn = $("browser-url");
  if (!wrap || wrap.dataset.bound) return;
  wrap.dataset.bound = "1";
  wrap.addEventListener("click", (e) => {
    if (!img.naturalWidth || !img.clientWidth) return;
    if (e.target !== img && e.target !== wrap) return;
    const r = img.getBoundingClientRect();
    // PIXEL-EXACT MAPPING across ALL display modes (Fit / Fill Height / ×2 / Fullscreen):
    // For Fit (object-fit:contain), scale+offX+offY isolate the visible bitmap.
    // For Fill Height & ×2 (aspect-ratio-locked DOM box), dispW===r.width,
    // dispH===r.height, offX===0, offY===0, and r.left/r.top include scroll offset.
    const scale = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
    const dispW = img.naturalWidth * scale;
    const dispH = img.naturalHeight * scale;
    const offX = (r.width - dispW) / 2;
    const offY = (r.height - dispH) / 2;
    const px = e.clientX - r.left - offX;
    const py = e.clientY - r.top - offY;
    if (px < 0 || py < 0 || px > dispW || py > dispH) return; // clicked the letterbox
    const fx = Math.min(1, Math.max(0, px / dispW));
    const fy = Math.min(1, Math.max(0, py / dispH));
    // Subtle visual click confirmation ripple (pointer-events: none)
    const rip = document.createElement("span");
    rip.className = "bf-ripple";
    rip.style.left = e.clientX + "px";
    rip.style.top = e.clientY + "px";
    document.body.appendChild(rip);
    setTimeout(() => rip.remove(), 400);
    void panelInput({ action: "click", args: { fx, fy } });
    wrap.focus();
  });
  wrap.addEventListener("wheel", (e) => {
    if (!img.naturalWidth) return;
    // Horizontal pan (Shift+Wheel or horizontal trackpad swipe) when Fill/×2 overflows X
    const canScrollX = wrap.scrollWidth > wrap.clientWidth + 2;
    if (canScrollX && (e.shiftKey || (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 0))) {
      e.preventDefault();
      wrap.scrollLeft += e.shiftKey && Math.abs(e.deltaX) < Math.abs(e.deltaY) ? e.deltaY : e.deltaX;
      return;
    }
    // Vertical wheel ALWAYS forwards to the live CDP browser page
    e.preventDefault();
    void panelInput({
      action: "scroll",
      args: { direction: e.deltaY > 0 ? "down" : "up", amount: Math.max(1, Math.round(Math.abs(e.deltaY) / 120) || 1) },
    });
  }, { passive: false });
  wrap.addEventListener("keydown", (e) => {
    if (!img.naturalWidth) return;
    if (e.key === "Escape" && browserFullscreen) {
      e.preventDefault();
      setBrowserFullscreen(false);
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      void panelInput({ action: "type", args: { text: e.key } });
    } else if (["Enter", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Escape", "Tab", "Home", "End", "PageUp", "PageDown"].includes(e.key)) {
      e.preventDefault();
      void panelInput({ action: "key", args: { key: e.key } });
    } else if (e.ctrlKey && !e.altKey && !e.shiftKey && /^[a-z]$/i.test(e.key)) {
      e.preventDefault();
      void panelInput({ action: "key", args: { key: "ctrl+" + e.key.toLowerCase() } });
    }
  });
  // SMART SEARCH ROUTING (live 07/11: google walls automation browsers out
  // of results — DDG renders fully). Typing words that are not a URL
  // (spaces / no dot / no scheme) routes to DuckDuckGo; anything that looks
  // like a URL navigates directly.
  $("btn-browser-go").onclick = () => {
    const u = urlIn.value.trim();
    if (!u) return;
    const looksLikeUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(u) || (/^[^\s]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(u) && !/\s/.test(u));
    const target = looksLikeUrl ? u : "https://duckduckgo.com/?q=" + encodeURIComponent(u);
    void fetch("/api/browser/navigate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: target }),
    });
    wrap.focus();
  };
  urlIn.addEventListener("keydown", (e) => { if (e.key === "Enter") $("btn-browser-go").click(); });
  $("btn-browser-back").onclick = () => void panelInput({ action: "back", args: {} });
}
/* ── PANEL TAB SYSTEM v2 (2026-11-04) ─────────────────────────────────── */
function openPtabs() {
  try {
    const a = JSON.parse(store.get(PTABS_KEY) || "null");
    if (Array.isArray(a)) return a.filter((t) => !!ptabTitle(t));
  } catch { /* fall through */ }
  return ["activity"];
}
function setOpenPtabs(a) { store.set(PTABS_KEY, JSON.stringify(a)); }
/** PANEL LANGUAGE SYNC (2026-11-05): every dynamic panel string follows the
 *  interface language — called from applyLang() AND on panel activation, so
 *  chips/cards/placeholders can never lag behind a language switch. */
function syncPanelI18n() {
  const I = I18N[S.lang] || I18N.en;
  document.querySelectorAll("#panel-rail .rail-btn").forEach((b) => {
    const k = b.dataset.open || "";
    b.title = I["ptab" + k.charAt(0).toUpperCase() + k.slice(1)] || b.title;
    b.classList.toggle("on", S.panelTab === k && openPtabs().includes(k));
  });
  const ntTitle = document.querySelector("#pane-newtab .nt-title");
  if (ntTitle) ntTitle.textContent = I.newtabTitle;
  document.querySelectorAll("#pane-newtab .nt-card").forEach((c) => {
    const k = c.dataset.open || "";
    const b = c.querySelector("b"), sm = c.querySelector("small");
    if (b) b.textContent = I["nt" + k.charAt(0).toUpperCase() + k.slice(1)] || b.textContent;
    if (sm) sm.textContent = I["nt" + k.charAt(0).toUpperCase() + k.slice(1) + "Hint"] || sm.textContent;
  });
  const ts = $("tree-search");
  if (ts) ts.placeholder = I.treeSearch;
  if ($("tree-sync-dot")) $("tree-sync-dot").title = I.treeAutoSync;
  if ($("btn-tree-collapse-all")) syncTreeFoldButton();
  if ($("btn-fv-back")) $("btn-fv-back").title = I.fvBack;
  if ($("btn-fv-wrap")) $("btn-fv-wrap").title = I.fvWrap;
  if ($("btn-fv-copy")) $("btn-fv-copy").title = I.fvCopy;
  if ($("btn-fv-refresh")) $("btn-fv-refresh").title = I.fvRefresh;
  if ($("btn-fv-edit")) $("btn-fv-edit").title = I.fvEdit;
  if (typeof setBrowserViewMode === "function") setBrowserViewMode(browserViewMode);
  if (typeof setBrowserFullscreen === "function") setBrowserFullscreen(browserFullscreen);
  const ti = $("term-hidden");
  if (ti) ti.placeholder = I.termPlaceholder;
  if (typeof renderPtabs === "function") renderPtabs();
}
function renderPtabs() {
  const wrap = $("ptabs");
  if (!wrap) return;
  wrap.innerHTML = "";
  for (const t of openPtabs()) {
    const chip = document.createElement("div");
    chip.className = "ptab-chip" + (S.panelTab === t ? " active" : "");
    chip.innerHTML = "<span>" + ptabTitle(t) + '</span><span class="ptab-x" title="✕">✕</span>';
    chip.onclick = (e) => {
      if (e.target.classList.contains("ptab-x")) closePtab(t);
      else activatePtab(t);
    };
    wrap.appendChild(chip);
  }
}
function activatePtab(tab) {
  const prevTab = S.panelTab;
  S.panelTab = tab;
  store.set("ca-panel-tab", tab);
  for (const pane of document.querySelectorAll(".panel-body")) pane.classList.add("hidden");
  const pane = $("pane-" + tab);
  if (pane) pane.classList.remove("hidden");
  syncPanelI18n();
  const panel = $("activity-panel");
  if (tab === "browser") {
    // Auto-widen cramped panel so the embedded browser fills a comfortable desktop view
    if (panel && !panel.classList.contains("expanded") && !browserFullscreen) {
      const curW = panel.getBoundingClientRect().width || parseFloat(panel.style.width) || 296;
      const targetW = Math.min(820, Math.max(560, Math.round(window.innerWidth * 0.52)));
      if (curW < targetW - 20) {
        if (!autoWidenedForBrowser) preBrowserPanelW = panel.style.width || "";
        panel.style.width = targetW + "px";
        autoWidenedForBrowser = true;
      }
    }
    setBrowserViewMode(browserViewMode);
    startBrowserStream();
  } else {
    if (browserFullscreen) setBrowserFullscreen(false);
    if (prevTab === "browser" && autoWidenedForBrowser && panel && !panel.classList.contains("expanded")) {
      panel.style.width = preBrowserPanelW || "";
      autoWidenedForBrowser = false;
    }
    stopBrowserStream();
  }
  if (tab === "terminal") void initTerminal();
  if (tab === "tree") {
    syncTreeSplitMode();
    void refreshTree({ force: false });
  }
  renderPtabs();
}
function openPtab(tab) {
  const t = openPtabs();
  if (!t.includes(tab)) { t.push(tab); setOpenPtabs(t); }
  activatePtab(tab);
}
function closePtab(tab) {
  const t = openPtabs().filter((x) => x !== tab);
  setOpenPtabs(t);
  if (S.panelTab === tab) activatePtab(t.length ? t[t.length - 1] : "newtab");
  else renderPtabs();
}

/* ── FILE TREE + LIVE 3s AUTO-SYNC + SYNTAX-HIGHLIGHTED CODE VIEWER ───── */
function syncTreeSplitMode() {
  const panel = $("activity-panel");
  const ws = $("tree-workspace");
  if (!panel || !ws) return;
  const w = panel.getBoundingClientRect().width || parseFloat(panel.style.width) || 296;
  ws.classList.toggle("split-capable", panel.classList.contains("expanded") || w >= 620);
}
function pulseTreeSyncDot() {
  const dot = $("tree-sync-dot");
  if (!dot) return;
  dot.classList.add("pulse");
  setTimeout(() => dot.classList.remove("pulse"), 350);
}
function scheduleTreeRefresh(delay = 420) {
  clearTimeout(treeRefreshDebounce);
  treeRefreshDebounce = setTimeout(() => void refreshTree({ force: false }), delay);
}
async function refreshTree(opts = {}) {
  const force = opts === true || (opts && opts.force === true);
  try {
    const r = await baseFetch("/api/fs/tree");
    const j = await r.json();
    if (!j.ok || !j.tree) return;
    const sig = JSON.stringify(j.tree);
    const changed = sig !== lastTreeSig;
    if (force || changed) {
      lastTreeSig = sig;
      treeData = j.tree;
      const el = $("file-tree");
      const prevScroll = el ? el.scrollTop : 0;
      renderTree($("tree-search") ? $("tree-search").value : "");
      if (el) el.scrollTop = prevScroll;
      if (changed) pulseTreeSyncDot();
    }
    // If the Code Viewer has a file open, keep it silently synced when its mtime/size changes
    if (activeFileView && activeFileView.rel) {
      void openFileViewer(activeFileView.rel, { silent: true });
    }
  } catch { /* offline — keep the current tree */ }
}
function startTreeAutoRefresh() {
  if (treePollTimer) return;
  treePollTimer = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    const panel = $("activity-panel");
    const pane = $("pane-tree");
    const ctx = $("tree-ctx");
    if (!panel || panel.classList.contains("collapsed")) return;
    if (!pane || pane.classList.contains("hidden")) return;
    if (ctx && !ctx.classList.contains("hidden")) return;
    void refreshTree({ force: false });
  }, 3000);
}
function treeFilter(node, q) {
  if (!node.dir) return !q || node.rel.toLowerCase().includes(q) || node.name.toLowerCase().includes(q);
  const kids = (node.children || []).map((c) => treeFilter(c, q)).filter(Boolean);
  if (!kids.length) return null;
  return Object.assign({}, node, { children: kids });
}
function collectTreeDirs(node, out = []) {
  if (!node) return out;
  if (node.dir && node.rel) out.push(node.rel);
  if (Array.isArray(node.children)) {
    for (const ch of node.children) collectTreeDirs(ch, out);
  }
  return out;
}
function syncTreeFoldButton() {
  const btn = $("btn-tree-collapse-all");
  if (!btn) return;
  const I = I18N[S.lang] || I18N.en;
  const anyOpen = [...treeExpanded].some((p) => p !== "");
  btn.innerHTML = anyOpen ? TREE_COLLAPSE_SVG : TREE_EXPAND_SVG;
  btn.title = anyOpen ? I.treeCollapseAll : (I.treeExpandAll || "Expand all folders");
  btn.setAttribute("aria-label", btn.title);
}
function renderTree(q) {
  const el = $("file-tree");
  if (!el || !treeData) return;
  const query = (q || "").trim().toLowerCase();
  const src = query ? treeFilter(treeData, query) : treeData;
  el.innerHTML = "";
  if (!src) {
    el.innerHTML = '<div class="hint" style="padding:12px;text-align:center">' + esc((I18N[S.lang] || I18N.ar).treeNoResults) + "</div>";
    syncTreeFoldButton();
    return;
  }
  el.appendChild(treeNodeEl(src, !!query));
  syncTreeFoldButton();
}
function treeNodeEl(node, forceOpen = false) {
  const wrap = document.createElement("div");
  const hasKids = node.dir && node.children && node.children.length > 0;
  const isRoot = node.rel === "";
  const open = node.dir && (forceOpen || isRoot || treeExpanded.has(node.rel));
  const isActive = !node.dir && activeFileView && activeFileView.rel === node.rel;
  const row = document.createElement("div");
  row.className = "tree-row" +
    (node.dir ? " folder" : "") +
    (isRoot ? " root-folder" : "") +
    (open ? " open" : "") +
    (isActive ? " active" : "");
  row.dataset.rel = node.rel || node.name;
  row.title = node.rel || node.name;
  const chevHtml = node.dir
    ? (hasKids ? `<span class="tw has-kids">${TREE_CHEVRON_SVG}</span>` : `<span class="tw"></span>`)
    : `<span class="tw"></span>`;
  const countHtml = node.dir && hasKids ? `<span class="t-count">${node.children.length}</span>` : "";
  row.innerHTML =
    chevHtml +
    `<span class="t-ico">${treeFileIcon(node.name, node.dir, open)}</span>` +
    `<span class="t-name">${esc(node.name)}</span>` +
    countHtml;
  wrap.appendChild(row);
  if (node.dir) {
    const kids = document.createElement("div");
    kids.className = "tree-children";
    kids.style.display = open ? "" : "none";
    if (open && node.children) {
      for (const c of node.children) kids.appendChild(treeNodeEl(c, forceOpen));
    }
    wrap.appendChild(kids);
  }
  row.onclick = () => {
    if (node.dir) {
      if (isRoot) return;
      if (treeExpanded.has(node.rel)) treeExpanded.delete(node.rel);
      else treeExpanded.add(node.rel);
      const el = $("file-tree");
      const prevScroll = el ? el.scrollTop : 0;
      renderTree($("tree-search") ? $("tree-search").value : "");
      if (el) el.scrollTop = prevScroll;
      return;
    }
    void openFileViewer(node.rel);
  };
  return wrap;
}

/* ── Syntax Highlighter & File Viewer (Zero Dependencies, Clean-Room) ─── */
function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(2) + " MB";
}
function detectCodeLang(ext, name) {
  const e = String(ext || "").toLowerCase();
  const n = String(name || "").toLowerCase();
  if (n.startsWith(".env")) return "env";
  if (e === "py" || e === "pyw" || e === "pyi") return "py";
  if (["js", "mjs", "cjs", "ts", "mts", "cts", "jsx", "tsx"].includes(e)) return "js";
  if (e === "json" || e === "jsonc") return "json";
  if (["html", "htm", "xml", "svg"].includes(e)) return "html";
  if (["css", "scss", "sass", "less"].includes(e)) return "css";
  if (["md", "mdx"].includes(e)) return "md";
  if (["sh", "bash", "zsh", "ps1", "bat", "cmd"].includes(e)) return "sh";
  if (["yml", "yaml", "toml", "ini", "cfg", "conf"].includes(e)) return "yaml";
  if (e === "sql") return "sql";
  if (["c", "h", "cpp", "hpp", "cc", "cxx", "cs", "java", "kt", "go", "rs", "swift", "dart", "php", "rb"].includes(e)) return "cstyle";
  return "plain";
}
const FV_KW_SETS = {
  py: new Set(["and","as","assert","async","await","break","case","class","continue","def","del","elif","else","except","finally","for","from","global","if","import","in","is","lambda","match","nonlocal","not","or","pass","raise","return","try","while","with","yield"]),
  pyBuiltins: new Set(["True","False","None","self","cls","print","len","range","dict","list","set","tuple","str","int","float","bool","open","type","isinstance","enumerate","zip","map","filter","sum","min","max","abs","round","sorted","any","all","super","Exception","ValueError","TypeError","KeyError","RuntimeError","OSError"]),
  js: new Set(["async","await","break","case","catch","class","const","continue","debugger","default","delete","do","else","enum","export","extends","finally","for","from","function","get","if","implements","import","in","instanceof","interface","let","new","of","package","private","protected","public","readonly","return","set","static","super","switch","this","throw","try","type","typeof","var","void","while","with","yield"]),
  jsBuiltins: new Set(["true","false","null","undefined","NaN","Infinity","console","window","document","Math","JSON","Array","Object","String","Number","Boolean","Map","Set","Promise","Date","RegExp","Error","Buffer","process","module","exports","require","fetch","setTimeout","setInterval","clearTimeout","clearInterval"]),
  cstyle: new Set(["abstract","as","async","await","bool","break","byte","case","catch","char","class","const","continue","default","defer","do","double","elif","else","enum","extern","final","finally","float","fn","for","func","function","go","goto","if","impl","import","in","include","int","interface","let","long","loop","match","mod","mut","namespace","new","override","package","private","protected","pub","public","return","select","short","signed","sizeof","static","struct","super","switch","template","this","throw","trait","try","type","typedef","typename","unsigned","use","using","val","var","virtual","void","volatile","where","while"]),
  cstyleBuiltins: new Set(["true","false","null","nullptr","nil","None","Self","String","Vec","Option","Result","Some","Ok","Err","std","fmt","println","printf"]),
  sql: new Set(["SELECT","FROM","WHERE","INSERT","INTO","VALUES","UPDATE","SET","DELETE","CREATE","ALTER","DROP","TABLE","INDEX","VIEW","JOIN","INNER","LEFT","RIGHT","OUTER","FULL","ON","AS","AND","OR","NOT","IN","IS","NULL","LIKE","ORDER","BY","GROUP","HAVING","LIMIT","OFFSET","UNION","DISTINCT","COUNT","SUM","AVG","MIN","MAX","CASE","WHEN","THEN","ELSE","END","PRIMARY","KEY","FOREIGN","REFERENCES","DEFAULT","UNIQUE","BEGIN","COMMIT","ROLLBACK","PRAGMA"]),
  sh: new Set(["if","then","else","elif","fi","for","in","do","done","while","until","case","esac","function","return","exit","export","local","readonly","set","unset","echo","cd","pwd","ls","mkdir","rm","cp","mv","cat","grep","sed","awk","find","curl","git","npm","node","python","pip","foreach","param","try","catch","finally","Write-Host","Get-ChildItem","Set-Location","if","else","goto","call","rem","REM"]),
};
function highlightSingleLine(line, lang) {
  if (!line) return "";
  if (lang === "plain") return esc(line);

  // Markdown line-level highlighting
  if (lang === "md") {
    const trimmed = line.trimStart();
    if (/^#{1,6}\s/.test(trimmed)) return `<span class="fv-fn">${esc(line)}</span>`;
    if (/^>\s?/.test(trimmed)) return `<span class="fv-com">${esc(line)}</span>`;
    if (/^(`{3,}|~{3,})/.test(trimmed)) return `<span class="fv-dec">${esc(line)}</span>`;
    let out = esc(line);
    out = out.replace(/(`[^`]+`)/g, '<span class="fv-str">$1</span>');
    out = out.replace(/(\*\*[^*]+\*\*)/g, '<span class="fv-type">$1</span>');
    out = out.replace(/^(\s*[-*+]|\s*\d+\.)(\s)/, '<span class="fv-kw">$1</span>$2');
    return out;
  }

  // YAML / INI / ENV / TOML
  if (lang === "yaml" || lang === "env") {
    const commentIdx = line.indexOf("#");
    const codePart = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
    const comPart = commentIdx >= 0 ? `<span class="fv-com">${esc(line.slice(commentIdx))}</span>` : "";
    if (/^\s*\[[^\]]+\]\s*$/.test(codePart)) return `<span class="fv-type">${esc(codePart)}</span>${comPart}`;
    const kv = /^(\s*-?\s*)([A-Za-z0-9_.-]+)(\s*[:=])(.*)$/.exec(codePart);
    if (kv) {
      const val = kv[4];
      const valRe = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:true|false|null|yes|no|on|off)\b|\b-?\d+(?:\.\d+)?\b)/gi;
      let valHtml = "", vl = 0, vm;
      while ((vm = valRe.exec(val)) !== null) {
        if (vm.index > vl) valHtml += esc(val.slice(vl, vm.index));
        const vt = vm[0];
        if (vt.startsWith('"') || vt.startsWith("'")) valHtml += `<span class="fv-str">${esc(vt)}</span>`;
        else if (/^-?\d/.test(vt)) valHtml += `<span class="fv-num">${esc(vt)}</span>`;
        else valHtml += `<span class="fv-type">${esc(vt)}</span>`;
        vl = vm.index + vt.length;
      }
      valHtml += esc(val.slice(vl));
      return `${esc(kv[1])}<span class="fv-prop">${esc(kv[2])}</span><span class="fv-op">${esc(kv[3])}</span>${valHtml}${comPart}`;
    }
    return esc(codePart) + comPart;
  }

  // HTML / XML / SVG (loop-based so every unmatched char is strictly HTML-escaped)
  if (lang === "html") {
    const tokenRe = /(<!--[\s\S]*?-->|<\/?[A-Za-z][A-Za-z0-9:-]*|\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?=\s*=)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/?>|&[a-zA-Z0-9#]+;)/g;
    let out = "", last = 0, m;
    while ((m = tokenRe.exec(line)) !== null) {
      if (m.index > last) out += esc(line.slice(last, m.index));
      const t = m[0];
      if (t.startsWith("<!--")) out += `<span class="fv-com">${esc(t)}</span>`;
      else if (t.startsWith("<") || t === ">" || t === "/>") out += `<span class="fv-tag">${esc(t)}</span>`;
      else if (t.startsWith('"') || t.startsWith("'")) out += `<span class="fv-str">${esc(t)}</span>`;
      else if (t.startsWith("&")) out += `<span class="fv-num">${esc(t)}</span>`;
      else out += `<span class="fv-attr">${esc(t)}</span>`;
      last = m.index + t.length;
    }
    return out + esc(line.slice(last));
  }

  // CSS / SCSS
  if (lang === "css") {
    const tokenRe = /(\/\*[\s\S]*?\*\/|\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@[a-zA-Z-]+|#[0-9a-fA-F]{3,8}\b|[a-zA-Z-]+(?=\s*:)|--[a-zA-Z0-9_-]+|\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|ms|s|deg|fr)?\b|[.#][a-zA-Z_-][a-zA-Z0-9_-]*)/g;
    let out = "", last = 0, m;
    while ((m = tokenRe.exec(line)) !== null) {
      if (m.index > last) out += esc(line.slice(last, m.index));
      const t = m[0];
      if (t.startsWith("/*") || t.startsWith("//")) out += `<span class="fv-com">${esc(t)}</span>`;
      else if (t.startsWith('"') || t.startsWith("'")) out += `<span class="fv-str">${esc(t)}</span>`;
      else if (t.startsWith("@")) out += `<span class="fv-kw">${esc(t)}</span>`;
      else if (/^#[0-9a-fA-F]{3,8}$/.test(t)) out += `<span class="fv-swatch" style="background:${escAttr(t)}"></span><span class="fv-num">${esc(t)}</span>`;
      else if (t.startsWith("--")) out += `<span class="fv-var">${esc(t)}</span>`;
      else if (t.startsWith(".") || t.startsWith("#")) out += `<span class="fv-fn">${esc(t)}</span>`;
      else if (/^\d/.test(t)) out += `<span class="fv-num">${esc(t)}</span>`;
      else out += `<span class="fv-prop">${esc(t)}</span>`;
      last = m.index + t.length;
    }
    return out + esc(line.slice(last));
  }

  // JSON
  if (lang === "json") {
    const tokenRe = /("(?:\\.|[^"\\])*"\s*:|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\/\/.*$)/g;
    let out = "", last = 0, m;
    while ((m = tokenRe.exec(line)) !== null) {
      if (m.index > last) out += esc(line.slice(last, m.index));
      const t = m[0];
      if (t.startsWith("//")) out += `<span class="fv-com">${esc(t)}</span>`;
      else if (t.startsWith('"') && t.endsWith(":")) {
        const keyStr = t.slice(0, -1).trimEnd();
        out += `<span class="fv-prop">${esc(keyStr)}</span><span class="fv-op">:</span>`;
      } else if (t.startsWith('"')) out += `<span class="fv-str">${esc(t)}</span>`;
      else if (/^(true|false|null)$/.test(t)) out += `<span class="fv-type">${esc(t)}</span>`;
      else out += `<span class="fv-num">${esc(t)}</span>`;
      last = m.index + t.length;
    }
    return out + esc(line.slice(last));
  }

  // General code highlighter (Python, JS/TS, C-style, SQL, Shell)
  const tokenRe = lang === "py"
    ? /(#.*$|"""[\s\S]*?"""|'''[\s\S]*?'''|[furbFURB]?"(?:\\.|[^"\\])*"|[furbFURB]?'(?:\\.|[^'\\])*'|@[A-Za-z_][A-Za-z0-9_.]*|\b0[xXoObB][0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b(?=\s*\()|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : lang === "sql"
    ? /(--.*$|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:\\.|[^"\\])*"|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : lang === "sh"
    ? /(#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|--?[A-Za-z][A-Za-z0-9_-]*|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_-]*\b)/g
    : /(\/\/.*$|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|@[A-Za-z_][A-Za-z0-9_.]*|#[a-zA-Z_]+\b|\b0[xXoObB][0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b(?=\s*\()|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  const kws = lang === "py" ? FV_KW_SETS.py
    : lang === "js" ? FV_KW_SETS.js
    : lang === "sql" ? FV_KW_SETS.sql
    : lang === "sh" ? FV_KW_SETS.sh
    : FV_KW_SETS.cstyle;
  const builtins = lang === "py" ? FV_KW_SETS.pyBuiltins
    : lang === "js" ? FV_KW_SETS.jsBuiltins
    : lang === "cstyle" ? FV_KW_SETS.cstyleBuiltins
    : null;

  let out = "", last = 0, m;
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) out += esc(line.slice(last, m.index));
    const t = m[0];
    const nextChar = line[m.index + t.length] || "";
    if (t.startsWith("//") || t.startsWith("/*") || (lang === "py" && t.startsWith("#")) || (lang === "sh" && t.startsWith("#")) || (lang === "sql" && t.startsWith("--"))) {
      out += `<span class="fv-com">${esc(t)}</span>`;
    } else if (/^([furbFURB]?["'`])/.test(t)) {
      out += `<span class="fv-str">${esc(t)}</span>`;
    } else if (t.startsWith("@") || (lang === "cstyle" && t.startsWith("#"))) {
      out += `<span class="fv-dec">${esc(t)}</span>`;
    } else if (lang === "sh" && t.startsWith("$")) {
      out += `<span class="fv-var">${esc(t)}</span>`;
    } else if (lang === "sh" && t.startsWith("-")) {
      out += `<span class="fv-attr">${esc(t)}</span>`;
    } else if (/^\d/.test(t)) {
      out += `<span class="fv-num">${esc(t)}</span>`;
    } else if (lang === "sql" ? kws.has(t.toUpperCase()) : kws.has(t)) {
      out += `<span class="fv-kw">${esc(t)}</span>`;
    } else if (builtins && builtins.has(t)) {
      out += `<span class="fv-type">${esc(t)}</span>`;
    } else if (nextChar === "(") {
      out += `<span class="fv-fn">${esc(t)}</span>`;
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(t) && t.length > 1) {
      out += `<span class="fv-type">${esc(t)}</span>`;
    } else {
      out += esc(t);
    }
    last = m.index + t.length;
  }
  return out + esc(line.slice(last));
}
function renderHighlightedCodeTable(content, ext, name) {
  const lang = detectCodeLang(ext, name);
  const lines = String(content ?? "").replace(/\r\n/g, "\n").split("\n");
  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    rows.push(`<tr><td class="fv-ln">${i + 1}</td><td class="fv-code">${highlightSingleLine(lines[i], lang) || " "}</td></tr>`);
  }
  return `<table class="fv-code-table"><tbody>${rows.join("")}</tbody></table>`;
}
function closeFileViewer() {
  activeFileView = null;
  const ws = $("tree-workspace");
  const fv = $("file-viewer");
  if (ws) ws.classList.remove("viewing-file");
  if (fv) fv.classList.add("hidden");
  document.querySelectorAll("#file-tree .tree-row.active").forEach((r) => r.classList.remove("active"));
}
async function openFileViewer(rel, opts = {}) {
  const silent = !!(opts && opts.silent);
  if (!rel) return;
  const ws = $("tree-workspace");
  const fv = $("file-viewer");
  const body = $("fv-body");
  if (!ws || !fv || !body) return;
  const I = I18N[S.lang] || I18N.en;

  if (!silent) {
    syncTreeSplitMode();
    ws.classList.add("viewing-file");
    fv.classList.remove("hidden");
    const baseName = rel.split("/").pop() || rel;
    const dirPath = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    const meta = treeFileMeta(baseName);
    $("fv-ico").innerHTML = treeFileIcon(baseName, false, false);
    $("fv-name").textContent = baseName;
    $("fv-path").textContent = dirPath || ".";
    $("fv-lang").textContent = meta.lang;
    $("fv-meta").textContent = "";
    body.innerHTML = `<div class="fv-loading">…</div>`;
    document.querySelectorAll("#file-tree .tree-row.active").forEach((r) => r.classList.remove("active"));
    const matchRow = document.querySelector(`#file-tree .tree-row[data-rel="${CSS.escape(rel)}"]`);
    if (matchRow) matchRow.classList.add("active");
  }

  try {
    const r = await baseFetch("/api/fs/read?rel=" + encodeURIComponent(rel));
    const j = await r.json();
    if (!j.ok) {
      if (!silent) {
        body.innerHTML = `<div class="fv-empty">${esc(j.error || "failed to read file")}</div>`;
      } else if (j.error === "file not found") {
        closeFileViewer();
      }
      return;
    }
    // Silent refresh: skip redraw if file did not change on disk
    if (silent && activeFileView && activeFileView.rel === rel && activeFileView.mtimeMs === j.mtimeMs && activeFileView.size === j.size) {
      return;
    }
    const prevScrollTop = silent ? body.scrollTop : 0;
    const prevScrollLeft = silent ? body.scrollLeft : 0;
    activeFileView = { rel, mtimeMs: j.mtimeMs, size: j.size, content: j.content ?? "", kind: j.kind };
    const meta = treeFileMeta(j.name || rel);
    $("fv-ico").innerHTML = treeFileIcon(j.name || rel, false, false);
    $("fv-name").textContent = j.name || rel;
    $("fv-path").textContent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : ".";
    $("fv-lang").textContent = meta.lang;

    if (j.kind === "image" && j.dataUrl) {
      $("fv-meta").innerHTML = `<span>${esc(fmtBytes(j.size))}</span><span>${esc(j.mime || "")}</span>`;
      body.innerHTML = `<div class="fv-img-stage"><img src="${j.dataUrl}" alt="${escAttr(j.name || rel)}" /></div>`;
    } else if (j.kind === "binary") {
      $("fv-meta").innerHTML = `<span>${esc(fmtBytes(j.size))}</span>`;
      body.innerHTML = `<div class="fv-empty">${treeFileIcon(j.name || rel, false, false)}<div>${esc(I.fvBinary)}</div><div class="mono">${esc(fmtBytes(j.size))}</div></div>`;
    } else {
      const text = String(j.content ?? "");
      const lineCount = text ? text.replace(/\r\n/g, "\n").split("\n").length : 0;
      $("fv-meta").innerHTML =
        `<span>${lineCount} ${esc(I.fvLines)} · ${esc(fmtBytes(j.size))}</span>` +
        (j.truncated ? `<span class="fv-trunc-tag">${esc(I.fvTruncated)}</span>` : "");
      if (!text) {
        body.innerHTML = `<div class="fv-empty">${esc(I.fvEmpty)}</div>`;
      } else {
        body.innerHTML = renderHighlightedCodeTable(text, j.ext, j.name);
      }
    }
    if (silent) {
      body.scrollTop = prevScrollTop;
      body.scrollLeft = prevScrollLeft;
    } else {
      body.scrollTop = 0;
      body.scrollLeft = 0;
    }
  } catch {
    if (!silent) body.innerHTML = `<div class="fv-empty">offline</div>`;
  }
}
/* bindTreePane lives BELOW (FILE TREE CONTEXT MENU section) — the mid-file
 * duplicate here was dead code (the later declaration shadows it) and has
 * been removed (final-audit 4 P3). */

/* ── LIVE TERMINAL (multi-path sessions) ──────────────────────────────── */
/* REAL PTY TERMINAL (2026-11-05 user request: "a full real terminal"):
 * sessions with engine:"pty" run on a REAL Windows console (ConPTY) and are
 * rendered by xterm.js — colors, ↑/↓ command history, Tab completion and
 * interactive programs (python REPL, del Y/N) all work. engine:"pipe"
 * sessions (pty module unavailable) keep the original line-based DOM view.
 * (Declared in the TOP globals block: init() runs early and applyTheme →
 * syncXtermTheme touches this map — a mid-file const hit its TDZ and
 * crashed the whole boot once.) */

function termXtermAvailable() { return typeof window !== "undefined" && !!window.Terminal; }

function xtermMake(id) {
  const term = new window.Terminal({
    cursorBlink: true,
    fontSize: 12.5,
    fontFamily: '"Cascadia Code","JetBrains Mono",Consolas,"Courier New",monospace',
    scrollback: 5000,
    convertEol: false,
  });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  // theme tokens right away (applyTheme keeps them in sync later)
  {
    const cs = getComputedStyle(document.documentElement);
    term.options.theme = {
      background: (cs.getPropertyValue("--term-bg") || "#0d0d0d").trim(),
      foreground: (cs.getPropertyValue("--term-fg") || "#d4d4d4").trim(),
    };
  }
  // RAW KEYSTROKES: on a real console the shell does its own echo/history —
  // forward exactly what xterm captures (Enter arrives as "\r")
  term.onData((d) => {
    void baseFetch("/api/term/input", { method: "POST", body: JSON.stringify({ id, text: d }) });
  });
  return { term, fit, lastSeq: -1 };
}

function resizeTermSession(id, entry) {
  if (!entry) return;
  try { entry.fit.fit(); } catch { /* zero-size host */ }
  void baseFetch("/api/term/resize", {
    method: "POST",
    body: JSON.stringify({ id, cols: entry.term.cols, rows: entry.term.rows }),
  });
}

function activateXtermSession(id) {
  const host = $("term-xterm");
  if (!host) return;
  if (termEs) { termEs.close(); termEs = null; }
  let entry = xtermSessions.get(id);
  if (!entry) {
    entry = xtermMake(id);
    xtermSessions.set(id, entry);
    entry.term.open(host);
  } else {
    host.innerHTML = "";
    host.appendChild(entry.term.element);
    entry.term.refresh(0, entry.term.rows - 1);
  }
  // STALE-OBSERVER FIX (deep dive 2026-11-15): every session's observer used
  // to watch the SAME #term-xterm host forever — one panel resize fired a
  // resize/POST for EVERY live session. Only the ACTIVE session observes;
  // switching disconnects the rest (killed sessions drop theirs in
  // killTermSession).
  for (const [sid, e] of xtermSessions) {
    if (sid !== id && e.ro) { e.ro.disconnect(); e.ro = null; }
  }
  if (!entry.ro) {
    // REFIT when the panel/pane resizes (resizer drag, expand toggle)
    entry.ro = new ResizeObserver(() => resizeTermSession(id, entry));
    entry.ro.observe(host);
  }
  // live stream — resume from the last chunk this terminal already rendered
  const es = new EventSource("/api/term/stream?id=" + encodeURIComponent(id) + "&from=" + entry.lastSeq);
  es.onmessage = (ev) => {
    let d = null;
    try { d = JSON.parse(ev.data); } catch { return; }
    if (!d) return;
    if (d.type === "out") {
      entry.lastSeq = Math.max(entry.lastSeq, d.seq ?? entry.lastSeq);
      entry.term.write(d.text);
    } else if (d.type === "gone") {
      const t = termSessions.find((x) => x.id === id);
      if (t) t.dead = true;
      renderTermChips();
    }
  };
  termEs = es;
  requestAnimationFrame(() => {
    resizeTermSession(id, entry);
    entry.term.focus();
  });
}

function renderTermChips() {
  const strip = $("term-strip");
  if (!strip) return;
  strip.innerHTML = "";
  for (const t of termSessions) {
    const chip = document.createElement("div");
    chip.className = "term-chip" + (t.id === termActiveId ? " active" : "") + (t.dead ? " dead" : "");
    chip.innerHTML = "<span>" + esc(t.cwd.split(/[\\/]/).pop() || t.cwd) + "</span><span class='term-x' title='إنهاء'>✕</span>";
    chip.onclick = (e) => {
      if (e.target.classList.contains("term-x")) { void killTermSession(t.id); return; }
      activateTermSession(t.id);
    };
    strip.appendChild(chip);
  }
  const add = document.createElement("div");
  add.className = "term-chip";
  // i18n LIVE (user report 07/11): was hardcoded Arabic — the chip + title
  // now follow the display language via the dict.
  add.innerHTML = "<span>" + esc(I18N[S.lang].termNewPath || "＋ New path") + "</span>";
  add.title = I18N[S.lang].termNewPathTitle || "Open a new terminal";
  add.onclick = () => void newTermSession();
  strip.appendChild(add);
}
async function initTerminal() {
  if (!termSessions.length) {
    try {
      const r = await baseFetch("/api/term/list");
      const j = await r.json();
      for (const t of j.sessions || []) termSessions.push({ id: t.id, cwd: t.cwd, dead: t.dead, engine: t.engine });
    } catch { /* offline */ }
  }
  const alive = termSessions.filter((t) => !t.dead);
  if (!alive.length) { await newTermSession(); return; }
  renderTermChips();
  activateTermSession((alive.find((t) => t.id === termActiveId) || alive[0]).id);
}
async function newTermSession(cwd) {
  try {
    const r = await baseFetch("/api/term/new", { method: "POST", body: JSON.stringify({ cwd }) });
    const j = await r.json();
    if (!j.ok) return;
    termSessions.push({ id: j.id, cwd: j.cwd, dead: false, engine: j.engine });
    activateTermSession(j.id);
  } catch { /* offline */ }
}
function activateTermSession(id) {
  termActiveId = id;
  renderTermChips();
  const t = termSessions.find((x) => x.id === id);
  const label = $("term-cwd-label");
  if (label && t) label.textContent = t.cwd + ">";
  termTyped = "";
  termCaretPos = 0;
  // ENGINE SPLIT: a real-console session renders in xterm.js (raw keystrokes);
  // a piped fallback session keeps the original DOM view + hidden input.
  const useXterm = !!(termXtermAvailable() && t && t.engine === "pty");
  const out = $("term-out");
  const xw = $("term-xterm");
  if (out) out.classList.toggle("hidden", useXterm);
  if (xw) xw.classList.toggle("hidden", !useXterm);
  if (useXterm) {
    activateXtermSession(id);
    return;
  }
  openTermStream(id);
  const inp = $("term-input");
  if (inp) inp.focus();
}
function openTermStream(id) {
  if (termEs) termEs.close();
  termEs = null;
  const out = $("term-out");
  if (!out) return;
  termBase = "";
  out.textContent = "";
  const es = new EventSource("/api/term/stream?id=" + encodeURIComponent(id) + "&from=-1");
  termEs = es;
  es.onmessage = (ev) => {
    let d = null;
    try { d = JSON.parse(ev.data); } catch { return; }
    if (!d) return;
    if (d.type === "out") { termBase += d.text; termRenderInline(); }
    else if (d.type === "gone") {
      const t = termSessions.find((x) => x.id === id);
      if (t) t.dead = true;
      renderTermChips();
    }
  };
}
async function killTermSession(id) {
  try { await baseFetch("/api/term/kill", { method: "POST", body: JSON.stringify({ id }) }); } catch { /* offline */ }
  const i = termSessions.findIndex((x) => x.id === id);
  if (i !== -1) termSessions.splice(i, 1);
  const xe = xtermSessions.get(id); // dispose its real-console renderer
  if (xe) {
    try { xe.ro && xe.ro.disconnect(); } catch { /* ignore */ }
    try { xe.term.dispose(); } catch { /* ignore */ }
    xtermSessions.delete(id);
  }
  if (termActiveId === id) {
    const next = termSessions.find((x) => !x.dead);
    if (next) activateTermSession(next.id);
    else {
      termActiveId = null;
      renderTermChips();
      const out = $("term-out");
      if (out) out.textContent = "";
      if (termEs) { termEs.close(); termEs = null; }
    }
  } else renderTermChips();
}

/* ── BROWSER TOOLBAR v2 (full user controls) ──────────────────────────── */

/* ── TERMINAL v2 (2026-11-05): type DIRECTLY inside the terminal — an
 * invisible input captures keystrokes and mirrors them as an inline caret
 * line at the end of the output. No chat box. ── */
let termTyped = "";
/** Render the terminal line. cmd.exe ALREADY prints its own prompt into the
 *  stream ($P$G) — the UI used to synthesize a SECOND `cwd> ` prompt, which
 *  doubled every line ("C:\…>C:\…> dir") and kept showing a STALE cwd after
 *  `cd`. The UI now echoes ONLY the typed text; the real prompt flows in
 *  from the live shell right before it. */
function termRenderInline() {
  const out = $("term-out");
  if (!out) return;
  const caret = "▊";
  out.textContent = termBase + termTyped.slice(0, termCaretPos) + caret + termTyped.slice(termCaretPos);
  out.scrollTop = out.scrollHeight;
}
function bindTerminalPane() {
  const body = $("pane-terminal");
  if (!body || body.dataset.bound) return;
  body.dataset.bound = "1";
  const inp = document.createElement("input");
  inp.id = "term-hidden";
  inp.className = "term-hidden-input";
  inp.autocomplete = "off";
  inp.spellcheck = false;
  body.appendChild(inp);
  inp.addEventListener("input", () => {
    termTyped = inp.value;
    termCaretPos = inp.selectionStart ?? termTyped.length;
    termRenderInline();
  });
  /** CLS/CLEAR (user report 2026-11-05): the real cmd.exe `cls` writes
   *  console clear-screen control codes that a piped, DOM-backed terminal
   *  can never render — so the screen never wiped. Intercept it in the UI:
   *  wipe the view buffer and ask the shell for a fresh prompt (the shell's
   *  own `cls` prints nothing on a pipe; its next prompt re-anchors the
   *  view). `clear` (bash habit) maps to the same, and Ctrl+L too. */
  const clearTermView = () => {
    termBase = "";
    termTyped = "";
    inp.value = "";
    termCaretPos = 0;
    termRenderInline();
    if (termActiveId) {
      void baseFetch("/api/term/input", { method: "POST", body: JSON.stringify({ id: termActiveId, text: "cls" }) });
    }
  };
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const text = inp.value;
      const cmd = text.trim().toLowerCase();
      if (termActiveId && (cmd === "cls" || cmd === "clear")) {
        clearTermView();
        e.preventDefault();
        return;
      }
      inp.value = "";
      termCaretPos = 0;
      // COMMIT the echo of what was typed (cmd runs with /Q = echo OFF, so
      // the shell never repeats the command itself). NO prompt prefix here —
      // the real prompt is already sitting at the end of the stream output;
      // adding a synthetic one doubled it (user report 2026-11-05).
      termBase += text + "\n";
      termTyped = "";
      termRenderInline();
      if (termActiveId && text.trim()) {
        void baseFetch("/api/term/input", { method: "POST", body: JSON.stringify({ id: termActiveId, text }) });
      }
      e.preventDefault();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      setTimeout(() => { termCaretPos = inp.selectionStart ?? 0; termRenderInline(); }, 0);
    } else if (e.key === "c" && e.ctrlKey) {
      void baseFetch("/api/term/input", { method: "POST", body: JSON.stringify({ id: termActiveId, text: "\u0003" }) });
      inp.value = "";
      termTyped = "";
      termRenderInline();
      e.preventDefault();
    } else if (e.key === "l" && e.ctrlKey) {
      // Ctrl+L — the classic clear-screen shortcut, same UI-side wipe as cls
      clearTermView();
      e.preventDefault();
    }
  });
  const out = $("term-out");
  out.addEventListener("click", () => {
    // PTY sessions render in xterm.js — clicks belong to IT, not the mirror
    const act = termSessions.find((x) => x.id === termActiveId);
    if (act && act.engine === "pty") {
      const xe = xtermSessions.get(act.id);
      if (xe) xe.term.focus();
      return;
    }
    inp.focus();
  });
  inp.addEventListener("blur", () => setTimeout(() => {
    // focus-steal guard: never fight the real-console xterm for focus
    const act = termSessions.find((x) => x.id === termActiveId);
    if (act && act.engine === "pty") return;
    if ($("pane-terminal") && !$("pane-terminal").classList.contains("hidden")) inp.focus();
  }, 200));
}

/* ── FILE TREE CONTEXT MENU & CODE VIEWER BINDINGS (zero-emoji SVG) ──── */
function bindTreePane() {
  const search = $("tree-search");
  if (!search || search.dataset.bound) return;
  search.dataset.bound = "1";
  let deb = null;
  search.addEventListener("input", () => {
    clearTimeout(deb);
    deb = setTimeout(() => renderTree(search.value), 180);
  });
  const refBtn = $("btn-tree-refresh");
  if (refBtn) {
    refBtn.onclick = async () => {
      refBtn.classList.add("spinning");
      await refreshTree({ force: true });
      setTimeout(() => refBtn.classList.remove("spinning"), 420);
    };
  }
  const colBtn = $("btn-tree-collapse-all");
  if (colBtn) {
    colBtn.onclick = () => {
      const anyOpen = [...treeExpanded].some((p) => p !== "");
      treeExpanded.clear();
      treeExpanded.add("");
      if (!anyOpen && treeData) {
        for (const d of collectTreeDirs(treeData)) treeExpanded.add(d);
      }
      renderTree(search.value);
    };
    syncTreeFoldButton();
  }
  // Built-in Code & File Viewer buttons
  if ($("btn-fv-back")) $("btn-fv-back").onclick = () => closeFileViewer();
  if ($("btn-fv-wrap")) {
    $("btn-fv-wrap").onclick = () => {
      const fv = $("file-viewer");
      if (!fv) return;
      const on = fv.classList.toggle("wrap");
      $("btn-fv-wrap").classList.toggle("on", on);
    };
  }
  if ($("btn-fv-copy")) {
    $("btn-fv-copy").onclick = async () => {
      if (!activeFileView || activeFileView.kind !== "text") return;
      try {
        await navigator.clipboard.writeText(activeFileView.content || "");
        const b = $("btn-fv-copy");
        b.classList.add("ok");
        setTimeout(() => b.classList.remove("ok"), 1200);
      } catch { /* ignore */ }
    };
  }
  if ($("btn-fv-refresh")) {
    $("btn-fv-refresh").onclick = () => {
      if (activeFileView && activeFileView.rel) void openFileViewer(activeFileView.rel, { silent: false });
    };
  }
  if ($("btn-fv-edit")) {
    $("btn-fv-edit").onclick = async () => {
      if (!activeFileView || !activeFileView.rel) return;
      try {
        await baseFetch("/api/fs/act", { method: "POST", body: JSON.stringify({ act: "edit", rel: activeFileView.rel }) });
      } catch { /* offline */ }
    };
  }
  const tree = $("file-tree");
  const menu = $("tree-ctx");
  tree.addEventListener("contextmenu", (e) => {
    const row = e.target.closest(".tree-row");
    if (!row || !menu) return;
    e.preventDefault();
    const isDir = row.classList.contains("folder");
    menu.dataset.rel = row.dataset.rel || "";
    menu.dataset.dir = isDir ? "1" : "";
    const I = I18N[S.lang] || I18N.en;
    const prevBtn = menu.querySelector('[data-act="preview"]');
    if (prevBtn) {
      prevBtn.style.display = isDir ? "none" : "";
      prevBtn.innerHTML = TREE_CTX_ICONS.preview + "<span>" + esc(I.ctxPreview) + "</span>";
    }
    menu.querySelector('[data-act="open"]').innerHTML = TREE_CTX_ICONS.open + "<span>" + esc(I.ctxOpen) + "</span>";
    menu.querySelector('[data-act="edit"]').innerHTML = TREE_CTX_ICONS.edit + "<span>" + esc(I.ctxEdit) + "</span>";
    menu.querySelector('[data-act="copy"]').innerHTML = TREE_CTX_ICONS.copy + "<span>" + esc(I.ctxCopy) + "</span>";
    menu.querySelector('[data-act="paste"]').innerHTML = TREE_CTX_ICONS.paste + "<span>" + esc(I.ctxPaste) + "</span>";
    menu.querySelector('[data-act="trash"]').innerHTML = TREE_CTX_ICONS.trash + "<span>" + esc(I.ctxDelete) + "</span>";
    menu.classList.remove("hidden");
    const panel = $("activity-panel").getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(e.clientX - panel.left, panel.width - 190)) + "px";
    menu.style.top = Math.max(8, Math.min(e.clientY - panel.top, panel.height - 210)) + "px";
  });
  document.addEventListener("click", (e) => {
    if (menu && !menu.classList.contains("hidden") && !menu.contains(e.target)) menu.classList.add("hidden");
  });
  menu.querySelectorAll("button").forEach((b) => {
    b.onclick = async () => {
      menu.classList.add("hidden");
      const rel = menu.dataset.rel;
      if (!rel) return;
      if (b.dataset.act === "preview") {
        void openFileViewer(rel);
        return;
      }
      try {
        const r = await baseFetch("/api/fs/act", { method: "POST", body: JSON.stringify({ act: b.dataset.act, rel }) });
        const j = await r.json();
        if (!j.ok) addActivity("err", j.error || "fs action failed");
        if (b.dataset.act === "trash" || b.dataset.act === "paste") {
          if (b.dataset.act === "trash" && activeFileView && activeFileView.rel === rel) closeFileViewer();
          void refreshTree({ force: true });
        }
      } catch { /* offline */ }
    };
  });
  startTreeAutoRefresh();
}

/* ── BROWSER TOOLBAR v2 (full user controls) ──────────────────────────── */
function bindBrowserToolbar() {
  const fwd = $("btn-browser-forward");
  if (!fwd || fwd.dataset.bound) return;
  fwd.dataset.bound = "1";
  const act = (payload) => panelInput(payload).then((r) => r.json()).then((j) => {
    if (j && j.ok === false) {
      const meta = $("browser-meta");
      if (meta) meta.textContent = j.error || "browser action failed";
    }
    return j;
  }).catch(() => { /* offline */ });
  fwd.onclick = () => void act({ action: "forward", args: {} });
  $("btn-browser-reload").onclick = () => {
    const rb = $("btn-browser-reload");
    if (rb) {
      rb.classList.add("spinning");
      setTimeout(() => rb.classList.remove("spinning"), 420);
    }
    void act({ action: "reload", args: {} });
  };
  $("btn-browser-pointer").onclick = () => {
    const wrap = document.querySelector("#pane-browser .browser-frame-wrap");
    const on = wrap.classList.toggle("crosshair");
    $("btn-browser-pointer").classList.toggle("on", on);
  };
  // 3-MODE VIEW CYCLE: Fit (full 1440×900 page) → Fill (100% pane height, zero letterbox) → ×2 Zoom
  // Every mode preserves 100% pixel-exact CDP click & scroll coordinates!
  $("btn-browser-zoom").onclick = () => {
    const order = ["fit", "fill", "zoom2x"];
    const next = order[(order.indexOf(browserViewMode) + 1) % order.length];
    setBrowserViewMode(next);
  };
  const fullBtn = $("btn-browser-full");
  if (fullBtn) {
    fullBtn.onclick = () => setBrowserFullscreen(!browserFullscreen);
  }
  const menu = $("browser-menu");
  $("btn-browser-menu").onclick = (e) => {
    e.stopPropagation();
    menu.classList.toggle("hidden");
  };
  document.addEventListener("click", (e) => {
    if (!menu.classList.contains("hidden") && !menu.contains(e.target)) menu.classList.add("hidden");
  });
  menu.querySelectorAll("button").forEach((b) => {
    b.onclick = () => {
      menu.classList.add("hidden");
      const a = b.dataset.act;
      if (a === "newtab") void act({ action: "newtab", args: {} });
      else if (a === "top") void act({ action: "scroll", args: { direction: "up", amount: 50 } });
      else if (a === "bottom") void act({ action: "scroll", args: { direction: "down", amount: 50 } });
    };
  });
}

function stopBrowserStream() {
  if (browserStreamEs) {
    browserStreamEs.close();
    browserStreamEs = null;
  }
}
/* REASONING CONTROLLER — composer dropdown pill (next to the model pill):
 * select a level → instant quickSave → the pill text mirrors the level. */
/* REASONING CONTROLLER (user spec 12/11): the reasoning level now lives in
 * the combined model·reasoning pill + popover's sticky segmented control —
 * no separate dropdown. Both sync fns funnel through syncModelPill. */
function syncReasoningPill() { syncModelPill(); }
function bindPanel() {
  const panel = $("activity-panel");
  bindBrowserPanel();
  // TAB SYSTEM v2 (2026-11-04 rebuild): open/close chips + New-tab screen +
  // full-width expand. Sections: tree | activity | browser | terminal.
  // BOOT DEFAULT (2026-11-05, refined): tabs start ALL CLOSED — the icon
  // rail on the panel edge is the permanent launcher (natural state), the
  // New-tab chooser screen shows until a section is opened. Closing is
  // session-only; chips appear as tabs are opened.
  setOpenPtabs([]);
  renderPtabs();
  activatePtab("newtab");
  document.querySelectorAll("#panel-rail .rail-btn").forEach((b) => {
    b.onclick = () => openPtab(b.dataset.open);
  });
  $("btn-new-tab").onclick = () => activatePtab("newtab");
  document.querySelectorAll("#pane-newtab .nt-card").forEach((c) => {
    c.onclick = () => openPtab(c.dataset.open);
  });
  $("btn-panel-expand2").onclick = () => {
    const p = $("activity-panel");
    if (browserFullscreen) setBrowserFullscreen(false);
    const on = p.classList.toggle("expanded");
    $("btn-panel-expand2").textContent = on ? "⤡" : "⤢";
    $("btn-panel-expand2").title = on ? "استعادة الحجم" : "توسيع بملء العرض";
    syncTreeSplitMode();
  };
  bindTreePane();
  bindTerminalPane();
  bindBrowserToolbar();

  // COLLAPSE: hide the panel entirely; a floating chip reopens it
  $("btn-panel-collapse").onclick = () => setRightPanelCollapsed(true, { persist: true });
  $("btn-panel-expand").onclick = () => setRightPanelCollapsed(false, { persist: true });
  if (store.get("ca-panel-collapsed")) setRightPanelCollapsed(true, { persist: false, fromTaskPlan: true });

  // RESIZE: drag the panel's inner edge → width (persisted, up to 75% of viewport)
  const maxPanelW = () => Math.max(520, Math.round(window.innerWidth * 0.75));
  const savedW = Number(store.get("ca-panel-w") || 0);
  if (savedW >= 200 && savedW <= maxPanelW()) panel.style.width = savedW + "px";
  const rz = $("panel-resizer");
  let dragging = false;
  rz.addEventListener("pointerdown", (e) => {
    dragging = true;
    rz.setPointerCapture(e.pointerId);
    document.body.classList.add("panel-resizing");
  });
  rz.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    // panel sits on the RIGHT edge — dragging LEFT widens it
    const w = Math.min(maxPanelW(), Math.max(200, window.innerWidth - e.clientX));
    panel.style.width = w + "px";
    syncTreeSplitMode();
  });
  rz.addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = false;
    rz.releasePointerCapture(e.pointerId);
    document.body.classList.remove("panel-resizing");
    autoWidenedForBrowser = false; // user explicitly chose a width
    const w = Math.round(parseFloat(panel.style.width) || 292);
    store.set("ca-panel-w", String(w));
    syncTreeSplitMode();
  });
}

/* ─── Live telemetry: thinking timer · checklist · working spinner ── */

// THINKING — SINGLE-ELEMENT LAW: one persistent line per thinking run that
// updates its number IN PLACE (never appends a new line per tick). When the
// model goes through back-to-back thinking rounds with nothing in between,
// the SAME frozen card is reused and the total accumulates — the log stays
// clean. On completion the line freezes and becomes collapsible.
let thinkEl = null, thinkTimer = null, thinkStart = 0, thinkTotal = 0, thinkClickFn = null;
let lastThinkCard = null; // the frozen card eligible for back-to-back reuse

function thinkRingSvg() {
  // modern animated loading spinner (Cursor/Claude-style), CSS-driven
  return `<span class="think-ring"></span>`;
}

function startThinking(thoughtId) {
  if (!S.busy) return;
  if (window.CanTimeline) {
    window.CanTimeline.maybeRotatePhase(chat, null);
    window.CanTimeline.ensureDeck(chat, { live: true }).startThought(thoughtId);
    scrollBottom();
    return;
  }
  // TL reuse path: ONLY when the frozen thinking card is literally the LAST
  // displayed item (nothing was shown between the rounds) — true
  // back-to-back rounds merge into the same line and the total accumulates.
  // Anything else (text, tools, dims after the card) → a NEW card opens at
  // the flow end; the old card is never re-opened (that re-opening was the
  // "thought jumps above the text" bug).
  const last = tlLast();
  if (
    lastThinkCard && document.body.contains(lastThinkCard) &&
    last && last.kind === "thought" && last.el === lastThinkCard
  ) {
    thinkEl = lastThinkCard;
    thinkTotal = Number(thinkEl.dataset.total || 0);
    if (thinkClickFn) { thinkEl.removeEventListener("click", thinkClickFn); thinkClickFn = null; }
    thinkEl.classList.remove("collapsed", "open", "no-body", "has-body");
    thinkEl.classList.add("live");
    thinkEl.querySelector(".th-preview")?.remove();
    const lbl = thinkEl.querySelector(".think-label");
    if (lbl) lbl.textContent = I18N[S.lang].thinking;
    if (!thinkEl.querySelector(".think-ring")) {
      thinkEl.querySelector(".think-icon")?.remove();
      thinkEl.querySelector(".think-label")?.insertAdjacentHTML("beforebegin", thinkRingSvg());
    }
    thinkStart = Date.now();
    armThinkInterval();
    scrollBottom();
    return;
  }
  stopThinking(); // freeze any live card that is no longer last
  thinkTotal = 0;
  thinkStart = Date.now();
  const el = document.createElement("div");
  el.className = "think-card live";
  el.innerHTML =
    thinkRingSvg() +
    `<span class="think-label">${esc(I18N[S.lang].thinking)}</span>` +
    `<span class="think-time mono">0s</span>` +
    `<div class="th-body hidden"></div>`;
  // TL placement: the thought block starts HERE, in its place — the end of
  // the flow — and stays there for its whole life (timer ticks in place).
  tlHost("thought").appendChild(el);
  tlRegister("thought", thoughtId || null, el);
  thinkEl = el;
  lastThinkCard = el;
  scrollBottom();
  armThinkInterval();
}

function armThinkInterval() {
  if (thinkTimer) clearInterval(thinkTimer);
  const el = thinkEl;
  thinkTimer = setInterval(() => {
    // TIMER LEAK FIX (deep dive 2026-11-15): a stream that died mid-thinking
    // never reached the turn-end paths that stop this timer — self-clear when
    // the card is detached (closed on the same 500ms tick, zero cost).
    if (el && !el.isConnected) { clearInterval(thinkTimer); thinkTimer = null; return; }
    const timeEl = el?.querySelector(".think-time");
    // IN-PLACE mutation only — the number changes inside the same element
    if (timeEl) timeEl.textContent = (thinkTotal + Math.round((Date.now() - thinkStart) / 1000)) + "s";
  }, 500);
}

function stopThinking(thinkingText) {
  if (window.CanTimeline) {
    const deck = window.CanTimeline.getActive();
    if (deck) deck.finishThought(thinkingText);
    return;
  }
  if (thinkTimer) { clearInterval(thinkTimer); thinkTimer = null; }
  const el = thinkEl || (thinkingText && lastThinkCard && document.body.contains(lastThinkCard) && lastThinkCard.classList.contains("no-body") ? lastThinkCard : null);
  if (el && document.body.contains(el)) {
    const isLive = el === thinkEl;
    const total = isLive
      ? thinkTotal + Math.round((Date.now() - thinkStart) / 1000)
      : Number(el.dataset.total || 1);
    el.dataset.total = String(total);
    el.querySelector(".think-time").textContent = total + "s";
    el.classList.remove("live");
    // VIDEO-SPEC fix: a card frozen mid-stream must drop .streaming — otherwise
    // the streaming body stays visible IN ADDITION to the new inline preview
    el.classList.remove("streaming");
    el.querySelector(".think-ring")?.remove();
    // CRASH-PROOF (live 31/10 00:07-00:11: a reused card whose .th-body was
    // already removed nulled every later handler — tool cards stopped
    // rendering and the `done` handler died BEFORE hiding the spinner, so the
    // stop button looked dead while the server had actually stopped).
    const body = el.querySelector(".th-body");
    if (!thinkingText && body) {
      const streamed = (body.querySelector(".th-slide")?.textContent || body.textContent || "").trim();
      if (streamed) thinkingText = streamed;
    }
    // VIDEO-SPEC: every frozen thought row carries "· N seconds" (min 1 — a
    // sub-second round still reads as one beat, like the video's rows)
    const tEl = el.querySelector(".think-time");
    if (tEl) tEl.textContent = "· " + Math.max(1, total) + (S.lang === "ar" ? " ثانية" : " seconds");
    if (thinkingText) {
      el.classList.remove("no-body");
      if (body) {
        body.textContent = thinkingText;
        body.classList.add("hidden");
        el.classList.add("has-body");
      }
      // VIDEO-SPEC: a dim inline EXCERPT between the time and the chevron —
      // "Thought · 24 seconds We need to continue tasks: we have many files in…"
      let prev = el.querySelector(".th-preview");
      if (!prev) {
        prev = document.createElement("span");
        prev.className = "th-preview";
        el.querySelector(".think-time")?.after(prev);
      }
      prev.textContent = short(thinkingText.replace(/\s+/g, " ").trim(), 115);
      // UX 2.1 — frozen format: flat "Thought · Xs" row with a line icon
      // (user spec 12/11: the brain from the catalog — shared with TOOL_ICON_PATHS)
      if (!el.querySelector(".think-icon"))
        el.querySelector(".think-label")?.insertAdjacentHTML("beforebegin", `<span class="think-icon">${toolIcon("thought")}</span>`);
      const lbl = el.querySelector(".think-label");
      if (lbl) lbl.textContent = I18N[S.lang].thought;
      el.classList.add("collapsed");
      thinkClickFn = () => {
        el.classList.toggle("open");
        body?.classList.toggle("hidden");
        scrollBottom();
      };
      el.addEventListener("click", thinkClickFn);
    } else {
      // NEVER remove .th-body from the DOM — a later back-to-back round reuses
      // this card (startThinking) and would crash on the missing node. Empty
      // + hide it instead; the no-body look comes from the class alone.
      if (body) { body.textContent = ""; body.classList.add("hidden"); }
      if (!el.querySelector(".think-icon"))
        el.querySelector(".think-label")?.insertAdjacentHTML("beforebegin", `<span class="think-icon"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M8 2l1.3 3.7L13 7l-3.7 1.3L8 12l-1.3-3.7L3 7l3.7-1.3z"/></svg></span>`);
      const lbl = el.querySelector(".think-label");
      if (lbl) lbl.textContent = I18N[S.lang].thought;
      el.classList.add("collapsed", "no-body");
    }
  }
  thinkEl = null;
}

/* ── working spinner: a FIXED footer row OUTSIDE the timeline ──────────
 * TL law: the indicator is not a timeline item — it lives in #working-bar
 * (between #chat and the approval banner), is never re-parented, and never
 * participates in the message order. */
let spinnerEl = null;
function showSpinner() {
  const bar = $("working-bar");
  if (!bar) return;
  bar.classList.remove("hidden");
  if (!spinnerEl) {
    spinnerEl = document.createElement("div");
    spinnerEl.className = "live-spinner";
    // UX 2.1 — Z.ai-style live status row: grid icon + Working + mm:ss counter
    spinnerEl.innerHTML =
      `<span class="ls-ico"><svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/></svg></span>` +
      `<span class="ls-label">Working</span><span class="ls-time mono">0m 0s</span>`;
    bar.appendChild(spinnerEl);
    window.__workStart = Date.now();
    window.__workTimer = setInterval(() => {
      const el = document.querySelector(".live-spinner .ls-time");
      if (!el) { clearInterval(window.__workTimer); window.__workTimer = null; return; }
      // VIDEO-SPEC: "16m 59.5s" — minutes, seconds + a live tenth
      const ms = Date.now() - window.__workStart;
      const s = Math.floor(ms / 1000);
      el.textContent = Math.floor(s / 60) + "m " + (s % 60) + "." + Math.floor((ms % 1000) / 100) + "s";
    }, 100);
  }
}
function hideSpinner() {
  if (spinnerEl && spinnerEl.parentNode) spinnerEl.remove();
  spinnerEl = null;
  if (window.__workTimer) { clearInterval(window.__workTimer); window.__workTimer = null; }
  const bar = $("working-bar");
  if (bar) bar.classList.add("hidden");
}

const toolMeta = new Map(); // tool id → {name, args} (checklist + grouped cards)

/** VIDEO-SPEC composer chrome sync — hoisted (callable from applyLang/init
 *  before the wiring block evaluates). Pill label/color + menu active states. */
function syncModeChrome(mode) {
  const pill = $("mode-pill");
  if (pill) pill.setAttribute("data-mode", mode);
  const pillLabel = $("mode-pill-label");
  if (pillLabel) pillLabel.textContent = mode === "plan" ? I18N[S.lang].modePlan : I18N[S.lang].modeBuild;
  document.querySelectorAll("#mode-menu-list button[data-m]").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-m") === mode);
  });
}

/** VIDEO-SPEC: the composer's right-side model pill mirrors the live model —
 *  SHORT name (a KoboldCpp id can be a full gguf path; video shows "GLM-5.3-Flash").
 *  2026-11-05: also mirrors the header model name — one function keeps BOTH
 *  the pill and #top-model in sync with S.config.model everywhere. */
function syncModelPill() {
  // COMBINED MODEL·REASONING PILL (user spec 12/11): one button shows
  // "<short model name> · <Level> ⌄"; when the model has no reasoning
  // support the sep + level hide and only the name remains.
  const raw = String((S.config && S.config.model) || "CanAgent");
  const short = modelDisplayName(raw);
  const mp = $("model-pill-name");
  if (mp) {
    mp.textContent = short;
    mp.title = raw; // full name (paths included) lives in the tooltip
  }
  const supported = modelSupportsReasoning(raw);
  const lvl = nearestReasoningLevel((S.config && S.config.reasoning && S.config.reasoning.level) || "medium");
  const sep = $("mr-sep");
  if (sep) sep.classList.toggle("hidden", !supported);
  const lvlEl = $("mr-level");
  if (lvlEl) {
    lvlEl.classList.toggle("hidden", !supported);
    lvlEl.textContent = lvl[0].toUpperCase() + lvl.slice(1);
  }
  const tm = $("top-model"); // removed (tagline) — null-safe
  if (tm) tm.textContent = raw;
  // FULL SYNC (5.4 UX): the sidebar select follows too — a model picked in
  // the pill or Settings must not leave the sidebar on a stale value.
  const sel = $("model-select");
  if (sel && Array.from(sel.options).some((o) => o.value === raw)) sel.value = raw;
}

/* ─── DYNAMIC WORKFLOWS — live run cards (2026-11-05) ───
 * One card per run in the chat flow: phase chips, a live log tail, the
 * artifacts as real cards (markdown / file / table / metrics / board /
 * chart), the hole prompt and the final result in place. Events arrive over
 * the same SSE stream as the agent events (type "wf"). */
const wfCards = new Map(); // runId → card state

function wfCard(runId, name) {
  let c = wfCards.get(runId);
  if (c) return c;
  const el = document.createElement("div");
  el.className = "wf-card";
  el.innerHTML =
    '<div class="wf-head"><span class="wf-ico">▦</span>' +
    '<span class="wf-name"></span><span class="wf-status">running</span></div>' +
    '<div class="wf-phases"></div>' +
    '<pre class="wf-logs" dir="auto"></pre>' +
    '<div class="wf-artifacts"></div>' +
    '<div class="wf-result" dir="auto"></div>';
  el.querySelector(".wf-name").textContent = name || runId;
  c = {
    el,
    status: el.querySelector(".wf-status"),
    phases: el.querySelector(".wf-phases"),
    logs: el.querySelector(".wf-logs"),
    arts: el.querySelector(".wf-artifacts"),
    result: el.querySelector(".wf-result"),
    logText: "",
  };
  wfCards.set(runId, c);
  chat.appendChild(el);
  scrollBottom();
  return c;
}

function wfSetStatus(c, status, extra) {
  c.status.textContent = status + (extra ? " — " + extra : "");
  c.status.className = "wf-status " + (status === "completed" ? "ok" : status === "errored" ? "bad" : status === "waiting-hole" || status === "waiting-question" ? "wait" : "");
}

function wfArtifactEl(a) {
  const box = document.createElement("div");
  box.className = "wf-art";
  const head = document.createElement("div");
  head.className = "wf-art-head";
  head.innerHTML = (a.primary ? '<span class="wf-star">★</span> ' : "") +
    '<span class="wf-art-title"></span> <span class="wf-art-kind"></span>';
  head.querySelector(".wf-art-title").textContent = a.title || a.id;
  head.querySelector(".wf-art-kind").textContent = a.kind + (a.version ? " · v" + a.version : "");
  box.appendChild(head);
  const body = document.createElement("div");
  body.className = "wf-art-body";
  if (a.kind === "markdown" && a.content) {
    body.innerHTML = mdRender(a.content);
  } else if (a.kind === "file" && a.sourcePath) {
    const p = document.createElement("div");
    p.className = "wf-file mono";
    p.textContent = a.sourcePath;
    body.appendChild(p);
  } else if (a.kind === "metrics" && Array.isArray(a.data) && a.data.length) {
    const tiles = document.createElement("div");
    tiles.className = "wf-metrics";
    for (const m of (a.spec?.metrics ?? [])) {
      const last = [...a.data].reverse().find((d) => d && typeof d === "object" && m.field in d);
      const tile = document.createElement("div");
      tile.className = "wf-metric";
      const v = last ? String(last[m.field]) : "—";
      tile.innerHTML = '<span class="wf-metric-v"></span><span class="wf-metric-l"></span>';
      tile.querySelector(".wf-metric-v").textContent = v + (m.unit ? " " + m.unit : "");
      tile.querySelector(".wf-metric-l").textContent = m.label || m.field;
      tiles.appendChild(tile);
    }
    body.appendChild(tiles);
  } else if ((a.kind === "table") && Array.isArray(a.data)) {
    const cols = a.spec?.columns ?? [];
    const tbl = document.createElement("table");
    tbl.className = "wf-table";
    const thead = document.createElement("thead");
    thead.innerHTML = "<tr>" + cols.map((c) => `<th>${esc(c.label || c.field)}</th>`).join("") + "</tr>";
    const tbody = document.createElement("tbody");
    for (const row of a.data.slice(-50)) {
      const tr = document.createElement("tr");
      tr.innerHTML = cols.map((c) => `<td>${esc(String(row?.[c.field] ?? ""))}</td>`).join("");
      tbody.appendChild(tr);
    }
    tbl.append(thead, tbody);
    body.appendChild(tbl);
  } else if (a.kind === "board" && Array.isArray(a.data)) {
    const cols = a.spec?.columns ?? [];
    const board = document.createElement("div");
    board.className = "wf-board";
    const statusField = a.spec?.status || "status";
    const titleField = a.spec?.cardTitle || a.spec?.key;
    for (const col of cols) {
      const colEl = document.createElement("div");
      colEl.className = "wf-board-col";
      const h = document.createElement("div");
      h.className = "wf-board-h";
      h.textContent = col;
      colEl.appendChild(h);
      for (const item of a.data.filter((d) => d?.[statusField] === col).slice(-20)) {
        const card = document.createElement("div");
        card.className = "wf-board-card";
        card.textContent = String(item[titleField] ?? item[statusField] ?? "");
        colEl.appendChild(card);
      }
      board.appendChild(colEl);
    }
    body.appendChild(board);
  } else if (a.kind === "chart" && Array.isArray(a.data) && a.data.length > 1) {
    // minimal SVG line over the y field
    const yField = Array.isArray(a.spec?.y) ? a.spec.y[0].field : a.spec?.y?.field;
    const xField = a.spec?.x?.field;
    const pts = a.data.map((d) => ({ x: Number(d?.[xField] ?? 0), y: Number(d?.[yField] ?? 0) }));
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const xMin = Math.min(...xs), xMax = Math.max(...xs) || 1;
    const yMin = Math.min(...ys), yMax = Math.max(...ys) || 1;
    const W = 260, H = 80;
    const xy = (p) => `${((p.x - xMin) / (xMax - xMin || 1)) * (W - 8) + 4},${H - 6 - ((p.y - yMin) / (yMax - yMin || 1)) * (H - 12)}`;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("class", "wf-chart");
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    poly.setAttribute("points", pts.map(xy).join(" "));
    svg.appendChild(poly);
    body.appendChild(svg);
  }
  box.appendChild(body);
  return box;
}

function handleWorkflowEvent(ev) {
  const c = wfCard(ev.wfId, ev.wfName);
  switch (ev.wfEvent) {
    case "started": {
      wfSetStatus(c, "running", ev.resumedFrom ? `amends ${ev.resumedFrom}` : "");
      addActivity("info", `▦ workflow started — ${ev.wfName}`);
      break;
    }
    case "phase": {
      c.phases.innerHTML = "";
      for (const p of ev.phases ?? []) {
        const chip = document.createElement("span");
        chip.className = "wf-phase" + (p === ev.name ? " on" : "");
        chip.textContent = p;
        c.phases.appendChild(chip);
      }
      break;
    }
    case "log": {
      c.logText += String(ev.line) + "\n";
      c.logs.textContent = c.logText.split("\n").slice(-12).join("\n");
      c.logs.scrollTop = c.logs.scrollHeight;
      break;
    }
    case "report": {
      addActivity("info", `▦ ${ev.wfName}: reported ${ev.item && typeof ev.item === "object" ? Object.keys(ev.item).slice(0, 3).join("/") : String(ev.item).slice(0, 40)}`);
      break;
    }
    case "artifact": {
      const old = c.arts.querySelector(`[data-wf-art="${ev.artifact.id}"]`);
      const el = wfArtifactEl(ev.artifact);
      el.dataset.wfArt = ev.artifact.id;
      if (old) c.arts.replaceChild(el, old); else c.arts.appendChild(el);
      break;
    }
    case "hole": {
      wfSetStatus(c, "waiting-hole");
      const note = document.createElement("div");
      note.className = "wf-hole";
      note.innerHTML = `<b>⏸ hole: <span class="wf-hole-name"></span></b> — the agent writes the body, then the run replays from its journal`;
      note.querySelector(".wf-hole-name").textContent = ev.hole?.name ?? "";
      c.result.innerHTML = "";
      c.result.appendChild(note);
      scrollBottom();
      break;
    }
    case "question": {
      wfSetStatus(c, "waiting-question");
      const note = document.createElement("div");
      note.className = "wf-hole";
      note.innerHTML = `<b>❓ question: <span class="wf-hole-name"></span></b> — a subagent escalated a decision to you; answer via answer_workflow_question and the run replays`;
      note.querySelector(".wf-hole-name").textContent = ev.question?.question ?? "";
      c.result.innerHTML = "";
      c.result.appendChild(note);
      scrollBottom();
      break;
    }
    case "answered": {
      wfSetStatus(c, "running", "answer recorded — replaying");
      c.result.innerHTML = "";
      break;
    }
    case "filled": {
      wfSetStatus(c, "running", "hole filled — replaying");
      c.result.innerHTML = "";
      break;
    }
    case "done": {
      if (ev.errored) {
        wfSetStatus(c, "errored");
        c.result.innerHTML = '<div class="wf-err mono"></div>';
        c.result.querySelector(".wf-err").textContent = ev.error || "run failed";
      } else if (ev.stopped) {
        wfSetStatus(c, "stopped");
      } else {
        wfSetStatus(c, "completed");
        if (ev.result !== undefined && ev.result !== null) {
          c.result.innerHTML = '<pre class="wf-res mono" dir="auto"></pre>';
          c.result.querySelector(".wf-res").textContent =
            typeof ev.result === "string" ? ev.result : JSON.stringify(ev.result, null, 1).slice(0, 3000);
        }
      }
      addActivity(ev.errored ? "err" : "info", `▦ workflow ${ev.wfName}: ${ev.errored ? "errored" : ev.stopped ? "stopped" : "completed"}`);
      scrollBottom();
      // MEMORY CAP (final-audit 4 P3): the run reached a terminal state — the
      // card DOM stays visible in the chat, but the bookkeeping entry (which
      // pinned the detached-card references and log text) used to live in the
      // map for the whole page. Drop it; a new run with the same id re-creates.
      wfCards.delete(ev.wfId);
      break;
    }
  }
}

// EVIDENCE CARD state (بند ب): per-turn evidence from TOOL EVENTS ONLY.
// Created at turn start, fed every SSE event, rendered at done.
let evidenceTracker = null;

function appendEvidenceCard(snap) {
  if (!snap || snap.shouldShow === false) return;
  const el = document.createElement("div");
  el.className = "evidence-card ev-kind-" + (snap.kind || "none") +
    (snap.badge ? " ev-unverified" : "") +
    (snap.kind === "error" ? " ev-error" : "");

  const topRow = document.createElement("div");
  topRow.className = "ev-top-row";

  const statusWrap = document.createElement("div");
  statusWrap.className = "ev-status-wrap";
  const dot = document.createElement("span");
  dot.className = "ev-dot ev-" + snap.kind;
  const head = document.createElement("span");
  head.className = "ev-status ev-" + snap.kind;
  head.textContent = snap.status;
  statusWrap.append(dot, head);
  if (snap.badge) {
    const b = document.createElement("span");
    b.className = "ev-badge";
    b.textContent = snap.badge;
    statusWrap.appendChild(b);
  }
  topRow.appendChild(statusWrap);

  if (snap.files.length) {
    const list = document.createElement("div");
    list.className = "ev-files";
    let diffDrawer = null;
    let activeRow = null;
    let activePath = null;

    const closeDrawer = () => {
      if (diffDrawer) { diffDrawer.remove(); diffDrawer = null; }
      if (activeRow) { activeRow.classList.remove("ev-file-active"); activeRow = null; }
      activePath = null;
    };

    for (const f of snap.files) {
      const hasDiff = Array.isArray(f.diff) && f.diff.length > 0;
      const displayPath = (window.CanTaskPlan?.stripWorkspacePrefix
        ? window.CanTaskPlan.stripWorkspacePrefix(f.path, S.cwd || "")
        : f.path) || f.path;
      const row = document.createElement("button");
      row.type = "button";
      row.className = "ev-file-row" + (hasDiff ? " ev-file-clickable" : "");
      row.title = hasDiff
        ? (S.lang === "ar" ? `${displayPath} — انقر لمعاينة التعديل` : `${displayPath} — click to preview diff`)
        : displayPath;
      const p = document.createElement("span");
      p.className = "ev-path";
      p.textContent = displayPath;
      const diff = document.createElement("span");
      diff.className = "t-diff";
      diff.dir = "ltr";
      diff.innerHTML = `<span class="t-add">+${f.added}</span><span class="t-rem"> -${f.removed}</span>`;
      row.append(p, diff);

      if (hasDiff) {
        row.addEventListener("click", () => {
          if (activePath === f.path) { closeDrawer(); return; }
          closeDrawer();
          activePath = f.path;
          activeRow = row;
          row.classList.add("ev-file-active");
          diffDrawer = document.createElement("div");
          diffDrawer.className = "ev-diff-drawer mono";
          diffDrawer.dir = "ltr";
          const headBar = document.createElement("div");
          headBar.className = "ev-diff-head";
          const titleSpan = document.createElement("span");
          titleSpan.textContent = displayPath;
          const closeBtn = document.createElement("button");
          closeBtn.type = "button";
          closeBtn.className = "ev-diff-close";
          closeBtn.textContent = "×";
          closeBtn.addEventListener("click", closeDrawer);
          headBar.append(titleSpan, closeBtn);
          const body = document.createElement("div");
          body.className = "ev-diff-body";
          const rowsToShow = f.diff.slice(0, 60);
          for (const d of rowsToShow) {
            const ln = document.createElement("div");
            ln.className = "ev-diff-line ev-diff-" + (d.k || "ctx");
            const prefix = d.k === "add" ? "+ " : d.k === "del" ? "- " : d.k === "sep" ? "  " : "  ";
            ln.textContent = prefix + String(d.t ?? "");
            body.appendChild(ln);
          }
          diffDrawer.append(headBar, body);
          el.appendChild(diffDrawer);
        });
      }
      list.appendChild(row);
    }
    topRow.appendChild(list);
  }
  el.appendChild(topRow);

  if (snap.stopReason) {
    const stopEl = document.createElement("div");
    stopEl.className = "ev-stop-reason";
    stopEl.style.cssText = "font-size:12px;color:var(--warn,#f59e0b);margin:6px 0 2px;line-height:1.4;";
    stopEl.textContent = window.CanTimeline ? window.CanTimeline.maskSecrets(snap.stopReason) : snap.stopReason;
    el.appendChild(stopEl);
  }

  if (snap.cause) {
    const cause = document.createElement("div");
    cause.className = "ev-cause mono";
    cause.dir = "ltr";
    cause.textContent = window.CanTimeline ? window.CanTimeline.maskSecrets(snap.cause) : snap.cause;
    el.appendChild(cause);
  }

  // Show Retry ONLY on real failures or incomplete/stopped outcomes — never on calm completed turns
  const needsRetry =
    snap.kind === "failed" ||
    snap.kind === "error" ||
    Boolean(snap.outcome && snap.outcome !== "completed");
  if (needsRetry) {
    const retryRow = document.createElement("div");
    retryRow.className = "ev-retry-row";
    const btn = document.createElement("button");
    btn.className = "btn btn-sm ev-retry";
    btn.textContent = S.lang === "ar" ? "إعادة المحاولة من آخر نقطة" : "Retry from where it stopped";
    const retryPrompt =
      snap.outcome === "verification-stalled" || snap.outcome === "environment-stalled"
        ? "Continue from where you stopped. Do NOT repeat previously failed commands or conflicting package installs — first re-run the failing verification to check current disk state, identify the exact root cause, and apply one targeted fix."
        : "continue";
    btn.addEventListener("click", () => { void send(retryPrompt); });
    retryRow.appendChild(btn);
    el.appendChild(retryRow);
  }
  chat.appendChild(el);
  scrollBottom();
}

function handleEvent(ev) {
  // EVIDENCE CARD (بند ب): every SSE event feeds the tracker; the card
  // renders at done. Tool events only — model text is never evidence.
  if (evidenceTracker) evidenceTracker.feed(ev);
  switch (ev.type) {
    case "start": {
      evidenceTracker = new EvidenceTracker(S.cwd || S.workspace || ""); // fresh evidence per turn
      browserAutoOpenedThisTurn = false;       // allow auto-opening Browser tab once per turn
      break;
    }
    case "round-start": {
      // A new round started → any prior-round tool calls have already settled,
      // and any buffered text from the previous round was mid-turn commentary.
      if (window.CanTimeline) {
        const prevDeck = window.CanTimeline.getActive();
        if (prevDeck) {
          if (typeof prevDeck.settleStaleRunning === "function") prevDeck.settleStaleRunning();
          if (pendingFinalReply && pendingFinalReply.text) prevDeck.noteMilestoneNarrative(pendingFinalReply.text);
        }
        pendingFinalReply = null;
      }
      heldStreamInDeck = null;
      assistantPending = "";
      startThinking(ev.id); // a NEW thought block, in its place (TL placement)
      break;
    }
    case "thinking-delta": {
      if (window.CanTimeline) {
        window.CanTimeline.ensureDeck(chat, { live: true }).appendThoughtDelta(ev.text);
        break;
      }
      // LIVE thought streaming: the reasoning text flows into the open
      // 🧠 card as the model produces it — no more silent minutes
      if (!thinkEl) startThinking(ev.id);
      if (thinkEl) {
        const body = thinkEl.querySelector(".th-body");
        if (body) {
          thinkEl.classList.remove("collapsed");
          body.classList.remove("hidden");
          thinkEl.classList.add("streaming");
          // VIDEO-SPEC: the live text SLIDES BACK-AND-FORTH inside the row
          // (the video's effect) — an inner span carries the text so its
          // overflow can be measured and CSS can oscillate between both ends.
          let slide = body.querySelector(".th-slide");
          if (!slide) {
            body.textContent = "";
            slide = document.createElement("span");
            slide.className = "th-slide";
            body.appendChild(slide);
          }
          slide.textContent = ((slide.textContent || "") + ev.text).slice(-4000);
          const over = slide.scrollWidth - body.clientWidth;
          if (over > 12) {
            slide.classList.add("osc");
            slide.style.setProperty("--slide", "-" + over + "px");
            slide.style.setProperty("--osc-dur", Math.max(4, Math.min(12, over / 30)).toFixed(1) + "s");
          } else {
            slide.classList.remove("osc");
          }
        }
        const timeEl = thinkEl.querySelector(".think-time");
        if (timeEl) timeEl.textContent = Math.round((Date.now() - thinkStart) / 1000) + "s";
      }
      break;
    }
    case "tool-stream-diff": {
      if (thinkEl || (window.CanTimeline && window.CanTimeline.isThinking())) stopThinking();
      if (window.CanTimeline) {
        window.CanTimeline.maybeRotatePhase(chat, ev.name);
        const deck = window.CanTimeline.ensureDeck(chat, { live: true });
        if (typeof deck.updateStreamingEdit === "function") deck.updateStreamingEdit(ev);
      }
      break;
    }
    case "assistant-delta": {
      if (thinkEl || (window.CanTimeline && window.CanTimeline.isThinking())) stopThinking(); // first narration token = thinking over
      assistantPending += ev.text;
      const raw = sanitizeAssistant(assistantPending);
      if (!raw.trim() && !assistantBuf) break;

      // DETERMINISTIC ZERO-LEAK BUFFER:
      // The server emits assistant-delta AND assistant-round BEFORE tool-start.
      // Painting deltas outside the cards mid-turn causes pre-tool text to
      // appear with a blinking cursor and then vanish when tool-start arrives.
      // Instead, ALL live deltas stay sealed in the active Phase Deck header
      // until `done` confirms the text is truly the final user-facing reply.
      if (window.CanTimeline) {
        const trimmed = raw.trim();
        const isDiag = isInternalDiagnosticText(trimmed);
        const deck = window.CanTimeline.ensureDeck(chat, { live: true });
        if (trimmed) {
          let preview;
          if (isDiag) {
            preview = S.lang === "ar" ? "جاري تحليل السبب وتعديل الخطة…" : "Analyzing & adjusting plan…";
          } else {
            const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            const lastLine = lines[lines.length - 1] || trimmed;
            preview = lastLine.replace(/^(?:→|->|▸)\s*/, "");
          }
          deck.setLiveStatus(preview);
        }
        heldStreamInDeck = { id: ev.id || assistantStreamId || null, raw: trimmed, diag: isDiag };
        break;
      }
      // TL: continue the OPEN text block only — after a tool/thought (or a
      // fresh stream) the next delta opens a NEW block at the flow end;
      // displayed text is never re-opened, never relocated.
      const last = tlLast();
      if (!assistantBuf || !last || last.el !== assistantBuf) {
        assistantBuf = null;
        tlKillStaleCursors(); // a new block opens → the previous cursor retires
        ensureAssistantStream(ev.id);
        assistantBuf.dataset.raw = assistantPending;
        // render immediately on birth — never a cursor-only first frame
        assistantBuf.innerHTML = mdRender(raw) + "<span class='cursor'></span>";
        assistantBuf.dataset.everRendered = "1";
        window.__lastMdRender = performance.now();
        scrollBottom();
        break;
      }
      assistantBuf.dataset.raw = assistantPending;
      if (raw.trim()) assistantBuf.dataset.everRendered = "1";
      // live re-render, throttled (~6-7 fps) to keep long answers smooth
      const now = performance.now();
      if (raw.trim() && (!window.__lastMdRender || now - window.__lastMdRender > 150)) {
        window.__lastMdRender = now;
        assistantBuf.innerHTML = mdRender(raw) + "<span class='cursor'></span>";
        scrollBottom();
      }
      break;
    }
    case "tool-start": {
      if (thinkEl || (window.CanTimeline && window.CanTimeline.isThinking())) stopThinking(); // a tool fired = thinking over
      tlKillStaleCursors(); // an element is about to be added after the text
      if (window.CanTimeline) {
        const deck = window.CanTimeline.getActive();
        const noteText = (pendingFinalReply && pendingFinalReply.text) || (heldStreamInDeck && heldStreamInDeck.raw) || "";
        if (deck) {
          deck.clearLiveStatus();
          if (noteText) {
            if (isInternalDiagnosticText(noteText)) deck.recordDiagnostic(noteText);
            else deck.noteMilestoneNarrative(noteText);
          }
        }
        lastFlushedNarr = { id: (pendingFinalReply && pendingFinalReply.id) || (heldStreamInDeck && heldStreamInDeck.id) || null, el: null, absorbed: true };
        pendingFinalReply = null;
        heldStreamInDeck = null;
        assistantPending = "";
        if (assistantBuf) { assistantBuf.remove(); assistantBuf = null; }
      } else {
        flushAssistant(true); // streamed text so far = progress narration
      }
      toolMeta.set(ev.id, { name: ev.name, args: ev.args || {} });
      addToolChip(ev.id, ev.name, ev.args || {});
      // live activity trail: every executed step lands in the panel (the
      // "what is it doing right now" feed), newest on top
      {
        const target =
          typeof ev.args?.path === "string" ? ev.args.path :
          typeof ev.args?.command === "string" ? ev.args.command :
          typeof ev.args?.pattern === "string" ? ev.args.pattern : "";
        addActivity("info", "▶ " + ev.name + (target ? " — " + String(target).split("\n")[0].slice(0, 90) : ""));
      }
      // live files panel: the file appears the MOMENT its write/edit starts
      if ((ev.name === "write" || ev.name === "edit") && typeof ev.args?.path === "string")
        touchLiveFile(ev.args.path, ev.name === "write");
      // auto-open Browser panel ONCE per turn when the agent starts browsing
      // so the user sees live navigation/clicks without hijacking manual tab switches later
      if (typeof ev.name === "string" && ev.name.startsWith("browser_") && !browserAutoOpenedThisTurn) {
        browserAutoOpenedThisTurn = true;
        setRightPanelCollapsed(false, { persist: true });
        startBrowserStream._retried = false;
        if (S.panelTab !== "browser") openPtab("browser");
        else if (!browserStreamEs) startBrowserStream();
      }
      break;
    }
    case "tool-status": {
      const row = toolChips.get(ev.id);
      if (row && document.body.contains(row)) {
        const target = row.querySelector(".t-inline-target");
        if (target && !target.textContent) target.textContent = ev.msg;
      }
      break;
    }
    case "tool-done": {
      if (window.CanTimeline) {
        const deck = window.CanTimeline.getActive();
        if (deck) deck.finishTool(ev.id, ev.meta);
      }
      const row = toolChips.get(ev.id);
      if (row && document.body.contains(row)) {
        // UX 2.1 — every row is individual (no grouped multi-id rows anymore)
        const mark = row.querySelector(".t-mark");
        const bashFailed = ev.meta && typeof ev.meta.outputPreview === "string" &&
          (/exit code:\s*(?:-[1-9]\d*|[1-9]\d*)\b/i.test(ev.meta.outputPreview) || /\(FAILED\)/i.test(ev.meta.outputPreview));
        if (mark && !mark.classList.contains("bad")) {
          if (bashFailed) {
            mark.textContent = "✕";
            mark.classList.add("bad");
          } else {
            mark.textContent = "✓";
            mark.classList.add("ok");
          }
        }
        const tgt = row.querySelector(".tl-target");
        if (tgt && tgt.title && !row.classList.contains("tl-term")) tgt.textContent = short(tgt.title, 105);
        // upgrade the diff view with the server-computed unified diff
        const meta = ev.meta;
        const detail = row.querySelector(".t-detail:not(.g-detail)");
        if (meta && Array.isArray(meta.diff) && detail) {
          const pathHint = row.dataset.path || "";
          row.replaceChild(buildDiffDetail(null, {}, meta, pathHint), detail);
          const diffEl = row.querySelector(".t-diff");
          if (diffEl) {
            diffEl.innerHTML = `<span class="t-add">+${meta.add ?? 0}</span><span class="t-rem"> −${meta.del ?? 0}</span>`;
          }
          if (row.classList.contains("open")) scrollBottom();
        }
        // Auto-collapse the live code card after a brief moment so it doesn't
        // stay open during a long subsequent thinking round
        if (row.dataset.autoOpen === "1") {
          setTimeout(() => {
            if (row.dataset.autoOpen === "1") {
              delete row.dataset.autoOpen;
              row.classList.remove("open");
            }
          }, 2200);
        }
        // UX 2.1 — terminal rows: fill the expandable output box with the
        // REAL command output (meta.outputPreview from the agent)
        if (meta && typeof meta.outputPreview === "string" && row.classList.contains("tl-term")) {
          const out = row.querySelector(".t-out");
          if (out && !out.dataset.filled) {
            out.dataset.filled = "1";
            // VIDEO-SPEC: `$ full command` (wrapped, clamped if huge) with a
            // "Show full command ⌄" toggle, REAL output below in dim mono
            const fullCmd = row.querySelector(".tl-target")?.title || "";
            const isLong = fullCmd.length > 200;
            out.innerHTML =
              `<div class="t-out-cmd mono${isLong ? " clamped" : ""}" dir="ltr">$ ${esc(fullCmd)}</div>` +
              (isLong ? `<button class="t-out-more">${esc(I18N[S.lang].showFullCmd)}</button>` : "") +
              `<pre class="mono" dir="ltr">${esc(meta.outputPreview)}</pre>`;
            const more = out.querySelector(".t-out-more");
            if (more) more.onclick = (e) => {
              e.stopPropagation();
              out.querySelector(".t-out-cmd")?.classList.remove("clamped");
              more.remove();
            };
          }
        }
      }
      const doneMeta = toolMeta.get(ev.id);
      if (doneMeta && (doneMeta.name === "write" || doneMeta.name === "edit" || doneMeta.name === "bash" || doneMeta.name === "pyrun")) {
        scheduleTreeRefresh(350);
      }
      if (doneMeta && typeof doneMeta.name === "string" && doneMeta.name.startsWith("browser_") && S.panelTab === "browser" && !browserStreamEs) {
        startBrowserStream._retried = false;
        startBrowserStream();
      }
      toolMeta.delete(ev.id);
      break;
    }
    case "tool-error": {
      if (window.CanTimeline) {
        const deck = window.CanTimeline.getActive();
        if (deck) deck.errorTool(ev.id, ev.error);
      }
      const row = toolChips.get(ev.id);
      if (row && document.body.contains(row)) {
        const mark = row.querySelector(".t-mark");
        if (mark) { mark.textContent = "✕"; mark.classList.add("bad"); }
        // FAILED pill (dotted underline, spec) — inserted before the chevron
        if (!row.querySelector(".tl-fail")) {
          const pill = document.createElement("span");
          pill.className = "tl-fail";
          pill.textContent = I18N[S.lang].failed;
          const chev = row.querySelector(".tl-chev") || row.querySelector(".t-mark");
          if (chev) row.insertBefore(pill, chev); else row.appendChild(pill);
        }
        const errLine = document.createElement("div");
        errLine.className = "t-errline";
        errLine.textContent = ev.error;
        row.after(errLine);
        scrollBottom();
      } else {
        flushAssistant(true);
      }
      addActivity("err", ev.error);
      break;
    }
    case "assistant-round": {
      // thinking over for this round — freeze the counter, attach the
      // reasoning body behind the chevron (in place, same card, same slot)
      stopThinking(ev.thinking);
      if (window.CanTimeline) {
        const clean = sanitizeAssistant(ev.text || "").trim();
        const deck = window.CanTimeline.getActive();
        if (deck) deck.clearLiveStatus();
        heldStreamInDeck = null;
        assistantPending = "";
        if (assistantBuf) { assistantBuf.remove(); assistantBuf = null; }
        if (clean) {
          if (isInternalDiagnosticText(clean)) {
            window.CanTimeline.ensureDeck(chat, { live: true }).recordDiagnostic(clean);
            pendingFinalReply = null;
          } else if (isStepAnnouncementText(clean) || /^(?:→|->|▸)/.test(clean)) {
            window.CanTimeline.ensureDeck(chat, { live: true }).noteMilestoneNarrative(clean);
            pendingFinalReply = null;
          } else {
            // Buffer cleanly: if tool-start or round-start follows, this gets
            // absorbed without ever polluting the screen; if `done` follows,
            // it renders ONCE cleanly as the final answer!
            pendingFinalReply = { id: ev.id || null, text: clean };
          }
        }
        break;
      }
      // the agent's CLEAN round text (protocol noise stripped server-side) —
      // an IN-PLACE update of this round's last text block. TL law: nothing
      // moves, nothing is removed — the old A0 merge and dedup deletions
      // are gone; every already-displayed element stays exactly where it is.
      if (assistantBuf) {
        const clean = sanitizeAssistant(ev.text || "").trim();
        assistantBuf.dataset.raw = ev.text || "";
        if (clean) {
          assistantBuf.dataset.everRendered = "1";
          // R-A COMPLETION (live RCA 11/11, 3js session): a step
          // announcement (→ / جاري… / Running… / Creating…) renders COMPACT
          // like every other narration line and is re-expanded to full
          // prose at "done" if the turn ends on it — same element, same slot.
          const isStepAnnouncement = isStepAnnouncementText(clean);
          if (isStepAnnouncement) {
            styleAsNarration(assistantBuf, clean, clean);
            lastNarrBubble = { el: assistantBuf };
          } else {
            assistantBuf.innerHTML = mdRender(clean);
            enhanceCodeBlocks(assistantBuf);
            wrapFilePills(assistantBuf);
            assistantBuf.dataset.rendered = "1";
            lastAssistantEl = assistantBuf;
            lastAssistantText = clean;
          }
        } else if (!assistantBuf.dataset.everRendered) {
          // nothing usable streamed AND nothing was ever displayed → the
          // bubble was a pure placeholder; dropping it violates nothing
          assistantBuf.remove();
        }
        // else: keep the streamed content exactly as displayed (append-only)
        assistantBuf = null;
      } else {
        // DUPLICATE-BIRTH SHIELD first (live RCA 2026-11-12): when tool-start
        // already flushed this round's stream as a "→ narration" line, the
        // round text IS on screen — update that block in place (same element,
        // same slot, append-only law intact) instead of lazy-birthing a twin
        // AFTER the tool card. Only a round that never streamed any visible
        // block reaches the true lazy-birth below.
        const clean = sanitizeAssistant(ev.text || "").trim();
        const flushed = lastFlushedNarr;
        if (flushed && flushed.absorbed && flushed.id && ev.id && flushed.id === ev.id) {
          const deck = window.CanTimeline ? window.CanTimeline.getActive() : null;
          if (deck && clean) deck.noteMilestoneNarrative(clean);
        } else if (
          flushed && flushed.id && ev.id && flushed.id === ev.id &&
          flushed.el && document.body.contains(flushed.el)
        ) {
          const el = flushed.el;
          if (clean && el.dataset.raw !== ev.text) {
            el.dataset.raw = ev.text || "";
            // same rendering contract as the live assistantBuf update above
            if (isStepAnnouncementText(clean)) {
              styleAsNarration(el, clean, clean);
              lastNarrBubble = { el };
            } else {
              el.innerHTML = mdRender(clean);
              enhanceCodeBlocks(el);
              wrapFilePills(el);
              el.dataset.rendered = "1";
              lastAssistantEl = el;
              lastAssistantText = clean;
            }
            el.dataset.everRendered = "1";
          }
        } else if (clean) {
          // LAZY-BIRTH guard (defensive): the round's deltas never showed any
          // visible text (pure protocol noise → no bubble was ever created),
          // yet the server's clean round text is real — create the block now
          // so a whole round's narration can never be lost.
          ensureAssistantStream(ev.id);
          assistantBuf.dataset.raw = ev.text || "";
          assistantBuf.innerHTML = mdRender(clean);
          enhanceCodeBlocks(assistantBuf);
          wrapFilePills(assistantBuf);
          assistantBuf.dataset.rendered = "1";
          assistantBuf.dataset.everRendered = "1";
          lastAssistantEl = assistantBuf;
          lastAssistantText = clean;
          assistantBuf = null;
        }
      }
      assistantPending = ""; // the round closed — pending raw starts fresh
      break;
    }
    case "assistant-message": {
      // non-stream fallback path (full text, no deltas)
      const raw = sanitizeAssistant(ev.text || "").trim();
      if (raw) addAssistant(mdRender(raw), raw);
      break;
    }
    case "approval-request": {
      S.pendingApprovalId = ev.id;
      $("approval-kind").textContent = ev.kind;
      $("approval-summary").textContent = ev.summary;
      // workflow scripts are long — the summary scrolls in its own pane
      $("approval-summary").classList.toggle("wf-script", ev.kind === "workflow");
      // ROADMAP 1.6 — diff PREVIEW: show what WILL change before deciding
      const diffEl = $("approval-diff");
      if (ev.preview && Array.isArray(ev.preview.rows)) {
        const lines = ev.preview.rows.map((r) => {
          if (r.k === "sep") return "  … " + r.t;
          const sign = r.k === "add" ? "+" : r.k === "del" ? "-" : " ";
          return sign + " " + r.t;
        });
        const head = `${ev.preview.created ? "new file" : "changes"}: +${ev.preview.add} −${ev.preview.del}`;
        diffEl.textContent = head + "\n" + lines.join("\n");
        diffEl.classList.remove("hidden");
      } else {
        diffEl.textContent = "";
        diffEl.classList.add("hidden");
      }
      $("approval").classList.remove("hidden");
      addActivity("warn", "🔒 approval requested — " + (ev.summary || "").split("\n")[0].slice(0, 120));
      scrollBottom();
      break;
    }
    case "warn": {
      // system plumbing (nudges/locks/redirects) → the ACTIVITY LOG, never a
      // chat bubble: the conversation stays pure content
      addActivity("warn", ev.msg);
      break;
    }
    case "fatal": {
      flushAssistant();
      lastNarrBubble = null; // R-B: fresh narration chain next turn
      addActivity("err", "⛔ fatal — " + ev.error);
      const isArabic = S.lang === "ar";
      const title = isArabic ? "خطأ في الاتصال بمزود الخدمة" : "Provider API Error";
      const errBox = `<div style="background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.35);border-radius:10px;padding:12px 16px;color:#fca5a5;font-size:13px;line-height:1.6;margin:8px 0;">
        <div style="font-weight:600;display:flex;align-items:center;gap:6px;margin-bottom:6px;color:#ef4444;">
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><circle cx="8" cy="8" r="7"/><line x1="8" y1="4" x2="8" y2="9"/><circle cx="8" cy="12" r="0.8" fill="currentColor"/></svg>
          <span>${esc(title)}</span>
        </div>
        <div class="mono" dir="ltr" style="font-size:12px;opacity:0.95;white-space:pre-wrap;word-break:break-word;">${esc(String(ev.error || ""))}</div>
      </div>`;
      addAssistant(errBox);
      break;
    }
    case "steer": {
      // a queued note was injected as the next real turn — promote its bubble
      promotePendingBubble(ev.id, ev.text || "");
      break;
    }
    case "usage": {
      // ROADMAP 0.3: session-cumulative token telemetry (resets on New chat)
      const fmt = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + "k" : String(n));
      addActivity("info", `⛁ tokens: ↑${fmt(ev.tokensIn)} ↓${fmt(ev.tokensOut)} — ${ev.requests} req, ${ev.retries} retries`);
      break;
    }
    case "wf": {
      // DYNAMIC WORKFLOWS (2026-11-05): live run cards — one card per run,
      // phases as chips, logs as a tail, artifacts as real cards (markdown /
      // table / metrics / board / chart), the hole and the result in place.
      handleWorkflowEvent(ev);
      break;
    }
    case "task-plan": {
      renderTopRightTaskPlan(ev.state || null, { autoOpen: true });
      break;
    }
    case "done": {
      stopThinking(); // freeze any live counter
      hideSpinner();
      tlKillStaleCursors(); // turn end — no block keeps a live cursor
      if (!window.CanTimeline) flushAssistant();
      // R-A completion: if the turn ENDED on a tool-less recovery round, its
      // compact announcement line IS the final answer — expand it back to
      // full prose so the report is never folded inside a one-line bubble.
      {
        const lastEl = lastNarrBubble && lastNarrBubble.el && document.body.contains(lastNarrBubble.el) ? lastNarrBubble.el : null;
        if (lastEl && lastEl.dataset.narrFull) {
          const kids = [...chat.children];
          const after = kids.slice(kids.indexOf(lastEl) + 1);
          const toolAfter = after.some((k) => k.classList && (k.classList.contains("tool-group") || k.classList.contains("ct-deck")));
          if (!toolAfter) {
            lastEl.className = "msg assistant md tl-text";
            applyProseDirection(lastEl, lastEl.dataset.narrFull);
            lastEl.innerHTML = mdRender(lastEl.dataset.narrFull);
            enhanceCodeBlocks(lastEl);
            wrapFilePills(lastEl);
            lastAssistantEl = lastEl;
            lastAssistantText = lastEl.dataset.narrFull;
          }
        }
      }
      lastNarrBubble = null; // R-B: a new turn starts a fresh narration chain
      collapsePastWork();
      closeWorkGroup(); // UX 2.0: freeze + collapse the work summary
      if (window.CanTimeline) {
        // Drop empty zero-tool/zero-reasoning decks (e.g. pure short chat turns)
        const activeD = window.CanTimeline.getActive();
        if (activeD && !activeD.hasToolCards() && (!activeD.thoughtCard || !activeD.thoughtCard.entries.length)) {
          activeD.stopClock();
          activeD.el.remove();
          window.CanTimeline.sealActive({ forceCollapse: false });
        } else {
          window.CanTimeline.sealActive();
        }
        // Render the confirmed final user-facing answer ONCE cleanly outside the cards
        const finalCandidate = (!ev.stopped && pendingFinalReply && pendingFinalReply.text)
          ? pendingFinalReply.text
          : (!ev.stopped && heldStreamInDeck && heldStreamInDeck.raw && !heldStreamInDeck.diag && !isInternalDiagnosticText(heldStreamInDeck.raw) && !isStepAnnouncementText(heldStreamInDeck.raw) ? heldStreamInDeck.raw : "");
        pendingFinalReply = null;
        heldStreamInDeck = null;
        assistantPending = "";
        if (finalCandidate) {
          addAssistant(mdRender(finalCandidate), finalCandidate);
        }
      }
      $("approval").classList.add("hidden");
      if ($("approval-diff")) $("approval-diff").classList.add("hidden");
      // Honest turn-end (live 18:45: the model died on an empty response
      // mid-edit and the screen still said ✔ completed — a lie).
      // SYSTEM FEED IS ENGLISH-ONLY (user spec): concise telemetry strings,
      // independent of the UI display language.
      if (ev.stopped) addDim("⏹ stopped");
      else if (ev.outcome === "empty-response") {
        addActivity("warn", "⚠ turn ended: empty response (degenerate model round) — task NOT complete. The round was auto-retried twice before giving up.");
        // COLLAPSE RECOVERY (item 3): an explicit, one-click way back — the
        // retry re-anchors the turn with "continue" (the resume protocol
        // re-anchors task state; no work is lost).
        const act = actListEl();
        if (act) {
          const card = document.createElement("div");
          card.className = "act-retry-row";
          card.style.cssText = "display:flex;gap:8px;align-items:center;margin:4px 0;";
          const msg = document.createElement("span");
          msg.textContent = "الرد انهار بعد إعادة المحاولة مرتين — أعد المحاولة؟";
          const btn = document.createElement("button");
          btn.className = "btn btn-secondary";
          btn.textContent = "↻ Retry";
          btn.addEventListener("click", () => { void send("continue"); });
          card.append(msg, btn);
          act.prepend(card);
        }
      }
      else if (ev.outcome === "protocol-collapsed") addActivity("warn", "⚠ turn ended: tool-call protocol collapsed");
      else if (ev.outcome === "verification-stalled") addActivity("warn", "⚠ turn ended: repeated failures without passing verification — stopped to prevent further loop waste");
      else if (ev.outcome === "unverified") addActivity("warn", "⚠ turn ended: final reply without verification");
      else if (ev.outcome === "max-iterations") addActivity("warn", "⚠ turn ended: iteration budget exhausted — task NOT confirmed complete (write \"continue\" to resume)");
      else if (ev.outcome === "fatal") addActivity("warn", "⚠ turn crashed: model round failed — task NOT complete");
      else if (ev.outcome === "environment-stalled") addActivity("warn", "⚠ turn ended: shell environment stalled — commands hung repeatedly (system/antivirus issue), task NOT complete");
      else addActivity("info", "✔ task completed");
      // EVIDENCE CARD (بند ب): render the tool-events-only evidence — per-file
      // +N −M (server-computed meta) + the verification line + stale/badge.
      // The final model text arms the badge ONLY (never evidence).
      if (evidenceTracker) {
        evidenceTracker.finalTextNote(lastAssistantText || "");
        evidenceTracker.feed({ type: "done", outcome: ev.stopped ? "stopped" : ev.outcome, mode: ev.mode || S.mode });
        try { appendEvidenceCard(evidenceTracker.snapshot()); } catch { /* card is best-effort */ }
        evidenceTracker = null;
      }
      // TASK PLAN AUTO-COLLAPSE ON COMPLETION: once a Build-mode task finishes
      // cleanly, keep the green completed state visible briefly (~1.8s) and then
      // fold it away (restoring the Right Sidebar if Task Plan had auto-hidden it).
      if (
        tpPopoverOpen &&
        !ev.stopped &&
        ev.outcome === "completed" &&
        ev.mode !== "plan" &&
        S.mode !== "plan"
      ) {
        scheduleTaskPlanAutoCollapse(1800);
      }
      // PLAN-TO-BUILD HANDOFF BAR: when a turn finishes cleanly in Plan mode,
      // offer a quiet one-click Approve & Build or Revise Plan bar below the reply.
      if (
        (ev.mode === "plan" || S.mode === "plan") &&
        !ev.stopped &&
        ev.outcome === "completed" &&
        lastAssistantEl &&
        document.body.contains(lastAssistantEl) &&
        (lastAssistantText || "").trim().length >= 60
      ) {
        appendPlanHandoffBar(lastAssistantEl);
      }
      // MEMORY CAP (final-audit 4 P3): chip bookkeeping is per-turn — entries
      // past the newest 300 can no longer receive updates, prune them so a
      // long-lived conversation does not grow the maps unboundedly.
      for (const m of [toolChips, toolMeta]) {
        while (m.size > 300) {
          const oldest = m.keys().next().value;
          if (oldest === undefined) break;
          m.delete(oldest);
        }
      }
      // any leftover pending notes whose turn never came (stop/fatal): free them
      document.querySelectorAll(".pending-card").forEach((el) => el.remove());
      prunePendingDock();
      void refreshFiles(); // authoritative reconcile when the turn settles
      void refreshTree({ force: true }); // refresh workspace file tree + open code viewer on turn end / stop
      void refreshSessions(); // the auto-save just finalized — list & highlight now
      break;
    }
    case "reflection-triggered": {
      addActivity("info", S.lang === "ar" ? "↻ تم تفعيل وقفة مراجعة تشخيصية للوكيل" : "↻ structured reflection checkpoint triggered");
      break;
    }
    case "final": {
      // Server emits `final` right before `done` (empty text by design because
      // the renderer accumulates streamed assistant text); handled explicitly
      // per src/server/sse-contract.ts so no unhandled-SSE noise is logged.
      break;
    }
    case "error": {
      // IN-BAND ERROR (deep dive 2026-11-15): the switch had no error case —
      // an error event was silently swallowed until stream end. Surface it
      // (addActivity renders via textContent — no escaping needed here).
      addActivity("err", "⚠ " + String(ev.error || ev.message || "stream error"));
      break;
    }
    default: {
      // unknown future event type — log for debugging instead of vanishing
      // (never toast: a chatty server must not spam the user)
      console.debug("[canagent] unhandled SSE event type: " + ev?.type);
      break;
    }
  }
}

async function answerApproval(ok) {
  if (!S.pendingApprovalId) return;
  await baseFetch("/api/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: S.pendingApprovalId, ok }),
  });
  $("approval").classList.add("hidden");
  S.pendingApprovalId = null;
  if (!ok) addDim("— denied —");
}

/* SEND ENABLEMENT (user spec 12/11): greyed out when the box is empty AND
 * there are no attachments; while the agent runs the button is Stop —
 * always enabled so a runaway turn can be killed. */
function updateSendEnabled() {
  const btn = $("btn-send");
  if (!btn) return;
  const hasText = !!($("input").value || "").trim();
  btn.disabled = !S.busy && !hasText && !S.attachments.length;
}

function setBusy(b) {
  S.busy = b;
  setFilesPolling(b); // live reconcile while the agent works
  // streaming scroll: kill smooth-scroll while events pour in (they fight)
  $("chat").classList.toggle("agent-streaming", b);
  // UNIFIED ACTION BUTTON: ➤ send (idle) ⇄ ■ stop (running) — the SHAPE
  // changes (user spec): a CSS-drawn white square while running, SAME size
  // and accent colors as Send
  const btn = $("btn-send");
  btn.classList.toggle("stop", b);
  btn.innerHTML = b ? '<span class="stop-square"></span>' : (I18N[S.lang].send || "➤");
  btn.title = b ? "Stop" : "";
  document.body.classList.toggle("agent-busy", b);
  // BUSY PLACEHOLDER (user spec): idle = "Ask CanAgent to build something…",
  // running = "Keep typing to queue follow-up changes"
  const input = $("input");
  if (input) {
    input.placeholder = b
      ? (I18N[S.lang].busyPlaceholder || I18N[S.lang].inputPlaceholder)
      : (S.mode === "plan" ? I18N[S.lang].planPlaceholder : I18N[S.lang].inputPlaceholder);
  }
  updateSendEnabled();
  if (b) showSpinner(); else hideSpinner();
  // a finished turn may have committed a new shadow-git batch → re-arm Undo & sync tree
  if (!b) {
    void syncUndoState();
    void refreshTree({ force: true });
  }
}

/* ─── render helpers ───────────────────────────────────────── */

/** Strip protocol noise: complete & unterminated tool blocks, tool-result
 *  echoes, bare JSON tool-call echoes, and stray <pre> tags. */
function sanitizeAssistant(md) {
  let s = String(md);
  // 1) complete <mtool>…</mtool> blocks — tolerant to tag spelling/spacing
  s = s.replace(/<\s*mtool\b[^>]*>[\s\S]*?<\s*\/\s*mtool\s*>/gi, "");
  // 2) unterminated block (still streaming, or the model forgot to close it)
  s = s.replace(/<\s*mtool\b[^>]*>[\s\S]*$/i, "");
  // 2b) IN-FLIGHT tag/token prefix (live RCA: with the server dying mid-tag
  // the artifact `<m` stayed on screen — tags AND special tokens stream
  // char-by-char, so every intermediate prefix `<`/`<m`/`<mto`/`<|`/`<|im_e`
  // predates the recognizable word and slips past rules 1-3 until it
  // completes). Strip a dangling partial tag/token at the very END of the
  // text: an open `<` + a short tag/token run is never prose. The tail stays
  // in the raw buffer — when it completes, the full-token rules above strip
  // it; the display just never paints the partial frame.
  s = s.replace(/<\s*mtool\b[^>]*$/i, "");            // full word, no `>` yet
  s = s.replace(/<\|[^|]{0,60}(?:\|>|[|>])?$/i, "");  // special token (`<|`, `<|im_e`, `<|tool_call>`…)
  s = s.replace(/<\/?[a-zA-Z_]{0,9}$/, "");           // partial word (`<m`, `<tool_ca`…)
  // 3) leftover tags of any shape (incl. self-closing <mtool/>)
  s = s.replace(/<\s*\/?\s*mtool[^>]*>/gi, "");
  // 4) tool-result echoes with or without tags
  s = s.replace(/<\s*mresult\b[^>]*>[\s\S]*?<\s*\/\s*mresult\s*>/gi, "");
  s = s.replace(/<\s*mresult\b[^>]*>[\s\S]*$/i, "");
  s = s.replace(/<\s*\/?\s*mresult[^>]*>/gi, "");
  // 5) bare JSON tool-call echoes like {"name":"write","args":{ … }}
  s = stripBareToolJsonEcho(s);
  // 6) stray literal <pre> tags (never legit markdown)
  s = s.replace(/<\/?pre[^>]*>/gi, "");
  // 7) orphan tool-JSON line fragments a botched call can leave behind
  //    (e.g. `  name":"write","args":{"content":"from ...` without its braces)
  s = s.split("\n").filter((line) => {
    const t = line.trim();
    if (!t) return true;
    if (/^name\\?"\s*:/.test(t) || /^\\?"name\\?"\s*:/.test(t)) return false;
    if (/\\?"args\\?"\s*:/.test(t)) return false;
    return true;
  }).join("\n");
  // 8) harmony (gpt-oss) leaks — mirrors the agent's stripHarmony:
  //    literal <|...|> control tokens, and Kobold's marker-LESS decoded form
  //    ("commentaryWe need…" / "assistantcommentary to=functions.write…")
  //    which is channel narration + an apply_patch tool dump, never a reply.
  if (looksLikeHarmonyLeakLoose(s)) return "";
  s = s.replace(/<\|[^|>\n]{1,40}\|>/g, "");
  // Kobold decodes the final channel marker-less: the reply can arrive glued
  // to the channel word ("finalتم إنشاء…") — strip that head
  s = s.replace(/^(?:assistant)?final(?=[A-Za-z\u0600-\u06FF])/, "");
  // standalone channel-word leftovers ("assistant" as a whole line — what
  // remains of `<mtool>…</mtool>assistant <mtool>…</mtool>` after block strip)
  s = s.replace(/(?:^|\n)\s*(?:assistant\s*)+(?=\n|$)/gi, "\n");
  // harmony channel glue INSIDE the reply: "assistant" glued directly to an
  // Arabic letter is a decoded channel boundary, never prose (live 29/10:
  // "…tests/test_auth.pyassistantعذرًا على الإرباك…") — and English content
  // starts ("assistant[PLAN] state:…") come from the same boundary
  s = s.replace(/assistant(?=[\u0600-\u06FF\[])/g, "");
  // 9) Strip internal [TASK STATE] anchor leak from assistant reply bubbles
  s = s.replace(/\[TASK STATE\][\s\S]*$/i, "").trim();
  // 10) degenerate repetition (sampler loop, live 29/10: a 6.4KB essay that
  //     repeated ONE sentence ~30× rendered as a giant bubble): a line ≥25
  //     chars repeated ≥3× is a loop, not content — keep the first occurrence
  {
    const lines = s.split("\n");
    const counts = new Map();
    for (const l of lines) {
      const k = l.trim();
      if (k.length >= 25) counts.set(k, (counts.get(k) || 0) + 1);
    }
    const looped = new Set([...counts.entries()].filter(([, n]) => n >= 3).map(([k]) => k));
    if (looped.size) {
      const seen = new Set();
      let dropped = 0;
      const out = lines.filter((l) => {
        const k = l.trim();
        if (k.length >= 25 && looped.has(k)) {
          if (seen.has(k)) { dropped++; return false; }
          seen.add(k);
        }
        return true;
      });
      s = out.join("\n").replace(/\n{3,}/g, "\n\n") + `\n\n⋯ حُذف تكرار حلقي من مولّد الموديل (${dropped} سطر مكرر)`;
    }
  }
  return s;
}

function looksLikeHarmonyLeakLoose(s) {
  if (!s) return false;
  if (/(^|[^a-zA-Z])(analysis|commentary)\s*\(?\s*to\s*=\s*(functions|store|python|browser|container)\./.test(s)) return true;
  if (/assistant(analysis|commentary)\b/.test(s)) return true;   // glued control-token names
  if (/^(analysis|commentary)[A-Z*_`\n]/.test(s)) return true;   // channel name glued to message
  return false;
}

/** Mirror of the agent's normalizeBadEscapes: drop backslashes whose follower
 *  is not a legal JSON escape char (the "\ +space" mangle seen in session 23-25). */
function normalizeBadEscapesLoose(s) {
  const out = [];
  let inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (esc) {
      esc = false;
      if (ch === '"' || ch === "\\" || ch === "/" || ch === "b" || ch === "f" || ch === "n" || ch === "r" || ch === "t") out.push("\\", ch);
      else if (ch === "u" && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 1, i + 5))) { out.push("\\u", s.slice(i + 1, i + 5)); i += 4; }
      else out.push(ch);
      continue;
    }
    if (inStr) {
      if (ch === "\\") { esc = true; continue; }
      out.push(ch);
      if (ch === '"') inStr = false;
      continue;
    }
    out.push(ch);
    if (ch === '"') inStr = true;
  }
  return out.join("");
}

/** Mirror of the agent's salvageTrailingArgs: a body that is VALID up to the
 *  root close and then has stray keys after it ("Unexpected non-whitespace
 *  character after JSON at position N") — parse the prefix, scrape the
 *  recognizable pairs out of the trailing garbage, merge into args. */
function salvageTrailingLoose(s) {
  let pos = -1;
  try { JSON.parse(s); return null; } catch (e) {
    const m = /Unexpected non-whitespace character after JSON at position (\d+)/.exec(String((e && e.message) || ""));
    if (!m) return null;
    pos = Number(m[1]);
  }
  if (pos < 1) return null;
  let cut = s.slice(0, pos).replace(/,\s*$/, "");
  let o;
  try { o = JSON.parse(cut); } catch { return null; }
  const rest = s.slice(pos);
  if (o && o.args || o && typeof o.name === "string" && o.name) {
    o.args = o.args || {};
    for (const k of Object.keys(o)) {
      if (k !== "name" && k !== "args" && o.args[k] === undefined) o.args[k] = o[k]; // stray top-level keys → args (agent's finalizeCall mirror)
    }
    for (const m2 of rest.matchAll(/"(path|oldString|newString|content|command)"\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
      if (o.args[m2[1]] === undefined)
        o.args[m2[1]] = m2[2].replace(/\\u([0-9a-fA-F]{4})|\\(.)/g, (_x, h, c) =>
          h ? String.fromCharCode(parseInt(h, 16)) : c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : c);
    }
  }
  return o;
}

/** Tolerant parse of a SAVED <mtool> block body → { name, args }.
 *  The block was already executed server-side, so a light repair suffices. */
function parseToolBlockLoose(body) {
  const s = String(body).trim();
  for (const c of [
    s,
    s.replace(/,\s*([}\]])/g, "$1"),
    normalizeBadEscapesLoose(s),
    normalizeBadEscapesLoose(s).replace(/,\s*([}\]])/g, "$1"),
  ]) {
    try {
      const o = JSON.parse(c);
      if (o && typeof o.name === "string" && o.name) return { name: o.name.trim(), args: o.args || {} };
    } catch { /* next candidate */ }
  }
  const salv = salvageTrailingLoose(s);
  if (salv && typeof salv.name === "string" && salv.name)
    return { name: salv.name.trim(), args: salv.args || {} };
  return null;
}

/** Rebuild a restored conversation (boot restore / session switching) with the
 *  SAME look as live work: narration lines + collapsible OpenCode tool cards,
 *  ✓/✕ status, file chips with +X −Y, shell commands shortened, diffs clickable.
 *  Everything is reconstructed from the saved raw messages: the k-th
 *  <mtool> block of an assistant message pairs with the k-th following
 *  <mresult> user message. */
/** Reconstruct { add, del, addedLines, removedLines, diff } from persisted
 *  write/edit tool args + result text so reloaded sessions keep Evidence Card
 *  file chips and Timeline +N -M badges/diffs without changing session schemas. */
function reconstructRestoredEditMeta(name, args, resultContent) {
  const a = args || {};
  if (name === "write") {
    let lines = null;
    if (typeof a.content === "string") {
      lines = a.content.length ? a.content.replace(/\r\n/g, "\n").split("\n") : [];
      if (lines.length && lines[lines.length - 1] === "") lines.pop();
    }
    let added = lines ? lines.length : 0;
    if (!added) {
      const m = /\(now\s+(\d+)\s+lines?\)/i.exec(String(resultContent || ""));
      if (m) added = Number(m[1]) || 0;
    }
    const diff = lines ? lines.slice(0, 60).map((t) => ({ k: "add", t })) : null;
    return { add: added, del: 0, addedLines: added, removedLines: 0, ...(diff ? { diff } : {}) };
  }
  if (name === "edit") {
    const oldArr = typeof a.oldString === "string" ? a.oldString.replace(/\r\n/g, "\n").split("\n") : [];
    const newArr = typeof a.newString === "string" ? a.newString.replace(/\r\n/g, "\n").split("\n") : [];
    let pre = 0;
    while (pre < oldArr.length && pre < newArr.length && oldArr[pre] === newArr[pre]) pre++;
    let suf = 0;
    while (
      suf < oldArr.length - pre &&
      suf < newArr.length - pre &&
      oldArr[oldArr.length - 1 - suf] === newArr[newArr.length - 1 - suf]
    ) suf++;
    const delLines = oldArr.slice(pre, oldArr.length - suf);
    const addLines = newArr.slice(pre, newArr.length - suf);
    const diff = [];
    if (pre > 0) diff.push({ k: "ctx", t: oldArr[pre - 1] });
    for (const t of delLines.slice(0, 28)) diff.push({ k: "del", t });
    for (const t of addLines.slice(0, 28)) diff.push({ k: "add", t });
    if (suf > 0) diff.push({ k: "ctx", t: oldArr[oldArr.length - suf] });
    const add = addLines.length;
    const del = delLines.length;
    return { add, del, addedLines: add, removedLines: del, ...(diff.length ? { diff } : {}) };
  }
  return {};
}

let restRenderGen = 0;

function renderRestored(messages, sessionName) {
  const myGen = ++restRenderGen;
  chat.innerHTML = "";
  tlReset(); // TL: fresh timeline state — same store the live path uses
  toolGroup = null;
  // EMPTY RESTORE → the welcome belongs back (live 07/11: a boot-time
  // history fetch returned [] and renderRestored wiped the welcome center,
  // leaving an empty chat with no welcome at all).
  if (!messages.length) { showWelcome(); return; }
  let seq = 0;
  let restEvSeq = 0;
  let lastRestoredAssistantEl = null;
  let lastRestoredAssistantText = "";
  const pending = []; // tool cards still waiting for their tool result
  // EVIDENCE CARD RESTORE (final-audit 4 P2): rebuild the turn-end evidence
  // card from stored tool calls + stored results, including reconstructed +N -M
  // / diff previews for write/edit and verification runs for bash + run_tests.
  const restTracker = typeof EvidenceTracker === "function" ? new EvidenceTracker(S.cwd || S.workspace || "") : null;
  let restToolSeen = 0;
  const restInfo = new Map(); // chip id → {name, args}
  const finishChip = (id, state, content) => {
    const info = restInfo.get(id);
    const isEditTool = info && (info.name === "write" || info.name === "edit");
    const editOk = isEditTool && state !== "fail" && state !== "held" && state !== true;
    const restEditMeta = editOk ? reconstructRestoredEditMeta(info.name, info.args, content) : null;
    if (window.CanTimeline) {
      const deck = window.CanTimeline.getActive();
      if (deck) deck.finishTool(id, restEditMeta, state, content);
    }
    const row = toolChips.get(id);
    if (!row && !window.CanTimeline) return;
    if (row) {
      const mark = row.querySelector(".t-mark");
      if (mark) {
        if (state === "held") {
          mark.textContent = "⏸"; mark.classList.add("held");
          mark.title = "لم يُنفَّذ — أُجِّل بقانون الدفعات الصغيرة (حد اثنين للجولة)";
        } else if (state === "fail") {
          mark.textContent = "✕"; mark.classList.add("bad");
        } else if (state === "unknown") {
          mark.textContent = "؟"; mark.classList.add("unk");
          mark.title = "لا توجد نتيجة محفوظة — التشغيل انقطع أثناء التنفيذ";
        } else if (!mark.classList.contains("bad")) {
          mark.textContent = "✓"; mark.classList.add("ok");
        }
      }
      const tgt = row.querySelector(".t-inline-target");
      if (tgt && tgt.title) tgt.textContent = short(tgt.title, 105); // shell → short like live
    }
    // feed the restored evidence tracker — tool events only, same law as live
    if (restTracker && state !== "held" && state !== true) {
      restInfo.delete(id);
      if (isEditTool && state !== "fail") {
        restTracker.feed({ type: "tool-start", id, name: info.name, args: info.args });
        restTracker.feed({ type: "tool-done", id, seq: ++restEvSeq, meta: restEditMeta || {} });
        restToolSeen++;
      } else if (info && (info.name === "bash" || info.name === "run_tests")) {
        restTracker.feed({ type: "tool-start", id, name: info.name, args: info.args });
        restTracker.feed({ type: "tool-done", id, seq: ++restEvSeq, meta: { outputPreview: String(content ?? "") } });
        restToolSeen++;
      }
    } else {
      restInfo.delete(id);
    }
  };
  // Honest result classification (live 29/10: 21 batching-law-held calls and
  // one interrupted write all rendered as ✓ in the restored view — the screen
  // lied about what actually ran). Held/blocked/errored ≠ success.
  const resultState = (content) => {
    if (content.indexOf("[batching law]") !== -1) return "held";
    if (/(^|\n)\s*ERROR:/.test(content) || /exit code: [1-9]/.test(content) || content.indexOf("TOOL BLOCKED") !== -1) return "fail";
    return "ok";
  };
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "user") {
      if (m.content.indexOf("<mresult") === 0) {
        const tool = (m.content.match(/tool="([^"]+)"/) || [])[1] || "";
        if (!pending.length || tool === "protocol") continue; // protocol feedback → no card
        const p = pending.shift();
        finishChip(p.id, resultState(m.content), m.content);
        continue;
      }
      // system-injected nudges ([action required], [verification required]…)
      // never rendered as user bubbles — live they are history plumbing only
      if (m.content.startsWith("[")) continue;
      addUser(m.content);
      continue;
    }
    // tool-role result (native protocol, e.g. gpt-oss sessions) → pairs with
    // the card created from the assistant message's toolCalls, same as mresult
    if (m.role === "tool") {
      if (!pending.length) continue;
      const p = pending.shift();
      finishChip(p.id, resultState(m.content), m.content);
      continue;
    }
    // assistant message → thinking card + narration + tool cards
    // UX 1.0 fix: persisted `thinking` rebuilds the think card (collapsed) so
    // a restored session shows the full timeline, not just Q&A.
    // TL UNIFICATION: the SAME builders and the SAME placement rule as the
    // live path (buildThoughtCard / styleAsNarration / tlHost) — restored
    // history renders the identical shapes in the identical order.
    if (m.thinking) {
      if (window.CanTimeline) {
        window.CanTimeline.ensureDeck(chat, { live: false }).finishThought(m.thinking);
      } else {
        const card = buildThoughtCard({
          preview: short(m.thinking.replace(/\s+/g, " ").trim(), 115),
          body: m.thinking,
        });
        tlHost("thought").appendChild(card);
        tlRegister("thought", null, card);
      }
    }
    let raw = m.content || "";
    const blocks = [];
    raw = raw.replace(/<\s*mtool\b[^>]*>([\s\S]*?)<\s*\/\s*mtool\s*>/gi, (_s, body) => {
      blocks.push(body);
      return "";
    });
    const narr = sanitizeAssistant(raw).trim();
    let partSeen = new Map(); // per-message duplicate-body counter (anti-churn mirror)
    if (narr) {
      // Same look as live: narration before an upcoming tool call renders as a
      // compact dim line; a tool-free message after the work renders as a
      // full assistant bubble (the "final answer").
      let j = i + 1;
      const isResultMsg = (x) =>
        (x.role === "user" && x.content.indexOf("<mresult") === 0) || x.role === "tool";
      while (j < messages.length && isResultMsg(messages[j])) j++;
      const nextHasCards =
        (j < messages.length && messages[j].role !== "user" &&
          /<\s*mtool\b[^>]*>[\s\S]*?<\s*\/\s*mtool\s*>/i.test(messages[j].content || "")) ||
        Array.isArray(m.toolCalls) && m.toolCalls.length > 0 ||
        // TL live parity: text that streamed BEFORE this message's own tool
        // (text protocol stores the <mtool> inside the same content) was
        // flushed as a compact narration line live — restore it the same way
        blocks.length > 0;
      if (nextHasCards) {
        if (window.CanTimeline) {
          const existingDeck = window.CanTimeline.getActive();
          if (isInternalDiagnosticText(narr)) {
            window.CanTimeline.ensureDeck(chat, { live: false }).recordDiagnostic(narr);
          } else if (existingDeck) {
            // Mid-turn commentary stays strictly inside the TurnDeck (Zero-Leak!)
            existingDeck.noteMilestoneNarrative(narr);
          } else {
            // Clean brief opening narrative before the turn's card deck
            const el = document.createElement("div");
            el.className = "msg narration";
            el.textContent = short(narr.replace(/\s+/g, " ").trim(), 160);
            chat.appendChild(el);
            tlRegister("text", null, el);
          }
        } else {
          const el = document.createElement("div");
          tlHost("text").appendChild(el);
          tlRegister("text", null, el);
          styleAsNarration(el, narr, null);
        }
      } else if (window.CanTimeline && isInternalDiagnosticText(narr)) {
        window.CanTimeline.ensureDeck(chat, { live: false }).recordDiagnostic(narr);
      } else {
        if (window.CanTimeline) window.CanTimeline.sealActive({ forceCollapse: S.timelineAutoCollapse });
        addAssistant(mdRender(narr), narr);
        lastRestoredAssistantEl = lastAssistantEl;
        lastRestoredAssistantText = narr;
      }
    }
    for (const body of blocks) {
      // Mirror the live anti-churn guard: identical calls past the 2nd were
      // BLOCKED (never executed, no result stored) — no chip for them, and
      // their absence keeps the block↔result pairing aligned.
      const sig = body.replace(/\s+/g, "");
      const seenN = partSeen.get(sig) ?? 0;
      if (seenN >= 2) continue;
      partSeen.set(sig, seenN + 1);
      const call = parseToolBlockLoose(body);
      if (!call) continue;
      const id = `re${++seq}`;
      addToolChip(id, call.name, call.args || {}, { restored: true });
      restInfo.set(id, { name: call.name, args: call.args || {} });
      pending.push({ id });
    }
    // NATIVE tool calls stored on the assistant message (harmony sessions)
    for (const tc of Array.isArray(m.toolCalls) ? m.toolCalls : []) {
      if (!tc || !tc.name) continue;
      const id = `re${++seq}`;
      addToolChip(id, tc.name, tc.args || {}, { restored: true });
      restInfo.set(id, { name: tc.name, args: tc.args || {} });
      pending.push({ id });
    }
  }
  while (pending.length) finishChip(pending.shift().id, true); // trailing calls without stored results
  collapsePastWork();
  // UX 2.0 — freeze the restored work summary + pull the honest turn-end
  // duration/outcome from telemetry (turn-end rows carry the session name).
  closeWorkGroup();
  if (window.CanTimeline) window.CanTimeline.sealActive({ forceCollapse: S.timelineAutoCollapse });
  void (async () => {
    let outcome = "completed";
    let stopped = false;
    try {
      if (sessionName) {
        const r = await baseFetch("/api/telemetry/list");
        const { turns } = await r.json();
        const t = (turns || []).filter((x) => x.session === sessionName).pop();
        if (t) {
          stopped = Boolean(t.stopped);
          outcome = t.stopped ? "unverified" : (t.outcome ?? "completed");
          const g = document.querySelector("#chat .tool-group:last-of-type");
          if (g) {
            const el = g.querySelector(".tg-time");
            if (el && t.wallMs) el.textContent = Math.round(t.wallMs / 1000) + "s";
          }
          // the honest outcome line, restored 1:1 with the live view
          if (t.stopped) addDim("⏹ stopped");
          else if (t.outcome && t.outcome !== "completed") addActivity("warn", "⚠ turn ended: " + t.outcome + " — task NOT complete");
          else addActivity("info", "✔ task completed");
        }
      }
    } catch { /* telemetry optional */ }
    if (myGen !== restRenderGen) return;
    // EVIDENCE CARD RESTORE: same card the live done path renders, rebuilt
    // from the stored tool events (+ telemetry outcome when available).
    if (restTracker && restToolSeen > 0) {
      restTracker.finalTextNote(lastRestoredAssistantText || "");
      restTracker.feed({ type: "done", outcome, mode: S.mode });
      try { appendEvidenceCard(restTracker.snapshot()); } catch { /* card is best-effort */ }
    }
    // PLAN-TO-BUILD HANDOFF BAR RESTORE: keep Approve & Build / Revise Plan
    // accessible when reloading a finished Plan-mode session.
    if (
      S.mode === "plan" &&
      !stopped &&
      outcome === "completed" &&
      lastRestoredAssistantEl &&
      document.body.contains(lastRestoredAssistantEl) &&
      lastRestoredAssistantText.trim().length >= 60
    ) {
      appendPlanHandoffBar(lastRestoredAssistantEl);
    }
  })();
}

/** Brace-aware removal of a duplicate tool-call JSON the model echoed back. */function stripBareToolJsonEcho(text) {
  const re = /\{\\?"name\\?"\s*:\s*\\?"(read|write|edit|bash|glob|grep|list|walk)\\?"\s*,\s*\\?"args\\?"\s*:/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    let depth = 0, i = start, inStr = false, esc = false, closed = false;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (esc) { esc = false; continue; }
      if (ch === "\\") { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === "{") depth++;
      else if (ch === "}") { depth--; if (depth === 0) { i++; closed = true; break; } }
    }
    if (!closed) i = text.length; // truncated echo → drop to the end
    text = text.slice(0, start) + text.slice(i);
    re.lastIndex = 0;
  }
  return text;
}

/** Smart autoscroll — only follows output while the user is near the bottom. */
let autoScroll = true;
function nearBottom() {
  return chat.scrollHeight - chat.scrollTop - chat.clientHeight < 140;
}
chat.addEventListener("scroll", () => { autoScroll = nearBottom(); });

function esc(s) { const d = document.createElement("div"); d.textContent = s ?? ""; return d.innerHTML; }
function escAttr(s) { return esc(s).replace(/"/g, "&quot;"); }
function short(s, n) { return s.length > n ? s.slice(0, n - 1) + "…" : s; }

function isRtlProse(text) {
  const stripped = String(text ?? "")
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/https?:\/\/\S+/g, " ");
  const ar = (stripped.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/g) || []).length;
  if (ar === 0) return false;
  const lat = (stripped.match(/[A-Za-z]/g) || []).length;
  return lat === 0 || (ar >= 6 && ar >= lat * 0.45);
}

function applyProseDirection(el, rawText) {
  if (!el) return;
  const rtl = isRtlProse(rawText);
  el.classList.toggle("md-rtl", rtl);
  if (rtl) el.setAttribute("dir", "rtl");
  else el.removeAttribute("dir");
}

function mdRender(md) {
  let out = esc(md);
  // FENCE BALANCE (live 07/11: a maxTokens-cut message died mid ```python
  // fence; the open fence re-binds the rest of the transcript's prose into
  // the code block and text visually spills outside its card). An odd fence
  // count always gets a closing fence appended BEFORE any regex runs.
  if ((out.match(/```/g) || []).length % 2 === 1) out += "\n```";
  // Protect fenced code blocks from inline markdown/heading/hr regexes so `# comments`
  // or `**kwargs` inside code blocks stay untouched verbatim.
  const codeBlocks = [];
  out = out.replace(/```(\w*)\n([\s\S]*?)(```|$)/g, (_m, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code class="lang-${lang}">${code.replace(/\n$/, "")}</code></pre>`);
    return `\u0000CB${idx}\u0000`;
  });
  out = out.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/^\s*(?:---+|___+|\*\*\*+)\s*$/gm, '<hr class="md-hr">');
  out = out.replace(/^###\s+(.+)$/gm, '<h4 class="md-h4">$1</h4>');
  out = out.replace(/^##\s+(.+)$/gm, '<h3 class="md-h3">$1</h3>');
  out = out.replace(/^#\s+(.+)$/gm, '<h2 class="md-h2">$1</h2>');
  out = out.replace(/^#{4,6}\s+(.+)$/gm, '<h4 class="md-h4">$1</h4>');
  out = out.replace(/^(\s*)[-*]\s+/gm, "$1• ");
  // GFM TABLES — line-walk that TOLERATES the blank lines LLMs put between
  // rows (live: gold-price tables arrived split by empty lines and rendered
  // as raw |---| text). Rendered as a real <table> for the user.
  {
    const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
    const lines = out.split("\n");
    const parts = [];
    let tbl = null;
    for (const line of lines) {
      if (isRow(line)) {
        (tbl ??= { rows: [] }).rows.push(line.trim());
      } else if (tbl && line.trim() === "") {
        continue; // blank line inside a table candidate — keep collecting
      } else {
        if (tbl) { parts.push(renderMdTable(tbl.rows)); tbl = null; }
        parts.push(line);
      }
    }
    if (tbl) parts.push(renderMdTable(tbl.rows));
    out = parts.join("\n");
  }
  out = out.replace(/\n/g, "<br>");
  out = out.replace(/\u0000CB(\d+)\u0000/g, (_m, i) => codeBlocks[Number(i)] || "");
  out = out.replace(/(?:<br>)*(<\/?(?:pre|table|hr|h[2-4])\b[^>]*>)(?:<br>)*/g, "$1");
  return out;
}

/** Build a real <table> from collected |row| lines. Needs a header
 *  separator (|---|) to count as a table — otherwise the raw text passes
 *  through untouched (chat text with literal pipes stays safe). */
function safeCellHtml(c) {
  // Defensive XSS guard: mdRender escapes before calling renderMdTable, but if
  // renderMdTable is ever called with raw unescaped text, strip/escape raw tags
  // while preserving inline <code>/<strong>/<em>/<del>/<a> emitted by mdRender.
  return String(c ?? "").replace(/<(?!\/?(?:code|strong|em|del|a)\b)[^>]*>/gi, (m) =>
    m.replace(/</g, "&lt;").replace(/>/g, "&gt;"),
  );
}

function renderMdTable(rows) {
  const cells = (r) => r.replace(/^\|/, "").replace(/\|\s*$/, "").split("|").map((c) => safeCellHtml(c.trim()));
  const sepIdx = rows.findIndex((r) => /^\|[\s:|-]+\|?\s*$/.test(r) && r.includes("-"));
  if (sepIdx < 1) return rows.join("\n");
  const header = cells(rows[sepIdx - 1]);
  if (!header.length || header.length < 2) return rows.join("\n");
  const th = "<tr>" + header.map((c) => `<th>${c}</th>`).join("") + "</tr>";
  const trs = rows
    .filter((_, i) => i !== sepIdx && i !== sepIdx - 1)
    .map((r) => {
      const cs = cells(r);
      return "<tr>" + header.map((_, i) => `<td>${cs[i] ?? ""}</td>`).join("") + "</tr>";
    })
    .join("");
  const tblDir = isRtlProse(rows.join("\n")) ? ' dir="rtl"' : "";
  return `<table class="md-table"${tblDir}><thead>${th}</thead><tbody>${trs}</tbody></table>`;
}

/** Wrap bare filename mentions (app.js, src/nn.py) in gray capsules —
 *  commentary reads like documentation. DOM walk: text nodes only, so code
 *  blocks and existing pills are never touched. */
const FILENAME_TOKEN_RE = /([\w.-]+\.(?:js|mjs|ts|tsx|jsx|py|json|css|scss|html|htm|md|txt|yml|yaml|xml|csv|sql|go|rs|java|c|cpp|h|cs|php|rb|sh|bat|cmd|env|ini|toml|log))\b/g;

function wrapFilePills(root) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest("pre,code,.file-pill,.tl-row,.think-card") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const targets = [];
  while (walker.nextNode()) {
    if (FILENAME_TOKEN_RE.test(walker.currentNode.textContent)) targets.push(walker.currentNode);
    FILENAME_TOKEN_RE.lastIndex = 0;
  }
  for (const node of targets) {
    const frag = document.createDocumentFragment();
    let last = 0;
    const text = node.textContent;
    for (const m of text.matchAll(new RegExp(FILENAME_TOKEN_RE.source, "g"))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const pill = document.createElement("span");
      pill.className = "file-pill";
      pill.dir = "ltr";
      pill.textContent = m[1];
      frag.appendChild(pill);
      last = m.index + m[0].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.replaceWith(frag);
  }
}

/* ── final-response dedup state (see assistant-round handler) ── */
let lastAssistantEl = null;
let lastAssistantText = "";

function addUser(text) {
  closeWorkGroup(); // UX 2.0: a new user turn closes the previous work summary
  pendingFinalReply = null;
  heldStreamInDeck = null;
  assistantPending = "";
  if (window.CanTimeline) {
    window.CanTimeline.sealActive({ forceCollapse: S.timelineAutoCollapse });
    window.CanTimeline.resetTurnPhase();
  }
  stopThinking();        // no stale thinking card across turns
  lastThinkCard = null;  // and no cross-turn card reuse
  lastAssistantEl = null; lastAssistantText = ""; // dedup scope resets per task
  const raw = String(text ?? "");
  const lineCount = raw.split(/\r?\n/).length;
  const isLong = lineCount > 5 || raw.length > 320;
  const el = document.createElement("div");
  if (!isLong) {
    el.className = "msg user";
    el.textContent = raw;
  } else {
    el.className = "msg user user-collapsible collapsed";
    const body = document.createElement("div");
    body.className = "user-body";
    body.dir = "auto";
    body.textContent = raw;
    const fade = document.createElement("div");
    fade.className = "user-fade";
    body.appendChild(fade);

    const foot = document.createElement("div");
    foot.className = "user-foot";

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "user-toggle-btn";
    const toggleLbl = document.createElement("span");
    const chevWrap = document.createElement("span");
    chevWrap.className = "u-chev";
    chevWrap.style.display = "inline-flex";
    chevWrap.innerHTML = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 6.5 8 10l3.5-3.5"/></svg>';
    toggleBtn.append(toggleLbl, chevWrap);

    const syncToggleText = () => {
      const collapsed = el.classList.contains("collapsed");
      const ar = S.lang === "ar";
      toggleLbl.textContent = collapsed
        ? (ar ? `عرض الرسالة كاملة · ${lineCount} سطر` : `Show full prompt · ${lineCount} lines`)
        : (ar ? "طي الرسالة" : "Show less");
      toggleBtn.setAttribute("aria-expanded", collapsed ? "false" : "true");
    };
    syncToggleText();
    toggleBtn.addEventListener("click", () => {
      el.classList.toggle("collapsed");
      syncToggleText();
    });

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "user-copy-btn";
    const copyIco = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="8.5" height="8.5" rx="1.5"/><path d="M3.5 11H3A1.2 1.2 0 0 1 1.8 9.8V3A1.2 1.2 0 0 1 3 1.8h6.8A1.2 1.2 0 0 1 11 3v.5"/></svg>';
    const setCopyIdle = () => {
      copyBtn.classList.remove("ok");
      copyBtn.innerHTML = copyIco + `<span>${S.lang === "ar" ? "نسخ" : "Copy"}</span>`;
    };
    setCopyIdle();
    copyBtn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(raw); } catch { /* ignore */ }
      copyBtn.classList.add("ok");
      copyBtn.innerHTML = copyIco + `<span>${S.lang === "ar" ? "تم النسخ ✓" : "Copied ✓"}</span>`;
      setTimeout(setCopyIdle, 1200);
    });

    foot.append(toggleBtn, copyBtn);
    el.append(body, foot);
  }
  chat.appendChild(el);
  tlRegister("text", null, el); // TL: the user bubble is a timeline item too
  scrollBottom();
}
function addAssistant(html, cleanText) {
  closeWorkGroup(); // UX 2.0 + TL: a text bubble seals the work group above it
  // dedup: identical final text updates the existing bubble in place
  if (cleanText && cleanText === lastAssistantText && lastAssistantEl && document.body.contains(lastAssistantEl)) {
    applyProseDirection(lastAssistantEl, cleanText);
    lastAssistantEl.innerHTML = html;
    enhanceCodeBlocks(lastAssistantEl);
    wrapFilePills(lastAssistantEl);
    scrollBottom();
    return lastAssistantEl;
  }
  const el = document.createElement("div");
  el.className = "msg assistant md tl-text";
  el.innerHTML = html;
  applyProseDirection(el, cleanText || el.textContent || "");
  enhanceCodeBlocks(el);
  wrapFilePills(el);
  chat.appendChild(el);
  tlRegister("text", null, el);
  scrollBottom();
  if (cleanText) { lastAssistantEl = el; lastAssistantText = cleanText; }
  return el;
}
function addDim(msg) {
  closeWorkGroup(); // UX 2.0: dims are root-level turn markers
  const el = document.createElement("div");
  el.className = "msg dim";
  el.textContent = msg;
  chat.appendChild(el);
  tlRegister("text", null, el);
  scrollBottom();
}
/* ─── Live panel: activity log + live files ──────────────────── */

// function declarations (NOT const arrows): init() runs before this block in
// source order and calls clearActivity() synchronously — TDZ would kill it
function actListEl() { return $("activity-list"); }
function fileListEl() { return $("files-list"); }

function fmtClock(d) {
  const p = (n) => String(n).padStart(2, "0");
  return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}

/** Activity log entry (newest on top, capped). kind: "warn" | "err" | "info".
 *  REPEAT-MERGE: a flood of identical system warnings (verification nudges,
 *  advisory redirects during a stuck loop) collapses into ONE line with a
 *  ×N counter instead of burying the feed.
 *  CARD UI: every entry renders as a collapsed card (time + tool icon +
 *  one-line summary); a click expands the FULL message. Tool messages
 *  ("▶ bash — …") get a dedicated tool glyph; already-glyphed system notes
 *  (⚠/⛔/…) keep their own glyph and render no second icon. */
const ACT_TOOL_ICONS = {
  bash: "❯", pyrun: "❯", run_tests: "✓", edit: "✎", write: "✎",
  read: "≡", list: "≡", glob: "≡", grep: "≡", walk: "≡",
  plan: "🗂", explore: "🔎", skill: "📚", webfetch: "🌐", remember: "⛁", workflow: "▦",
};

function actIcon(kind, msg) {
  const m = /^▶\s*([a-z_]+)/i.exec(msg);
  if (m) return ACT_TOOL_ICONS[m[1].toLowerCase()] || "▶";
  // already-glyphed system messages keep their own leading glyph — no second icon
  if (/^[^\w\s]/.test(msg)) return "";
  return kind === "warn" ? "⚠" : kind === "err" ? "⛔" : "•";
}

/** Shared card builder (addActivity + restore). count>1 renders the ×N bump. */
function buildActCard(kind, msg, timeText, count) {
  const el = document.createElement("div");
  el.className = "act " + (kind || "info");
  el.dataset.kind = kind || "info";
  el.dataset.msg = msg;

  const head = document.createElement("div");
  head.className = "a-head";
  const t = document.createElement("span");
  t.className = "a-time mono";
  t.textContent = timeText || fmtClock(new Date());
  head.append(t);

  const ico = actIcon(kind, msg);
  if (ico) {
    const i = document.createElement("span");
    i.className = "a-ico";
    i.textContent = ico;
    head.append(i);
  }
  const sum = document.createElement("span");
  sum.className = "a-sum";
  // the tool glyph already names the tool — drop the redundant "▶ " prefix
  sum.textContent = msg.replace(/^▶\s*/, "");
  const bump = document.createElement("span");
  bump.className = "a-bump mono";
  if (count > 1) bump.textContent = " ×" + count;
  const chev = document.createElement("span");
  chev.className = "a-chev";
  chev.textContent = "▸";
  head.append(sum, bump, chev);

  const body = document.createElement("div");
  body.className = "a-body";
  body.textContent = msg;

  el.append(head, body);
  el.addEventListener("click", () => el.classList.toggle("open"));
  return el;
}

/* ── Activity persistence (localStorage): the last ACTIVITY_KEEP cards
      survive an app restart and are restored at boot (collapsed, newest on
      top, original clock times, ×N bumps intact). The Clear button wipes
      both the DOM and the store. try/catch everywhere: an unavailable store
      (quota / private mode) degrades gracefully to the ephemeral behavior. */
function loadActivityStore() {
  try {
    const arr = JSON.parse(localStorage.getItem(ACTIVITY_STORE_KEY) || "[]");
    return Array.isArray(arr) ? arr.slice(0, ACTIVITY_KEEP) : [];
  } catch { return []; }
}

function saveActivityStore() {
  try {
    const list = actListEl();
    if (!list) return;
    const items = [...list.querySelectorAll(".act")].slice(0, ACTIVITY_KEEP).map((el) => ({
      kind: el.dataset.kind || "info",
      msg: el.dataset.msg || "",
      time: el.querySelector(".a-time")?.textContent || "",
      count: parseInt((el.querySelector(".a-bump")?.textContent || "").replace(/[^\d]/g, ""), 10) || 1,
    }));
    localStorage.setItem(ACTIVITY_STORE_KEY, JSON.stringify(items));
  } catch { /* storage unavailable — stay ephemeral */ }
}

function restoreActivity() {
  const items = loadActivityStore();
  const list = actListEl();
  if (!list || !items.length) return;
  const empty = list.querySelector(".panel-empty");
  if (empty) empty.remove();
  for (const it of items) {
    if (!it || typeof it.msg !== "string") continue;
    list.append(buildActCard(it.kind, it.msg, it.time, it.count || 1));
  }
  while (list.children.length > ACTIVITY_KEEP) list.lastChild.remove();
  // continue the repeat-merge chain across restarts
  lastActEl = list.firstElementChild;
  const m = /×(\d+)/.exec(lastActEl?.querySelector(".a-bump")?.textContent || "");
  lastActCount = m ? Number(m[1]) : 1;
}

function addActivity(kind, msg) {
  const list = actListEl();
  if (!list) return;
  const empty = list.querySelector(".panel-empty");
  if (empty) empty.remove();
  // merge into the previous entry when kind+text are identical
  if (lastActEl && document.body.contains(lastActEl) && lastActEl.dataset.kind === kind && lastActEl.dataset.msg === msg) {
    lastActCount++;
    const bump = lastActEl.querySelector(".a-bump");
    if (bump) bump.textContent = " ×" + lastActCount;
    saveActivityStore();
    return;
  }
  const el = buildActCard(kind, msg, null, 1);
  list.prepend(el);
  while (list.children.length > 200) list.lastChild.remove();
  lastActEl = el;
  lastActCount = 1;
  saveActivityStore();
}

/* ── Live files: appear the moment a write/edit starts, reconciled by the
      authoritative /api/files snapshot (boot / done / while busy) ── */
const liveFiles = new Map(); // normalized path → row element
let filesTimer = null;

function normRel(p) {
  return String(p || "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function extChip(p) {
  const ext = (p.split(".").pop() || "").toLowerCase();
  const color = EXT_COLORS[ext] || "#64748b";
  return `<span class="t-ext" style="background:${color}">${esc(ext.slice(0, 4) || "file")}</span>`;
}

function makeFileRow(p, mtime) {
  const row = document.createElement("div");
  row.className = "f-row";
  row.title = p;
  const when = mtime ? new Date(mtime) : new Date();
  row.innerHTML =
    extChip(p) +
    `<span class="f-path mono" dir="ltr">${esc(p.split("/").pop())}</span>` +
    `<span class="f-dir mono" dir="ltr">${esc(p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "")}</span>` +
    `<span class="f-time mono">${fmtClock(when)}</span>`;
  row.addEventListener("click", () => {
    row.classList.add("bump");
    setTimeout(() => row.classList.remove("bump"), 600);
  });
  return row;
}

function updateFilesCount() {
  const el = $("files-count");
  if (el) el.textContent = liveFiles.size ? String(liveFiles.size) : "";
}

/** Live touch from a tool event — the row jumps to the top immediately. */
function touchLiveFile(p, created) {
  const key = normRel(p);
  if (!key || key.startsWith(".__canagent_pyrun") || key.endsWith(".run.log")) return;
  const list = fileListEl();
  if (!list) return;
  const empty = list.querySelector(".panel-empty");
  if (empty) empty.remove();
  let row = liveFiles.get(key);
  if (row && document.body.contains(row)) {
    row.querySelector(".f-time").textContent = fmtClock(new Date());
    list.prepend(row);
  } else {
    row = makeFileRow(key, Date.now());
    liveFiles.set(key, row);
    list.prepend(row);
    updateFilesCount();
  }
  row.classList.remove("bump");
  void row.offsetWidth; // restart the highlight animation
  row.classList.add("bump");
  row.dataset.last = created ? "new" : "edit";
}

/** Authoritative rebuild from the server snapshot. */
function renderFilesSnapshot(files) {
  const list = fileListEl();
  if (!list) return;
  liveFiles.clear();
  list.innerHTML = "";
  if (!files || !files.length) {
    list.innerHTML = `<div class="panel-empty">${esc(I18N[S.lang].filesEmpty)}</div>`;
    updateFilesCount();
    return;
  }
  for (const f of files) {
    if (f.dir) continue; // files only — dirs add noise
    const key = normRel(f.path);
    if (key.startsWith(".__canagent_pyrun") || key.endsWith(".run.log")) continue;
    const row = makeFileRow(key, f.mtime);
    liveFiles.set(key, row);
    list.appendChild(row);
  }
  if (!liveFiles.size) list.innerHTML = `<div class="panel-empty">${esc(I18N[S.lang].filesEmpty)}</div>`;
  updateFilesCount();
}

async function refreshFiles() {
  try {
    const r = await baseFetch("/api/files");
    const j = await r.json();
    renderFilesSnapshot(j.files || []);
  } catch { /* offline — keep the current view */ }
}

/** While the agent works, reconcile the panel every few seconds (covers
 *  files created by bash commands, pip installs, scaffolding…). */
function setFilesPolling(on) {
  if (filesTimer) { clearInterval(filesTimer); filesTimer = null; }
  if (on) filesTimer = setInterval(() => void refreshFiles(), 4000);
}

function clearActivity() {
  const list = actListEl();
  if (list) list.innerHTML = `<div class="panel-empty">${esc(I18N[S.lang].activityEmpty)}</div>`;
  // the Clear button means it: wipe the persisted feed too (manual clear is
  // NOT re-persisted by the next addActivity — the store stays empty until
  // new activity arrives)
  try { localStorage.removeItem(ACTIVITY_STORE_KEY); } catch { /* no store */ }
  lastActEl = null;
  lastActCount = 0;
}
/** SHARED narration look (live flush · round compaction · restored history —
 *  ONE builder so live and history render the identical shape): one compact
 *  dim line; the FULL text sits in a click-open .narr-body inside the same
 *  bubble (nothing truncated, nothing relocated). narrFull, when set, is
 *  remembered for the done-time in-place promotion to full prose. */
/** A step announcement (→ / جاري… / Running… / Creating…) renders COMPACT
 *  like every other narration line — shared by the live stream update and
 *  the flushed-block update (duplicate-birth shield). */
function isStepAnnouncementText(clean) {
  return (
    /^(?:→|->|▸|جاري|سأ(?:بدأ|نفذ|نش)|Running|Creating|Writing|Fixing|Checking|Launching|Verifying|Planning|Testing|Stopping|Building|Adding|Updating|Removing|Re-running|Diagnosing|Bypassing)\b/i.test(clean) ||
    clean.startsWith("→")
  );
}

/** Internal structured reflection / diagnostic blocks (REFLECTION / HYPOTHESIS /
 *  ROOT CAUSE / PLAN) belong strictly inside the sealed Reasoning card — never
 *  leaked outside into the user-facing chat stream, even across multiple lines. */
function isInternalDiagnosticText(clean) {
  const s = String(clean || "").trim();
  if (!s) return false;
  if (/^\*{0,2}REFLECTION\s*:/i.test(s)) return true;
  if (/(?:^|\n)\s*(?:\d+\.\s*)?\*{0,2}(?:HYPOTHESIS|ROOT CAUSE|PLAN)\s*:/i.test(s)) return true;
  if (/(?:^|\n)\s*→\s+(?:Fixing|Writing|Creating|Running|Re-running|Testing|Updating|Checking|Diagnosing)\b/i.test(s) && s.length < 1800) return true;
  return false;
}

function styleAsNarration(el, raw, narrFull) {
  el.className = "msg narration tg-narr has-more";
  if (narrFull) el.dataset.narrFull = narrFull; else delete el.dataset.narrFull;
  const oneLine = raw.replace(/\s+/g, " ").trim();
  const head = oneLine.length > 140 ? oneLine.slice(0, 137) + "…" : oneLine;
  el.innerHTML = esc(head);
  let body = el.querySelector(".narr-body");
  if (!body) {
    body = document.createElement("div");
    body.className = "narr-body";
    body.addEventListener("click", (e) => e.stopPropagation());
  }
  body.innerHTML = mdRender(raw);
  wrapFilePills(body);
  el.append(body);
  wrapFilePills(el);
  if (!el.__narrToggle) {
    el.__narrToggle = true;
    el.addEventListener("click", () => el.classList.toggle("open"));
  }
  return oneLine;
}

/** SHARED frozen thought card (history restore) — the same shape the live
 *  card freezes into (stopThinking), built directly for restored rows. */
function buildThoughtCard(opts) {
  const card = document.createElement("div");
  card.className = "think-card collapsed has-body";
  card.innerHTML =
    `<span class="think-icon"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M8 2l1.3 3.7L13 7l-3.7 1.3L8 12l-1.3-3.7L3 7l3.7-1.3z"/></svg></span>` +
    `<span class="think-label">${esc(I18N[S.lang].thought)}</span>` +
    (opts.seconds ? `<span class="think-time mono">${esc(opts.seconds)}</span>` : "") +
    (opts.preview ? `<span class="th-preview">${esc(opts.preview)}</span>` : "") +
    `<div class="th-body hidden"></div>`;
  const body = card.querySelector(".th-body");
  body.textContent = opts.body || "";
  card.onclick = () => { card.classList.toggle("open"); body.classList.toggle("hidden"); };
  return card;
}
/**
 * Finalize the streaming assistant element (TL: IN PLACE, always).
 * asNarration=true  → turn turned out to be narration before a tool call:
 *                     restyle to a compact dim line on the SAME element in
 *                     the SAME slot (full text preserved behind the toggle).
 * The buffer always lives at the flow end (tlHost("text") sealed the work
 * group when it opened), so no relocation is ever needed. An element that
 * displayed real content is never removed — only a never-rendered
 * placeholder may be dropped.
 */
function flushAssistant(asNarration) {
  if (!assistantBuf && heldStreamInDeck) {
    const held = heldStreamInDeck;
    heldStreamInDeck = null;
    const deck = window.CanTimeline ? window.CanTimeline.getActive() : null;
    if (deck) deck.clearLiveStatus();
    if (asNarration || held.diag || isInternalDiagnosticText(held.raw)) {
      if (deck && held.raw) {
        if (held.diag || isInternalDiagnosticText(held.raw)) deck.recordDiagnostic(held.raw);
        else deck.noteMilestoneNarrative(held.raw);
      }
      lastFlushedNarr = { id: held.id, el: null, absorbed: true };
    } else if (held.raw && !isStepAnnouncementText(held.raw) && !/^(?:→|->|▸)/.test(held.raw)) {
      addAssistant(mdRender(held.raw), held.raw);
    }
    assistantPending = "";
    return;
  }
  if (assistantBuf) {
    const raw = sanitizeAssistant(assistantBuf.dataset.raw || "").trim();
    if (raw) {
      if (asNarration) {
        const activeDeck = window.CanTimeline ? window.CanTimeline.getActive() : null;
        if (activeDeck) {
          // Zero-Leak containment: mid-turn chatter stays inside the TurnDeck
          activeDeck.noteMilestoneNarrative(raw);
          assistantBuf.remove();
          lastFlushedNarr = { id: assistantStreamId, el: null, absorbed: true };
        } else {
          styleAsNarration(assistantBuf, raw, null);
          lastNarrBubble = { el: assistantBuf };
          lastFlushedNarr = { id: assistantStreamId, el: assistantBuf };
        }
      } else {
        // final answer: full prose on the SAME element, same slot
        assistantBuf.innerHTML = mdRender(raw);
        enhanceCodeBlocks(assistantBuf);
        wrapFilePills(assistantBuf);
        lastAssistantEl = assistantBuf;
        lastAssistantText = raw;
      }
      assistantBuf.dataset.rendered = "1";
    } else if (!assistantBuf.dataset.everRendered) {
      assistantBuf.remove(); // pure placeholder (nothing ever displayed)
    }
    // else: keep exactly what was streamed/displayed (append-only law)
  }
  assistantBuf = null;
  assistantPending = ""; // the block closed — pending raw starts fresh
}
function hideWelcome() { const w = $("welcome"); if (w) w.remove(); }
function showWelcome() {
  const w = document.createElement("div");
  w.className = "welcome"; w.id = "welcome";
  const topTitle = $("top-session-title");
  if (topTitle) topTitle.textContent = I18N[S.lang].newSession;
  w.innerHTML = `
    <div class="welcome-icon" aria-hidden="true">
      <svg class="welcome-logo-svg" viewBox="0 0 32 32" width="46" height="46" fill="none">
        <path d="M22.5 8.5L15.5 5.2L7 10.2V21.8L15.5 26.8L22.5 23.5" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M14.2 21L19.4 10.6L24.6 21" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M16.4 17.5H22.4" stroke="var(--accent-strong)" stroke-width="2.4" stroke-linecap="round"/>
      </svg>
    </div>
    <h1 data-i18n="welcomeTitle">${esc(I18N[S.lang].welcomeTitle)}</h1>
    <p data-i18n="welcomeSub">${esc(I18N[S.lang].welcomeSub)}</p>
    <div class="suggestions">
      <button class="suggestion" data-suggest="_takeTour"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="6"/><path d="M10.4 5.6 9 9l-3.4 1.4L7 7z"/></svg><span data-i18n="sugTour">${esc(I18N[S.lang].sugTour)}</span></button>
      <button class="suggestion" data-suggest="write tests"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2h4M7 2v4.2L3.6 12a1.4 1.4 0 001.2 2h6.4a1.4 1.4 0 001.2-2L9 6.2V2"/></svg><span data-i18n="sugTests">${esc(I18N[S.lang].sugTests)}</span></button>
      <button class="suggestion" data-suggest="refactor"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 7a5 5 0 00-9.3-1.8M3 9a5 5 0 009.3 1.8"/><path d="M13 3.5V7H9.5M3 12.5V9h3.5"/></svg><span data-i18n="sugRefactor">${esc(I18N[S.lang].sugRefactor)}</span></button>
      <button class="suggestion" data-suggest="fix bug"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8.5" r="3.5"/><path d="M6.5 5V3.5M9.5 5V3.5M2.5 8.5h2M11.5 8.5h2M3.5 5.5l1.5 1M12.5 5.5l-1.5 1M3.5 11.5l1.5-1M12.5 11.5l-1.5-1"/></svg><span data-i18n="sugBug">${esc(I18N[S.lang].sugBug)}</span></button>
    </div>`;
  chat.appendChild(w);
  bindSuggestions();
}
function bindSuggestions() {
  document.querySelectorAll(".suggestion").forEach((b) => {
    b.onclick = () => {
      const k = b.getAttribute("data-suggest");
      const prompts = {
        _takeTour: S.lang === "ar" ? "استكشف بنية المشروع وتحدث لي عنه بإيجاز" : "Explore the codebase structure and summarize it",
        "write tests": S.lang === "ar" ? "اكتب اختبارات للأكواد الأساسية" : "Write tests for the core code",
        signup: "", refactor: S.lang === "ar" ? "حدد كودًا يحتاج تحسينًا وحسّنه" : "Find code needing refactor and improve it",
        "fix bug": S.lang === "ar" ? "ابحث عن الأخطاء الشائعة وأصلحها" : "Find common bugs and fix them",
      };
      send(prompts[k] ?? k);
    };
  });
}
function scrollBottom() {
  if (autoScroll) chat.scrollTop = chat.scrollHeight;
}
window.scrollBottom = scrollBottom;

/* ─── connection / models ──────────────────────────────────── */
/* ONE SOURCE OF TRUTH (2026-11-05 user report: the 3 model surfaces drifted
 * apart — sidebar select empty while "Connected — 84", settings datalist
 * stale). A SINGLE /api/models fetch fills EVERYWHERE at once: the sidebar
 * select, the settings "Model name" datalist, the composer pill, the header
 * model name AND the connection dot/text. recheckConnection is now a thin
 * alias, so the ⟳ button and saveSettings feed the same renderer. */
async function refreshModels() {
  const dot = $("conn-dot"), txt = $("conn-text");
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 15000);
    const r = await baseFetch("/api/models", { signal: ctl.signal });
    clearTimeout(t);
    const { models, error } = await r.json();
    S.models = Array.isArray(models) ? models : [];
    // surfaced by the composer popover's refresh flow (error row + footer)
    S.modelsError = (!S.models.length && error)
      ? (I18N[S.lang].modelsError + " — " + String(error).slice(0, 80))
      : null;
    const sel = $("model-select"); // removed from the sidebar — null-safe now
    const dl = $("model-list"); // datalist removed — null-safe now
    if (sel) sel.innerHTML = "";
    if (dl) dl.innerHTML = "";
    if (S.models.length) {
      const cur = S.config?.model || "";
      const known = S.models.includes(cur);
      for (const m of S.models) {
        if (sel) sel.insertAdjacentHTML("beforeend", `<option value="${escAttr(m)}">${esc(m)}</option>`);
        if (dl) dl.insertAdjacentHTML("beforeend", `<option value="${escAttr(m)}">`);
      }
      // keep the user's configured model VISIBLE even when the catalog
      // doesn't list it — the old silent quickSave(models[0]) overwrote the
      // user's choice behind their back
      if (cur && !known) {
        if (sel) sel.insertAdjacentHTML("afterbegin", `<option value="${escAttr(cur)}">${esc(cur)}</option>`);
        if (dl) dl.insertAdjacentHTML("afterbegin", `<option value="${escAttr(cur)}">`);
      }
      if (sel) {
        sel.value = cur || S.models[0];
        // never leave the select on a value that isn't among its options
        if (!Array.from(sel.options).some((o) => o.value === sel.value)) sel.value = S.models[0];
      }
    }
    syncModelPill();
    // connection display from the SAME data recheckConnection used to fetch
    if (S.models.length) {
      dot.className = "dot ok";
      // user spec 12/11: the footer shows the bare status — "Connected" —
      // next to Settings; the model count lives in the composer pill
      txt.textContent = I18N[S.lang].connected;
      showConnBanner(false);
    } else {
      dot.className = "dot bad";
      txt.textContent = I18N[S.lang].disconnected + (error ? " — " + error.slice(0, 60) : "");
      showConnBanner(true, I18N[S.lang].connBanner);
    }
  } catch {
    S.models = [];
    S.modelsError = I18N[S.lang].modelsError;
    dot.className = "dot bad";
    txt.textContent = I18N[S.lang].disconnected;
    showConnBanner(true, I18N[S.lang].connBanner);
  }
}

async function recheckConnection() { await refreshModels(); }

/* UNDO AVAILABILITY (user spec 12/11): the shadow-git keeps a baseline commit
 * plus one commit per agent batch, so fewer than 2 snapshots = nothing to
 * revert — the sidebar Undo button sits disabled until a batch lands. */
async function syncUndoState() {
  const btn = $("btn-undo");
  if (!btn) return;
  try {
    const r = await baseFetch("/api/snapshots");
    const j = await r.json().catch(() => ({}));
    const n = Array.isArray(j.snapshots) ? j.snapshots.length : 0;
    btn.disabled = n < 2;
  } catch {
    btn.disabled = true; // server unreachable → nothing reliable to undo
  }
}

/* ─── sessions (fully automatic: auto-saved server-side after every turn,
      plus an early save 2s into the first turn — no manual save/delete UI;
      deletion happens per-session via the small ✕ next to each entry) ─── */

/** auto-2026-10-28T20-00-26-187Z → "28/10 23:00" (local time, readable). */
function fmtSessionName(name) {
  const m = /(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})/.exec(name || "");
  if (!m) return short(name.replace("session-", "").replace("auto-", "").replace(".json", ""), 22);
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} · ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function refreshSessions() {
  const list = $("sessions-list");
  try {
    const r = await baseFetch("/api/sessions");
    const { sessions, current } = await r.json();
    // the server's live conversation wins unless the user explicitly opened
    // an older one — a brand-new session highlights itself the moment its
    // first auto-save lands
    if (!S.activeSession && current) S.activeSession = current;
    list.innerHTML = "";
    if (!sessions.length) {
      list.innerHTML = `<div class="session-item" style="cursor:default;color:var(--text-dim)">${esc(I18N[S.lang].emptySessions)}</div>`;
      return;
    }
    let activeDisplayTitle = "";
    for (const s of sessions) {
      const el = document.createElement("div");
      const isActive = S.activeSession === s.name;
      el.className = "session-item" + (isActive ? " active" : "");
      const displayTitle = s.title || fmtSessionName(s.name);
      if (isActive) activeDisplayTitle = displayTitle;
      el.innerHTML = `
        <span class="s-name" title="${escAttr(displayTitle)}">${esc(displayTitle)}</span>
        <button class="s-edit" title="${escAttr(I18N[S.lang].renameSession)}"><svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="display:block"><path d="M11.5 2.5l2 2L5 13H3v-2L11.5 2.5z"/></svg></button>
        <button class="s-replay" title="${escAttr(I18N[S.lang].replayTitle)}">▶</button>
        <button class="s-del" title="delete">✕</button>`;
      el.querySelector(".s-name").onclick = () => loadSession(s.name);
      el.querySelector(".s-name").ondblclick = (e) => { e.stopPropagation(); startRenameSession(el, s); };
      el.querySelector(".s-edit").onclick = (e) => { e.stopPropagation(); startRenameSession(el, s); };
      el.querySelector(".s-replay").onclick = (e) => { e.stopPropagation(); openReplay(); };
      el.querySelector(".s-del").onclick = (e) => { e.stopPropagation(); deleteSession(s.name); };
      list.appendChild(el);
    }
    const topTitle = $("top-session-title");
    if (topTitle) topTitle.textContent = activeDisplayTitle || I18N[S.lang].newSession;
    const sq = $("session-search")?.value?.trim().toLowerCase();
    if (sq) {
      list.querySelectorAll(".session-item").forEach((row) => {
        const txt = (row.querySelector(".s-name")?.textContent || "").toLowerCase();
        row.style.display = txt.includes(sq) ? "" : "none";
      });
    }
  } catch { /* ignore */ }
}

function startRenameSession(el, s) {
  const nameEl = el.querySelector(".s-name");
  if (!nameEl) return;
  const currentTitle = s.title || fmtSessionName(s.name);
  const inp = document.createElement("input");
  inp.type = "text";
  inp.className = "s-rename-input";
  inp.value = currentTitle;
  inp.maxLength = 80;
  nameEl.replaceWith(inp);
  inp.focus();
  inp.select();

  let done = false;
  const commit = async (save) => {
    if (done) return;
    done = true;
    const nextTitle = inp.value.trim();
    if (save && nextTitle !== (s.title || "")) {
      try {
        await baseFetch("/api/sessions/rename", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: s.name, title: nextTitle }),
        });
      } catch { /* ignore */ }
    }
    void refreshSessions();
  };
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); void commit(true); }
    else if (e.key === "Escape") { e.preventDefault(); void commit(false); }
  });
  inp.addEventListener("blur", () => void commit(true));
  inp.addEventListener("click", (e) => e.stopPropagation());
}

async function loadSession(name) {
  // BUSY GUARD: loading mid-turn swaps the live agent's history underneath
  // the running turn (server returns 409 — mirror it client-side)
  if (S.busy) { addActivity("warn", "Stop the running turn before switching sessions"); return; }
  const r = await baseFetch("/api/sessions/load", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!r.ok) return;
  S.activeSession = name;
  const { messages, taskState } = await r.json();
  renderRestored(messages, name);
  setTaskPlanPopoverOpen(false, { restoreRightPanel: true });
  tpAutoOpenedForSession = false;
  tpUserDismissed = false;
  renderTopRightTaskPlan(taskState || null, { autoOpen: false });
  refreshSessions();
  scrollBottom();
}

/* ─── Top-Right Live Task Plan & Plan-to-Build Handoff ─────── */
let tpPopoverOpen = false;
let tpAutoOpenedForSession = false;
let tpUserDismissed = false;
let tpHidRightPanel = false;
let tpAutoCollapseTimer = null;
let tpLastState = null;

function setRightPanelCollapsed(collapsed, opts) {
  const panel = $("activity-panel");
  if (!panel) return;
  const c = Boolean(collapsed);
  const persist = opts?.persist !== false;
  const fromTaskPlan = Boolean(opts?.fromTaskPlan);
  if (c && browserFullscreen) setBrowserFullscreen(false);
  panel.classList.toggle("collapsed", c);
  if ($("btn-panel-expand")) $("btn-panel-expand").classList.toggle("hidden", !c);
  if (persist) store.set("ca-panel-collapsed", c ? "1" : "");
  // Mutual exclusion (Option A): opening the Right Sidebar (user click or browser
  // auto-open) immediately collapses Task Plan so the two panels never overlap.
  if (!c && !fromTaskPlan) {
    tpHidRightPanel = false;
    if (tpPopoverOpen) setTaskPlanPopoverOpen(false, { restoreRightPanel: false });
  } else if (c && !fromTaskPlan) {
    tpHidRightPanel = false;
  }
}

function cancelTaskPlanAutoCollapse() {
  if (tpAutoCollapseTimer) {
    clearTimeout(tpAutoCollapseTimer);
    tpAutoCollapseTimer = null;
  }
}

function scheduleTaskPlanAutoCollapse(delayMs) {
  cancelTaskPlanAutoCollapse();
  tpAutoCollapseTimer = setTimeout(() => {
    tpAutoCollapseTimer = null;
    if (tpPopoverOpen && !S.busy) {
      setTaskPlanPopoverOpen(false, { restoreRightPanel: true });
    }
  }, delayMs);
}

function setTaskPlanPopoverOpen(open, opts) {
  const pop = $("tp-popover");
  const trig = $("tp-trigger");
  if (!pop || !trig) return;
  cancelTaskPlanAutoCollapse();
  const next = Boolean(open);
  if (next) {
    if (opts?.manual) tpUserDismissed = false;
    // Mutual exclusion (Option A): if the Right Sidebar is currently open,
    // temporarily fold it while Task Plan is open (without overwriting user preference).
    const panel = $("activity-panel");
    if (panel && !panel.classList.contains("collapsed")) {
      tpHidRightPanel = true;
      setRightPanelCollapsed(true, { persist: false, fromTaskPlan: true });
    }
  } else {
    if (opts?.manual) tpUserDismissed = true;
    const shouldRestore = opts?.restoreRightPanel !== false && tpHidRightPanel;
    tpHidRightPanel = false;
    if (shouldRestore) {
      setRightPanelCollapsed(false, { persist: false, fromTaskPlan: true });
    }
  }
  tpPopoverOpen = next;
  pop.classList.toggle("hidden", !tpPopoverOpen);
  trig.classList.toggle("open", tpPopoverOpen);
  trig.setAttribute("aria-expanded", tpPopoverOpen ? "true" : "false");
  const mainEl = document.querySelector(".main");
  if (mainEl) mainEl.classList.toggle("tp-open", tpPopoverOpen);
}

function renderTopRightTaskPlan(state, opts) {
  const trig = $("tp-trigger");
  const pop = $("tp-popover");
  if (!trig || !pop || !window.CanTaskPlan) return;
  cancelTaskPlanAutoCollapse();
  tpLastState = state || null;
  const vm = window.CanTaskPlan.parseTaskPlan(state, S.cwd || "");
  if (!vm) {
    trig.classList.add("hidden");
    setTaskPlanPopoverOpen(false, { restoreRightPanel: true });
    tpAutoOpenedForSession = false;
    tpUserDismissed = false;
    return;
  }
  const isAr = S.lang === "ar";
  const badgeText = (key, raw) => {
    if (isAr) {
      if (key === "verified") return "تم التحقق";
      if (key === "created") return "تم الإنشاء";
      if (key === "edited") return "تم التعديل";
      if (key === "active") return "جاري التنفيذ";
      if (key === "error") return "خطأ";
      return "قيد الانتظار";
    }
    if (key === "verified") return "verified";
    if (key === "created") return "created";
    if (key === "edited") return "edited";
    if (key === "active") return "in progress";
    if (key === "error") return raw || "error";
    return "pending";
  };
  const iconSvg = (st) => {
    if (st === "done") return '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M5.4 8.2 7.2 10 10.8 6.2"/></svg>';
    if (st === "written") return '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="2.2" fill="currentColor" stroke="none"/></svg>';
    if (st === "active") return '<svg class="ca-spin" viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="8" cy="8" r="5.5" opacity="0.22"/><path d="M13.5 8A5.5 5.5 0 0 0 8 2.5" stroke-linecap="round"/></svg>';
    if (st === "error") return '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="8" cy="8" r="6"/><path d="M5.7 5.7 10.3 10.3M10.3 5.7 5.7 10.3"/></svg>';
    return '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="5.5" opacity="0.5"/></svg>';
  };

  trig.classList.remove("hidden");
  trig.classList.toggle("done", vm.isDone);
  const countStr = vm.total > 0 ? `${vm.done} / ${vm.total}` : (vm.isDone ? "✓" : "…");
  const popCountStr =
    typeof window.CanTaskPlan.formatTaskPlanCount === "function"
      ? window.CanTaskPlan.formatTaskPlanCount(vm, isAr ? "ar" : "en")
      : countStr;
  if ($("tp-trig-label")) $("tp-trig-label").textContent = isAr ? "خطة المهمة" : "Task Plan";
  if ($("tp-trig-count")) $("tp-trig-count").textContent = countStr;
  if ($("tp-pop-kicker")) $("tp-pop-kicker").textContent = "TASK PLAN";
  const pc = $("tp-pop-count");
  if (pc) {
    pc.textContent = popCountStr;
    pc.classList.toggle("done", vm.isDone);
  }
  const fill = $("tp-bar-fill");
  if (fill) {
    fill.style.width = `${vm.pct}%`;
    fill.classList.toggle("done", vm.isDone);
  }
  const objEl = $("tp-pop-obj");
  if (objEl) objEl.textContent = vm.objective || (isAr ? "خطة التنفيذ الحالية" : "Current task plan");

  const listEl = $("tp-pop-list");
  if (listEl) {
    listEl.innerHTML = vm.items.map((it) => `
      <div class="tp-item ${it.state}">
        <span class="tp-st-ico ${it.state}">${iconSvg(it.state)}</span>
        <span class="tp-file" title="${esc(it.file)}">${esc(it.file)}</span>
        <span class="tp-badge ${it.state}">${esc(badgeText(it.key, it.rawStatus))}</span>
      </div>`).join("");
  }

  const footEl = $("tp-pop-foot");
  if (footEl) {
    if (vm.nextStep || vm.openIssue) {
      footEl.classList.remove("hidden");
      const nextLbl = isAr ? "الخطوة الحالية:" : "Current step:";
      const issueLbl = vm.openIssueIsError
        ? (isAr ? "مشكلة مفتوحة:" : "Open issue:")
        : (isAr ? "ملاحظة:" : "Note:");
      const issueCls = vm.openIssueIsError ? "tp-pop-issue" : "tp-pop-note";
      const nextText = (isAr && vm.nextStep === "All planned files verified")
        ? "تم التحقق من جميع الملفات المخططة"
        : (isAr && vm.nextStep === "Stopped — verification incomplete")
          ? "متوقف — التحقق غير مكتمل"
          : vm.nextStep;
      const footDir = isAr ? "rtl" : "ltr";
      footEl.innerHTML =
        (nextText ? `<div class="tp-foot-line" dir="${footDir}"><strong>${esc(nextLbl)}</strong> <bdi dir="auto">${esc(nextText)}</bdi></div>` : "") +
        (vm.openIssue ? `<div class="tp-foot-line ${issueCls}" dir="${footDir}"><strong>${esc(issueLbl)}</strong> <bdi dir="auto">${esc(vm.openIssue)}</bdi></div>` : "");
    } else {
      footEl.classList.add("hidden");
      footEl.innerHTML = "";
    }
  }

  if (opts?.autoOpen && !tpAutoOpenedForSession && !tpUserDismissed) {
    tpAutoOpenedForSession = true;
    setTaskPlanPopoverOpen(true);
  }
}

function appendPlanHandoffBar(replyEl) {
  if (!replyEl || replyEl.querySelector(".plan-handoff")) return;
  const isAr = S.lang === "ar";
  // Match the handoff prompt's language to the plan/conversation itself so
  // clicking Approve & Build in an English UI after an Arabic plan never
  // flips [language law] to ENGLISH ONLY (RCA 2026-11-29).
  const planIsAr = isAr || replyEl.classList.contains("md-rtl") || isRtlProse(replyEl.textContent || "");
  const bar = document.createElement("div");
  bar.className = "plan-handoff";
  const shieldSvg = '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2 13 4v4c0 3.2-2.2 5.2-5 6-2.8-.8-5-2.8-5-6V4l5-2z"/></svg>';
  const boltSvg = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 1.8L3.5 9h4.2L7 14.2 12.5 7H8.3z"/></svg>';
  const okSvg = '<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M5.4 8.2 7.2 10 10.8 6.2"/></svg>';

  bar.innerHTML = `
    <div class="plan-handoff-note" dir="auto">${shieldSvg}<span>${esc(isAr ? "لن يتم تعديل أي ملف إلا بعد موافقتك." : "No files will be touched until you approve.")}</span></div>
    <div class="plan-handoff-actions">
      <button type="button" class="plan-handoff-btn secondary" data-act="revise">${esc(isAr ? "تعديل الخطة" : "Revise Plan")}</button>
      <button type="button" class="plan-handoff-btn primary" data-act="approve">${boltSvg}<span>${esc(isAr ? "الموافقة والتنفيذ (Build)" : "Approve & Build")}</span></button>
    </div>
  `;

  bar.querySelector('[data-act="revise"]')?.addEventListener("click", () => {
    const inp = $("input");
    if (!inp) return;
    inp.value = planIsAr ? "عدّل الخطة: " : "Revise the plan: ";
    inp.focus();
  });

  bar.querySelector('[data-act="approve"]')?.addEventListener("click", async () => {
    if (S.busy) return;
    bar.classList.add("approved");
    bar.innerHTML = `<div class="plan-handoff-approved" dir="auto">${okSvg}<span>${esc(isAr ? "تمت الموافقة — جاري التنفيذ في وضع Build" : "Approved — executing in Build mode")}</span></div>`;
    if (S.mode !== "build") {
      S.mode = "build";
      await switchMode("build");
    }
    const prompt = planIsAr
      ? "نفّذ الخطة المعتمدة خطوة بخطوة وتحقّق عملياً من عمل النتيجة بالكامل."
      : "Execute the approved plan step by step and verify it works end-to-end.";
    void send(prompt);
  });

  replyEl.appendChild(bar);
  scrollBottom();
}

// Bind Top-Right Task Plan trigger, close button, and Escape.
// Sticky by design: clicking elsewhere in the workspace NEVER collapses Task Plan
// while you inspect chat cards — close it via the trigger, `–`, Escape, opening the
// Right Sidebar, or let it auto-collapse cleanly when the Build turn completes.
{
  const trig = $("tp-trigger");
  const cls = $("tp-pop-close");
  if (trig) trig.addEventListener("click", (e) => { e.stopPropagation(); setTaskPlanPopoverOpen(!tpPopoverOpen, { manual: true }); });
  if (cls) cls.addEventListener("click", () => setTaskPlanPopoverOpen(false, { manual: true }));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && tpPopoverOpen) setTaskPlanPopoverOpen(false, { manual: true });
  });
}

async function deleteSession(name) {
  if (!(await confirmDialog("confirmDelete"))) return;
  const r = await baseFetch(`/api/sessions/${encodeURIComponent(name)}`, { method: "DELETE" });
  let j = null;
  try { j = await r.json(); } catch { /* ignore */ }
  if (!r.ok || (j && j.ok === false)) {
    toast(j?.error || I18N[S.lang].sendFailed, "error");
    return;
  }
  if (S.activeSession === name) S.activeSession = null;
  refreshSessions();
  const trashFile = j?.trashFile;
  toast(
    I18N[S.lang].sessionDeleted,
    "success",
    trashFile ? 6000 : 4500,
    trashFile ? {
      actionLabel: S.lang === "ar" ? "تراجع" : "Undo",
      onAction: async () => {
        try {
          const rr = await baseFetch("/api/sessions/trash/restore", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ file: trashFile }),
          });
          const rj = await rr.json().catch(() => ({}));
          if (rr.ok && rj.ok) {
            await refreshSessions();
            toast(S.lang === "ar" ? "تم استرجاع الجلسة" : "Session restored", "info", 3200);
          } else {
            toast(rj.error || (S.lang === "ar" ? "تعذر استرجاع الجلسة" : "Restore failed"), "error");
          }
        } catch {
          toast(S.lang === "ar" ? "تعذر استرجاع الجلسة" : "Restore failed", "error");
        }
      },
    } : null,
  );
}

/* ─── settings ─────────────────────────────────────────────── */

/** Well-known OpenAI-compatible providers — pick one, enter only your API key.
 *  Local servers and anything else → "custom". */
const PROVIDERS = [
  { id: "openai",    label: "OpenAI",                             base: "https://api.openai.com/v1",                            key: true },
  { id: "anthropic", label: "Anthropic (Claude)",                 base: "https://api.anthropic.com/v1",                         key: true },
  { id: "google",    label: "Google (Gemini)",                    base: "https://generativelanguage.googleapis.com/v1beta/openai", key: true },
  { id: "groq",      label: "Groq",                               base: "https://api.groq.com/openai/v1",                       key: true },
  { id: "openrouter",label: "OpenRouter",                         base: "https://openrouter.ai/api/v1",                         key: true },
  { id: "together",  label: "Together AI",                        base: "https://api.together.xyz/v1",                          key: true },
  { id: "deepseek",  label: "DeepSeek",                           base: "https://api.deepseek.com/v1",                          key: true },
  { id: "mistral",   label: "Mistral AI",                         base: "https://api.mistral.ai/v1",                            key: true },
  { id: "xai",       label: "xAI (Grok)",                         base: "https://api.x.ai/v1",                                  key: true },
  { id: "fireworks", label: "Fireworks AI",                       base: "https://api.fireworks.ai/inference/v1",                key: true },
  { id: "cerebras",  label: "Cerebras",                           base: "https://api.cerebras.ai/v1",                           key: true },
  { id: "moonshot",  label: "Moonshot (Kimi)",                    base: "https://api.moonshot.ai/v1",                           key: true },
  { id: "minimax",   label: "MiniMax (Global)",                   base: "https://api.minimax.io/v1",                            key: true },
  { id: "minimax-cn",label: "MiniMax (China)",                    base: "https://api.minimaxi.com/v1",                          key: true },
  { id: "qwen-intl", label: "Alibaba Qwen (DashScope Global)",    base: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", key: true },
  { id: "qwen",      label: "Alibaba Qwen (DashScope China)",     base: "https://dashscope.aliyuncs.com/compatible-mode/v1",    key: true },
  { id: "zai",       label: "Z.AI (GLM Global)",                  base: "https://api.z.ai/api/paas/v4",                         key: true },
  { id: "glm",       label: "Zhipu (GLM China)",                  base: "https://open.bigmodel.cn/api/paas/v4",                 key: true },
  { id: "huggingface", label: "Hugging Face",                     base: "https://router.huggingface.co/v1",                     key: true },
  { id: "deepinfra", label: "DeepInfra",                          base: "https://api.deepinfra.com/v1/openai",                  key: true },
  { id: "sambanova", label: "SambaNova",                          base: "https://api.sambanova.ai/v1",                          key: true },
  { id: "hyperbolic",label: "Hyperbolic",                         base: "https://api.hyperbolic.xyz/v1",                        key: true },
  { id: "novita",    label: "Novita AI",                          base: "https://api.novita.ai/v3/openai",                      key: true },
  { id: "nvidia",    label: "NVIDIA (NIM)",                       base: "https://integrate.api.nvidia.com/v1",                  key: true },
  { id: "github",    label: "GitHub Models",                      base: "https://models.github.ai/inference",                   key: true },
  { id: "perplexity",label: "Perplexity (Chat only — no tool_calls)", base: "https://api.perplexity.ai",                        key: true },
  { id: "ollama",    label: "Ollama",                             base: "http://localhost:11434/v1",                            key: false },
  { id: "lmstudio",  label: "LM Studio",                          base: "http://localhost:1234/v1",                             key: false },
  { id: "koboldcpp", label: "KoboldCpp",                          base: "http://127.0.0.1:5001/v1",                             key: false },
  { id: "vllm",      label: "vLLM",                               base: "http://localhost:8000/v1",                             key: false },
  { id: "llamacpp",  label: "llama.cpp",                          base: "http://localhost:8080/v1",                             key: false },
  { id: "jan",       label: "Jan",                                base: "http://localhost:1337/v1",                             key: false },
  { id: "custom",    label: "Custom",                             base: "",                                                     key: false },
];

/** Fill the provider dropdown for the current config. */
function fillProviderSelect() {
  const sel = $("cfg-provider");
  sel.innerHTML = "";
  const url = (S.config?.baseURL || "").replace(/\/+$/, "");
  const match = PROVIDERS.find((p) => p.base && p.base === url);
  for (const p of PROVIDERS) {
    sel.insertAdjacentHTML("beforeend", `<option value="${escAttr(p.id)}">${esc(p.label)}</option>`);
  }
  sel.value = match ? match.id : "custom";
  sel.onchange = () => {
    const p = PROVIDERS.find((x) => x.id === sel.value);
    if (p && p.base) $("cfg-baseURL").value = p.base;
    if (p && p.key) $("cfg-apiKey").focus();
  };
}

function bindSettingsNav() {
  bindSettingsLiveSave();
  if ($("btn-save-settings-top") && !$("btn-save-settings-top").dataset.bound) {
    $("btn-save-settings-top").dataset.bound = "1";
    $("btn-save-settings-top").onclick = () => { void saveSettings(); };
  }
  document.querySelectorAll(".snav").forEach((b) => {
    b.onclick = () => {
      const srch = $("settings-search");
      if (srch && srch.value) srch.value = "";
      document.querySelectorAll(".snav").forEach((x) => { x.classList.remove("active"); x.style.display = ""; });
      b.classList.add("active");
      const sec = b.dataset.sec;
      document.querySelectorAll("#settings-content .settings-group").forEach((g) => {
        g.classList.toggle("hidden", g.dataset.secGroup !== sec);
      });
      const content = $("settings-content");
      if (content) content.scrollTop = 0;
    };
  });
  const srch = $("settings-search");
  if (srch && !srch.dataset.bound) {
    srch.dataset.bound = "1";
    srch.addEventListener("input", () => {
      const q = srch.value.trim().toLowerCase();
      if (!q) {
        const activeBtn = document.querySelector(".snav.active") || document.querySelector(".snav");
        if (activeBtn) activeBtn.click();
        return;
      }
      document.querySelectorAll("#settings-content .settings-group").forEach((g) => {
        const match = (g.textContent || "").toLowerCase().includes(q);
        g.classList.toggle("hidden", !match);
      });
    });
  }
}
function showSettingsSection(sec) {
  const btn = document.querySelector('.snav[data-sec="' + sec + '"]');
  if (btn) btn.click();
}
function openSettings() {
  const c = S.config; if (!c) return;
  bindSettingsNav();
  showSettingsSection("sec-general");
  // LIVE REDACTION FLAGS (2026-11-05): never trust a possibly-stale cached
  // flag on open — re-read the state and refresh the placeholders in place.
  void (async () => {
    try {
      const st = await (await baseFetch("/api/state")).json();
      S.stateFlags = {
        hasApiKey: st.hasApiKey === true,
        hasFallbackApiKey: st.hasFallbackApiKey === true,
        apiKeySealed: st.apiKeySealed === true,
        serverCtxTokens: typeof st.serverCtxTokens === "number" ? st.serverCtxTokens : null,
        dataDirInfo: st.dataDirInfo || null,
      };
      syncDataDirUI(st.dataDirInfo || null);
      const cu = $("cfg-context-unit");
      if (cu) cu.textContent = S.stateFlags.serverCtxTokens ? `tokens · auto ${S.stateFlags.serverCtxTokens.toLocaleString("en")}` : "tokens";
      const ak = $("cfg-apiKey");
      if (ak && ak.value === "") ak.placeholder = S.stateFlags.hasApiKey ? "••• stored — leave blank to keep" : "";
      const fk = $("cfg-fallback-key");
      if (fk && fk.value === "") fk.placeholder = S.stateFlags.hasFallbackApiKey ? "••• stored — leave blank to keep" : "";
    } catch { /* offline — keep current placeholders */ }
  })();
  fillProviderSelect();
  $("cfg-baseURL").value = c.baseURL;
  // server REDACTS the stored key (deep audit P1-3) — show a stored-hint
  // instead; a blank submission now means "keep the stored key" server-side
  $("cfg-apiKey").value = "";
  $("cfg-apiKey").placeholder = (S.stateFlags?.hasApiKey ?? c.hasApiKey) ? "••• stored — leave blank to keep" : "";
  // F9: at-rest sealing hint — the file no longer holds the plaintext key
  const hint = $("cfg-apikey-state");
  if (hint) {
    const sealed = S.stateFlags?.apiKeySealed === true;
    hint.textContent = (S.stateFlags?.hasApiKey ?? c.hasApiKey)
      ? (sealed ? "🔒 stored encrypted (AES-GCM, per-install key)" : "⚠ stored (will be encrypted on next save)")
      : "";
  }
  $("cfg-model").value = c.model;
  syncDataDirUI(S.stateFlags?.dataDirInfo || { configured: c.dataDir || "", effective: "", source: "default", defaultDir: "" });
  // MODEL LIST CACHE (2026-11-05): prefill the settings "Model name" datalist
  // from the last /api/models snapshot the moment settings opens — the list
  // is never stale/empty while waiting for a fresh fetch (which refreshModels
  // on the next save/connection change replaces in place)
  // the datalist was removed — the ▾ browse button + model picker are the
  // single model surface in Settings (user spec: ONE control, autosave)
  $("cfg-context").value = typeof c.contextTokens === "number" && c.contextTokens >= 1024 ? c.contextTokens : 0;
  const ctxUnit = $("cfg-context-unit");
  if (ctxUnit) {
    const detected = S.stateFlags?.serverCtxTokens;
    ctxUnit.textContent = detected ? `tokens · auto ${detected.toLocaleString("en")}` : "tokens";
  }
  $("cfg-maxTokens").value = c.maxTokens ?? 0;
  $("cfg-iterations").value = c.maxIterations;
  $("cfg-timeout").value = Math.round(c.requestTimeoutMs / 1000);
  // SAMPLING MODE (server default vs manual override)
  const sMode = c.samplingMode === "server" ? "server" : "manual";
  const syncSamplingUI = (mode) => {
    document.querySelectorAll("#cfg-sampling-mode button").forEach((b) => {
      b.className = b.getAttribute("data-v") === mode ? "active" : "";
    });
    const srvHint = $("cfg-sampling-server-hint");
    const manGrid = $("cfg-sampling-manual-fields");
    if (srvHint) srvHint.classList.toggle("hidden", mode !== "server");
    if (manGrid) manGrid.classList.toggle("hidden", mode !== "manual");
  };
  syncSamplingUI(sMode);
  document.querySelectorAll("#cfg-sampling-mode button").forEach((b) => {
    b.onclick = () => syncSamplingUI(b.getAttribute("data-v") === "server" ? "server" : "manual");
  });
  // TOOL CALLING PROTOCOL (Native tool_calls default vs Legacy <mtool> text)
  const tProto = c.nativeTools === false ? "text" : "native";
  const syncToolProtoUI = (mode) => {
    document.querySelectorAll("#cfg-tool-protocol button").forEach((b) => {
      b.className = b.getAttribute("data-v") === mode ? "active" : "";
    });
    const tpHint = $("cfg-tool-protocol-hint");
    if (tpHint) {
      const dict = I18N[S.lang] || I18N.en;
      tpHint.textContent = mode === "text" ? dict.toolProtoTextHint : dict.toolProtoNativeHint;
    }
  };
  syncToolProtoUI(tProto);
  document.querySelectorAll("#cfg-tool-protocol button").forEach((b) => {
    b.onclick = () => syncToolProtoUI(b.getAttribute("data-v") === "text" ? "text" : "native");
  });
  // OPT-IN SUBAGENTS & MULTI-AGENT (explorer | sequential | parallel)
  {
    const sub = c.subagents || {};
    const curSubMode = ["explorer", "sequential", "parallel"].includes(sub.mode) ? sub.mode : "explorer";
    const curMaxW = sub.maxWorkers === 3 ? 3 : 2;
    const isLocalHost = (urlStr) => /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(?:[:/]|$)/i.test(String(urlStr || "").trim());
    const syncSubagentsUI = (mode) => {
      document.querySelectorAll("#cfg-subagents-mode .subagent-mode-card").forEach((card) => {
        card.classList.toggle("active", card.getAttribute("data-v") === mode);
      });
      const pill = $("snav-pill-subagents");
      if (pill) pill.textContent = mode === "parallel" ? "Parallel" : mode === "sequential" ? "Sequential" : "Explorer";
      const urlNow = ($("cfg-url")?.value || c.baseURL || "").trim();
      const warn = $("cfg-subagents-local-warn");
      if (warn) warn.classList.toggle("hidden", !(mode === "parallel" && isLocalHost(urlNow)));
      $("cfg-sub-row-maxw")?.classList.toggle("sub-disabled", mode !== "parallel");
      $("cfg-sub-row-wt")?.classList.toggle("sub-disabled", mode !== "parallel");
      $("cfg-sub-row-revro")?.classList.toggle("sub-disabled", mode === "explorer");
      const note = $("cfg-subagents-note");
      if (note) {
        const isAr = S.lang === "ar";
        note.innerHTML = mode === "parallel"
          ? (isAr
            ? "<strong>الوضع النشط (Parallel Workers):</strong> تُضاف أداتا <code>review</code> و<code>spawn_workers</code> لإطلاق 2–3 وكلاء كاتبين بالتوازي داخل <code>git worktree</code> معزولة."
            : "<strong>Active (Parallel Workers):</strong> exposes <code>review</code> and <code>spawn_workers</code> (2–3 concurrent coding workers in isolated git worktrees).")
          : mode === "sequential"
            ? (isAr
              ? "<strong>الوضع النشط (Sequential Specialists):</strong> تُضاف أداة <code>review</code> فقط لمراجعة الـ diff والاختبارات في سياق معزول — طلب واحد في كل لحظة، آمن لـ <code>llama-server -np 1</code>."
              : "<strong>Active (Sequential Specialists):</strong> exposes <code>review</code> for impartial diff &amp; test review in a fresh context — safe for local <code>-np 1</code> servers.")
            : (isAr
              ? "<strong>الوضع النشط (Explorer Only):</strong> أداتا <code>review</code> و<code>spawn_workers</code> غير مُرسَلتين نهائياً — صفر توكنز زيادة وتطابق تام مع الأداء المحلي."
              : "<strong>Active (Explorer Only):</strong> <code>review</code> and <code>spawn_workers</code> are completely omitted from tool schemas — zero token overhead.");
      }
    };
    if ($("cfg-subagents-wt")) $("cfg-subagents-wt").checked = sub.isolateWorktrees !== false;
    if ($("cfg-subagents-revro")) $("cfg-subagents-revro").checked = sub.reviewerReadOnly !== false;
    document.querySelectorAll("#cfg-subagents-maxw button").forEach((b) => {
      b.className = Number(b.getAttribute("data-v")) === curMaxW ? "active" : "";
      b.onclick = () => {
        document.querySelectorAll("#cfg-subagents-maxw button").forEach((x) => (x.className = ""));
        b.className = "active";
        if (typeof scheduleAutoSave === "function") scheduleAutoSave(250);
      };
    });
    document.querySelectorAll("#cfg-subagents-mode .subagent-mode-card").forEach((card) => {
      card.onclick = () => {
        const m = card.getAttribute("data-v") || "explorer";
        syncSubagentsUI(m);
        if (typeof scheduleAutoSave === "function") scheduleAutoSave(250);
      };
    });
    syncSubagentsUI(curSubMode);
  }
  if ($("cfg-temperature")) $("cfg-temperature").value = typeof c.temperature === "number" ? String(c.temperature) : "";
  if ($("cfg-topP")) $("cfg-topP").value = typeof c.topP === "number" ? String(c.topP) : "";
  if ($("cfg-minP")) $("cfg-minP").value = typeof c.minP === "number" ? String(c.minP) : "";
  if ($("cfg-repeatPenalty")) $("cfg-repeatPenalty").value = typeof c.repeatPenalty === "number" ? String(c.repeatPenalty) : "";
  document.querySelectorAll(".perm-seg[data-key]").forEach((seg) => {
    const key = seg.getAttribute("data-key");
    seg.querySelectorAll("button").forEach((b) => {
      const v = b.getAttribute("data-v");
      b.className = (c.permissions[key] === v ? "active sel-" + v : "");
    });
  });
  document.querySelectorAll(".perm-seg[data-key] button").forEach((b) => {
    b.onclick = () => {
      const seg = b.closest(".perm-seg");
      seg.querySelectorAll("button").forEach((x) => (x.className = ""));
      b.className = "active sel-" + b.getAttribute("data-v");
    };
  });
  // Appearance & Language controls inside Settings (persisted in canagent.config.json)
  document.querySelectorAll("#cfg-lang button").forEach((b) => {
    const v = b.getAttribute("data-v");
    b.className = v === S.lang ? "active" : "";
    b.onclick = () => {
      applyLang(v);
      store.set("ca-lang", v);
      void quickSave({ lang: v });
      flashSaveOk();
    };
  });
  document.querySelectorAll("#cfg-theme button").forEach((b) => {
    const v = b.getAttribute("data-v");
    b.className = v === S.theme ? "active" : "";
    b.onclick = () => {
      applyTheme(v);
      store.set("ca-theme", v);
      void quickSave({ theme: v });
      flashSaveOk();
    };
  });
  document.querySelectorAll("#cfg-theme-style .v-card").forEach((b) => {
    const v = b.getAttribute("data-v");
    b.classList.toggle("active", v === S.themeStyle);
    b.onclick = () => {
      applyThemeStyle(v);
      store.set("ca-theme-style", v);
      void quickSave({ themeStyle: v });
      flashSaveOk();
    };
  });
  document.querySelectorAll("#cfg-timeline-style .v-card").forEach((b) => {
    const v = b.getAttribute("data-v");
    b.classList.toggle("active", v === S.timelineStyle);
    b.onclick = () => {
      applyTimelineStyle(v);
      store.set("ca-timeline-style", v);
      void quickSave({ timelineStyle: v });
      flashSaveOk();
    };
  });
  document.querySelectorAll("#cfg-timeline-collapse button").forEach((b) => {
    const v = b.getAttribute("data-v");
    b.className = (S.timelineAutoCollapse === true) === (v === "on") ? "active" : "";
    b.onclick = () => {
      S.timelineAutoCollapse = v === "on";
      store.set("ca-timeline-collapse", String(S.timelineAutoCollapse));
      document.querySelectorAll("#cfg-timeline-collapse button").forEach((x) => (x.className = ""));
      b.className = "active";
      void quickSave({ timelineAutoCollapse: S.timelineAutoCollapse });
      flashSaveOk();
    };
  });
  document.querySelectorAll("#cfg-mask-secrets button").forEach((b) => {
    const v = b.getAttribute("data-v");
    b.className = (S.maskSecrets === true) === (v === "on") ? "active" : "";
    b.onclick = () => {
      S.maskSecrets = v === "on";
      store.set("ca-mask-secrets", String(S.maskSecrets));
      document.querySelectorAll("#cfg-mask-secrets button").forEach((x) => (x.className = ""));
      b.className = "active";
      if (window.CanTimeline) window.CanTimeline.reRenderAll();
      void quickSave({ maskSecrets: S.maskSecrets });
      flashSaveOk();
    };
  });
  // F5: LOCAL TELEMETRY toggle (opt-in — the config default is off). Same
  // instant-save pattern as lang/theme: quickSave posts the partial patch,
  // the server persists it, the recorder gate reads it on the NEXT turn.
  document.querySelectorAll("#cfg-telemetry button").forEach((b) => {
    const v = b.getAttribute("data-v");
    b.className = (c.telemetry === true) === (v === "on") ? "active" : "";
    b.onclick = () => {
      document.querySelectorAll("#cfg-telemetry button").forEach((x) => (x.className = ""));
      b.className = "active";
      void quickSave({ telemetry: v === "on" });
    };
  });
  // REASONING CONTROLLER prefill + selection (off/low/medium/high)
  const rLevel = (c.reasoning && c.reasoning.level) || "medium";
  const syncReasonPill = (lvl) => { const p = $("snav-pill-reasoning"); if (p) p.textContent = lvl; };
  syncReasonPill(rLevel);
  document.querySelectorAll("#cfg-reasoning button").forEach((b) => {
    const v = b.getAttribute("data-v");
    b.classList.toggle("active", v === rLevel);
    b.onclick = () => {
      document.querySelectorAll("#cfg-reasoning button").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      syncReasonPill(v || "medium");
    };
  });
  $("cfg-status").textContent = "";
  // BROWSER ENGINE prefill (browser upgrade request 2026-11-04)
  const bcfg = (c && c.browser) || {};
  $("cfg-browser-engine").value = bcfg.engine === "cdp" ? "cdp" : "stealth";
  $("cfg-browser-cdp").value = bcfg.cdpEndpoint || "http://localhost:9222";
  $("cfg-browser-headless").checked = bcfg.headless !== false;
  // ROADMAP 2.4 — cloud rescue prefill
  const fb = (c && c.fallback) || {};
  const fbBox = $("cfg-fallback-on");
  fbBox.checked = fb.enabled === true;
  const syncFbPill = () => {
    const p = $("snav-pill-fallback");
    if (p) p.textContent = fbBox.checked ? (S.lang === "ar" ? "مفعّل" : "On") : (S.lang === "ar" ? "معطّل" : "Off");
  };
  syncFbPill();
  fbBox.onchange = syncFbPill;
  $("cfg-fallback-url").value = fb.baseURL || "";
  $("cfg-fallback-key").value = "";
  $("cfg-fallback-key").placeholder = (S.stateFlags?.hasFallbackApiKey ?? c.hasFallbackApiKey) ? "••• stored — leave blank to keep" : "";
  $("cfg-fallback-model").value = fb.model || "";
  // PLUGIN SYSTEM — per-plugin toggles (each row carries its OWN checkbox)
  void refreshPlugins();
  trapFocusOn($("settings-overlay")); // UX 1.0 a11y
  $("settings-overlay").classList.remove("hidden");
}
function closeSettings() { $("settings-overlay").classList.add("hidden"); restoreFocus(); }

/* PLUGIN SYSTEM — settings panel: one independent checkbox per plugin row.
 * Written as a FULL explicit allow array (panel semantics: the checked set
 * IS the truth; unchecking everything disables all plugins). */
async function refreshPlugins() {
  const list = $("cfg-plugins-list");
  if (!list) return;
  try {
    const r = await baseFetch("/api/plugins");
    if (!r.ok) throw new Error("http " + r.status);
    const d = await r.json();
    list.innerHTML = "";
    const t = I18N[S.lang];
    const pluginsArr = [
      ...(d.plugins || []),
      {
        name: "workflows",
        version: "1.0.0",
        kind: "workflows",
        tools: 11,
        active: d.workflowsEnabled === true,
      },
    ];
    const syncPluginCount = () => {
      const total = pluginsArr.length;
      const active = list.querySelectorAll('input[type="checkbox"]:checked').length;
      const pNav = $("snav-pill-plugins");
      const pHead = $("cfg-plugins-count");
      if (pNav) pNav.textContent = total ? `${active}/${total}` : "";
      if (pHead) pHead.textContent = total ? `${active} / ${total}` : "";
    };
    for (const p of pluginsArr) {
      const el = document.createElement("label");
      el.className = "plugin-row" + (p.active ? " on" : "");
      const meta = [
        p.tools ? p.tools + " " + t.plTools : "",
        p.servers ? p.servers + " MCP" : "",
        p.skills ? p.skills + " " + t.plSkills : "",
        (p.kind === "native" || p.kind === "workflows") ? t.plNative : "",
      ].filter(Boolean).join(" · ");
      // F10: the launch surface is visible BEFORE enabling — no checkbox hides a command
      const cmds = Array.isArray(p.commands) && p.commands.length
        ? `<span class="pcmd">${p.commands.map((c) => "▸ " + esc(c)).join("<br>")}</span>`
        : "";
      const attr = p.kind === "workflows"
        ? `data-workflows="1"`
        : `data-name="${escAttr(p.name)}"`;
      el.innerHTML =
        `<input type="checkbox" ${attr} ${p.active ? "checked" : ""}/>` +
        `<span class="pname">${esc(p.name)} <span class="pver">v${escAttr(p.version)}</span></span>` +
        `<span class="pmeta">${esc(meta)}</span>` + cmds;
      const box = el.querySelector("input");
      box.addEventListener("change", () => {
        el.className = "plugin-row" + (box.checked ? " on" : "");
        syncPluginCount();
      });
      list.appendChild(el);
    }
    syncPluginCount();
    const skList = $("cfg-skills-list");
    if (skList) {
      skList.innerHTML = "";
      const skillsArr = d.skills || [];
      const syncSkillCount = () => {
        const total = skillsArr.length;
        const active = skList.querySelectorAll('input[type="checkbox"]:checked').length;
        const sHead = $("cfg-skills-count");
        if (sHead) sHead.textContent = total ? `${active} / ${total}` : "";
      };
      for (const sk of skillsArr) {
        const el = document.createElement("label");
        el.className = "plugin-row" + (sk.active ? " on" : "");
        const srcTag = sk.source === "workspace" ? (t.skWorkspace || "workspace") : (t.skLocal || "built-in");
        el.title = sk.description || "";
        el.innerHTML =
          `<input type="checkbox" data-skill="${escAttr(sk.name)}" ${sk.active ? "checked" : ""}/>` +
          `<span class="pname">${esc(sk.name)}</span>` +
          `<span class="pmeta">${esc(srcTag)}</span>`;
        const box = el.querySelector("input");
        box.addEventListener("change", () => {
          el.className = "plugin-row" + (box.checked ? " on" : "");
          syncSkillCount();
        });
        skList.appendChild(el);
      }
      syncSkillCount();
    }
    for (const s of d.skipped || []) {
      const el = document.createElement("div");
      el.className = "plugin-row disabled-row";
      el.innerHTML =
        `<span class="pname dim">${esc(s.name)}</span>` +
        `<span class="pmeta dim">${t.plUnavailable}: ${esc(s.reason)}</span>`;
      list.appendChild(el);
    }
  } catch (e) {
    list.innerHTML = `<div class="hint">${esc(I18N[S.lang].pluginsLoadFail)} — ${esc(String(e.message || e))}</div>`;
  }
}

async function saveSettings() {
  const patch = {};
  const baseURL = $("cfg-baseURL").value.trim(); if (baseURL) patch.baseURL = baseURL;
  patch.apiKey = $("cfg-apiKey").value.trim();
  const model = $("cfg-model").value.trim(); if (model) patch.model = model;
  const ctxTok = Number($("cfg-context").value);
  patch.contextTokens = Number.isFinite(ctxTok) && ctxTok >= 1024 ? Math.floor(ctxTok) : null;
  const mt = Number($("cfg-maxTokens").value); patch.maxTokens = mt > 0 ? mt : null;
  const it = Number($("cfg-iterations").value); if (it) patch.maxIterations = it;
  const to = Number($("cfg-timeout").value); if (to) patch.requestTimeoutMs = to * 1000;
  const smActive = document.querySelector("#cfg-sampling-mode button.active");
  if (smActive) {
    const sm = smActive.getAttribute("data-v") === "server" ? "server" : "manual";
    patch.samplingMode = sm;
    if (sm === "manual") {
      const readOptNum = (id) => {
        const el = $(id);
        if (!el) return undefined;
        const raw = el.value.trim();
        if (raw === "") return null;
        const n = Number(raw);
        return Number.isFinite(n) ? n : undefined;
      };
      const tVal = readOptNum("cfg-temperature"); if (tVal !== undefined) patch.temperature = tVal;
      const tpVal = readOptNum("cfg-topP"); if (tpVal !== undefined) patch.topP = tpVal;
      const mpVal = readOptNum("cfg-minP"); if (mpVal !== undefined) patch.minP = mpVal;
      const rpVal = readOptNum("cfg-repeatPenalty"); if (rpVal !== undefined) patch.repeatPenalty = rpVal;
    }
  }
  const tpActive = document.querySelector("#cfg-tool-protocol button.active");
  if (tpActive) {
    patch.nativeTools = tpActive.getAttribute("data-v") !== "text";
  }
  patch.lang = S.lang;
  patch.theme = S.theme;
  patch.themeStyle = S.themeStyle;
  patch.timelineStyle = S.timelineStyle;
  patch.timelineAutoCollapse = S.timelineAutoCollapse;
  patch.maskSecrets = S.maskSecrets;
  patch.permissions = {};
  document.querySelectorAll(".perm-seg[data-key]").forEach((seg) => {
    const key = seg.getAttribute("data-key");
    const active = seg.querySelector("button.active");
    if (active) patch.permissions[key] = active.getAttribute("data-v");
  });
  // BROWSER ENGINE save (server merges per-key)
  patch.browser = {
    engine: $("cfg-browser-engine").value === "cdp" ? "cdp" : "stealth",
    cdpEndpoint: $("cfg-browser-cdp").value.trim() || "http://localhost:9222",
    headless: $("cfg-browser-headless").checked === true,
  };
  // ROADMAP 2.4 — cloud rescue (FULL object; the server merges per-key)
  patch.fallback = {
    enabled: $("cfg-fallback-on").checked === true,
    baseURL: $("cfg-fallback-url").value.trim(),
    apiKey: $("cfg-fallback-key").value.trim(),
    model: $("cfg-fallback-model").value.trim(),
  };
  // REASONING CONTROLLER — the selected level rides the config patch
  const rActive = document.querySelector("#cfg-reasoning button.active");
  if (rActive) patch.reasoning = { level: rActive.getAttribute("data-v") };
  // OPT-IN SUBAGENTS & MULTI-AGENT
  const subActive = document.querySelector("#cfg-subagents-mode .subagent-mode-card.active");
  if (subActive) {
    const mwActive = document.querySelector("#cfg-subagents-maxw button.active");
    patch.subagents = {
      mode: subActive.getAttribute("data-v") || "explorer",
      maxWorkers: mwActive && mwActive.getAttribute("data-v") === "3" ? 3 : 2,
      isolateWorktrees: $("cfg-subagents-wt") ? $("cfg-subagents-wt").checked === true : true,
      reviewerReadOnly: $("cfg-subagents-revro") ? $("cfg-subagents-revro").checked === true : true,
    };
  }
  // PLUGIN SYSTEM — FULL explicit allow array + workflowsEnabled + allowSkills
  const boxes = document.querySelectorAll("#cfg-plugins-list input[type=checkbox][data-name]");
  const wfBox = document.querySelector('#cfg-plugins-list input[type=checkbox][data-workflows="1"]');
  const skBoxes = document.querySelectorAll("#cfg-skills-list input[type=checkbox][data-skill]");
  if (boxes.length || wfBox || skBoxes.length) {
    patch.plugins = {
      enabled: true,
      ...(boxes.length ? { allow: Array.from(boxes).filter((b) => b.checked).map((b) => b.getAttribute("data-name")) } : {}),
      ...(wfBox ? { workflowsEnabled: wfBox.checked === true } : {}),
      ...(skBoxes.length ? { allowSkills: Array.from(skBoxes).filter((b) => b.checked).map((b) => b.getAttribute("data-skill")) } : {}),
    };
  }

  // did the CONNECTION inputs change? (live model-list refresh trigger)
  const connChanged = patch.baseURL !== undefined && patch.baseURL !== S.config?.baseURL
    || (patch.apiKey !== "" && patch.apiKey !== undefined && patch.apiKey !== S.config?.apiKey)
    || (patch.model !== undefined && patch.model !== S.config?.model);
  const r = await baseFetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...patch, confirmKeyMove: S.keyMoveArmed === true }),
  });
  const saved = await r.json().catch(() => ({}));
  if (saved && saved.ok === false) {
    // F9: the baseURL-host-change gate — the FIRST save is refused with a
    // review message; the user reading it and saving AGAIN arms the confirm.
    // A blind local-API attacker never produces that second save.
    if (/save again to confirm/i.test(String(saved.error || ""))) S.keyMoveArmed = true;
    const st = $("cfg-status");
    if (st) st.textContent = String(saved.error || "save failed").slice(0, 180);
    return;
  }
  if (r.ok) {
    S.keyMoveArmed = false; // a clean save disarms the host-change confirm
    S.config = saved.config;
    // flags straight from the save response (a just-saved key must count as
    // stored IMMEDIATELY — the state poller may lag several seconds)
    S.stateFlags = {
      hasApiKey: saved.hasApiKey === true,
      hasFallbackApiKey: saved.hasFallbackApiKey === true,
      apiKeySealed: saved.apiKeySealed === true,
      dataDirInfo: saved.dataDirInfo || S.stateFlags?.dataDirInfo || null,
    };
    // LIVE MODELS (2026-11-05 user report): the dropdown used to refresh only
    // after leaving/re-entering settings — refresh the moment the endpoint or
    // key changed, plus ONE delayed retry for slow providers (NVIDIA catalog).
    if (connChanged) {
      // refreshModels now renders the model surfaces AND the connection
      // status from one fetch (recheckConnection is an alias of it)
      void refreshModels();
      setTimeout(() => { void refreshModels(); }, 2500);
    }
    $("cfg-status").textContent = I18N[S.lang].saved + " · " + I18N[S.lang].plApplyNote;
    // ONE SYNC (2026-11-05): the pill + header name follow the saved config —
    // the sidebar select/datalist were already refreshed by refreshModels above
    syncModelPill();
    // STAY IN SETTINGS (2026-11-05 user spec): save applies LIVE — the ✓
    // confirmation flashes beside the Save button and the view NEVER resets:
    // no openSettings() re-prefill here (it reset the active section to
    // General AND would wipe redacted-by-design fields mid-typing). The form
    // IS the source of what was just saved.
    flashSaveOk();
  }
}
/** ✓ beside Save — appears, confirms the save, fades away. */
function flashSaveOk() {
  const el = $("save-ok");
  if (!el) return;
  el.classList.add("show");
  clearTimeout(flashSaveOk._t);
  flashSaveOk._t = setTimeout(() => el.classList.remove("show"), 1400);
}
/** LIVE AUTO-SAVE (2026-11-05 user spec): any settings change persists on
 *  its own — no exit/re-enter needed for values to apply. Debounced; the
 *  busy 409 (mid-turn) surfaces in cfg-status honestly. */
let settingsSaveTimer = null;
function scheduleSettingsSave(delay = 900) {
  clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(() => { void saveSettings(); }, delay);
}
function bindSettingsLiveSave() {
  const content = $("settings-content");
  if (!content || content.dataset.livesave) return;
  content.dataset.livesave = "1";
  content.addEventListener("change", (e) => {
    if (e.target && e.target.id === "cfg-data-dir") return;
    if (e.target.closest("#settings-content")) scheduleSettingsSave(400);
  });
  content.addEventListener("input", (e) => {
    if (e.target && e.target.id === "cfg-data-dir") return;
    if (e.target.matches("input,textarea")) scheduleSettingsSave(1200);
  });
  content.addEventListener("click", (e) => {
    if (e.target.closest(".perm-seg button, #cfg-reasoning button")) scheduleSettingsSave(400);
  });
}

function syncDataDirUI(info, customMsg, tone) {
  const inp = $("cfg-data-dir");
  const hint = $("cfg-data-dir-hint");
  const browseBtn = $("btn-browse-data-dir");
  const applyBtn = $("btn-apply-data-dir");
  const resetBtn = $("btn-reset-data-dir");
  if (!inp) return;
  const dict = I18N[S.lang] || I18N.en;
  if (info) {
    if (document.activeElement !== inp) inp.value = info.configured || "";
    inp.placeholder = info.defaultDir || info.effective || "";
  }
  if (browseBtn) browseBtn.classList.toggle("hidden", !(window.canagent && typeof window.canagent.pickFolder === "function"));
  if (hint) {
    hint.className = "data-dir-hint mono" + (tone ? " is-" + tone : "");
    if (customMsg) {
      hint.textContent = customMsg;
    } else if (info && info.effective) {
      const envOver = info.source && info.source.startsWith("env:") && info.source !== "env:LOCALAPPDATA";
      hint.textContent = envOver
        ? `${dict.dataDirActive} ${info.effective} (${dict.dataDirEnvWarn} ${info.source.slice(4)})`
        : `${dict.dataDirActive} ${info.effective}`;
      if (envOver) hint.classList.add("is-warn");
    } else {
      hint.textContent = "";
    }
  }
  if (!inp.dataset.bound) {
    inp.dataset.bound = "1";
    const applyValue = async (nextDir) => {
      const d = I18N[S.lang] || I18N.en;
      try {
        const r = await baseFetch("/api/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dataDir: nextDir }),
        });
        const res = await r.json().catch(() => ({}));
        if (!r.ok || res.ok === false) {
          syncDataDirUI(S.stateFlags?.dataDirInfo || null, String(res.error || "Failed to update data directory"), "err");
          return;
        }
        if (res.config) S.config = res.config;
        if (res.dataDirInfo) {
          S.stateFlags = { ...(S.stateFlags || {}), dataDirInfo: res.dataDirInfo };
          inp.value = res.dataDirInfo.configured || "";
        }
        const msg = res.dataDirEnvShadowed
          ? `${d.dataDirSaved} ${d.dataDirEnvWarn} ${res.dataDirInfo?.source?.slice(4) || "ENV"}`
          : (res.dataDirMigrated ? d.dataDirMigrated : `${d.dataDirSaved} (${res.dataDirInfo?.effective || ""})`);
        syncDataDirUI(res.dataDirInfo || null, msg, res.dataDirEnvShadowed ? "warn" : "ok");
        flashSaveOk();
      } catch (err) {
        syncDataDirUI(S.stateFlags?.dataDirInfo || null, String(err?.message || err), "err");
      }
    };
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); void applyValue(inp.value.trim()); }
    });
    if (applyBtn) applyBtn.onclick = () => { void applyValue(inp.value.trim()); };
    if (resetBtn) resetBtn.onclick = () => { inp.value = ""; void applyValue(""); };
    if (browseBtn) {
      browseBtn.onclick = async () => {
        if (!window.canagent?.pickFolder) return;
        const picked = await window.canagent.pickFolder();
        if (picked) {
          inp.value = picked;
          void applyValue(picked);
        }
      };
    }
  }
}

/* ─── MODEL PICKER (5.4 UX) — one synced dropdown for settings + pill ──
 * opens anchored to `anchor`, lists the full S.models snapshot (plus the
 * configured model even when the catalog omits it), live-filtered; pick →
 * onPick(value). Closes on outside click / Esc / re-click on the anchor. */
/* ─── MODEL · REASONING helpers (user spec 12/11) ────────────
 * The catalog's model ids are plain strings (local gguf paths or provider
 * ids) — everything display-related is DERIVED here: short name, quant
 * badge, Local/API grouping, reasoning-support heuristic. */
function modelDisplayName(id) {
  return String(id).split(/[\\/]/).pop().replace(/\.(gguf|safetensors|bin)$/i, "") || String(id);
}
function modelQuant(id) {
  const m = modelDisplayName(id).match(/\b(IQ\d+[A-Z0-9_]*|Q\d+[_A-Z0-9]*|BF16|F16|F32|FP16|MLX)\b/i);
  return m ? m[1].toUpperCase() : "";
}
function isLocalModelId(id) {
  return /[\\/]/.test(String(id)) || /\.(gguf|safetensors|bin)$/i.test(String(id));
}
function modelSupportsReasoning(id) {
  // Broad coverage across major local & cloud reasoning/thinking model families:
  // Qwen/QwQ, Zhipu GLM-4.5+/5/Z1, OpenAI o1/o3/o4/GPT-5/gpt-oss, Anthropic Claude 3.7+/4,
  // Google Gemini 2.5+/3 & Gemma 4, DeepSeek R1/Reasoner/V3.1+, xAI Grok 3-mini/4,
  // Moonshot Kimi K2, MiniMax M1/M2, Mistral Magistral, NVIDIA Nemotron.
  return /(qwen|qwq|glm[-_.]?(?:4\.[5-9]|[5-9]|z1)|gpt-oss|harmony|\bo[134](?:[-_.]|$)|gpt-5|claude[-_.]?(?:3[.-]7|[4-9]|sonnet-4|opus-4|haiku-4)|gemini[-_.]?(?:2\.5|[3-9])|gemma[-_.]?4|deepseek[-_.]?(?:r\d|reason|v3\.[12])|grok[-_.]?(?:3-mini|[4-9])|kimi[-_.]?k\d|minimax[-_.]?m[12]|magistral|nemotron|seed[-_.]?thinking|thinking|reason)/i.test(String(id));
}
function providerLabel() {
  // hostname only (no port) so "localhost:1234" still matches the local-host
  // check in the group labels — a local LM Studio must never show as "API — localhost"
  try { return new URL(String((S.config && S.config.baseURL) || "")).hostname || ""; } catch { return ""; }
}
const RECENT_MODELS_KEY = "ca-recent-models";
function recentModels() {
  try { const v = JSON.parse(store.get(RECENT_MODELS_KEY) || "[]"); return Array.isArray(v) ? v.slice(0, 3) : []; }
  catch { return []; }
}
function pushRecentModel(m) {
  try {
    const list = recentModels().filter((x) => x !== m);
    list.unshift(m);
    store.set(RECENT_MODELS_KEY, JSON.stringify(list.slice(0, 3)));
  } catch { /* storage unavailable — recents are a nicety, never fatal */ }
}
const REASONING_LEVELS = ["off", "low", "medium", "high"];
function nearestReasoningLevel(saved) {
  if (REASONING_LEVELS.includes(saved)) return saved;
  return "medium"; // unknown value → balanced (off is now a first-class option)
}

/* The MODEL·REASONING popover (opens UPWARD above the pill; a bottom sheet
 * on narrow screens). Two zones: scrollable model area on top, a sticky
 * reasoning segmented control pinned at the bottom. Selecting a model does
 * NOT close — the user tunes effort right after. Esc / outside click close.
 * Also reused by the Settings browse button (closeOnPick there). */
function openModelPicker(anchor, onPick, opts = {}) {
  const picker = $("model-picker");
  if (!picker || !anchor) return;
  if (!picker.classList.contains("hidden") && picker._anchor === anchor) {
    // LISTENER-LEAK FIX (deep dive 2026-11-15): the old early-return left the
    // previous open's document capture listeners attached (one mousedown+keydown
    // pair leaked per open/close cycle). Route the toggle through the closer.
    if (typeof picker._close === "function") picker._close();
    else picker.classList.add("hidden");
    return;
  }
  // final-audit 4 P3: RE-OPEN WITH A DIFFERENT ANCHOR — the toggle above only
  // fires for the SAME anchor; opening under anchor B while open under anchor
  // A rebuilt the picker and overwrote _close, leaving the old capture pair
  // attached until the next outside click. Close any previous open first.
  if (typeof picker._close === "function") picker._close();
  const closeOnPick = !!opts.closeOnPick;
  picker._anchor = anchor;
  picker.innerHTML = "";
  picker.classList.remove("mp-sheet");

  const t = I18N[S.lang];
  const filter = document.createElement("input");
  filter.className = "mp-filter";
  filter.placeholder = t.pickerFilter || "filter…";
  filter.spellcheck = false;
  const listBox = document.createElement("div");
  listBox.className = "mp-body";
  const foot = document.createElement("div");
  foot.className = "mp-foot";

  let cur = String((S.config && S.config.model) || "");
  let activeIdx = -1;
  let itemButtons = [];

  // sticky reasoning zone (composer only — settings browse stays a plain list)
  let segButtons = [], descEl = null;
  let reasoningZone = null;
  if (opts.withReasoning) {
    reasoningZone = document.createElement("div");
    reasoningZone.className = "mp-reasoning";
    reasoningZone.innerHTML =
      `<div class="mpr-label">${esc(t.reasoningLabel)}</div>` +
      `<div class="mpr-seg">${REASONING_LEVELS.map((l) =>
        `<button class="mpr-btn" data-l="${l}">${l[0].toUpperCase() + l.slice(1)}</button>`).join("")}</div>` +
      `<div class="mpr-desc"></div>` +
      `<div class="mpr-none hidden">${esc(t.noReasoning)}</div>`;
  }

  const reasonLevel = () => nearestReasoningLevel((S.config && S.config.reasoning && S.config.reasoning.level) || "medium");
  const renderReasoning = () => {
    if (!reasoningZone) return;
    const supported = modelSupportsReasoning(cur);
    const lvl = nearestReasoningLevel((S.config && S.config.reasoning && S.config.reasoning.level) || "medium");
    reasoningZone.querySelector(".mpr-none").classList.toggle("hidden", supported);
    segButtons = [...reasoningZone.querySelectorAll(".mpr-btn")];
    segButtons.forEach((b) => {
      const l = b.dataset.l;
      b.classList.toggle("active", supported && l === lvl);
      b.classList.toggle("dim", !supported);
      b.disabled = !supported;
      b.onclick = async (e) => {
        e.stopPropagation();
        await quickSave({ reasoning: { level: l } });
        renderReasoning();
      };
      b.onkeydown = (e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const i = segButtons.indexOf(document.activeElement);
          const next = (i + (e.key === "ArrowRight" ? 1 : -1) + segButtons.length) % segButtons.length;
          segButtons[next].focus();
        }
      };
    });
    descEl = reasoningZone.querySelector(".mpr-desc");
    const descKey = { off: "reasoningDescOff", low: "reasoningDescLow", medium: "reasoningDescMedium", high: "reasoningDescHigh" }[lvl];
    descEl.textContent = supported ? `${lvl[0].toUpperCase() + lvl.slice(1)} — ${t[descKey]}` : "";
  };

  const skeleton = () => {
    listBox.innerHTML = "";
    for (let i = 0; i < 4; i++) {
      const s = document.createElement("div");
      s.className = "mp-skel-row";
      listBox.appendChild(s);
    }
  };

  const render = (q) => {
    listBox.innerHTML = "";
    activeIdx = -1;
    itemButtons = [];
    const ql = (q || "").trim().toLowerCase();
    const models = (Array.isArray(S.models) && S.models.length ? S.models.slice() : []);
    if (cur && !models.includes(cur)) models.unshift(cur);

    const match = (m) => !ql ||
      modelDisplayName(m).toLowerCase().includes(ql) ||
      String(m).toLowerCase().includes(ql) ||
      providerLabel().toLowerCase().includes(ql) ||
      modelQuant(m).toLowerCase().includes(ql);

    // groups: Local first, then API — <provider host>
    const groups = [];
    const locals = models.filter(isLocalModelId).filter(match);
    const apis = models.filter((m) => !isLocalModelId(m)).filter(match);
    if (locals.length) groups.push({ label: t.groupLocal, items: locals });
    if (apis.length) {
      const host = providerLabel();
      const isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|.*\.local)$/i.test(host);
      groups.push({ label: host && !isLocalHost ? `${t.groupApi} — ${host}` : t.groupApi, items: apis });
    }

    // Recent — last 3 used models, top of the list while not filtering
    if (!ql) {
      const rec = recentModels().filter((m) => models.includes(m)).slice(0, 3);
      if (rec.length) {
        const sec = document.createElement("div");
        sec.className = "mp-group";
        sec.innerHTML = `<div class="mp-group-label">${esc(t.recentLabel)}</div>`;
        for (const m of rec) sec.appendChild(makeItem(m));
        listBox.appendChild(sec);
      }
    }
    for (const g of groups) {
      if (!g.items.length) continue; // empty groups stay hidden
      const sec = document.createElement("div");
      sec.className = "mp-group";
      sec.innerHTML = `<div class="mp-group-label">${esc(g.label)}</div>`;
      for (const m of g.items) sec.appendChild(makeItem(m));
      listBox.appendChild(sec);
    }
    if (!itemButtons.length) {
      listBox.innerHTML = `<div class="mp-empty">${esc(t.noModelsMatch)}</div>`;
    }
    const total = itemButtons.length;
    foot.querySelector(".mp-count").textContent = t.modelsCount ? t.modelsCount(total) : `${total}`;
    function makeItem(m) {
      const b = document.createElement("button");
      b.className = "mp-item" + (m === cur ? " current" : "");
      const name = modelDisplayName(m);
      const sub = isLocalModelId(m) ? String(m) : providerLabel();
      const quant = modelQuant(m);
      b.innerHTML =
        `<span class="mp-item-main">` +
        `<span class="mp-name">${esc(name)}</span>` +
        (sub && sub !== name ? `<span class="mp-sub" title="${escAttr(m)}">${esc(sub)}</span>` : "") +
        `</span>` +
        (quant ? `<span class="mp-quant mono">${esc(quant)}</span>` : "") +
        `<span class="mp-check">✓</span>`;
      b.onclick = () => pick(m);
      b.onmouseenter = () => setActive(itemButtons.indexOf(b));
      listBox.appendChild(b);
      itemButtons.push(b);
      return b;
    }
  };

  const setActive = (i) => {
    if (!itemButtons.length) return;
    activeIdx = Math.max(0, Math.min(itemButtons.length - 1, i));
    itemButtons.forEach((b, j) => b.classList.toggle("kb-active", j === activeIdx));
    itemButtons[activeIdx].scrollIntoView({ block: "nearest" });
  };

  const pick = (m) => {
    cur = m;
    pushRecentModel(m);
    onPick(m); // quickSave → syncModelPill/syncReasoningPill update the pill live
    render(filter.value);
    renderReasoning();
    if (closeOnPick) close();
  };

  // foot: match count + refresh (with skeleton while loading)
  foot.innerHTML =
    `<span class="mp-count"></span>` +
    `<button class="mp-refresh">${esc(t.refreshModels)}</button>`;
  foot.querySelector(".mp-refresh").onclick = async () => {
    skeleton();
    await refreshModels();
    render(filter.value);
    renderReasoning();
    if (S.modelsError) listBox.innerHTML = `<div class="mp-error">${esc(S.modelsError)}</div>`;
  };

  filter.oninput = () => render(filter.value);
  filter.onkeydown = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive(activeIdx < 0 ? 0 : activeIdx + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(activeIdx < 0 ? 0 : activeIdx - 1); }
    else if (e.key === "Enter") { e.preventDefault(); const b = itemButtons[activeIdx >= 0 ? activeIdx : 0]; if (b) b.click(); }
    else if (e.key === "Tab" && segButtons.length) { e.preventDefault(); segButtons[0].focus(); }
  };

  if ((S.models || []).length > 6) picker.append(filter); // filter only when the list is long
  picker.append(listBox, foot);
  if (reasoningZone) picker.append(reasoningZone);

  picker.classList.remove("hidden");
  renderReasoning();
  render("");
  const r = anchor.getBoundingClientRect();
  const narrow = window.innerWidth <= 640;
  if (narrow) {
    picker.classList.add("mp-sheet"); // mobile: bottom sheet, CSS positions it
    picker.style.left = ""; picker.style.top = "";
  } else {
    picker.style.visibility = "hidden";
    picker.style.left = "0px"; picker.style.top = "0px";
    const pw = picker.offsetWidth, ph = picker.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - pw - 8, r.right - pw));
    // OPEN UPWARD (user spec) — fall below only when there is no headroom
    const top = (r.top > ph + 12) ? (r.top - ph - 6) : Math.max(8, Math.min(window.innerHeight - ph - 8, r.bottom + 6));
    picker.style.left = left + "px";
    picker.style.top = top + "px";
    picker.style.visibility = "";
  }
  filter.focus();
  const close = () => {
    picker.classList.add("hidden");
    picker._close = null;
    document.removeEventListener("mousedown", onDoc, true);
    document.removeEventListener("keydown", onKey, true);
  };
  picker._close = close; // the anchor-toggle path closes through this — no listener leak
  const onDoc = (e) => {
    if (picker.contains(e.target) || anchor.contains(e.target)) return;
    close();
  };
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  setTimeout(() => {
    document.addEventListener("mousedown", onDoc, true);
    document.addEventListener("keydown", onKey, true);
  }, 0);
}

async function quickSave(patch) {
  const r = await baseFetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (r.ok) {
    S.config = (await r.json()).config;
    // LIVE SYNC (2026-11-05): a model picked in the sidebar must move the
    // composer pill + header name at the same instant (no exit/re-enter)
    syncModelPill();
    syncReasoningPill();
  }
}

/* ─── workspace ────────────────────────────────────────────── */
async function chooseFolder() {
  closeSettings();
  let dir = null;
  try {
    dir = await window.canagent?.pickFolder();
  } catch (e) {
    console.error("pickFolder failed: " + e.message);
  }
  if (!dir) return; // cancelled or API unavailable
  const r = await baseFetch("/api/workspace", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dir }),
  });
  const j = await r.json();
  if (j.ok) {
    $("workspace-path").textContent = j.cwd.split(/[\\/]/).filter(Boolean).pop() || j.cwd;
    $("workspace-path").title = j.cwd;
    $("settings-cwd").textContent = j.cwd;
    const tc2 = $("top-cwd"); // removed (tagline) — null-safe
    if (tc2) tc2.textContent = j.cwd;
    S.cwdChosen = true; // persists in canagent.config.json across restarts
    chat.innerHTML = "";
    tlReset(); // fresh workspace → fresh timeline state
    S.activeSession = null;
    refreshSessions();
    void refreshFiles(); // new workspace → new file panel
    closeFileViewer();
    treeExpanded.clear();
    treeExpanded.add("");
    lastTreeSig = "";
    void refreshTree({ force: true });
    void syncUndoState(); // new workspace → a fresh (baseline-only) repo
    addDim("📂 workspace: " + j.cwd);
  } else {
    addDim("⚠ " + (j.error || "invalid folder"));
  }
}

/* ═══════════ Session Replay (ROADMAP 2.2) ═══════════
 * Plays a recorded telemetry JSONL turn inside its own modal — deliberately
 * NOT through handleEvent(): that pipeline mutates the live chat state, while
 * replay must never touch the current conversation. */

const RP = { events: [], rows: [], idx: 0, playing: false, timer: null };

/* ─── Workflow runs center (ROADMAP: workflows UI) ─────────────────────
 * One modal listing EVERY run the engine knows (not just this chat's live
 * cards): status chips, detail pane with phases/logs/artifacts/result and a
 * Stop button for a run the user wants killed without asking the agent. */
const WFC = { timer: null, selected: null };

const WFC_STATUS_CLASS = { completed: "ok", errored: "bad", "waiting-hole": "wait", "waiting-question": "wait" };

function wfcTime(iso) {
  try { return new Date(iso).toLocaleTimeString(S.lang === "ar" ? "ar-EG" : "en-GB", { hour: "2-digit", minute: "2-digit" }); }
  catch { return String(iso).slice(11, 16); }
}

async function openWorkflowCenter() {
  $("wfcenter-overlay").classList.remove("hidden");
  trapFocusOn($("wfcenter-overlay")); // UX 1.0 a11y
  WFC.selected = null;
  wfcShowList();
  await wfcRefresh();
  clearInterval(WFC.timer);
  WFC.timer = setInterval(() => {
    if ($("wfcenter-overlay").classList.contains("hidden")) { clearInterval(WFC.timer); WFC.timer = null; return; }
    wfcRefresh();
  }, 2500);
}

function closeWorkflowCenter() {
  $("wfcenter-overlay").classList.add("hidden");
  clearInterval(WFC.timer);
  WFC.timer = null;
  restoreFocus();
}

function wfcShowList() {
  $("wfc-detail").classList.add("hidden");
  $("wfc-list").classList.remove("hidden");
}

function wfcChip(status) {
  const chip = document.createElement("span");
  chip.className = "wfc-chip " + (WFC_STATUS_CLASS[status] ?? "run");
  chip.textContent = status;
  return chip;
}

async function wfcRefresh() {
  let runs = [];
  try {
    const r = await baseFetch("/api/workflows");
    runs = (await r.json()).runs || [];
  } catch { return; } // transient — the poller retries
  const list = $("wfc-list");
  if ($("wfc-detail") && !$("wfc-detail").classList.contains("hidden")) {
    // detail open: refresh its content in place (keeps the selection stable)
    if (WFC.selected) wfcShowDetail(WFC.selected, true);
    return;
  }
  list.innerHTML = "";
  if (!runs.length) {
    list.innerHTML = `<div class="panel-empty">${esc(I18N[S.lang].wfcEmpty)}</div>`;
    return;
  }
  for (const run of runs) {
    const row = document.createElement("button");
    row.className = "wfc-row" + (run.status === "running" ? " live" : "");
    row.innerHTML =
      `<div class="wfc-row-head"><span class="wfc-name"></span><span class="wfc-when mono"></span></div>` +
      `<div class="wfc-row-sub"></div>`;
    row.querySelector(".wfc-name").textContent = run.name;
    row.querySelector(".wfc-when").textContent = wfcTime(run.createdAt);
    const sub = row.querySelector(".wfc-row-sub");
    sub.appendChild(wfcChip(run.status));
    if (run.currentPhase) {
      const ph = document.createElement("span");
      ph.className = "wfc-phase-on";
      ph.textContent = "▶ " + run.currentPhase;
      sub.appendChild(ph);
    }
    if (run.resumedFrom) {
      const rm = document.createElement("span");
      rm.className = "wfc-resumed";
      rm.textContent = "↻ " + run.resumedFrom;
      sub.appendChild(rm);
    }
    row.onclick = () => { WFC.selected = run.id; wfcShowDetail(run.id); };
    list.appendChild(row);
  }
}

async function wfcShowDetail(id, silentRefresh = false) {
  let snap;
  try {
    const r = await baseFetch("/api/workflows/" + encodeURIComponent(id));
    snap = (await r.json()).run;
  } catch { return; }
  if (!snap) { WFC.selected = null; wfcShowList(); return; }
  const d = $("wfc-detail");
  d.innerHTML = "";
  d.classList.remove("hidden");
  $("wfc-list").classList.add("hidden");

  const head = document.createElement("div");
  head.className = "wfc-row-head";
  const back = document.createElement("button");
  back.className = "icon-btn";
  back.textContent = "←";
  back.title = "back";
  back.onclick = () => { WFC.selected = null; wfcShowList(); wfcRefresh(); };
  const nm = document.createElement("span");
  nm.className = "wfc-name";
  nm.textContent = snap.name;
  head.append(back, nm, wfcChip(snap.status));
  d.appendChild(head);

  const idLine = document.createElement("div");
  idLine.className = "wfc-id mono";
  idLine.textContent = snap.id;
  d.appendChild(idLine);

  if (snap.phases?.length) {
    const ph = document.createElement("div");
    ph.className = "wf-phases";
    for (const p of snap.phases) {
      const chip = document.createElement("span");
      chip.className = "wf-phase" + (p === snap.currentPhase ? " on" : "");
      chip.textContent = p;
      ph.appendChild(chip);
    }
    d.appendChild(ph);
  }
  if (snap.waitingHole) {
    const note = document.createElement("div");
    note.className = "wf-hole";
    note.textContent = `⏸ hole: ${snap.waitingHole.name} (${snap.waitingHole.holeId})`;
    d.appendChild(note);
  }
  if (snap.pendingQuestion) {
    const note = document.createElement("div");
    note.className = "wf-hole";
    note.textContent = `❓ ${snap.pendingQuestion.question} (${snap.pendingQuestion.questionId})`;
    d.appendChild(note);
  }
  if (snap.logs?.length) {
    const logs = document.createElement("pre");
    logs.className = "wf-logs";
    logs.textContent = snap.logs.slice(-12).join("\n");
    d.appendChild(logs);
  }
  if (snap.artifacts?.length) {
    const arts = document.createElement("div");
    for (const a of snap.artifacts) {
      const line = document.createElement("div");
      line.className = "wfc-art-line";
      line.textContent = `${a.primary ? "★ " : ""}${a.id} — ${a.kind}${a.title ? `: ${a.title}` : ""}`;
      arts.appendChild(line);
    }
    d.appendChild(arts);
  }
  if (snap.error) {
    const err = document.createElement("pre");
    err.className = "wf-err";
    err.textContent = snap.error;
    d.appendChild(err);
  } else if (snap.result !== undefined && snap.result !== null) {
    const res = document.createElement("pre");
    res.className = "wf-res";
    res.textContent = JSON.stringify(snap.result, null, 1).slice(0, 4000);
    d.appendChild(res);
  }

  const st = String(snap.status);
  if (st === "running" || st === "waiting-hole" || st === "waiting-question") {
    const stop = document.createElement("button");
    stop.className = "btn btn-danger btn-sm";
    stop.textContent = I18N[S.lang].wfcStop;
    stop.onclick = async () => {
      stop.disabled = true;
      try {
        await baseFetch("/api/workflows/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
      } catch { /* refresh will show the truth */ }
      wfcShowDetail(id, true);
    };
    d.appendChild(stop);
  }
}

async function openReplay() {
  $("replay-overlay").classList.remove("hidden");
  trapFocusOn($("replay-overlay")); // UX 1.0 a11y
  const list = $("rp-list");
  list.innerHTML = `<div class="panel-empty">${esc(I18N[S.lang].replayLoading)}</div>`;
  try {
    const r = await baseFetch("/api/telemetry/list");
    const { turns } = await r.json();
    if (!turns || !turns.length) {
      list.innerHTML = `<div class="panel-empty">${esc(I18N[S.lang].replayEmpty)}</div>`;
      return;
    }
    list.innerHTML = `<div class="rp-hint">${esc(I18N[S.lang].replayTurnList)}</div>`;
    for (const t of turns) {
      const card = document.createElement("div");
      card.className = "rp-turn";
      const badge = t.outcome === "completed" ? "ok" : (t.outcome === "incomplete" ? "warn" : "bad");
      card.innerHTML = `
        <div class="rp-turn-head">
          <span class="mono">${esc(t.file.replace(/^turn-/, "").replace(/\.jsonl$/, ""))}</span>
          <span class="rp-badge ${badge}">${esc(String(t.outcome ?? "?"))}</span>
        </div>
        <div class="rp-turn-meta mono">⏱ ${t.wallMs ? Math.round(t.wallMs / 1000) + "s" : "—"} • ⟳ ${t.rounds} • 🛠 ${t.tools} • ✕ ${t.errors}${t.session ? " • " + esc(t.session) : ""}</div>`;
      card.onclick = () => loadReplayTurn(t.file);
      list.appendChild(card);
    }
  } catch {
    list.innerHTML = `<div class="panel-empty">⚠ list failed</div>`;
  }
}

async function loadReplayTurn(file) {
  const r = await baseFetch("/api/telemetry/turn?file=" + encodeURIComponent(file));
  if (!r.ok) return;
  const { events } = await r.json();
  rpPause();
  RP.events = Array.isArray(events) ? events : [];
  RP.idx = 0;
  const list = $("rp-list");
  list.innerHTML = "";
  RP.rows = RP.events.map((ev) => {
    const row = rpRow(ev);
    row.classList.add("rp-hidden");
    list.appendChild(row);
    return row;
  });
  $("rp-scrub").max = String(Math.max(0, RP.events.length - 1));
  $("rp-scrub").value = "0";
  rpShow(0);
}

const RP_ICONS = { "round-start": "⟳", "tool-start": "🛠", "tool-status": "…", "tool-done": "✓", "tool-error": "✕", warn: "⚠", "approval-request": "🔒", steer: "↪", fatal: "⛔", done: "■", usage: "📊" };

function rpRow(ev) {
  const row = document.createElement("div");
  const t = typeof ev.ts === "number" ? (ev.ts / 1000).toFixed(1) + "s" : "";
  const head = `<span class="rp-t mono">${t}</span>`;
  if (ev.type === "assistant-round") {
    row.className = "rp-card";
    const think = ev.thinking ? `<details class="rp-think"><summary>thinking</summary><pre>${esc(String(ev.thinking))}</pre></details>` : "";
    row.innerHTML = `${head}<div class="rp-md">${mdRender(String(ev.text || ""))}</div>${think}`;
    return row;
  }
  if (ev.type === "turn-meta" || ev.type === "turn-end") {
    row.className = "rp-row rp-sys";
    const d = ev.type === "turn-end"
      ? `■ turn-end — outcome=${esc(String(ev.outcome ?? "?"))} • ${ev.rounds} rounds • ${ev.tools} tools • ${Math.round((ev.wallMs || 0) / 1000)}s`
      : `■ turn start — ${esc(String(ev.task || "").slice(0, 90))}`;
    row.innerHTML = head + `<span class="rp-msg mono">${d}</span>`;
    return row;
  }
  const kind = ev.type === "tool-error" || ev.type === "fatal" ? " bad" : ev.type === "warn" ? " warn" : ev.type === "done" ? " done" : "";
  row.className = "rp-row" + kind;
  let msg = "";
  if (ev.type === "tool-start") msg = `${ev.name} ${typeof ev.args === "string" ? ev.args : JSON.stringify(ev.args ?? {})}`;
  else if (ev.type === "tool-status") msg = ev.msg || "";
  else if (ev.type === "tool-error") msg = ev.error || "";
  else if (ev.type === "tool-done") msg = `done${ev.meta ? " — " + JSON.stringify(ev.meta).slice(0, 80) : ""}`;
  else if (ev.type === "round-start") msg = "round";
  else if (ev.type === "warn") msg = ev.msg || "";
  else if (ev.type === "fatal") msg = ev.error || "";
  else if (ev.type === "done") msg = `outcome=${ev.outcome ?? "?"}${ev.stopped ? " (stopped)" : ""}`;
  else if (ev.type === "usage") msg = `req=${ev.requests} in=${ev.tokensIn} out=${ev.tokensOut}`;
  else if (ev.type === "steer") msg = ev.text || "";
  else if (ev.type === "approval-request") msg = `${ev.kind} ${ev.summary || ""}`;
  else msg = JSON.stringify(ev).slice(0, 120);
  row.innerHTML = head + `<span class="rp-ic">${RP_ICONS[ev.type] || "•"}</span><span class="rp-msg mono">${esc(String(msg)).slice(0, 300)}</span>`;
  return row;
}

function rpShow(i) {
  if (!RP.events.length) return;
  RP.idx = Math.max(0, Math.min(i, RP.events.length - 1));
  RP.rows.forEach((r, k) => r.classList.toggle("rp-hidden", k > RP.idx));
  $("rp-scrub").value = String(RP.idx);
  $("rp-pos").textContent = `${RP.idx + 1}/${RP.events.length}`;
  const last = RP.rows[RP.idx];
  if (last) last.scrollIntoView({ block: "nearest" });
}

// Playback pacing: 1× follows real event gaps (capped 1.6s so silent minutes
// don't stall the show), 8× compresses them, MAX reveals everything at once.
function rpGapMs(i) {
  const speed = $("rp-speed").value;
  if (speed === "max") return 0;
  const a = RP.events[i]?.ts ?? 0;
  const b = RP.events[i + 1]?.ts ?? a;
  return Math.min(Math.max(b - a, 120), 1600) / (speed === "8" ? 8 : 1);
}

function rpPlay() {
  if (RP.playing || !RP.events.length) return;
  RP.playing = true;
  $("rp-play").textContent = "⏸";
  const step = () => {
    if (!RP.playing || RP.idx >= RP.events.length - 1) { rpPause(); return; }
    const delay = rpGapMs(RP.idx);
    RP.timer = setTimeout(() => { rpShow(RP.idx + 1); step(); }, delay);
  };
  step();
}

function rpPause() {
  RP.playing = false;
  clearTimeout(RP.timer);
  const btn = $("rp-play");
  if (btn) btn.textContent = "▶";
}

(function bindReplay() {
  $("btn-close-replay").onclick = () => { rpPause(); $("replay-overlay").classList.add("hidden"); };
  $("rp-play").onclick = () => (RP.playing ? rpPause() : rpPlay());
  $("rp-back").onclick = () => { rpPause(); rpShow(RP.idx - 1); };
  $("rp-fwd").onclick = () => { rpPause(); rpShow(RP.idx + 1); };
  $("rp-scrub").oninput = (e) => { rpPause(); rpShow(Number(e.target.value)); };
})();

/* ─── UX 2.0 — modern top-center toasts + styled confirm ────────────── */
function toastIcon(kind) {
  if (kind === "success") return '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5 6.5 11.5 12.5 5"/></svg>';
  if (kind === "error") return '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
  if (kind === "warn") return '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5 14 13H2L8 2.5z"/><path d="M8 6.5v3M8 11.2h.01"/></svg>';
  if (kind === "close") return '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';
  return '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8" cy="8" r="5.5"/><path d="M8 7.5v3.2M8 5.3h.01"/></svg>';
}

function toast(msg, kind = "info", ms = 4500, opts = null) {
  let root = document.getElementById("toast-root");
  if (!root) { root = document.createElement("div"); root.id = "toast-root"; document.body.appendChild(root); }
  const t = document.createElement("div");
  const safeKind = (kind === "success" || kind === "error" || kind === "warn" || kind === "info") ? kind : "info";
  t.className = "toast " + safeKind;
  if (ms > 0) t.style.setProperty("--toast-ms", `${ms}ms`);
  t.innerHTML =
    `<span class="t-ico">${toastIcon(safeKind)}</span>` +
    `<span class="t-msg">${esc(msg)}</span>` +
    (opts?.actionLabel ? `<button type="button" class="t-action">${esc(opts.actionLabel)}</button>` : "") +
    `<button type="button" class="t-close" aria-label="Close">${toastIcon("close")}</button>` +
    (ms > 0 ? `<div class="t-bar"></div>` : "");
  let timer = null;
  const dismiss = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (t.classList.contains("toast-out")) return;
    t.classList.add("toast-out");
    setTimeout(() => t.remove(), 170);
  };
  t.querySelector(".t-close").onclick = dismiss;
  if (opts?.actionLabel && typeof opts.onAction === "function") {
    t.querySelector(".t-action").onclick = () => {
      dismiss();
      void opts.onAction();
    };
  }
  root.appendChild(t);
  if (ms > 0) timer = setTimeout(dismiss, ms);
  return t;
}
function confirmDialog(msgKey) {
  return new Promise((resolve) => {
    const ov = $("confirm-overlay");
    $("confirm-msg").textContent = I18N[S.lang][msgKey] || msgKey;
    ov.classList.remove("hidden");
    trapFocusOn(ov);
    const done = (v) => { ov.classList.add("hidden"); $("confirm-yes").onclick = null; $("confirm-no").onclick = null; restoreFocus(); resolve(v); };
    $("confirm-yes").onclick = () => done(true);
    $("confirm-no").onclick = () => done(false);
  });
}

/* ─── UX 1.0 — connection banner ────────────────────────────────────── */
function showConnBanner(show, msg) {
  const b = $("conn-banner");
  if (!b) return;
  b.classList.toggle("hidden", !show);
  if (msg) $("conn-banner-msg").textContent = msg;
}

/* ─── UX 1.0 — a11y: focus management for modals ────────────────────── */
let lastFocused = null;
function trapFocusOn(overlay) {
  lastFocused = document.activeElement;
  const first = overlay.querySelector("button, input, select, [tabindex]");
  if (first) first.focus();
}
function restoreFocus() { if (lastFocused) { try { lastFocused.focus(); } catch {} lastFocused = null; } }

/* ─── UX 1.0 — chrome: titlebar, sidebar collapse, shortcuts ────────── */
(function bindChrome() {
  $("btn-conn-retry").onclick = () => recheckConnection();
  const winApi = window.canagent?.win;
  if (!winApi) {
    document.body.classList.add("no-chrome"); // browser mode — no window to control
  } else {
    $("win-min").onclick = () => winApi.minimize();
    $("win-max").onclick = () => winApi.toggleMaximize();
    $("win-close").onclick = () => winApi.close();
    try {
      winApi.isMaximized?.().then((max) => $("win-max").classList.toggle("active", !!max));
      winApi.onMaximizeChange?.((max) => $("win-max").classList.toggle("active", !!max));
    } catch { /* optional */ }
  }

  const sb = $("sidebar");
  const applyCollapsed = (c) => {
    sb.classList.toggle("collapsed", c);
    store.set("ca-sidebar-collapsed", c ? "1" : "");
  };
  applyCollapsed(store.get("ca-sidebar-collapsed") === "1");
  $("btn-sidebar-collapse").onclick = () => applyCollapsed(!sb.classList.contains("collapsed"));

  // ONE unified keyboard handler (replaces the two scattered Escape handlers)
  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "n") { e.preventDefault(); $("btn-new-chat").click(); }
    else if (mod && e.key.toLowerCase() === "b") { e.preventDefault(); $("btn-sidebar-collapse").click(); }
    else if (mod && e.key === ",") { e.preventDefault(); $("btn-settings").click(); }
    else if (e.key === "Escape") {
      if (browserFullscreen) setBrowserFullscreen(false);
      else if (!$("replay-overlay").classList.contains("hidden")) { rpPause(); $("replay-overlay").classList.add("hidden"); }
      else if (!$("wfcenter-overlay").classList.contains("hidden")) closeWorkflowCenter();
      else if (!$("settings-overlay").classList.contains("hidden")) closeSettings();
    }
  });
})();
