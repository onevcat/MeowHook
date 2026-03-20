import crypto from "node:crypto";

const endpoint = process.env.SMOKE_ENDPOINT ?? "http://127.0.0.1:4310/webhooks/github";
const secret = process.env.GITHUB_WEBHOOK_SECRET;

if (!secret) {
  console.error("Missing GITHUB_WEBHOOK_SECRET");
  process.exit(1);
}

const payload = {
  action: "created",
  sender: { login: "onevcat", id: 1, type: "User" },
  repository: { full_name: "onevcat/MeowHook", owner: { login: "onevcat" }, name: "MeowHook" },
  issue: { number: 1 },
  comment: { id: 123456789, body: "@onevtail @onevclaw 帮我检查这个改动有没有明显风险" }
};

const body = JSON.stringify(payload);
const sig = `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;
const deliveryId = `smoke-${Date.now()}`;

const response = await fetch(endpoint, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-github-event": "issue_comment",
    "x-github-delivery": deliveryId,
    "x-hub-signature-256": sig
  },
  body
});

const text = await response.text();
console.log(JSON.stringify({ status: response.status, body: text }, null, 2));

if (!response.ok) process.exit(1);
