# Example workflows

Three complete scripts that compile against the facade and the structural
rules. Submit each with `create_workflow` (inline as `script`, or saved to a
file and passed as `path`). Variable names, interfaces and commands are
deliberately generic — adapt the paths and commands to the workspace.

## 1. Change digest — fan-out over the working tree

Summarizes every uncommitted change in parallel and publishes a Markdown
digest. Shows: `git.*` reads, computed agent names in a fan-out, typed
results, `report`, a primary artifact.

```ts
interface FileSummary {
  /** The file this summary describes. */
  path: string;
  /** One short paragraph: what the file does and what the change does. */
  summary: string;
  /** "clean" if the change looks safe, "risky" if it needs a careful review. */
  risk: "clean" | "risky";
}

// recorded reads — plain setup, they need no phase of their own
const status = await git.status();
const changed = (await git.changedFiles("HEAD")).slice(0, 12);
log(`branch ${status.branch ?? "?"}: ${changed.length} changed files under review`);

phase("Summarize and publish");
const summaries = await Promise.all(changed.map((p, i) =>
  agent(`summarizer-${i}`).ask<FileSummary>(
    `Read the file ${p}. Describe in one short paragraph what the file is for ` +
    `and what the uncommitted change does. Call it risky only if it touches ` +
    `parsing, permissions, money or deletes data.`
  )
));
for (const s of summaries) report({ path: s.path, risk: s.risk });
const body = summaries
  .map((s) => `## ${s.path} (${s.risk})\n${s.summary}`)
  .join("\n\n");
await artifact.markdown(
  "digest",
  "# Change digest\n\n" + body,
  { title: "Change digest", primary: true },
);
return {
  files: changed.length,
  risky: summaries.filter((s) => s.risk === "risky").map((s) => s.path),
};
```

## 2. Build-fix loop — gated on a real command

Runs the build, and while it fails, hands the error tail to a fresh subagent
to fix, up to three attempts. Shows: `world.run` as a gate (nonzero exit
resolves — check `exitCode`), a bounded loop, output tail trimming.

```ts
interface FixReport {
  /** What was wrong, in one sentence. */
  cause: string;
}

phase("Build and fix");
let gate = await world.run("npm", ["run", "build"], { output: { tail: 4000 } });
let attempt = 0;
while (gate.exitCode !== 0 && attempt < 3) {
  attempt++;
  log(`build failed (exit ${gate.exitCode}), dispatching fixer ${attempt}`);
  const fixer = agent(`fixer-${attempt}`);
  const diagnosis = await fixer.ask<FixReport>(
    `The build fails. Output tail:\n${gate.stderr || gate.stdout}\n` +
    `Find the root cause in this workspace, apply the smallest correct fix ` +
    `with your edit tools, and report what was wrong.`
  );
  report({ attempt, cause: diagnosis.cause });
  gate = await world.run("npm", ["run", "build"], { output: { tail: 4000 } });
}
return { green: gate.exitCode === 0, attempts: attempt };
```

The literal command plus fixed argv is also what makes the journal key
stable: if this run is later amended, the last green build replays from cache
instead of re-running.

## 3. Survey with a hole — decide later, from the findings

A surveyor maps the repository's key modules, then the run parks at a hole so
you can choose the deliverable once the survey is in hand. Shows: a tail
hole, the prompt carrying earlier values, and the fill body that completes it.

```ts
interface Survey {
  /** The most important modules, each with a one-line purpose. */
  modules: Array<{ path: string; purpose: string }>;
}
interface SurveyReport {
  /** "digest" = prose report, "board" = card table. */
  format: "digest" | "board";
  /** How many modules made the final report. */
  reported: number;
}

phase("Survey the repository");
const surveyor = agent("surveyor", "You map codebases quickly and cite paths.");
const survey = await surveyor.ask<Survey>(
  "List the most important modules of this repository with a one-line purpose each."
);
for (const m of survey.modules) report(m);

return await hole<SurveyReport>("choose-format",
  `survey: ${JSON.stringify(survey)}\n` +
  `Decide the deliverable format for this survey and produce it.`
);
```

When `wait_workflow` reports the run waiting at `choose-format`, write ONLY
the body's statements and submit them with `fill_workflow_hole` — the body is
compiled where the hole stands, so it sees `survey` and `surveyor`:

```ts
phase("Publish the survey");
const writer = agent("writer");
const intro = await writer.ask(
  `Write a two-sentence introduction for a survey of these modules: ` +
  `${survey.modules.map((m) => m.path).join(", ")}.`
);
const digest = "# Module survey\n\n" + intro + "\n\n" +
  survey.modules.map((m) => `### ${m.path}\n${m.purpose}`).join("\n\n");
await artifact.markdown(
  "survey",
  digest,
  { title: "Module survey", primary: true },
);
return { format: "digest", reported: survey.modules.length };
```

The replay is cheap: the survey ask settles from the journal, and only the
fill's work runs live. To park again for a second decision, end the fill with
a new tail hole instead of a `return`.
