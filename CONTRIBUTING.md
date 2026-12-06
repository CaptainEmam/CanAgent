# Contributing to CanAgent

Thank you for considering contributing to **CanAgent**! Contributions of all kinds — bug fixes, provider adapters, MCP plugins, UI improvements, benchmarks, and documentation — are warmly welcomed.

## Core Principles

Before opening a Pull Request, please review [`AGENTS.md`](AGENTS.md):

1. **Model-Agnostic First:** Improvements to the agent loop, guards, diagnostics, and verification gates must benefit **any** local or cloud LLM rather than hardcoding workarounds for a single model.
2. **Permissive Licensing Only:** All code and dependencies must use permissive licenses (MIT / Apache-2.0 / BSD). Never introduce GPL/LGPL/AGPL dependencies or copy proprietary code.
3. **Evidence-Backed Changes:** Every bug fix or behavioral guard change should include a targeted regression test under `.test/`.

## Development Setup

```bash
git clone https://github.com/CaptainEmam/CanAgent.git
cd CanAgent
npm install
npm run build
```

## Running the Full Verification Suite

Always run the full CI gate locally before submitting a PR:

```bash
npm run ci
```

This runs:
1. `npm run typecheck` — strict TypeScript typechecking
2. `npm run build` — production build to `dist/`
3. `npm run audit:licenses` — verifies zero forbidden licenses and complete `THIRD-PARTY-NOTICES.md` coverage
4. `npm run test:quiet` — runs all test suites under `.test/`

To run a single test file while iterating:

```bash
node .test/<test-name>.test.cjs
```

## Pull Request Guidelines

- Keep PRs focused on a single feature or fix.
- Include a clear problem statement, root cause (for bug fixes), and test coverage.
- Never commit secrets, API keys, `.env` files, `canagent.config.json`, or machine-specific paths.
- Use conventional commit prefixes (`feat:`, `fix:`, `perf:`, `docs:`, `test:`, `refactor:`).

## Licensing of Contributions

By submitting a contribution, you agree that your contribution will be licensed under the **Apache License 2.0** (see [`LICENSE`](LICENSE)).
