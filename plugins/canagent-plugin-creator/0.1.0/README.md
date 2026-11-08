# canagent-plugin-creator

A hands-on recipe for building new CanAgent plugins.

Where the protocol-level documentation explains how the plugin system works,
this plugin ships a working skill — `create-plugin` — that walks the agent
through actually producing one:

1. **Scaffold** — create the `plugins/<name>/<version>/` tree with a manifest
   whose fields match what the loader really reads (verified against
   `src/plugins/loader.ts`).
2. **Fill** — write the SKILL.md with the frontmatter the skill registry
   parses, and optionally an MCP server definition.
3. **Enable** — add the plugin to `plugins.allow` in `canagent.config.json`.
4. **Prove it** — run the engine's own loader (`dist/plugins/loader.js`)
   against the new plugin and show it discovered, with honest triage of every
   skip reason when it is not.

The skill includes one complete minimal example plugin, written inline, that
can be produced verbatim as a first scaffold.

## Enable

```json
{ "plugins": { "enabled": true, "allow": ["canagent-plugin-creator"] } }
```

## License

Proprietary — © 2026 CanAgent, all rights reserved.
