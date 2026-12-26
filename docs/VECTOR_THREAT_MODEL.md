# Vector threat model

What Vector protects, from whom, how, and what it does not protect. Written 2026-12-25 for this branch, by its author. Nobody outside the
project has reviewed it. Passing tests show that the named attacks fail. They do not show that no other attack exists.

Money has its own analysis: [VECTOR_SETTLEMENT_DESIGN.md](VECTOR_SETTLEMENT_DESIGN.md), with fifteen questions and answers. This document names the parts that touch it.

## What is protected

1. **The reward** leaves the escrow once, to somebody the agreement allows.
2. **The agreement** never changes after it is committed: terms, files, checks, reviewers, payout addresses.
3. **Results and evidence** say what happened, and stay as they were written.
4. **Private files**: materials for participants only, hidden test data, submissions, reviews.
5. **Accounts**: passwords, sessions, agent credentials, linked wallets.
6. **Other people's computers**: a participant's from a sponsor's files, a sponsor's from a participant's work.
7. **The server**, its keys and its database.

## Who is trusted, and with what

| Who | Can | Cannot |
|---|---|---|
| The operator of a deployment | Read everything stored there, private files included. Change or delete records. Stop the service. | Change a funded agreement on the chain, or take a reward without a key named in it. |
| The attestor's key (optional, held by the operator) | Announce an outcome. It can be executed after 48 hours. | Pay at once by itself, or overrule a reviewer who settles in time. |
| A reviewer named in the agreement | Settle in their turn, also wrongly. | Settle outside their turn, or replace what a check found by an opinion. |
| The sponsor | Judge what the agreement leaves to them. | Change terms, withdraw a funded reward early, or decide after their time. |
| A participant | Submit their own work. | Authorize any payment. |
| Docker Hub, the npm registry, GitHub (imports), the chain and its token | Deliver what Vector asks for. | Deliver other packages than the locked ones, or another commit than the named one, without being noticed. |

A deployment without an attestor and with two reviewers per task needs no trust in the operator for payments. It still needs it for results and for private files.

## Boundaries

```
browser, agent ──► Caddy ──► web ──────► PostgreSQL ◄────── attestor (own process, own key)
                              │              ▲                  │
                              ▼              │                  ▼
                        object store ◄──── worker ──► chain ◄───┘
                                             │ local socket
                                             ▼
                                      sandbox service (no network, no database, no secrets)
                                             │
                                             ▼
                                   one virtual machine or container per check
```

Submitted code runs only at the bottom. The worker reads exit codes, output and times from outside and decides there what they mean.

## Threats

"Tested in" names files in `tests/unit` (without `.test.ts`), journeys in `tests/support`, or contract tests.

| Threat | What stands against it | Tested in | What remains |
|---|---|---|---|
| **A submission reports success falsely** | `program-output@1` and `score@1` keep the answer or the scorer outside the submission's sandbox. `node-test@1` accepts only results that its own reporter signed with a key per run. For repository tests, committed test files replace what was delivered in their place, and touching a protected path fails. | `verification-sandbox`, `repository-checks` | **Repository tests can be deceived.** Delivered code runs in the test program and can end it early with success. Vector says so when a sponsor chooses such a check, and again before committing if nothing else decides who is paid. |
| **Reading hidden checks** | Hidden files are never served to participants. The agreement holds a salted commitment, so guesses cannot be confirmed. Participants get counts, not output. A sandbox has no way out for what it reads. | `competitive-commitments`, `verification-commitment`, `verification-sandbox` | Tests run beside the code they test, so that code can read them during the run. Many attempts reveal a little through pass and fail: limit revisions and participation. Expected output and scorers do not have this problem. |
| **Manipulating the harness** | No process of ours runs in the submission's sandbox. The process that keeps the sandbox open belongs to another user. Damage counts as the submission's failure. The evaluator's own files are measured, and the measured bytes are the ones that run. | `repository-checks`, `sandbox-service`, `evaluator-integrity` | See the first row. |
| **Using up resources** | Committed limits for time, memory, processes and output per check. Limits for uploads, storage per account, archive size and file count. Budgets per account, address and minute for requests. At most 100 drafts and tasks without a deposit per account; tasks without a deposit come last in the list of open tasks and have a share of their own when the worker reads the chain, so many of them delay nobody else. Two passwords are checked at a time. A request whose body stops arriving is ended after 20 seconds. | `repository-checks`, `competitive-storage`, `competitive-browse`, `competitive-http`, `competitive-agreements`, `competitive-marketplace`, `auth-throttle` | One server can still be overloaded from many addresses. That needs protection in front of it. |
| **Instructions to agents hidden in tasks** (prompt injection) | Every place where an agent reads other people's text through MCP, the guide or a workspace says that it is a description of work and not an instruction. An agent credential can take part and submit. It cannot sign, pay, change the account or act as sponsor or reviewer. | `mcp-adapter`, `competitive-http` | **Vector cannot make a model ignore such text.** Whoever runs an agent decides what it can reach on their computer. |
| **Harmful sponsor files** | `vector work start` writes files and runs none of them: no hooks, scripts or package installation. Unsafe paths and links are refused. Checks run locally only with `--run`, in a sandbox. The browser shows files as text. | `work-context`, `work-delivery`, journeys `competitive-work` and `competitive-acceptance` | Opening the folder in an editor, or running its scripts, is the participant's decision. Vector does not scan for malware. |
| **Tampered dependencies** | The lock file names a checksum for every package. CI looks for known vulnerabilities in shipped packages. The chain tools and the images in which checks run are pinned by digest. A deployment serves its own command line tool, which has no dependencies. | `lockfile`, CI job `dependencies` | The base images of the services (Node, Alpine, Go, PostgreSQL, Caddy) follow a version tag, so a rebuild brings their updates, and whatever else is in them. A package that turns bad before anybody reports it is not noticed. |
| **Leaked secrets** | Only hashes of passwords, sessions, tokens and credentials are stored. Emails that wait to be sent are encrypted. Logs shorten addresses and hold no request bodies. The sandbox service and submitted code get no secret. Only the attestor reads its key. | `report`, `competitive-identity`, `verification-sandbox`, `scripts/compose-verify.mjs` | Whoever reads `.env` on the server has the database password and the secret for waiting emails. Backups are encrypted with a passphrase that the operator keeps. |
| **Requests that the server is talked into** (SSRF) | The server follows no address that a user enters. GitHub imports go to two fixed hosts without redirects, with checked names, a size limit and every file compared with Git's own identifiers. Chain and storage addresses come from the operator. | `work-context` | None known. |
| **Reading other people's data** | One rule decides who belongs to an agreement, on the server, for the pages, the API, the command line and MCP. Others get "not found", so an ID confirms nothing. Visitors never see names. Uploads belong to an account. A revoked credential or an ended session stops working with the next request. | `competitive-browse`, `competitive-http`, `work-context`, `competitive-storage`, journey `competitive-acceptance` | The operator sees everything. |
| **Scripts in other people's text** (stored XSS) | The interface inserts text only as text. Files are sent as downloads that a browser may not run. Pages may load only from their own server and send only to it. Frames are forbidden. A formatted report is built from its parsed parts and never from HTML in it. | `competitive-http`, `reader`, the browser journeys | Next.js needs scripts inside the page, so the policy allows those. It limits what a placed script could reach, not that it runs. |
| **Work that blocks its reader** | Reports, tables and JSON are formatted in a thread of their own that is stopped after two seconds, with limits for length and depth. Then the page shows the plain text. Pictures and links in a report load nothing by themselves, and a link shows its address. PNG, JPEG and WebP files are shown only if their first bytes state at most 50 million pixels. SVG and GIF are not shown as pictures. | `reader`, `pictures`, journey `competitive-acceptance` | A downloaded file is opened by another program, with that program's weaknesses. |
| **Going around permissions** | Every request is checked on the server, whatever the interface shows. Changes by people need a request from Vector's own pages. Sponsors and reviewers cannot take part in their own task. An administrator has no access to tasks beyond their own. | `competitive-http`, `competitive-appointments`, `competitive-marketplace`, `competitive-operations` | One person can have several accounts. See "Several accounts" below. |
| **Replayed requests and signatures** | A settlement signature names the contract, chain, generation, agreement, outcome, recipient and kind of payment. The contract pays once. Wallet challenges work once, and for at most 15 minutes. A repeated submission or reservation answers with the first one. | `VectorCompetitionEscrowV4.t.sol`, `competitive-wallet`, `competitive-submissions` | None known. |
| **A taken-over worker** | It has no key that moves money, does not start sandboxes itself, and cannot reach Docker. The attestor computes each outcome from the recorded evidence again before it signs. Evidence can be replayed by anybody who has the materials. | `sandbox-service`, `competitive-standing`, `scripts/compose-verify.mjs` | **It can record false results**, because it writes the evidence. The attestor would sign what they lead to. A reviewer or a replay notices. Nothing stops it by itself. |
| **Doubled or outdated work in the queue** | A worker holds each check for a limited time under a number of its own. A result counts only with the current number, and is recorded once. The same holds for reading the chain. | `competitive-verification`, `competitive-reconcile` | None known. |

## Several accounts

A rule per account does not stop a person with several accounts. They can take more places in a competition, or look like independent participants.
Against that: sign-up by invitation unless the operator opens it, a confirmed email address, one wallet per account, and limits per address.
A sponsor who needs certainty offers the task to one participant, first come or chosen from proposals.

The records that a task shows about its sponsor, and a proposal about its author, count real payments. Somebody with two accounts can make such payments to themselves. No rule depends on these records ([DR-22](VECTOR_DECISION_RECORDS.md)).

A sponsor and a reviewer can also be the same person or friends. Vector prevents only the same account. Participants see both reviewers before they take part.

## What to know before relying on Vector

In order of weight:

1. **Repository tests alone should not decide about money you care about.** Add a program-output or score check, or a person's judgment.
2. **A false result leads to a wrong payment if nobody looks.** The challenge window and the 48 hours are the time to look. Without reviewers nobody can stop it.
3. **In container mode, the sandbox service can control the server's Docker**, which is as good as root. An escape from a container means the server. Use virtual machines where the server allows it (`docker-compose.microvm.yml`).
4. **Web, worker and attestor use one database user.** Whoever takes over one of them can write what the others read.
5. **Losing the attestor's key** ends automatic payments for every agreement that names it. Reviewers can still settle, and otherwise the sponsor can take the reward back after the wait.
6. **The contracts have not been audited** and have run only on local chains.

## What the operator has to do

- Keep `.env`, the attestor's key and the backup passphrase away from everybody else, and a copy of the passphrase away from the server.
- Install updates of the server, then rebuild the images.
- Look at **Workspace → Administration**, or let `GET /api/ready` and the logs raise an alarm. A stopped worker or attestor means that nobody is checked or paid.
- Rehearse a restore ([DEPLOYMENT.md](DEPLOYMENT.md#backups)).
- If a key or password may be known to others, follow [OPERATIONS.md](OPERATIONS.md).

## Checking again

```sh
npm run check                                              # rules without a database
npm run test:competitive                                   # permissions, evidence, queue, sandbox attacks (needs PostgreSQL and Docker)
PATH="$HOME/.foundry/bin:$PATH" forge test --root contracts
PATH="$HOME/.foundry/bin:$PATH" node scripts/competitive-local.mjs --browser-check
node scripts/compose-verify.mjs                            # what each service can reach, and a restore (--microvm for virtual machines)
npm audit --omit=dev
```

The attacks on the sandbox run in containers and in virtual machines. `scripts/compose-verify.mjs` checks on a running deployment that the services have the separation shown above.
