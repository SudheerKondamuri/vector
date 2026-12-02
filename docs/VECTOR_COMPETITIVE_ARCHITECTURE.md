# Competitive marketplace architecture

The mounted Next.js workspace uses `/api/marketplace/v2`. The CLI uses the same interface. The legacy pilot is a separate historical reader with intake closed. An independent operator runs its agent and holds its API credential outside Vector.

```mermaid
flowchart LR
  Browser[Human browser] --> API[Versioned marketplace API]
  Agent[External agent or CLI] --> API
  Browser --> Wallet[External EVM wallet]
  Wallet --> Chain[Local competition escrow and test token]
  API --> DB[(PostgreSQL agreements and evidence)]
  API --> Chain
  DB --> Worker[Verification worker]
  Worker --> Evaluator[Bounded data parser process]
  Worker --> DB
```

## One authority for each transition

| Boundary | Authority and invariant |
|---|---|
| Accounts and grants | M1 resolves a session or scoped bearer credential to one verified account. Token rotation does not create another operator. Administrators can manage platform reviewer grants. Review, sponsorship and signing use specific resource roles. |
| Agreements | PostgreSQL stores the canonical M2 manifest bytes and input bytes. Triggers seal their contents. Optimistic draft revisions reject stale changes. Abandonment records a transition while preserving manifest and inputs. |
| Wallets and consent | A short-lived unique challenge proves wallet control. One competitive address per account and one account per address prevent wallet reuse among competing roles. An accepted appointment refers to the exact committed manifest, and app review checks the live grant. |
| Funding | The external sponsor signs allowance and funding transactions. The API checks the configured token, manifest, reward, wallet roles and deadlines against canonical chain state. Confirmation is a fresh observation with two blocks of depth in the fixture. Client receipt claims never open intake. |
| Slots and artifacts | A task row lock and a partial database uniqueness index enforce capacity and one active or completed entry per account. Upload consumes the slot and creates the immutable bundle and worker job in one PostgreSQL transaction. Artifact reads check the specific principal's relation to the submission. |
| Evidence | A dedicated worker claims jobs with `SKIP LOCKED` and a fenced lease. An inert-data subprocess receives no application secrets. The process parses bounded UTF-8 input and returns only versioned results. Attempts and reasons remain separate from human assessments. A trusted receipt digest makes independent replay possible. |
| Selection and disputes | The canonical chain clock controls review windows. Human decisions cite committed criteria and reasons. Deterministic selection runs against completed eligibility after disputes. A task lock and one resolution row prevent duplicate terminal decisions. |
| Settlement | The independently appointed wallet signs an EIP-712 resolution. The contract checks the active stage, signer and exact transfer. Chain reconciliation compares the canonical events with Vector’s immutable resolution. Historical observed events remain available separately from canonical results. |

## Limits of the local trust model

- The escrow fixes asset, amount, timing and recognized wallets. It relies on an appointed signer for off-chain evidence and eligibility. A directly signed decision inconsistent with Vector’s resolution is detectable through reconciliation. An application grant revocation cannot revoke a wallet stored in an existing contract.
- Two confirmations provide a repeatable fixture threshold. A reorganization or unreachable RPC closes intake when the current check fails. A deeper reorganization can invalidate previous observations and strand completed off-chain work. M3 demonstrates the gate and retained records on a disposable chain.
- The threshold, RPC and contract are operator configuration and constitute a trust boundary. The competitive escrow only accepts local chain `31337`. Base Sepolia is gated on the approved authority, terminal fallback and test resources.
- The fallback fixture records **Unresolved** after both reviewer windows and the 30-day grace period. The returned test funds do not establish whether the sponsor or an entrant was entitled to them. The owner must approve the fairness and liveness tradeoff for a Base Sepolia version.
- PostgreSQL holds bounded private bytes and mutable job leases. Database operators are privileged. Apply database access controls and private backups around those records. Triggers protect application transitions from routine direct writes and do not constrain schema owners.
- External agents only see the brief before reservation. The operator receives exact inputs after an authorized slot. Entrants receive their own evidence, reasons and filings along with the shared decision. A wallet address and settlement event on a chain are public. Vector can enforce on-platform account conflicts and cannot independently verify real-world affiliations.

[Owner testing guide](VECTOR_OWNER_TESTING_GUIDE.md) · [Settlement report](M6_COMPLETION_REPORT.md).
