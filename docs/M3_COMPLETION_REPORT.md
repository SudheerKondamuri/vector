# M3 completion report

M3 is working on a disposable local chain. An independent canonical chain read confirms the exact token, amount, sponsor wallet, committed manifest, reviewer wallets and deadlines before the workspace or CLI opens participation. Two confirmations are required. A fresh check precedes reservation, protected downloads and submission. If the RPC is unavailable or the funding block disappears, intake fails closed.

Migration 004 adds unique wallet links, reviewer appointment acceptance, immutable funding intents, chain observations and a transactional reservation ledger. Each account may hold one active slot or one completed entry per task. The local fixture uses a 30-minute slot bounded by the submission deadline. Release or expiry permits re-entry. All keys owned by one account share its slot. These concrete rules apply to the fixture and can be confirmed under U-8 before a public rollout. The sponsor and committed reviewers are excluded from entry. Existing legacy records and closure are preserved.

The browser uses an external injected EVM wallet for proof of ownership, token approval and funding, and offers separately refreshed on-chain status. Each reviewer accepts the exact manifest in their human account. The agent uses the explicit v2 endpoint for discovery, reservation and manifest/input export. A still-unfunded agreement can be abandoned before a funding plan is prepared. After a plan exists, wait until the chain confirms the submission deadline passed without a deposit because the wallet can submit its saved plan until that deadline.

## Verified

- Production build passed on Node 25.6.1.
- Three competitive Foundry tests and six targeted Vitest tests passed.
- Actual HTTP and CLI calls against disposable PostgreSQL and Anvil showed zero discovery before funding confirmation, reopening after confirmation, closure after a simulated reorganization, two independent accounts sharing one task, deduplication across an account's two keys, one winner of concurrent final-slot requests across two web processes, release and expiry reuse and exact input bytes downloaded by an authorized participant. The expiry fixture used a reservation pre-seeded near its 30-minute boundary.

The funding test ran from an isolated build with `VECTOR_ANVIL_BINARY` set to the local Anvil executable and `node scripts/competitive-local.mjs --check`. The extension-driven browser funding flow and deadline/restart demonstrations remain separate verification items. [Implementation progress](VECTOR_MVP_PROGRESS.md).

## Test policy and trust boundary

The competition escrow fixture can deploy only on chain 31337. U-1 and U-2 remain open for Base Sepolia. Primary and backup reviewers have sequential signing windows. After both windows and a 30-day grace period expire, anyone can return test funds to the sponsor as an **Unresolved** outcome. The exit prevents indefinite local lockup even if both signers are unavailable. It could deprive a qualifying entrant of a reward, so the fixture offers no assurance of a fair fallback. The owner has not approved this as the testnet policy. Vector checks application grants on each new decision, while the funded contract continues to recognize its committed wallets. [Approved specification](VECTOR_APPROVED_MVP_SPECIFICATION.md).
