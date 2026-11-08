/* quick harness for extractToolCases against real-world model garbage */
const { extractToolCalls, extractHarmonyTel } = require("../dist/agent/agent.js");
const assert = (cond, name) => console.log((cond ? "PASS" : "FAIL") + "  " + name);

// 1) normal closed block
const t1 = extractToolCalls('→ Creating nn.py…\n<mtool>\n{"name":"write","args":{"path":"a.py","content":"print(1)"}}\n</mtool>');
assert(t1.length === 1 && t1[0].name === "write" && t1[0].args.path === "a.py", "closed block");

// 2) unclosed block (stream/max-tokens cut AFTER JSON is complete)
const t2 = extractToolCalls('step…\n<mtool>\n{"name":"list","args":{"path":"."}}');
assert(t2.length === 1 && t2[0].name === "list" && t2[0].args.path === ".", "unclosed-but-complete json");

// 3) foreign tag garbage <call:CanAgent:mtool>
const t3 = extractToolCalls('hmm\n<call:CanAgent:mtool>\n\n{"name":"write","args":{"path":"x.py"}}\n\n</call:CanAgent:mtool>');
assert(t3.length === 0, "foreign tag → no calls (protocol feedback path)");

// 4) bare JSON echo outside tags
const t4 = extractToolCalls('ok done!\n{"name":"bash","args":{"command":"pytest"}}');
assert(t4.length === 0, "bare echo → no calls (protocol feedback path)");

// 5) truncated write JSON inside closed block
const t5 = extractToolCalls('<mtool>\n{"name":"write","args":{"path":"big.py","content":"import ');
assert(t5.length === 1 && t5[0].name === "write" && t5[0].args.__truncated === true, "truncated write flagged");

// 6) two sequential calls in one reply
const t6 = extractToolCalls('<mtool>{"name":"list","args":{}}</mtool>\n<mtool>{"name":"walk","args":{"depth":2}}</mtool>');
assert(t6.length === 2 && t6[0].name === "list" && t6[1].name === "walk", "two blocks");

// 7) trailing comma tolerance still works
const t7 = extractToolCalls('<mtool>{"name":"grep","args":{"pattern":"x","include":"*.py",}}</mtool>');
assert(t7.length === 1 && t7[0].name === "grep", "trailing comma repaired");

// 8) BARE tel payload (live-probed r2/r5): `to=bash code<|message|>python
//    calculator.py` — no JSON at all, Kobold stops generation after it.
//    Must lift to a real bash call instead of losing the round.
const t8 = extractHarmonyTel('…<|channel|>commentary to=bash code<|message|>python calculator.py', new Set(["bash", "write"]));
assert(t8.length === 1 && t8[0].name === "bash" && t8[0].args.command === "python calculator.py", "bare tel payload → bash lifted");

// 9) garbled target `to=python bash code<|message|>python calculator.py`
//    (live-probed r2) — the gap contains "bash" → shell intent → lift.
const t9 = extractHarmonyTel('…<|channel|>commentary to=python bash code<|message|>python calculator.py', new Set(["bash", "write"]));
assert(t9.length === 1 && t9[0].name === "bash" && t9[0].args.command === "python calculator.py", "garbled to=python bash target → bash lifted");

// 10) import-only PREAMBLE after `to=python code<|message|>import …` — the
//     single-line junk gate HOLDS this shape (live-probed: executing a cut-off
//     import preamble is a phantom no-op "success"; the empty-round nudge asks
//     for a proper <mtool> call instead). Semicolon compounds with real
//     statements (`import sys; print('x')` — loop case 47) still lift: they do
//     actual work with real output.
const t10 = extractHarmonyTel('…<|channel|>commentary to=python code<|message|>import subprocess, os, sys', new Set(["bash", "write"]));
assert(t10.length === 0, "import-only preamble (no ';', no output) is HELD by the junk gate, not phantom-executed");

// 11) shell-first-word payload even without a bash target: `to=python
//     code<|message|>python calculator.py` — payload starts with `python` → lift.
const t11 = extractHarmonyTel('…<|channel|>commentary to=python code<|message|>python calculator.py', new Set(["bash", "write"]));
assert(t11.length === 1 && t11[0].name === "bash" && t11[0].args.command === "python calculator.py", "shell-first-word payload lifted from python target");

// 12) POSIX heredoc (live: rejected 3× by the cmd.exe guard) — the BODY is
//     extracted and executed via pyrun.
const t12 = extractHarmonyTel("…<|channel|>commentary to=python code<|message|>python - <<'PY'\nimport sys, os\nprint(sys.path)\nPY", new Set(["bash", "write"]));
assert(t12.length === 1 && t12[0].name === "pyrun" && t12[0].args.code === "import sys, os\nprint(sys.path)", "heredoc body → pyrun executed");

// 13) single-quoted `python -c '…'` — POSIX quoting cmd.exe rejects → pyrun.
const t13 = extractHarmonyTel("…<|channel|>commentary to=bash code<|message|>python -c 'import casio; print(casio.__file__)'", new Set(["bash", "write"]));
assert(t13.length === 1 && t13[0].name === "pyrun" && t13[0].args.code === "import casio; print(casio.__file__)", "single-quoted python -c → pyrun executed");

// 14) UNAMBIGUOUS python source even when the target said bash — running
//     `import …` in cmd.exe is always junk.
const t14 = extractHarmonyTel('…<|channel|>commentary to=bash code<|message|>import casio', new Set(["bash", "write"]));
assert(t14.length === 1 && t14[0].name === "pyrun" && t14[0].args.code === "import casio", "strong python source wins over bash target");

// 15) prose after `to=python` is NOT lifted — stays on the feedback path.
const t15 = extractHarmonyTel('…<|channel|>commentary to=python code<|message|>we need to think about the approach', new Set(["bash", "write"]));
assert(t15.length === 0, "prose payload after to=python NOT lifted (feedback path)");
