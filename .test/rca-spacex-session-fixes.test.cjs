/**
 * Regression suite for the 5 SpaceX Session RCA fixes:
 *  1) Append guidance: native_prompt documents `write({ path, content, append: true })`,
 *     and `edit` missing/duplicate-oldString errors on large append attempts suggest `append: true`.
 *  2) HTML completeness & sibling JS/CSS wiring in checkMutatedFilesStaticHealth:
 *     - catches truncated HTML missing `</body>`/`</html>`
 *     - catches unlinked client `app.js` / `styles.css`
 *     - zero false positives when properly linked, imported via ES module, or Node/server scripts.
 *  3) Soft `read` preview >800 lines: returns head(220)+tail(80) without hard `ERROR: REFUSED`.
 *  4) No false ChurnBreaker / Reflection Gate during progressive file build after a truncation.
 *  5) WIRE_COMPRESS_TRIGGER_RATIO raised to 0.88 to prevent double KV-cache wipe.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { TOOLS } = require("../dist/tools/index.js");
const { checkMutatedFilesStaticHealth } = require("../dist/tools/diagnostics.js");
const { nativeSystemPrompt } = require("../dist/agent/native_prompt.js");
const { WIRE_COMPRESS_TRIGGER_RATIO } = require("../dist/agent/round-context.js");
const { Agent } = require("../dist/agent/agent.js");
const { setWorkspace, getCwd } = require("../dist/runtime.js");

const readTool = TOOLS.find((t) => t.spec.name === "read");
const editTool = TOOLS.find((t) => t.spec.name === "edit");

let pass = 0;
let fail = 0;
function assert(cond, msg) {
  if (cond) {
    pass++;
    console.log("PASS  " + msg);
  } else {
    fail++;
    console.log("FAIL  " + msg);
  }
}

(async () => {
  const prevCwd = getCwd();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-spacex-rca-"));
  setWorkspace(ws);
  const ctx = { cwd: ws, approve: async () => true };

  try {
    // 1) Append guidance in native_prompt & edit tool error messages
    {
      const prompt = nativeSystemPrompt(ws, "2026-12-08");
      assert(prompt.includes("append: true"), "1a: native_prompt documents write(..., append: true) for long files");
      assert(prompt.includes("</body></html>"), "1b: native_prompt mandates complete HTML closing tags & script/link wiring");

      const htmlPath = path.join(ws, "dup.html");
      fs.writeFileSync(htmlPath, "<section>A</section>\n<section>B</section>\n", "utf8");

      let missingOldErr = "";
      try {
        await editTool.run({ path: "dup.html", newString: "<section>C</section>" }, ctx);
      } catch (e) {
        missingOldErr = String(e.message || e);
      }
      assert(missingOldErr.includes("append: true"), `1c: edit missing oldString suggests write(..., append: true)`);

      let dupOldErr = "";
      try {
        await editTool.run({ path: "dup.html", oldString: "</section>", newString: "</section>\n" + "x".repeat(2000) }, ctx);
      } catch (e) {
        dupOldErr = String(e.message || e);
      }
      assert(dupOldErr.includes("append: true"), `1d: edit duplicate oldString with huge newString suggests write(..., append: true)`);
    }

    // 2) HTML completeness & sibling JS/CSS wiring in checkMutatedFilesStaticHealth
    {
      const env = { detectPython: async () => null, hasRuff: async () => false };

      // 2a: Broken SpaceX-style site (truncated index.html ending at </footer> + unlinked app.js)
      const badDir = path.join(ws, "bad-site");
      fs.mkdirSync(badDir, { recursive: true });
      fs.writeFileSync(
        path.join(badDir, "index.html"),
        `<!DOCTYPE html><html lang="en"><head><link rel="stylesheet" href="styles.css"></head><body><footer>End</footer>\n`,
        "utf8",
      );
      fs.writeFileSync(path.join(badDir, "styles.css"), `body { color: #fff; }\n`, "utf8");
      fs.writeFileSync(path.join(badDir, "app.js"), `document.addEventListener('DOMContentLoaded', () => {});\n`, "utf8");

      const badIssues = await checkMutatedFilesStaticHealth(["index.html", "styles.css", "app.js"], badDir, env);
      assert(
        badIssues.some((s) => s.includes("missing closing") && s.includes("</body>") && s.includes("</html>")),
        `2a: catches truncated HTML missing </body> and </html> (got: ${badIssues.join(" | ")})`,
      );
      assert(
        badIssues.some((s) => s.includes("app.js") && s.includes("NOT linked")),
        `2b: catches unlinked sibling client app.js (got: ${badIssues.join(" | ")})`,
      );
      assert(
        !badIssues.some((s) => s.includes("styles.css")),
        "2c: linked styles.css produces zero false positives",
      );

      // 2d: Clean wired site + ES-module helper + Node server.js -> 0 issues
      const goodDir = path.join(ws, "good-site");
      fs.mkdirSync(goodDir, { recursive: true });
      fs.writeFileSync(
        path.join(goodDir, "index.html"),
        `<!DOCTYPE html><html><head><link rel="stylesheet" href="styles.css"></head><body><h1>OK</h1><script type="module" src="app.js"></script></body></html>\n`,
        "utf8",
      );
      fs.writeFileSync(path.join(goodDir, "styles.css"), `body { margin: 0; }\n`, "utf8");
      fs.writeFileSync(path.join(goodDir, "data.js"), `export const items = [1, 2, 3];\n`, "utf8");
      fs.writeFileSync(path.join(goodDir, "app.js"), `import { items } from './data.js'; console.log(items.length);\n`, "utf8");
      fs.writeFileSync(path.join(goodDir, "server.js"), `const http = require('node:http'); http.createServer().listen(0);\n`, "utf8");

      const goodIssues = await checkMutatedFilesStaticHealth(["index.html", "styles.css", "data.js", "app.js", "server.js"], goodDir, env);
      assert(goodIssues.length === 0, `2d: properly wired HTML + ES module + Node server.js has 0 issues (got: ${goodIssues.join(" | ")})`);
    }

    // 3) Soft read preview for >800 line CSS file (no hard REFUSED)
    {
      const bigCss = path.join(ws, "big.css");
      const lines = Array.from({ length: 915 }, (_, i) => `.c${i + 1} { z-index: ${i + 1}; }`);
      fs.writeFileSync(bigCss, lines.join("\n"), "utf8");
      const res = await readTool.run({ path: "big.css" }, ctx);
      assert(
        res.truncated === true &&
          res.output.includes("   1: .c1") &&
          res.output.includes(" 220: .c220") &&
          res.output.includes(" 915: .c915") &&
          !res.output.includes("REFUSED"),
        "3a: 915-line CSS returns Head(1..220)+Tail(836..915) preview immediately with zero REFUSED error",
      );
    }

    // 4) No false ChurnBreaker / Reflection Gate on progressive build after a truncation
    {
      const buildDir = path.join(ws, "build-no-churn");
      fs.mkdirSync(buildDir, { recursive: true });
      setWorkspace(buildDir);
      const warns = [];
      let reflectionFires = 0;
      const ui = {
        assistantStreamStart: () => ({ onDelta() {}, end() {} }),
        toolStarted() {},
        toolStatus() {},
        toolDone() {},
        toolError() {},
        warn(m) { warns.push(m); },
        approveTool: async () => true,
        renderMarkdown() {},
        reflectionTriggered() { reflectionFires++; },
      };
      const cfg = {
        model: "qwen3-local",
        baseURL: "http://127.0.0.1:8080/v1",
        apiKey: "k",
        nativeTools: true,
        maxIterations: 15,
        requestTimeoutMs: 60_000,
        maxTokens: 8192,
        contextCharLimit: 200_000,
        permissions: { bash: "allow", write: "allow", edit: "allow" },
        autoSession: false,
        workspace: buildDir,
        plugins: { enabled: false },
      };
      const agent = new Agent(cfg, ui);
      const chunk = (tag) => `/* ${tag} */\n` + Array.from({ length: 12 }, (_, i) => `.${tag}-${i} { margin: ${i}px; padding: ${i}px; }`).join("\n") + "\n";
      const replies = [
        { content: "", toolCalls: [{ id: "c1", name: "write", args: { path: "styles.css", content: "/* init */\nbody { margin: 0; }\n" } }] },
        // Truncated giant edit attempt (should NOT poison hadPriorFailure!)
        { content: "", toolCalls: [{ id: "c2", name: "edit", args: { __truncated: true, __rawChars: 24000, path: "styles.css" } }] },
        // 3 consecutive successful progressive-build edits adding >200 chars each
        { content: "", toolCalls: [{ id: "c3", name: "edit", args: { path: "styles.css", oldString: "body { margin: 0; }", newString: "body { margin: 0; }\n" + chunk("sec1") } }] },
        { content: "", toolCalls: [{ id: "c4", name: "edit", args: { path: "styles.css", oldString: ".sec1-11 { margin: 11px; padding: 11px; }", newString: ".sec1-11 { margin: 11px; padding: 11px; }\n" + chunk("sec2") } }] },
        { content: "", toolCalls: [{ id: "c5", name: "edit", args: { path: "styles.css", oldString: ".sec2-11 { margin: 11px; padding: 11px; }", newString: ".sec2-11 { margin: 11px; padding: 11px; }\n" + chunk("sec3") } }] },
        { content: "Built styles.css cleanly.", toolCalls: [] },
      ];
      let ri = 0;
      agent.provider = {
        chatTools: async () => replies[ri++] ?? { content: "Done.", toolCalls: [] },
        resetOneShots() {},
      };
      await agent.run("Create styles.css");
      assert(
        reflectionFires === 0 && !warns.some((w) => w.includes("3 consecutive failed rounds")),
        `4a: progressive CSS build after a truncation fires 0 false ChurnBreaker/Reflection alarms (reflections=${reflectionFires}, warns=${JSON.stringify(warns)})`,
      );
    }

    // 5) KV-cache wire-compress threshold raised to 88%
    {
      assert(WIRE_COMPRESS_TRIGGER_RATIO === 0.88, `5a: WIRE_COMPRESS_TRIGGER_RATIO === 0.88 (got ${WIRE_COMPRESS_TRIGGER_RATIO})`);
    }
  } finally {
    setWorkspace(prevCwd);
    fs.rmSync(ws, { recursive: true, force: true });
  }

  console.log(`\nrca-spacex-session-fixes.test: ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
