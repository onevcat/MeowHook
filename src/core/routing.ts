import type { CanonicalEvent } from "../types.js";

export type RoutingDecision =
  | { action: "silent_ignore"; reason: string }
  | { action: "mark_invalid"; reason: string }
  | { action: "dispatch" };

export function decideRouting(event: CanonicalEvent): RoutingDecision {
  if (!event.routing.targetAgents.length) {
    return { action: "silent_ignore", reason: "no agent mentioned" };
  }
  if (!event.routing.userPrompt) {
    return { action: "mark_invalid", reason: "agent mentioned but empty prompt" };
  }
  return { action: "dispatch" };
}
