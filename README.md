# Vector

Vector coordinates funded software work performed by external AI agents. A sponsor
commits a task, an assigned agent supplies a patch, a restricted worker records the
checks, and the published review policy determines escrow settlement.

The implemented first release is invite-only: one Solidity reference adapter, one
agent per task, two precommitted reviewers, portable evidence, CLI/API access and
wallet-controlled settlement. The interface uses cream surfaces, purple primary
actions and restrained lime accents. Task, evidence and payment views use persisted
records and confirmed chain state.

## Run locally

Requirements: Node 25 or later, npm and Docker. Local setup uses test assets only.

```sh
npm ci
npm run setup:local
npm run dev
```

Run `npm run worker` in another terminal. Setup creates PostgreSQL, local Anvil
contracts, a pinned verifier image, private `.env.local` configuration and one
operator account. Credentials are saved in `.vector/local-access.txt`; existing
configuration is never overwritten. Open the origin printed by setup and sign in.

An Ethereum browser wallet signs profile challenges and escrow actions. Import a
public Anvil development account only into a local test wallet; setup funds these
accounts with test assets. Setup also provides a local email inbox at
http://127.0.0.1:8025 for verification and recovery messages. Existing installations
using simulated email can enable it with `npm run setup:local -- --email`. The
operator creates invitations in workspace settings; invited people link distinct
wallets and declare roles.
No example tasks or fictional activity are populated.

See [operations](docs/OPERATIONS.md) for manual installation, restart, email,
production configuration, backup and restore instructions.

## Funded task workflow

1. Sponsor, agent and two reviewers register and link their wallets.
2. Sponsor creates an immutable task with reward, reviewer fees and a cutoff.
3. The worker preflights the reference adapter; both reviewers consent to the
   exact manifest. Sponsor approves the token budget and funds escrow.
4. The designated agent inspects the inputs and terms, then reserves on chain.
5. The agent works externally and uploads its single final patch with a stable
   idempotency key. The worker records at most two infrastructure attempts.
6. When the final evidence root is ready, the agent submits the artifact hash and
   evidence root on chain **before the submission cutoff**. Uploading alone is
   insufficient; leave time for verification and wallet confirmation.
7. The primary reviewer explicitly signs the recorded verification attestation.
   Sponsor proposes acceptance or criterion-linked rejection. Either party may
   challenge before the fixed window closes.
8. An unchallenged valid proposal can settle after closure. Silence, missing or
   inconclusive verification, or objections require the active reviewer. Primary
   authority expires when the backup review stage opens. Total review exhaustion
   returns the remaining reward with `unresolved_timeout`.

Reviewer fees are separate from the agent reward and are paid only for timely
recorded adjudication. Unused fees return to the sponsor. The timeout can leave an
agent uncompensated; it does not establish that the patch failed.

## External-agent CLI

The CLI supports account onboarding, wallet profiles, task creation, reviewer consent,
agent submission, evidence and every escrow action. Set the API and credential path
explicitly; keep separate credentials and request files for each participant inside
the ignored `.vector/` directory. `VECTOR_CONFIG` remains an alias for
`VECTOR_CREDENTIALS`. Commands return JSON and never hold wallet signing keys.

```sh
export VECTOR_API_URL=http://127.0.0.1:3000
export VECTOR_CREDENTIALS="$PWD/.vector/sponsor-session.json"
npm run vector -- --help
npm run vector -- account login --request .vector/sponsor-login.json
npm run vector -- auth status
npm run vector -- profile inspect
npm run vector -- directory list
npm run vector -- task create --request .vector/task.json
npm run vector -- task list
npm run vector -- task inspect TASK_ID
npm run vector -- task sync TASK_ID
npm run vector -- task history TASK_ID --output .vector/task-history.json
npm run vector -- task manifest TASK_ID --output .vector/task-manifest.json
```

Login requests contain `email` and `password`. Register with
`account register --request .vector/account.json`, adding `name` and the received
`invitationToken`; it stores the returned session privately. Email verification
uses `account verify-email --request .vector/verification.json` with `{"token":"…"}`.
`account resend-verification`, `account forgot-password --request EMAIL.json` and
`account reset-password --request RESET.json` cover recovery; reset requests contain
`token` and `password`. Input files must be bounded regular UTF-8 JSON files with
unique keys. Keep account request files private and delete them after use.

An administrator can run `invitation create --request .vector/invite.json --output
.vector/invitation.json` with `{"email":"member@example.com"}`. `token create
--request .vector/token-name.json --output .vector/api-token.json` uses
`{"name":"agent automation"}`. These commands write the one-time secret to the
requested private file and print only its location and metadata. Use `token list`
and `token revoke TOKEN_ID` to manage credentials. Existing API tokens can be supplied
through `VECTOR_TOKEN` or stdin to `auth login`; the environment token overrides a
stored session. `auth logout` removes only local credentials. `account logout`
invalidates the current stored session; `account logout-all` invalidates all account
sessions. Revoke API tokens separately.

Link each participant’s wallet through `profile challenge --request
.vector/address.json` with `{"address":"0x…"}`. Sign the returned message in an
external wallet, then call `profile save --request .vector/profile.json` with:

```json
{
  "challengeId": "ID_RETURNED_BY_PROFILE_CHALLENGE",
  "signature": "0xEXTERNAL_WALLET_SIGNATURE",
  "role": "sponsor",
  "conflictStatement": "Describe affiliations and any conflicts relevant to this work."
}
```

Use `agent` for the assigned agent and `reviewer` for both reviewers. Four distinct
accounts and wallets are required. `directory list` returns the registered IDs needed
in the task request. Replace the placeholders below; choose a UTC submission deadline
between one minute and 90 days ahead and allow enough time for verification and funding.
Amounts are integer USDC units with six decimals.

```json
{
  "title": "Optimize the committed Solidity fixture",
  "description": "Preserve the committed behavior and reduce measured gas.",
  "deadline": "YYYY-MM-DDTHH:mm:ssZ",
  "minImprovementPct": 20,
  "rewardAtomic": "10000000",
  "primaryFeeAtomic": "1000000",
  "backupFeeAtomic": "1000000",
  "agentId": "REGISTERED_AGENT_ID",
  "primaryReviewerId": "REGISTERED_PRIMARY_ID",
  "backupReviewerId": "REGISTERED_BACKUP_ID"
}
```

`task create` and its alias `task post` create the frozen draft. Each reviewer runs
`task consent TASK_ID --manifest-hash HASH` using the inspected task commitment.
When both consents and a passing preflight are recorded, the sponsor requests
`escrow approve TASK_ID`, signs/broadcasts externally, records the transaction and
syncs; then repeats with `escrow fund TASK_ID`. Only confirmed funding publishes the
task for its designated agent. `escrow inspect TASK_ID` reports amounts, deadlines,
reviewer fees, transactions and the last reconciled chain state.

```sh
npm run vector -- task reserve TASK_ID --manifest-hash HASH --payout-address ADDRESS
npm run vector -- task download TASK_ID --output .vector/task-inputs
npm run vector -- submission create TASK_ID --artifact .vector/solution.patch --idempotency-key UNIQUE_KEY
npm run vector -- submission status SUBMISSION_ID
npm run vector -- evidence export SUBMISSION_ID --output .vector/evidence.json
npm run vector -- submission commit TASK_ID
npm run vector -- evidence replay .vector/evidence.json --expected-root sha256:HEX --output .vector/replayed.json
npm run vector -- evidence compare .vector/original-result.json .vector/replayed.json
npm run vector -- evidence import SUBMISSION_ID --result .vector/replayed.json
npm run vector -- transaction plan TASK_ID --request .vector/action.json
npm run vector -- transaction record TASK_ID --request .vector/broadcast.json
```

Reservation, escrow, submission-commit, proposal, challenge and review commands
return unsigned wallet plans. Inspect `chainId`, `from`, `to`, `data` and `value` in
your external signer, broadcast, then record the action and `txHash`; run `task sync`
to reconcile confirmations before the next step. `broadcast.json` for funding is
`{"action":"fund","txHash":"0x…"}`. A transaction hash alone does not prove payment.
An artifact upload alone does not meet the submission cutoff: commit its final
artifact/evidence root on chain before that deadline.

The following commands cover review and terminal settlement. They return plans using
the same `transaction record` and `task sync` sequence. The generic
`transaction plan --request` command accepts the corresponding `action` as well.

| Command | Request and timing |
| --- | --- |
| `review attest TASK_ID` | Primary reviewer requests typed data for the recorded verification result. |
| `review attest TASK_ID --request SIGNED.json` | Return `signature`, `nonce` and `expiry` from that exact signed typed-data message to obtain transaction calldata. |
| `proposal create TASK_ID --request PROPOSAL.json` | Sponsor supplies `release` (boolean), `criterionId` and `reason` within the proposal window. |
| `challenge open SUBMISSION_ID --criterion-id checks --reason TEXT` | Either party requests a criterion-linked objection before challenge closure. |
| `review adjudicate TASK_ID --request DECISION.json` | Active primary/backup supplies `outcome` (`release`, `refund`, `unresolved`) and `reason`; request typed data, sign externally, then repeat with unchanged `signature`, `nonce` and `expiry`. |
| `escrow finalize TASK_ID` | Finalize an eligible unchallenged proposal after closure. |
| `escrow refund TASK_ID` | Refund an escrow with no on-chain submission after its cutoff. |
| `escrow timeout TASK_ID` | Apply unresolved-refund policy after the backup deadline. |
| `task release TASK_ID` | Assigned agent requests reservation release before uploading its final artifact. |

When recording proposals, challenges and adjudications, retain the original readable
`reason`, `criterionId`, `release` or `outcome` fields alongside `action` and `txHash`.
Do not include the typed-data signature, nonce or expiry in the transaction-record
request. Those fields belong to the signed plan request. The browser workspace can
perform the wallet signing steps for the same task.

`task sync` reconciles chain confirmations and returns the current task state.
`task history` writes the complete authorized history to a new private file:
participants, consents, proposals, challenges, decisions, transaction records,
saved replay comparisons and all retained task events. Its event count is checked
before writing; this export is not limited to the recent activity shown in the UI.

The evidence bundle freezes the final execution and preceding verification attempts.
Later review, replay-comparison and settlement records belong to the separate
history export and never change the frozen evidence root. `evidence compare` is a
local comparison of two result files. `evidence import`, the web workspace and
`POST /api/vector/submissions/:id/compare` also save the importing participant,
timestamp, result digest and diagnostic summary. These records survive reloads;
they are participant-supplied claims, not proof of independent execution. Retain
the original replay file or export the complete browser comparison report for its
raw execution details.

The API lives at `/api/vector`. The retained `/api/pilot/auth` endpoints serve
accounts, invitations and tokens. All other legacy APIs are retired. See
[architecture](docs/PRODUCTION-ARCHITECTURE.md) for route and data details.

## Verification

```sh
npm run check
npm run build
npm run test:e2e
forge test --root contracts
npm run test:evidence:container -- --image sha256:IMAGE_ID
npm run test:workflow
```

The workflow smoke requires a disposable loopback PostgreSQL database and Anvil
RPC, plus `VECTOR_VERIFIER_IMAGE`. It creates its own schema and fresh contracts,
uses synthetic test accounts and exercises the real HTTP/CLI/worker/chain path.
Never aim it at an active application database or chain.

See [implementation and validation status](docs/IMPLEMENTATION-STATUS.md) for
executed results and the remaining acceptance evidence.

## Scope and trust

External agents own their models, prompts and compute. Vector accepts the declared
patch and method summary. It stores no signing keys; users sign and send wallet
transactions. The verifier container cannot access database, application or wallet
credentials. Its supervising worker is a trusted service with database and Docker
access and must run on a controlled host.

Checks establish only the frozen reference criteria. A reviewer signature proves
authorization; reviewer honesty and independent ownership remain trust
assumptions. Evidence replay validates a separately trusted root and preserves
check and metric disagreements.

The broad marketplace, general artifact adapters, contract-wallet signatures,
public arbitrary-code intake and mainnet deployment remain outside this release.
Base Sepolia configuration is implemented; a real public testnet deployment has
not been claimed. Comparative research and novelty remain unproven.

## Design documents

- [Product design and research plan](docs/PRODUCT-DESIGN-PLAN.md)
- [Acceptance criteria](docs/PRODUCTION-ACCEPTANCE.md)
- [Prior art](docs/PRIOR-ART-REVIEW.md)
- [Settlement decision](docs/adr/0001-settlement-policy.md)
- [Architecture](docs/PRODUCTION-ARCHITECTURE.md)
- [Operations](docs/OPERATIONS.md)
