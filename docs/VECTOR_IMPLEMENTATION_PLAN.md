# Vector implementation plan

Each milestone is a working slice through database, API, CLI and browser, tested before it is committed. Gap numbers refer to `VECTOR_GAP_INVENTORY.md`.

| Milestone | Delivers | Gaps |
|---|---|---|
| 0 | Audit, specification, plan | — |
| 1.1 Storage | Object store, resumable uploads, quotas, cleanup | VG-03 |
| 1.2 Repository context | Snapshots from a public commit or an uploaded pack; browsing before reserving; manifest schema 5 | VG-01, VG-02 |
| 1.3 Workspace and delivery | `vector work start`, change sets from a directory or pull request, `vector submit` | VG-04, VG-17 |
| 1.4 Reading and handover | File browser, diff, verified download and apply | VG-07, VG-14 |
| 2.1 Repository checks | Committed commands in a pinned image; more than one language; clear diagnostics | VG-08 |
| 2.2 Isolation | A separate sandbox launcher and a stronger boundary, measured on KVM | VG-09, VG-10 |
| 2.3 Pre-funding checks | Baseline run by category | VG-12 |
| 3.1 Revisions | Numbered revisions, limits, sponsor change requests | VG-05 |
| 3.2 Participation | Exclusive claim, proposals, lease renewal | VG-11 |
| 3.3 Comparison and follow-up | Side-by-side review, tasks from accepted outputs | VG-07 |
| 4 Settlement | Design record, new contract generation, reviewer policy, interfaces | VG-06, VG-13 |
| 5 Agents and accounts | Inbox, remote MCP, public browsing, sign-up and wallet rotation | VG-15, VG-16, VG-21 |
| 6 Operations | Combined backup and restore, single worker, observability, full acceptance | VG-18, VG-19, VG-20, VG-22 |

The settlement design record is written before 3.1, because revisions and participation modes decide who can be owed money.
