/* Shared SSE event contract between src/server/server.ts and ui/app.js.
 * Single source of truth for `/api/chat` stream event types so the server
 * never emits undocumented event kinds that trigger `unhandled SSE event type`
 * noise in the renderer. Enforced by .test/batch4-architecture-and-budget.test.cjs. */
"use strict";

export const CHAT_SSE_EVENT_TYPES = [
  "start",
  "round",
  "thinking",
  "text",
  "final",
  "tool-start",
  "tool-status",
  "tool-done",
  "tool-error",
  "approval",
  "plan",
  "warn",
  "steer",
  "reflection-triggered",
  "usage",
  "wf",
  "done",
  "fatal",
  "error",
] as const;

export type ChatSseEventType = (typeof CHAT_SSE_EVENT_TYPES)[number];

export interface ChatSseBaseEvent {
  type: ChatSseEventType;
  [key: string]: unknown;
}
