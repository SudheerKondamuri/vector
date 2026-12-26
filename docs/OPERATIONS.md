# Running Vector

Setting it up, upgrading, backups and restores are in [DEPLOYMENT.md](DEPLOYMENT.md). This page is for a deployment that runs.

## Is everything working?

**Workspace → Administration** shows every part of the deployment to administrators: what does not work, what that means for people,
what to do, and the commands for it. The number on the tab counts what needs you. It reads the state each time you look, and every 30
seconds while the page is open. A part that you have not set up is listed as such and does not count.

| Part | Needs attention when |
|---|---|
| Settings | a setting is missing or wrong |
| Worker, Sandbox | it has not reported for two minutes, or runs another release than the website |
| Checks, Failed checks | a submission has waited for half an hour, or a check itself failed |
| Chain, Replaced blocks | the chain does not answer, or no longer has a block that Vector had read |
| Payments | an escrow was settled in a way that the records do not explain |
| Attestor | one that a reward in escrow depends on does not run, or has no ether for fees |
| Email | an email could not be sent, and none got through since |
| Files | the file storage cannot be written, or less than 2 GiB or 5 % of the disk is free |
| Accounts | 9,000 of at most 10,000 exist |
| Backup | the last one is older than a day |

**For a monitor:** `/api/ready` needs no account. It answers `200` when `checks.configuration`, `checks.database`, `checks.worker` and
`checks.storage` are all true, and `503` otherwise. Let an uptime service outside this server ask it every minute: Vector cannot send you
an email about a server that is down. `/api/health` only says that the website's process runs.

**When the database stops answering:** requests end with an error after at most 30 seconds, `/api/ready` answers within 5, and pages say
that Vector cannot answer. The website, the worker and the attestor go on by themselves when the database is back. Nobody has to restart
them.

An administrator is no party to tasks. The page names tasks by their ID and shows nothing of their content.

## An error with a reference

When something unexpected goes wrong, the message ends with a reference such as `1a2b3c4d`. What happened is in the log of that process,
as one line of JSON with the same reference:

```sh
docker compose logs --no-log-prefix | grep 1a2b3c4d
```

`error` says in which part, `code` what the database or the system reported, `text` the details. Addresses are shortened to their host,
because they can contain keys and passwords. While the same error repeats, it is written once a minute, and all answers name that line.
Problems that the worker or the attestor meet by themselves are written in the same way, without anybody asking.

## Files

`docker compose exec -T worker node scripts/files-check.mjs` compares every stored file with its recorded SHA-256 at any time. It
changes nothing, and exits with 1 if a file is missing or damaged.

## What is kept, and for how long

| What | How long |
|---|---|
| Agreements, their files, submissions, results, decisions, payments and accounts | as long as this Vector exists |
| An upload that was not finished, or that no task or submission uses | a day |
| A draft that its sponsor deleted | its text goes at once, its files after a day; an empty row with its ID stays for the record of actions |
| Sign-ins | 7 days, or until somebody signs out |
| Records of sent emails | 30 days |
| Accounts that never confirmed their address, when anybody can sign up | 2 days |
| Logs of the services in the shipped Compose files | the last 100 MB of each |
| Backups | as long as you keep them ([Backups](DEPLOYMENT.md#backups)) |

The database refuses to change or delete what an agreement, a result or a payment rests on, because people have to be able to check it
later. So Vector cannot delete a submission or an account that took part in something. Tell people before they upload personal data, and
ask them to leave it out where they can. Vector also cannot take back what a participant has already downloaded.

## Changing secrets

| Secret | How to change it | What ends with the old one |
|---|---|---|
| `SESSION_SECRET` | New value (`openssl rand -hex 32`) in `.env`, then `docker compose up -d` | Emails that wait to be sent cannot be read any more; people have to ask again. It does not end sessions. |
| SMTP password, RPC address, S3 keys | New value in `.env`, then `docker compose up -d` | Nothing |
| `POSTGRES_PASSWORD` | `docker compose exec db psql -U vector -d vector -c '\password'`, then the same value in `.env`, then `docker compose up -d` | Nothing |
| The attestor's key | [Below](#a-new-key-for-the-attestor) | Nothing. It has to keep working for the tasks that name it |
| The backup passphrase | A new file | Nothing. Keep the old one as long as you keep backups made with it |

**If the attestor's key may be stolen:** do not stop the attestor. It cancels announcements that it did not make, and reviewers can still
settle by their signature. `docker compose exec attestor node worker/attestor.ts --withdraw TASK_ID` takes its power away for one task.
[The settlement design](VECTOR_SETTLEMENT_DESIGN.md) says what a thief could do.

### A new key for the attestor

Agreements name the address of their attestor, so a new key serves only tasks that are committed from then on.

1. `docker compose run --rm --no-deps attestor --new-key /var/lib/vector/attestor/key-2` creates it and prints its address.
2. In `.env`, set `VECTOR_ATTESTOR_KEY=key-2`, put the address into `VECTOR_ATTESTOR_ADDRESS` and into `attestor` in
   `VECTOR_COMPETITIVE_SETTLEMENT_PROFILE`, and add `:docker-compose.old-attestor.yml` to `COMPOSE_FILE`.
3. `docker compose up -d` starts one attestor for each key. The hosted test chain gives the new one ether for fees by itself. On another
   network, send it a little.
4. **Workspace → Administration** lists the earlier attestor as long as a reward depends on it. After that, take the file out of
   `COMPOSE_FILE` again and run `docker compose up -d --remove-orphans`.

### Somebody else may be signed in

Each person can choose **Sign out all sessions** in their account menu. Setting a new password by email also ends their credentials.
To end every session on the server at once:

```sh
docker compose exec db psql -U vector -d vector -c 'DELETE FROM vector_account_sessions'
```

External credentials are revoked one by one under **Developers**, by the account that made them.

## Before you invite people

1. **Workspace → Administration** shows no problems. `docker compose run --rm worker node worker/competitive.ts --check-config` checks the
   settings without starting anything, and never prints their values.
2. Take one funded task from its draft to the payment yourself.
3. Make a backup, and restore it once on another machine ([Backups](DEPLOYMENT.md#backups)). Note how long it takes.
4. `VECTOR_TRUSTED_PROXY_HOPS` matches the proxies in front of the website: `1` behind the shipped Caddy, which replaces any
   `X-Forwarded-For` that a client sends. Use `0` if the website is reachable directly, because a client could then forge the header.

## Sign-in limits

Failed sign-ins and registrations are counted in PostgreSQL before any password is hashed. With a trusted proxy: 8 attempts per source
and account, 40 per account across all sources, and 60 per source across all accounts, each per 15 minutes. Without one, the limit per
account is 8 per 15 minutes. A backstop (300 sign-ins or 120 registrations per minute for the whole site) bounds the work of hashing, and
the website computes at most two passwords at a time, so a flood of sign-ins does not take its memory. No limit that a single source can
reach cheaply blocks everyone. One account can still be locked for 15 minutes on purpose (8 failures without a proxy, 40 from at least 5
sources behind one). Whoever is blocked gets `429` with `Retry-After`.
