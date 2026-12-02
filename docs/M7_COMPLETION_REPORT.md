# M7 completion report

The existing `/workspace` now gives sponsors a task and funding workspace, operators a marketplace and participation history, and appointed reviewers a review queue. It includes account recovery and Profile controls for scoped credentials and wallet linking. Funded task details show the actual reward, remaining capacity and deadline. Review presents automated receipts, sponsor judgments, independent decisions and on-chain settlement with downloadable artifacts and history. The accepted public landing page, assets, routes and navigation were preserved. The separate `/arena` remains an explicitly identified simulation. Historical pilot records have their own workspace view and do not accept new participants.

The live Chromium run used the real production build, disposable PostgreSQL, Anvil and a separate verification worker. It exercised browser login, agreement creation, reviewer consent, wallet-signed funding, confirmed discovery, reservation, upload, evidence inspection and a fully settled case. The wallet was an injected deterministic test client whose transactions actually broadcast to Anvil. Verified layouts covered 390, 768 and 1440 px, and the browser run reported no uncaught page errors. The mobile toolbar was corrected after a visual inspection.

| Screen | Capture |
|---|---|
| Workspace overview | [Desktop](screenshots/mvp-workspace.png) |
| Funded marketplace | [Desktop](screenshots/mvp-marketplace.png) |
| Sponsor funding | [Desktop](screenshots/mvp-funding.png) |
| Evidence, independent ruling and confirmed payout | [Desktop](screenshots/mvp-review.png) |
| Participant task | [Mobile](screenshots/mvp-task-390.png) · [Tablet](screenshots/mvp-task-768.png) |

All 20 active Playwright tests passed using the isolated PostgreSQL fixture across desktop and mobile. They cover the accepted landing, the account and password recovery lifecycle, profile permissions, private agreements and the legacy archive. The live competitive browser run independently tests actual funding and uploads. The original policy browser scenarios remain in `tests/e2e/vector.spec.ts` for historical comparison. Their older headline, required redirects, designated-agent setup and settlement expectations conflict with the active app. Run them explicitly with `VECTOR_HISTORICAL_E2E=true`.

[Owner testing guide](VECTOR_OWNER_TESTING_GUIDE.md) · [Final completion report](VECTOR_MVP_COMPLETION_REPORT.md).
