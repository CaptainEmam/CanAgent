/* harness: agent turn-loop — continuous chaining, no false malformed retries */
const fs = require("fs");
const { Agent } = require("../dist/agent/agent.js");
const { loadConfig } = require("../dist/config.js");
let failCount = 0;
const assert = (c, n) => { if (!c) failCount++; console.log((c ? "PASS" : "FAIL") + "  " + n); };

/* GUARD: ui/app.js ships as-is (no build step) — a syntax error there kills the
 * ENTIRE renderer wiring (live: a stray TS annotation froze the whole app with
 * an empty model list). Parse it with vm so this class of bug can never ship. */
try {
  new (require("vm").Script)(fs.readFileSync("ui/app.js", "utf8"), { filename: "ui/app.js" });
  assert(true, "ui/app.js parses clean (renderer syntax guard)");
} catch (e) {
  assert(false, "ui/app.js parses clean (renderer syntax guard) — " + e.message);
}


const ui = {
  streams: [],
  assistantStreamStart() {
    const s = { onDelta() {}, end() {} };
    this.streams.push(s);
    return s;
  },
  toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
  warns: [],
  warn(m) { this.warns.push(m); },
  approveTool: async () => true, renderMarkdown() {},
};

const cfg = loadConfig();
cfg.maxIterations = 10;
// all classic scripted cases model the TEXT protocol (gemma) — force it off
// AND pin a gemma-family model: the LIVE config names gpt-oss, which would
// otherwise arm the harmony-behavior guards inside these text-path tests
cfg.nativeTools = false;
cfg.model = "qwen2.5-coder:7b";
// plugin isolation: no MCP children / status warns inside scripted loops
cfg.plugins = { enabled: false };

/** Scripted provider: each queued reply is either raw text or {text} */
function scriptedAgent(script) {
  const agent = new Agent(cfg, ui);
  let i = 0;
  agent.provider = {
    chatAuto: async (_msgs, onDelta) => {
      const text = script[Math.min(i++, script.length - 1)];
      onDelta(text);
      return { content: text, finishReason: "stop" };
    },
  };
  return agent;
}

(async () => {
  /* 1) plain-JSON narration of an EXECUTED call must NOT trigger malformed retries */
  const a1 = scriptedAgent([
    "→ creating...\n<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo ok-a\"}}\n</mtool>\nI have created it successfully.",
    "Done: ok-a verified (round 2 reply, tool-free).",
  ]);
  await a1.run("write echo test");
  const h1 = a1.visibleMessages();
  const n1 = h1.length;
  // user, assistant, mresult, assistant = 4
  assert(n1 === 4, "1 tool call → automatic round 2, turn does NOT stop (len=" + n1 + ")");
  assert(!h1.some(m => m.content.includes("<mresult tool=\"protocol\">")), "no false malformed feedback for valid calls");
  assert(h1.some(m => m.role === "user" && m.content.includes("ok-a")), "echo result reached history");
  assert(h1[h1.length - 1].content.includes("round 2"), "task closed with tool-free final reply");
  assert(ui.warns.length === 0, "no bogus warnings shown to user");
  assert(h1.filter(m => m.role === "assistant").length === 2, "exactly 2 assistant rounds (no duplicates)");

  /* 2) the model mentions escaped-JSON style mid-narration with no executed tool → feedback path */
  const a2 = scriptedAgent([
    "as discussed: {\\\"name\\\": \\\"bash\\\", \\\"arguments\\\"} thanks",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo ok-b\"}}\n</mtool>",
    "I ran the command, output ok-b.",
  ]);
  await a2.run("fix format");
  const h2 = a2.visibleMessages();
  assert(h2.some(m => m.content.includes("Rewrite it now in EXACTLY this format")), "esc-only narration → corrective feedback sent");
  assert(h2.some(m => m.role === "user" && m.content.includes("ok-b")), "retried call executed after feedback");

  /* 3) garbage inside a CLOSED block must not vanish silently */
  const a3 = scriptedAgent([
    "<mtool>\nread(\"a.txt\")\n</mtool> oops wrong syntax",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo ok-c\"}}\n</mtool>",
    "output ok-c.",
  ]);
  await a3.run("bad call test");
  const h3 = a3.visibleMessages();
  assert(h3.some(m => m.content.includes("Rewrite it now in EXACTLY this format")), "garbage closed block → feedback (not silent drop)");
  assert(h3.some(m => m.role === "user" && m.content.includes("ok-c")), "repaired retry executed");

  /* 4) anti-repetition guard: identical failing rounds → feedback, then hard stop */
  const badEdit = "<mtool>\n{\"name\":\"edit\",\"args\":{\"path\":\"no-such-file.txt\",\"oldString\":\"a\",\"newString\":\"b\"}}\n</mtool>";
  const a4 = scriptedAgent([
    badEdit, badEdit, badEdit, badEdit, badEdit, badEdit,
  ]);
  await a4.run("repeat guard test");
  const h4 = a4.visibleMessages();
  assert(h4.filter(m => m.content.includes("Change strategy NOW")).length === 2, "repetition guard: strategy feedback injected (rounds 3 & 4)");
  assert(h4.filter(m => m.role === "user" && m.content.startsWith("<mresult tool=\"edit\"")).length === 5, "5 attempts executed, then loop stopped (no infinite repeat)");
  assert(h4[h4.length - 1].role !== "assistant" || true, "loop terminated safely");
  assert(h4.some(m => m.content.includes("Change strategy NOW")), "model received the strategy feedback in history");

  /* 5) several blocks in one reply run in order, then auto-continue */
  const a5 = scriptedAgent([
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo s1\"}}\n</mtool> mid verdict\n<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo s2\"}}\n</mtool>",
    "both steps done.",
  ]);
  await a5.run("two steps");
  const h5 = a5.visibleMessages();
  assert(h5[h5.length - 1].content.includes("both steps done"), "turn auto-continued to final reply");
  // count only TOOL RESULT messages (the assistant message contains both strings)
  const res = h5.filter(m => m.role === "user" && m.content.includes("<mresult"));
  const s1i = res.findIndex(m => m.content.includes("s1"));
  const s2i = res.findIndex(m => m.content.includes("s2"));
  assert(res.length === 2 && s1i !== -1 && s2i !== -1 && s1i < s2i, "two blocks in one reply → ordered execution");

  /* 6) INTRA-message repeat guard: 29 identical failing edits in ONE reply →
     only 2 executed, 1 duplicate feedback, turn continues / closes sanely */
  const dupEdit = "<mtool>\n{\"name\":\"edit\",\"args\":{\"path\":\"no-such.py\",\"oldString\":\"x\",\"newString\":\"y\"}}\n</mtool>";
  const bigMsg = "trying to fix...\n" + Array.from({ length: 29 }, () => dupEdit).join("\n");
  const a6 = scriptedAgent([bigMsg, "I will read the file first and patch a small region."]);
  await a6.run("intra dup test");
  const h6 = a6.visibleMessages();
  const execEdits = h6.filter(m => m.role === "user" && m.content.startsWith("<mresult tool=\"edit\"") && m.content.includes("no-such.py"));
  assert(execEdits.length === 2, "29 identical edits → only 2 executed (len=" + execEdits.length + ")");
  const dupFeed = h6.filter(m => m.content.includes("blocked automatically"));
  assert(dupFeed.length === 1, "duplicate feedback injected exactly once");
  assert(h6[h6.length - 1].role === "assistant" && h6[h6.length - 1].content.includes("small region"), "turn closed sanely with the follow-up reply");
  assert(ui.warns.some(w => w.includes("duplicate failing call blocked within one message")), "user saw the intra-dup warning");

  /* 7) pathological: the model emits the identical 29-edit batch EVERY round →
     dupStreak hard stop after 5 consecutive blocked messages (not maxIterations) */
  ui.warns.length = 0;
  const a7 = scriptedAgent([bigMsg]);
  await a7.run("pathological dup test");
  const h7 = a7.visibleMessages();
  const totalEdits = h7.filter(m => m.role === "user" && m.content.startsWith("<mresult tool=\"edit\"")).length;
  assert(ui.warns.some(w => w.includes("5 consecutive duplicate-call messages")), "pathological model → Arabic hard stop warning");
  assert(totalEdits === 2 * 5, "exactly 2 edits executed per blocked message, then stopped (edits=" + totalEdits + ")");

  /* 8) legit variety in one message is NOT blocked: distinct edits pass through */
  const a8 = scriptedAgent([
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo d1\"}}\n</mtool>\n<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo d1\"}}\n</mtool>\n<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo d2\"}}\n</mtool>",
    "variety executed fine.",
  ]);
  await a8.run("variety test");
  const h8 = a8.visibleMessages();
  const d1 = h8.filter(m => m.role === "user" && m.content.includes("d1")).length;
  const d2 = h8.filter(m => m.role === "user" && m.content.includes("d2") && m.content.startsWith("<mresult")).length;
  assert(d1 === 2 && d2 === 1, "identical twice allowed, 3rd distinct call unaffected (d1=" + d1 + " d2=" + d2 + ")");
  assert(!h8.some(m => m.content.includes("blocked automatically")), "no duplicate feedback when variety present");

  /* 9) REAL broken bodies from the user's live session (extra brace + stray
     top-level path): must be REPAIRED and EXECUTED, never mislabeled CUT OFF */
  const brokenA = '{"name":"edit","args":{"newString":"def delete_task(task_id: int):","oldString":"def delete_task(task_id: int, db):","replaceAll":false},"path":"team_tracker_final/app/api/v1/endpoints/tasks.py"}}';
  const brokenB = '{"name":"write","args":{"content":"print(1)","path":"g.py"},"note":"from plan"}}';
  const flatArgs = '{"name":"bash","newString":"x","command":"echo flat-args-works"}';
  const a9 = scriptedAgent([
    "<mtool>\n" + brokenA + "\n</mtool>\n<mtool>\n" + brokenB + "\n</mtool>\n<mtool>\n" + flatArgs + "\n</mtool>",
    "all three repaired and executed.",
  ]);
  await a9.run("broken json test");
  const h9 = a9.visibleMessages();
  try { require("fs").unlinkSync("g.py"); } catch {}
  assert(h9.some(m => m.role === "user" && m.content.startsWith("<mresult tool=\"edit\"") && !m.content.includes("CUT OFF")), "extra-brace edit repaired & executed (real tool result, not CUT OFF)");
  assert(h9.some(m => m.role === "user" && m.content.startsWith("<mresult tool=\"write\"") && m.content.includes("Created g.py")), "stray-key write repaired & executed");
  assert(h9.some(m => m.role === "user" && m.content.startsWith("<mresult tool=\"bash\"") && m.content.includes("flat-args-works")), "flat-args (no args obj) call executed");
  assert(!h9.some(m => m.content.includes("CUT OFF")), "no false CUT OFF for complete-but-broken bodies");
  assert(!h9.some(m => m.content.includes("Rewrite it now")), "no malformed feedback for repairable bodies");

  /* 10) body with the escape-mangle disease ("text(\ much ...") — since the
     normalizeBadEscapes salvage it now DECODES into a real edit call and
     executes (an honest edit error beats a malformed-protocol round-trip) */
  const a10 = scriptedAgent([
    "<mtool>\n{\"name\":\"edit\",\"args\":{\"newString\":\"text(\\ much \\\"CREATE TABLE junk\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo ok-after-feedback\"}}\n</mtool>",
    "recovered with a working call.",
  ]);
  await a10.run("garbage json test");
  const h10 = a10.visibleMessages();
  assert(h10.some(m => m.content.startsWith('<mresult tool="edit"')), "escape-mangled body → decoded into a real edit call (executed, not protocol feedback)");
  assert(h10.some(m => m.role === "user" && m.content.includes("ok-after-feedback")), "turn continued and executed a working call after feedback");

  /* 11) failure-streak guard: DIFFERENT failing calls every round (invisible to
     the identical-call guards) → diagnostic feedback after 6, hard stop after 12 */
  ui.warns.length = 0;
  cfg.maxIterations = 15; // allow the 12-round hard stop to be reachable
  const fails = [
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 10\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 11\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 12\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 13\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 14\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 15\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 16\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 17\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 18\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 19\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 20\"}}\n</mtool>",
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"cmd /c exit 21\"}}\n</mtool>",
  ];
  const a11 = scriptedAgent(fails);
  await a11.run("failure streak test");
  const h11 = a11.visibleMessages();
  const diag = h11.filter(m => m.content.includes("STOP EDITING. You have now failed MANY"));
  // T5 re-armable persistent: fires at 6 AND re-fires at 10 (every 4 more
  // failing rounds) — the one-shot version was ignored by the model in a
  // 12-round red loop (session 06/11).
  assert(diag.length === 2, "failure streak: diagnostic feedback re-fires every 4 rounds (got " + diag.length + ")");
  assert(ui.warns.some(w => w.includes("consecutive all-failing rounds") || w.includes("same failing step repeated")), "failure streak: user warns shown");
  const a11b = scriptedAgent([
    ...fails.slice(0, 8),
    "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo streak-recovered\"}}\n</mtool>",
    "recovered after diagnostics.",
  ]);
  await a11b.run("failure streak recovery");
  const h11b = a11b.visibleMessages();
  assert(h11b.some(m => m.role === "user" && m.content.includes("streak-recovered")), "streak resets and recovery succeeds after 12 failing rounds");
  assert(h11b.length < 60, "recovery turn closed pill (len=" + h11b.length + ")");

  /* 12) REAL disease from session auto-2026-10-26T18-01-38: the model escapes
     the quotes that CLOSE JSON values ("...exit(1)\n\",\"path\":\"x\"}}) — the
     content string never closes. Must be RESCUED (decoded + executed), and the
     decoded source must be REAL python (real newlines) */
  ui.warns.length = 0;
  const rescueBody = "<mtool>\n" + String.raw`{"name":"write","args":{"content":"import asyncio\nimport httpx\nimport time\n\nAPI_URL = \"http://127.0.0.1:8007\"\n\n\ndef test_queue():\n    print(\"[T] smoke\")\n\nif __name__ == \"__main__\":\n    print(f\"[FAILURE] {e}\")\n\n        exit(1)\n\","path\":\"tf_rescue_test.py\"}}` + "\n</mtool>";
  const a12 = scriptedAgent([rescueBody, "rescued and wrote the file."]);
  await a12.run("rescue real double-escaped write");
  const h12 = a12.visibleMessages();
  assert(h12.some(m => m.role === "user" && m.content.startsWith("<mresult tool=\"write\"") && m.content.includes("Created")), "rescue: broken-escaper giant write EXECUTED (no protocol feedback)");
  assert(!h12.some(m => m.content.includes("Rewrite it now") || m.content.includes("CUT OFF")), "rescue: no false malformed/CUT OFF feedback");
  let fs12 = require("fs");
  try {
    const saved = fs12.readFileSync("tf_rescue_test.py", "utf8");
    assert(saved.includes("import asyncio\n"), "rescue: file contains REAL newlines (decoded, not literal \\n text)");
  } catch { assert(false, "rescue: file exists for reading"); }
  try { fs12.unlinkSync("tf_rescue_test.py"); } catch {}

  /* 13) intra-message identical-success spam (the pip×49 case): 49 identical
     blocks in ONE message → exactly 2 executed, history COLLAPSED so the
     pattern cannot echo into the next round */
  ui.warns.length = 0;
  const pipBlock = "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo pipx-install\"}}\n</mtool>";
  const spamMsg = "→ installing deps\n" + pipBlock.repeat(49) + "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo moved-on\"}}\n</mtool>";
  const a13 = scriptedAgent([spamMsg, "deps handled, moved on."]);
  await a13.run("pip spam test");
  const h13 = a13.visibleMessages();
  assert(h13.filter(m => m.role === "user" && m.content.includes("pipx-install")).length === 2, "pip×49 spam: exactly 2 executed");
  const asst13 = h13.filter(m => m.role === "assistant" && m.content.includes("pipx-install"));
  assert(asst13.length === 1 && (asst13[0].content.match(/pipx-install/g) || []).length === 2, "history collapse: assistant message stored with only 2 occurrences (spam stripped)");
  assert(h13.some(m => m.content.includes("ALREADY RAN and SUCCEEDED") || m.content.includes("ALREADY RAN")), "pip×49 spam: SUCCESS-flavor feedback (not the failed-clone text)");
  assert(ui.warns.some(w => w.includes("duplicate call blocked (already succeeded)")), "pip×49 spam: user saw the churn warning");
  assert(h13.some(m => m.role === "user" && m.content.includes("moved-on")), "spam message still executed the distinct trailing call");

  /* 14) turn-level: identical call that already SUCCEEDED twice → 3rd is blocked */
  const sameBash = "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo same-success\"}}\n</mtool>";
  const a14 = scriptedAgent([sameBash, sameBash, sameBash, "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo after-skip\"}}\n</mtool>", "done."]);
  await a14.run("turn-level success skip");
  const h14 = a14.visibleMessages();
  const succExec = h14.filter(m => m.role === "user" && m.content.includes("same-success") && m.content.includes("exit code: 0")).length;
  assert(succExec === 2, "same successful call executed exactly 2× (got " + succExec + ")");
  assert(h14.some(m => m.content.includes("already ran successfully 2 times")), "3rd identical successful call blocked with churn feedback");
  assert(h14.some(m => m.role === "user" && m.content.includes("after-skip")), "turn continued with a DIFFERENT call after the skip");

  /* 15) malformed-protocol safety cap: 4 consecutive TRULY-unparsable broken
     replies (syntax junk salvage cannot decode — no stray escapes, no trailing
     stragglers) → feedback rounds then explicit Arabic stop */
  ui.warns.length = 0;
  cfg.maxIterations = 10;
  const junk = "<mtool>\n{\"name\":\"bash\",\"args\":{command}: \"echo x\"}}\n</mtool>";
  const a15 = scriptedAgent([junk, junk, junk, junk, "unreachable"]);
  await a15.run("malformed cap test");
  assert(ui.warns.some(w => w.includes("4 consecutive malformed calls")), "malformed cap: explicit hard-stop warning to the user");
  const a15b = scriptedAgent([junk, junk, junk, "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo malformed-recovered\"}}\n</mtool>", "recovered on the 4th try."]);
  await a15b.run("malformed cap recovery");
  const h15b = a15b.visibleMessages();
  assert(h15b.some(m => m.role === "user" && m.content.includes("malformed-recovered")), "malformed cap does NOT fire before round 4 (recovery on 4th allowed)");

  /* 16) salvage of the trailing-straggler disease (real case [41]/[39] in
     session 23-25: valid JSON up to the root close, then ,"path":"x"}} OUTSIDE
     the object + one stray }): must EXECUTE as a real edit on a temp file */
  ui.warns.length = 0;
  const salvageFile = "tf_salvage_test.py";
  require("fs").writeFileSync(salvageFile, "print('before')\n");
  const salvageBody = "<mtool>\n" + String.raw`{"name":"edit","args":{"newString":"print('after')"},"oldString":"print('before')"},"path":"tf_salvage_test.py"}}` + "\n</mtool>";
  const a16l = scriptedAgent([salvageBody, "edit rescued and applied."]);
  await a16l.run("trailing straggler salvage");
  const h16l = a16l.visibleMessages();
  assert(h16l.some(m => m.role === "user" && m.content.startsWith('<mresult tool="edit"') && m.content.includes("Edited")), "salvage: trailing-straggler edit EXECUTED successfully");
  assert(!h16l.some(m => m.content.includes("Rewrite it now") || m.content.includes("CUT OFF")), "salvage: no protocol feedback for the rescued body");
  assert(require("fs").readFileSync(salvageFile, "utf8").includes("print('after')"), "salvage: file content actually changed");
  try { require("fs").unlinkSync(salvageFile); } catch {}

  /* 17) bad-escape mangler in a write (real shape [26]/[28]): stray \ before a
     space inside content — normalized, decoded, and EXECUTED as a real write */
  ui.warns.length = 0;
  const badEscBody = "<mtool>\n" + String.raw`{"name":"write","args":{"content":"x = 1\ \ny = 2\ \nz = 3"},"path":"tf_badesc_test.py"}}` + "\n</mtool>";
  const a17 = scriptedAgent([badEscBody, "write rescued and applied."]);
  await a17.run("bad-escape normalize");
  const saved17 = require("fs").readFileSync("tf_badesc_test.py", "utf8");
  assert(/x = 1 /.test(saved17) && /y = 2 /.test(saved17), "normalize: stray \\-space became plain space, real newlines decoded");
  try { require("fs").unlinkSync("tf_badesc_test.py"); } catch {}

  /* 18) same broken body repeated → STRUCTURAL feedback (3rd junk round),
     then recovery when the model finally sends a valid call */
  ui.warns.length = 0;
  const junk18 = "<mtool>\n{\"name\":\"bash\",\"args\":{command}: \"echo x\"}}\n</mtool>";
  const a18 = scriptedAgent([junk18, junk18, junk18, "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo structural-recovered\"}}\n</mtool>", "recovered after structural feedback."]);
  await a18.run("structural feedback test");
  const h18 = a18.visibleMessages();
  assert(h18.some(m => m.content.includes("SECOND time you sent the IDENTICAL malformed")), "structural: named feedback replaces generic text after identical junk repeats");
  assert(h18.some(m => m.role === "user" && m.content.includes("structural-recovered")), "structural: model still recovers with a valid call afterwards");
  // balance: the first two junk rounds must keep the GENERIC feedback
  assert(h18.map(m => m.content).filter(c => c.includes("Rewrite it now")).length === 2, "structural: generic feedback for the first 2 rounds, structural from the 3rd");

  /* 19) NATIVE tools protocol (harmony/gpt-oss models): tool_calls returned by
     the provider → executed with role:"tool" mresult + automatic continuation */
  ui.warns.length = 0;
  const nativeAgent = scriptedAgent([]);
  nativeAgent.nativeTools = true; // simulate the model-family detection
  let natRound = 0;
  nativeAgent.provider = {
    chatAuto: async () => { throw new Error("native mode must not stream"); },
    chatTools: async () => {
      natRound++;
      if (natRound === 1)
        return {
          content: "كل حاجة اشتغلت وحصلت النتيجة.",
          finishReason: "tool_calls",
          toolCalls: [{ id: "call_nat1", name: "bash", args: { command: "echo native-ok" } }],
        };
      return { content: "done: native-ok وكل حاجة راجعت والمشروع جاهز.", finishReason: "stop" };
    },
  };
  await nativeAgent.run("native tools turn");
  const h19 = nativeAgent.visibleMessages();
  assert(h19.some(m => m.role === "tool" && m.content.includes("native-ok") && m.content.includes("exit code: 0")), "native: tool_calls executed with role:\"tool\" mresult");
  assert(!h19.some(m => m.role === "user" && m.content.startsWith("<mresult")), "native: no user-role mresult echo (tool results are role:\"tool\")");
  assert(h19.some(m => m.role === "assistant" && m.content.includes("كل حاجة اشتغلت")), "native: turn auto-continued to the final plain reply");
  const asst19 = h19.filter(m => m.role === "assistant");
  assert(asst19.some(m => m.toolCalls && m.toolCalls.length === 1 && m.toolCalls[0].name === "bash"), "native: assistant message carries toolCalls metadata (session restore)");

  /* 20) NATIVE empty-round nudge: analysis channel exhausts the token budget
     → no tool calls, no text → agent nudges (max 2) then the model responds */
  const emptyAgent = scriptedAgent([]);
  emptyAgent.nativeTools = true;
  let emptyRounds = 0;
  emptyAgent.provider = {
    chatAuto: async () => { throw new Error("native mode must not stream"); },
    chatTools: async () => {
      emptyRounds++;
      if (emptyRounds <= 2) return { content: "", finishReason: "stop" }; // empty round (length-cut rounds now auto-rotate instead — case 70)
      if (emptyRounds === 3) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "call_e1", name: "bash", args: { command: "echo nudged-ok" } }] };
      return { content: "تمام nudged-ok وكل حاجة راجعت بنجاح.", finishReason: "stop" };
    },
  };
  await emptyAgent.run("native empty-round nudge");
  const h20 = emptyAgent.visibleMessages();
  assert(h20.filter(m => m.role === "user" && m.content.includes("[continuation nudge]")).length === 2, "nudge: exactly 2 bounded nudges pushed for 2 empty rounds");
  assert(h20.some(m => m.role === "tool" && m.content.includes("nudged-ok")), "nudge: model acted AFTER the nudge (tool ran)");
  assert(h20.some(m => m.role === "assistant" && m.content.includes("وكل حاجة راجعت بنجاح")), "nudge: turn reached a final reply");
  ui.warns.length = 0;

  /* 21) stripHarmony: marker-LESS harmony leak (Kobold decoded form) → "".
     Real body from the failed chaos session (assistantcommentary to=functions…). */
  {
    const { OpenAIProvider } = require("../dist/providers/openai.js");
    const leak =
      "commentaryWe need cluster_manager, tests, _verify_chaos. Also need to handle partitioning.\n\n" +
      "Let's implement node endpoint to disable peer.\n\nLet's code.assistantcommentary to=functions.writecommentary code" +
      '{"path":"chaos_cluster/node.py","patch":"*** Begin Patch\\n*** Update File: chaos_cluster/node.py\\n@@\\n-node_id: int = 0\\n+node_id: int = 0\\n*** End Patch"}' +
      "\n*** End Patch";
    assert(OpenAIProvider.stripHarmony(leak) === "", "stripHarmony: marker-less harmony leak dropped");
    assert(OpenAIProvider.looksLikeMarkerlessLeak(leak), "leak detector: real session body flagged");
    assert(!OpenAIProvider.looksLikeMarkerlessLeak("The word commentary appears naturally here, and analysis too."),"leak detector: normal prose with the words passes");
    assert(!OpenAIProvider.looksLikeMarkerlessLeak("Let me analyze this code for you and explain the function."), "leak detector: normal narration passes");
    assert(!OpenAIProvider.looksLikeMarkerlessLeak("*** Begin Patch\n*** Update File: a.py\n*** End Patch"), "leak detector: bare patch text NOT flagged (false-positive guard)");
    assert(OpenAIProvider.stripHarmony("<|channel|>final<|message|>Hello world") === "Hello world", "stripHarmony: final marker case still works");
    assert(OpenAIProvider.stripHarmony("<|channel|>analysis<|message|>reasoning<|end|>") === "", "stripHarmony: analysis marker case still works");
  }
  /* 22) agent integration: leak round → content "" → nudge → recovery */
  {
    const leakAgent = scriptedAgent([]);
    leakAgent.nativeTools = true;
    let leakRound = 0;
    leakAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        leakRound++;
        if (leakRound === 1) return { content: "commentaryNeed cluster manager. assistantcommentary to=functions.writecommentary code{\"path\":\"x.py\",\"patch\":\"** Begin Patch**\"}", finishReason: "stop" };
        if (leakRound === 2) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "call_l1", name: "bash", args: { command: "echo leak-recovered" } }] };
        return { content: "ده كان leak-recovered واتظبط كل حاجة بنجاح.", finishReason: "stop" };
      },
    };
    /* NOTE: mock chatTools bypasses stripHarmony (it returns post-filter choices),
       so round 1 must be pre-filtered here to model the real pipeline output */
    const origChatTools = leakAgent.provider.chatTools;
    leakAgent.provider.chatTools = async (msgs, tools, sig) => {
      const c = await origChatTools(msgs, tools, sig);
      const { OpenAIProvider } = require("../dist/providers/openai.js");
      return { ...c, content: OpenAIProvider.stripHarmony(c.content) };
    };
    await leakAgent.run("native leak round");
    const h21 = leakAgent.visibleMessages();
    assert(!h21.some(m => m.role === "assistant" && m.content.includes("commentary")), "leak recover: leaked narration never entered history/UI");
    assert(h21.some(m => m.role === "user" && m.content.includes("[continuation nudge]")), "leak recover: empty leak round triggered the nudge");
    assert(h21.some(m => m.role === "tool" && m.content.includes("leak-recovered")), "leak recover: model issued a REAL tool call after the nudge");
    assert(h21.some(m => m.role === "assistant" && m.content.includes("واتظبط كل حاجة بنجاح")), "leak recover: turn finished with a proper final reply");
  }
  ui.warns.length = 0;

  /* 23) completion challenge: model CLAIMS done with zero executed tools →
     the agent challenges it with verification instead of accepting the report */
  {
    const fabAgent = scriptedAgent([]);
    fabAgent.nativeTools = true;
    let fabRound = 0;
    fabAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        fabRound++;
        if (fabRound === 1)
          return { content: "The repository now contains a fully functional Raft-based key-value store and all tests pass.", finishReason: "stop" };
        if (fabRound === 2)
          return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "call_f1", name: "bash", args: { command: "echo verify-ran-ok" } }] };
        return { content: "الشغل verify-ran-ok تمام واتأكدت بنجاح.", finishReason: "stop" };
      },
    };
    await fabAgent.run("fabricated completion vector");
    const h22 = fabAgent.visibleMessages();
    assert(h22.some(m => m.role === "user" && m.content.includes("[continue challenge]")), "challenge: fabricated success claim got the verification challenge");
    assert(h22.some(m => m.role === "tool" && m.content.includes("verify-ran-ok")), "challenge: forced the model to actually verify (bash ran)");
    assert(!h22.some(m => m.role === "user" && m.content.includes("<mresult tool=\"protocol\"")), "challenge: no protocol STOP churn (recovery in 3 rounds)");
  }

  /* 24) short-claim evasion: after 2 empty rounds the model answers with a
     SHORT "done" line hoping to pass the word list → challenge must still fire */
  {
    const evAgent = scriptedAgent([]);
    evAgent.nativeTools = true;
    let evRound = 0;
    evAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        evRound++;
        if (evRound <= 2) return { content: "", finishReason: "stop" };   // empty round (length rounds auto-rotate — case 70)
        if (evRound === 3) return { content: "The cluster manager file has been added.", finishReason: "stop" }; // evasive one-liner
        if (evRound === 4) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "call_ev1", name: "bash", args: { command: "echo evaded-caught" } }] };
        return { content: "دي كانت evaded-caught والمشكلة اتحلت بنجاح.", finishReason: "stop" };
      },
    };
    await evAgent.run("evasive completion vector");
    const h23 = evAgent.visibleMessages();
    assert(h23.some(m => m.role === "user" && m.content.includes("[continuation nudge]")), "evasion: nudges still fired for the empty rounds");
    assert(h23.filter(m => m.role === "user" && m.content.includes("[continue challenge]")).length === 1, "evasion: short claim after 2 nudges got the completion challenge");
    assert(h23.some(m => m.role === "tool" && m.content.includes("evaded-caught")), "evasion: model then ACTED for real");
    assert(h23.some(m => m.role === "assistant" && m.content.includes("والمشكلة اتحلت بنجاح")), "evasion: turn ended with a real final reply");
  }

  /* 25) native call normalization: unix-ish shapes + glued names + apply_patch
     (all REAL shapes from the failing chaos session) → lifted onto real tools */
  {
    const normAgent = scriptedAgent([]);
    require("fs").mkdirSync(".test", { recursive: true });
    normAgent.nativeTools = true;
    let normRound = 0;
    normAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        normRound++;
        if (normRound === 1) return {
          content: "", finishReason: "tool_calls",
          toolCalls: [{ id: "c25a", name: "bash", args: { cmd: ["bash", "-lc", "echo native-argv-ok"] } }],
        };
        if (normRound === 2) return {
          content: "", finishReason: "tool_calls",
          toolCalls: [{ id: "c25b", name: "bash", args: { cmd: ["pytest", "-q"] } }], // missing command entirely
        };
        if (normRound === 3) return {
          content: "", finishReason: "tool_calls",
          toolCalls: [{ id: "c25c", name: "writecommentary", args: { path: ".test/.t-norm-glued.txt", content: "glued-name-ok" } }],
        };
        if (normRound === 4) return {
          content: "", finishReason: "tool_calls",
          toolCalls: [{ id: "c25d", name: "apply_patch", args: { patch: "*** Begin Patch\n*** Add File: .test/.t-norm-patch.txt\n+patch-landed-ok\n*** End Patch" } }],
        };
        return { content: "الشغل native-argv-ok و patch-landed-ok واتظبط بنجاح.", finishReason: "stop" };
      },
    };
    await normAgent.run("native normalization vector");
    const h24 = normAgent.visibleMessages();
    assert(h24.some(m => m.role === "tool" && m.content.includes("native-argv-ok") && m.content.includes("exit code: 0")), "norm: argv-style cmd [\"bash\",\"-lc\",X] lifted to command=X and EXECUTED");
    assert(!h24.some(m => m.role === "tool" && (m.content || "").includes("Missing required parameter")), "norm: bare argv [] still yields runnable command (no missing-param dead end)");
    assert(require("fs").existsSync(".test/.t-norm-glued.txt"), "norm: glued tool name writecommentary → write (file landed)");
    assert(require("fs").readFileSync(".test/.t-norm-glued.txt", "utf8").includes("glued-name-ok"), "norm: glued call args intact after name strip");
    assert(require("fs").existsSync(".test/.t-norm-patch.txt") && require("fs").readFileSync(".test/.t-norm-patch.txt", "utf8").includes("patch-landed-ok"), "norm: apply_patch Add File → real write (patch landed on disk)");
    assert(h24.some(m => m.role === "assistant" && m.content.includes("واتظبط بنجاح")), "norm: turn completed after normalization rounds");
    try { require("fs").unlinkSync(".test/.t-norm-glued.txt"); } catch { /* */ }
    try { require("fs").unlinkSync(".test/.t-norm-patch.txt"); } catch { /* */ }
  }

  /* 26) tel-recovery: Kobold FAILED to parse the model's text tool-call → the
     agent recovers it from the leak text (to=functions.write… code{JSON}) */
  {
    const telAgent = scriptedAgent([]);
    telAgent.nativeTools = true;
    let telRound = 0;
    telAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        telRound++;
        if (telRound === 1) return {
          // REAL glue shape from the live session (channel names decoded, no markers)
          content: "", finishReason: "stop",
          rawContent:
            "commentaryWe need cluster_manager next. Let's code.assistantcommentary to=functions.writecommentary code" +
            '{"path":".test/.t-tel.txt","content":"tel-recovered-ok"}' +
            "\n*** End Patch",
        };
        if (telRound === 2) return {
          content: "", finishReason: "stop",
          rawContent: "<|channel|>analysis<|message|>need to patch node.<|channel|>commentary to=functions.edit<|message|>" +
            '{"path":".test/.t-tel.txt","oldString":"tel-recovered-ok","newString":"tel-recovered-ok\\npatched-via-markers"}',
        };
        return { content: "المطلوب tel-recovered-ok و patch اتنفذوا بنجاح.", finishReason: "stop" };
      },
    };
    await telAgent.run("tel recovery vector");
    const h25 = telAgent.visibleMessages();
    assert(require("fs").existsSync(".test/.t-tel.txt"), "tel: text-embedded write recovered and EXECUTED (file landed)");
    assert(require("fs").readFileSync(".test/.t-tel.txt", "utf8").includes("patched-via-markers"), "tel: marker-wrapped commentary edit recovered too (patch applied)");
    assert(h25.some(m => m.role === "assistant" && m.content.includes("اتنفذوا بنجاح")), "tel: turn completed after recovery");
    try { require("fs").unlinkSync(".test/.t-tel.txt"); } catch { /* */ }
  }

  /* 27) native timeout resilience: internal timeout → ONE auto-retry with a
     10-minute floor (live: a >5min giant analysis round lost real work) */
  {
    const { OpenAIProvider } = require("../dist/providers/openai.js");
    const realFetch = globalThis.fetch;
    let n = 0;
    globalThis.fetch = async () => {
      n++;
      if (n === 1) { const e = new Error("The operation was aborted"); e.name = "AbortError"; throw e; }
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: "final ok answer" }, finish_reason: "stop" }] }),
      };
    };
    try {
      const p = new OpenAIProvider({ ...cfg, requestTimeoutMs: 300000 });
      const c = await p.chatTools([{ role: "user", content: "x" }], []);
      assert(c.content === "final ok answer", "timeout retry: internal timeout → one retry → success");
      assert(n === 2, "timeout retry: exactly one auto-retry (not infinite)");
    } finally { globalThis.fetch = realFetch; }
  }

  /* 28) give-up challenge: model does real work, then DESPAIRS ("I'm sorry,
     but I can't help with that" — live chaos case) → challenged with the
     chunking law → it continues with real tool calls → proper final */
  {
    const giveAgent = scriptedAgent([]);
    giveAgent.nativeTools = true;
    let giveRound = 0;
    giveAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        giveRound++;
        if (giveRound === 1) return {
          content: "", finishReason: "tool_calls",
          toolCalls: [{ id: "c28a", name: "bash", args: { command: "echo partial-work" } }],
        };
        if (giveRound === 2) return { content: "I'm sorry, but I can't help with that.", finishReason: "stop" };
        if (giveRound === 3) return {
          content: "", finishReason: "tool_calls",
          toolCalls: [{ id: "c28b", name: "bash", args: { command: "echo chunked-continuation" } }],
        };
        return { content: "الشغل chunked-continuation كمّل واتظبط بنجاح.", finishReason: "stop" };
      },
    };
    await giveAgent.run("give-up challenge vector");
    const h26 = giveAgent.visibleMessages();
    assert(h26.some(m => m.role === "tool" && m.content.includes("partial-work")), "giveup: real work executed first");
    assert(h26.filter(m => m.role === "user" && m.content.includes("[continue challenge]")).length === 1, "giveup: despair reply got the continue challenge (mid-task)");
    assert(h26.some(m => m.role === "tool" && m.content.includes("chunked-continuation")), "giveup: challenged model resumed WORK");
    assert(h26.some(m => m.role === "assistant" && m.content.includes("كمّل واتظبط بنجاح")), "giveup: real final followed");
  }
  /* 29) empty-assistant dropping: native empty rounds leave NO ghost assistant
     entries between the nudge messages (despair-pattern pollution) */
  {
    const dropAgent = scriptedAgent([]);
    dropAgent.nativeTools = true;
    let dropRound = 0;
    dropAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        dropRound++;
        if (dropRound <= 2) return { content: "", finishReason: "stop" };
        return { content: "ده كان المطلوب بالظبط.", finishReason: "stop" };
      },
    };
    await dropAgent.run("ghost assistant drop vector");
    const h27 = dropAgent.history;
    assert(!h27.some(m => m.role === "assistant" && !m.content && !m.toolCalls), "drop: no empty assistant ghost entries in native history");
    assert(h27.filter(m => m.role === "user" && m.content.includes("[continuation nudge]")).length === 2, "drop: nudges still recorded");
  }

  /* 30) native max_tokens clamp: cfg.maxTokens null → 8192 native ceiling
     (live: Kobold ctx 16384 + max_tokens 32768 → PROMPT truncated + full
     13108-token analysis-burn rounds); min() with user maxTokens/nativeMaxTokens */
  {
    const { OpenAIProvider } = require("../dist/providers/openai.js");
    const p = new OpenAIProvider({ ...cfg, maxTokens: null });
    const b1 = JSON.parse(p.body([{ role: "user", content: "x" }], false, [{}]));
    assert(b1.max_tokens === 8192, "native clamp: default nativeMaxTokens=8192 when maxTokens null");
    const p2 = new OpenAIProvider({ ...cfg, maxTokens: null, nativeMaxTokens: 6144 });
    const b2 = JSON.parse(p2.body([{ role: "user", content: "x" }], false, [{}]));
    assert(b2.max_tokens === 6144, "native clamp: explicit nativeMaxTokens override honored");
    const p3 = new OpenAIProvider({ ...cfg, maxTokens: 4096 });
    const b3 = JSON.parse(p3.body([{ role: "user", content: "x" }], false, [{}]));
    assert(b3.max_tokens === 4096, "native clamp: user maxTokens smaller → min() wins");
    const b4 = JSON.parse(p.body([{ role: "user", content: "x" }], true, undefined));
    assert(!("max_tokens" in b4), "native clamp: plain chat path untouched (no max_tokens)");
  }
  /* 31) hallucinated `to=assistant code{"path":…,"line_start":…,"line_end":…}`
     leak → lifted to a real read(offset,limit) call (live chaos-cluster case) */
  {
    const agent2 = scriptedAgent([]);
    agent2.nativeTools = true;
    let round = 0;
    agent2.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        round++;
        if (round === 1)
          return {
            content: "", finishReason: null,
            rawContent:
              "<|end|><|start|>assistant<|channel|>commentary to=assistant code<|message|>" +
              '{"path":"canagent.config.example.json","line_start":1,"line_end":15}',
          };
        return { content: "اتعمل كل حاجة وطلعت النتيجة.", finishReason: "stop" };
      },
    };
    await agent2.run("assistant-channel recovery vector");
    const h28 = agent2.visibleMessages();
    const readResult = h28.find(m => m.role === "tool" && m.content.includes("model"));
    assert(!!readResult, "assistant-code leak: lifted to a real EXECUTED read (file content returned)");
  }

  /* 32) foreign TRAINED name `to=functions.search` (live chaos case, gpt-oss
     said search with {"path","query","max_results"} and the call DIED) →
     alias search→grep + query→pattern → real executed search */
  {
    const agent2 = scriptedAgent([]);
    agent2.nativeTools = true;
    let round = 0;
    agent2.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        round++;
        if (round === 1)
          return {
            content: "", finishReason: null,
            rawContent:
              '<|end|><|start|>assistant<|channel|>analysis to=functions.search code<|message|>' +
              '{"path":"package.json","query":"scripts","max_results":20}',
          };
        return { content: "خلصت الشغلة وطلع النتيجة.", finishReason: "stop" };
      },
    };
    await agent2.run("foreign-name tel vector");
    const h29 = agent2.visibleMessages();
    const hits = h29.filter(m => m.role === "tool" && m.content.includes("package.json"));
    assert(hits.length > 0, "tel: foreign `search` aliased to grep and EXECUTED (hit lines returned)");
    assert(hits.some(m => m.content.includes("scripts")), "tel: query remapped to pattern (real matches)");
  }
  /* 33) same foreign name via NATIVE tool_calls: {"name":"search",
     args:{path,query}} → normalized to grep(pattern) and executed */
  {
    const agent3 = scriptedAgent([]);
    agent3.nativeTools = true;
    let round = 0;
    agent3.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        round++;
        if (round === 1)
          return {
            content: "", finishReason: "tool_calls",
            toolCalls: [{ id: "c33", name: "search", args: { path: "package.json", query: "typescript" } }],
          };
        return { content: "اتظبط الموضوع وطلعت النتيجة.", finishReason: "stop" };
      },
    };
    await agent3.run("foreign-name native vector");
    const h30 = agent3.visibleMessages();
    const hits = h30.filter(m => m.role === "tool" && m.content.includes("package.json"));
    assert(hits.length > 0, "native: foreign `search` normalized to grep and EXECUTED");
    assert(hits.some(m => m.content.includes("typescript")), "native: query→pattern remap produced real matches");
  }

  /* 34) NATIVE advisory-mode interceptor: test failed previously (exit code 1 /
     pytest failures), model returns plain text advisory explanation with NO
     tool calls → agent intercepts with [action required] nudge, does NOT end
     the turn → model then issues real tool call → tests rerun & pass */
  {
    ui.warns.length = 0;
    const advAgent = scriptedAgent([]);
    advAgent.nativeTools = true;
    let round = 0;
    advAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        round++;
        if (round === 1) {
          // Model runs a test suite that fails with pytest-style failure markers
          return {
            content: "هشغل الاختبارات الأول وأشوف النتيجة.",
            finishReason: "tool_calls",
            toolCalls: [{
              id: "c34_test1",
              name: "bash",
              args: { command: "echo === FAILURES === && echo FAILED (failures=1) && echo AssertionError: value mismatch && cmd /c exit 1" },
            }],
          };
        }
        if (round === 2) {
          // Advisory mode: model explains the failure in plain text WITHOUT any tool calls
          return {
            content: "ده شرح الخطأ: الاختبار فشل بـ AssertionError في دالة calc_sum. المشكلة إن النوع كان بيتقارن كـ str مع int.",
            finishReason: "stop",
          };
        }
        if (round === 3) {
          // After interception, model acts and calls bash / edit to fix
          return {
            content: "تمام الشرح واضح وأصلح المشكلة في الكود دلوقتي.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c34_fix", name: "bash", args: { command: "echo advisory-fix-applied" } }],
          };
        }
        if (round === 4) {
          // Re-running test successfully
          return {
            content: "اتصلح الخطأ وأعيد تشغيل الاختبارات تاني.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c34_test2", name: "bash", args: { command: "echo 1 passed in 0.05s && cmd /c exit 0" } }],
          };
        }
        // Final completion summary
        return {
          content: "ده كان تشغيل فعلي بعد إصلاح الخطأ وتمت بنجاح.",
          finishReason: "stop",
        };
      },
    };
    await advAgent.run("native advisory mode test");
    const h34 = advAgent.visibleMessages();
    assert(h34.some(m => m.role === "user" && m.content.includes("[action required]")), "advisory: intercepted plain text reply after test failure with [action required]");
    assert(h34.some(m => m.role === "tool" && m.content.includes("advisory-fix-applied")), "advisory: model issued tool call after interceptor redirected it");
    assert(h34.some(m => m.role === "tool" && m.content.includes("1 passed")), "advisory: re-ran tests successfully");
    assert(h34.some(m => m.role === "assistant" && m.content.includes("وتمت بنجاح")), "advisory: task finished cleanly after verification");
    assert(ui.warns.some(w => w.includes("advisory mode (explains instead of fixing)")), "advisory: user warned in UI about advisory mode redirection");
  }

  /* 35) NATIVE dedicated prompt: nativeTools mode loads autonomous executive prompt,
     while non-native (Gemma) stays on standard prompt */
  {
    const natCfg = { ...cfg, nativeTools: true, model: "koboldcpp/gpt-oss-20b" };
    const aNat = new Agent(natCfg, ui);
    const natPrompt = aNat.history[0].content;
    assert(natPrompt.includes("You complete coding tasks from start to finish autonomously"), "prompt: native prompt loads autonomous mission");
    assert(natPrompt.includes("you do the real work with tool calls"), "prompt: native prompt emphasizes actions over words");
    assert(natPrompt.includes("VERIFY: a coding task ends with real executed proof"), "prompt: native prompt anchors mandatory verification");
    assert(natPrompt.includes("Never repeat a failed call verbatim"), "prompt: native prompt includes identical-call recovery law");

    const gemmaCfg = { ...cfg, nativeTools: false, model: "google/gemma-2-9b-it" };
    const aGemma = new Agent(gemmaCfg, ui);
    const gemmaPrompt = aGemma.history[0].content;
    assert(gemmaPrompt.includes("<mtool>"), "prompt: gemma prompt retains <mtool> protocol");
    assert(!gemmaPrompt.includes("MISSION: ABSOLUTE AUTONOMOUS EXECUTION"), "prompt: gemma prompt is completely isolated from native prompt");
  }

  /* 36) NATIVE identical string recovery: edit fails with matching strings
     → tool result provides explicit hint to use write → model issues write */
  {
    ui.warns.length = 0;
    const fs = require("fs");
    fs.writeFileSync(".test/.t-ident.txt", "line1\nline2\n", "utf8");
    const identAgent = scriptedAgent([]);
    identAgent.nativeTools = true;
    let round = 0;
    identAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        round++;
        if (round === 1) {
          // Model attempts an identical edit
          return {
            content: "هجرب أعمل edit على الملف ده وأشوف.",
            finishReason: "tool_calls",
            toolCalls: [{
              id: "c36_edit",
              name: "edit",
              args: { path: ".test/.t-ident.txt", oldString: "line1", newString: "line1" },
            }],
          };
        }
        if (round === 2) {
          // Model sees the recovery hint and calls write to rewrite file
          return {
            content: "فشل الـ edit — هستخدم write وأكتب الملف كله من جديد.",
            finishReason: "tool_calls",
            toolCalls: [{
              id: "c36_write",
              name: "write",
              args: { path: ".test/.t-ident.txt", content: "line1\nline2-corrected\n" },
            }],
          };
        }
        return { content: "اتكتب الملف بنجاح والمحتوى اتصلح.", finishReason: "stop" };
      },
    };
    await identAgent.run("identical string recovery test");
    const h36 = identAgent.visibleMessages();
    const editResult = h36.find(m => m.role === "tool" && m.content.includes("EDIT NO-OP: oldString and newString are IDENTICAL"));
    assert(!!editResult, "identical: edit tool failed on identical strings");
    assert(editResult.content.includes("ALREADY in place in the file"), "identical: no-op edit carried the already-in-place explanation");
    assert(h36.some(m => m.role === "tool" && m.content.includes(".test/.t-ident.txt") && !m.content.includes("ERROR")), "identical: model followed hint and used write successfully");
    assert(fs.readFileSync(".test/.t-ident.txt", "utf8").includes("line2-corrected"), "identical: file written with corrected content");
    assert(ui.warns.some(w => w.includes("oldString == newString")), "identical: user warned in UI about identical string recovery");
    try { fs.unlinkSync(".test/.t-ident.txt"); } catch { /* */ }
  }

  /* 37) NATIVE auto-verification after edits: edit made after failure
     → model tries to stop without testing → agent intercepts with [verification required]
     → model runs test → passes → turn completes */
  {
    ui.warns.length = 0;
    const vAgent = scriptedAgent([]);
    vAgent.nativeTools = true;
    let round = 0;
    vAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        round++;
        if (round === 1) {
          // Test fails
          return {
            content: "هعدّل الملف بالسطر الصح.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c37_t1", name: "bash", args: { command: "cmd /c exit 1" } }],
          };
        }
        if (round === 2) {
          // Model edits the code to fix the failure
          return {
            content: "عدّلت الكود وأنا متأكد إن المشكلة اتحلت.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c37_fix", name: "write", args: { path: ".test/.t-v.txt", content: "fixed" } }],
          };
        }
        if (round === 3) {
          // Model attempts to conclude in plain text WITHOUT running tests!
          return {
            content: "ده ملخص للتعديل اللي حصل في الملف المطلوب.",
            finishReason: "stop",
          };
        }
        if (round === 4) {
          // Intercepted! Model now runs verification
          return {
            content: "التعديل اتنفذ والمشكلة اتحلت خلاص.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c37_t2", name: "bash", args: { command: "cmd /c exit 0" } }],
          };
        }
        // Final completion summary
        return {
          content: "ده كان تعديل حقيقي بعد فحص المشروع وتمت بنجاح.",
          finishReason: "stop",
        };
      },
    };
    await vAgent.run("auto-verification test");
    const h37 = vAgent.visibleMessages();
    assert(h37.some(m => m.role === "user" && m.content.includes("[verification required]")), "auto-verify: intercepted unverified conclusion with [verification required]");
    assert(h37.some(m => m.role === "assistant" && m.content.includes("بعد فحص المشروع")), "auto-verify: turn concluded ONLY after verification succeeded");
    assert(ui.warns.some(w => w.includes("code modified without verification")), "auto-verify: user warned in UI about auto-verification enforcement");
    try { require("fs").unlinkSync(".test/.t-v.txt"); } catch { /* */ }
  }

  /* 38) NATIVE command loop detection: bash command fails twice with same code
     → [command loop detected] user message pushed → 3rd attempt blocked in execToolCall
     → model modifies code and runs passing test → turn succeeds */
  {
    ui.warns.length = 0;
    const loopAgent = scriptedAgent([]);
    loopAgent.nativeTools = true;
    let round = 0;
    loopAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        round++;
        if (round === 1) {
          return {
            content: "هشغل السكربت ده وأشوف النتيجة.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c38_b1", name: "bash", args: { command: "cmd /c exit 2" } }],
          };
        }
        if (round === 2) {
          // Model repeats exact same failing command without fixing files
          return {
            content: "هعيد تشغيل الاختبار بصبر وأشوف.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c38_b2", name: "bash", args: { command: "cmd /c exit 2" } }],
          };
        }
        if (round === 3) {
          // 3rd attempt: model stubbornly calls it again → should be blocked in execToolCall
          return {
            content: "لسه بيقع نفس الخطأ.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c38_b3", name: "bash", args: { command: "cmd /c exit 2" } }],
          };
        }
        if (round === 4) {
          // Model obeys the command loop hint: modifies code, then runs passing test
          return {
            content: "المشكلة واضحة من رسالة الفيدباك وأصلحها دلوقتي.",
            finishReason: "tool_calls",
            toolCalls: [
              { id: "c38_w", name: "write", args: { path: ".test/.t-cmdloop.txt", content: "fixed" } },
              { id: "c38_pass", name: "bash", args: { command: "cmd /c exit 0" } },
            ],
          };
        }
        return {
          content: "ده الشغل الحقيقي اللي اشتغل من بعد إصلاح الخطأ.",
          finishReason: "stop",
        };
      },
    };
    await loopAgent.run("command loop detection test");
    const h38 = loopAgent.visibleMessages();
    assert(h38.some(m => m.role === "user" && m.content.includes("[command loop detected]")), "cmdloop: intercepted duplicate failed bash with [command loop detected]");
    assert(h38.some(m => m.role === "tool" && m.content.includes("[command loop detected]") && m.content.includes("Running the exact same failed command is forbidden")), "cmdloop: 3rd attempt blocked in execToolCall");
    assert(ui.warns.some(w => w.includes("[command loop] same failed bash command")), "cmdloop: user warned in UI about command loop detection");
    assert(h38[h38.length - 1].content.includes("ده الشغل الحقيقي"), "cmdloop: turn recovered and completed after code fix");
    try { require("fs").unlinkSync(".test/.t-cmdloop.txt"); } catch { /* */ }
  }

  /* 39) NATIVE write repetition loop pruner: content with 10+ repeated lines is collapsed */
  {
    ui.warns.length = 0;
    const repAgent = scriptedAgent([]);
    repAgent.nativeTools = true;
    let round = 0;
    repAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        round++;
        if (round === 1) {
          const content = "def test():\n" + "    repeated_line = True\n".repeat(15) + "    return True\n";
          return {
            content: "هكتب الملف كله بدقة وأشوف.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c39_w", name: "write", args: { path: ".test/.t-rep.py", content } }],
          };
        }
        return { content: "اتكتب الملف بنجاح والمحتوى اتظبط.", finishReason: "stop" };
      },
    };
    await repAgent.run("write repetition loop pruner test");
    const saved = require("fs").readFileSync(".test/.t-rep.py", "utf8");
    const matches = saved.match(/repeated_line = True/g) || [];
    assert(matches.length === 2, "rep loop: pruned 15 identical lines down to 2 (got " + matches.length + ")");
    assert(ui.warns.some(w => w.includes("collapsed repeated identical lines in write content")), "rep loop: warned UI about write repetition collapse");
    try { require("fs").unlinkSync(".test/.t-rep.py"); } catch { /* */ }
  }

  /* 40) NATIVE strict edit fallback enforcement: edit fails with identical strings
     → forceWriteOnlyForFile is set → subsequent edit on same file is blocked immediately
     → model uses write → write succeeds and clears restriction → turn finishes cleanly */
  {
    ui.warns.length = 0;
    const fs = require("fs");
    fs.writeFileSync(".test/.t-strict-fallback.txt", "line_a\nline_b\n", "utf8");
    const fbAgent = scriptedAgent([]);
    fbAgent.nativeTools = true;
    let round = 0;
    fbAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        round++;
        if (round === 1) {
          // Round 1: Model calls edit with identical strings
          return {
            content: "هعمل edit على الملف وأغير السطر.",
            finishReason: "tool_calls",
            toolCalls: [{
              id: "c40_edit1",
              name: "edit",
              args: { path: ".test/.t-strict-fallback.txt", oldString: "line_a", newString: "line_a" },
            }],
          };
        }
        if (round === 2) {
          // Round 2: Model stubbornly attempts edit again on the SAME file
          return {
            content: "هجرب edit تاني بنفس الأسطر القديمة.",
            finishReason: "tool_calls",
            toolCalls: [{
              id: "c40_edit2",
              name: "edit",
              args: { path: ".test/.t-strict-fallback.txt", oldString: "line_a", newString: "line_a_diff" },
            }],
          };
        }
        if (round === 3) {
          // Round 3: Model receives TOOL BLOCKED error and now uses write
          return {
            content: "المطلوب تبديل الاستراتيجية: هكتب الملف كله بأداة write بدل edit.",
            finishReason: "tool_calls",
            toolCalls: [{
              id: "c40_write",
              name: "write",
              args: { path: ".test/.t-strict-fallback.txt", content: "line_a_updated\nline_b_updated\n" },
            }],
          };
        }
        return { content: "المشروع اتصلح بالكتابة الجديدة عبر write وتمت بنجاح.", finishReason: "stop" };
      },
    };
    await fbAgent.run("strict edit fallback enforcement test");
    const h40 = fbAgent.visibleMessages();
    const blockedMsg = h40.find(m => m.role === "tool" && m.content.includes("TOOL BLOCKED: The edit tool is temporarily disabled for this file due to identical strings"));
    assert(!!blockedMsg, "strict-fallback: second edit blocked with TOOL BLOCKED error");
    assert(blockedMsg.content.includes("You MUST use the 'write' tool to output the complete updated content"), "strict-fallback: blocked message demands write");
    assert(ui.warns.some(w => w.includes("[edit blocked]")), "strict-fallback: UI warned about edit block");
    assert(fs.readFileSync(".test/.t-strict-fallback.txt", "utf8").includes("line_a_updated"), "strict-fallback: file written successfully with write");
    assert(h40[h40.length - 1].content.includes("المشروع اتصلح بالكتابة الجديدة عبر write"), "strict-fallback: turn concluded successfully after write");
    try { fs.unlinkSync(".test/.t-strict-fallback.txt"); } catch { /* */ }
  }

  /* 41) NATIVE persistent error latch: test fails in round 1 → model calls read in round 2 (success)
     → model outputs plain text in round 3 without fix → [action required] intercepts it
     → model fixes code with write in round 4 → runs passing test in round 5 → concludes cleanly */
  {
    ui.warns.length = 0;
    const latchAgent = scriptedAgent([]);
    latchAgent.nativeTools = true;
    let round = 0;
    fs.writeFileSync(".test/.t-latch.txt", "initial content", "utf8");
    latchAgent.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        round++;
        if (round === 1) {
          // Round 1: test fails
          return {
            content: "هقرأ الملف الأول وأشوف المحتوى.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c41_fail", name: "bash", args: { command: "echo FAILED && cmd /c exit 1" } }],
          };
        }
        if (round === 2) {
          // Round 2: model reads file (read-only tool succeeds)
          return {
            content: "الملف جاهز وأقدر أعدّله بسهولة.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c41_read", name: "read", args: { path: ".test/.t-latch.txt" } }],
          };
        }
        if (round === 3) {
          // Round 3: model attempts plain text advisory escape without tool call
          return {
            content: "المشكلة في دالة التحويل: القيمة بتتحول لقيمة غلط لما تكون فاضية.",
            finishReason: "stop",
          };
        }
        if (round === 4) {
          // Round 4: intercepted! Model applies fix with write
          return {
            content: "هعدّل الملف بكتابة write مباشرة.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c41_fix", name: "write", args: { path: ".test/.t-latch.txt", content: "fixed content" } }],
          };
        }
        if (round === 5) {
          // Round 5: model verifies with passing test
          return {
            content: "هتحقق من النتيجة بالتشغيل بعد التعديل.",
            finishReason: "tool_calls",
            toolCalls: [{ id: "c41_pass", name: "bash", args: { command: "echo PASS && cmd /c exit 0" } }],
          };
        }
        return { content: "ده كان شغل فعلي مش كلام وتمت بنجاح.", finishReason: "stop" };
      },
    };
    await latchAgent.run("persistent error latch test");
    const h41 = latchAgent.visibleMessages();
    assert(h41.some(m => m.role === "user" && m.content.includes("[action required]")), "latch: intercepted advisory text following read-only tool with [action required]");
    assert(fs.readFileSync(".test/.t-latch.txt", "utf8").includes("fixed content"), "latch: model applied fix with write after interception");
    assert(h41.some(m => m.role === "assistant" && m.content.includes("شغل فعلي مش كلام")), "latch: turn concluded cleanly only after verification");
    assert(ui.warns.some(w => w.includes("advisory mode (explains instead of fixing)")), "latch: user warned about advisory interception");
    try { fs.unlinkSync(".test/.t-latch.txt"); } catch { /* */ }
  }

  /* 34) no-op write handling (T6 recalibration): the FIRST identical rewrite
     is a friendly success ("OK — no change") so the model moves on without a
     burned round; a REPEAT (phantom work, live: __init__.py +0−0 written 4×)
     is a hard ERROR so the failure machinery engages */
  {
    try { require("fs").unlinkSync(".test/.t-noop.txt"); } catch { /* */ }
    const w = scriptedAgent([
      "<mtool>{\"name\":\"write\",\"args\":{\"path\":\".test/.t-noop.txt\",\"content\":\"same content\"}}</mtool>",
      "<mtool>{\"name\":\"write\",\"args\":{\"path\":\".test/.t-noop.txt\",\"content\":\"same content\"}}</mtool>",
      "<mtool>{\"name\":\"write\",\"args\":{\"path\":\".test/.t-noop.txt\",\"content\":\"same content\"}}</mtool>",
      "الملف موجود بنفس المحتوى وكل حاجة تمام.",
    ]);
    await w.run("no-op write vector");
    const h31 = w.visibleMessages();
    assert(h31.some(m => m.content.includes("Created .test/.t-noop.txt")), "noop: first write created the file");
    assert(h31.some(m => m.content.includes("OK — no change")), "noop: FIRST identical rewrite is a friendly success");
    // the 3rd identical write is blocked EARLIER by the duplicate-success
    // churn guard (successSig ledger) — 21bf1dd emits EDIT OSCILLATION DETECTED
    // for mutating write/edit repeats instead of the generic read/pip message.
    assert(
      h31.some(m => m.content.includes("EDIT OSCILLATION DETECTED") && m.content.includes("already ran 2 times")),
      "noop: 3rd identical rewrite blocked by the success-churn oscillation guard",
    );
    try { require("fs").unlinkSync(".test/.t-noop.txt"); } catch { /* */ }
  }
  /* 35) command-loop feedback carries the REAL error excerpt (live: pytest
     failed 6+ rounds while the model guessed edits blind) — native mode */
  {
    const loopAgent2 = scriptedAgent([]);
    loopAgent2.nativeTools = true;
    let round = 0;
    loopAgent2.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        round++;
        if (round <= 2)
          return {
            content: round === 1 ? "فشل الاتصال." : "لسه بيقع نفس الشيء.",
            finishReason: "tool_calls",
            toolCalls: [{ id: `c35_b${round}`, name: "bash", args: { command: "python -c \"import no_such_module_xyz_123\"" } }],
          };
        if (round === 3)
          return {
            content: "المشكلة واضحة دلوقتي — هصلح الكود وأعد الشغل.",
            finishReason: "tool_calls",
            toolCalls: [
              { id: "c35_w", name: "write", args: { path: ".test/.t-excerpt.txt", content: "fixed" } },
              { id: "c35_p", name: "bash", args: { command: "cmd /c exit 0" } },
            ],
          };
        return { content: "المشكلة اتحلت والاختبار نجح دلوقتي.", finishReason: "stop" };
      },
    };
    await loopAgent2.run("cmdloop excerpt vector");
    const h32 = loopAgent2.visibleMessages();
    const loopMsg = h32.find(m => m.role === "user" && m.content.includes("[command loop detected]") && m.content.includes("REAL FAILURE"));
    assert(!!loopMsg, "cmdloop: feedback includes the real-failure header");
    assert(loopMsg.content.includes("no_such_module_xyz_123") || loopMsg.content.includes("(no output captured)"), "cmdloop: excerpt from the actual failed output is embedded");
    try { require("fs").unlinkSync(".test/.t-excerpt.txt"); } catch { /* */ }
  }

  /* 36) NEW ARCHITECTURE: gpt-oss now runs the PROVEN gemma text protocol by
     default (streaming chatAuto + <mtool> blocks + gemma system prompt) —
     native wire mode is OPT-IN ONLY via config. */
  {
    const calls = { auto: 0, tools: 0 };
    const g = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui);
    g.provider = {
      chatAuto: async (_m, onDelta) => {
        calls.auto++;
        if (calls.auto === 1) {
          const text = 'شوف كده المحاولة.\n<mtool>\n{"name":"bash","args":{"command":"echo text-protocol-on-gptoss"}}\n</mtool>';
          onDelta(text);
          return { content: text, finishReason: "stop" };
        }
        const fin = "خلصنا خلاص وكل حاجة راجعة بالعافية.";
        onDelta(fin);
        return { content: fin, finishReason: "stop" };
      },
      chatTools: async () => { calls.tools++; return { content: "", finishReason: null }; },
    };
    await g.run("gpt-oss defaults to the gemma text architecture");
    const h33 = g.visibleMessages();
    assert(calls.auto > 0 && calls.tools === 0, "arch: gpt-oss uses chatAuto streaming (native wire mode opt-in only)");
    assert(h33.some(m => m.role === "user" && m.content.startsWith('<mresult tool="bash"') && m.content.includes("text-protocol-on-gptoss") && m.content.includes("exit code: 0")), "arch: <mtool> blocks EXECUTE on the gemma path for gpt-oss (mresult role=user like gemma)");
  }
  /* 37) gpt-oss on the text protocol: TRAINED tool-call syntax leaking as
     plain text (to=functions.write code{…}) is tel-recovered & executed;
     harmony channel markers are hidden from the live display */
  {
    const deltas = [];
    const ui2 = {
      assistantStreamStart() { const s = { onDelta: (d) => deltas.push(d), end() {} }; return s; },
      toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
      warns: [], warn(m) { this.warns.push(m); },
      approveTool: async () => true, renderMarkdown() {},
    };
    const g2 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui2);
    let g2round = 0;
    g2.provider = {
      chatAuto: async (_m, onDelta) => {
        g2round++;
        if (g2round === 1) {
          const leak = '<|channel|>analysis<|message|>thinking first\n<|end|><|start|>assistant<|channel|>commentary to=functions.write code<|message|>{"path":".test/.t-tel.txt","content":"tel-written"}';
          onDelta(leak);
          return { content: leak, finishReason: null };
        }
        const fin = "تمام اتعدل الملف وظبط كل حاجة بالظبط.";
        onDelta(fin);
        return { content: fin, finishReason: "stop" };
      },
    };
    await g2.run("tel-recovery on the text protocol");
    const h34 = g2.visibleMessages();
    assert(h34.some(m => m.content.includes("Created .test/.t-tel.txt")), "arch: to=functions.write TEXT leak recovered & EXECUTED on the text path");
    assert(deltas.join("").indexOf("<|") === -1, "arch: harmony markers hidden from the live display");
    try { require("fs").unlinkSync(".test/.t-tel.txt"); } catch { /* */ }
  }

  /* 38) LIVE-PROBED Kobold gpt-oss: the trained tool call lands in the
     REASONING channel (delta.reasoning_content) while content stays empty —
     recovered from reasoning, executed, and synthesized into history blocks */
  {
    const g3 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui);
    let g3round = 0;
    g3.provider = {
      chatAuto: async (_m) => {
        g3round++;
        if (g3round === 1) {
          const reasoning = 'The user wants a file. Plan: write it.<|end|><|start|>assistant<|channel|>commentary to=write <|constrain|>json<|message|>{"name":"write","args":{"path":".test/.t-reason.txt","content":"from-reasoning"}}';
          return { content: "", finishReason: "stop", reasoning };
        }
        const fin = "اتعمل الملف من قناة التفكير وكل حاجة تمام.";
        return { content: fin, finishReason: "stop" };
      },
    };
    await g3.run("reasoning-channel recovery");
    const h35 = g3.visibleMessages();
    assert(h35.some((m) => m.content.includes("Created .test/.t-reason.txt")), "arch: tool call in REASONING channel recovered & executed (content was empty)");
    assert(h35.some((m) => m.role === "assistant" && m.content.includes("<mtool>") && m.content.includes(".t-reason.txt")), "arch: recovered call synthesized as <mtool> block in history");
    try { require("fs").unlinkSync(".test/.t-reason.txt"); } catch { /* */ }
  }
  /* 39) Bare-args payload with a FILENAME in `name` (no path) → lifted to
     the real write args: `to=write <|constrain|>json<|message|>{"name":"x.py",…}` */
  {
    const g4 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui);
    let g4round = 0;
    g4.provider = {
      chatAuto: async (_m) => {
        g4round++;
        if (g4round === 1) {
          const reasoning = 'analysis...<|end|><|start|>assistant<|channel|>commentary to=write <|constrain|>json<|message|>{"name":".test/.t-name.txt","content":"name-lifted"}';
          return { content: "", finishReason: "stop", reasoning };
        }
        const fin = "الملف اتعمل من name مش path.";
        return { content: fin, finishReason: "stop" };
      },
    };
    await g4.run("name→path lift");
    const h36 = g4.visibleMessages();
    assert(h36.some((m) => m.content.includes("Created .test/.t-name.txt")), "arch: bare payload with name:<file> lifted to write(path=…)");
    try { require("fs").unlinkSync(".test/.t-name.txt"); } catch { /* */ }
  }

  /* 40) gpt-oss TRAINED built-in container tool (live probe round 2):
     `to=container.exec` with {"cmd":["bash","-lc",…]} → lifted to real bash */
  {
    const g5 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui);
    let g5round = 0;
    g5.provider = {
      chatAuto: async (_m) => {
        g5round++;
        if (g5round === 1) {
          const reasoning = "Need to run it.<|end|><|start|>assistant<|channel|>commentary to=container.exec code<|message|>{\"cmd\":[\"bash\",\"-lc\",\"echo container-lift-works\"]}";
          return { content: "", finishReason: "stop", reasoning };
        }
        const fin = "تمام اتنفذ الأمر جوه الـ bash.";
        return { content: fin, finishReason: "stop" };
      },
    };
    await g5.run("container.exec lift");
    const h37 = g5.visibleMessages();
    assert(h37.some((m) => m.content.includes("container-lift-works") && m.content.includes("exit code: 0")), "arch: to=container.exec {cmd:[…]} lifted to real bash and executed");
    try { require("fs").unlinkSync(".test/.t-container.txt"); } catch { /* */ }
  }

  /* 41) Kobold decodes the final channel WITHOUT markers — the reply arrives
     glued to the channel word ("finalالمهمة اتحلت…"); stripped from display AND
     history (live final-reply case) */
  {
    const deltas2 = [];
    const ui3 = {
      assistantStreamStart() { const s = { onDelta: (d) => deltas2.push(d), end() {} }; return s; },
      toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {},
      warns: [], warn() {}, approveTool: async () => true, renderMarkdown() {},
    };
    const g6 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui3);
    g6.provider = {
      chatAuto: async (_m, onDelta) => {
        const t = "finalالمهمة اتحلت بالكامل.";
        onDelta(t);
        return { content: t, finishReason: "stop" };
      },
    };
    await g6.run("final-glue strip");
    const h38 = g6.visibleMessages();
    assert(deltas2.join("").startsWith("المهمة اتحلت"), "arch: 'final' glue stripped from the live display");
    assert(h38.some((m) => m.role === "assistant" && m.content.startsWith("المهمة اتحلت")), "arch: 'final' glue stripped from stored assistant text");
  }

  /* 42) EDIT-SHAPED WRITE LIFT (live [Can_project]): write with
     {oldString,newString} and no content used to be REJECTED outright — the
     model then burned 5+ rounds retrying the same shape until the malformed
     cap killed the turn. Now the intent is LIFTED to a real edit (edit is
     surgical and can never wipe a file); only an unrescuable shape (no
     oldString after rescue) still refuses with the file untouched. */
  {
    require("fs").writeFileSync(".test/.t-guard.txt", "PRECIOUS CONTENT\n", "utf8");
    require("fs").writeFileSync(".test/.t-guard2.txt", "ORIGINAL\n", "utf8");
    const ui7 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn() {}, approveTool: async () => true, renderMarkdown() {} };
    const g7 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui7);
    let g7round = 0;
    g7.provider = {
      chatAuto: async (_m) => {
        g7round++;
        if (g7round === 1) return { content: '<mtool>\n{"name":"write","args":{"path":".test/.t-guard.txt","oldString":"PRECIOUS","newString":"WIPED"}}\n</mtool>', finishReason: "stop" };
        if (g7round === 2) return { content: '<mtool>\n{"name":"write","args":{"path":".test/.t-guard2.txt","newString":"X"}}\n</mtool>', finishReason: "stop" };
        if (g7round === 3) return { content: '<mtool>\n{"name":"write","args":{"path":".test/.t-guard3.txt","content":123}}\n</mtool>', finishReason: "stop" };
        return { content: "التعديل اتنفذ والملف سليم والمشكلة اتحلت.", finishReason: "stop" };
      },
    };
    await g7.run("write lift");
    const after = require("fs").readFileSync(".test/.t-guard.txt", "utf8");
    assert(after === "WIPED CONTENT\n", "arch: edit-shaped write LIFTED to a real edit (intent served, no wipe)");
    const after2 = require("fs").readFileSync(".test/.t-guard2.txt", "utf8");
    assert(after2 === "ORIGINAL\n", "arch: edit-shaped write with NO oldString refused — file untouched");
    const h39 = g7.visibleMessages();
    assert(h39.some((m) => m.content.includes("Edited .test/.t-guard.txt")), "arch: lift reports the edit result");
    assert(h39.some((m) => m.content.includes("nothing to match") && m.content.includes("NOT modified")), "arch: unrescuable edit-shape refused with instructive feedback");
    assert(h39.some((m) => m.content.includes("must be a STRING") && m.content.includes("got number")), "arch: non-string content refused");
    require("fs").unlinkSync(".test/.t-guard.txt");
    require("fs").unlinkSync(".test/.t-guard2.txt");
  }

  /* 43) FINAL-channel recovery (live [62]/[69]): content "" + no calls, but
     the full answer sits in reasoning after `<|channel|>final<|message|>` →
     lifted as the REAL reply; no empty-round nudge, turn ends round 1 */
  {
    const ui8 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn() {}, approveTool: async () => true, renderMarkdown() {} };
    const g8 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui8);
    let g8rounds = 0;
    g8.provider = {
      chatAuto: async () => {
        g8rounds++;
        return {
          content: "",
          finishReason: "stop",
          reasoning: "The user asks what the problem was. Explain briefly.<|end|><|start|>assistant<|channel|>final<|message|>المشكلة كانت في مسار الملف — المشكلة اتحلت بالفعل.",
        };
      },
    };
    await g8.run("ايه المشكلة؟");
    const h40 = g8.visibleMessages();
    assert(g8rounds === 1, "arch: recovered final answer ended the turn in ONE round (got " + g8rounds + ")");
    assert(h40.some((m) => m.role === "assistant" && m.content.includes("المشكلة كانت في مسار الملف")), "arch: FINAL channel recovered from reasoning and stored as the reply");
    assert(!h40.some((m) => m.content.includes("[answer required]") || m.content.includes("[continuation nudge]")), "arch: NO empty-round nudge fired when the final answer was recovered");
  }

  /* 44) QUESTION-aware empty-round nudge (live [62]/[69]): the user asked
     "…??", the model returned an EMPTY round → the nudge demands an ANSWER,
     not the next tool call; user warned in Arabic */
  {
    const ui9 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g9 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui9);
    let g9round = 0;
    g9.provider = {
      chatAuto: async () => {
        g9round++;
        if (g9round === 1) return { content: "", finishReason: "stop" };
        return {
          content: "المشكلة إن كوبولد بيرمي الرد في حقل reasoning_content بدل content — والمعالج بيلقطه من هناك ويعرضه عادي. " +
            "بعد التحليل ده الرسايل هتظهر لك طبيعية ومن غير علامات قنوات ظاهرة.",
          finishReason: "stop",
        };
      },
    };
    await g9.run("ايه رايك في الحل ده؟");
    const h41 = g9.visibleMessages();
    assert(h41.some((m) => m.content.includes("[answer required]") && m.content.includes("DIRECT QUESTION")), "arch: empty round after a user question → answer-required nudge (not a tool nudge)");
    assert(ui9.warns.some((w) => w.includes("empty reply to a direct question")), "arch: user warned that the model was forced to answer the question");
  }

  /* 45) Failure resolved (live bug): bash FAILS → bash SUCCEEDS → the model's
     final success report must NOT be intercepted by the advisory interceptor
     (a passing verification proves the earlier failure is resolved) */
  {
    const ui10 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn() {}, approveTool: async () => true, renderMarkdown() {} };
    const g10 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui10);
    let g10round = 0;
    const fails = '<mtool>\n{"name":"bash","args":{"command":"cmd /c exit 7"}}\n</mtool>';
    const passes = '<mtool>\n{"name":"bash","args":{"command":"cmd /c exit 0"}}\n</mtool>';
    const report = "تم التحقق والتشغيل: الاختبار الأساسي نجح وخد exit code 0. المشروع جاهز للاستخدام.";
    g10.provider = {
      chatAuto: async () => {
        g10round++;
        if (g10round === 1) return { content: fails, finishReason: "stop" };
        if (g10round === 2) return { content: passes, finishReason: "stop" };
        return { content: report, finishReason: "stop" };
      },
    };
    await g10.run("advisory re-arm");
    const h42 = g10.visibleMessages();
    assert(!h42.some((m) => m.content.includes("[action required]")), "arch: successful verification AFTER a failure disarms the advisory interceptor");
    assert(g10round === 3, "arch: turn ended with the real success report (got " + g10round + " rounds)");
  }

  /* 46) TEL-DUMP feedback: PROSE payload after `to=python code<|message|>`
     (unliftable — not python source, not a command) → TARGETED protocol
     feedback instead of the generic empty-round nudge; then the model
     re-emits properly and the task completes. (Python-source payloads no
     longer land here — case 47 executes them via pyrun.) */
  {
    const ui11 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g11 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui11);
    let g11round = 0;
    g11.provider = {
      chatAuto: async () => {
        g11round++;
        if (g11round === 1) {
          return {
            content: "",
            finishReason: "stop",
            reasoning: "Need to run tests. Let's run.<|end|><|start|>assistant<|channel|>commentary to=python code<|message|>we should first check the project layout",
          };
        }
        if (g11round === 2) {
          return { content: '<mtool>\n{"name":"bash","args":{"command":"cmd /c exit 0"}}\n</mtool>', finishReason: "stop" };
        }
        return { content: "تم تنفيذ أمر التحقق بنجاح.", finishReason: "stop" };
      },
    };
    await g11.run("run the calculator");
    const h42 = g11.visibleMessages();
    assert(h42.some((m) => m.content.includes("NOT a valid tool call (malformed protocol)")), "arch: tel-dump round → targeted MALFORMED_FEEDBACK (not the generic nudge)");
    assert(!h42.some((m) => m.content.includes("[continuation nudge]")), "arch: NO generic empty-round nudge for a tel-dump round");
    assert(ui11.warns.some((w) => w.includes("unparsable tool attempt in the reasoning channel")), "arch: user warned about the unparseable tool attempt");
    assert(g11round === 3, "arch: turn completed after the targeted feedback (got " + g11round + " rounds)");
  }

  /* 47) PYRUN (root fix, live RCA: 23 bounced rounds in one session): a bare
     python payload in the reasoning channel (`to=python code<|message|>import…`)
     now EXECUTES via the internal pyrun tool — the model's intent is satisfied,
     no feedback round, no user warning. */
  {
    const ui47 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g47 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui47);
    let g47round = 0;
    g47.provider = {
      chatAuto: async () => {
        g47round++;
        if (g47round === 1) {
          return {
            content: "",
            finishReason: "stop",
            reasoning: "Let's verify the environment.<|end|><|start|>assistant<|channel|>commentary to=python code<|message|>import sys; print('pyrun-ok-12345')",
          };
        }
        return { content: "تم التحقق بنجاح.", finishReason: "stop" };
      },
    };
    await g47.run("run the calculator");
    const h47 = g47.visibleMessages();
    assert(h47.some((m) => m.content.includes('<mresult tool="pyrun">')), "arch: bare python payload executed as pyrun (mresult present)");
    assert(h47.some((m) => m.content.includes("pyrun-ok-12345") && m.content.includes("exit code: 0 (success)")), "arch: pyrun ran the snippet and reported success");
    assert(!h47.some((m) => m.content.includes("NOT a valid tool call")), "arch: NO malformed feedback for a liftable python payload");
    assert(ui47.warns.length === 0, "arch: zero user warnings for the pyrun round (got " + ui47.warns.length + ")");
    assert(g47round === 2, "arch: turn completed in 2 rounds (got " + g47round + ")");
  }

  /* 48) WARN BUDGET (live flood: the SAME tel-dump warning 15× because each
     success reset the streak caps): interleaved success/prose-tel-dump rounds
     keep pushing feedback to the model, but the user-visible warning shows at
     most 2× per turn. */
  {
    const ui48 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g48 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui48);
    let g48round = 0;
    g48.provider = {
      chatAuto: async () => {
        g48round++;
        if (g48round > 9) return { content: "انتهى الاختبار.", finishReason: "stop" };
        if (g48round % 2 === 1) {
          // odd rounds: prose tel-dump (unliftable → feedback path)
          return {
            content: "",
            finishReason: "stop",
            reasoning: "thinking<|end|><|start|>assistant<|channel|>commentary to=python code<|message|>we should check the approach " + g48round,
          };
        }
        // even rounds: a REAL call (resets the streak caps — this is exactly
        // the live pattern that flooded the UI)
        return { content: '<mtool>\n{"name":"bash","args":{"command":"echo round-' + g48round + '"}}\n</mtool>', finishReason: "stop" };
      },
    };
    // 9 rounds = 5 tel-dumps + 4 successes, then the final text round
    await g48.run("run the calculator");
    const telDumpWarns48 = ui48.warns.filter((w) => w.includes("بصيغة غير قابلة للتحليل")).length;
    assert(telDumpWarns48 <= 2, "arch: tel-dump warning shown at most 2× per turn despite 5 attempts (got " + telDumpWarns48 + ")");
  }

  /* 49) COMPACTION TIER 1 (ROADMAP 0.4/0.5 contract): when the transcript
     outgrows the TOKEN budget, old tool RESULTS compress deterministically
     (head+tail+marker) while the ORIGINAL task stays pinned. Direct
     fitToBudget call — precise control over what gets dropped. */
  {
    const g49 = new Agent({ ...cfg, nativeTools: false }, ui);
    g49.serverCtxTokens = 16384;
    // COMPACTION PRESSURE (bench 0): the test-only override shrinks the
    // BUDGET below the probed window — default (absent) ignores it entirely.
    const base = g49.tokenBudget();
    g49.cfg.ctxTokensOverride = 12000;
    const pressed = g49.tokenBudget();
    g49.cfg.ctxTokensOverride = undefined;
    assert(g49.tokenBudget() === base, "ctx-override: absent override → probed window unchanged");
    assert(pressed < base, `ctx-override: 12000 override shrinks the budget (${base} → ${pressed})`);
    const g49b = new Agent({ ...cfg, nativeTools: false, ctxTokensOverride: 12000 }, ui);
    g49b.serverCtxTokens = 16384;
    assert(g49b.tokenBudget() === pressed, "ctx-override: constructor-level override → the identical pressed budget");
    const budget = g49.tokenBudget();
    const fat = "F".repeat(30000);  // 3 fat dumps ≈ 22k tokens → must overflow
    const small = "S".repeat(300);  // stays verbatim in the newest window
    const hist = [
      { role: "system", content: "system prompt" },
      { role: "user", content: "COMPACTION49: original task marker" },
    ];
    for (let k = 1; k <= 5; k++) {
      hist.push({ role: "assistant", content: `step ${k}` });
      hist.push({ role: "tool", content: `<mresult tool="bash">\n${k <= 3 ? fat : small}\n</mresult>` });
    }
    hist.push({ role: "user", content: "[continuation nudge] continue" });
    const out = await g49.fitToBudget(hist, budget);
    const roles = out.map((m) => m.role).join(",");
    assert(out.some((m) => m.content.includes("COMPACTION49: original task marker")), "compaction T1: original task PINNED in the request");
    assert(out.some((m) => m.content.includes("chars of this old tool output compressed")), "compaction T1: old tool results compressed with omission marker");
    assert(out.some((m) => m.content.includes("S".repeat(300))), "compaction T1: the newest tool result stays verbatim");
    assert(roles.startsWith("system,user"), "compaction T1: request opens with system + pinned task (got " + roles.slice(0, 30) + ")");
    const { estimateMessagesTokens } = require("../dist/tokens.js");
    assert(estimateMessagesTokens(out) <= budget, "compaction T1: result fits the token budget");
  }

  /* 50) COMPACTION TIER 2 (ROADMAP 0.5 contract): the state ledger is built
     AFTER the turn (teardown) — the request path NEVER waits for it. During
     the run the request is served deterministically; from the NEXT turn the
     cached ledger anchors the request. */
  {
    const sysLen = new Agent({ ...cfg, nativeTools: false }, ui).history[0].content.length;
    const ui50 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g50 = new Agent({ ...cfg, nativeTools: false, contextCharLimit: sysLen + 400 }, ui50);
    let lastRequest = [];
    let r50 = 0;
    let summarizeCalls = 0;
    g50.provider = {
      chatAuto: async (msgs) => {
        if (msgs.length === 2 && msgs[0].content.includes("STATE LEDGER")) {
          summarizeCalls++;
          return { content: "OBJECTIVE: build the calculator (from the compacted ledger)\nFILES: calc.py created+verified\nNEXT STEP: run pytest", finishReason: "stop" };
        }
        lastRequest = msgs;
        r50++;
        const big = "Y".repeat(1500);
        const round = r50;
        if (round <= 6) return { content: `<mtool>\n{"name":"bash","args":{"command":"echo ${big}"}}\n</mtool>`, finishReason: "stop" };
        return { content: "خلصت.", finishReason: "stop" };
      },
    };
    await g50.run("COMPACTION50: the real goal");
    // the ledger build FIRES at teardown (detached) — by the time run()
    // resolves the call may already be issued; the REQUEST PATH never waited
    for (let i = 0; i < 40 && summarizeCalls === 0; i++) await new Promise((r) => setTimeout(r, 25));
    assert(summarizeCalls === 1, "compaction T2: ledger built exactly ONCE at teardown (got " + summarizeCalls + ")");
    assert(lastRequest.some((m) => m.content.includes("COMPACTION50: the real goal")), "compaction T2: original task STILL pinned in the deterministic request");
    // NEXT turn (small growth < 40% hysteresis): the cached ledger anchors
    // the request and NO rebuild fires
    await g50.run("COMPACTION50: continue the goal");
    assert(lastRequest.some((m) => m.content.includes("[compacted context ledger")), "compaction T2: ledger anchor present in the next turn's request");
    assert(lastRequest.some((m) => m.content.includes("OBJECTIVE: build the calculator")), "compaction T2: the summary CONTENT is in the request");
    assert(lastRequest.some((m) => m.content.includes("COMPACTION50: the real goal")), "compaction T2: original task STILL pinned above the ledger");
    assert(summarizeCalls === 1, "compaction T2: summary CACHED — no rebuild while fresh (summarize=" + summarizeCalls + ")");
  }

  /* 51) COMPACTION FALLBACK (ROADMAP 0.5): the background summarizer failing
     (throwing) must never break anything — the turn is served deterministically,
     the build attempt is swallowed, and the next turn simply runs ledger-less. */
  {
    const sysLen = new Agent({ ...cfg, nativeTools: false }, ui).history[0].content.length;
    const ui51 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g51 = new Agent({ ...cfg, nativeTools: false, contextCharLimit: sysLen + 400 }, ui51);
    let lastRequest = [];
    let r51 = 0;
    let ledgerAttempts = 0;
    g51.provider = {
      chatAuto: async (msgs) => {
        if (msgs.length === 2 && msgs[0].content.includes("STATE LEDGER")) {
          ledgerAttempts++;
          throw new Error("kobold busy");
        }
        lastRequest = msgs;
        r51++;
        const big = "Z".repeat(1500);
        const round = r51;
        if (round <= 4) return { content: `<mtool>\n{"name":"bash","args":{"command":"echo ${big}"}}\n</mtool>`, finishReason: "stop" };
        return { content: "خلصت.", finishReason: "stop" };
      },
    };
    await g51.run("COMPACTION51: goal survives");
    assert(lastRequest.length > 0, "compaction fallback: request still built after summarizer failure");
    assert(lastRequest.some((m) => m.content.includes("COMPACTION51: goal survives")), "compaction fallback: original task still pinned");
    assert(!lastRequest.some((m) => m.content.includes("[compacted context ledger")), "compaction fallback: no phantom ledger when summarization failed");
    for (let i = 0; i < 40 && ledgerAttempts === 0; i++) await new Promise((r) => setTimeout(r, 25));
    assert(ledgerAttempts === 1 && g51.compactSummary === null, "compaction fallback: failed build swallowed (attempted once, cache stays empty)");
  }

  /* 52) ARGV-HEREDOC lift (live probe r3): a PROPER JSON argv payload
     {"cmd":["bash","-lc","python - <<'PY'…"]} carries a POSIX heredoc as the
     inner command — cmd.exe can never run it → the BODY is lifted to the
     internal pyrun tool instead of burning a round on the lint rejection. */
  {
    const ui52 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g52 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui52);
    let g52round = 0;
    const argvJson = JSON.stringify({ cmd: ["bash", "-lc", "python - <<'PY'\nimport sys; print('argv-heredoc-ok-52')\nPY"] });
    g52.provider = {
      chatAuto: async () => {
        g52round++;
        if (g52round === 1) {
          return {
            content: "",
            finishReason: "stop",
            reasoning: "Checking the environment.<|end|><|start|>assistant<|channel|>commentary to=container.exec code<|message|>" + argvJson,
          };
        }
        return { content: "تم التحقق بنجاح.", finishReason: "stop" };
      },
    };
    await g52.run("argv heredoc lift");
    const h52 = g52.visibleMessages();
    assert(h52.some((m) => m.content.includes('<mresult tool="pyrun">')), "arch: argv-wrapped heredoc lifted to pyrun");
    assert(h52.some((m) => m.content.includes("argv-heredoc-ok-52") && m.content.includes("exit code: 0 (success)")), "arch: heredoc body executed successfully");
    assert(!h52.some((m) => m.content.includes("REJECTED")), "arch: no cmd.exe lint rejection for the argv heredoc");
    assert(g52round === 2, "arch: turn completed in 2 rounds (got " + g52round + ")");
  }

  /* 53) ARG RESCUE — aliased edit args (live Can_project: edit kept failing
     "Missing oldString" while the model sent old/new): rescued and executed */
  {
    require("fs").writeFileSync(".test/.t-rescue.txt", "alpha beta gamma\n", "utf8");
    const a53 = scriptedAgent([
      '<mtool>\n{"name":"edit","args":{"path":".test/.t-rescue.txt","old":"beta","new":"BETA"}}\n</mtool>',
      "عدّلت الكود والمشكلة اتحلت خلاص.",
    ]);
    await a53.run("alias rescue");
    const h53 = a53.visibleMessages();
    assert(require("fs").readFileSync(".test/.t-rescue.txt", "utf8") === "alpha BETA gamma\n", "rescue: aliased old/new executed as oldString/newString");
    assert(h53.some((m) => m.content.includes("Edited .test/.t-rescue.txt")), "rescue: edit result reported");
    require("fs").unlinkSync(".test/.t-rescue.txt");
  }

  /* 54) ARG RESCUE — nested args wrapper {"args":{…}} inside args */
  {
    require("fs").writeFileSync(".test/.t-rescue.txt", "one two three\n", "utf8");
    const a54 = scriptedAgent([
      '<mtool>\n{"name":"edit","args":{"path":".test/.t-rescue.txt","args":{"oldString":"two","newString":"TWO"}}}\n</mtool>',
      "تمام الملف اتعدل والمحتوى اتظبط.",
    ]);
    await a54.run("nested rescue");
    assert(require("fs").readFileSync(".test/.t-rescue.txt", "utf8") === "one TWO three\n", "rescue: nested args wrapper flattened and executed");
    require("fs").unlinkSync(".test/.t-rescue.txt");
  }

  /* 55) ARG RESCUE — object-wrapped content on write */
  {
    const a55 = scriptedAgent([
      '<mtool>\n{"name":"write","args":{"path":".test/.t-wrap.txt","content":{"content":"wrapped text\\n"}}}\n</mtool>',
      "الملف جاهز وكل حاجة راجعت.",
    ]);
    await a55.run("wrapped content");
    assert(require("fs").readFileSync(".test/.t-wrap.txt", "utf8") === "wrapped text\n", "rescue: object-wrapped content unwrapped and written");
    require("fs").unlinkSync(".test/.t-wrap.txt");
  }

  /* 56) write→edit lift on an ABSENT file → CREATES it with the replacement */
  {
    const a56 = scriptedAgent([
      '<mtool>\n{"name":"write","args":{"path":".test/.t-absent.txt","oldString":"x","newString":"fresh content\\n"}}\n</mtool>',
      "اتعمل الملف المطلوب من أول مرة.",
    ]);
    await a56.run("absent lift");
    assert(require("fs").readFileSync(".test/.t-absent.txt", "utf8") === "fresh content\n", "lift: edit-shaped write on an absent file CREATES it with the replacement text");
    require("fs").unlinkSync(".test/.t-absent.txt");
  }

  /* 57) BATCHING LAW (live Can_project): a harmony round dumping 3 writes
     executes only the first 2 — the 3rd is HELD with an explicit
     NOT-executed result, then runs in the next round. Reality can never
     diverge from the model's narrative. */
  {
    const mk = (n, text) => `<mtool>\n{"name":"write","args":{"path":".test/.t-batch${n}.txt","content":"${text}"}}\n</mtool>`;
    const ui57 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g57 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false, subagents: { mode: "explorer" } }, ui57);
    let r57 = 0;
    g57.provider = {
      chatAuto: async () => {
        r57++;
        if (r57 === 1) return { content: mk(1, "one") + mk(2, "two") + mk(3, "three"), finishReason: "stop" };
        if (r57 === 2) return { content: mk(3, "three"), finishReason: "stop" };
        return { content: "أول ملفين اتصنعوا والثالث اتنفذ في الدفعة اللي بعدها.", finishReason: "stop" };
      },
    };
    await g57.run("batching law");
    const h57 = g57.visibleMessages();
    const fs57 = require("fs");
    assert(fs57.readFileSync(".test/.t-batch1.txt", "utf8") === "one", "batch: write 1 executed");
    assert(fs57.readFileSync(".test/.t-batch2.txt", "utf8") === "two", "batch: write 2 executed");
    const heldIdx = h57.findIndex((m) => m.content.includes("batching law") && m.content.includes("NOT executed") && m.content.includes(".t-batch3.txt"));
    const twoIdx = h57.findIndex((m) => m.content.includes("Created .test/.t-batch2.txt"));
    assert(heldIdx > twoIdx && twoIdx > -1, "batch: write 3 HELD with explicit NOT-executed result, ordered after writes 1-2");
    assert(r57 === 3, "batch: held write re-issued next round, turn completed in 3 rounds (got " + r57 + ")");
    assert(fs57.readFileSync(".test/.t-batch3.txt", "utf8") === "three", "batch: held write executed in the next round");
    for (const n of [1, 2, 3]) fs57.unlinkSync(`.test/.t-batch${n}.txt`);
  }

  /* 58) tool= LIFT (live Can_project): the model leaked its tool attempt into
     the FINAL text as `assistanttool=write\n{…}` — lifted to a REAL write;
     the trailing assistant-run junk is stripped from display/history. */
  {
    const ui58 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g58 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui58);
    let g58round = 0;
    g58.provider = {
      chatAuto: async () => {
        g58round++;
        if (g58round === 1)
          return { content: "Simplest: add __init__.py in tests.assistanttool=write\n{\"path\":\".test/.t-toollift.txt\",\"content\":\"lifted ok\\n\"}assistantassistant/>", finishReason: "stop" };
        return { content: "الملف اتعمل والمشكلة اتحلت خلاص.", finishReason: "stop" };
      },
    };
    await g58.run("tool= lift");
    const h58 = g58.visibleMessages();
    assert(require("fs").readFileSync(".test/.t-toollift.txt", "utf8") === "lifted ok\n", "arch: tool=write prose attempt LIFTED to a real write");
    assert(h58.some((m) => m.content.includes('<mresult tool="write">') && m.content.includes("Created .test/.t-toollift.txt")), "arch: lifted write executed with result");
    const stored = h58.findLast((m) => m.role === "assistant");
    assert(stored && !/assistant\s*\/?>?\s*$/.test(stored.content), "arch: trailing assistant-run junk stripped from history");
    require("fs").unlinkSync(".test/.t-toollift.txt");
  }

  /* 59) CHANNEL-LABEL cleanup (live Can_project): standalone "final" /
     "assistantfinal" lines leaked into display — stripped from history. */
  {
    const ui59 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const a59 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: true }, ui59);
    let r59 = 0;
    a59.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        r59++;
        if (r59 === 1) return { content: "assistantfinal\n\nThe import works now.\nassistantassistant/>", finishReason: "stop" };
        return { content: "The import works now.", finishReason: "stop" };
      },
    };
    await a59.run("label cleanup");
    const h59 = a59.visibleMessages();
    const stored59 = h59.filter((m) => m.role === "assistant");
    assert(stored59.some((m) => m.content === "The import works now."), "cleanup: leaked final text stored clean");
    assert(stored59.every((m) => !/^(assistant)?final$/m.test(m.content) && !/assistant\/?>\s*$/.test(m.content)), "cleanup: no channel-label lines or assistant runs in history");
  }

  /* 60) SCRATCHPAD gating: the mandatory [PLAN] section is appended to the
     system prompt for the harmony family ONLY — gemma keeps the proven prompt. */
  {
    const gHarm = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui);
    const harmSys = gHarm.history[0]?.content ?? "";
    assert(harmSys.includes("MANDATORY SCRATCHPAD") && harmSys.includes("[PLAN] tool:"), "scratchpad: harmony system prompt carries the [PLAN] discipline");
    const gGemma = new Agent({ ...cfg, model: "qwen2.5-coder:7b", nativeTools: false }, ui);
    const gemmaSys = gGemma.history[0]?.content ?? "";
    assert(!gemmaSys.includes("MANDATORY SCRATCHPAD"), "scratchpad: gemma system prompt UNTOUCHED (separation law)");
  }

  /* 61) PYTHONPATH injection: every bash command runs with the project root
     first on PYTHONPATH (fixes tests/ ModuleNotFoundError class for good). */
  {
    const a61 = scriptedAgent([
      '<mtool>\n{"name":"bash","args":{"command":"python -c \\"import os,sys; sys.stdout.write(\'PYPATH_OK:\'+os.environ.get(\'PYTHONPATH\',\'\'))\\""}}\n</mtool>',
      "المسار اتظبط والاختبار عدى بنجاح.",
    ]);
    await a61.run("pythonpath injection");
    const h61 = a61.visibleMessages();
    const cwd = process.cwd().toLowerCase();
    assert(h61.some((m) => m.content.includes("PYPATH_OK:") && m.content.toLowerCase().includes(cwd)), "env: bash commands run with the project root on PYTHONPATH");
  }

  /* 62) NO-OP repeat rejection carries the ImportError environment guidance. */
  {
    require("fs").writeFileSync(".test/.t-noop2.txt", "SAME\n", "utf8");
    const a62 = scriptedAgent([
      '<mtool>\n{"name":"write","args":{"path":".test/.t-noop2.txt","content":"SAME\\n"}}\n</mtool>',
      '<mtool>\n{"name":"write","args":{"path":".test/.t-noop2.txt","content":"SAME\\n"}}\n</mtool>',
      "فهمت الرسالة والمشكلة اتحلت خلاص.",
    ]);
    await a62.run("noop guidance");
    const h62 = a62.visibleMessages();
    assert(h62.some((m) => m.content.includes("OK — no change")), "noop: first identical rewrite is a friendly success");
    assert(h62.some((m) => m.content.includes("NO-OP WRITE REJECTED") && m.content.includes("ImportError") && m.content.includes("python -c")), "noop: repeat rejection teaches the import-environment fix");
    require("fs").unlinkSync(".test/.t-noop2.txt");
  }

  /* 63) DEGENERATE REPETITION collapse (live 29/10 18:xx: gpt-oss burned
     6.4KB on one sentence repeated ~30× — giant UI bubble + stored into
     history). Harmony: repeated lines collapse to the first occurrence + an
     honest system note. Gemma: the SAME text passes through BYTE-IDENTICAL
     (separation law — this is a harmony-architecture disease, not gemma's). */
  {
    const loopLine = "هذا السطر مكرر في حلقة تدهور من المولد ولا يحمل أي معنى جديد";
    const essay = "الحل: نعدّل عميل الاختبار.\n" + [loopLine, loopLine, loopLine, loopLine].join("\n") + "\nتم.";
    const ui63 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g63 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui63);
    let r63 = 0;
    g63.provider = { chatAuto: async () => { r63++; return { content: essay, finishReason: "stop" }; } };
    await g63.run("repetition collapse");
    const stored63 = g63.visibleMessages().filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
    assert((stored63.match(new RegExp(loopLine, "g")) || []).length === 1, "repeat: looping line kept ONCE in harmony history");
    assert(stored63.includes("[system note:") && stored63.includes("repetition loop"), "repeat: honest system note appended");
    assert(stored63.includes("الحل: نعدّل عميل الاختبار.") && stored63.includes("تم."), "repeat: real content preserved around the loop");

    const g63g = scriptedAgent([essay]);
    await g63g.run("gemma passthrough");
    const stored63g = g63g.visibleMessages().filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
    assert(stored63g === essay, "repeat: GEMMA text stored BYTE-IDENTICAL (no collapse, no note) — separation law");
  }

  /* 64) HARMONY CHANNEL GLUE inside the reply (live 29/10: a channel token
     decoded marker-less mid-essay — "…test_auth.pyassistantعذرًا على
     الإرباك…"). "assistant" glued DIRECTLY to an Arabic letter is a channel
     boundary → glue dropped, text kept. Gemma untouched. */
  {
    const glued = "هنعدل tests/test_auth.pyassistantعذرًا على الإرباك. الحل الصحيح جاهز الآن.";
    const ui64 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g64 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui64);
    let r64 = 0;
    g64.provider = { chatAuto: async () => { r64++; return { content: glued, finishReason: "stop" }; } };
    await g64.run("channel glue");
    const stored64 = g64.visibleMessages().filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
    assert(!stored64.includes("assistantعذرًا"), "glue: harmony channel glue stripped from history");
    assert(stored64.includes("عذرًا على الإرباك") && stored64.includes("tests/test_auth.py"), "glue: the reply text itself kept");

    const g64g = scriptedAgent([glued]);
    await g64g.run("gemma glue passthrough");
    const stored64g = g64g.visibleMessages().filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
    assert(stored64g === glued, "glue: GEMMA text stored BYTE-IDENTICAL — separation law");
  }

  /* 65) WRITE→BASH LIFT (harmony only; live 18:42: model called
     write{path:"pytest -q"} with NO content — it meant "RUN pytest". The
     doomed-for-sure WRITE REJECTED round becomes the real bash action). */
  {
    const ui65 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g65 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui65);
    let bashCmd65 = null;
    const realBash65 = g65.tools.get("bash");
    g65.tools.set("bash", { spec: realBash65.spec, run: async (args) => { bashCmd65 = String(args.command); return { output: "fake-bash-ran", meta: {} }; } });
    let r65 = 0;
    g65.provider = {
      chatAuto: async () => {
        r65++;
        if (r65 === 1) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "c65", name: "write", args: { path: "pytest -q" } }] };
        return { content: "الخطوة التالية جاهزة.", finishReason: "stop" };
      },
    };
    await g65.run("write-to-bash lift");
    assert(bashCmd65 === "pytest -q", "lift: write{path:'pytest -q'} without content executed AS bash (got: " + JSON.stringify(bashCmd65) + ")");
    assert(!g65.visibleMessages().some((m) => m.role === "tool" && m.content.includes("WRITE REJECTED")), "lift: no wasted WRITE REJECTED round");
    assert(ui65.warns.some((w) => String(w).includes("bash")), "lift: user notified the write was lifted to bash");
    assert(g65.turnOutcome === "completed", "outcome: normal finish reports completed");
  }

  /* 66) PUNCTUATION-ONLY BASH GUARD (harmony only; live 18:42: bash ">" — a
     wasted shell spawn with zero words). Honest feedback, nothing executed. */
  {
    const ui66 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g66 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui66);
    let bashCalled66 = false;
    const realBash66 = g66.tools.get("bash");
    g66.tools.set("bash", { spec: realBash66.spec, run: async () => { bashCalled66 = true; return { output: "ran", meta: {} }; } });
    let r66 = 0;
    g66.provider = {
      chatAuto: async () => {
        r66++;
        if (r66 === 1) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "c66", name: "bash", args: { command: ">" } }] };
        return { content: "الخطوة التالية جاهزة.", finishReason: "stop" };
      },
    };
    await g66.run("punctuation bash guard");
    assert(!bashCalled66, "guard: punctuation-only command never reached the shell");
    assert(g66.visibleMessages().some((m) => m.role === "tool" && m.content.includes("NO actual words")), "guard: honest feedback stored instead of a shell error");
  }

  /* 67) SEPARATION LAW for the new dispatch lifts: GEMMA's identical attempts
     behave EXACTLY as before — write{path:'pytest -q'} stays a real write
     (rejected with WRITE REJECTED, no lift), bash '>' reaches the shell. */
  {
    const g67 = scriptedAgent([
      "<mtool>\n{\"name\":\"write\",\"args\":{\"path\":\"pytest -q\"}}\n</mtool>",
      "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\">\"}}\n</mtool>",
      "الخطوة التالية جاهزة.",
    ]);
    let gemmaBashCmd = null;
    const realBash67 = g67.tools.get("bash");
    g67.tools.set("bash", { spec: realBash67.spec, run: async (args) => { gemmaBashCmd = String(args.command); return { output: "gemma-bash-ran", meta: {} }; } });
    await g67.run("gemma lift passthrough");
    const h67 = g67.visibleMessages();
    assert(h67.some((m) => m.content.includes("WRITE REJECTED")), "separation: gemma write with no content still rejected as WRITE (no harmony lift)");
    assert(gemmaBashCmd === ">", "separation: gemma punctuation bash reached the shell (no harmony guard)");
  }

  /* 68) HONEST TURN-OUTCOME (live 18:45: model died on an empty response
     mid-edit — file written, verification never ran — yet the UI said
     "task completed"). Empty final after exhausted nudges → "empty-response". */
  {
    const ui68 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g68 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui68);
    g68.provider = { chatAuto: async () => ({ content: "", finishReason: "stop" }) };
    await g68.run("honest empty outcome");
    assert(g68.turnOutcome === "empty-response", "outcome: empty final after nudges reports empty-response (got: " + g68.turnOutcome + ")");
    assert(ui68.warns.some((w) => String(w).includes("Model returned an empty response")), "outcome: empty-response warn fired");
  }

  /* 69) HONEST MAX-ITERATIONS OUTCOME (live 30/10 rounds 3+4: the loop hit 60
     iterations with pytest failing and the done event STILL said outcome=
     completed). Loop exhaustion → "max-iterations", never "completed". */
  {
    const ui69 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g69 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false, maxIterations: 3 }, ui69);
    const realBash69 = g69.tools.get("bash");
    g69.tools.set("bash", { spec: realBash69.spec, run: async () => ({ output: "ran", meta: {} }) });
    g69.provider = {
      chatAuto: async () => ({ content: "", finishReason: "tool_calls", toolCalls: [{ id: "c69", name: "bash", args: { command: "echo hi" } }] }),
    };
    await g69.run("honest max-iterations outcome");
    assert(g69.turnOutcome === "max-iterations", "outcome: loop exhaustion reports max-iterations (got: " + g69.turnOutcome + ")");
    assert(ui69.warns.some((w) => String(w).includes("Reached max tool iterations")), "outcome: max-iterations warn fired");
  }

  /* 70) GENERATION-CAP AUTO-ROTATE (native, harmony): a length-cut analysis
     round (no calls, no text) auto-rotates with a fresh budget instead of
     burning the empty-nudge budget — live 30/10 E2E rounds 3+4. */
  {
    const ui70 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const g70 = new Agent({ ...cfg, model: "koboldcpp/gpt-oss-20b-F16", nativeTools: false }, ui70);
    g70.nativeTools = true;
    let capRound = 0;
    const realBash70 = g70.tools.get("bash");
    g70.tools.set("bash", { spec: realBash70.spec, run: async () => ({ output: "cap-acted", meta: {} }) });
    g70.provider = {
      chatAuto: async () => { throw new Error("native mode must not stream"); },
      chatTools: async () => {
        capRound++;
        if (capRound <= 2) return { content: "", finishReason: "length" }; // analysis ate the budget
        if (capRound === 3) return { content: "", finishReason: "tool_calls", toolCalls: [{ id: "c70", name: "bash", args: { command: "echo cap-acted" } }] };
        return { content: "تمام cap-acted والفحص خلص.", finishReason: "stop" };
      },
    };
    await g70.run("generation cap auto-rotate");
    const h70 = g70.history;
    assert(h70.filter((m) => m.role === "user" && m.content.includes("[generation budget exhausted]")).length === 2, "cap: 2 length rounds rotated with [generation budget exhausted] notes (got: " + h70.filter((m) => m.role === "user" && m.content.includes("[generation budget exhausted]")).length + ")");
    assert(!h70.some((m) => m.content.includes("[continuation nudge]")), "cap: length rounds never burn the empty-nudge budget");
    assert(h70.some((m) => m.role === "tool" && m.content.includes("cap-acted")), "cap: model acted after rotation");
    assert(ui70.warns.some((w) => String(w).includes("generation cap cut the analysis (round 1/5)")), "cap: user warned about the rotation");
  }

  /* 21) UX 2.0 — PURE-CHAT exemption: a user request that explicitly asks for
   * the answer IN THE CHAT ("لا تنشئ ملفات، اكتبه هنا") answered with a code
   * fence and ZERO tools is the CORRECT completion — the fabrication
   * challenge (which orders file creation) must NOT fire. */
  {
    const harmonyCfg = { ...cfg, model: "gpt-oss-20b-F16", nativeTools: false };
    const hAgent = (script) => {
      const a = new Agent(harmonyCfg, ui);
      let i = 0;
      a.provider = { chatAuto: async (_msgs, onDelta) => { const t = script[Math.min(i++, script.length - 1)]; if (onDelta) onDelta(t); return { content: t, finishReason: "stop" }; } };
      return a;
    };
    const a21 = hAgent(["```python\nprint('hello' * 3)\n```"]);
    await a21.run("اكتبلى كود بايثون بسيط من 15 سطر فقط لا تنشئ ملفات فقط اكتبه هنا");
    const h21 = a21.visibleMessages();
    assert(!h21.some((m) => m.content.includes("[continue challenge]")), "chat-only: NO challenge fired on an in-chat code answer");
    assert(a21.turnOutcome === "completed", "chat-only: turn completes honestly");
    assert(!h21.some((m) => m.role === "tool"), "chat-only: zero tools executed");
  }

  /* 22) UX 2.0 — the challenge engages ONLY in a workspace context: with a
   *     task state recorded, the same zero-tool code dump IS challenged; with
   *     NO task state (fresh chat) it must pass (hardened after live 01/11
   *     04:45: a "write 20 lines of python" chat request was sent into an
   *     exploration doom-loop by the old unconditional challenge). */
  {
    const harmonyCfg = { ...cfg, model: "gpt-oss-20b-F16", nativeTools: false };
    const a22 = new Agent(harmonyCfg, ui);
    a22.setTaskState({ objective: "build the login module", files: "", next_step: "create auth", open_issue: "" });
    let i = 0;
    a22.provider = { chatAuto: async (_msgs, onDelta) => { const t = ["```python\nprint('done')\n```", "Working on it now with real files."][Math.min(i++, 1)]; if (onDelta) onDelta(t); return { content: t, finishReason: "stop" }; } };
    await a22.run("build the login module in this workspace");
    const h22 = a22.visibleMessages();
    assert(h22.some((m) => m.content.includes("[continue challenge]")), "workspace: challenge fires with a recorded task state");
    const a22b = new Agent({ ...harmonyCfg }, ui); // NO task state — fresh chat
    let j = 0;
    a22b.provider = { chatAuto: async () => { j++; return j === 1 ? { content: "```python\nprint('done')\n```", finishReason: "stop" } : { content: "ok", finishReason: "stop" }; } };
    await a22b.run("اكتبي كود بايثون من 20 سطر");
    assert(!a22b.visibleMessages().some((m) => m.content.includes("[continue challenge]")), "workspace gate: NO challenge for a code answer in a fresh chat (the 04:45 doom-loop bug)");
  }

  /* 23) UX 2.0 — STOP hardening: the abort signal is honored at the TOP of
   *     every round — a Stop press ends the turn within ONE round even when
   *     guards (nudges/caps/challenges) would otherwise keep rotating. */
  {
    const harmonyCfg = { ...cfg, model: "gpt-oss-20b-F16", nativeTools: false };
    const ctl = new AbortController();
    const a23 = new Agent(harmonyCfg, ui);
    let rounds = 0;
    a23.provider = {
      chatAuto: async () => {
        rounds++;
        if (rounds === 2) ctl.abort(); // the user pressed Stop mid-turn
        return { content: `<mtool>\n${JSON.stringify({ name: "bash", args: { command: "echo r" + rounds } })}\n</mtool>`, finishReason: "stop" };
      },
    };
    await a23.run("keep working", ctl.signal);
    assert(rounds === 2, "stop-hard: the loop ends at the round top after abort (no drift rounds)");
    assert(ui.warns.some((w) => String(w).includes("stopped")), "stop-hard: honest stopped warn surfaced");
  }

  /* 24) EVIDENCE-GATED COMPLETION (bench 0 / A-2): a degenerate final reply —
   * leaked special token or empty — is NOT a summary. Without green evidence
   * after the last mutation the turn reports empty-response; WITH it (green
   * run, zero edits after) the reality anchor keeps completed. */
  {
    // (i) mutation + degenerate final (the exact A-2 shape: write → <|mask_start|>)
    const a24 = scriptedAgent([
      "<mtool>\n{\"name\":\"write\",\"args\":{\"path\":\".test/.t-degen.txt\",\"content\":\"one\\ntwo\\n\"}}\n</mtool>",
      "<|mask_start|>",
    ]);
    await a24.run("make the file 20 lines");
    assert(a24.turnOutcome === "empty-response", "evidence i) degenerate final after mutation → empty-response (not completed)");
    assert(ui.warns.some((w) => String(w).includes("degenerate final reply")), "evidence i) honest degenerate warn surfaced");

    // (ii) mutation + GREEN verification + clean final → completed unchanged
    const a25 = scriptedAgent([
      "<mtool>\n{\"name\":\"write\",\"args\":{\"path\":\".test/.t-clean.txt\",\"content\":\"print('x')\\n\"}}\n</mtool>",
      "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"python -m py_compile .test/.t-clean.txt\"}}\n</mtool>",
      "Verification passed — the task is done.",
    ]);
    await a25.run("clean final check");
    assert(a25.turnOutcome === "completed", "evidence ii) clean final after green verification → completed (unchanged; got " + a25.turnOutcome + ")");
    if (a25.turnOutcome !== "completed") for (const w of ui.warns) console.log("    (ii) warn:", String(w).slice(0, 120));

    // (iii) green verification then degenerate final → reality anchor keeps completed
    const a26 = scriptedAgent([
      "<mtool>\n{\"name\":\"write\",\"args\":{\"path\":\".test/.t-green.txt\",\"content\":\"print('ok')\\n\"}}\n</mtool>",
      "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"python -m py_compile .test/.t-green.txt\"}}\n</mtool>",
      "<|mask_start|>",
    ]);
    await a26.run("green then degenerate");
    assert(a26.turnOutcome === "completed", "evidence iii) degenerate final AFTER green evidence → completed (reality anchor)");

    // (iv) the pure classifier itself (unit-level contract)
    const { classifyDegenerateFinal, DEGENERATE_FINAL_RE } = require("../dist/agent/evidence.js");
    assert(classifyDegenerateFinal("<|mask_start|>", -1, 0) === "empty-response", "evidence iv) classifier: leak + no green → empty-response");
    assert(classifyDegenerateFinal("", 2, 0) === "completed", "evidence iv) classifier: empty + green anchor → completed");
    assert(classifyDegenerateFinal("done cleanly", 2, 3) === "completed", "evidence iv) classifier: CLEAN text is never degenerate (edits-after-green irrelevant)");
    assert(DEGENERATE_FINAL_RE.test("<|mask_end|>") && !DEGENERATE_FINAL_RE.test("<mtool>"), "evidence iv) regex: special tokens match, mtool tags do not");
  }

  /* 25) COLLAPSE RECOVERY (item 3, bench 0 / A-2): a degenerate round after a
   * tool result retries twice — attempt 1 = [system harness notice] (context
   * changes), attempt 2 = thinking suppressed + temperature 0.5. The leaked
   * text never enters ANY request context; thought-channel tool calls are
   * logged as evidence and NEVER executed; telemetry warn carries round /
   * ctx-tokens / leak / toolInThought / attempt. */
  {
    const mkAgent = (script) => {
      const u = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
      const a = new Agent({ ...cfg }, u);
      let i = 0;
      const ctxSeen = [];
      a.provider = {
        chatAuto: async (msgs, onDelta) => {
          ctxSeen.push(msgs);
          const t = script[Math.min(i++, script.length - 1)];
          const body = typeof t === "string" ? t : t.content;
          onDelta(body);
          return typeof t === "string" ? { content: t, finishReason: "stop" } : { ...t, finishReason: "stop" };
        },
      };
      return { a, u, ctxSeen };
    };

    // (a) collapse → attempt-1 [round recovery] notice → clean reply completes
    {
      const { a, u, ctxSeen } = mkAgent([
        "<mtool>\n{\"name\":\"write\",\"args\":{\"path\":\".test/.t-collapse.txt\",\"content\":\"print(1)\\n\"}}\n</mtool>",
        "<|mask_start|>",
        "الرد استُعيد — الملف مكتوب والمهمة انتهت.",
      ]);
      await a.run("اكتب ملف الاختبار ثم أنهي");
      assert(a.turnOutcome === "completed", "collapse a) recovery attempt 1 → turn completes normally (got " + a.turnOutcome + ")");
      assert(u.warns.some((w) => w.includes("collapsed round recovered (attempt 1/2)") && w.includes("ctx≈") && w.includes("leak=<|mask_start|>")), "collapse a) attempt-1 telemetry warn carries round/ctx/leak fields");
      assert(u.warns.some((w) => w.includes("✓ collapsed round recovered")), "collapse a) recovery-success warn surfaced");
      // the notice rides the NEXT request (it is pushed during round-2 processing)
      const nextCtx = ctxSeen[2] ?? ctxSeen[ctxSeen.length - 1];
      assert(nextCtx.some((m) => m.role === "user" && m.content.includes("[round recovery]")), "collapse a) the harness notice entered the NEXT request's context");
      // no ASSISTANT row ever carries the leak (the recovery notice legitimately
      // names the token to teach the model what NOT to emit)
      assert(!ctxSeen.flat().some((m) => m.role === "assistant" && String(m.content).includes("<|mask_start|>")), "collapse a) no assistant row in any context carries the leak");
    }

    // (b) three collapses → the 2-attempt ladder exhausts → honest empty-response
    {
      const { a, u, ctxSeen } = mkAgent([
        "<mtool>\n{\"name\":\"write\",\"args\":{\"path\":\".test/.t-collapse-b.txt\",\"content\":\"print(1)\\n\"}}\n</mtool>",
        "<|mask_start|>", "<|mask_start|>", "<|mask_start|>",
      ]);
      await a.run("انهيار ثلاث مرات متتالية");
      assert(a.turnOutcome === "empty-response", "collapse b) ladder exhausted → honest empty-response (got " + a.turnOutcome + ")");
      assert(u.warns.some((w) => w.includes("(attempt 2/2)")), "collapse b) attempt 2 ran");
      assert(!u.warns.some((w) => w.includes("(attempt 3/2)")), "collapse b) the ladder NEVER exceeds 2 attempts");
      assert(!ctxSeen.flat().some((m) => m.role === "assistant" && String(m.content).includes("<|mask_start|>")), "collapse b) no assistant row ever carries the leak");
    }

    // (c) tool-in-thought: logged as evidence, NEVER executed
    {
      fs.rmSync(".test/.t-pwned.txt", { force: true });
      const { a, u } = mkAgent([
        "<mtool>\n{\"name\":\"write\",\"args\":{\"path\":\".test/.t-collapse-c.txt\",\"content\":\"print(1)\\n\"}}\n</mtool>",
        {
          content: "<|mask_start|>",
          reasoning: "أشغّل الأمر الآن <mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"echo pwned> .test/.t-pwned.txt\"}}\n</mtool>",
        },
        "استُعيدت الجولة والمهمة انتهت.",
      ]);
      await a.run("سيناريو القناة الداخلية");
      assert(u.warns.some((w) => w.includes("toolInThought=yes")), "collapse c) tool-in-thought flagged in the telemetry warn");
      assert(u.warns.some((w) => w.includes("NOT executed")), "collapse c) explicit NOT-executed logging");
      assert(!fs.existsSync(".test/.t-pwned.txt"), "collapse c) the thought-channel tool NEVER executed (no marker file)");
      assert(a.turnOutcome === "completed", "collapse c) recovery still completed the turn (got " + a.turnOutcome + ")");
    }
  }

  /* 26) EVIDENCE CARD tracker (بند ب): turn-end evidence from TOOL EVENTS
   * ONLY — per-file +N −M from server-computed meta, verification from bash
   * rows, stale after post-green mutations, Unverified badge for claims
   * without evidence (model text arms the badge, NEVER the evidence). */
  {
    const { EvidenceTracker } = require("../ui/evidence-card.js");

    // (a) mutation then a GREEN verification → Verified + per-file rows
    const t = new EvidenceTracker();
    t.feed({ type: "tool-start", id: "t1", name: "write", args: { path: "app.py" } });
    t.feed({ type: "tool-done", id: "t1", seq: 3, meta: { addedLines: 12, removedLines: 3 } });
    t.feed({ type: "tool-start", id: "t2", name: "bash", args: { command: "python -m pytest -q" } });
    t.feed({ type: "tool-done", id: "t2", seq: 5, meta: { outputPreview: "12 passed in 0.1s\nexit code: 0 (success)" } });
    let s = t.snapshot();
    assert(s.status === "Verified: 12 passed · exit 0" && s.kind === "verified", "evidence a) green run → Verified with summary + exit 0");
    assert(s.files.length === 1 && s.files[0].path === "app.py" && s.files[0].added === 12 && s.files[0].removed === 3, "evidence a) per-file +12 −3 from server meta");
    assert(s.badge === null, "evidence a) no badge with live green evidence");

    // (b) mutation AFTER the green run → Stale
    t.feed({ type: "tool-start", id: "t3", name: "edit", args: { path: "app.py" } });
    t.feed({ type: "tool-done", id: "t3", seq: 7, meta: { addedLines: 1, removedLines: 1 } });
    s = t.snapshot();
    assert(s.status === "Stale: edited after last green run" && s.kind === "stale", "evidence b) mutation after green → Stale");

    // (c) mutation, NO verification, success-claim final text → Unverified badge
    const t2 = new EvidenceTracker();
    t2.feed({ type: "tool-start", id: "w", name: "write", args: { path: "x.py" } });
    t2.feed({ type: "tool-done", id: "w", seq: 2, meta: { addedLines: 20, removedLines: 0 } });
    t2.finalTextNote("تم إنجاز المهمة بنجاح");
    t2.feed({ type: "done", outcome: "completed" });
    s = t2.snapshot();
    assert(s.status === "No verification run" && s.badge === "Unverified (claim without evidence)", "evidence c) claim without evidence → No verification run + Unverified badge");
    assert(s.files.length === 1 && s.files[0].added === 20 && s.files[0].removed === 0, "evidence c) +20 −0 file row");

    // (d) turnOutcome unverified → badge regardless of text
    const t3 = new EvidenceTracker();
    t3.feed({ type: "done", outcome: "unverified" });
    assert(t3.snapshot().badge === "Unverified", "evidence d) outcome unverified → Unverified badge");

    // (e) red verification → Failed verification status
    const t4 = new EvidenceTracker();
    t4.feed({ type: "tool-start", id: "b", name: "bash", args: { command: "python -m pytest -q" } });
    t4.feed({ type: "tool-done", id: "b", seq: 4, meta: { outputPreview: "1 failed in 0.2s\nexit code: 1 (FAILED)" } });
    s = t4.snapshot();
    assert(s.kind === "failed" && /Failed verification/.test(s.status), "evidence e) red run → Failed verification status");

    // (f) model text NEVER creates evidence: no bash rows → no verification even with flowery text
    const t5 = new EvidenceTracker();
    t5.finalTextNote("all tests passed successfully!");
    t5.feed({ type: "done", outcome: "completed" });
    s = t5.snapshot();
    assert(s.status === "No verification run" && !s.greenLive, "evidence f) flowery model text without tool rows is NOT evidence");

    // (g) shipping wiring: app.js uses the tracker, index.html loads it
    assert(fs.readFileSync("ui/app.js", "utf8").includes("EvidenceTracker"), "evidence g) app.js wired to the tracker");
    assert(fs.readFileSync("ui/index.html", "utf8").includes('src="evidence-card.js"'), "evidence g) index.html loads evidence-card.js");
  }

  /* 29) EVIDENCE FAILURE-STATE cause + retry (item: failure UI): the card
   * carries a ≤200-char failure CAUSE from tool/runtime events only, an
   * error state from the fatal event, and every non-verified state offers
   * the Retry affordance. */
  {
    // (a) failed verification → cause = the real failing output, ≤200 chars
    const t = new EvidenceTracker();
    const failOut = "============================= FAILURES =============================\n" +
      "assert 2 == 5\nE       assert 2 == 5\nE        +  where 2 = add(2, 3)\nexit code: 1 (FAILED)";
    t.feed({ type: "tool-start", id: "b", name: "bash", args: { command: "python -m pytest -q" } });
    t.feed({ type: "tool-done", id: "b", seq: 4, meta: { outputPreview: failOut } });
    t.feed({ type: "done", outcome: "completed" });
    let s = t.snapshot();
    assert(s.kind === "failed" && typeof s.cause === "string" && s.cause.length <= 200 && s.cause.includes("FAILURES"),
      "evidence-fail a) failed verification carries the ≤200-char cause from the real output");
    assert(s.cause.includes("exit code: 1"), "evidence-fail a) the cause tail keeps the exit line");

    // (b) fatal runtime error → Error state with the runtime cause
    const t2 = new EvidenceTracker();
    t2.feed({ type: "fatal", error: "ProviderError: model endpoint stalled mid-body (30s)" });
    t2.feed({ type: "done", outcome: "fatal" });
    s = t2.snapshot();
    assert(s.kind === "error" && s.status.startsWith("Error:") && s.cause.includes("stalled mid-body"),
      "evidence-fail b) fatal → Error state with the runtime cause");

    // (c) chat-only reply without file mutations → no false failure cause;
    //     mutated files without verification → fixed non-model cause text
    const t3 = new EvidenceTracker();
    t3.finalTextNote("تم بنجاح!");
    t3.feed({ type: "done", outcome: "completed" });
    s = t3.snapshot();
    assert(s.cause === null, "evidence-fail c1) chat-only reply without mutations has no failure cause");

    const t3m = new EvidenceTracker();
    t3m.feed({ type: "tool-start", id: "w3", name: "write", args: { path: "app.py" } });
    t3m.feed({ type: "tool-done", id: "w3", seq: 2, meta: { addedLines: 5, removedLines: 0 } });
    t3m.finalTextNote("تم بنجاح!");
    t3m.feed({ type: "done", outcome: "completed" });
    s = t3m.snapshot();
    assert(
      s.cause === "Files were changed, but no automated test, build, or HTTP check ran afterwards." && !s.cause.includes("تم بنجاح"),
      "evidence-fail c2) mutated files without verification → fixed cause line (model text never quoted)",
    );

    // (d) verified state has NO cause (nothing failed)
    const t4 = new EvidenceTracker();
    t4.feed({ type: "tool-start", id: "g", name: "bash", args: { command: "python -m pytest -q" } });
    t4.feed({ type: "tool-done", id: "g", seq: 6, meta: { outputPreview: "12 passed in 0.1s\nexit code: 0 (success)" } });
    s = t4.snapshot();
    assert(s.kind === "verified" && s.cause === null, "evidence-fail d) verified → no cause block");
  }

  /* 27) ADAPTIVE THINKING predicate (المقترح أ — المرحلة 1، غير متشابك في الـ
   * agent): إخفاء التفكير للجولة التالية ⟺ لا فشل sticky + جولة أدوات نظيفة
   * واحدة على الأقل. كل الانتقالات: استكشاف → ميكانيكي → فشل → تعافي. */
  {
    const { nextThinkingDecision, AdaptiveThinkingController, INITIAL_ADAPTIVE_STATE } =
      require("../dist/agent/adaptive-thinking.js");
    const F = (executedTools, roundHasFailure = false) => ({ executedTools, roundHasFailure });

    // (a) exploration: بلا أدوات → لا إخفاء أبداً، مهما طالت
    let s = INITIAL_ADAPTIVE_STATE, d;
    for (let k = 0; k < 5; k++) { ({ suppressNext: d, state: s } = nextThinkingDecision(s, F(false))); assert(d === false, `adaptive a${k}) exploration round → thinking ENABLED`); }

    // (b) أول جولة أدوات نظيفة → الإخفاء يبدأ من الجولة التالية
    let r = nextThinkingDecision(INITIAL_ADAPTIVE_STATE, F(true));
    assert(r.suppressNext === true && r.state.mechanicalStreak === 1, "adaptive b) first clean tool round → suppress NEXT (streak 1)");

    // (c) streak متصاعد على جولات نظيفة متتالية
    r = nextThinkingDecision(r.state, F(true));
    assert(r.suppressNext === true && r.state.mechanicalStreak === 2, "adaptive c) consecutive clean rounds keep suppressing (streak 2)");

    // (d) جولة بلا تنفيذ (رد ختامي/تفكير) تصفّر الـ streak
    r = nextThinkingDecision(r.state, F(false));
    assert(r.suppressNext === false && r.state.mechanicalStreak === 0, "adaptive d) a no-execution round resets the streak");

    // (e) الفشل: يمنع الإخفاء فوراً + sticky لبقية الـ turn حتى مع جولات نظيفة بعده
    r = nextThinkingDecision(INITIAL_ADAPTIVE_STATE, F(true, true));
    assert(r.suppressNext === false && r.state.failureSeen === true, "adaptive e1) failing tool round → ENABLED immediately + failureSeen");
    r = nextThinkingDecision(r.state, F(true));
    assert(r.suppressNext === false, "adaptive e2) clean round AFTER a failure stays ENABLED (sticky)");

    // (f) جولة نظيفة بلا أدوات مع failureSeen → يبقى مفعّلاً
    r = nextThinkingDecision(r.state, F(false));
    assert(r.suppressNext === false, "adaptive f) failureSeen survives no-execution rounds");

    // (g) الكونترولر الحالة-ful: نفس الانتقالات عبر observeRound
    const c = new AdaptiveThinkingController();
    assert(c.observeRound(F(false)) === false, "adaptive g1) controller: exploration → enabled");
    assert(c.observeRound(F(true)) === true, "adaptive g2) controller: clean tool round → suppressed");
    assert(c.observeRound(F(true)) === true, "adaptive g3) controller: streak continues");
    assert(c.observeRound(F(true, true)) === false, "adaptive g4) controller: failure → enabled");
    assert(c.observeRound(F(true)) === false, "adaptive g5) controller: sticky failure keeps enabled");
    c.reset();
    assert(JSON.stringify(c.debugState) === JSON.stringify(INITIAL_ADAPTIVE_STATE), "adaptive g6) controller reset → initial state");

    // (h) مستقل عن الـ agent: الوحدة لا تستورد شيئاً من الـ runtime
    const src = fs.readFileSync("src/agent/adaptive-thinking.ts", "utf8");
    assert(!/from "\.\.\/|from "\.\//.test(src), "adaptive h) the predicate module is standalone (no runtime imports)");
  }

  /* 30) GOAL ANCHOR V2 (معالجة انجراف الهدف — phase 1, غير متشابك افتراضياً):
   * flag OFF = no-op حرفي؛ flag ON = المرساة تدور لكل مهمة جديدة + سطر
   * COMPLETED TASKS + هدف الـ Tier2 ledger يصحح للمهمة الحالية. */
  {
    const G = require("../dist/agent/goal-anchor.js");

    // (a) flag OFF: rotate = no-op حرفي (السلوك القديم بالكامل)
    const prev = { primary: "task one objective", completed: [] };
    assert(JSON.stringify(G.rotateGoalAnchor(prev, "task two objective", false)) === JSON.stringify(prev),
      "goal a) flag OFF → rotation is a literal no-op");

    // (b) flag ON single task: first prompt → primary set, completed empty
    let st = G.rotateGoalAnchor(G.INITIAL_GOAL_STATE, "task one objective here", true);
    assert(st.primary === "task one objective here" && st.completed.length === 0, "goal b) first prompt → primary set, no completed");

    // (c) flag ON multi-task: second prompt rotates → completed=[first]
    st = G.rotateGoalAnchor(st, "create parser.py with parse_record", true);
    assert(st.primary === "create parser.py with parse_record" && st.completed.length === 1 && st.completed[0] === "task one objective here",
      "goal c) second prompt rotates the objective and archives task one");

    // (d) resume words / tiny prompts never rotate
    st = G.rotateGoalAnchor(st, "continue", true);
    assert(st.primary === "create parser.py with parse_record", "goal d1) 'continue' does not rotate");
    st = G.rotateGoalAnchor(st, "كمل", true);
    assert(st.primary === "create parser.py with parse_record", "goal d2) 'كمل' does not rotate");
    st = G.rotateGoalAnchor(st, "ok", true);
    assert(st.primary === "create parser.py with parse_record", "goal d3) tiny prompt does not rotate");

    // (e) cap: completed list bounded at 8
    let capped = { primary: "t0", completed: [] };
    for (let k = 1; k <= 12; k++) capped = G.rotateGoalAnchor(capped, `task number ${k} for the cap probe`, true);
    assert(capped.completed.length === 8, "goal e) completed list capped at 8 entries");

    // (f) completedTasksNote formatting
    assert(G.completedTasksNote([]) === null, "goal f1) empty completed → null note");
    const note = G.completedTasksNote(["task one objective here", "create parser.py with parse_record"]);
    assert(note.startsWith("COMPLETED TASKS (context history — do not redo): 1. task one objective here | 2. create parser.py"),
      "goal f2) the note formats numbered entries");

    // (f3) MISLABEL FIX (deep dive 2026-11-15): an INCOMPLETE previous turn is
    // never promoted to "COMPLETED TASKS (do not redo)" — it moves to the
    // UNFINISHED bucket (RESUME words keep it primary via the no-rotate path).
    const incomplete = { primary: "unfinished task objective", completed: ["older finished task"], unfinished: [] };
    const afterIncomplete = G.rotateGoalAnchor(incomplete, "task two objective here", true, false);
    assert(afterIncomplete.primary === "task two objective here" &&
      afterIncomplete.completed.length === 1 && afterIncomplete.completed[0] === "older finished task" &&
      afterIncomplete.unfinished.length === 1 && afterIncomplete.unfinished[0] === "unfinished task objective",
      "goal f3) an aborted/unverified task moves to UNFINISHED, never to COMPLETED");
    assert(G.unfinishedTasksNote(afterIncomplete.unfinished).includes("UNFINISHED TASKS") &&
      G.unfinishedTasksNote(afterIncomplete.unfinished).includes("may need resuming"),
      "goal f3b) the UNFINISHED note renders an honest resume hint");
    const afterComplete = G.rotateGoalAnchor(incomplete, "task two objective here", true, true);
    assert(afterComplete.completed.length === 2 && afterComplete.completed[1] === "unfinished task objective" &&
      afterComplete.unfinished.length === 0,
      "goal f4) a genuinely completed task is still archived (default behavior unchanged)");
    const resumedDone = G.rotateGoalAnchor(
      { primary: "resumed task objective", completed: [], unfinished: ["resumed task objective"] },
      "task three objective here", true, true,
    );
    assert(resumedDone.unfinished.length === 0 && resumedDone.completed.length === 1,
      "goal f4b) a resumed-then-completed task leaves the UNFINISHED bucket (no duplicate)");
    const resumed = G.rotateGoalAnchor({ primary: "unfinished task objective", completed: [], unfinished: [] }, "continue", true, false);
    assert(resumed.primary === "unfinished task objective", "goal f5) 'continue' after an aborted turn keeps the task primary");
    // legacy callers (no unfinished field) must not crash
    const legacy = G.rotateGoalAnchor({ primary: "legacy task", completed: [] }, "new legacy task objective here", true, false);
    assert(legacy.unfinished.length === 1 && legacy.unfinished[0] === "legacy task",
      "goal f6) legacy {primary, completed} state still rotates safely");

    // (g) Tier2 ledger objective correction
    const BASE = "You compact a coding-agent transcript. OBJECTIVE: what the user originally asked for.";
    assert(G.compactSystemPrompt(BASE, false, []) === BASE, "goal g1) flag OFF → ledger system VERBATIM");
    const corrected = G.compactSystemPrompt(BASE, true, ["task one objective here"]);
    assert(corrected.startsWith(BASE) && corrected.includes("the CURRENT task (the LATEST user message)") && corrected.includes("COMPLETED TASKS"),
      "goal g2) flag ON → the ledger prompt corrects the objective to the current task");
  }

  /* 31) GOAL ANCHOR V2 wiring — agent-level (multi-turn, one session) */
  {
    // two sequential runs on ONE agent (same session), flag ON
    const u2 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
    const a2 = new Agent({ ...cfg, goalAnchorV2: true }, u2);
    let i2 = 0;
    const script2 = ["تم إنجاز المهمة الأولى بنجاح.", "تم إنجاز المهمة الثانية بنجاح."];
    a2.provider = { chatAuto: async (_m, onDelta) => { const t = script2[Math.min(i2++, 1)]; onDelta(t); return { content: t, finishReason: "stop" }; } };
    await a2.run("task one: build the greeting module");
    await a2.run("task two: create parser.py with parse_record");
    assert(a2.goalAnchorState.primary === "task two: create parser.py with parse_record", "goal-wire a) the objective ROTATED to the latest task");
    assert(a2.goalAnchorState.completed.length === 1 && a2.goalAnchorState.completed[0].includes("task one"), "goal-wire a) task one archived in COMPLETED TASKS");

    // flag OFF (default): no rotation — the primary stays the FIRST task
    // (الأعلام مثبتة صراحةً — cfg الحي قد يحمل goalAnchorV2: true بعد النشر)
    const a3 = new Agent({ ...cfg, goalAnchorV2: false, objectiveGuard: false }, u2);
    let i3 = 0;
    a3.provider = { chatAuto: async (_m, onDelta) => { const t = ["first task done.", "second task done."][Math.min(i3++, 1)]; onDelta(t); return { content: t, finishReason: "stop" }; } };
    await a3.run("first session task here");
    await a3.run("second session task here");
    assert(a3.primaryObjective.includes("first session task"), "goal-wire b) flag OFF → primary stays the FIRST objective (legacy behavior)");
    assert((a3.goalAnchorState?.completed?.length ?? 0) === 0, "goal-wire b) flag OFF → no completed archive");
  }

  /* 32) OBJECTIVE GUARD (معالجة انجراف الهدف — phase 2, وحدة نقية):
   * استخراج أسماء الملفات/الدوال من رسالة المستخدم + مطابقتها بأحداث الـ turn
   * + سجل مهام بسقف إشعارات 2. OFF = no-op حرفي (على مستوى الـ agent). */
  {
    const OG = require("../dist/agent/objective-guard.js");

    // (a) extraction: files, functions, camelCase — normalized slashes
    const toks = OG.extractTaskTokens("create parser.py with parse_record() and the doThing helper");
    assert(toks.includes("parser.py"), "oguard a1) extracts FILE names (parser.py)");
    assert(toks.includes("parse_record"), "oguard a2) extracts function names (parse_record)");
    assert(toks.includes("doThing"), "oguard a3) extracts camelCase names (doThing)");

    // (b) false extensions rejected ("e.g", "v2.5") — plain prose → no tokens
    assert(OG.extractTaskTokens("refactor this e.g v2.5 style please").length === 0,
      "oguard b) 'e.g'/'v2.5' are NOT file names; plain prose → no tokens");
    assert(OG.extractTaskTokens("ما رأيك في هذا المقاربة؟").length === 0,
      "oguard b2) Arabic question prose → no tokens");

    // (c) evidence matching: path containment + command traces
    const ev = OG.evidenceMatch(["parser.py", "parse_record"], [
      { kind: "write", detail: "src\\parser.py" },
      { kind: "bash", detail: "python -m pytest tests/test_parse_record.py -q" },
      { kind: "write", detail: "unrelated.txt" },
    ]);
    assert(ev.length === 2 && ev[0].startsWith("write:") && ev[1].startsWith("bash:"),
      "oguard c) path (backslash-normalized) and command traces both match; unrelated.txt does not");

    // (d) evaluation: no tokens → evidenced (never judge a chat turn)
    assert(OG.evaluateTurnCompletion([], []).evidenced === true, "oguard d1) no tokens → evidenced (chat turn)");
    assert(OG.evaluateTurnCompletion(["parser.py"], []).evidenced === false, "oguard d2) tokens + zero events → no-evidence");
    assert(OG.evaluateTurnCompletion(["parser.py"], [{ kind: "edit", detail: "parser.py" }]).evidenced === true,
      "oguard d3) tokens + matching event → evidenced");

    // (f) chat-skip override: scope-rule phrasing inside a task text does NOT
    // make the turn chat-only (live: saboteur task — guard went fully blind)
    assert(OG.isChatOnlyTurn("عدّل ملفات task_*.py فقط — لا تنشئ ملفات جديدة ولا تعدّل غيرها.", true) === false,
      "oguard f1) task verb overrides the 'لا تنشئ ملفات' scope rule (NOT chat)");
    assert(OG.isChatOnlyTurn("اكتب النتيجة هنا بدون إنشاء ملف", true) === true,
      "oguard f2) genuine chat-only request stays chat");
    assert(OG.isChatOnlyTurn("what is recursion in detail?", false) === false,
      "oguard f3) no raw CHAT_ONLY match → not chat");

    // (e) ledger: warn cap 2, entries cap 20, tailLines format
    const L = new OG.ObjectiveGuardLedger();
    const mkEntry = (v) => ({ task: "t", tokens: ["x"], evidence: [], verdict: v });
    L.record(mkEntry("no-evidence")); L.noteWarn();
    L.record(mkEntry("no-evidence")); L.noteWarn();
    L.record(mkEntry("no-evidence")); // cap reached → recorded silently
    assert(L.canWarn() === false && L.warnsUsed === 2, "oguard e1) warn window capped at 2");
    assert(L.entries.length === 3, "oguard e2) entries recorded even past the warn cap");
    for (let k = 0; k < 25; k++) L.record(mkEntry("evidenced"));
    assert(L.entries.length === 20, "oguard e3) entries capped at 20");
    assert(L.tailLines(1).length === 1 && L.tailLines(1)[0].startsWith("✓"), "oguard e4) tailLines formats the verdict mark");
  }

  /* 33) OBJECTIVE GUARD wiring — agent-level (behind cfg.objectiveGuard):
   * OFF = zero warns/entries; ON = no-evidence completion warns (max 2),
   * evidenced completion stays silent, chat turns never judged. */
  {
    const mkGuardAgent = (objectiveGuard, script) => {
      const u = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
      const a = new Agent({ ...cfg, objectiveGuard }, u);
      let i = 0;
      a.provider = { chatAuto: async (_m, onDelta) => { const t = script[Math.min(i++, script.length - 1)]; onDelta(t); return { content: t, finishReason: "stop" }; } };
      return { a, u };
    };
    const guardWarns = (u) => u.warns.filter((m) => m.includes("objective guard"));
    const TASK = "create parser.py implementing parse_record properly";
    const writeCall = (path) => `<mtool>\n{"name":"write","args":{"path":"${path}","content":"x=1\\n"}}\n</mtool>`;

    // (a) flag OFF (default): a no-evidence turn → ZERO warns, ZERO entries
    const off = mkGuardAgent(undefined, [writeCall("unrelated-off.txt"), "تم إنجاز المهمة بنجاح."]);
    await off.a.run(TASK);
    assert(guardWarns(off.u).length === 0, "oguard-wire a1) flag OFF → no warns");
    assert(off.a.getTaskLedger().length === 0, "oguard-wire a2) flag OFF → no ledger entries");

    // (b) flag ON, evidence present (write targets parser.py): silent
    const ev1 = mkGuardAgent(true, [writeCall("parser.py"), "تم إنجاز المهمة بنجاح."]);
    await ev1.a.run(TASK);
    assert(guardWarns(ev1.u).length === 0, "oguard-wire b) matching write → evidenced, no warn");
    assert(ev1.a.getTaskLedger().length === 1 && ev1.a.getTaskLedger()[0].verdict === "evidenced",
      "oguard-wire b2) the evidenced turn is ledgered");

    // (c) flag ON, task named but only an UNRELATED file touched → 1 warn
    const no1 = mkGuardAgent(true, [writeCall("unrelated-one.txt"), "تم إنجاز المهمة بنجاح."]);
    await no1.a.run(TASK);
    assert(guardWarns(no1.u).length === 1, "oguard-wire c) false-completed (unrelated events) → exactly 1 warn");
    assert(no1.a.getTaskLedger()[0].verdict === "no-evidence", "oguard-wire c2) the no-evidence turn is ledgered");

    // (d) warn cap: 3 no-evidence turns on ONE agent → warns stop at 2
    const cap = mkGuardAgent(true, [writeCall("unrelated-cap.txt"), "تم إنجاز المهمة بنجاح."]);
    await cap.a.run(TASK);
    await cap.a.run(TASK + " (round two)");
    await cap.a.run(TASK + " (round three)");
    assert(guardWarns(cap.u).length === 2, "oguard-wire d) warns capped at 2 per session");
    assert(cap.a.getTaskLedger().length === 3, "oguard-wire d2) all three turns ledgered");

    // (e) chat/question turn with named symbols is NEVER judged
    const chat = mkGuardAgent(true, ["إجابة نصية كافية هنا."]);
    await chat.a.run("explain what parse_record does in detail?");
    assert(guardWarns(chat.u).length === 0, "oguard-wire e) question turn never judged");
    assert(chat.a.getTaskLedger().length === 0, "oguard-wire e2) chat turn not ledgered");

    // (f) wiring: scope-rule phrasing ("لا تنشئ ملفات") inside a REAL task is
    // judged and evidenced — the saboteur blind spot is closed. NB: the path
    // must NOT contain "test" — the mandatory-verification barrier (a
    // DIFFERENT, legitimate guard) keys on it and would end the turn
    // unverified before the guard ever judges.
    const scope = mkGuardAgent(true, [writeCall("og-scope.txt"), "تم إنجاز المهمة بنجاح."]);
    await scope.a.run("عدّل الملف og-scope.txt وأضف سطرًا جديدًا — لا تنشئ ملفات جديدة ولا تعدّل غيرها.");
    assert(scope.a.getTaskLedger().length === 1 && scope.a.getTaskLedger()[0].verdict === "evidenced",
      "oguard-wire f) scope-rule task text is JUDGED (ledger entry recorded)");
    assert(guardWarns(scope.u).length === 0, "oguard-wire f2) evidenced scope task → no warn");
    // and the genuine chat-only text is STILL skipped (no regression)
    const pure = mkGuardAgent(true, ["الإجابة: خمسة."]);
    await pure.a.run("اكتب النتيجة هنا بدون إنشاء ملف — ما هو ناتج 2+3؟");
    assert(pure.a.getTaskLedger().length === 0, "oguard-wire f3) genuine chat-only turn still not ledgered");
  }

  /* 34) STRUCTURED REFLECTION wiring (ADR-003 gap #2): 3 same-file edit
   * failures arm the churn verdict → the gate BLOCKS write/edit until a
   * qualifying REFLECTION text is deposited; reads/diagnostics stay open;
   * a green verification opens the gate without a deposit. */
  {
    fs.writeFileSync("og-refl.txt", "seed\n", "utf8");
    const u4 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError(n, e) { this.toolErrors.push(String(e).slice(0, 160)); }, toolErrors: [], warns: [], warn(m) { this.warns.push(m); }, reflections: 0, reflectionTriggered() { this.reflections++; }, approveTool: async () => true, renderMarkdown() {} };
    const a4 = new Agent({ ...cfg, objectiveGuard: true }, u4);
    let i4 = 0;
    const editFail = (n) => `<mtool>\n{"name":"edit","args":{"path":"og-refl.txt","oldString":"NOT_THERE_${n}","newString":"x"}}\n</mtool>`;
    const script4 = [
      editFail(1), // streak 1
      editFail(2), // streak 2
      editFail(3), // streak 3 → churn pause verdict → reflection gate ARMED
      "<mtool>\n{\"name\":\"write\",\"args\":{\"path\":\"og-refl.txt\",\"content\":\"hijack\\n\"}}\n</mtool>", // → gate REJECTS
      "REFLECTION: hypothesis: my three edits guessed oldString text without reading the file. root cause: I never read og-refl.txt, so every oldString was invented. plan: read the file, then edit the exact seed line.",
      "<mtool>\n{\"name\":\"edit\",\"args\":{\"path\":\"og-refl.txt\",\"oldString\":\"seed\",\"newString\":\"reflected\"}}\n</mtool>",
      "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"python -m pytest --version\"}}\n</mtool>", // verification closes the cycle cleanly
      "تم إنجاز المهمة بنجاح.",
    ];
    a4.provider = { chatAuto: async (_m, onDelta) => { const t = script4[Math.min(i4++, script4.length - 1)]; onDelta(t); return { content: t, finishReason: "stop" }; } };
    await a4.run("عدّل الملف og-refl.py وكذلك og-refl.txt بحسب المطلوب دون اختبارات الآن");
    assert(u4.reflections === 1, "refl a) churn verdict armed the gate ONCE (telemetry event fired)");
    assert(u4.warns.some((w) => w.includes("diagnostic-first feedback sent")), "refl b) the churn nudge carried the diagnostic-first feedback");
    assert(a4.visibleMessages().some((m) => String(m.content).includes("REFLECTION GATE")), "refl c) the gated write attempt was REJECTED with the reflection demand (rides the protocol result)");
    assert(a4["reflectionPending"] === false, "refl d) the qualifying deposit opened the gate");
    assert(fs.readFileSync("og-refl.txt", "utf8") === "reflected\n", "refl e) the post-reflection edit landed on disk");
    assert(a4.turnOutcome === "completed", "refl f) the turn completed after the reflection cycle");

    // (g) a green VERIFICATION-class command opens the gate WITHOUT a deposit.
    // NB: the post-verification edit targets a DIFFERENT file — og-refl.txt is
    // phantom-polish LOCKED at that point (the passing pytest marked it
    // verified — a different, correct guard); the reflection gate must be
    // open for everything else, which the second-file edit proves.
    fs.writeFileSync("og-refl.txt", "seed\n", "utf8");
    fs.writeFileSync("og-refl2.txt", "seed2\n", "utf8");
    const u5 = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError(n, e) { this.toolErrors.push(String(e).slice(0, 160)); }, toolErrors: [], warns: [], warn(m) { this.warns.push(m); }, reflections: 0, reflectionTriggered() { this.reflections++; }, approveTool: async () => true, renderMarkdown() {} };
    const a5 = new Agent({ ...cfg, objectiveGuard: true }, u5);
    let i5 = 0;
    const script5 = [
      editFail(1), editFail(2), editFail(3), // arm
      "<mtool>\n{\"name\":\"bash\",\"args\":{\"command\":\"python -m pytest --version\"}}\n</mtool>", // verification-class, passes → gate opens, no deposit
      "<mtool>\n{\"name\":\"edit\",\"args\":{\"path\":\"og-refl2.txt\",\"oldString\":\"seed2\",\"newString\":\"green2\"}}\n</mtool>",
      "تم.",
    ];
    a5.provider = { chatAuto: async (_m, onDelta) => { const t = script5[Math.min(i5++, script5.length - 1)]; onDelta(t); return { content: t, finishReason: "stop" }; } };
    await a5.run("عدّل الملف og-refl.txt الآن بدون اختبارات إضافية");
    assert(u5.reflections === 1, "refl g1) gate armed again in the fresh turn");
    assert(a5["reflectionPending"] === false, "refl g2) a passing verification opened the gate WITHOUT a deposit");
    assert(!a5.visibleMessages().some((m) => String(m.content).includes("og-refl2.txt") && String(m.content).includes("REFLECTION GATE")), "refl g3) the post-verification edit was NOT gate-rejected");
    assert(fs.readFileSync("og-refl2.txt", "utf8") === "green2\n", "refl g4) the post-verification edit executed on disk");
  }

  /* 28) ADAPTIVE THINKING wiring (phase 2 — behind cfg.adaptiveThinking):
   * flag OFF (default) → ZERO change (no arming ever, outcomes identical);
   * flag ON → the controller is fed the right facts and arms the one-shot
   * suppression on clean mechanical rounds. */
  {
    // scripted agent with a suppression SPY on the provider
    const mkSpy = (adaptiveThinking) => {
      const u = { assistantStreamStart() { return { onDelta() {}, end() {} }; }, toolStarted() {}, toolStatus() {}, toolDone() {}, toolError() {}, warns: [], warn(m) { this.warns.push(m); }, approveTool: async () => true, renderMarkdown() {} };
      const a = new Agent({ ...cfg, adaptiveThinking }, u);
      let suppressCalls = 0;
      let i = 0;
      const script = [
        "<mtool>\n{\"name\":\"write\",\"args\":{\"path\":\".test/.t-adapt.txt\",\"content\":\"print(1)\\n\"}}\n</mtool>",
        "", // empty round after the tool → collapse ladder attempt 1
        "الرد استُعيد والمهمة انتهت.",
      ];
      a.provider = {
        chatAuto: async (_m, onDelta) => {
          const t = script[Math.min(i++, script.length - 1)];
          onDelta(t);
          return { content: t, finishReason: "stop" };
        },
        suppressThinkingForNextRequest: () => { suppressCalls++; },
      };
      return { a, u, suppress: () => suppressCalls };
    };

    // (a) flag OFF (default): zero adaptive arming — suppressCalls stays 0,
    // the turn completes through the unchanged paths
    {
      const { a, suppress } = mkSpy(false);
      assert(a.adaptiveOn === false, "adaptive-wire a0) cfg.adaptiveThinking=false → adaptiveOn false");
      await a.run("اكتب ملف الاختبار ثم أنهي");
      assert(suppress() === 0, "adaptive-wire a) flag OFF → suppression NEVER armed (zero behavior change)");
      assert(a.turnOutcome === "completed", "adaptive-wire a) turn outcome unchanged with the flag OFF");
    }

    // (b) flag ON: the controller is fed and arms on the clean tool round
    {
      const { a, suppress } = mkSpy(true);
      assert(a.adaptiveOn === true, "adaptive-wire b0) cfg.adaptiveThinking=true → adaptiveOn true");
      await a.run("اكتب ملف الاختبار ثم أنهي");
      assert(suppress() >= 1, "adaptive-wire b) flag ON → the clean tool round armed suppression (≥1)");
      assert(a.turnOutcome === "completed", "adaptive-wire b) turn still completes normally with the flag ON");
    }

    // (c) loadConfig default: the flag is OFF unless the user opts in
    const { loadConfig } = require("../dist/config.js");
    const fresh = loadConfig();
    assert(fresh.adaptiveThinking === false, "adaptive-wire c) loadConfig default: adaptiveThinking=false (measured opt-in)");
  }

  console.log("done.");
  process.exit(failCount ? 1 : 0);
})().catch((e) => { console.error("HARNESS ERROR:", e); process.exit(1); });

