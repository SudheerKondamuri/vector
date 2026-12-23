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
| 1.2 Repository context | server and CLI done; browser in 1.4 | `work-context.test.ts`: 15 passed; importer also run against two real GitHub repositories |
| 1.3 Workspace and delivery | done | `work-delivery.test.ts`: 7 passed, using the real CLI against the API on PostgreSQL |
| 1.4 Reading and handover | next | |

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

## Working notes
- S3 tests: `eval "$(tests/support/s3-server.sh)"` first; they skip without it.
- Commits use the owner's identity with no attribution lines. Do not push without approval.
- The test database is the disposable `vector-test-pg` container on 127.0.0.1:55432. This machine has about 7.6 GiB of memory and little free disk: run heavy suites one at a time.
