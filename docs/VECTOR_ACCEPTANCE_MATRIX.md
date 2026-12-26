# Vector acceptance matrix

All results are from 2026-12-26 on branch `transform/work-first`, on one Linux computer with Node.js 26.8.1, PostgreSQL, the sandbox and a local Anvil chain.
"Passed" means that real services ran the whole workflow. The people and agents in it are scripted unless the row says otherwise.
Scenarios run with `node scripts/competitive-local.mjs --scenario-check`, one of them with `VECTOR_SCENARIO=NAME`. What the runs found is in [the progress file](VECTOR_IMPLEMENTATION_PROGRESS.md).

| # | Scenario | Result | Evidence |
|---|---|---|---|
| 1 | Multi-file repository: pinned baseline, regression tests, external agent, handover | passed with a real agent | An independent Claude session, with only the public guide, solved a repository task with a packaged dependency and hidden tests. The sponsor fetched the accepted change and merged it into a repository that had moved on ([details](VECTOR_IMPLEMENTATION_PROGRESS.md#an-outside-agent-2026-12-26)). Scripted: scenario `packages` |
| 2 | Private repository: cross-account checks, credential revocation | passed | Scenario `private`: 5 kinds of outsiders refused on 9 addresses, a revoked credential stopped at once; `work-context.test.ts` |
| 3 | Large dataset: interrupted, resumed, verified transfer | passed | Scenario `interruptions`: 81 MB uploaded through a server crash, downloaded and delivered through two crashes of the tool; `competitive-storage.test.ts` |
| 4 | Research report: supporting files, safe preview, hybrid evaluation | passed | Scenario `research`: active content shown as text and never run, automatic structure check and human judgment, files taken home as judged |
| 5 | Benchmark: several participants, ranking, hidden evaluation, reproducibility | passed | Scenario `benchmark`: three participants ranked on hidden data, the winning result repeated offline |
| 6 | Judged task: comparison, feedback, dispute | passed | Scenario `design`: comparison side by side, a requested change, three contested decisions, a reviewer who chose another winner |
| 7 | Failed then successful revision, original evidence kept | passed | `--work-check`; `competitive-revisions.test.ts`, `work-delivery.test.ts` |
| 8 | Long task survives an interrupted agent | passed | Scenarios `interruptions` and `recovery`: the tool killed during transfer and delivery, a place kept, given back and taken again. Not shown with a real agent that was stopped |
| 9 | Follow-up task from an accepted output | passed | `--work-check`: from the payment to a new funded task that another participant prepared; `work-delivery.test.ts` |
| 10 | Faults during upload, evaluation and settlement | passed | Scenarios `interruptions` (server, worker, database and chain) and `recovery` (no sandbox) |
| 11 | Hostile participant | passed | Scenario `benchmark`: attacks on the sandbox and the scorer refused; scenario `packages`: changed package refused; `repository-checks.test.ts`, `sandbox-service.test.ts` with containers and virtual machines. This shows these attacks fail, not that every attack does |
| 12 | Hostile sponsor material, unauthorized repository access | passed | Scenario `private`: orders to agents and scripts for editors prepared without running any; `work-context.test.ts` (paths, links, size) |
| 13 | Absent reviewers and sponsors, dishonest proposal, unresolved dispute | passed | `--check` with absent people and a stolen attestor key; scenario `recovery`: a reward that nobody settled went back after five days |
| 14 | Every financial end state, duplicates, reorganization | passed on the local chain | `forge test` (90), `--check`, `--payment-check`, `competitive-reconcile.test.ts`. **Not shown on Base Sepolia:** nothing is deployed there |
| 15 | First-time sponsor and agent, public documentation only | passed for the agent, scripted for the sponsor | Agent: as in row 1. Sponsor: `--account-check` goes from sign-up to a funded task in the browser. No person who does not know Vector has tried it |
| 16 | Restore from a combined backup | passed | `compose-verify.mjs`: backup, two restores, files compared with their hashes, payments of the missing time found on the chain |
| 17 | Browser workflows for every role | passed | `--browser-check` with every journey, and the scenarios: sponsor, participant, reviewer and administrator at 1440, 820 and 390 px, with accessibility checks (axe, WCAG 2.2 A and AA) |
| 18 | Existing agreements, evaluators and funded escrows still work | passed | `--upgrade-check`: tasks at every stage created with the earlier release `e9c3187`, upgraded, and finished |
