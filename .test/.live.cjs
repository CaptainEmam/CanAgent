/* LIVE end-to-end: real Agent vs real KoboldCpp gpt-oss — the exact task
   that produced "Model returned an empty response" before the fix */
const fs = require("fs");
const { Agent } = require("../dist/agent/agent.js");
const { loadConfig } = require("../dist/config.js");

const WS = require("path").join(__dirname, ".live-ws");
fs.mkdirSync(WS, { recursive: true });

const cfg = loadConfig();
cfg.workspace = WS;
cfg.maxIterations = 8;

const ui = {
  assistantStreamStart() {
    const s = { onDelta: (d) => process.stdout.write(d), end() {} };
    console.log("\n[stream start]");
    return s;
  },
  toolStarted(n, a) { console.log("\n[tool] " + n + " " + JSON.stringify(a).slice(0, 140)); },
  toolStatus(n, m) { if (m) console.log("  … " + String(m).slice(0, 80)); },
  toolDone(n) { console.log("[done] " + n); },
  toolError(n, e) { console.log("[ERROR] " + n + " — " + String(e).slice(0, 200)); },
  warns: [],
  warn(m) { this.warns.push(m); console.log("[warn] " + m); },
  approveTool: async () => true,
  renderMarkdown() {},
};

(async () => {
  process.chdir(WS); // relative tool paths must land in the scratch workspace
  const a = new Agent(cfg, ui);
  console.log("model:", cfg.model, "| nativeTools:", a.nativeTools);
  await a.run("اكتبلى كود بايثون من 10 اسطر واحفظه فى ملف ten_lines.py وشغّله للتأكد");
  console.log("\n\n=== RESULT ===");
  const py = fs.existsSync(WS + "/hello.py");
  const content = py ? fs.readFileSync(WS + "/hello.py", "utf8") : "";
  console.log("hello.py created:", py);
  if (py) console.log("content:\n" + content);
  const hist = a.visibleMessages();
  const ranBash = hist.some((m) => m.role === "user" && m.content.includes("<mresult tool=\"bash\"") && m.content.includes("Hello World"));
  console.log("bash ran & produced Hello World:", ranBash);
  console.log("warns:", ui.warns.length ? ui.warns.join(" | ") : "(none)");
})().catch((e) => { console.error("LIVE-ERR", e); process.exit(1); });
