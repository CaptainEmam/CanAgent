# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.1.x` (latest `main`) | Yes |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, please use GitHub's private **Security Advisories** feature on this repository:
- Go to **Security → Advisories → Report a vulnerability** at https://github.com/CaptainEmam/CanAgent/security/advisories/new

Please include:
- A clear description of the vulnerability and potential impact (e.g., workspace jail bypass, command execution bypass, secret/credential leak, SSRF, or plugin sandbox escape).
- Minimal reproduction steps or proof-of-concept.
- Affected files and version/commit hash.

We aim to acknowledge reports within **72 hours** and coordinate a fix and disclosure timeline with you.

## Built-in Security Controls

CanAgent enforces defense-in-depth by default:
- Workspace path jailing for file reads/writes/edits and symlink checks.
- 3-tier shell command classification (`allow` / `ask` / `deny`) in `src/tools/bashguard.ts`.
- Automatic API key & secret redaction across tool outputs, telemetry logs, and browser snapshots.
- Explicit user approval gating before connecting browser automation to a live Chrome profile (`cdp` mode).
