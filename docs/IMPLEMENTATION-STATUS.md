# Vector implementation and validation status

Date: 2026-10-14. Scope: the invite-only software-work first release in
[the product plan](PRODUCT-DESIGN-PLAN.md).

## Delivered application

The canonical application is implemented and locally runnable: invited accounts,
email/session recovery, signed wallet profiles and revocable API tokens; immutable
tasks and exact reviewer consent; funded reservation; one idempotent final patch;
restricted verification with bounded recovery; portable evidence/replay/compare;
sponsor proposals, challenge, primary/backup adjudication and terminal timeout;
wallet signing, broadcast recovery and canonical payment confirmation.

The cream/purple/lime interface displays real persisted records. Legacy page routes
redirect into the workspace; legacy non-account APIs return HTTP 410. The earlier
sponsor-controlled escrow remains historical source/test material. The current
application uses `VectorPolicyEscrow` and its separately budgeted reviewer fees.

PostgreSQL stores private artifacts/evidence in the transactional application
payload. The supervising worker is separate from the web; execution runs in a
restricted container without signing or application credentials. A local setup
utility creates persistent services, contracts, a pinned image and one operator,
without sample tasks/agents or overwriting prior configuration.

The final evidence root freezes before the agent's on-chain submission. Upload,
verification completion and on-chain commitment must all leave enough time before
the submission cutoff. Later reviewer decisions export separately from the frozen
verification bundle. Both the interface and operating docs disclose that lifecycle.

## Latest project rebuild

The landing page and operational workspace have been rebuilt around the documented
software workflow. Overview shows role-specific next actions and deadlines; Tasks,
Evidence, Escrows, Reviews, Activity and Settings have dedicated navigation. Task creation
previews exact funding totals, participant disclosures and the fixed schedule.
Authentication, invitations, wallet/network setup and external-agent access have
complete onboarding flows.

Task sections now have stable links, chronological policy deadlines, visible
baseline attempts and safe transaction recovery. The dedicated evidence workspace
supports attempt/check/metric/log inspection, authenticated exports, replay import
and attributed comparison records that survive reloads. Complete history exports
retain every task event; the bounded recent feed no longer limits exports. Confirmed
attestations, proposals, challenges and review decisions now produce readable
activity, with confirmation withdrawals and restorations retained in the audit.

The account service, transactional storage, restricted adapter and settlement
policy are reused as specified by the plan. The earlier marketplace UI and
sponsor-controlled settlement do not drive the current application.

The CLI now covers invited account registration/login, email verification and
recovery, scoped credentials, signed participation profiles, directory lookup,
task creation/posting and reviewer consent as well as every escrow, submission,
proposal and review operation. Signing remains external. Local setup provides a
persistent SMTP inbox, and an email-only upgrade preserves the existing installation.
Browser briefs survive settings navigation and reloads; duplicate actions are
locked. New manifests and consent records preserve reviewer conflict disclosures.
Terminal settlement displays the actual reward recipient, paid reviewer fees and
unused-fee refund from confirmed contract state.

The reported missing `lucide-react` vendor chunk came from two development servers
sharing compiler output. Development now uses `.next-dev/PORT`, while production
uses `.next`. The running app has been restored to the normal 3,600-second policy
hour after the separately committed accelerated demonstration.

The final source passed scoped lint, TypeScript and a fresh production Next build.
One bounded live CLI workflow and a focused rendered review replaced repeated
suite runs. The current CLI record covers four actual registrations and SMTP
verification, profiles, task posting, consent, real pinned-container execution,
same-host replay and seven confirmed transactions through release. All 35 checks
passed; the agent received 10 Test USDC and unused review fees returned 2 Test USDC.
The evidence bytes stayed unchanged after settlement. The demonstration waited
through its committed challenge interval without changing chain time.

The current UI record covers desktop and mobile account/workspace/task/evidence/
review/settlement/history pages, authenticated downloads, draft restoration and
loading/empty/error/partial/permission states. Browser interception was confined
to loading and credential-service failure presentation. Scoped accessibility scans,
keyboard focus and overflow checks passed. This is a bounded review, not a rerun
of the earlier complete regression suites or an independent replay study.

Current records:

- [Live CLI workflow and original interrupted-task recovery status](validation/current-cli-workflow.json)
- [Current runtime, normal deadline policy and production build](validation/current-runtime.json)
- [Rendered review, screenshots and scope](validation/ui-final/evidence.json)
- [Final terminal distribution](validation/ui-final/payouts-mobile.png)
- Private demonstration sign-in details: `.vector/demo-access.txt`

An earlier normal-policy demonstration was interrupted by the app restart after
upload, before on-chain submission. Its immutable task remains visible; a local
watcher is scheduled to confirm the no-submission refund after its original cutoff
and update the linked CLI record. No deadline, artifact or chain history is rewritten.
Existing application container images predate the final source; rebuild them from
this checkout for a container deployment. The production build in `.next` is current.

## Earlier executed validation

| Check | Result and scope |
| --- | --- |
| Lint and TypeScript | Passed on the earlier baseline; latest rebuild also passed TypeScript and scoped lint |
| `npm run check` | 407 Vitest checks in 25 files and 4 historical Node tests passed; actual subprocess checks required execution outside the development sandbox |
| Production Next build | Passed; workspace first load 128 kB in the recorded build |
| Foundry | 31 checks passed, including 28 canonical policy checks and a populated 4,096-call conservation invariant |
| Full local workflow | PostgreSQL + real HTTP/CLI + pinned containers + Anvil: release, failed-check refund, challenged reviewer release and total outage timeout; 27 confirmed transactions across 4 tasks |
| CLI | 10 commands exercised in the actual workflow; native Node startup, strict requests and retry/error behavior tested |
| Verifier execution | 35 checks and 15 metrics; original/replay agreement, wrong-output failure, tamper rejection and actual isolation/cleanup probes |
| Browser | 10 desktop/mobile cases passed on the earlier UI: real account/profile/token/draft/consent/download flows plus separately mocked settlement-display boundary regressions; rebuilt UI not rerun |
| UI checks | Landing/auth/task axe A/AA scans passed; keyboard focus and overflow checked; desktop/mobile screenshots inspected |
| Backup/restore | Actual AES-256-GCM scripts restored 3 schemas, 8 tasks and 8 evidence bundles into a new test database with exact payload/commitment/history hashes; native storage accepted them; bad passphrase/tampering rejected before restoration |
| Running local app | Health, PostgreSQL/worker readiness and verified operator login passed at `http://127.0.0.1:3000`; no task records seeded |
| Local setup | Fresh persistent PostgreSQL/Anvil, verifier build, migrations/contracts and one verified operator provisioned successfully |
| Dependency audit | Production dependency audit reports 0 advisories; Vitest/coverage tooling updated to 4.1.11; 5 remaining dev-only lint/glob advisories have no supported fix in the pinned chain |
| Compose configuration | Validated with synthetic production settings; no public deployment implied |

Recorded artifacts:

- [Check summary](validation/checks.json)
- [Dependency audit scope and remaining dev-tool advisories](validation/dependencies.json)
- [Running local app readiness and operator login](validation/local-ready.json)
- [HTTP/CLI/worker/chain execution record](validation/local-workflow.json)
- [Encrypted restore record](validation/local-backup.json)
- Browser screenshots/traces in ignored `test-results/` and `playwright-report/`
- Full disposable evidence bundles in `/tmp/vector-workflow-smoke/`

Repeatable commands live in `scripts/vector-workflow-smoke.mjs`,
`scripts/vector-evidence-smoke.mjs` and `scripts/vector-backup-smoke.mjs`. Their
local database/chain guards prevent aiming these exercises at ordinary production
resources. They use synthetic accounts, not independent human reviewers.

## Acceptance evidence remaining

The [acceptance brief](PRODUCTION-ACCEPTANCE.md) requires more than implementation
checks. No criterion is silently marked fully complete where external evidence is
missing.

| Criteria | Current evidence | Remaining requirement |
| --- | --- | --- |
| AC-001–AC-003 | Identity/access, manifest/hash, reviewer consent, funding/reservation/cutoff/idempotency and actual runner isolation tests | Independent deployment/security review and clean-environment input retrieval beyond the recorded local setup |
| AC-004 | Actual CLI/API loop with a separate wallet signer and stable retries | Demonstration by an independently operated AI-agent runtime solving the task |
| AC-005–AC-006 | Restricted intake, actual container probes, cleanup/resource bounds, pass/fail/inconclusive, lease/retry/deadline tests | Broader hostile-workload assurance before public code intake; public intake remains deferred |
| AC-007 | Export integrity, trusted-root tamper rejection and replay through separate disposable containers | Two separately operated clean hosts and independent human replay study |
| AC-008–AC-010 | Policy/state-machine/signature/deadline/fee tests, invariant and real local settlement paths | Independent reviewer exercise and external contract review |
| AC-011 | Local confirmation/reorg/recovery tests, backup restore and browser journeys | Actual Base Sepolia deployment and delayed-event/reorg/restart exercise on that deployment |
| AC-012 | Source-backed prior-art review and frozen research method | CI/Agent Bounties/Vector comparative corpus, raw measurements, reviewers and go/no-go research record |

Base Sepolia runtime configuration is implemented, but real deployment requires
an operator wallet, testnet funding, RPC, token/contract configuration and SMTP.
No mainnet readiness, universal software correctness, reviewer honesty, academic
novelty or complete accessibility audit is claimed. Automated scans cover only
part of accessibility; the recorded keyboard/visual checks supplement them.

## Run and operate

`npm run setup:local`, `npm run dev` and `npm run worker` prepare and run the local
application. The operator credentials are in ignored `.vector/local-access.txt`.
Configure SMTP to invite additional people and deliver verification/recovery emails.
Use [operations](OPERATIONS.md) for restart, production settings and recovery.
