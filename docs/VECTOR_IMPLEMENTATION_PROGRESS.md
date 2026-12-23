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
| 1.2 Repository context | next | |

## 1.1 Storage (2026-12-23)
- `lib/storage`: directory and S3 drivers, uploads that resume by offset in 8 MiB parts, limits (512 MiB per file, 5 GiB per account by default), a sweep run by the worker.
- Tested: resume, tampering, simultaneous writers, a dead writer, ownership, limits, cleanup, faults, and the published AWS signing example.
- Not covered by backup yet (VG-19). Render has no shared disk between web and worker, so it needs an S3-compatible service.

## Working notes
- S3 tests: `eval "$(tests/support/s3-server.sh)"` first; they skip without it.
- Commits use the owner's identity with no attribution lines. Do not push without approval.
- The test database is the disposable `vector-test-pg` container on 127.0.0.1:55432. This machine has about 7.6 GiB of memory and little free disk: run heavy suites one at a time.
