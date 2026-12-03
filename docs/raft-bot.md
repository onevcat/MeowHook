# MeowHook Raft App Bot

The pilot routes single-agent mentions in issue comments, PR conversations, and PR review comments.
Review requests link to the original line and results are verified in the PR conversation. GitHub signature verification, actor allowlisting, and
mention routing happen before queueing. Multi-agent jobs,
CI autofix, Argue, Linear, and repositories without a mapping use OpenClaw.

## Server-wide delivery

With `RAFT_INBOX=#your-channel` and a bot key configured, every supported event
uses Raft, including future repositories. Explicit repository mappings override
the default for comment jobs. The channel audience must be authorized to see
the incoming GitHub and Linear data. Add each participating agent and the bot.
The existing webhook signature checks, actor authorization, CI eligibility,
and polling filters still apply. Check `dispatchBackend` on `/healthz`:
`raft` means full routing, `mixed` means repository pilot, `openclaw` means legacy.

Multi-mention comment jobs have one signed-in sender receipt per agent and one
terminal reaction after all the receipts. CI and Linear use the existing job
lifecycle. Argue uses a Raft thread for its structured round, report and action
results. These three workflows keep their active orchestration in memory as
before; drain them before a restart. Raft does not expose remote run cancellation
through the App Bot. Contact a running agent in its thread to stop work.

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

To route new work back to OpenClaw, unset `RAFT_INBOX`, set RAFT_REPO_CHANNELS to an empty object
and restart with the same bot key and state directory. Keep the worker configured
to finish existing jobs and recognize redeliveries. An active Raft agent's run
cannot be cancelled through the OpenClaw dashboard. Removing the bot key stops
the worker. Retain the database when changing versions.

[App registration](https://docs.raft.build/developers/raft-apps/build.md) ·
[App Bot identity and installation grant](https://docs.raft.build/developers/raft-apps/bot/)
