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
| 2.2 Isolation | in progress | nothing verified yet |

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
- Known limits: sandboxes still share the host kernel and the worker still holds the Docker socket (2.2); a broken setup is found only after funding (2.3).

## 2.1 open review findings (fix before 2.3 is closed)
- Fixed: the template for tests now also protects `package.json`; otherwise a delivery could change what `npm test` runs. Still to do: refuse or warn at
  commitment when a command goes through npm, yarn, pnpm or make and its manifest is not protected.
- Fixed: a delivery could write over or shadow files of a dependency archive. Additions inside anything the packages brought are refused, and count as the submission's failure.
- Fixed: output made to crash a sponsor's scorer left the result unresolved. `score@1` now needs an example output; a scorer that still accepts it means the submission is at fault.
- Still to do in 2.3: refuse a dependency archive that shares a folder with the repository (`originalTree` already reports it), because additions beside
  its packages could not be told from ordinary work. `protected` cannot name a path the repository does not have yet, such as a test runner's configuration file.

## 2.2 Isolation, in progress (2026-12-23)
- Decided: one small framed protocol (open, run a command, output, end) with two boundaries behind it: a QEMU/KVM virtual machine per check, and the current
  container where the host has no KVM. A separate sandbox service offers it on a local socket, without database access or secrets, so the worker no longer needs the
  Docker socket. In virtual-machine mode nothing needs it: images are converted to ext4 files beforehand by the operator.
- Found: Alpine's `linux-virt` kernel has virtio console, pci and mmio built in; `virtio_blk` and `ext4` (with jbd2, mbcache, crc16, crc32c) are modules for the initramfs.
  QEMU 10 comes from the same distribution. `/dev/kvm` is usable here without root.
- Written: `sandbox/guest/main.go`, the first process in the virtual machine. It compiles and passes `go vet`; it has never been booted.
- Next: build the initramfs and image converter (`Dockerfile.sandbox`; the ext4 needs empty `/work`, `/vector`, `/tmp`, `/proc`, `/dev`, `/sys`), boot it, then `lib/sandbox/`
  (protocol, docker, microvm, remote), `worker/sandbox.ts`, move `launcher.ts` and `sandbox.ts` onto it, compose, evidence wording, tests on both boundaries, measurements, DR-08.

## Working notes
- `pg` prints a deprecation warning from `loadIdentity` in `lib/pilot-server/identity-store.ts` (parallel queries on one client). Harmless until `pg` 9; fix in Phase 6.
- S3 tests: `eval "$(tests/support/s3-server.sh)"` first; they skip without it.
- Commits use the owner's identity with no attribution lines. Do not push without approval.
- The test database is the disposable `vector-test-pg` container on 127.0.0.1:55432. This machine has about 7.6 GiB of memory and little free disk: run heavy suites one at a time.
