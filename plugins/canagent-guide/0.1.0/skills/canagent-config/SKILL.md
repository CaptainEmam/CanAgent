---
name: canagent-config
description: Complete reference of canagent.config.json — every field with its type, default and meaning as implemented in the engine, plus env-var overrides, deep-merge rules and save semantics.
---

# canagent.config.json — full reference

The file lives in the project root (next to `package.json`). It is parsed at startup;
a JSON parse error is printed loudly and the agent runs on pure defaults until the file
is fixed. Numeric fields written as strings (`"4096"`) are coerced to numbers.

## Connection

| Field | Type / Default | Meaning |
|---|---|---|
| `baseURL` | string, `"http://localhost:1234/v1"` | OpenAI-compatible API endpoint — must include `/v1`. Trailing slashes are stripped at load. |
| `model` | string, `"qwen2.5-coder:7b"` | Model id exactly as the server exposes it. |
| `apiKey` | string, `""` | Empty for local servers; set a key for cloud APIs. |

Environment overrides (they replace the file values when set — handy for pointing at a
cloud API without editing the file): `AGENT_BASE_URL`, `AGENT_API_KEY`, `AGENT_MODEL`.

## Loop and limits

| Field | Type / Default | Meaning |
|---|---|---|
| `maxIterations` | number, `30` | Max sequential tool rounds in one task. |
| `requestTimeoutMs` | number, `300000` | Per-request HTTP timeout in ms (5 minutes). |
| `maxTokens` | number or `null`, `null` | Per-request generation cap; `null` = backend default. |
| `contextCharLimit` | number, `200000` | Context budget in characters; history is trimmed automatically when exceeded. |
| `nativeMaxTokens` | number, optional | Per-round generation ceiling for NATIVE-tools requests. Keep well below the serving context size — an oversized value makes some servers truncate the prompt. |
| `nativeTools` | boolean, optional | Wire protocol for tool calls. Default = the text protocol. Harmony-family models run native tool_calls by default (`false` opts them into the legacy text protocol); on non-harmony models `true` is IGNORED with a warning — one architecture per model family. |
| `retryAttempts` | number, `2` | EXTRA attempts after the first on transient failures (429/5xx/network) → 3 total. |
| `retryBaseMs` | number, `800` | Exponential backoff base in ms with full jitter. |

## Sampling

`temperature` (default `0.2`), `topP`, `topK`, `minP`, `repeatPenalty`,
`frequencyPenalty`, `presencePenalty` — sent on EVERY chat request only when set;
unset fields let the backend use its own defaults. `repeatPenalty` maps to the
server-side alias `rep_pen`. `temperature` defaults to 0.2 (coding wants low variance).

## Reasoning

- `reasoning.level` — `"off" | "low" | "medium" | "high"`, default `"medium"`. The
  model-agnostic reasoning controller; mapped per backend in the wire builder.
- `reasoningEffort` — `"low" | "medium" | "high"`, default `"medium"`. Legacy gpt-oss
  reasoning effort; used when `reasoning.level` is absent.

## Permissions (each: `"ask"` | `"allow"` | `"deny"`)

| Field | Default | Meaning |
|---|---|---|
| `permissions.bash` | `"ask"` | Shell commands — prompt before each when `ask`. |
| `permissions.write` | `"allow"` | New file writes. |
| `permissions.edit` | `"allow"` | File edits. |
| `permissions.browser` | `"allow"` | Managed browser mutating actions (dedicated sandboxed profile). |
| `permissions.computer` | `"ask"` | Real desktop control (stays gated). |
| `permissions.workflow` | `"ask"` | Starting/rewriting a dynamic-workflow run confirms the script first; wait/get/list/eval are read-only and never gated. |

`"ask"` = prompt in the TUI, `"allow"` = auto-approve, `"deny"` = block.

## plugins

| Field | Type / Default | Meaning |
|---|---|---|
| `plugins.enabled` | boolean, `true` | `false` = no store plugins load; local + workspace skills and the `skill` tool always work. |
| `plugins.allow` | string[] or absent, default `["documents"]` | A PRESENT array is the absolute allowlist (even `[]` = nothing loads); ABSENT = every discoverable plugin loads. |
| `plugins.skillMaxChars` | number, `12000` | Cap (chars) for a skill body returned by the `skill` tool. |
| `plugins.browserHeadless` | boolean, `true` | Legacy headless fallback for the managed browser (`browser.headless` wins when set). |

## browser

- `browser.engine` — `"stealth"` (default, dedicated stealth Chromium) or `"cdp"`
  (attach to the user's running browser at `browser.cdpEndpoint`, default
  `"http://localhost:9222"`).
- `browser.headless` — boolean, default `true` (the side panel is the only UI).

## fallback (opt-in, OFF by default)

`fallback: { enabled, baseURL, apiKey, model }` — cloud rescue for dead rounds;
every field is required before it ever fires. Deep-merged, so a partial user object
survives.

## Misc

| Field | Type / Default | Meaning |
|---|---|---|
| `autoSession` | boolean, `true` | Resume automatically. |
| `telemetry` | boolean, `true` | Record every chat turn (tools/warnings/outcome/usage) as append-only JSONL under `.sessions/.telemetry/`. Local-only data. |
| `workspace` | string, `""` | Persisted workspace folder chosen in the desktop app. |
| `lang` | `"ar" \| "en"`, `"ar"` | UI display language. |
| `theme` | `"dark" \| "light"`, `"dark"` | UI theme. |

## Merge and save semantics

Top-level user values replace defaults. `permissions`, `fallback`, `reasoning`,
`plugins` and `browser` are DEEP-merged, so a partial object keeps sibling defaults
(e.g. setting only `plugins.allow` keeps `skillMaxChars` 12000). Saving writes a
shallow top-level patch over the current file, pretty-printed with 2 spaces.
