export function sanitizePublicInline(input: string): string {
  return input.replace(/\/(?:Users|home|workspace)\/[^\s`'"\])]+/g, "[local path]");
}
