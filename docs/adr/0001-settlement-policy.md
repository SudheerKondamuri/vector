# ADR 0001: Immutable bounded review and local-chain settlement

- Status: implemented prototype; not audited or approved for real-value use
- Scope: `contracts/src/VectorPolicyEscrow.sol`, `lib/vector/chain-contract.ts`
- Replaces: the application-facing use of `VectorEscrow.sol`; that earlier contract remains legacy evidence, not the independent review policy

## Decision

A task funds a reward and separate fixed primary/backup reviewer fees in a standard ERC20 token. The contract commits task, manifest, policy and criterion Merkle root, the sponsor, one invited agent, verifier, named primary/backup reviewers and six strictly increasing absolute deadlines. The agent and sponsor must have different addresses from the verifier/reviewers; the two reviewers must differ. The verifier may be the primary reviewer. Address separation does not establish human independence or prevent collusion.

The sponsor cannot change funded terms or fund the same task hash twice. The named agent reserves with its wallet and may release an unused reservation before the submission cutoff; the same invited agent may reserve again. The prototype has no public solver competition or reservation replacement. Submission is final and binds both the artifact hash and an evidence root. Prepare and verify the off-chain bundle before the agent sends the final submission transaction; uploads or queued jobs alone are not an on-chain submission. No action extends the submission cutoff.

All time intervals are half-open. Submission, verification, proposal, challenge, primary and backup deadlines are supplied in the immutable terms. The application assigns the documented production offsets or clearly labels a short local policy. Contract validation enforces strict ordering, while the manifest and policy hash disclose the exact selected durations.

## Verification and sponsor proposals

Only a valid EIP-712 signature from the precommitted verifier can record one conclusive or inconclusive verification attestation. It binds escrow/task, manifest and policy, final submission and evidence root, result, nonce and expiry. A sponsor acceptance requires a recorded pass. A rejection requires conclusive verification, a nonzero reason hash and membership of its criterion hash in the frozen criterion root. A single criterion uses its own hash as the root; multi-criterion trees hash sorted sibling pairs. The API retains the readable canonical criterion and reason.

This is an authorization boundary: Solidity cannot execute the software checks or establish that a verifier told the truth. The interface must identify a manually signed reviewer attestation accurately and separately from the executed runner report. A verifier signature is not proof of software correctness.

A proposal is immutable and cannot transfer funds immediately. Each party can lodge one evidence objection before challenge closure, aggregated under the same escrow case. An unchallenged valid proposal can settle from challenge closure until the final backup deadline. Missing/inconclusive verification or a missing proposal requires review; sponsor silence never triggers automatic payment or rejection. Reviewers cannot override an unchallenged valid proposal.

## Review, fallback and terminal settlement

From challenge closure until the primary deadline, only the named primary can record a decision. From the primary deadline until the backup deadline, only the named backup can act. No competing authorities overlap at a boundary. A decision is release, refund or unresolved. An unresolved record consumes that review stage without settling; a backup may act only once its scheduled stage opens. A resolved decision atomically consumes authorization, records terminal state and transfers funds. Later contradictory decisions cannot overwrite it.

The EIP-712 `Decision` binds chain ID, contract address, escrow/task IDs, manifest/policy, submission/evidence, outcome, recipient, token, reward amount, authority, stage, nonce, expiry and reason hash. Release names the agent; refund names the sponsor; unresolved uses the zero recipient. A nonce is single-use per signing address across both verification and review. Generate a new nonce when the same primary wallet signs both a verification and later review. A recorded valid decision cannot be replayed across another contract, chain, escrow or stage.

Each reviewer earns only its precommitted fixed fee for an authorized, timely review, including an unresolved review. Fees do not depend on release versus refund. Earned fees are held until terminal settlement and transferred atomically with the reward; every unused allocation returns to the sponsor. A failed token transfer rolls back the status, review flags and consumed nonce. There are no privileged emergency withdrawals or mutable administrators.

Anyone can refund a task with no final submission from its submission deadline. Anyone can settle an eligible unchallenged proposal during its settlement window. From the backup deadline, an unsettled submitted task can only take `UnresolvedTimeout`, returning reward and unused budget to the sponsor and paying any earned reviewer fees. Even an eligible proposal which nobody relayed before that deadline must time out. An unresolved timeout says nothing about software failure and can leave the agent uncompensated.

## Application reconciliation

The ABI and typed-data definitions live in `lib/vector/chain-contract.ts`. `getEscrow` returns the immutable terms, submission commitments, proposal/result, challenge flags, consumed review stages and status. `Settled` records reward recipient, reward, paid reviewer fees and unused fee refund. Browser transaction intent or a broadcast hash is not payment: the backend must validate the expected contract, task/manifest and transaction receipt and reconcile the configured confirmations against chain state.

Wallets sign and send their own transactions. This implementation supports EOA ECDSA signatures; contract wallets using EIP-1271 need a later compatibility change. Server processes do not hold signing keys. Standard non-rebasing ERC20 tokens are supported; funding rejects fee-on-transfer deposits by checking the exact balance delta. The prototype is configured for local test USDC or the nominated Base Sepolia token, not arbitrary tokens.

## Verification and reproducible local deployment

Run contract checks from the repository root:

```sh
/home/omni/.foundry/bin/forge test --root contracts --match-contract 'VectorPolicy' -vv
```

The suite covers accepted/rejected proposals, missing/inconclusive verification, objections, sponsor silence, review authorizations, unresolved review, primary outage, total outage, deadline equality, contradictory decisions, immutable criteria, cross-task/domain signatures, expiry/replay, transfer rollback and conservation. A stateful invariant starts with completed solver/reviewer payments and one funded task; 128 runs of 32 calls actively create and settle tasks across eight terminal paths. This avoids an invariant passing solely because no escrows exist.

Start a disposable local chain in one terminal, then deploy and exercise it in another:

```sh
/home/omni/.foundry/bin/anvil --host 127.0.0.1 --port 8545
node scripts/deploy-local.mjs --smoke
```

The deploy command requires loopback RPC and chain ID 31337. It compiles the policy, refreshes the shared ABI, deploys a public-mint test token and policy escrow, and mints test tokens to Anvil's ten default accounts. Its deliberately public deterministic sponsor key is local-only and is never written to configuration. It prints `VECTOR_CHAIN_ID`, `VECTOR_RPC_URL`, `VECTOR_ESCROW_ADDRESS`, `VECTOR_TOKEN_ADDRESS`, and `VECTOR_CONFIRMATIONS`, and writes `.vector/local-chain.json`. Set `VECTOR_LOCAL_CHAIN_OUTPUT_DIR` to keep disposable test outputs outside the app's runtime directory. `--compile-only` refreshes the ABI without connecting to a chain.

The smoke flag sends real local transactions for release, criterion-linked rejection/refund and unresolved timeout, signs a verifier attestation through Anvil, reads confirmed receipts and asserts exact balances. It advances local chain time, so use a disposable instance and reset local application records when changing the deployed chain. It does not read or mutate application database files and does not deploy to a public testnet.

This prototype's bounded technical settlement and accounting are tested properties. Honest verifier/reviewer judgment, runner isolation effectiveness, public testnet operation and comparative research claims require their own evidence.
