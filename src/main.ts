import fs from "node:fs";
import path from "node:path";
import { loadConfig, configPath, describeEnvOverrides, type Config } from "./config";
import { getCwd } from "./runtime";
import { Agent } from "./agent/agent";
import { Tui } from "./ui/tui";
import { OpenAIProvider, ProviderError } from "./providers/openai";
import { ansii as C } from "./ui/ansi";

const { bold, dim, red, green, cyan, gray, reset } = {
  bold: C.bold, dim: C.dim, red: C.red, green: C.green, cyan: C.cyan, gray: C.gray, reset: C.reset,
};

async function main(): Promise<void> {
  // --dir <path>: work on a different project folder (must come first)
  const dirIdx = process.argv.indexOf("--dir");
  if (dirIdx !== -1 && process.argv[dirIdx + 1]) {
    const target = path.resolve(process.argv[dirIdx + 1]);
    try {
      const stat = await fs.promises.stat(target);
      if (!stat.isDirectory()) throw new Error("not a directory");
      process.chdir(target);
    } catch {
      console.error(`${red}✗ --dir: not a valid folder: ${target}${reset}`);
      console.error(`${gray}  The folder must already exist. Example: canagent.cmd --dir "D:\\projects\\my-app"${reset}`);
      process.exit(1);
    }
  }

  const cfg = loadConfig();
  // F5: loud, honest boot — environment overrides silently beat the config
  // file (including baseURL, which decides where the conversation goes).
  const envOverride = describeEnvOverrides();
  if (envOverride) console.warn("⚠ " + envOverride);
  const tui = new Tui();
  const agent = new Agent(cfg, tui);
  tui.bind(agent, cfg);

  // DYNAMIC WORKFLOWS — the TUI gets the same runtime wiring as the server:
  // workflow runs persist under .canagent/workflows/ and the tools are usable
  // in --prompt / TUI mode too. Events print as status lines (no web UI here).
  {
    const { workflowEngine } = await import("./workflow/engine");
    const { TOOLS } = await import("./tools");
    workflowEngine.configure({
      tools: TOOLS,
      getCfg: () => cfg,
      getCwd,
      emit: (ev) => {
        const e = ev as Record<string, unknown>;
        if (e.wfEvent === "phase") tui.warn(`▶ workflow [${e.wfName}] phase: ${e.name}`);
        else if (e.wfEvent === "log") tui.warn(String(e.line));
        else if (e.wfEvent === "hole") tui.warn(`⏸ workflow [${e.wfName}] waiting at hole: ${(e.hole as { name: string }).name}`);
        else if (e.wfEvent === "question") tui.warn(`❓ workflow [${e.wfName}] escalated a question: ${(e.question as { question: string }).question.slice(0, 120)}`);
        else if (e.wfEvent === "done") tui.warn(`■ workflow [${e.wfName}] ${e.errored ? "errored" : e.stopped ? "stopped" : "completed"}`);
      },
    });
    workflowEngine.loadPersisted();
  }

  // --check: connectivity test mode
  if (process.argv.includes("--check")) {
    await check(cfg);
    return;
  }
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    printHelp();
    return;
  }

  // Optional one-shot mode: `agent "fix the bug in src/x.ts"`
  const promptIdx = process.argv.indexOf("--prompt");
  const oneShot =
    promptIdx !== -1 ? process.argv.slice(promptIdx + 1).join(" ") : undefined;

  if (oneShot) {
    // DEEP AUDIT F15: one-shot mode now has an EXIT-CODE CONTRACT (CI can
    // detect failure), a SIGINT handler that runs the real abort path (no
    // orphaned bash children), and an honest empty-prompt error.
    if (!oneShot.trim()) {
      console.error("--prompt requires task text (got an empty string).");
      process.exit(2);
    }
    // the Agent honors an EXTERNAL AbortSignal (same contract the server
    // uses) — SIGINT aborts it so in-flight bash children get killed by the
    // normal teardown instead of being orphaned.
    const runSignal = new AbortController();
    process.on("SIGINT", () => {
      runSignal.abort();
      setTimeout(() => process.exit(130), 1500);
    });
    try {
      await agent.run(oneShot, runSignal.signal);
    } catch {
      process.exit(1);
    }
    const outcome = agent.turnOutcome;
    process.exit(outcome === "completed" ? 0 : 1);
  }

  await tui.start(async (input) => {
    if (await tui.handleCommand(input)) return;
    try {
      await agent.run(input);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("fetch failed") || msg.includes("ECONNREFUSED")) {
        tui.warn(`Cannot reach ${cfg.baseURL}`);
        tui.info(
          `Is your server running? Check "baseURL" in ${configPath()}\n` +
            `  Examples:\n` +
            `    LM Studio : http://localhost:1234/v1\n` +
            `    Ollama    : http://localhost:11434/v1\n` +
            `    Cloud API : https://api.openai.com/v1  (+ apiKey)`,
        );
      } else {
        tui.warn(`Request failed: ${msg.split("\n")[0]}`);
      }
    }
  });
}

async function check(cfg: Config): Promise<void> {
  console.log(`\n${bold}CanAgent — connectivity check${reset}\n`);
  console.log(`  endpoint : ${cyan}${cfg.baseURL}${reset}`);
  console.log(`  model    : ${cyan}${cfg.model}${reset}`);
  console.log(`  config   : ${gray}${configPath()}${reset}\n`);

  const provider = new OpenAIProvider(cfg);
  try {
    const models = await provider.listModels();
    console.log(`  ${green}✓${reset} reachable — ${models.length} model(s):`);
    for (const m of models.slice(0, 20)) console.log(`      ${gray}-${reset} ${m}`);
    if (!models.includes(cfg.model)) {
      console.log(
        `\n  ${red}✗${reset} configured model "${bold}${cfg.model}${reset}" not in list. ` +
          `Set \`model\` in canagent.config.json to one of the above.`,
      );
    } else {
      console.log(`\n  ${green}✓${reset} model configured correctly. Ready to go: ${bold}npm start${reset}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`  ${red}✗${reset} cannot reach ${cfg.baseURL}`);
    if (err instanceof ProviderError && err.status === 404) {
      console.log(`\n  ${gray}Hint: /models not found. Some servers don't implement it — that's fine, try: npm start${reset}`);
    } else {
      console.log(`\n  ${gray}Troubleshooting:${reset}`);
      console.log(`    1. Is the server running? (LM Studio local server / Ollama serve ...)`);
      console.log(`    2. Is baseURL correct in canagent.config.json?`);
      console.log(`       LM Studio → ${dim}http://localhost:1234/v1${reset}`);
      console.log(`       Ollama    → ${dim}http://localhost:11434/v1${reset}`);
      console.log(`       vLLM      → ${dim}http://localhost:8000/v1${reset}`);
      console.log(`       Cloud     → ${dim}https://api.openai.com/v1${reset} + apiKey`);
      console.log(`    3. Then run: ${bold}npm run setup${reset} again.\n`);
    }
    process.exit(1);
  }
}

function printHelp(): void {
  console.log(`
${bold}CanAgent${reset} — a local coding agent for local/cloud LLM APIs

${bold}Setup${reset}
  1. ${cyan}npm install${reset}
  2. Edit ${cyan}canagent.config.json${reset} (or copy ${dim}canagent.config.example.json${reset})
     - ${gray}baseURL${reset}: LM Studio http://localhost:1234/v1 · Ollama http://localhost:11434/v1 · any OpenAI-compatible URL
     - ${gray}apiKey${reset}: needed only for cloud APIs
     - ${gray}model${reset}: exact model id the server exposes
  3. ${cyan}npm run setup${reset}   → verifies connectivity (also: ${dim}node dist/main.js --check${reset})
  4. ${cyan}npm start${reset}       → interactive TUI

${bold}One-shot mode${reset}
  ${cyan}npm start -- --prompt "explain the build errors in package.json"${reset}

${bold}Flags${reset}
  --dir <path> work on a specific project folder (e.g. --dir "D:\\projects\\my-app")
  --check      test connection & list server models
  --help       this help
`);
}

// A stray floating rejection (e.g. a body read that loses a timeout race)
// must not hard-crash the TUI (Node 22's --unhandled-rejections=throw
// default) — log loudly and keep running.
process.on("unhandledRejection", (reason) => {
  console.error(`${red}unhandledRejection:${reset}`, reason instanceof Error ? reason.stack ?? reason.message : reason);
});
process.on("uncaughtException", (err) => {
  console.error(`${red}uncaught:${reset}`, err.stack ?? err.message);
});

main().catch((e) => {
  console.error(`${red}fatal:${reset}`, e instanceof Error ? e.stack ?? e.message : e);
  process.exit(1);
});
