/* ── Phase 3 (refactor plan, session RCA 10/11): ROLE RESOLVERS ──────────
 * Pure endpoint resolution for the two SUPPORTING roles. The main coding
 * loop is never routed — only the seams that already talk to a second
 * endpoint. Resolution order (advisor): roles.advisor ?? fallback ?? main.
 * Every resolver returns FULLY-RESOLVED values (falling back to the main
 * config), so call sites never branch on presence.
 * Ownership: role resolution lives HERE — a new supporting role gets a
 * resolver in this file plus its seam, never inline config digging. */
import type { Config, RoleRef, RolesConfig } from "../config";

export interface RoleEndpoints {
  baseURL: string;
  apiKey: string;
  model: string;
}

const complete = (r: RoleRef | undefined): boolean =>
  !!r && !!r.baseURL && !!r.apiKey && !!r.model;

/** roles.advisor is its own opt-in gate: fully specified = usable, even
 *  without a `fallback` block. (The rescue gate = fallback-enabled OR
 *  advisor-complete — the product stays local-first.) */
export function advisorConfigured(cfg: Config): boolean {
  return complete(cfg.roles?.advisor);
}

/** VERBATIM gate semantics from rescue.rescueEnabled, extended: the rescue
 * /advice path fires when EITHER the legacy fallback block is enabled and
 *  complete OR the advisor role is fully specified. */
export function rescueGateOpen(cfg: Config): boolean {
  const f = cfg.fallback;
  const fallbackOn = !!f && f.enabled === true && !!f.baseURL && !!f.apiKey && !!f.model;
  return fallbackOn || advisorConfigured(cfg);
}

/** Advisor endpoint: roles.advisor wins field-by-field over the legacy
 *  fallback block, which wins over the main config. */
export function resolveAdvisor(cfg: Config): RoleEndpoints {
  const role: RoleRef = cfg.roles?.advisor ?? {};
  const fb: RoleRef = cfg.fallback ?? {};
  return {
    baseURL: role.baseURL ?? fb.baseURL ?? cfg.baseURL,
    apiKey: role.apiKey ?? fb.apiKey ?? cfg.apiKey,
    model: role.model ?? fb.model ?? cfg.model,
  };
}

/** Explorer endpoint: roles.explorer wins field-by-field over the main
 *  config. No fallback involvement — the subagent never borrowed it. */
export function resolveExplorer(cfg: Config): RoleEndpoints {
  const role: RoleRef = cfg.roles?.explorer ?? {};
  return {
    baseURL: role.baseURL ?? cfg.baseURL,
    apiKey: role.apiKey ?? cfg.apiKey,
    model: role.model ?? cfg.model,
  };
}

/** Type re-export convenience for seam call sites. */
export type { RolesConfig };
