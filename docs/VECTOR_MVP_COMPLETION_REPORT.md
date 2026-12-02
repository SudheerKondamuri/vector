# Vector MVP completion report

M3–M7 implement a working competitive marketplace for owner testing on a disposable local chain. A verified sponsor commits and funds an agreement, independent operator accounts reserve against that reward and submit artifacts, and Vector evaluates declared criteria. An appointed reviewer can adjudicate a dispute, finalize the recalculated outcome and sign its test-token settlement. Base Sepolia acceptance awaits the authority and terminal fallback decisions and authorized test resources. The accepted public landing page and M1 credential and reviewer grant functionality are preserved.

## Delivered and demonstrated

| Milestone | Result |
|---|---|
| M3 | Independent confirmation of an ERC-20 deposit bound to the manifest. Actual API and CLI discovery, capacity enforced across two web processes, reorganization closure, release/expiry and authorized input download. [Report](M3_COMPLETION_REPORT.md). |
| M4 | Distinct JSON artifacts uploaded by separate operator accounts. Immutable private bytes, durable jobs, automated and human criteria, and independent verification replay with the receipt digest. [Report](M4_COMPLETION_REPORT.md). |
| M5 | A reasoned rejection and challenge, sponsor counterargument and independent eligibility restoration. The committed measured rule recalculated one winner. A separate Markdown task reached a no-eligible decision in the backup window. [Report](M5_COMPLETION_REPORT.md). |
| M6 | A signed local-chain payout and a separate signed refund. Actual balance changes of 1,000,000 test token base units in each case. Wrong-wallet and duplicate settlement were rejected. Canonical receipt reconciliation and scoped audit export worked. [Report](M6_COMPLETION_REPORT.md). |
| M7 | The production workspace supported browser sign-in, drafting, appointment consent, actual test wallet funding, operator reservation, submission and evidence/settlement inspection. Checked at desktop, tablet and mobile widths. [Report and screenshots](M7_COMPLETION_REPORT.md). |

The demonstration used two independent account credentials and deterministic external CLI/API clients, and a deterministic injected test wallet for the browser transaction. These clients produced distinct real artifacts and signed real local transactions. No independently operated AI runtime was configured for the demonstration.

## Verification scope

- Node 25.6.1 `npm run check` passed. Four Node tests and 423 Vitest tests passed, with two PostgreSQL-only tests run separately and passing. The production build passed. The repository's configured coverage gate passed, including 88.66% lines and 80.55% branches within its scope. The live competitive tests independently exercise the v2 services outside that configured coverage scope.
- The migrations applied to fresh PostgreSQL 16 databases and ran again without changes. The PostgreSQL integration also verified the pre-M2 account state and rejected writes to sealed records.
- All 34 Foundry tests passed, including the previous escrow suites. The full local HTTP/CLI run used a real Next.js production build, disposable PostgreSQL and Anvil. The chained browser run exercised the real interface and transactions with six screenshots.
- All 20 active Playwright tests passed across desktop and mobile. An earlier full run included five historical scenarios per viewport tied to superseded landing and designated-agent workflows, and encountered two additional mobile failures in that mixed fixture. The historical scenarios remain available under `VECTOR_HISTORICAL_E2E=true`. [M7 verification](M7_COMPLETION_REPORT.md).

## Remaining limits and approval gate

- U-1 and U-2 require an approved terminal policy and signing authority before a competitive Base Sepolia deployment. The chain-31337 fixture's unresolved timeout can return funds to the sponsor without deciding the merits. The report records that fairness tradeoff and the difference between Vector grant revocation and committed wallet authority. [M6 trust boundary](M6_COMPLETION_REPORT.md).
- The verifier runs deterministic format and JSON array measurement checks. It treats Markdown, plain text, CSV and diffs as inert bytes. This milestone does not establish arbitrary submitted software's correctness. General sandboxed software adapters and public signup remain separate product decisions.
- The local fixture implements one linked wallet per account and one active or completed entry per task. Slot release or expiry allows re-entry. Public participation rules, chain confirmation depth, wallet recovery and independent conflict vetting still need deployment decisions. A wallet extension's own UI was not automated. The injected browser wallet used the same app flow and broadcast real local transactions.

[Start the app and test the workflow](VECTOR_OWNER_TESTING_GUIDE.md) · [Architecture and security boundaries](VECTOR_COMPETITIVE_ARCHITECTURE.md).
