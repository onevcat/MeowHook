export function parseMentions(text: string): string[] {
  const m = text.match(/@[a-zA-Z0-9_-]+/g) ?? [];
  return [...new Set(m.map((x) => x.slice(1).toLowerCase()))];
}

export function buildPrompt(text: string, mentionedAgents: string[]): string {
  let out = text;
  for (const agent of mentionedAgents) {
    out = out.replace(new RegExp(`@${escapeRegExp(agent)}\\b`, "ig"), "");
  }
  return out.replace(/\s+/g, " ").trim();
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
