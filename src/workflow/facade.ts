/* DYNAMIC WORKFLOWS — the facade declarations every workflow script and
 * snippet is typechecked against (ROADMAP: dynamic-workflows engine).
 *
 * The declarations mirror the bundled-skill contract
 * (dynamic-workflows/SKILL.md §16.2, facade-dts block) 1:1: they are the
 * ambient API the script sees — world.run, agent().ask, files/git reads,
 * channels + futures, holes, phases, report salvage and the artifact
 * surfaces. The RUNTIME side lives in ./engine.ts; this file is the
 * compile-time half. Keeping the two in one repo means the authoring docs,
 * the typecheck and the sandbox can never drift apart silently. */

/** The script facade: injected as ambient declarations before the user code. */
export const FACADE_DTS = `
/** The pending result of one ask. Await it, or pass it to Promise.all with others. */
declare interface WorkflowNode<T> extends PromiseLike<T> {}

/** A model declared with model(). */
declare class ModelRef { private constructor(); private readonly modelRef: never }

/**
 * Declare a model subagents may run on: "modelId" or "providerId/modelId", optional "$level".
 * String literal only (checked at launch); choose among ModelRefs at run time.
 */
declare function model(id: string): ModelRef;

/** Persona of a subagent, fixed when agent() creates it. Every subagent has the same working tools. */
declare interface AgentPersona {
  /** System prompt describing the actor's role. */
  system?: string;
  /** Model id literal or ModelRef; omitted = the run's subagent model. */
  model?: ModelRef | string;
}

/**
 * A subagent: one conversation that keeps its context across asks. Asks issued while it is
 * busy wait their turn, first in, first out.
 */
declare interface Agent {
  /**
   * Give the subagent one task. With a type argument naming an interface defined in this
   * script, the answer is parsed as JSON and validated against it. Without one, the answer
   * is the subagent's final reply text.
   */
  ask<T = string>(instructions: string): WorkflowNode<T>;
}

/**
 * Create a subagent. Every call starts a new, empty conversation; to share one, share the
 * returned value. A non-empty name is an identity: unique within the run and the key an
 * amended run matches cached work by. Unnamed subagents are allowed and never reuse cached work.
 */
declare function agent(name?: string, persona?: string | AgentPersona): Agent;

/**
 * The run's arguments. For a saved workflow they are validated against its declared
 * arguments; an inline script or a snippet gets {}. Always defined; narrow the values.
 */
declare const args: Readonly<Record<string, unknown>>;

/**
 * This run's id, and the run it amends. Keep them out of ask text, personas and world
 * arguments: those are cache keys.
 */
declare const run: { readonly id: string; readonly resumedFrom?: string };

/** Emit a progress message to the user. */
declare function log(message: string): void;

/**
 * Publish one intermediate result while the run is going. Items are recorded: a resumed run
 * never shows one twice. artifactId routes the item to a declared preset dashboard
 * (artifact.chart / table / metrics / board).
 */
declare function report(item: unknown, artifactId?: string): void;

/** A published artifact version. */
declare interface ArtifactRef { id: string; version: number }
/** Card metadata every artifact kind accepts. */
declare interface ArtifactOptions {
  title?: string;
  description?: string;
  /** The run's deliverable: at most one id per run. */
  primary?: boolean;
}
declare interface ArtifactFileOptions extends ArtifactOptions {
  contentType?: string;
}
declare interface ArtifactField { field: string; label?: string; unit?: string }
declare interface ChartSpec extends ArtifactOptions {
  type?: "line" | "bar" | "scatter";
  x: ArtifactField;
  y: ArtifactField | ArtifactField[];
  scale?: "linear" | "log";
  baseline?: ArtifactField;
}
declare interface TableSpec extends ArtifactOptions {
  columns: ArtifactField[];
  key?: string;
}
declare interface MetricsSpec extends ArtifactOptions {
  metrics: ArtifactField[];
}
declare interface BoardSpec extends ArtifactOptions {
  key: string;
  status: string;
  columns: string[];
  cardTitle?: string;
  detail?: ArtifactField[];
}
declare const artifact: {
  file(id: string, path: string, opts?: ArtifactFileOptions): Promise<ArtifactRef>;
  markdown(id: string, content: string, opts?: ArtifactOptions): Promise<ArtifactRef>;
  chart(id: string, spec: ChartSpec): void;
  table(id: string, spec: TableSpec): void;
  metrics(id: string, spec: MetricsSpec): void;
  board(id: string, spec: BoardSpec): void;
};

/**
 * Mark the start of a phase: a named group of the steps that follow. Presentation only.
 * Every phase contains at least one ask or world.run.
 */
declare function phase(name: string): void;

/**
 * A typed gap: code you write later, once an earlier step's findings are in. When the run
 * reaches an unfilled hole, that branch waits while you write the body (fill_workflow_hole).
 */
declare function hole<T>(name: string, prompt?: string): Promise<T>;
declare function hole<T>(name: string, body: () => Promise<T>): Promise<T>;
declare function hole<T>(name: string, prompt: string, body: () => Promise<T>): Promise<T>;

/**
 * Escalate one decision to the user: the run parks as waiting-question and the answer
 * arrives via answer_workflow_question. On replay the site returns the recorded answer.
 * Ask only questions the data cannot decide (a preference, a confirmation) — never a fact
 * a subagent or world.run can look up.
 */
declare function askUser(question: string): Promise<string>;

/** One matching line found by files.grep. */
declare interface GrepMatch {
  path: string;
  line: number;
  text: string;
}

/**
 * Read-only views of the workspace. Each result is recorded, so a resumed run gets the same
 * answer back instead of reading again. There is no write: writing is a subagent's task.
 */
declare const files: {
  glob(pattern: string): Promise<string[]>;
  read(path: string): Promise<string>;
  grep(pattern: string, glob?: string): Promise<GrepMatch[]>;
};

declare interface GitStatus {
  branch?: string;
  clean: boolean;
  staged: string[];
  unstaged: string[];
  untracked: string[];
}

declare interface GitCommit {
  hash: string;
  subject: string;
  author: string;
  date: string;
}

/**
 * Read-only git views, recorded like files.*; no call can write. Caps reject rather than
 * truncate. Outside a git repository, or without git, every call rejects catchably.
 */
declare const git: {
  changedFiles(base?: string): Promise<string[]>;
  diff(base?: string, path?: string): Promise<string>;
  status(): Promise<GitStatus>;
  log(count?: number): Promise<GitCommit[]>;
};

/** The outcome of one world.run command, including nonzero exits. */
declare interface WorldRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * Run a command. A completed process RESOLVES, nonzero exit included; the promise rejects
 * only on spawn failure or timeout. cmd must be a compile-time string literal. Fixed argv,
 * never a shell. cwd is the workspace.
 */
declare const world: {
  run(cmd: string, args?: string[], opts?: { timeoutMs?: number; output?: "full" | "discard" | { tail: number } }): Promise<WorldRunResult>;
};

/**
 * A stream of typed items between two stages: one stage send()s, another drains it with
 * for await. Unbounded, first-in-first-out, each item to exactly one receiver.
 */
declare interface Channel<T> extends AsyncIterable<T> {
  send(item: T): void;
  close(): void;
}

/** Create a channel. The name labels the deadlock message; it is not an identity. */
declare function channel<T>(name?: string): Channel<T>;

/**
 * Run an async block as a concurrent stage. It starts immediately, not when awaited, and
 * returns its promise.
 */
declare function future<T>(body: () => Promise<T>): Promise<T>;
`;

/** Extra declarations ONLY snippets get (the eval bench): no agent/report/
 * artifact/hole/phase — those are absent there and get dedicated diagnostics. */
export const SNIPPET_EXTRA_DTS = `
/** Snippet-only: log lines are returned to the caller in order. */
declare function log(message: string): void;
declare const args: Readonly<Record<string, unknown>>;
declare const run: { readonly id: string };
declare const files: { glob(pattern: string): Promise<string[]>; read(path: string): Promise<string>; grep(pattern: string, glob?: string): Promise<{ path: string; line: number; text: string }[]> };
declare const git: { changedFiles(base?: string): Promise<string[]>; diff(base?: string, path?: string): Promise<string>; status(): Promise<{ branch?: string; clean: boolean; staged: string[]; unstaged: string[]; untracked: string[] }>; log(count?: number): Promise<{ hash: string; subject: string; author: string; date: string }[]> };
declare const world: { run(cmd: string, args?: string[], opts?: { timeoutMs?: number; output?: "full" | "discard" | { tail: number } }): Promise<{ exitCode: number; stdout: string; stderr: string }> };
declare function channel<T>(name?: string): { send(item: T): void; close(): void } & AsyncIterable<T>;
declare function future<T>(body: () => Promise<T>): Promise<T>;
`;

/** Identifiers that must NOT be referenced inside an EvalWorkflowSnippet. */
export const SNIPPET_FORBIDDEN = ["agent", "report", "artifact", "hole", "phase", "model", "askUser"] as const;
