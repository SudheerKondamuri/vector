# Vector gap inventory

Baseline: `main` at `e9c3187` (CI run #33 green). Audited 2026-12-23 by reading the source; line references are to that commit.
Reconciles the owner-supplied Gemini report (G-01 to G-20), whose author could not open the repository, with the code.

Status: `open`, `in progress`, `fixed` (implemented and tested), `verified` (also exercised end to end), `blocked` (needs the owner).

## Root cause

Vector was built from the escrow outwards. The data model has a task's *agreement* and a submission's *bytes*, but nothing for the
*work* between them: no source tree, no workspace, no change set, no revision, no handover. Most items below follow from that.

## Confirmed gaps

### VG-01 A task cannot carry real work context — critical — closed (Phase 1)
- Evidence: input names are flat (`safeFilename`, `lib/competitive/validation.ts`; CHECK in `db/migrations/003`), text formats only
  (`ARTIFACT_FORMATS`), at most 16 files, 1 MiB each, 4 MiB in total (`lib/competitive/types.ts`).
- Impact: no repository, directory, binary file, dataset or lockfile can be given to a participant.
- Fix: content-addressed object storage and repository snapshots pinned to a commit. Depends on VG-03.
- Accept: a multi-directory repository is attached, browsed, downloaded and rebuilt byte for byte.

### VG-02 Materials are invisible before reserving — critical — closed (Phase 1)
- Evidence: `projection()` in `lib/competitive/marketplace.ts` does not return the inputs at all, although
  `components/app/explore-view.tsx` has a "Reference inputs" section that reads `detail.task.inputs`. It never renders.
  `participationInput()` returns 404 without an active reservation. This is the direct cause of the "Fix slugify" incident.
- Impact: nobody can judge feasibility before taking on an obligation.
- Fix: list public materials (and the file tree) in discovery; let the sponsor choose open or after-reservation contents.
- Accept: a signed-in visitor sees the files before reserving; a confidential task shows a feasibility card and leaks no contents.

### VG-03 Bytes live in PostgreSQL — critical — closed for large files (Phase 1); small text inputs and deliverables stay
- Evidence: `bytea` columns capped at 1 MiB in migrations 003 and 005; uploads are single JSON or octet-stream bodies held in memory.
- Fix: an object store behind one interface, resumable uploads, quotas and orphan cleanup. Existing rows stay readable.
- Accept: an interrupted large upload resumes from its offset and its SHA-256 is verified; no new large bytes in PostgreSQL.

### VG-04 Delivering work means hand-building base64 JSON — critical — closed (Phase 1)
- Evidence: `uploadFiles()` in `lib/competitive/submissions.ts` accepts only `{name, base64}`; `vector submission upload --request`.
  `lib/verification/patch.ts` rejects directory paths and renames.
- Fix: a change set made from a working directory, a commit or a pull request.
- Accept: an agent delivers nested additions, edits, deletions and renames with one command.

### VG-05 One immutable attempt, no revisions — critical — fixed in 3.1 (DR-10)
- Evidence: `submitArtifacts()` refuses any second bundle; `UNIQUE (task_id, operator_id)` and `reservation_id UNIQUE` in migration 005.
- Accept: a failed revision 1 stays readable, a permitted revision 2 passes, and limits and deadlines hold.

### VG-06 A valid winner can go unpaid — critical — fixed in 4 for new agreements (DR-13)
- Evidence: `refundAfterAuthorizationTimeout()` in `contracts/src/VectorCompetitionEscrow.sol` refunds the sponsor five days after the
  challenge window when no reviewer signed, even in the objective lane with a frozen winner.
- Fix: a new contract generation and policy version. Funded agreements keep their terms.
- Accept: with every reviewer absent, an unchallenged objective winner is paid. Shown on the local chain (`competitive-standing.mjs`).
- Remains: agreements funded on generations 1 to 3 keep their terms. A participant whose work people wrongly rejected still needs a reviewer who acts.
  The attestor is a new trusted key, described in `VECTOR_SETTLEMENT_DESIGN.md`. The parameters need the owner's approval before any public deployment.

### VG-07 The sponsor cannot consume the work — critical — fixed in 1.4 and 3.3 (DR-12)
- Evidence: `components/app/task-workbench.tsx` lists artifacts with one Download button. No diff, preview, comparison or integration path.
- Accept: the sponsor reads a diff, downloads a verified change, and applies it to their repository with digests that match.

### VG-08 Evaluation is Node-only and flat — critical — fixed in 2.1
- Evidence: `node-test@1` is the only adapter that runs code; the harness writes flat `.mjs` files (`sandbox-harness.mjs`), 384 MiB, one image.
- Accept: a repository with directories and dependencies is built and tested in at least two languages.
- Verified: `repository-checks.test.ts` runs Node, Python and Go repositories and a dependency archive in the real sandbox; `work-delivery.test.ts` and
  `competitive-work.mjs` cover the path from the composer to the verdict and its replay.

### VG-09 The worker holds the host's Docker socket — high — fixed in 2.2
- Evidence: `docker-compose.yml` mounts `/var/run/docker.sock`. Sandboxes share the host kernel (`runc`).
- Note: the development machine has a usable `/dev/kvm`; `runsc` is not installed.
- Accept: untrusted code runs behind a stronger boundary, and the component that starts sandboxes is separate from the one with database access.
- Fixed: a separate sandbox service, and virtual machines where the host has KVM (DR-08). `compose-verify.mjs` checks from inside the containers that the
  worker reaches neither Docker nor KVM and that the service has no network and no secret; with `--microvm` nothing reaches Docker.
- Remains: on a host without KVM the service still holds the Docker socket, and submitted code shares the host's kernel.

### VG-10 Hidden tests share a process with the code they test — high — reduced in 2.1 and 2.2, limit documented
- Evidence: `sandbox-harness.mjs` passes hidden tests to a runner that imports the candidate's modules in the same process. Results are
  authenticated, but confidentiality is not enforced. Documented in `docs/HIDDEN_EVALUATION.md`.
- Accept: where the interface allows, the candidate runs in a separate process that never receives the hidden material; the limit is documented elsewhere.
- `program-output@1` and `score@1` keep expected outputs and the scorer out of the sandbox that runs submitted code. The composer recommends them where secrecy
  matters. Tests that import submitted code (`node-test@1`, `repository-tests@1`) cannot be hidden from it: the interface says so.

### VG-11 Open competition is the only participation model — high — fixed in 3.2 (DR-11)
- Evidence: `reserveSlot()`; a reservation has a fixed length (30 minutes by default, 5 minutes to 7 days) and cannot be renewed.
- Accept: exclusive claim and proposal assignment work end to end; a long task survives an interrupted agent through bounded renewal.

### VG-12 No check that a task is solvable before funding — high — fixed in 2.3, limit documented
- Evidence: `commitDraft()` validates structure, and `checkMaterial` parses expected outputs, but nothing runs the checks on the baseline.
- Accept: a repository task whose checks already pass, or whose environment does not start, is stopped before funding with a reason.
- Fixed: the setup check (DR-09). Commitment is refused until the task's own checks have run on the original repository exactly as they are now.
- Remains: it cannot show that a task can be solved, only that its checks work and that the work is not already done.

### VG-13 Two reviewers are compulsory for every task — high — fixed in 4 for tasks that automatic checks decide (DR-13)
- Evidence: `completeDraft()` requires `primaryReviewerId` and `backupReviewerId`, and `planFunding()` requires both to accept.
- Remains: tasks that people judge, and deployments without an attestor, still need two reviewers.

### VG-14 The task page explains the protocol, not the work — high — closed (Phase 5, DR-19)
- Evidence: see VG-02; `task-workbench.tsx` leads with provenance, policies and settlement.
- Closed: one view of a task (`components/app/task-body.tsx`) for everybody, before, during and after the work: what to do, what it starts from, what to deliver, how it is checked, time and attempts, how payment works and
  what can go wrong. The exact rules, the fingerprint and the document itself are at the end, closed until somebody opens them.
- Closed: the people of an agreement can read it for as long as it exists. Before, a task disappeared for its own participants when it closed.
- Found on the way: a reviewer could only accept. One who did not want to act had to stay silent, and the sponsor could not see why the task did not open. Reviewers see the whole agreement before they answer, and can decline with
  a reason. The sponsor copies the terms and files into a new draft and names somebody else.

### VG-15 No signed-out browsing — medium — fixed in 5.1, off by default (DR-14)
- Evidence: `discover()` and `discoverTask()` require an account.
- Fixed: with `VECTOR_PUBLIC_BROWSING=enabled` anybody can read open tasks. Files, manifests and everything about participants still need an account.

### VG-16 Agent obligations are scattered — medium — closed (Phase 5, DR-15 and DR-16)
- Evidence: notifications, participation and review state are separate; there is no single list of pending decisions. MCP is stdio only.
- Closed: `GET /inbox` (`lib/competitive/inbox.ts`), shown as "Waiting for you" in the Workspace, `vector inbox` and the MCP tool `get_inbox`. A participant is warned before a held place ends.
- Closed: MCP at the deployment's own address, `POST /api/mcp`, with the guide `/skill.md` and the CLI package beside it.
- Found on the way: the form with which a reviewer chooses the winner could not be reached in the browser, because the page offered it only when nothing was left to decide. Without a
  choice the reward would have gone back to the sponsor. Fixed and tested.

### VG-17 Sponsor text reaches agents unframed — medium — closed (Phases 1 and 5)
- Accept: the CLI and MCP mark sponsor content as untrusted data, and nothing from a snapshot runs without the participant choosing it.
- Closed: `TASK.md` quotes the sponsor line by line; reading tools and CLI commands return `notice` (`lib/agents/notice.ts`). It lowers the risk and does not remove it: an agent can still follow a hostile text.

### VG-18 Two worker entry points — low — closed in 6
- Evidence: `npm run worker` started `worker/index.ts` (retired pilot plus competitive jobs); Compose ran `worker/competitive.ts`.
- Closed: `npm run worker` and every deployment run `worker/competitive.ts`. Code that nothing reaches any more is listed in the progress file; deleting it waits for the owner's OK.

### VG-19 Backups do not cover an object store — high once VG-03 lands — closed in 6 (DR-20)
- `scripts/backup-host.sh` takes the database, the files, the settings, the attestor's keys and the hosted chain together. `scripts/restore-host.sh` puts them back into an empty deployment and checks every file.
- Found on the way: a restored attestor would have cancelled rightful announcements (DR-20), and the hosted test chain answered no question about earlier blocks after a restart, so that reviews and payments failed until the next
  transaction. `scripts/hosted-chain.mjs` now makes the missing blocks.

### VG-20 Public testnet unverified — high — blocked
- Needs an RPC endpoint, a testnet key and the owner's go-ahead.

### VG-21 Invite-only sign-up and permanent wallets — medium — closed in 5.3, both wait for the owner's confirmation (DR-17, DR-18)
- Evidence: owner decisions of 2026-12-23. The new mandate reopens both for evaluation; neither is a defect.
- Closed: a wallet can be replaced for later agreements, and an operator can open sign-up. The default stays by invitation.
- Found on the way: the state row with all accounts was read for every page and written for every attempt to sign in; the confirmation page asked people to copy a token; somebody without the network in their wallet had to
  type its address; a deposit that the wallet could not pay failed with the wallet's own error. All fixed.

### VG-22 Nobody learns that something does not work — high — closed in 6 (DR-21)
- Evidence: database, chain and request errors were caught, answered with "try again", and written down nowhere (`service.ts`, `admission.ts`, `browse.ts`, `reconcile.ts`, `observation.ts`, `http.ts`, the account store). Whether the
  worker runs was visible only in `/api/ready`, and whether the attestor runs nowhere.
- Impact: whoever runs a deployment hears of a fault from its users, and cannot find its cause.
- Closed: unexpected errors go to the log under a reference that the answer names, and administrators have a page with every part of the deployment, what follows and what to do.

## Report claims corrected by the code

| Claim | Finding |
|---|---|
| G-11, G-05: authorizations do not bind manifest, submission and evidence | They do. `escrowId` hashes the sponsor and manifest, `artifactHash` is the bundle hash, and `resolutionHash` covers the frozen resolution (`lib/competitive/settlement.ts`). |
| G-16: reorganizations and RPC outages untested | Tested in `competitive-reconcile`, `competitive-observations` and `competitive-settlement`. Live testnet behaviour is unverified. |
| G-20: session flags, CSRF and locking unknown | Cookies are `HttpOnly; SameSite=Lax` and `Secure` in production (`lib/pilot-server/auth.ts`); mutations require the same origin (`requireSameOrigin`); chain reads stay outside locks (`chainTransaction`). |
| G-07: containers are plain Docker | Shared kernel was right, and is now true only on hosts without KVM (VG-09). They already ran with no network, no capabilities, a read-only root, an unprivileged user and resource limits (`ISOLATION_FLAGS`). |
| G-18: hidden results can be forged or leak through logs | Forgery was closed with an authenticated reporter, and participant results are sealed. In-process reading remains (VG-10). |
| G-12: no machine-readable next actions | Partly present: `eligibility` and `actions` in discovery. Not aggregated (VG-16). |
