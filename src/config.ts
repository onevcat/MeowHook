import { z } from "zod";
import { readSecretValue } from "./core/secrets.js";

const EnvSchema = z.object({
  PORT: z.coerce.number().default(4310),
  HOST: z.string().default("127.0.0.1"),

  GITHUB_WEBHOOK_SECRET: z.string().optional(),
  GITHUB_WEBHOOK_SECRET_FILE: z.string().optional(),

  LINEAR_WEBHOOK_SECRET: z.string().optional(),
  LINEAR_WEBHOOK_SECRET_FILE: z.string().optional(),
  LINEAR_API_TOKEN: z.string().optional(),
  LINEAR_API_TOKEN_FILE: z.string().optional(),

  // Optional PAT fallback. Prefer GitHub App auth.
  GITHUB_TOKEN: z.string().optional(),
  GITHUB_APP_ID: z.coerce.number().int().positive().optional(),
  GITHUB_INSTALLATION_ID: z.coerce.number().int().positive().optional(),
  GITHUB_PRIVATE_KEY: z.string().optional(),
  GITHUB_PRIVATE_KEY_PATH: z.string().optional(),

  ALLOWED_GITHUB_USERS: z.string().default("onevcat"),
  ALLOWED_LINEAR_USERS: z.string().default("onevcat"),
  DENY_MODE: z.enum(["silent", "reaction"]).default("silent"),

  REACTIONS_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v === "true"),

  TARGET_AGENT_LOGINS: z.string().default("onevtail,onevclaw,onevpaw"),
  DEFAULT_DISPATCH: z.enum(["parallel", "sequential"]).default("parallel"),

  GITHUB_MENTION_POLLING_ENABLED: z.string().default("false").transform((v) => v === "true"),
  GITHUB_MENTION_POLL_INTERVAL_SECONDS: z.coerce.number().int().positive().default(30),
  GITHUB_MENTION_TOKEN_DIR: z.string().default("~/.openclaw/secrets/meowhook"),
  GITHUB_MENTION_STATE_DIR: z.string().default("~/.openclaw/data/meowhook/poll-state"),
  GITHUB_MENTION_CURSOR_LOOKBACK_SECONDS: z.coerce.number().int().nonnegative().default(120),
  GITHUB_MENTION_MATCH_WINDOW_SECONDS: z.coerce.number().int().positive().default(600),
  GITHUB_MENTION_ACCOUNTS: z.string().default("onevtail,onevpaw,onevclaw"),

  CI_AUTOFIX_ENABLED: z.string().default("true").transform((v) => v === "true"),
  CI_AUTOFIX_REPO_ALLOWLIST: z.string().default(""),
  CI_AUTOFIX_BRANCH_ALLOW_REGEX: z.string().optional(),
  CI_AUTOFIX_MAX_ROUNDS: z.coerce.number().int().positive().max(5).default(3),
  REPO_ACCESS_SCRIPT: z.string().optional(),

  OPENCLAW_HOOK_TIMEOUT_SECONDS: z.coerce.number().int().positive().max(3600).default(3600),
  OPENCLAW_AGENT_EXECUTION_TARGETS: z.string().default(""),
  OPENCLAW_AGENT_SESSION_KEYS: z.string().default(""),
  OPENCLAW_CLI_PATH: z.string().default("openclaw"),

  AGENT_CALLBACK_URL: z.string().url().default("http://127.0.0.1:4310/callbacks/agent-status"),
  AGENT_CALLBACK_TOKEN: z.string().min(1),

  // Ops dashboard is intentionally unavailable until a password is configured.
  OPS_DASHBOARD_PASSWORD: z.string().min(12).optional(),
  OPS_STATE_DIR: z.string().default("~/.openclaw/data/meowhook"),

  BARK_URL: z.string().url().optional(),
  ALERT_EMAIL_WEBHOOK_URL: z.string().url().optional()
});

export type AppConfig = ReturnType<typeof loadConfig>;

export function loadConfig() {
  const env = EnvSchema.parse(process.env);

  const githubWebhookSecret = readSecretValue(env.GITHUB_WEBHOOK_SECRET, env.GITHUB_WEBHOOK_SECRET_FILE);
  if (!githubWebhookSecret) {
    throw new Error("Missing GitHub webhook secret. Set GITHUB_WEBHOOK_SECRET or GITHUB_WEBHOOK_SECRET_FILE.");
  }

  const linearWebhookSecret = readSecretValue(env.LINEAR_WEBHOOK_SECRET, env.LINEAR_WEBHOOK_SECRET_FILE);
  const linearApiToken = readSecretValue(env.LINEAR_API_TOKEN, env.LINEAR_API_TOKEN_FILE);

  const githubPrivateKey = normalizePrivateKey(
    readSecretValue(env.GITHUB_PRIVATE_KEY, env.GITHUB_PRIVATE_KEY_PATH)
  );

  return {
    port: env.PORT,
    host: env.HOST,

    githubWebhookSecret,
    linearWebhookSecret,
    linearApiToken,
    githubToken: env.GITHUB_TOKEN,

    githubAppId: env.GITHUB_APP_ID,
    githubInstallationId: env.GITHUB_INSTALLATION_ID,
    githubPrivateKey,

    allowedGithubUsers: splitCsv(env.ALLOWED_GITHUB_USERS),
    allowedLinearUsers: splitCsv(env.ALLOWED_LINEAR_USERS),
    denyMode: env.DENY_MODE,
    reactionsEnabled: env.REACTIONS_ENABLED,

    targetAgentLogins: splitCsv(env.TARGET_AGENT_LOGINS),
    defaultDispatch: env.DEFAULT_DISPATCH,

    githubMentionPollingEnabled: env.GITHUB_MENTION_POLLING_ENABLED,
    githubMentionPollIntervalSeconds: env.GITHUB_MENTION_POLL_INTERVAL_SECONDS,
    githubMentionTokenDir: env.GITHUB_MENTION_TOKEN_DIR,
    githubMentionStateDir: env.GITHUB_MENTION_STATE_DIR,
    githubMentionCursorLookbackSeconds: env.GITHUB_MENTION_CURSOR_LOOKBACK_SECONDS,
    githubMentionMatchWindowSeconds: env.GITHUB_MENTION_MATCH_WINDOW_SECONDS,
    githubMentionAccounts: splitCsv(env.GITHUB_MENTION_ACCOUNTS),

    ciAutofixEnabled: env.CI_AUTOFIX_ENABLED,
    ciAutofixRepoAllowlist: splitCsv(env.CI_AUTOFIX_REPO_ALLOWLIST),
    ciAutofixBranchAllowRegex: parseRegex(env.CI_AUTOFIX_BRANCH_ALLOW_REGEX),
    ciAutofixMaxRounds: env.CI_AUTOFIX_MAX_ROUNDS,
    repoAccessScript: env.REPO_ACCESS_SCRIPT,

    openclawHookTimeoutSeconds: env.OPENCLAW_HOOK_TIMEOUT_SECONDS,
    openclawAgentExecutionTargets: parseKeyValueCsv(env.OPENCLAW_AGENT_EXECUTION_TARGETS),
    openclawAgentSessionKeys: parseKeyValueCsv(env.OPENCLAW_AGENT_SESSION_KEYS),
    openclawCliPath: env.OPENCLAW_CLI_PATH,

    agentCallbackUrl: env.AGENT_CALLBACK_URL,
    agentCallbackToken: env.AGENT_CALLBACK_TOKEN,

    opsDashboardPassword: env.OPS_DASHBOARD_PASSWORD,
    opsStateDir: env.OPS_STATE_DIR,

    barkUrl: env.BARK_URL,
    alertEmailWebhookUrl: env.ALERT_EMAIL_WEBHOOK_URL
  } as const;
}

function splitCsv(input: string): string[] {
  return input
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

function normalizePrivateKey(value?: string): string | undefined {
  if (!value) return undefined;
  // Support env escaped newlines
  return value.includes("\\n") ? value.replace(/\\n/g, "\n") : value;
}

function parseRegex(value?: string): RegExp | undefined {
  if (!value) return undefined;
  return new RegExp(value);
}

function parseKeyValueCsv(input: string): Record<string, string> {
  const entries = splitCsv(input)
    .map((item) => {
      const equalsIndex = item.indexOf("=");
      if (equalsIndex <= 0 || equalsIndex === item.length - 1) return null;
      const key = item.slice(0, equalsIndex).trim();
      const value = item.slice(equalsIndex + 1).trim();
      if (!key || !value) return null;
      return [key, value] as const;
    })
    .filter((entry): entry is readonly [string, string] => Boolean(entry));

  return Object.fromEntries(entries);
}
