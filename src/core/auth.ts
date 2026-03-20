import type { AuthDecision } from "../types.js";

export function checkWhitelist(login: string, allowedUsers: string[]): AuthDecision {
  const normalized = login.toLowerCase();
  if (allowedUsers.map((x) => x.toLowerCase()).includes(normalized)) {
    return { allowed: true };
  }
  return { allowed: false, reason: "not_in_whitelist" };
}
