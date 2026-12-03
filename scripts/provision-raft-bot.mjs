import { open, readFile, unlink } from "node:fs/promises";

const [installation, secretFile, keyFile] = process.argv.slice(2);
if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(installation ?? "") || !secretFile || !keyFile) {
  throw new Error("Usage: node scripts/provision-raft-bot.mjs INSTALLATION_UUID CLIENT_SECRET_FILE NEW_BOT_KEY_FILE");
}

const secret = (await readFile(secretFile, "utf8")).trim();
if (!secret) throw new Error("Empty client secret file");
const output = await open(keyFile, "wx", 0o600);
let issued = false;
try {
  const response = await fetch(`https://api.raft.build/api/oauth/installations/${installation}/bot-token`, {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: "Basic " + Buffer.from("meowhook:" + secret).toString("base64"),
      "content-type": "application/json"
    },
    body: JSON.stringify({ rotate: false }),
    signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) throw new Error(`Raft bot-token request failed (HTTP ${response.status})`);
  issued = true;
  const { apiKey } = await response.json();
  if (typeof apiKey !== "string" || !apiKey.startsWith("sk_agent_")) throw new Error("Unexpected bot-token response");
  await output.writeFile(apiKey + "\n");
  await output.sync();
  console.log("Bot key saved in the specified private file.");
} finally {
  await output.close();
  if (!issued) await unlink(keyFile);
}
