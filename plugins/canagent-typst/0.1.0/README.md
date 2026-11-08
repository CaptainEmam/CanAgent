# canagent-typst

Technical typesetting inside CanAgent, powered by the local Typst engine.

This plugin carries no MCP server — its payload is one skill, `typst-workbench`,
which teaches the agent how to drive the `typst` command-line compiler that is
already installed on the machine:

- **Compile** — turn `.typ` sources into PDF output, reading the exact
  line/column diagnostics when the build fails and fixing them in place.
- **Render** — rasterize individual pages to PNG so layout, math, and tables
  can be checked visually instead of guessed at.
- **Author** — write Typst markup directly: documents, papers, math blocks,
  tables, and posters.

## What it does NOT do

It does not bundle or install Typst itself. The skill checks for the CLI and,
if it is missing, points at the simplest install path for the current machine.

## Enable

Add `canagent-typst` to `plugins.allow` in `canagent.config.json`
(the allow list is the absolute gate: a present array loads only what it names).

```json
{ "plugins": { "enabled": true, "allow": ["canagent-typst"] } }
```

## Verify

From the CanAgent project root:

```
node -e "const {loadPlugins}=require('./dist/plugins/loader.js');console.log(loadPlugins('plugins',{allow:['canagent-typst'],workspace:process.cwd()}))"
```

The plugin should appear with one skill directory.

## License

Proprietary — © 2026 CanAgent, all rights reserved.
