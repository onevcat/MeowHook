type PollAccountStatus = {
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastErrorAt?: string;
  lastError?: string;
  lastDispatchAt?: string;
  lastCursorAt?: string;
};

const state: {
  githubMentionPollingEnabled: boolean;
  startedAt?: string;
  accounts: Record<string, PollAccountStatus>;
} = {
  githubMentionPollingEnabled: false,
  accounts: {}
};

export function markPollingStarted(enabled: boolean, accounts: string[]): void {
  state.githubMentionPollingEnabled = enabled;
  state.startedAt = new Date().toISOString();
  for (const account of accounts) {
    if (!state.accounts[account]) state.accounts[account] = {};
  }
}

export function markPollAttempt(account: string): void {
  ensure(account).lastAttemptAt = new Date().toISOString();
}

export function markPollSuccess(account: string): void {
  const s = ensure(account);
  s.lastSuccessAt = new Date().toISOString();
  s.lastError = undefined;
}

export function markPollError(account: string, error: unknown): void {
  const s = ensure(account);
  s.lastErrorAt = new Date().toISOString();
  s.lastError = error instanceof Error ? error.message : String(error);
}

export function markPollDispatch(account: string): void {
  ensure(account).lastDispatchAt = new Date().toISOString();
}

export function markPollCursor(account: string, cursorAt: string): void {
  ensure(account).lastCursorAt = cursorAt;
}

export function getPollingStatus() {
  return {
    githubMentionPollingEnabled: state.githubMentionPollingEnabled,
    startedAt: state.startedAt,
    accounts: state.accounts
  };
}

function ensure(account: string): PollAccountStatus {
  if (!state.accounts[account]) state.accounts[account] = {};
  return state.accounts[account];
}
