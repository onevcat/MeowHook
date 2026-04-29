export function sanitizePublicInline(input: string): string {
  return input.replace(/\/Users\/[^\s`'"\])]+/g, "[local path]");
}
