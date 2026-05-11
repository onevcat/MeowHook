export function formatLogError(error: unknown): {
  error: unknown;
  errorString: string;
  err?: Error;
} {
  return {
    error,
    errorString: String(error),
    ...(error instanceof Error ? { err: error } : {}),
  };
}
