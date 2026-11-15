/* Server E2E (deep audit P2 — the HTTP-level gap): the suite only ever
 * exercised the server as pure auth/config helpers; ~40 /api routes had NO
 * socket-level test. This file boots the REAL dist/server/server.js and
 * points its provider at a MOCK OpenAI-compatible upstream via the
 * AGENT_BASE_URL env override — the full agent loop runs (chat → SSE wire →
 * done) with zero network and zero model.
 *
 * Workspace: everything the turn touches (sessions, snapshots, terminals)
 * lives under .test/.e2e-workspace/ (gitignored) — the user's .sessions
 * and canagent.config.json are never written. */
const { spawn } = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

let pass = 0, fail = 0;
const assert = (cond, msg) => { if (cond) { pass++; console.log("PASS  " + msg); } else { fail++; console.log("FAIL  " + msg); } };

const ROOT = path.join(__dirname, "..");
const WS = path.join(ROOT, ".test", ".e2e-workspace");
fs.mkdirSync(WS, { recursive: true });

/* ── mock upstream: an OpenAI-compatible server the agent can complete a
 * turn against. "SLOW_MARKER" in the last user message → chunked stream
 * over ~2.5s so /api/stop can land mid-run. ── */
const TEXT_REPLY = "تم بنجاح — رد تجريبي من الخادم الوهمي.";
const upstream = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    if (req.method === "GET" && req.url.endsWith("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "mock-model-1" }] }));
      return;
    }
    if (req.method === "POST" && req.url.endsWith("/chat/completions")) {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* mock tolerates */ }
      const slow = JSON.stringify(body.messages ?? []).includes("SLOW_MARKER");
      if (body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const chunk = (delta, finish) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish ?? null }] })}\n\n`;
        if (slow) {
          let i = 0;
          const parts = ["فكر ", "في ", "المهمة ", "اللطيفة ", "ببطء ", "شديد..."];
          const iv = setInterval(() => {
            if (i < parts.length) { res.write(chunk({ content: parts[i++] })); return; }
            clearInterval(iv);
            res.write(chunk({ content: "انتهى البطء" }, "stop"));
            res.write("data: [DONE]\n\n");
            res.end();
          }, 400);
          req.on("close", () => clearInterval(iv)); // stop = client gone
        } else {
          res.write(chunk({ content: TEXT_REPLY }));
          res.write(chunk({ content: "" }, "stop"));
          res.write("data: [DONE]\n\n");
          res.end();
        }
      } else {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: TEXT_REPLY }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 6 } }));
      }
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "mock upstream: no such route" }));
  });
});

function listen(srv) {
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve(srv.address().port)));
}

function bootServer(upPort) {
  const child = spawn(process.execPath, [path.join(ROOT, "dist", "server", "server.js"), "--port", "0"], {
    cwd: WS,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      AGENT_BASE_URL: `http://127.0.0.1:${upPort}/v1`,
      AGENT_MODEL: "mock-model-1",
      AGENT_API_KEY: "sk-e2e-mock",
    },
    windowsHide: true,
  });
  let stderrTail = "";
  child.stderr.on("data", (d) => { stderrTail = (stderrTail + d).slice(-1500); });
  const ready = new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("ready timeout — " + stderrTail.slice(-300))), 30_000);
    child.stdout.on("data", (d) => {
      buf += d.toString();
      const port = /CANAGENT_SERVER_READY (\d+)/.exec(buf);
      const tok = /CANAGENT_API_TOKEN ([0-9a-f]+)/.exec(buf);
      if (port && tok) { clearTimeout(timer); resolve({ port: parseInt(port[1], 10), token: tok[1] }); }
    });
    child.on("exit", (c) => { clearTimeout(timer); reject(new Error("server exited early code=" + c + " " + stderrTail.slice(-300))); });
  });
  return { child, ready, stderrTail };
}

/* SSE reader: collect wire events until `stopType` (default "done") or timeout. */
async function readSSE(res, timeoutMs = 30_000, stopType = "done") {
  const events = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const done = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(events), timeoutMs);
    const pump = async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            const t = line.trim();
            if (!t.startsWith("data:")) continue;
            try { events.push(JSON.parse(t.slice(5).trim())); } catch { /* comment/keepalive */ }
            if (events[events.length - 1]?.type === stopType) { clearTimeout(timer); resolve(events); return; }
          }
        }
      } catch { /* aborted socket */ }
      clearTimeout(timer);
      resolve(events);
    };
    void pump();
  });
  return done;
}

async function drain(events) { // consume a stream fully without parsing semantics
  try { await readSSE(events, 500); } catch { /* ignore */ }
}

(async () => {
  const upPort = await listen(upstream);
  const srv = bootServer(upPort);
  const { port, token } = await srv.ready;
  const base = `http://127.0.0.1:${port}`;
  const auth = { "X-CanAgent-Token": token, "Content-Type": "application/json" };
  try {
    assert(port > 0, `e2e boot: server up on port ${port} against mock upstream :${upPort}`);

    /* ── auth gate on a live socket ── */
    const noAuth = await fetch(base + "/api/state");
    assert(noAuth.status === 403, "auth: /api/state without token → 403 on a real socket");
    const badAuth = await fetch(base + "/api/state", { headers: { "X-CanAgent-Token": "deadbeef" } });
    assert(badAuth.status === 403, "auth: wrong token → 403");

    /* ── simple GET routes ── */
    const health = await (await fetch(base + "/api/health", { headers: auth })).json();
    assert(health.ok === true && health.model === undefined && health.baseURL === undefined && health.busy === undefined,
      "health: data-free liveness only (no model/baseURL/busy leak on the tokenless endpoint)");
    const state = await (await fetch(base + "/api/state", { headers: auth })).json();
    assert(typeof state.cwd === "string" && typeof state.config === "object" && typeof state.busy === "boolean",
      "state: cwd + redacted config + busy flag (the settings-render contract)");
    const models = await (await fetch(base + "/api/models", { headers: auth })).json();
    assert(Array.isArray(models.models) && models.models.includes("mock-model-1"),
      "models: the mock upstream's model list flows through the provider");
    const usage = await (await fetch(base + "/api/usage", { headers: auth })).json();
    assert(usage.usage && typeof usage.usage.requests === "number", "usage: counters object present");
    const tree = await (await fetch(base + "/api/fs/tree", { headers: auth })).json();
    assert(tree.ok === true && typeof tree.tree === "object", "fs/tree: workspace tree object");
    const nf = await fetch(base + "/api/nope", { headers: auth });
    assert(nf.status === 404, "404: unknown /api route → not found");

    /* ── new conversation ── */
    const nw = await (await fetch(base + "/api/new", { method: "POST", headers: auth, body: "{}" })).json();
    assert(nw.ok === true, "new: conversation reset accepted");

    /* ── the big one: a full agent turn over SSE ── */
    const chatRes = await fetch(base + "/api/chat", { method: "POST", headers: auth, body: JSON.stringify({ message: "قول سلام بسيط" }) });
    assert(chatRes.status === 200 && /text\/event-stream/.test(chatRes.headers.get("content-type") ?? ""),
      "chat: 200 + text/event-stream content type");
    const events = await readSSE(chatRes, 30_000, "usage"); // server emits usage right after done — read to the true end
    const types = events.map((e) => e.type);
    assert(types[0] === "start", "chat: first wire event is start");
    const seqs = events.filter((e) => typeof e.seq === "number").map((e) => e.seq);
    assert(seqs.length >= 2 && seqs.every((s, i) => i === 0 || s > seqs[i - 1]), "chat: per-turn seq strictly increases (TL order proof)");
    const doneEv = events.find((e) => e.type === "done");
    assert(!!doneEv && doneEv.stopped === false, "chat: done event arrives (not stopped)");
    assert(doneEv && typeof doneEv.outcome === "string" && doneEv.outcome !== "fatal", `chat: honest outcome "${doneEv?.outcome}" (not fatal)`);
    const textJoined = events.filter((e) => e.type === "assistant-delta").map((e) => e.text ?? "").join("");
    assert(textJoined.includes(TEXT_REPLY), "chat: the mock reply's text streamed through assistant-delta events");
    assert(types.includes("usage"), "chat: usage event closes the turn");

    /* ── busy guard + mid-run stop ── */
    const slowRes = fetch(base + "/api/chat", { method: "POST", headers: auth, body: JSON.stringify({ message: "SLOW_MARKER اتصل بالخادم البطيء" }) });
    await new Promise((r) => setTimeout(r, 700)); // let the turn claim busy
    const whileBusy = await fetch(base + "/api/chat", { method: "POST", headers: auth, body: JSON.stringify({ message: "second" }) });
    assert(whileBusy.status === 409, "busy guard: second /api/chat during a run → 409");
    const stopRes = await (await fetch(base + "/api/stop", { method: "POST", headers: auth, body: "{}" })).json();
    assert(stopRes.ok === true, "stop: accepted while a run is live");
    const slowEvents = await readSSE(await slowRes);
    const slowDone = slowEvents.find((e) => e.type === "done");
    assert(!!slowDone && slowDone.stopped === true, "stop: the aborted turn's stream ends with done.stopped=true");
    // drain any tail bytes so the socket closes cleanly
    await new Promise((r) => setTimeout(r, 200));

    /* wait for idle before touching session state (busy guards demand it) —
     * /api/health is now data-free liveness; busy lives on the tokened /api/state */
    for (let i = 0; i < 30; i++) {
      const s = await (await fetch(base + "/api/state", { headers: auth })).json();
      if (!s.busy) break;
      await new Promise((r) => setTimeout(r, 300));
    }

    /* ── history + sessions lifecycle ── */
    const hist = await (await fetch(base + "/api/history", { headers: auth })).json();
    assert(Array.isArray(hist.messages) && hist.messages.some((m) => m.role === "user"),
      "history: the turn's user message is in the conversation");
    const saved = await (await fetch(base + "/api/sessions/save", { method: "POST", headers: auth, body: "{}" })).json();
    assert(saved.ok === true && typeof saved.name === "string" && saved.name.endsWith(".json"), `sessions/save: persisted as ${saved.name}`);
    const list1 = await (await fetch(base + "/api/sessions", { headers: auth })).json();
    assert(list1.sessions.some((s) => s.file === saved.name || s.name === saved.name), "sessions: the saved file appears in the list");
    const renamed = await (await fetch(base + "/api/sessions/rename", { method: "POST", headers: auth, body: JSON.stringify({ name: saved.name, title: "اختبار E2E" }) })).json();
    assert(renamed.ok === true && renamed.title === "اختبار E2E", "sessions/rename: title persisted");
    const loaded = await (await fetch(base + "/api/sessions/load", { method: "POST", headers: auth, body: JSON.stringify({ name: saved.name }) })).json();
    assert(loaded.ok === true && Array.isArray(loaded.messages) && loaded.messages.length > 0, "sessions/load: messages restored");
    const badLoadRes = await fetch(base + "/api/sessions/load", { method: "POST", headers: auth, body: JSON.stringify({ name: "../escape.json" }) });
    const badLoad = await badLoadRes.json();
    assert(badLoadRes.status === 400 && badLoad.ok === false, "sessions/load: path traversal refused (400)");
    const trash = await (await fetch(base + `/api/sessions/${encodeURIComponent(saved.name)}`, { method: "DELETE", headers: auth })).json();
    assert(trash.ok === true && trash.trashed === saved.name, "sessions DELETE: moved to trash (never unlinked)");
    const tlist = await (await fetch(base + "/api/sessions/trash", { headers: auth })).json();
    const trashEntry = tlist.trash.find((t) => t.original === saved.name);
    assert(!!trashEntry, "sessions/trash: the trashed file is listed");
    const restored = await (await fetch(base + "/api/sessions/trash/restore", { method: "POST", headers: auth, body: JSON.stringify({ file: trashEntry?.file }) })).json();
    assert(restored.ok === true && restored.restored === saved.name, "sessions/trash/restore: restored under its original name");

    /* ── terminal panel lifecycle ── */
    const tnew = await (await fetch(base + "/api/term/new", { method: "POST", headers: auth, body: JSON.stringify({}) })).json();
    assert(tnew.ok === true && typeof tnew.id === "string" && (tnew.engine === "pty" || tnew.engine === "pipe"),
      `term/new: created (engine=${tnew.engine})`);
    const tlist2 = await (await fetch(base + "/api/term/list", { headers: auth })).json();
    assert(tlist2.ok === true && tlist2.sessions.some((s) => s.id === tnew.id), "term/list: the new terminal is listed");
    const tstream = await fetch(`${base}/api/term/stream?id=${encodeURIComponent(tnew.id)}`, { headers: auth });
    assert(tstream.status === 200 && /text\/event-stream/.test(tstream.headers.get("content-type") ?? ""),
      "term/stream: SSE endpoint live");
    await drain(tstream);
    const tkill = await (await fetch(base + "/api/term/kill", { method: "POST", headers: auth, body: JSON.stringify({ id: tnew.id }) })).json();
    assert(tkill.ok === true, "term/kill: killed");
    const tstream2 = await fetch(`${base}/api/term/stream?id=missing-id`, { headers: auth });
    const gone = await readSSE(tstream2, 3000);
    assert(gone.some((e) => e.type === "gone"), "term/stream: unknown id → gone event (no hang)");
  } finally {
    srv.child.kill();
    upstream.close();
  }

  console.log(`\nserver-e2e: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error("FATAL", e && (e.stack || e.message));
  process.exit(1);
});
