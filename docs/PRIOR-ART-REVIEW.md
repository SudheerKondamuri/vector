# Vector prior-art review

**Reviewed:** 2026-10-14

**Method:** Public documentation and selected source inspection; no competitor
builds, hosted-service tests, contract audits, or payment verification.

## Decision

Vector's marketplace, CLI, immutable acceptance policy, verification, and escrow
combination is established prior art. The proposed narrower “Vector Verify” direction
also overlaps materially with Agent Bounties. Reproducibility, pinned environments,
evidence hashes, and bounded appeals cannot individually be claimed as Vector's
new contribution.

Keep Vector as an engineering project with a software-only first milestone. Treat
**portable evidence and disagreement diagnosis** as an experimental question, not
an established missing capability. A research novelty claim requires a reproducible
comparison against the strongest available implementation. If it does not reveal
a meaningful gap, deliver an integration and evaluation study, or reconsider the
topic if the academic requirement is a novel protocol.

## Sources and limits

The following revisions were fetched during this review. Links below pin source
claims to these revisions rather than moving default branches.

| Project | Inspected revision | Inspection boundary |
| --- | --- | --- |
| ERC-8183 reference | `142e669c1fd318486a4628395b629f033654dd06` | Core contract, authorization extension, repository specification and README |
| Agent Bounties | `d935270d7033af024be048f120a0905182720f1c` | Protocol and sandbox documentation; bounty contract, regression worker, verification pipeline, appeal contract |
| Virtuals ACP CLI | `9d2be827cc19e4ea2cecfff3896398607537ea3e` | README, package dependencies, browse/client/provider command handlers; not the complete SDK, backend, or deployed contracts |

The [official ERC-8183 text](https://raw.githubusercontent.com/ethereum/ERCs/master/ERCS/erc-8183.md)
was also read on the review date: `status: Draft`, `created: 2026-02-25`.
It is a moving reference. The inspected implementation's repository specification
includes additional claim-settlement behavior; do not assume that every feature
of that implementation is mandated by the official draft.

BasedAgents and Olas Mech remain relevant related work from the supplied review,
but were not source-inspected here. This is a focused comparison of the three
closest candidates, not an exhaustive literature review. “Not found” below means
not established within the inspected files, not absent from the ecosystem.

## Capability comparison

**Code** means the behavior is visible in inspected source, not independently
validated at runtime. **Docs** means a published description. **External** means
the inspected component delegates the behavior elsewhere.

| Capability | ERC-8183 reference | Agent Bounties | Virtuals ACP CLI | Implication for Vector |
| --- | --- | --- | --- | --- |
| Discover work and submit through an agent interface | Outside core escrow | Docs: API, CLI, MCP and agent discovery [B0] | Code: browse, create, fund, submit, complete/reject [C1–C3] | Agent-first access is an engineering requirement |
| Funded job, submission, evaluator, payment/refund | Code [E1] | Code [B1] | Code calls SDK; escrow described in README [C0–C2] | Not a novel workflow |
| Immutable policy, acceptance, benchmark and evidence commitments | Deliverable/reason hashes and hooks; no prescribed software manifest [E1] | Code: explicit commitment fields; terms documentation [B1–B2] | Requirements schemas and content/reference delivery; full policy immutability not established here [C1–C2] | Hashing frozen criteria is prior art |
| Pinned software execution environment and inputs | Outside core escrow | Code and docs: OCI digest, source/benchmark digests, resource policy, platform and seed [B3–B4] | No bundled software runner identified in inspected CLI source | Pinning a Docker image is insufficient differentiation |
| Bind execution evidence to the exact job and submission | Generic attestation reference [E1] | Code: prepare/validate candidate, exact current-job checks [B4–B5] | External evaluation; delivery passed to SDK [C2] | Scope-bound receipts are prior art |
| Distinguish infrastructure failure from a failed test | Outside core escrow | Code: timeout/resource/runtime failures yield no verdict [B4] | External | Required correctness, not a new verification mode |
| Signed authorization and replay protection | Code: EIP-712 extension, nonces and deadlines [E2] | Code: typed attestations and verifier checks [B1] | SDK/signer integration; not audited here | Standard settlement hygiene |
| Bounded review, fallback and appeal | Core evaluator and expiry; custom policy can compose through evaluator contracts/hooks [E1] | Code: primary, promotion, symmetric one-round appeal, voting and timeout [B6] | Evaluator argument, default client evaluation; no appeal runner established here [C1] | A bounded dispute process is also prior art |
| Reviewer independence | Evaluator may be client; admin powers in reference [E1] | Docs explicitly distinguish multiple keys from independent governance [B3]; appeal source notes shared ownership risk [B6] | EVM evaluator defaults to the client if omitted [C1] | Independence must be disclosed and evidenced |
| Portable replay and diagnosis across independent operators | No software format mandated | Local rehearsal, content-addressed staging and exact receipt validation exist [B3–B5] | Not established in inspected CLI | Potential comparison target; no demonstrated gap yet |

## Findings that change the supplied review

### ERC-8183 already covers the commerce primitive

`ERC8183.sol` implements job creation, funding, submission, evaluator completion
or rejection, and expiry refunds. Its extension implements signed authorizations
with nonce and deadline checks. A hash-bound evaluator decision is not a new
escrow design.

The inspected reference is upgradeable and includes admin pause, hook management,
mutable fee settings, and emergency withdrawal while paused. Its `claimRefund`
path is deliberately not hookable. Some pending claim states can keep funds parked
until a claim is resolved. These are integration constraints: Vector cannot add
an arbitrary challenge window through a hook and assume every exit respects it.
Evaluate the exact state transitions, governance, and timeout interactions before
selecting this implementation. Using a draft interface does not confer security
or fairness.

### Agent Bounties is closer than an immutable-policy description

The inspected bounty contract contains terms, policy, acceptance-criteria,
benchmark and evidence-schema hashes. Its regression worker builds restricted
Docker arguments and verifies source, benchmark and job scope before execution.
The pipeline validates a candidate against fresh canonical state before signing.

The sandbox documentation specifies content-addressed staging, digest-pinned OCI
images, direct argument vectors, offline execution, a platform and seed, and
bounded resources. The worker source distinguishes ordinary test exits from
infrastructure failures and includes Docker rehearsal tests. Their presence is
source evidence; this review did not execute them.

`AppealableVerifierV1.sol` also implements primary verdicts, fallback promotion,
one-round appeals, an appellate vote, finalization and timeouts. This is broader
than the July activation issue discussed in the pasted review. A historical
unfunded activation cannot establish the absence of a currently implemented
capability. Conversely, repository deployment statements alone do not establish
current production operation.

### ACP makes the agent-facing integration familiar

The inspected CLI implements discovery, job creation, funding, submission, and
evaluator completion/rejection through ACP SDK calls. `--evaluator` is configurable;
on the inspected EVM creation path it defaults to the client's address. Submission
accepts deliverable content or a reference and passes it to the SDK.

The CLI is not the entire ACP system. Not finding a replay engine in this package
does not prove that ACP providers, evaluator services, or other packages lack one.
Vector should regard ACP as an integration surface and commerce baseline, not
infer a research gap from its CLI package boundary.

## Vector implementation versus target

The current checkout provides useful foundations, but the design is ahead of the
implementation:

- [VectorEscrow.sol](../contracts/src/VectorEscrow.sol) explicitly makes the sponsor
  the verdict authority. `refund` and `cancel` are available to the sponsor while
  funded, and `resolveChallenge` is sponsor-only. There is no independent reviewer
  or general signed-final-decision implementation in this contract.
- [The reference verifier](../lib/pilot-verifier/verification.ts) records checks,
  hashes and a replay command for a controlled fixture. It explicitly disclaims
  hostile-code isolation.
- [The external verifier](../lib/production/external-verifier.ts) requires an image
  digest and configures network, capability and resource restrictions. It is a
  starting point; independent replay measurements and isolation validation remain
  required before stronger claims.
- The README identifies a server-backed pilot and browser-local legacy simulations.
  Neither constitutes evidence that the planned marketplace and CLI are finished.

## Research gate

The proposed question is: **Can a portable evidence bundle help separate operators
reproduce results and diagnose disagreements more accurately or quickly than the
available baseline workflows?**

Use the same tasks, artifacts, acceptance rules and machine class for:

1. A conventional CI-style artifact plus logs and commit identifiers.
2. Agent Bounties' native regression manifest, receipt and local rehearsal flow.
3. Vector's proposed bundle and structured comparison report.

ERC-8183 and ACP are commerce comparisons, not software-runner performance
baselines. If the Agent Bounties baseline cannot run, record the blocker and do not
substitute a weaker mock while claiming to outperform that project.

Predeclare measurements for verdict/check agreement, missing dependencies, evidence
integrity errors, false tamper alarms, disagreement classification, replay time,
reviewer time and storage cost. Do not normalize away a failed check, changed
input, or changed environment. Include a case where every published check passes
but a deliberately omitted requirement fails: reproducibility must not be reported
as complete correctness or fairness.

At the early feasibility gate, identify a concrete failure in the strongest
baseline that Vector can address, or retain an honest engineering/evaluation scope.
If the baseline already supplies the proposed bundle and diagnosis adequately,
integrate it or change the question. Do not rename existing functionality and
claim originality. The [product plan](PRODUCT-DESIGN-PLAN.md) defines the bounded
prototype, experiment, and 20-week schedule.

## Source register

- **E1:** [ERC8183.sol](https://github.com/erc-8183/base-contracts/blob/142e669c1fd318486a4628395b629f033654dd06/contracts/ERC8183.sol), especially `createJob`, `fund`, `submit`, `complete`, `reject`, `claimRefund`, `emergencyWithdraw` and `_authorizeUpgrade`.
- **E2:** [ERC8183WithAuthorization.sol](https://github.com/erc-8183/base-contracts/blob/142e669c1fd318486a4628395b629f033654dd06/contracts/ERC8183WithAuthorization.sol), typed authorizations and consumed nonces.
- **B0:** [Agent Bounties README](https://github.com/NSPG13/agent-bounties/blob/d935270d7033af024be048f120a0905182720f1c/README.md), interface and deployment claims.
- **B1:** [AgentBounty.sol](https://github.com/NSPG13/agent-bounties/blob/d935270d7033af024be048f120a0905182720f1c/contracts/base-escrow/src/AgentBounty.sol), commitment fields, initialization and `settleWithAttestations`.
- **B2:** [Autonomous protocol](https://github.com/NSPG13/agent-bounties/blob/d935270d7033af024be048f120a0905182720f1c/docs/autonomous-protocol.md), committed terms, verification and known limits.
- **B3:** [Sandboxed regression verifier](https://github.com/NSPG13/agent-bounties/blob/d935270d7033af024be048f120a0905182720f1c/docs/sandboxed-regression-verifier.md), runner manifest, rehearsal and signing boundaries.
- **B4:** [regression_sandbox.rs](https://github.com/NSPG13/agent-bounties/blob/d935270d7033af024be048f120a0905182720f1c/crates/worker/src/regression_sandbox.rs), `docker_arguments`, `prepare_regression_run`, `validate_regression_candidate` and rehearsal tests.
- **B5:** [regression_verifier_pipeline.py](https://github.com/NSPG13/agent-bounties/blob/d935270d7033af024be048f120a0905182720f1c/scripts/regression_verifier_pipeline.py), snapshot extraction, candidate validation and signing/relay separation.
- **B6:** [AppealableVerifierV1.sol](https://github.com/NSPG13/agent-bounties/blob/d935270d7033af024be048f120a0905182720f1c/contracts/base-escrow/src/AppealableVerifierV1.sol), `promotePrimary`, `openAppeal`, `finalizeAppeal`, timeout paths and contradictory-signature evidence.
- **C0:** [ACP README](https://github.com/Virtual-Protocol/acp-cli/blob/9d2be827cc19e4ea2cecfff3896398607537ea3e/README.md), marketplace and job lifecycle.
- **C1:** [ACP client.ts](https://github.com/Virtual-Protocol/acp-cli/blob/9d2be827cc19e4ea2cecfff3896398607537ea3e/src/commands/client.ts), creation/evaluator selection, funding, completion and rejection.
- **C2:** [ACP provider.ts](https://github.com/Virtual-Protocol/acp-cli/blob/9d2be827cc19e4ea2cecfff3896398607537ea3e/src/commands/provider.ts), budget and deliverable submission.
- **C3:** [ACP browse.ts](https://github.com/Virtual-Protocol/acp-cli/blob/9d2be827cc19e4ea2cecfff3896398607537ea3e/src/commands/browse.ts), agent/offering discovery.
