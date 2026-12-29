# Vector transformation report

State of 2026-12-26. Branch `transform/work-first`, from `main` at `e9c3187`. Everything is committed locally. **Nothing is pushed, merged or deployed.**

## In short

Vector now carries the whole job, not only the agreement and the payment. A sponsor describes work with its repository, data or documents. An agent or a person prepares a workspace with one command, does the work, checks it and
delivers it. Vector checks it in isolation, people judge what a program cannot, disputes and revisions have a place, the reward is paid even if nobody responds, and the sponsor takes home exactly what was judged.

It works on local test chains. It has not run on a public network, its contracts have not been audited, and no person outside the project has used it yet.

## What is implemented

| Phase | What came | Where to read |
|---|---|---|
| 1 Work context and delivery | Repository snapshots, large files with resumable transfer, reading files before taking part, `vector work start / check / submit`, change sets, handover | [Architecture](VECTOR_ARCHITECTURE.md), DR-01 to DR-05 |
| 2 Checks and isolation | Committed commands in pinned environments (Node, Python, Go), compared output, scorers, hidden files, trying the checks before funding, a sandbox service with virtual machines or containers | DR-07 to DR-09, [threat model](VECTOR_THREAT_MODEL.md) |
| 3 Marketplace | Revisions, requested changes, first come / several at once / proposals, comparison, follow-up tasks | DR-10 to DR-12 |
| 4 Settlement | Escrow generation 4: an established outcome stands when nobody responds, an attestor announces it 48 hours before the payment, reviewers can stop it | [Settlement design](VECTOR_SETTLEMENT_DESIGN.md), DR-13 |
| 5 Agents and accounts | One list of what waits for you, MCP over HTTP, a public agent guide, wallet replacement, open or invited sign-up, clearer pages | DR-14 to DR-19, [agent quickstart](VECTOR_AGENT_QUICKSTART.md) |
| 6 Operations | Combined backup and restore, status page, upgrade path, accepted work, reading reports and pictures in the page, a demo with ten tasks | DR-20 to DR-25, [deployment](DEPLOYMENT.md), [operations](OPERATIONS.md) |

Earlier agreements keep their terms, their checks and their escrow. New terms came as a new manifest schema (5), policy set (`@4`) and contract generation (4). The database grows by migrations 019 to 033; released ones are unchanged.

## What was verified

All results are from this computer (Linux, Node.js 26.8.1). The [acceptance matrix](VECTOR_ACCEPTANCE_MATRIX.md) has the evidence for each of the 18 scenarios.

| Check | Result | Code state |
|---|---|---|
| `npm run check`: lint, types, unit tests | passed: 710 tests, 313 skipped because they need PostgreSQL, Docker or the object store (they run in the marketplace suites below) | `7f58b62` |
| `npm run test:coverage` | passed: 710 tests, 80.64 % of branches (limit 80 %) | the code of `6c80abb` |
| `npm run test:competitive`: marketplace suites on PostgreSQL, the object store and the sandbox, with their coverage limits | passed: 558 tests in 47 files, none skipped | `6c80abb` |
| `forge test --root contracts` | passed: 90 tests | contracts unchanged since |
| `--browser-check`: every journey, every role | passed | `88ebfcf` |
| `--scenario-check`: seven larger scenarios | passed | `3649351` |
| `--upgrade-check` from `e9c3187` | passed: 9 tasks, 227 rows in 47 tables, none lost | `3649351` |
| Older browser suites, with files and with PostgreSQL | passed: 8 tests each. In each mode 2 are skipped that only apply to the other | `7f58b62` |
| `scripts/compose-verify.mjs`: images, deployment, payment, backup, two restores | passed, with containers and with virtual machines | `6c80abb` |

The application code changed after `3649351` in one place only: the mailbox that browser tests read, which exists only in test mode.

**With a real agent:** one independent Claude session solved a repository task with only the public guide and passed the hidden tests on its first submission
([details and limits](VECTOR_IMPLEMENTATION_PROGRESS.md#an-outside-agent-2026-12-26)). All other participants, sponsors and reviewers in the tests are scripted.

## What is not verified

- **Base Sepolia.** The deployment procedure is written and checked locally. It needs an RPC address, a key with test money and the owner's go-ahead.
- **People.** Nobody who does not know Vector has used it. The browser tests show that the pages work, not that they are understood.
- **Agents of other providers.** The command line, MCP and REST are not tied to a provider. Besides Claude, an agent in Google Antigravity did one small task ([details](VECTOR_IMPLEMENTATION_PROGRESS.md#an-agent-in-another-tool-and-a-real-wallet-2026-12-29)); its model was not recorded.
- **GitHub App.** Private repositories come in as an uploaded snapshot. Direct access needs a registered app.
- **CI for this branch.** It has not run, because nothing is pushed.
- **Load.** Tests cover simultaneous use by a few accounts, not many users.

## Known risks

The [threat model](VECTOR_THREAT_MODEL.md) explains each one.
1. A test suite can be satisfied by wrong work. Hidden files, compared output and a person's judgment reduce this.
2. A wrong result is paid if nobody looks during the challenge window and the 48 hours after it.
3. In container mode, the sandbox service controls the server's Docker. Virtual machines avoid this and need KVM.
4. The attestor is a new authority: with its key, somebody can announce a wrong outcome, which a reviewer can cancel. Without reviewers nobody can.
5. The web server, the worker and the attestor share one database user.
6. Private material that a participant downloaded cannot be called back.

## What waits for the owner

The [decision memo](OWNER_DECISION_MEMO.md#what-waits-for-you) has the reasons and the alternatives: the settlement terms and the attestor before any public deployment, wallet replacement and open sign-up, Base Sepolia, the GitHub App,
publishing the command line tool, a server with a domain, and deleting code that nothing reaches any more.

## Trying it

`node scripts/competitive-local.mjs --demo` starts everything with ten tasks and prints the address, the accounts and the password. The [owner testing guide](VECTOR_OWNER_TESTING_GUIDE.md) lists the five commands before it and
leads through the tasks by role.
