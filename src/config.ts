import { z } from "zod";

const EnvSchema = z.object({
  PORT: z.coerce.number().default(4310),
  HOST: z.string().default("127.0.0.1"),

  GITHUB_WEBHOOK_SECRET: z.string().min(1),
  GITHUB_TOKEN: z.string().min(1).optional(),

  ALLOWED_GITHUB_USERS: z.string().default("onevcat"),
  DENY_MODE: z.enum(["silent", "reaction"]).default("silent"),

  REACTIONS_ENABLED: z
    .string()
    .default("false")
    .transform((v) => v === "true"),

  TARGET_AGENT_LOGINS: z.string().default("onevtail,onevclaw,onevpaw"),
  DEFAULT_DISPATCH: z.enum(["parallel", "sequential"]).default("parallel"),

  OPENCLAW_HOOK_URL: z.string().url(),
  OPENCLAW_HOOK_TOKEN: z.string().min(1),

  BARK_URL: z.string().url().optional(),
  ALERT_EMAIL_WEBHOOK_URL: z.string().url().optional()
});

export type AppConfig = ReturnType<typeof loadConfig>;

export function loadConfig() {
  const env = EnvSchema.parse(process.env);

  return {
    port: env.PORT,
    host: env.HOST,

    githubWebhookSecret: env.GITHUB_WEBHOOK_SECRET,
    githubToken: env.GITHUB_TOKEN,

    allowedGithubUsers: splitCsv(env.ALLOWED_GITHUB_USERS),
    denyMode: env.DENY_MODE,
    reactionsEnabled: env.REACTIONS_ENABLED,

    targetAgentLogins: splitCsv(env.TARGET_AGENT_LOGINS),
    defaultDispatch: env.DEFAULT_DISPATCH,

    openclawHookUrl: env.OPENCLAW_HOOK_URL,
    openclawHookToken: env.OPENCLAW_HOOK_TOKEN,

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
