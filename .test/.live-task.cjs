/* live probe: run a task on the test server, print the event timeline */
const PORT = process.argv[2];
const MESSAGE = process.argv[3];
async function main() {
  const r = await fetch(`http://localhost:${PORT}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: MESSAGE }),
  });
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let finalText = "";
  const t0 = Date.now();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const l of lines) {
      if (!l.startsWith("data:")) continue;
      const j = JSON.parse(l.slice(5).trim() || "{}");
      const el = ((Date.now() - t0) / 1000).toFixed(1);
      if (j.type === "tool-start") console.log(`[${el}s] START ${j.name}`);
      else if (j.type === "tool-done") console.log(`[${el}s] DONE ${j.name}`);
      else if (j.type === "tool-error") console.log(`[${el}s] ERROR ${j.name}: ${j.error}`);
      else if (j.type === "warn") console.log(`[${el}s] WARN ${j.msg}`);
      else if (j.type === "fatal") console.log(`[${el}s] FATAL ${j.error}`);
      else if (j.type === "final") {
        finalText = (j.text || "").trim();
        console.log(`[${el}s] FINAL (empty-text marker)`);
      } else if (j.type === "done") console.log(`[${el}s] STOPPED=${!!j.stopped}`);
    }
  }
  console.log("TIME: " + ((Date.now() - t0) / 1000).toFixed(1) + "s");
}
main().catch(e => { console.error("PROBE ERR", e); process.exit(1); });
