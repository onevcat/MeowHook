import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const avatarPaths = {
  onevclaw: ["workspace", "assets", "avatars", "onevclaw-avatar-v2-round-256.png"],
  onevtail: ["workspace-onevtail", "assets", "avatars", "onevtail-avatar-round-256.png"],
  onevpaw: ["workspace-onevpaw", "assets", "avatars", "onevpaw-avatar-round-256.png"]
} as const;

export type OpsAvatarId = keyof typeof avatarPaths;

export function isOpsAvatarId(value: string): value is OpsAvatarId {
  return value in avatarPaths;
}

export async function readOpsAvatar(id: OpsAvatarId): Promise<Buffer> {
  return readFile(join(homedir(), ".openclaw", ...avatarPaths[id]));
}
