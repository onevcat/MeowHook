import type { AppConfig } from "../config.js";

export async function notifyEscalation(config: AppConfig, title: string, body: string): Promise<void> {
  const calls: Promise<unknown>[] = [];

  if (config.barkUrl) {
    calls.push(fetch(config.barkUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, body, level: "timeSensitive" })
    }));
  }

  if (config.alertEmailWebhookUrl) {
    calls.push(fetch(config.alertEmailWebhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subject: title, text: body })
    }));
  }

  await Promise.allSettled(calls);
}
