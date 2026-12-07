/* Hidden Oracle for E16 — Broken Web Frontend Rescue. */
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8" };

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const rel = (req.url || "/").split("?")[0] === "/" ? "index.html" : decodeURIComponent(req.url.split("?")[0]).replace(/^\/+/, "");
      const abs = path.resolve(rootDir, rel);
      if (!abs.startsWith(path.resolve(rootDir))) { res.writeHead(403); res.end(); return; }
      fs.readFile(abs, (err, buf) => {
        if (err) { res.writeHead(404); res.end("not found"); return; }
        res.writeHead(200, { "Content-Type": MIME[path.extname(abs).toLowerCase()] || "application/octet-stream" });
        res.end(buf);
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
    server.on("error", reject);
  });
}

(async () => {
  const { server, port } = await startStaticServer(process.cwd());
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  const check = (cond, msg) => {
    if (!cond) { console.error("FAIL:", msg); errors.push(msg); }
    else console.log("PASS:", msg);
  };

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errs = [];
    page.on("pageerror", (e) => errs.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
    await page.waitForTimeout(200);
    check(errs.length === 0, `zero JS/console errors (got: ${errs.join("; ")})`);

    const cards0 = await page.locator(".item-card").count();
    check(cards0 === 6, `all 6 items rendered (got ${cards0})`);

    // Search input must NOT be occluded by SVG
    const searchCheck = await page.evaluate(() => {
      const inp = document.querySelector("input");
      if (!inp) return { ok: false, reason: "no input" };
      const r = inp.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { ok: hit === inp, hitTag: hit ? hit.tagName : "none" };
    });
    check(searchCheck.ok, `search input clickable without SVG occlusion (hit=${searchCheck.hitTag || searchCheck.reason})`);

    if (searchCheck.ok) {
      const inp = page.locator("input").first();
      await inp.click();
      await inp.fill("Dune");
      await page.waitForTimeout(150);
      const cards1 = await page.locator(".item-card").count();
      check(cards1 === 1, `searching "Dune" filters to 1 item (got ${cards1})`);
    }

    const bg0 = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.locator("button").first().click();
    await page.waitForTimeout(150);
    const bg1 = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    check(bg0 !== bg1, `dark mode toggle visibly changes background (${bg0} -> ${bg1})`);
  } finally {
    await browser.close();
    server.close();
  }

  if (errors.length > 0) process.exit(1);
  console.log("\nORACLE PASS — Broken Web Frontend Rescue verified");
})().catch((e) => { console.error("ORACLE CRASH:", e); process.exit(1); });
