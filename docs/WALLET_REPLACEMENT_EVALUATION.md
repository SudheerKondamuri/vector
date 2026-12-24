# Wallet recovery and replacement: evaluation

Status: evaluated 2026-12-09. On 2026-12-23 the owner chose option A, permanent linking, for the pilot. The transformation mandate reopened the question, and on 2026-12-24 **options B and C were built** on a local
branch ([DR-17](VECTOR_DECISION_RECORDS.md)). They wait for the owner's confirmation ([owner decision memo](OWNER_DECISION_MEMO.md)). The text below is the evaluation as it was written before.

What was built differs from the recommendation in two points. The waiting time without the old wallet is 48 hours, as long as an announced payment waits, and not 7 days. During that time the account cannot make new
agreements at all, so that no reward goes to a wallet that is lost.

## How wallets worked then

- An account links one competitive wallet by signing a single-use challenge (`lib/competitive/wallet.ts`). Vector never
  asks for or stores a seed phrase or private key. Signatures are made in the user's own wallet.
- The link is permanent. A trigger refuses updates and deletes (`competitive_wallet_immutable`, migration 004). A wallet
  can belong to only one account.
- Each reservation copies the wallet address as its `payout_address`. A trigger checks that it matches the account's
  linked wallet. The frozen resolution, the reviewer's EIP-712 authorization and the escrow payout all use that copied
  address.
- Reviewer wallets are recorded at funding and bound into the escrow on chain (`fund(…, primary, backup, …)`). The contract accepts settlement signatures only from those addresses.

As a result, a user who loses access to their wallet cannot receive future payouts, and cannot sign as a reviewer.
Nothing in flight is affected by a later change, because committed payout destinations are copied per reservation.

## Options

| Option | What it does | Risks |
|---|---|---|
| A. Keep it permanent (today) | No replacement. A user who loses a wallet uses a new account. | Losing the account's history and reviewer grant. Simple and safe. |
| B. Self-service replacement, signed by the old wallet | The current wallet signs a handover to a new wallet; the new wallet signs to accept. | Useless when the old wallet is lost, which is the main recovery case. Safe for routine rotation. |
| C. Replacement after a waiting period | A signed-in user who can prove control of the new wallet requests replacement. It takes effect after a delay (for example 7 days). Email notice goes out, and the user can cancel during the delay. | A compromised account and email could redirect future payouts after the delay. Needs a notification path and an audit trail. |
| D. Administrator-approved replacement | An administrator approves after an out-of-band identity check. | It concentrates trust in operators, the opposite of the reviewer-only settlement model (U-2). |

Under every option, these must not change:
- **Existing reservations, resolutions and authorizations keep the address they recorded.** A replacement applies only
  to reservations made after it takes effect.
- **A replacement cannot change a funded escrow's reviewers.** Their addresses are fixed on chain. A reviewer who
  loses a wallet cannot sign for tasks already funded. The backup reviewer, then the disclosed timeout refund, cover
  that case.
- **Vector never requests or stores seed phrases or private keys,** and never moves funds on a user's behalf.

## Recommendation

For the pilot, keep **A**, and document "use a hardware wallet or a wallet you can recover" in onboarding. If replacement is needed:
- add **B** for routine rotation;
- consider **C** only together with an email notification and cancellation flow.

Either needs a new migration that records each replacement in an append-only table (the wallet row stays immutable;
the current wallet becomes the latest replacement), and an owner decision recorded in `OWNER_DECISION_MEMO.md`.
