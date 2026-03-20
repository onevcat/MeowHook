import { z } from "zod";
import type { CanonicalEvent } from "../types.js";

export const OpenClawHookRequestSchema = z.object({
  message: z.string().min(1),
  name: z.string().min(1),
  agentId: z.string().min(1),
  wakeMode: z.enum(["now", "next-heartbeat"]).default("now"),
  deliver: z.boolean().default(false),
  timeoutSeconds: z.number().int().positive().max(1800),
  context: z.object({
    traceId: z.string().min(1),
    reply: z.object({
      platform: z.string().min(1),
      targetRef: z.string().min(1)
    }),
    raw: z.object({
      headers: z.record(z.string()),
      payload: z.unknown()
    })
  })
});

export const OpenClawHookAcceptedSchema = z.object({
  ok: z.boolean().optional(),
  accepted: z.boolean().optional(),
  status: z.string().optional(),
  error: z.string().optional()
});

export function buildAgentInstruction(event: CanonicalEvent, agent: string): string {
  return [
    `You are ${agent}.`,
    "Task source: GitHub webhook",
    `TraceId: ${event.traceId}`,
    `User: @${event.actor.login}`,
    `Prompt: ${event.routing.userPrompt}`,
    "",
    "Execution contract:",
    "1) Understand the task from userPrompt and raw webhook context.",
    "2) Post the FINAL result to GitHub using your own gh auth identity.",
    "3) Use ONLY reply.targetRef as the writeback target.",
    "4) Include traceId in your final GitHub comment.",
    "5) If GitHub comment fails (auth/permission/API), return a structured error message including root cause and command output.",
    "6) Do not ask MeowHook to post comments on your behalf."
  ].join("\n");
}
