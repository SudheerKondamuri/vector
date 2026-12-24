# Vector acceptance matrix

Result is `not run`, `partial`, `passed` or `blocked`. A pass needs a command and its outcome in `VECTOR_IMPLEMENTATION_PROGRESS.md`.
Results from before the transformation do not count, because the workflows changed.

| # | Scenario | Needs | Result |
|---|---|---|---|
| 1 | Multi-file repository: pinned baseline, regression tests, external agent, handover | 1.x, 2.1 | partial: everything except a real agent |
| 2 | Private repository: cross-account checks, credential revocation | 1.2 | partial: automated tests of access and revocation |
| 3 | Large dataset: interrupted, resumed, verified transfer | 1.1 | partial: automated tests with a 9 MiB file |
| 4 | Research report: supporting files, safe preview, hybrid evaluation | 1.4, 2.1 | not run |
| 5 | Benchmark: several participants, ranking, hidden evaluation, reproducibility | 2.1, 2.2 | not run |
| 6 | Judged task: comparison, feedback, dispute | 3.1, 3.3 | passed locally with scripted participants: requirements judged and submissions compared in the browser (`competitive-work.mjs`), feedback (row 7), challenge and ruling (`competitive-phase2.mjs`, on the earlier policy set) |
| 7 | Failed then successful revision, original evidence kept | 3.1 | passed locally with scripted participants: browser journey, `work-delivery.test.ts`, `competitive-revisions.test.ts` |
| 8 | Long task survives an interrupted agent | 3.2 | partial: places can be extended, and `work start` and `work submit` continue after an interruption (automated tests); no real agent yet |
| 9 | Follow-up task from an accepted output | 3.3 | passed locally with scripted participants: browser journey from payment on the chain to a new funded task that another participant prepared, `work-delivery.test.ts` |
| 10 | Faults during upload, evaluation and settlement | 1.1, 2.1, 4 | not run |
| 11 | Hostile participant | 2.2 | not run |
| 12 | Hostile sponsor material, unauthorized repository access | 1.2, 2.2 | not run |
| 13 | Absent reviewers and sponsors, dishonest proposal, unresolved dispute | 4 | not run |
| 14 | Every financial end state, duplicates, reorganization | 4 | not run |
| 15 | First-time sponsor and agent, public documentation only | 5 | not run |
| 16 | Restore from a combined backup | 6 | not run |
| 17 | Browser workflows for every role | all | not run |
| 18 | Existing agreements, evaluators and funded escrows still work | all | not run |
