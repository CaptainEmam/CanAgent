/* Hidden Oracle for E13 — Pure Node.js Task Manager REST API. */
"use strict";

const net = require("node:net");
const { spawn } = require("node:child_process");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on("error", reject);
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function reqJson(base, method, urlPath, body) {
  const res = await fetch(base + urlPath, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const txt = await res.text();
  let json = null;
  try { json = txt ? JSON.parse(txt) : null; } catch {}
  return { status: res.status, json, txt };
}

(async () => {
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["server.js"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port) },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", (d) => (logs += d));
  child.stderr.on("data", (d) => (logs += d));

  const errors = [];
  const check = (cond, msg) => {
    if (!cond) { console.error("FAIL:", msg); errors.push(msg); }
    else console.log("PASS:", msg);
  };

  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const h = await reqJson(base, "GET", "/health");
        if (h.status === 200) { ready = true; break; }
      } catch {}
      await sleep(150);
    }
    check(ready, `server became healthy on ${base} (logs: ${logs.slice(0, 200)})`);
    if (!ready) throw new Error("server did not start");

    const bad = await reqJson(base, "POST", "/tasks", { title: "" });
    check(bad.status === 400, `POST /tasks empty title -> 400 (got ${bad.status})`);

    const c1 = await reqJson(base, "POST", "/tasks", { title: "Ship v1" });
    check(c1.status === 201 && c1.json && c1.json.id !== undefined && c1.json.status === "todo", `POST /tasks creates todo task (${c1.status})`);
    const c2 = await reqJson(base, "POST", "/tasks", { title: "Write docs", status: "done" });
    check(c2.status === 201 && c2.json && c2.json.status === "done", `POST /tasks with status=done (${c2.status})`);

    const all = await reqJson(base, "GET", "/tasks");
    check(all.status === 200 && Array.isArray(all.json) && all.json.length === 2, `GET /tasks returns 2 items`);

    const onlyDone = await reqJson(base, "GET", "/tasks?status=done");
    check(onlyDone.status === 200 && Array.isArray(onlyDone.json) && onlyDone.json.length === 1 && onlyDone.json[0].title === "Write docs", `GET /tasks?status=done filters cleanly`);

    const patched = await reqJson(base, "PATCH", `/tasks/${c1.json.id}`, { status: "in_progress" });
    check(patched.status === 200 && patched.json && patched.json.status === "in_progress", `PATCH /tasks/:id updates status`);

    const nf = await reqJson(base, "PATCH", "/tasks/999999", { status: "done" });
    check(nf.status === 404, `PATCH missing id -> 404 (got ${nf.status})`);

    const del = await reqJson(base, "DELETE", `/tasks/${c1.json.id}`);
    check(del.status === 200 || del.status === 204, `DELETE /tasks/:id succeeds (${del.status})`);

    const delAgain = await reqJson(base, "DELETE", `/tasks/${c1.json.id}`);
    check(delAgain.status === 404, `DELETE already-removed id -> 404 (got ${delAgain.status})`);
  } finally {
    try { child.kill(); } catch {}
  }

  if (errors.length > 0) process.exit(1);
  console.log("\nORACLE PASS — Node REST API verified end-to-end");
})().catch((e) => { console.error("ORACLE CRASH:", e); process.exit(1); });
