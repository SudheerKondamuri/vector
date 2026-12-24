# Vector implementation progress

Resume here. Branch `transform/work-first`, from `main` at `e9c3187`. Newest entries first within each milestone.

## Baseline (2026-12-23)
The suites were last run on this exact commit during release stabilization, not repeated for the audit: 697 unit and database tests, 281 marketplace
tests with the coverage gate, 62 contract tests, both browser modes, the local stack and Compose checks all passed; CI run #33 passed.
Details: `ENGINEERING_PHASES_PROGRESS.md`.

## Milestones
| Milestone | State | Evidence |
|---|---|---|
| 0 Audit and plan | done | this commit |
| 1.1 Storage | done | `competitive-storage.test.ts`: 15 passed on PostgreSQL with the directory driver and a real S3-compatible server (Garage 1.0.1) |
| 1.2 Repository context | done | `work-context.test.ts`: 16 passed; importer also run against two real GitHub repositories |
| 1.3 Workspace and delivery | done | `work-delivery.test.ts`: 8 passed, using the real CLI against the API on PostgreSQL |
| 1.4 Reading and handover | done | `competitive-work.mjs` on the full local stack, `work-browser.test.ts`: 4 passed, screens inspected at 1440, 820 and 390 px |
| 2.1 Repository checks | done | `repository-checks.test.ts`: 16 passed in the real sandbox (Node, Python, Go); `work-delivery.test.ts`: 9 passed; browser journey on the full stack |
| 2.2 Isolation | done | sandbox and check suites: 33 passed with containers and 33 with virtual machines; `sandbox-service.test.ts`: 17 passed |
| 2.3 Pre-funding checks | done | `setup-check.test.ts`: 5 passed; `work-delivery.test.ts`: 10 passed; both browser journeys on the full stack |
| 3.1 Revisions | done | `competitive-revisions.test.ts`: 7 passed; `work-delivery.test.ts`: 10 passed; both browser journeys on the full stack |
| 3.2 Participation | done | `competitive-participation.test.ts`: 9 passed; `work-delivery.test.ts`: 11 passed; three browser journeys on the full stack |
| 3.3 Comparison and follow-up | done | `work-delivery.test.ts`: 12 passed; four browser journeys on the full stack |

## 1.1 Storage (2026-12-23)
- `lib/storage`: directory and S3 drivers, uploads that resume by offset in 8 MiB parts, limits (512 MiB per file, 5 GiB per account by default), a sweep run by the worker.
- Tested: resume, tampering, simultaneous writers, a dead writer, ownership, limits, cleanup, faults, and the published AWS signing example.
- Not covered by backup yet (VG-19). Render has no shared disk between web and worker, so it needs an S3-compatible service.

## 1.2 and 1.3 Work context and delivery (2026-12-23)
- Manifest schema 5 seals `work` (access, runtime, setup, tests) and `materials` (repository snapshot, large files).
- `vector work start / status / check / submit`, `vector repo pack`, `vector material add`. Accepting the agreement is always explicit. Downloads and uploads resume, also in a later run. Nothing from a task is executed.
- Repository work is a change set (`lib/work/changes.ts`): it applies to the task's exact tree or not at all, and names the resulting tree. New deliverable formats `change-set` and `file`, judged by people until Phase 2 adds repository checks.
- Security review findings fixed: agent credentials no longer carry sponsor or reviewer access to materials; a revoked reviewer loses it; a GitHub commit is marked `onDefaultBranch: false` unless GitHub confirms it.
- Found by testing: GitHub's archives apply `.gitattributes`, so they can differ from the commit. The importer checks every file against its Git object ID, and `--pr` reads the commit with Git.

## 1.4 Reading and handover (2026-12-23)
- The task page starts with the work: what to do, the files (browsable before reserving), setup and tests, what to deliver, how it is checked, how payment works. The agreement record comes last, behind a disclosure.
- The composer has five steps. Materials come from a public GitHub repository, a folder, or an archive made by `vector repo pack`.
- Participants can deliver in the browser: it compares the edited folder with the original locally and sends only the differences.
- The sponsor opens a task on the delivered work: changed files with a diff, comparison between two submissions, the complete repository or only the changes as a download.
- `vector work apply` puts a delivery into the sponsor's repository as one commit on a new branch, offline, only if it fits the original and gives the judged result. It never merges, checks out or runs anything.
- Found by running it: a browser cannot see executable flags, so a folder upload differs from the sponsor's own commit. `work apply` now accepts that one difference, still requires every byte to match, and keeps the repository's flags.
- Demonstration (`tests/support/competitive-work.mjs`, scripted participants with real solutions): an 11-file project with a defect across two modules, one delivery through the browser and one through the CLI, comparison, download, apply, merge, and the project's tests passing in the sponsor's repository.
- The coverage gate now also runs the `work-*` suites and measures `lib/work` and `lib/storage`. Its limits are unchanged.
- Phase 1 gate (Node v26.8.1): `npm run test:competitive` with PostgreSQL, S3 (Garage) and the sandbox image 324 passed, limits met; `forge test` 62 passed; `npm run test:coverage` passed; `npm run test:e2e` 8 passed and 2 skipped in each storage mode (each skips the other mode's test); `competitive-local.mjs --browser-check` all stages passed; `npm run cli:pack` passed. The Compose check has not been repeated since the object store was added.
- Known limits: people judge repository changes until 2.1; one submission per participant until 3.1; the payment section still shows the current policy's own wording.

## 2.1 Repository checks (2026-12-23)
- Three methods run committed commands on delivered repositories: tests, compared output, and a sponsor's scorer (DR-07). Evaluator 1.4.0; 1.3.0 agreements keep their meaning.
- Environments are offered by the operator (`VECTOR_CHECK_ENVIRONMENTS`) and sealed by digest. Limits: 2 GiB memory, 2 CPUs, 512 processes, no network, 10 to 1,800 seconds.
- The composer has form fields for these methods and two new templates. The task page shows what runs and what must not change. The sponsor sees the output of failing checks.
- `vector work check --run` runs the same checks locally. Evidence can be replayed with the two archives it was computed from.
- The worker's heartbeat, deadlines and chain reconciliation no longer wait for a running check.
- Bugs found and fixed on the way: `vector work start` crashed on every task without written selection rules (all first-valid and best-measured tasks); removing a criterion in the composer gave its settings to the next one; added test files were refused at commitment.
- Security review finding, reproduced and fixed: a submission could make its own failure look like a platform failure (ending the sandbox, or putting a
  folder where a committed test or package file belongs), leaving the result unresolved. Six such attacks are now a test.
- Demonstration: `node scripts/competitive-local.mjs --work-check` (both work journeys only). A plausible but wrong fix is refused by a hidden test and a compared output, a right one is accepted. Participants are scripted.
- Gate (Node v26.8.1): `npm run check` 760 passed; `npm run test:competitive` 341 passed, limits met; `npm run build`; `competitive-local.mjs --browser-check` with the sandbox passed.
  Contracts did not change in this step and their tests were not repeated.

## 2.2 Isolation (2026-12-24)
- One small framed protocol (open, run a command, output, end) with two boundaries behind it (`lib/sandbox`, DR-08): a QEMU/KVM virtual machine per check, and a
  container where the host has no KVM. A separate sandbox service offers it on a local socket. It has no database access and no secrets, and the worker no longer
  reaches Docker or KVM. In virtual-machine mode nothing needs the Docker socket: the operator converts images to ext4 files beforehand.
- Measured on this machine, container then virtual machine: ready in 0.63 to 0.70 s and 0.91 to 0.97 s; starting a command 114 to 127 ms and 15 to 20 ms;
  removal 490 to 630 ms and 1 ms; a CPU loop 26.9 s and 27.2 s; 25 MiB of output 0.18 to 0.21 s and 0.27 to 0.28 s; a Go check 25 s and 28 s.
- Limits: a virtual machine protects the host. It does not hide evaluation files from code that runs beside them. QEMU and KVM remain trusted.

## 2.3 Trying the checks before commitment (2026-12-24)
- Before a sponsor can commit a task whose checks run commands, the worker runs those checks on the original repository, in the same sandbox and with the same code as
  for submissions, and runs a scorer on its example (DR-09). Any change to the checks, files or images makes the result stale.
- Refused: checks that cannot run, a missing program, packages that share a folder with the repository, a scorer that rejects its own example, and a first-valid task
  whose checks already pass. Weaker problems, such as an unprotected `package.json` behind `npm test`, are shown as notices.
- The result is sealed in the manifest and participants see it: "The original repository fails this."
- This closes the three review findings left from 2.1.
- Security review findings, reproduced and fixed: a sponsor who removed all criteria while a check was given up could block the setup checks of everybody; and asking
  again freed a place while the old sandbox was still running. An outdated check now keeps its place until its sandbox has been ended.
- Known limits: the check cannot show that a right solution would pass, because sponsors do not supply one. A sponsor can commit only in the browser.

## 3.1 Revisions (2026-12-24)
- A participant can replace their submission as often as the agreement allows, until the deadline (DR-10). Every submission keeps its files, evidence and time.
  Only the latest counts. The database enforces the number, the deadline and the order.
- The sponsor can ask one participant for changes. The participant sees the request in the workspace list, on the task, in `vector work status` and over MCP.
- Works in the browser, the API, `vector work submit --revise` and the MCP `submit` tool (`replaces`).
- New policy set `vector-mvp-provisional@4`. Not released: the settlement policy of Phase 4 will be part of it.
- Tests: `competitive-revisions.test.ts` 7 passed (places in the queue, simultaneous requests, who may read or decide, earlier agreements);
  `work-delivery.test.ts` 10 passed (a failed repository fix is replaced through the CLI and passes); `competitive-local.mjs --work-check` passed, with the
  change request and the second submission made in the browser. Participants are scripted.
- Security review finding fixed on the way: a setup check that never ran could count as finished. Commitment now needs a result for every check.

## 3.2 Participation (2026-12-24)
- A sponsor chooses who does the work: several at once, whoever comes first, or one person chosen from private proposals (DR-11). A participant can extend their time as far as
  the agreement allows. The place becomes free when they stop or their work fails, and the next person can take it.
- Works in the browser, the API, the CLI (`work propose`, `work extend`) and MCP (`propose`, `withdraw_proposal`, `extend`). The composer asks "Who does the work?" first and
  hides what no longer applies. Lengths are typed in minutes, hours or days.
- Tests: `competitive-participation.test.ts` 9 passed (simultaneous claims, extensions up to the total, lapsed and failed work, private proposals, limits, credentials);
  `work-delivery.test.ts` 11 passed (a task from the proposal to the delivery through the CLI); `competitive-local.mjs --work-check` passed with a third browser journey: two proposals,
  one chosen, one declined with a reason, more time, and a report submitted. Screens inspected at 1440 and 390 px. Participants are scripted.
- Compose in virtual-machine mode (`compose-verify.mjs --microvm`) passed on 2026-12-24, which completes 2.2.
- Known limit: accepted work of a single participant is still paid only after the submission deadline and the review periods (Phase 4).

## 3.3 Comparison and follow-up tasks (2026-12-24)
- The sponsor decides each requirement on the same page as the work, and sees all submissions against all requirements in one table: result, what was delivered, when.
  Participants are numbered by their first submission. Every decision so far is listed in plain words.
- After payment the sponsor can start a new task from the accepted work with one button (DR-12). The new agreement seals which materials are exactly that work.
- Tests: `work-delivery.test.ts` (refused before payment and for others, digests, an exchanged file, the sealed link, what participants see) and a fourth browser journey in
  `competitive-local.mjs --work-check`: two submissions judged and compared, one chosen, confirmed by a reviewer, paid on the chain, continued in a new funded task, and prepared by
  another participant with the CLI. Participants are scripted. Screens inspected at 1440, 820 and 390 px.
- Three findings of the automated security review on 3.2 were real and are fixed, each with a test that failed before: two people could hold a one-person task after both had failed;
  a later judgment by the sponsor could give the task back to failed work; and the time to replace failed work could pass while it was still being checked.
- The time limit of unit tests is 30 seconds now. Two tests that pass alone ran into the old limit of 5 seconds when all suites ran together.

## 4 Settlement (2026-12-24)
- New agreements use escrow generation 4 and the settlement part of `vector-mvp-provisional@4` (DR-13, `VECTOR_SETTLEMENT_DESIGN.md`). An outcome that the rules decide stands without anybody
  acting: the attestor signs it, it is announced on chain, and after 48 hours anyone can send the payment. A reviewer can still settle at once. Funded agreements keep their terms.
- Where automatic checks decide, a sponsor can go without reviewers. Where one person at a time works on a task, the sponsor can pay accepted work at once, together with the attestor.
- The attestor (`worker/attestor.ts`) is a new trusted key. It can announce outcomes, and every announcement can be cancelled for 48 hours. What a thief of that key could do is in the design record.
- The Payment tab says where the reward is, what happens next and when, and offers the one transaction that is due. The CLI (`settlement next`) and MCP give the same answer from the server.
- Found by using the screens, and fixed: no payment button worked, because the page asked for a task ID that the server never sent; the page did not show the reward; and the composer
  called a draft complete that the server then refused. Two checks now guard against a repeat: `tests/types/api-contract.ts` compares every field the pages rely on with what the server
  returns, and the composer and the server share one table of limits.

## Working notes
- `pg` prints a deprecation warning from `loadIdentity` in `lib/pilot-server/identity-store.ts` (parallel queries on one client). Harmless until `pg` 9; fix in Phase 6.
- S3 tests: `eval "$(tests/support/s3-server.sh)"` first; they skip without it.
- Commits use the owner's identity with no attribution lines. Do not push without approval.
- Test services: `. ~/.cache/vector-dev/env.sh` and `. ~/.cache/vector-dev/s3.sh` set the variables; the containers are `vector-test-pg` (127.0.0.1:55432), `vector-test-s3` and
  `vector-test-sandbox` (rebuilt by `tests/support/sandbox-service.sh`). Set `VECTOR_SANDBOX_TEST_SOCKET=$VECTOR_SANDBOX_TEST_DIR/run/sandbox.sock` to run the check suites in virtual machines.
- This machine has about 7.6 GiB of memory and little free disk: run heavy suites one at a time.
