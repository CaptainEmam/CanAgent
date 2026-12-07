/* Hidden Oracle for E12 — Interactive Expense & Budget Tracker SPA.
 * Exercises adding +500 income, -120 expense, checking net 380 balance,
 * verifying localStorage persistence across reload, and deleting an item. */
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
    await page.waitForTimeout(250);
    check(errs.length === 0, `zero initial JS/console errors (${errs.join("; ")})`);

    const descInp = page.locator('input[type="text"], input:not([type])').first();
    const amtInp = page.locator('input[type="number"]').first();
    const typeSel = page.locator("select").first();
    const submitBtn = page.locator('button[type="submit"], form button').first();

    check((await descInp.count()) > 0 && (await amtInp.count()) > 0, "form has description & amount inputs");

    // Add +500 Salary (income)
    await descInp.fill("Salary");
    await amtInp.fill("500");
    if ((await typeSel.count()) > 0) {
      await page.evaluate(() => {
        const s = document.querySelector("select");
        if (!s) return;
        const opt = Array.from(s.options).find((o) => /income/i.test(o.value + " " + o.text));
        if (opt) { s.value = opt.value; s.dispatchEvent(new Event("change", { bubbles: true })); }
      });
    }
    await submitBtn.click();
    await page.waitForTimeout(250);

    // Add -120 Groceries (expense)
    await descInp.fill("Groceries");
    await amtInp.fill("120");
    if ((await typeSel.count()) > 0) {
      await page.evaluate(() => {
        const s = document.querySelector("select");
        if (!s) return;
        const opt = Array.from(s.options).find((o) => /expense/i.test(o.value + " " + o.text));
        if (opt) { s.value = opt.value; s.dispatchEvent(new Event("change", { bubbles: true })); }
      });
    }
    await submitBtn.click();
    await page.waitForTimeout(250);

    const bodyText = await page.evaluate(() => document.body.innerText);
    check(bodyText.includes("Salary") && bodyText.includes("Groceries"), "both added transactions appear in DOM");
    check(bodyText.includes("380"), "net balance 380 (500 - 120) displayed");

    // Reload and verify persistence
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(250);
    const afterReload = await page.evaluate(() => document.body.innerText);
    check(afterReload.includes("Salary") && afterReload.includes("Groceries") && afterReload.includes("380"), "transactions & 380 balance persist via localStorage");

    // Delete Groceries
    const deleted = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll("li, tr, .transaction, .transaction-item, .item"));
      const row = rows.find((r) => /groceries/i.test(r.textContent || ""));
      const btn = row ? row.querySelector("button") : null;
      if (!btn) return false;
      btn.click();
      return true;
    });
    await page.waitForTimeout(250);
    const afterDelete = await page.evaluate(() => document.body.innerText);
    check(deleted && !afterDelete.includes("Groceries") && afterDelete.includes("500"), "deleting expense removes row and restores balance to 500");
    check(errs.length === 0, `zero JS/console errors after all flows (${errs.join("; ")})`);
  } finally {
    await browser.close();
    server.close();
  }

  if (errors.length > 0) process.exit(1);
  console.log("\nORACLE PASS — Budget Tracker SPA verified end-to-end");
})().catch((e) => { console.error("ORACLE CRASH:", e); process.exit(1); });
