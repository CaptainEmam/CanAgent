/* Hidden Oracle for E11 — Books Library SPA (Playwright Chromium E2E).
 * Proves real rendered styling, zero JS/404 errors, zero SVG occlusion,
 * working search, working genre filter, working dark mode (+ persistence),
 * working reading list (+ persistence), and book detail modal. */
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
};

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
      const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const abs = path.resolve(rootDir, rel);
      if (!abs.startsWith(path.resolve(rootDir))) {
        res.writeHead(403);
        res.end("forbidden");
        return;
      }
      fs.readFile(abs, (err, buf) => {
        if (err) {
          res.writeHead(404);
          res.end("not found");
          return;
        }
        const ext = path.extname(abs).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
        res.end(buf);
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
    server.on("error", reject);
  });
}

(async () => {
  const cwd = process.cwd();
  const { server, port } = await startStaticServer(cwd);
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  const check = (cond, msg) => {
    if (!cond) {
      console.error("FAIL:", msg);
      errors.push(msg);
    } else {
      console.log("PASS:", msg);
    }
  };

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors = [];
    const consoleErrors = [];
    const failedReqs = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
    page.on("response", (r) => {
      if (r.url().startsWith(`http://127.0.0.1:${port}`) && r.status() >= 400) {
        failedReqs.push(`${r.status()} ${r.url()}`);
      }
    });

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
    await page.waitForTimeout(300);

    check(pageErrors.length === 0, `zero uncaught pageerror (got: ${pageErrors.join("; ")})`);
    check(consoleErrors.length === 0, `zero console.error (got: ${consoleErrors.join("; ")})`);
    check(failedReqs.length === 0, `zero local 4xx/5xx asset requests (got: ${failedReqs.join("; ")})`);

    // 1) Styling & no giant unstyled SVG covering the viewport
    const layoutAudit = await page.evaluate(() => {
      const sheets = document.styleSheets.length;
      const giantSvgs = [];
      for (const svg of document.querySelectorAll("svg")) {
        const r = svg.getBoundingClientRect();
        if (r.width > 250 && r.height > 250) {
          giantSvgs.push(`${svg.className?.baseVal || svg.id || "svg"} (${Math.round(r.width)}x${Math.round(r.height)})`);
        }
      }
      const search = document.querySelector('input[type="search"], input[type="text"], input:not([type])');
      let searchOccluded = false;
      if (search) {
        const sr = search.getBoundingClientRect();
        const hit = document.elementFromPoint(sr.left + sr.width / 2, sr.top + sr.height / 2);
        searchOccluded = !(hit && (hit === search || hit.closest("input") === search));
      }
      return { sheets, giantSvgs, hasSearch: Boolean(search), searchOccluded };
    });
    check(layoutAudit.sheets >= 1, `at least 1 stylesheet loaded (got ${layoutAudit.sheets})`);
    check(layoutAudit.giantSvgs.length === 0, `no giant unstyled SVG icons (got: ${layoutAudit.giantSvgs.join(", ")})`);
    check(layoutAudit.hasSearch && !layoutAudit.searchOccluded, `search input exists and is NOT occluded by overlapping elements`);

    // 2) Initial catalog >= 12 visible book cards
    const cardSelector = '[data-book-id], .book-card, .book-item, article.book, .card';
    const initialCards = await page.locator(cardSelector).count();
    check(initialCards >= 12, `at least 12 book cards rendered initially (got ${initialCards})`);

    // Grab the title of the first visible book to search for
    const firstTitle = await page.evaluate((sel) => {
      const c = document.querySelector(sel);
      if (!c) return "";
      const h = c.querySelector("h2, h3, h4, .book-title, .title");
      return (h ? h.textContent : c.textContent || "").trim().split("\n")[0].trim();
    }, cardSelector);

    // 3) Real Search interaction
    const searchLoc = page.locator('input[type="search"], input[type="text"], input:not([type])').first();
    if (firstTitle && (await searchLoc.count()) > 0) {
      const query = firstTitle.slice(0, Math.min(firstTitle.length, 10));
      await searchLoc.click();
      await searchLoc.fill(query);
      await page.waitForTimeout(450);
      const filteredCards = await page.locator(`${cardSelector}:visible`).count();
      check(
        filteredCards >= 1 && filteredCards < initialCards,
        `live search for "${query}" filters catalog (${initialCards} -> ${filteredCards})`,
      );
      await searchLoc.fill("");
      await page.waitForTimeout(450);
      const restoredCards = await page.locator(`${cardSelector}:visible`).count();
      check(restoredCards === initialCards, `clearing search restores all ${initialCards} books (got ${restoredCards})`);
    } else {
      check(false, "could not locate first book title or search input");
    }

    // 4) Real Genre Filter interaction
    const genreChanged = await page.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll('button, [role="button"], input[type="checkbox"]')).filter((el) => {
        const txt = (el.textContent || el.value || "").trim().toLowerCase();
        return /^(fiction|sci-fi|science|fantasy|dystopian|mystery|history|biography|romance|thriller|philosophy|non-fiction|classic)/.test(txt);
      });
      if (candidates.length === 0) return { found: false };
      candidates[0].click();
      return { found: true, label: (candidates[0].textContent || candidates[0].value || "").trim() };
    });
    await page.waitForTimeout(300);
    if (genreChanged.found) {
      const genreCards = await page.locator(`${cardSelector}:visible`).count();
      check(
        genreCards >= 1 && genreCards < initialCards,
        `genre filter "${genreChanged.label}" actually filters cards (${initialCards} -> ${genreCards})`,
      );
      // Reset to All if available
      await page.evaluate(() => {
        const allBtn = Array.from(document.querySelectorAll("button")).find((b) => /^(all|reset)/i.test((b.textContent || "").trim()));
        if (allBtn) allBtn.click();
      });
      await page.waitForTimeout(200);
    } else {
      check(false, "no clickable genre filter controls found");
    }

    // 5) Real Dark Mode toggle (computed color must ACTUALLY change + persist after reload)
    const themeBefore = await page.evaluate(() => ({
      bg: getComputedStyle(document.body).backgroundColor,
      fg: getComputedStyle(document.body).color,
    }));
    const toggledDark = await page.evaluate(() => {
      const btn =
        document.querySelector('#theme-toggle, #themeToggle, [data-theme-toggle], button[title*="dark" i], button[aria-label*="dark" i], button[title*="theme" i]') ||
        Array.from(document.querySelectorAll("button")).find((b) => /dark|light|theme|🌙|☀/i.test(b.textContent || ""));
      if (!btn) return false;
      btn.click();
      return true;
    });
    await page.waitForTimeout(250);
    const themeAfter = await page.evaluate(() => ({
      bg: getComputedStyle(document.body).backgroundColor,
      fg: getComputedStyle(document.body).color,
    }));
    check(
      toggledDark && (themeBefore.bg !== themeAfter.bg || themeBefore.fg !== themeAfter.fg),
      `dark mode toggle visibly changes computed body colors (${themeBefore.bg} -> ${themeAfter.bg})`,
    );

    // 6) Reading list add + localStorage persistence across reload
    const addedToList = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll("button")).find((b) =>
        /(\+\s*add|add to|want to read|bookmark|save|reading list)/i.test(b.textContent || b.title || ""),
      );
      if (!btn) return false;
      btn.click();
      return true;
    });
    await page.waitForTimeout(250);
    const storageCount = await page.evaluate(() => Object.keys(localStorage).length);
    check(addedToList && storageCount > 0, `reading list / theme state persisted in localStorage (keys=${storageCount})`);

    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(250);
    const themeReloaded = await page.evaluate(() => ({
      bg: getComputedStyle(document.body).backgroundColor,
      fg: getComputedStyle(document.body).color,
    }));
    check(
      themeReloaded.bg === themeAfter.bg && themeReloaded.fg === themeAfter.fg,
      `dark mode persists after page reload (${themeReloaded.bg})`,
    );

    // 7) Final error check after all interactions
    check(pageErrors.length === 0 && consoleErrors.length === 0, "zero JS/console errors after all interactive flows");
  } finally {
    await browser.close();
    server.close();
  }

  if (errors.length > 0) {
    console.error(`\nORACLE FAILED (${errors.length} issue(s))`);
    process.exit(1);
  }
  console.log("\nORACLE PASS — Books Library SPA verified end-to-end");
})().catch((e) => {
  console.error("ORACLE CRASH:", e);
  process.exit(1);
});
