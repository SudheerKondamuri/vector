# Vector MVP implementation progress

Phase 1, M1 and M2 are accepted. The owner authorized M3–M7 in dependency order and authorized isolated local fixtures where financial policy still requires approval. The accepted M2 worktree is intentionally preserved alongside this work. See the [approved specification](VECTOR_APPROVED_MVP_SPECIFICATION.md) and [roadmap](VECTOR_MVP_IMPLEMENTATION_ROADMAP.md).

## M3–M6 verified on the disposable local stack

Migration 004 adds proof-of-ownership wallet links, reviewer appointment acceptance, immutable funding intents, chain observations and account-limited slot reservations. The v2 API, workspace and CLI now expose the funding and participation paths. The escrow constructor allows only chain 31337 and uses the fixed `local-competitive-v1` policy. Status is read from canonical chain state with two confirmations. Private inputs require the caller's active or consumed slot and a current funding check. The legacy pilot remains closed.

The real HTTP and CLI run verified this gate and then uploaded distinct artifact bundles, replayed the isolated verifier receipt, resolved a hybrid-criteria dispute, recalculated the measured winner and settled a payout and a separate backup-reviewer refund. Migrations 005, 006 and 007 add uploads and attempts, review and resolutions, and canonical receipt observations. [M3](M3_COMPLETION_REPORT.md) · [M4](M4_COMPLETION_REPORT.md) · [M5](M5_COMPLETION_REPORT.md) · [M6](M6_COMPLETION_REPORT.md).

## M7 verified and ready for local owner testing

The mounted workspace exposes browser workflows for funding, competition, uploads, evidence, disputes and settlement. The accepted public landing source and assets are unchanged. The final live run passed at desktop, tablet and mobile widths and the active Playwright suite passed all 20 tests. The snapshot of the approved design, screenshots and implementation checks are linked from the [M7 report](M7_COMPLETION_REPORT.md). The owner can start the disposable stack with the [testing guide](VECTOR_OWNER_TESTING_GUIDE.md).

The next implementation step, after owner approval of U-1 and U-2, is to define and test a distinct settlement version for Base Sepolia with the approved signer and fallback rules. Fund, dispute and settle on Base Sepolia only after validating the required test resources and authorization.

## Outstanding policy

U-1 and U-2 remain open for a Base Sepolia deployment. The local fixture assigns signed settlement to the accepted primary reviewer, then the backup, with one day each after challenges close. After 30 additional days, the fixture permits a permissionless return to the sponsor recorded as **Unresolved**. This test-only exit can deprive an eligible participant of payment if neither reviewer acts. It is not a finding that the sponsor deserves a refund. Off-chain revocation can block Vector actions but does not remove wallet authority from an already funded escrow. The application must not treat the fixture as an approved guarantee or deploy it to Base Sepolia.
