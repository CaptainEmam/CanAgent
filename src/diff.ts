/**
 * Unified diff engine (client display data).
 * Produces OpenCode-style rows: context lines with real file line numbers,
 * collapsed unchanged stretches into "sep" rows, +/- markers.
 */

export type DiffRow = {
  k: "add" | "del" | "ctx" | "sep";
  /** 1-based line number in the OLD file (omitted for adds/seps) */
  o?: number;
  /** 1-based line number in the NEW file (omitted for dels/seps) */
  n?: number;
  t: string;
};

export interface DiffMeta {
  /** display rows, already collapsed to context ±3 around changes */
  diff: DiffRow[];
  add: number;
  del: number;
  /** true when the file is new (created) */
  created?: boolean;
}

const MAX_DP = 2600;      // per-side line cap for the LCS matrix
const MAX_ROWS = 700;     // emitted row cap (beyond that → "sep" summary)
const CONTEXT = 3;

/** LCS-backed diff of two line arrays (no context collapsing yet). */
function rawDiff(a: string[], b: string[]): DiffRow[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((t, i) => ({ k: "add" as const, n: i + 1, t }));
  if (m === 0) return a.map((t, i) => ({ k: "del" as const, o: i + 1, t }));
  if (n > MAX_DP || m > MAX_DP) {
    // too big for exact LCS → coarse replace
    return [
      ...a.map((t, i) => ({ k: "del" as const, o: i + 1, t })),
      ...b.map((t, i) => ({ k: "add" as const, n: i + 1, t })),
    ];
  }
  // dp[i][j] = LCS length of a[i..], b[j..]
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j]
        ? dp[(i + 1) * w + j + 1] + 1
        : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ k: "ctx", o: i + 1, n: j + 1, t: a[i] });
      i++; j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
      rows.push({ k: "del", o: i + 1, t: a[i] });
      i++;
    } else {
      rows.push({ k: "add", n: j + 1, t: b[j] });
      j++;
    }
  }
  while (i < n) { rows.push({ k: "del", o: i + 1, t: a[i++] }); }
  while (j < m) { rows.push({ k: "add", n: j + 1, t: b[j++] }); }
  return rows;
}

/** Collapse unchanged regions outside ±CONTEXT of any change into "sep" rows. */
function collapse(rows: DiffRow[]): { rows: DiffRow[]; add: number; del: number } {
  const keep = new Array(rows.length).fill(false);
  rows.forEach((r, idx) => {
    if (r.k === "ctx") return;
    for (let d = -CONTEXT; d <= CONTEXT; d++) {
      const p = idx + d;
      if (p >= 0 && p < rows.length) keep[p] = true;
    }
  });
  const out: DiffRow[] = [];
  let add = 0, del = 0, skipped = 0;
  for (let idx = 0; idx < rows.length; idx++) {
    if (keep[idx]) {
      if (skipped > 0) {
        out.push({ k: "sep", t: `${skipped} unchanged line${skipped > 1 ? "s" : ""}` });
        skipped = 0;
      }
      const r = rows[idx];
      out.push(r);
      if (r.k === "add") add++;
      else if (r.k === "del") del++;
    } else {
      skipped++;
    }
  }
  if (skipped > 0) out.push({ k: "sep", t: `${skipped} unchanged line${skipped > 1 ? "s" : ""}` });
  return { rows: out, add, del };
}

function clean(text: string): string {
  return text.replace(/\r$/, "");
}

/** Global row cap — if we exceed MAX_ROWS, keep first/last chunks. */
function capRows(rows: DiffRow[]): DiffRow[] {
  if (rows.length <= MAX_ROWS) return rows;
  const head = rows.slice(0, MAX_ROWS - 3);
  const tail = rows.slice(-2);
  return [
    ...head,
    { k: "sep", t: `${rows.length - head.length - tail.length} more rows — open the file to see everything` },
    ...tail,
  ];
}

/** Diff for `edit`: old block vs new block, offset by their position in the file. */
export function diffForEdit(
  oldText: string, newText: string, firstOldLine: number, firstNewLine: number,
): DiffMeta | undefined {
  if (/[\\/]|\n/.test(oldText) && oldText.length > 200_000) return undefined;
  const a = clean(oldText).split("\n");
  const b = clean(newText).split("\n");
  // line numbers inside the tool args start at 1; map onto file coordinates
  const raw = rawDiff(a, b).map((r) => ({
    ...r,
    ...(r.o !== undefined ? { o: r.o + firstOldLine - 1 } : {}),
    ...(r.n !== undefined ? { n: r.n + firstNewLine - 1 } : {}),
  }));
  const c = collapse(raw);
  return { diff: capRows(c.rows), add: c.add, del: c.del };
}

/** Diff for `write`: new file → all adds; replaced file → full-file diff. */
export function diffForWrite(newText: string, oldText?: string): DiffMeta {
  if (oldText === undefined) {
    const lines = clean(newText).split("\n");
    const rows = lines.map((t, i) => ({ k: "add" as const, n: i + 1, t }));
    return { diff: capRows(rows), add: lines.length, del: 0, created: true };
  }
  const raw = rawDiff(clean(oldText).split("\n"), clean(newText).split("\n"));
  const c = collapse(raw);
  return { diff: capRows(c.rows), add: c.add, del: c.del };
}
