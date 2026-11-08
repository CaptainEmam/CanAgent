/* ROADMAP 1.6 — approval requests carry a diff PREVIEW (what WILL change),
 * and 1.5 mode endpoints contract lives on the agent side (covered in
 * planmode.test.cjs). Here: the ServerUi preview computation. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setWorkspace } = require("../dist/runtime.js");
const { ServerUi } = require("../dist/server/ui.js");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

(async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "canagent-appr-"));
  setWorkspace(cwd);
  fs.writeFileSync(path.join(cwd, "existing.py"), "a = 1\nb = 2\n", "utf8");

  const events = [];
  const ui = new ServerUi((ev) => events.push(ev));

  // (a) edit approval → preview rows with +/- and counts
  {
    const p = ui.approveTool("edit", { name: "edit", args: { path: "existing.py", oldString: "a = 1", newString: "a = 10" } });
    const ev = events.find((e) => e.type === "approval-request");
    assert(!!ev && !!ev.preview, "preview: edit approval carries a preview");
    assert(ev.preview.add === 1 && ev.preview.del === 1, `preview: edit counts +1 −1 (got +${ev.preview.add} −${ev.preview.del})`);
    assert(ev.preview.rows.some((r) => r.k === "add" && r.t.includes("a = 10")), "preview: the NEW line is visible before approval");
    ui.answerApproval(ev.id, true);
    await p; // settle the parked promise
  }

  // (b) write approval on an EXISTING file → shows as changes (del > 0)
  {
    const p = ui.approveTool("write", { name: "write", args: { path: "existing.py", content: "a = 1\nb = 2\nc = 3\n" } });
    const ev = events.filter((e) => e.type === "approval-request").at(-1);
    assert(!!ev.preview && ev.preview.add === 1 && ev.preview.del === 0 && !ev.preview.created, "preview: overwrite shows the real delta (+1 −0, not a new file)");
    ui.answerApproval(ev.id, false);
    await p;
  }

  // (c) write approval on a NEW file → created marker, all adds
  {
    const p = ui.approveTool("write", { name: "write", args: { path: "fresh.py", content: "x = 1\n" } });
    const ev = events.filter((e) => e.type === "approval-request").at(-1);
    assert(ev.preview.created === true && ev.preview.add >= 1, "preview: new file marked created with adds");
    ui.answerApproval(ev.id, true);
    await p;
  }

  // (d) bash approval → NO preview (summary carries the command)
  {
    const p = ui.approveTool("bash", { name: "bash", args: { command: "echo hi" } });
    const ev = events.filter((e) => e.type === "approval-request").at(-1);
    assert(ev.preview === undefined && ev.summary.includes("echo hi"), "preview: bash has no diff preview (command summary only)");
    ui.answerApproval(ev.id, true);
    await p;
  }

  // (e) cancelPendingApproval settles parked promise with false
  {
    const p = ui.approveTool("bash", { name: "bash", args: { command: "echo parked" } });
    const cancelled = ui.cancelPendingApproval();
    const res = await p;
    assert(cancelled === true && res === false, "cancelPendingApproval: settles parked promise with false");
  }

  console.log(fail === 0 ? `\nAPPROVAL PREVIEW TESTS: ${pass} PASS / 0 FAIL` : `\nAPPROVAL PREVIEW TESTS: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e.stack); process.exit(1); });
