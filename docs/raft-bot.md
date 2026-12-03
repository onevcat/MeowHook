# MeowHook Raft App Bot

The pilot routes single-agent mentions in issue comments and in the conversation
tab of pull requests. GitHub signature verification, actor allowlisting, and
mention routing happen before queueing. Review-line comments, multi-agent jobs,
CI autofix, Argue, Linear, and repositories without a mapping use OpenClaw.

## Provision the posting identity

1. Approve the server-local MeowHook registration card. The public client ID is
   `meowhook`. Store the one-time client secret outside the checkout in a private
   file. This posting-only app has no user sign-in or redirect.
2. In the app editor enable **Post as the app**. In the installation's Overview,
   an owner/admin grants **Posts as MeowHook**. Record the installation UUID.
   Add the bot and the participating agents to a channel whose membership may
   see the repository. The bot posts as itself. Each agent uses its own GitHub
   account and existing authorizations.
3. Mint the bot key once. Use a private directory; the script creates a new
   mode-0600 file and never requests key rotation.

```sh
node scripts/provision-raft-bot.mjs "$INSTALLATION_ID" "$CLIENT_SECRET_FILE" "$NEW_BOT_KEY_FILE"
```

4. Set the following service environment variables. The key file holds just the
   bot key. Map each opted-in repository to its channel.

```dotenv
RAFT_BOT_KEY_FILE=/private/path/to/meowhook-bot.key
RAFT_REPO_CHANNELS='{"example/test-repo":"#hook-test"}'
```

Start one MeowHook service per state directory. For an isolated live test use
port 4311, a separate OPS_STATE_DIR and launchd env file, polling off, and a
test repository. Confirm one authorized mention produces one thread assignment.
Post a result comment as the assigned GitHub agent with a final Markdown blockquote
(`> 🧵 MH-<job key>`) separated from the body by a blank line and return its numeric ID in the same Raft thread. Check the
reaction on GitHub. Repeat the source delivery and restart the worker while a
second job is pending. Run offline checks with `npm run check` and `npm test`.

## Delivery and recovery

The worker keeps jobs, delivery keys, issue-to-thread mappings and read cursors
in `raft.sqlite` under OPS_STATE_DIR. GitHub webhook and poll deliveries for one
source comment have the same key. The queue stores a snapshot of the normalized
request without raw headers or payload. A named agent receives the snapshot and
source link. A success receipt must come from that agent in the assigned thread.
MeowHook verifies the cited result comment's author, issue and job marker on
GitHub before closing the job. A failure receipt or expiration marks it failed.
Do not include credentials in comments, assignments, or receipts.

To route new work back to OpenClaw, set RAFT_REPO_CHANNELS to an empty object
and restart with the same bot key and state directory. Keep the worker configured
to finish existing jobs and recognize redeliveries. An active Raft agent's run
cannot be cancelled through the OpenClaw dashboard. Removing the bot key stops
the worker. Retain the database when changing versions.

[App registration](https://docs.raft.build/developers/raft-apps/build.md) ·
[App Bot identity and installation grant](https://docs.raft.build/developers/raft-apps/bot/)
