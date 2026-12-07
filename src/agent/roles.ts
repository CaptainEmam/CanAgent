/* ── Role Resolvers (Phase 3 + Phase 4.2 Dual-Role Planner/Reviewer) ─────
 * Pure endpoint & reasoning-level resolution for supporting roles
 * (advisor, explorer, planner, reviewer). Every resolver returns
 * FULLY-RESOLVED values (falling back cleanly to the main config), so call
 * sites never dig into raw config blocks inline. */
import type { Config, DualRoleConfig, RoleRef, RolesConfig } from "../config";

export interface RoleEndpoints {
  baseURL: string;
  apiKey: string;
  model: string;
  reasoningLevel?: "off" | "low" | "medium" | "high";
}

const complete = (r: RoleRef | undefined): boolean =>
  !!r && !!r.baseURL && !!r.apiKey && !!r.model;

const enabledFallbackRef = (cfg: Config): RoleRef => {
  const f = cfg.fallback;
  if (f && f.enabled === true && f.baseURL && f.apiKey && f.model) {
    return { baseURL: f.baseURL, apiKey: f.apiKey, model: f.model };
  }
  return {};
};

/** roles.advisor is its own opt-in gate: fully specified = usable, even
 *  without a `fallback` block. (The rescue gate = fallback-enabled OR
 *  advisor-complete — the product stays local-first.) */
export function advisorConfigured(cfg: Config): boolean {
  return complete(cfg.roles?.advisor);
}

/** True when rescue/advice may fire (legacy enabled fallback OR complete advisor). */
export function rescueGateOpen(cfg: Config): boolean {
  const f = cfg.fallback;
  const fallbackOn = !!f && f.enabled === true && !!f.baseURL && !!f.apiKey && !!f.model;
  return fallbackOn || advisorConfigured(cfg);
}

/** True when Dual-Role pre-execution architectural contract planning is armed. */
export function dualRolePlannerEnabled(cfg: Config): boolean {
  return cfg.dualRole?.enabled === true && cfg.dualRole.planContracts !== false;
}

/** True when Dual-Role fresh-context pre-delivery review is armed. */
export function dualRolePreDeliveryReviewEnabled(cfg: Config): boolean {
  return cfg.dualRole?.enabled === true && cfg.dualRole.preDeliveryReview !== false;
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
    ...(role.reasoningLevel ? { reasoningLevel: role.reasoningLevel } : {}),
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
    ...(role.reasoningLevel ? { reasoningLevel: role.reasoningLevel } : {}),
  };
}

function resolveDualHighLeverageRole(
  cfg: Config,
  explicit: RoleRef | undefined,
): RoleEndpoints {
  const role: RoleRef = explicit ?? {};
  const dualOn = cfg.dualRole?.enabled === true;
  const borrowFallback = dualOn && cfg.dualRole?.useFallbackEndpoint !== false;
  const adv: RoleRef = borrowFallback && advisorConfigured(cfg) ? (cfg.roles?.advisor ?? {}) : {};
  const fb: RoleRef = borrowFallback ? enabledFallbackRef(cfg) : {};
  const reasoningLevel =
    role.reasoningLevel ??
    (dualOn ? (cfg.dualRole?.reasoningLevel ?? "high") : undefined);
  return {
    baseURL: role.baseURL ?? adv.baseURL ?? fb.baseURL ?? cfg.baseURL,
    apiKey: role.apiKey ?? adv.apiKey ?? fb.apiKey ?? cfg.apiKey,
    model: role.model ?? adv.model ?? fb.model ?? cfg.model,
    ...(reasoningLevel ? { reasoningLevel } : {}),
  };
}

/** Planner endpoint: roles.planner > (dualRole fallback: roles.advisor > enabled fallback) > main. */
export function resolvePlanner(cfg: Config): RoleEndpoints {
  return resolveDualHighLeverageRole(cfg, cfg.roles?.planner);
}

/** Reviewer endpoint: roles.reviewer > (dualRole fallback: roles.advisor > enabled fallback) > main. */
export function resolveReviewer(cfg: Config): RoleEndpoints {
  return resolveDualHighLeverageRole(cfg, cfg.roles?.reviewer);
}

/** Derive a role-scoped Config copy from a resolved RoleEndpoints descriptor. */
export function buildRoleConfig(cfg: Config, ep: RoleEndpoints): Config {
  const level = ep.reasoningLevel;
  return {
    ...cfg,
    baseURL: ep.baseURL,
    apiKey: ep.apiKey,
    model: ep.model,
    ...(level
      ? {
          reasoning: { ...(cfg.reasoning ?? {}), level },
          ...(level !== "off" ? { reasoningEffort: level } : {}),
        }
      : {}),
  };
}

/** Type re-export convenience for seam call sites. */
export type { RolesConfig, DualRoleConfig };
