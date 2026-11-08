---
name: create-skill
description: Write and iterate CanAgent skills — draft SKILL.md, place it, prove discovery with the engine's own registry, tune the Trigger comment with the real scorer, respect the size cap.
---

<!-- Trigger: write a new skill, author a SKILL.md, skill does not trigger, tune trigger keywords, skill truncated, edit an existing skill, skill discovery. -->

# Creating a CanAgent skill

A skill is a `SKILL.md` in a named folder. This recipe covers drafting,
placement, discovery, and — the part that decides whether the skill is ever
used — trigger tuning with the engine's real scorer. Facts verified against
`src/plugins/skills.ts` and `src/plugins/index.ts`.

## 1. Draft SKILL.md

```markdown
---
name: my-skill
description: One line saying what it does and when to use it.
---

<!-- Trigger: distinctive word one, distinctive word two, distinctive phrase -->

# Title

Step-by-step instructions. Commands, snippets, checklists.
```

Frontmatter rules (the parser is deliberately tiny):

- Only `name` and `description` are read. `description` may be plain, quoted,
  or a folded block (`>-` followed by indented lines).
- Omitting `name` falls back to the folder name — fine, but an explicit name
  is clearer.
- The description is what appears in the agent's discovery line, truncated to
  **160 chars** — front-load the "when to use this" part.

## 2. Place it

Three locations, checked in this order; the FIRST registration of a name
wins, so a plugin skill shadows a same-named local one:

1. Plugin payload: `plugins/<plugin>/<ver>/skills/<name>/SKILL.md`
2. Workspace: `<workspace>/.canagent/skills/<name>/SKILL.md`
3. Project-local: `skills/<name>/SKILL.md` (CanAgent root)

For a general capability, use location 3. The directory must be a direct
child, and `SKILL.md` must exist — an empty folder is invisible.

## 3. Verify discovery

Run the engine's own registry (`SkillRegistry` is the exported class):

```
node -e "const {SkillRegistry}=require('./dist/plugins/skills.js');const reg=new SkillRegistry();reg.refresh('skills',[]);console.log(reg.list())"
```

Your entry must appear with the right `name`, `description`, and
`source:"local"`. If it does not: check the folder is a direct child of
`skills/`, the file is exactly `SKILL.md`, and the frontmatter block is
`---` on its own opening and closing lines.

## 4. Tune the trigger (the part that matters)

The agent auto-loads skills via `matchForTask`, which scores each skill's
`<!-- Trigger: … -->` comment against the task text. Its mechanics, verified
in `matchForTask`:

- The comment is searched in the **first 2000 chars of the file** — keep it
  near the top of the body.
- Trigger text and task text are tokenized into words matching
  `[a-z][a-z0-9_-]{4,}` — **5+ characters**. Shorter words never count, so
  `pdf`, `api`, `test` are dead weight in a Trigger.
- A large stop-word list is dropped (mostly function words, plus generic
  verbs like build/make/call/write and nouns like project/code/tool — check
  the STOP set in `src/plugins/skills.ts` before relying on a word).
- Plurals are folded (`settings`→`setting`), and each token also matches via
  its `ing/ed/tion/ment`-stripped stem.
- Matching is **substring**: trigger token `typst` fires on task text
  containing `typst` anywhere.
- Score = number of DISTINCT trigger tokens found. **Fires only at score ≥ 2**,
  and only the highest-scoring skill wins. Task text under 8 chars never fires.

Tuning loop — run the real scorer with candidate task sentences:

```
node -e "const {SkillRegistry}=require('./dist/plugins/skills.js');const reg=new SkillRegistry();reg.refresh('skills',[]);console.log(reg.matchForTask(process.argv[1]))" "fix the compile error in report.typ"
```

Run BOTH directions:

- **Positive**: 3–5 sentences a user would really type when this skill
  should fire. Each must return your skill.
- **Negative**: 3–5 unrelated sentences (especially ones near your domain).
  Each must return `null` — if a negative fires, your Trigger contains a
  word that is too generic; replace it.

Target: 3–6 distinctive nouns/verbs in the Trigger, words the user would
actually type, none of them stop-listed, none shorter than 5 chars.

## 5. Size cap discipline

The `skill` tool truncates the rendered body at `plugins.skillMaxChars`
(config default **12,000** chars, `DEFAULT_SKILL_CAP` in
`src/plugins/index.ts`). The cap applies to the BODY only — frontmatter is
stripped before rendering — and truncation appends a visible notice, so an
over-long skill silently loses its ending steps mid-session.

Keep a skill comfortably under ~10k: one skill = one workflow; push long
reference tables into a separate file inside the skill folder and tell the
reader to open it when needed.

## 6. Editing an existing skill safely

1. Locate the live file from the registry (`reg.list()` gives `dir` and
   `file`) — there may be several same-named candidates; edit the one with
   the winning source.
2. Read the whole file first; keep the frontmatter `name` unchanged (the
   registry also matches by folder basename — renaming the folder changes
   identity).
3. Make one targeted edit (Trigger words, or a step that proved wrong).
4. Re-run the step-3 discovery check and the step-4 positive/negative pairs.
5. Never grow an existing skill toward the cap while editing; prune as you add.

## 7. Final checklist

- [ ] `SKILL.md` inside its own folder under `skills/` (or workspace/plugin path).
- [ ] Frontmatter parses; description ≤ 160 chars and says WHEN to use it.
- [ ] Trigger comment in the first 2000 chars, 3–6 distinctive tokens.
- [ ] Discovery check lists it with `source:"local"` (or the right source).
- [ ] Positive task sentences fire it; negative ones return null.
- [ ] Body under the 12,000-char cap (aim lower).
- [ ] Content is knowledge, not a bypass — it layers on top of guards, not around them.
