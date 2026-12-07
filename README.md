> 🌐 **English** | [العربية](README.ar.md)

# CanAgent

[![CI](https://github.com/CaptainEmam/CanAgent/actions/workflows/ci.yml/badge.svg)](https://github.com/CaptainEmam/CanAgent/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Test Suites](https://img.shields.io/badge/tests-149%20suites%20passing-brightgreen)](.test/run-all.cjs)

**A model-agnostic, autonomous coding agent built to plan, build, verify live (unit tests + browser/GUI E2E + code review), and deliver complete software projects — running on ANY local LLM or cloud API.**

---

## Why CanAgent?

Most coding agents either lock you into a single cloud provider or collapse into infinite edit loops on local/smaller models. **CanAgent** is engineered from the ground up with an explicit behavioral harness so **any model** (local `llama.cpp`, Ollama, LM Studio, vLLM, or cloud OpenAI / Anthropic / Gemini / OpenRouter) can build and verify real projects end-to-end:

- **100% Model-Agnostic Harness** — Works with OpenAI-compatible servers, native Anthropic & Google Gemini adapters, and text/native tool-calling protocols (including Harmony & Gemma channel decoding).
- **Two-Tier Live Verification Before Delivery**
  - **Tier 1 (Static + Unit):** Built-in zero-execution Python AST/import/stdlib verification, JavaScript syntax checks, live workspace API contract map, and full test-suite execution.
  - **Tier 2 (Live Browser & Desktop GUI E2E):** Launches real web apps in a managed Chromium browser (CDP) and desktop apps via native window automation, checking rendered DOM health, JS console/network errors, and real form/button interactions before concluding.
- **Explicit Agent Lifecycle FSM & Anti-Loop Engineering**
  - `PLAN → BUILD → VERIFY → DIAGNOSE → LIVE_VERIFY → READY_TO_DELIVER` state machine prevents runaway post-green victory-lap loops.
  - **Isolated Fresh-Context Diagnostic Subagent** diagnoses stubborn repeating failures in a clean context window without prior-attempt pollution.
  - **Impartial Reviewer Subagent** audits changed files against live verification status before final handoff.
  - Progress-aware failure ceilings, KV-cache-friendly context compaction, placeholder-pollution guards, and periodic thinking-budget refresh.
- **Safety & Undo by Default**
  - Strict workspace path jail (blocks path escapes and symlink traversal).
  - Three-tier shell command classifier (`allow` / `ask` / `deny`) with hardcoded catastrophic-command blocks.
  - Shadow-git automatic snapshots with one-click undo (`snap_diff`) and secret/API-key redaction across tool output, telemetry, and browser snapshots.
- **Extensible Plugin & Skill System** — Built-in MCP (stdio/HTTP) plugin host, browser automation, desktop automation, Office document tools (PDF/DOCX/XLSX/PPTX), and on-demand skills.
- **Multiple Interfaces** — Electron Desktop App, interactive Terminal UI (TUI), one-shot CLI, and local HTTP API.

---

## Architecture

```text
┌────────────────────────────────────────────────────────────────────────┐
│  Interfaces:  Electron Desktop App · Interactive TUI · Local HTTP API  │
├────────────────────────────────────────────────────────────────────────┤
│  Agent Core:  Lifecycle Phase FSM · Behavioral Guardrails · KV-Safe    │
│               Context Compaction · Fresh-Context Diagnostic Subagent   │
│               · Impartial Reviewer Subagent · Durable AGENTS.md Memory │
├────────────────────────────────────────────────────────────────────────┤
│  Tools (45+): read · write · edit · ast_read · diagnostics · bash      │
│               (3-tier BashGuard) · run_tests · pyrun · glob · grep ·   │
│               plan · explore · review · browser_* · computer_* · MCP   │
├────────────────────────────────────────────────────────────────────────┤
│  Safety:      Shadow-Git Snapshots & Undo · Workspace Path Jail ·      │
│               Secret/PII Redaction · Approval Gates · License Audit    │
├────────────────────────────────────────────────────────────────────────┤
│  Providers:   llama.cpp · Ollama · LM Studio · vLLM · OpenAI ·         │
│               Anthropic · Google Gemini · OpenRouter · Any /v1 API     │
└────────────────────────────────────────────────────────────────────────┘
```

---

## Download Desktop App (Windows · macOS · Linux)

Pre-built desktop binaries for all platforms are compiled transparently from source on **GitHub Actions** and published on the [Releases page](https://github.com/CaptainEmam/CanAgent/releases):

| Platform | Downloads | Notes |
| :--- | :--- | :--- |
| **Windows (x64)** | `CanAgent-Setup-<ver>.exe` · `CanAgent-Portable-<ver>.exe` | Unsigned open-source build — on SmartScreen click **More info → Run anyway** |
| **macOS (Apple Silicon & Intel)** | `CanAgent-<ver>-mac-arm64.dmg` · `CanAgent-<ver>-mac-x64.dmg` | Unsigned build — if Gatekeeper blocks first open, run `xattr -cr /Applications/CanAgent.app` |
| **Linux (x64)** | `CanAgent-<ver>-linux-x86_64.AppImage` · `CanAgent-<ver>-linux-amd64.deb` | For AppImage run `chmod +x CanAgent-*.AppImage && ./CanAgent-*.AppImage` |
| **Checksums** | `SHA256SUMS.txt` | Verify integrity with `sha256sum -c SHA256SUMS.txt` (or `Get-FileHash` on Windows) |

---

## Quick Start (From Source)

### Prerequisites
- **Node.js >= 22** (or use the self-contained Windows launcher `canagent.cmd`)
- Any local LLM server (`llama-server`, Ollama, LM Studio, vLLM) **or** a cloud API key (OpenAI, Anthropic, Google Gemini, OpenRouter)

### 1. Clone & Install

```bash
git clone https://github.com/CaptainEmam/CanAgent.git
cd CanAgent
npm install
npm run build
```

### 2. Configure Your Model

Copy the example config and edit `canagent.config.json` (automatically git-ignored):

```bash
cp canagent.config.example.json canagent.config.json
```

<details>
<summary><b>llama.cpp / llama-server (Local)</b></summary>

```json
{
  "baseURL": "http://localhost:8080/v1",
  "apiKey": "",
  "model": "your-local-model.gguf"
}
```
</details>

<details>
<summary><b>Ollama (Local)</b></summary>

```json
{
  "baseURL": "http://localhost:11434/v1",
  "apiKey": "",
  "model": "qwen2.5-coder:14b"
}
```
</details>

<details>
<summary><b>LM Studio (Local)</b></summary>

```json
{
  "baseURL": "http://localhost:1234/v1",
  "apiKey": "",
  "model": "qwen2.5-coder:7b"
}
```
</details>

<details>
<summary><b>OpenAI / Anthropic / Google Gemini / OpenRouter (Cloud)</b></summary>

```json
{
  "baseURL": "https://api.openai.com/v1",
  "apiKey": "sk-...",
  "model": "gpt-4o"
}
```
Or override via environment variables: `AGENT_BASE_URL`, `AGENT_API_KEY`, `AGENT_MODEL`.
</details>

### 3. Run

```bash
# Verify connection and list available models
npm run setup

# Launch interactive TUI
npm start

# Launch Electron Desktop App / Web Server
npm run serve

# One-shot prompt from CLI
node dist/main.js --prompt "Build and test a Flask REST API with SQLite"
```

On Windows you can also run `canagent.cmd` directly (see [How_to_run.md](How_to_run.md)).

---

## Verification & Quality Gates

CanAgent ships with a full automated verification suite (`149` test files covering agent loops, guardrails, static diagnostics, browser/DOM health, security policies, provider adapters, and license compliance):

```bash
npm run ci   # typecheck + build + license audit (permissive-only) + 149 test suites
```

---

## Repository Structure

```text
src/
├── main.ts                  # CLI entry point, --check, one-shot mode
├── config.ts                # Config & environment loading + encrypted secret storage
├── agent/
│   ├── agent.ts             # Core agent loop, verification gates, compaction
│   ├── phase-fsm.ts         # Explicit lifecycle Phase FSM (PLAN -> READY_TO_DELIVER)
│   ├── fresh-diagnose.ts    # Isolated fresh-context diagnostic subagent
│   ├── guards.ts            # Failure ceilings, churn breaker, reflection & echo guards
│   ├── adaptive-thinking.ts # Red-phase & adaptive thinking controllers
│   ├── round-context.ts     # KV-cache-safe round base & live workspace API contract map
│   ├── ui-verify-gate.ts    # Tier-2 live Desktop GUI & Web UI verification gate
│   └── subagent.ts          # Explore & impartial Reviewer subagents
├── tools/
│   ├── index.ts             # Core file, search, test, and shell tools
│   ├── diagnostics.ts       # Zero-execution Python AST/import & JS static analyzer
│   └── bashguard.ts         # 3-tier shell security classifier (allow / ask / deny)
├── plugins/                 # Built-in Browser (CDP), Desktop, Office & MCP plugin host
├── providers/               # OpenAI-compatible, Anthropic, and Gemini adapters
├── server/                  # HTTP/SSE backend, session store, snapshots & telemetry
└── ui/                      # Terminal UI (TUI) + Web/Electron frontend (ui/)
```

---

## Contributing

Contributions are welcome! Whether it is a new provider adapter, MCP plugin, test case, UI improvement, or bug fix:

1. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) (our clean-room and permissive-license rules).
2. Fork the repository, create a feature branch, and make sure `npm run ci` passes (`0` failures, `0` license violations).
3. Open a Pull Request using the PR template.

---

## Sponsoring & Support

If **CanAgent** helps your workflow, team, or research, consider supporting its ongoing open-source development:

- ⭐ **Star this repository** to help more developers discover CanAgent.
- 💖 **[Sponsor on GitHub](https://github.com/sponsors/CaptainEmam)** — individual and corporate sponsorships directly fund local-LLM benchmark testing, cross-platform builds (Linux/macOS/Windows), and new integrations.
- 🐛 **Report issues & share benchmarks** on your favorite local or cloud models.

---

## License

Licensed under the **Apache License 2.0** — see [LICENSE](LICENSE).
Third-party notices and dependency licenses are documented in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and [THIRD-PARTY-INVENTORY.md](THIRD-PARTY-INVENTORY.md).
