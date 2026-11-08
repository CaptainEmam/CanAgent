/* ROADMAP 0.6 — SessionStore: version-before-overwrite, trash-on-delete,
 * restore, pruning. The lost-72-message timeline can never repeat. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { SessionStore, sessionRowsToMsgs } = require("../dist/sessionStore.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

(async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-sess-"));
  // tiny intervals so versioning/pruning trigger inside the test
  const store = new SessionStore(cwd, { versionIntervalMs: 30, maxVersions: 3, maxTrash: 3 });

  // (a) persist → file exists
  await store.persist("auto-A.json", [{ role: "user", content: "v1" }]);
  assert(fs.existsSync(path.join(cwd, ".sessions", "auto-A.json")), "store: persist writes the file");

  // (b) version-before-overwrite: 3 re-persists → history baks grow, capped
  await new Promise((r) => setTimeout(r, 40));
  await store.persist("auto-A.json", [{ role: "user", content: "v2" }]);
  await new Promise((r) => setTimeout(r, 40));
  await store.persist("auto-A.json", [{ role: "user", content: "v3" }]);
  await new Promise((r) => setTimeout(r, 40));
  await store.persist("auto-A.json", [{ role: "user", content: "v4" }]);
  const histDir = path.join(cwd, ".sessions", ".history");
  const baks = fs.existsSync(histDir) ? fs.readdirSync(histDir).filter((f) => f.startsWith("auto-A.json.")) : [];
  assert(baks.length >= 2 && baks.length <= 3, `store: versions kept in rolling window (${baks.length} baks, cap 3)`);
  const current = JSON.parse(fs.readFileSync(path.join(cwd, ".sessions", "auto-A.json"), "utf8"));
  assert(current[0].content === "v4", "store: current file holds the newest content");
  const firstBak = JSON.parse(fs.readFileSync(path.join(histDir, baks[0]), "utf8"));
  assert(firstBak[0].content === "v1" || firstBak[0].content === "v2", "store: history baks hold OLDER content (rollback possible)");

  // (c) delete → TRASH (never unlink) + trashList + cap
  const del1 = await store.delete("auto-A.json");
  assert(del1 === true && !fs.existsSync(path.join(cwd, ".sessions", "auto-A.json")), "store: delete removes from .sessions");
  let trash = await store.trashList();
  assert(trash.length === 1 && trash[0].original === "auto-A.json", "store: deleted file is in the TRASH (never unlink)");
  // fill trash beyond cap → prune keeps newest 3
  for (let k = 0; k < 5; k++) {
    await store.persist(`auto-B${k}.json`, [{ role: "user", content: `b${k}` }]);
    await store.delete(`auto-B${k}.json`);
  }
  trash = await store.trashList();
  assert(trash.length <= 3, `store: trash pruned to cap 3 (got ${trash.length})`);

  // (d) restore → original name, content intact, trash emptied of it
  const pick = trash[0];
  const restored = await store.restore(pick.file);
  assert(restored === pick.original, `store: restore returns the original name (${restored})`);
  assert(fs.existsSync(path.join(cwd, ".sessions", pick.original)), "store: restored file back in .sessions");
  const back = JSON.parse(fs.readFileSync(path.join(cwd, ".sessions", pick.original), "utf8"));
  assert(Array.isArray(back) && back[0].content.length > 0, "store: restored content intact");
  const trashAfter = await store.trashList();
  assert(!trashAfter.some((t) => t.file === pick.file), "store: restored file left the trash");

  // (e) list() reports remaining sessions with message counts
  const list = await store.list();
  assert(list.some((s) => s.name === pick.original), "store: list() sees the restored session");

  // (f) delete of a missing file → honest false
  assert((await store.delete("nope.json")) === false, "store: delete of missing file → false (not an error)");

  // (g) TIMELINE-RESTORE FIX (01/11): sessionRowsToMsgs must preserve
  //     toolCalls + thinking — dropping them erased whole timelines on
  //     restore (pure tool-call assistant rows came back empty).
  {
    const rows = [
      { role: "user", content: "the task" },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "plan", args: { objective: "x" } }], thinking: "analysis of the task" },
      { role: "tool", content: "<mresult tool=\"plan\">task state updated</mresult>", tool_call_id: "c1" },
      { role: "assistant", content: "final answer" },
      { role: "system", content: "system rows are dropped here" },
      { role: "banana", content: "junk role filtered" },
      "not an object",
    ];
    const msgs = sessionRowsToMsgs(rows);
    // system rows SURVIVE here (loadMessages drops them later); junk roles/rows go
    assert(msgs.length === 5, "rowsToMsgs: filters junk roles/rows, keeps real ones (incl. system)");
    const a1 = msgs[1];
    assert(Array.isArray(a1.toolCalls) && a1.toolCalls[0].name === "plan" && a1.toolCalls[0].id === "c1", "rowsToMsgs: toolCalls PRESERVED (was the timeline-vanish bug)");
    assert(a1.thinking === "analysis of the task", "rowsToMsgs: thinking preserved");
    assert(msgs[2].tool_call_id === "c1", "rowsToMsgs: tool_call_id preserved (native pairing)");
    assert(msgs[0].toolCalls === undefined && msgs[0].thinking === undefined, "rowsToMsgs: no phantom fields on plain rows");
  }

  console.log(fail === 0 ? `\nSESSION STORE TESTS: ${pass} PASS / 0 FAIL` : `\nSESSION STORE TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.message); process.exit(1); });
