/* F3 (production hardening 2026-11-11): the local API token gate.
 *
 * The old gate applied the token to NON-GET /api/* only — every GET endpoint
 * (conversation history, file trees, live terminal SSE, browser screencast,
 * telemetry replays) was readable by ANY local process with zero auth, even
 * in the shipped Electron mode. The standalone `serve` mode had REQUIRE
 * conditional on the Electron-provided env var — no env, no token at all —
 * leaving the full destructive API (term/new PTY, workspace redirect,
 * settings = apiKey retargeting) open to any local process.
 *
 * Now: the token ALWAYS exists (Electron-provided via CANAGENT_SERVER_TOKEN,
 * or generated at boot and printed once — the CANAGENT_API_TOKEN line) and is
 * required on EVERY /api/* request except /api/health (data-free liveness).
 * The bundled UI authenticates transparently: the ca_token cookie is set on
 * the index.html response and rides every same-origin fetch/EventSource;
 * non-browser clients pass the X-CanAgent-Token header.
 *
 * Pure module (node:crypto only) so the gate is unit-testable WITHOUT
 * importing server.ts — importing that boots a real Agent and fires provider
 * probes, which a unit suite must never do. */

import crypto from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

/** The presented credential: X-CanAgent-Token header first, then the
 *  ca_token cookie (the shape the UI is handed on index.html). */
export function presentedToken(headers: IncomingHttpHeaders): string {
  const hdr = String(headers["x-canagent-token"] ?? "").trim();
  if (hdr) return hdr;
  const cookieHeader = String(headers.cookie ?? "");
  const m = /(?:^|;\s*)ca_token=([^;\s]+)/.exec(cookieHeader);
  return m ? m[1] : "";
}

/** True when this path+method must present the token: every /api/* route
 *  EXCEPT the data-free liveness probe. Non-API paths (the static UI) stay
 *  open — but the ca_token cookie is set ONLY when the request already
 *  presents a valid token (F3 fix: an unauthenticated GET / must not hand
 *  the credential to any local process; the UI bootstraps it from the
 *  Electron-provided #token= fragment). */
export function needsToken(pathname: string, method: string | undefined): boolean {
  void method; // every verb gated alike — GETs were the hole
  return pathname.startsWith("/api/") && pathname !== "/api/health";
}

/** Constant-time comparison (token strings; unequal/empty → false). */
export function tokenMatches(presented: string, expected: string): boolean {
  const a = Buffer.from(String(presented ?? ""), "utf8");
  const b = Buffer.from(String(expected ?? ""), "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
