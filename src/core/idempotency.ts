const seen = new Set<string>();

export function isDuplicate(key: string): boolean {
  if (seen.has(key)) return true;
  seen.add(key);
  if (seen.size > 10_000) {
    const first = seen.values().next().value;
    if (first) seen.delete(first);
  }
  return false;
}

export function __resetIdempotencyForTests(): void {
  seen.clear();
}
