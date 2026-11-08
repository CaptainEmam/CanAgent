# canagent-skill-creator

The iterative loop for making CanAgent skills that actually fire.

The format documentation tells you what a SKILL.md is; this plugin ships the
`create-skill` skill, a working recipe with a feedback loop:

1. **Draft** — write SKILL.md with the exact frontmatter the registry parses.
2. **Place** — drop it into `skills/<name>/` (project-local), a workspace
   `.canagent/skills/` directory, or a plugin payload.
3. **Verify** — run the engine's own `SkillRegistry` and check the skill is
   discovered, then exercise the trigger matcher with realistic task
   sentences: it must score high on intended tasks and stay silent on
   unrelated ones.
4. **Iterate** — tune the Trigger comment words until the fire/no-fire
   behavior is reliable, respecting the `skillMaxChars` size cap.
5. **Edit safely** — for existing skills: read, targeted edit, re-verify.

## Enable

```json
{ "plugins": { "enabled": true, "allow": ["canagent-skill-creator"] } }
```

## License

Proprietary — © 2026 CanAgent, all rights reserved.
