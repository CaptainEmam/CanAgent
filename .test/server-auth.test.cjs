/* F3 regression (production hardening 2026-11-11): the local API token gate.
 * The old gate applied the token to NON-GET /api/* only — any local process
 * could read /api/history (the full conversation), file trees, the live
 * terminal SSE, the browser screencast and telemetry replays with zero auth;
 * standalone `serve` had NO token at all.
 *
 * These are PURE unit tests against dist/server/auth.js — importing
 * server.js itself boots a real Agent and fires provider probes, which a
 * unit suite must never do. The live wiring is verified separately with a
 * real curl matrix against a booted server (documented in the fix report). */
const assert = (c, n) => console.log((c ? "PASS" : "FAIL") + "  " + n);

const { needsToken, presentedToken, tokenMatches } = require("../dist/server/auth.js");

const TOKEN = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2";

let fails = 0;
const check = (c, n) => { if (!c) fails++; assert(c, n); };

/* ── needsToken: every /api/* verb gated, liveness open, static UI open ── */
check(needsToken("/api/history", "GET") === true, "gate: GET /api/history REQUIRES the token (was the hole)");
check(needsToken("/api/state", "GET") === true, "gate: GET /api/state requires the token");
check(needsToken("/api/term/stream", "GET") === true, "gate: the terminal SSE requires the token");
check(needsToken("/api/browser/stream", "GET") === true, "gate: the browser screencast SSE requires the token");
check(needsToken("/api/telemetry/list", "GET") === true, "gate: telemetry replays require the token");
check(needsToken("/api/sessions", "GET") === true, "gate: session listing requires the token");
check(needsToken("/api/chat", "POST") === true, "gate: POST /api/chat requires the token (unchanged)");
check(needsToken("/api/term/input", "POST") === true, "gate: the PTY input POST requires the token");
check(needsToken("/api/health", "GET") === false, "gate: /api/health stays OPEN (data-free liveness)");
check(needsToken("/api/health", "POST") === false, "gate: /api/health open on any verb");
check(needsToken("/", "GET") === false, "gate: the static UI stays open (how the browser gets its cookie)");
check(needsToken("/app.js", "GET") === false, "gate: static assets stay open");
check(needsToken("/api/", "GET") === true, "gate: the /api/ prefix is the boundary");
check(needsToken("/apifake", "GET") === false, "gate: a non-API prefix is not gated as API");

/* ── presentedToken: header first, then the ca_token cookie ── */
check(presentedToken({ "x-canagent-token": TOKEN }) === TOKEN, "present: X-CanAgent-Token header is honored");
check(presentedToken({ "x-canagent-token": "  " }) === "", "present: a blank header falls through to the cookie");
check(presentedToken({ cookie: `ca_token=${TOKEN}` }) === TOKEN, "present: the ca_token cookie is honored");
check(presentedToken({ cookie: `other=1; ca_token=${TOKEN}; more=2` }) === TOKEN, "present: the cookie is found among others");
check(presentedToken({ cookie: `xca_token=${TOKEN}` }) === "", "present: a similarly-NAMED cookie is not the token (prefix confusion)");
check(presentedToken({}) === "", "present: no credential → empty");

/* ── tokenMatches: constant-time correctness (incl. the old != pitfalls) ── */
check(tokenMatches(TOKEN, TOKEN) === true, "match: equal tokens pass");
check(tokenMatches("", TOKEN) === false, "match: empty presented → denied (nothing compared)");
check(tokenMatches(TOKEN, "") === false, "match: empty expected → denied");
check(tokenMatches(TOKEN.slice(0, -1), TOKEN) === false, "match: one char short → denied (length check, no throw)");
check(tokenMatches(TOKEN + "x", TOKEN) === false, "match: one char long → denied");
check(tokenMatches("A" + TOKEN.slice(1), TOKEN) === false, "match: single-char difference → denied");

/* ── decision matrix: the exact requests a local attacker would try ── */
const gate = (method, path, headers) =>
  needsToken(path, method) && !tokenMatches(presentedToken(headers), TOKEN) ? 403 : 200;
check(gate("GET", "/api/history", {}) === 403, "matrix: tokenless GET /api/history → 403");
check(gate("GET", "/api/history", { cookie: `ca_token=${TOKEN}` }) === 200, "matrix: cookie-carrying UI GET → 200");
check(gate("GET", "/api/history", { "x-canagent-token": TOKEN }) === 200, "matrix: header-carrying curl GET → 200");
check(gate("POST", "/api/term/new", {}) === 403, "matrix: tokenless POST → 403 (unchanged)");
check(gate("GET", "/api/health", {}) === 200, "matrix: tokenless liveness → 200");

console.log(fails === 0 ? "\nserver-auth: ALL PASS" : `\nserver-auth: ${fails} FAILING`);
process.exitCode = fails === 0 ? 0 : 1;
