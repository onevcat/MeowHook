export interface ParsedArgueCommand {
  task: string;
  action?: string;
  threshold?: number;
}

export function parseMentions(text: string): string[] {
  const m = text.match(/@[a-zA-Z0-9_-]+/g) ?? [];
  return [...new Set(m.map((x) => x.slice(1).toLowerCase()))];
}

export function stripMentions(text: string, mentionedAgents: string[]): string {
  let out = text;
  for (const agent of mentionedAgents) {
    out = out.replace(new RegExp(`@${escapeRegExp(agent)}\\b`, "ig"), "");
  }
  return out;
}

export function buildPrompt(text: string, mentionedAgents: string[]): string {
  return stripMentions(text, mentionedAgents).replace(/\s+/g, " ").trim();
}

export function parseArgueCommand(textWithoutMentions: string): ParsedArgueCommand | null {
  const commandMatch = /^\s*\/argue(?=\s|$)/i.exec(textWithoutMentions);
  if (!commandMatch || commandMatch.index < 0) {
    return null;
  }

  const afterCommand = textWithoutMentions.slice(commandMatch.index + commandMatch[0].length).trim();
  if (!afterCommand) {
    return { task: "" };
  }

  const lines = afterCommand.split(/\r?\n/);
  let current: "task" | "action" = "task";
  const buckets: Record<"task" | "action", string[]> = { task: [], action: [] };
  let threshold: number | undefined;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    const fieldMatch = /^(task|action|threshold)\s*:\s*(.*)$/i.exec(line);
    if (fieldMatch) {
      const field = fieldMatch[1].toLowerCase();
      const value = fieldMatch[2]?.trim() ?? "";
      if (field === "threshold") {
        const parsed = Number(value);
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
          threshold = parsed;
        }
      } else {
        current = field as "task" | "action";
        if (value) {
          buckets[current].push(value);
        }
      }
      continue;
    }

    buckets[current].push(line);
  }

  const task = buckets.task.join("\n").trim();
  const action = buckets.action.join("\n").trim();

  return {
    task,
    ...(action ? { action } : {}),
    ...(typeof threshold === "number" ? { threshold } : {})
  };
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
