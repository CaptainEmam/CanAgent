/* ROADMAP 2.4 — cloud rescue for dead rounds (opt-in, advice-mode).
 * When the LOCAL loop reaches a known dead state (empty rounds after nudges,
 * unparsable protocol bounces), a user-configured cloud model receives a
 * COMPACT payload — task text, task state, the symptom, the last two error
 * lines — and returns ONE directive that gets injected as a note. The local
 * agent keeps executing; the cloud model never runs tools and never sees the
 * full conversation. Any failure → null → the honest give-up proceeds. */
"use strict";

import { OpenAIProvider } from "../providers/openai";
import type { Config } from "../config";
import { rescueGateOpen, resolveAdvisor } from "./roles";

export interface FallbackConfig {
  enabled?: boolean;
  baseURL?: string;
  apiKey?: string;
  model?: string;
}

export interface RescuePayload {
  task: string;
  taskState: string;
  symptom: string;
  recentErrors: string[];
}

const TASK_CAP = 1500;
const STATE_CAP = 600;
const ERROR_CAP = 300;
const ADVICE_CAP = 800;

/** Off unless EVERY field is present and enabled is explicitly true — the
 *  product is local-first; the cloud is an explicit opt-in. Phase 3: a
 *  fully-specified roles.advisor is an equivalent opt-in gate (see
 *  roles.rescueGateOpen — fallback-enabled-complete OR advisor-complete). */
export function rescueEnabled(cfg: Config): boolean {
  return rescueGateOpen(cfg);
}

/** Pure: the compact prompt sent to the cloud model. Everything capped. */
export function buildRescuePrompt(p: RescuePayload): string {
  const errors = p.recentErrors.slice(0, 2).map((e, i) => `- recent failure ${i + 1}: ${e.slice(0, ERROR_CAP)}`).join("\n");
  return [
    "A local coding agent is STUCK in a loop and will give up unless you provide one directive.",
    "",
    `TASK: ${p.task.slice(0, TASK_CAP)}`,
    `CURRENT TASK STATE: ${p.taskState.slice(0, STATE_CAP) || "(none recorded)"}`,
    `SYMPTOM: ${p.symptom}`,
    errors ? `RECENT FAILURES:\n${errors}` : "RECENT FAILURES: (none captured)",
    "",
    "Reply with ONE concrete directive (max 80 words) telling the local agent EXACTLY what to do next to escape this loop.",
    "Do NOT perform the task yourself. No code dumps, no explanations of the past — only the next actionable step.",
    "If the loop looks unfixable, reply exactly: GIVE-UP: <one-line reason>.",
  ].join("\n");
}

/** Pure: clean the cloud reply into an injectable note. */
export function parseRescueAdvice(text: string): string {
  let t = String(text ?? "").trim();
  t = t.replace(/^```[a-z]*\s*/i, "").replace(/```\s*$/, "").trim();
  return t.slice(0, ADVICE_CAP);
}

export interface Rescuer {
  rescue(payload: RescuePayload, signal?: AbortSignal): Promise<string | null>;
}

/** One-shot cloud caller. A rescue must NEVER crash the turn: every failure
 *  mode (network, bad key, timeout, empty reply) returns null. The provider
 *  sits on a swappable property (tests script it); live calls construct a
 *  fresh provider per rescue so config edits apply immediately. */
export function createRescuer(cfg: Config): Rescuer & { provider?: OpenAIProvider | null } {
  const api = {
    provider: null as OpenAIProvider | null,
    async rescue(payload: RescuePayload, signal?: AbortSignal): Promise<string | null> {
      try {
        // Phase 3: roles.advisor wins field-by-field over the legacy fallback
        // block (resolveAdvisor falls through to main config when both absent)
        const ep = resolveAdvisor(cfg);
        const cloudCfg: Config = {
          ...cfg,
          baseURL: ep.baseURL,
          apiKey: ep.apiKey,
          model: ep.model,
          // a rescue is one short call — never inherit the 5-minute local timeout
          requestTimeoutMs: 45_000,
          retryAttempts: 1,
        };
        const provider = api.provider ?? new OpenAIProvider(cloudCfg);
        const choice = await provider.chat([{ role: "user", content: buildRescuePrompt(payload) }], signal);
        const advice = parseRescueAdvice(choice?.content ?? "");
        return advice || null;
      } catch {
        return null;
      }
    },
  };
  return api;
}
