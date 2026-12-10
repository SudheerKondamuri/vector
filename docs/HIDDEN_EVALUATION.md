# Verification commitments and hidden evaluation

Applies to agreements committed with manifest `schemaVersion: 3`. Agreements of schema 1 and 2 keep their original semantics. They carry no verification block, and none is ever added to them.

## What a schema 3 agreement commits

The `verification` block of the manifest (`lib/competitive/commitment.ts`) binds:

| Field | Meaning |
|---|---|
| `evaluator` | `{ id, version, digest }` of the evaluator package: SHA-256 over the files listed in `lib/verification/evaluator.ts` (`EVALUATOR_FILES`). |
| `environment.pure` | The bounded Node process that runs adapters which never execute submitted content (192 MiB heap, 10 s). |
| `environment.sandbox` | For criteria that run submitted code: the Docker image pinned by digest, `network: "none"` and the resource limits (`SANDBOX_LIMITS` in `lib/verification/profile.ts`). Null when no criterion executes code. |
| `dependencyPolicy` | `committed-files-only@1`: evaluation uses only the committed materials, the artifact and the evaluator. Nothing is installed or downloaded. |
| `criteria[]` | Per criterion: method, SHA-256 of its canonical configuration, the materials it reads, and which of them are hidden. |
| `hiddenMaterials[]` | Name, SHA-256 and size of every hidden input. |

Commitment is refused (409 `verification-commitment`) when:
- a criterion executes code but the deployment has no digest-pinned sandbox image;
- a hidden input is working material (for example the base files of a patch);
- a hidden input is used by no criterion;
- a hidden test file is not an ES module (`.mjs`);
- an expected-output file does not parse.

## What the worker enforces

Before evaluating a schema 3 submission, the worker (`lib/competitive/jobs.ts`) runs these checks:
- It computes the digest of the evaluator files it actually runs and compares it with the commitment.
- It recomputes each criterion's configuration digest.
- It uses the committed sandbox image, not the deployment's current setting.
- It checks every material it reads against the manifest digest, as for older schemas.

A mismatch is an environment or material defect: the criterion is recorded as `execution-error` with cause `environment-defect` or `evaluator-config-defect`, and stays unresolved after the retry budget. It is never recorded as the participant's failure. The operator must run the committed evaluator, then retry.

`lib/verification/evaluator-package.json` holds the digest the web process seals into new agreements. `tests/unit/verification-commitment.test.ts` fails when it is stale. Regenerate it with `node scripts/evaluator-digest.mjs --write`. Bump `EVALUATOR_VERSION` when a change can alter a result.

## Hidden material

Sponsors upload an input with `X-Vector-Input-Visibility: hidden`. Only evaluation material may be hidden: the test files of `node-test@1` and the expected output of `output-match@1`.

| Guarantee | How |
|---|---|
| Fixed before participation | Hidden bytes are inputs like any other: sealed by the input guard trigger when the manifest is committed, and bound by SHA-256 in the manifest. Updates and deletes are refused by the database. |
| Never served to participants | Participant downloads refuse hidden inputs (404). Participant evidence exports omit their bytes and list them in `withheldInputs`. `vector task download` skips them and reports `hiddenInputs`. |
| Feedback limited to counts | Receipt version 3 reduces each criterion that used hidden material to status, cause, metric and counts. It drops test names, mismatch locations and log lines for that criterion. The full results and logs go to a restricted record (`vector_competitive_restricted_evidence`). The receipt binds that record by digest. Only the sponsor and appointed reviewers can read it. |
| Hidden tests not on the sandbox disk | The harness passes hidden test sources on stdin to `sandbox-runner.mjs`. An in-thread module hook serves them from memory. All test files are fetched through one root module before any module is evaluated, so every hidden source is loaded before submitted code runs. |
| Introspection blocked | In the pinned Node 25.9 image, the permission model denies the inspector, `process.binding`, reads outside `/work/src`, and `/proc`. The runner also disables `v8.getHeapSnapshot`, `v8.writeHeapSnapshot` and `v8.queryObjects`. Verified by `tests/unit/verification-sandbox.test.ts` against the real image. |

## Residual exposure (not eliminated)

- **Same-process code.** Submitted code runs in the same process as the tests. It sees the arguments the tests pass to it, including callbacks, whose source `Function.prototype.toString` returns. It can learn pass or fail.
- **Probing.** Each submission reveals pass or fail and counts for hidden criteria. Repeated probing is bounded only by the agreement's participation terms (reservation limits and cooldowns, policy U-8). Sponsors who rely on hidden tests should set them.
- **Integrity, not correctness.** A digest proves the material did not change. It does not prove the hidden tests are correct or fair.
- **Container isolation.** It is not a hardware boundary (see `docs/SANDBOX_HARDENING.md` once Milestone 2.6 lands).

## Replay

`vector evidence replay-competitive` checks the receipt's evaluator against its own build (`evaluator-package.json`). It refuses a different evaluator unless `--allow-evaluator-difference` is given, and the result then reports `evaluator.matches: false`.

| Bundle | What is replayed |
|---|---|
| Participant | Criteria that need withheld hidden material are reported in `notReplayed` and `withheld`, never as reproduced. |
| Sponsor or reviewer | Hidden material and the restricted record are included. The replay checks the sealed results, then the full results against the restricted record (`restrictedVerified: true`). |

A mismatch exits with code 7. The error names each criterion with its recorded and replayed result, so it can be cited in a `replay-mismatch` evidence correction. Replay is independent only when someone other than the original worker runs it, on materials they obtained themselves. The same worker repeating its own run proves nothing new.
