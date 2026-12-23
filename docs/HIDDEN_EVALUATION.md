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

Sponsors upload an input with `X-Vector-Input-Visibility: hidden`. Only evaluation material may be hidden: the test files of `node-test@1` and `repository-tests@1`, the expected output of `output-match@1`, the cases of `program-output@1`, and the input, scorer and data of `score@1`.

What submitted code can read differs by method:

| Method | Hidden file | Can submitted code read it while it is checked? |
|---|---|---|
| `repository-tests@1`, `node-test@1` | test files | Yes. Tests run beside the code they test. |
| `program-output@1` | standard input | Yes, it is what the program is given. |
| `program-output@1` | expected output | No. It never enters the sandbox. |
| `score@1` | scorer and its data | No. The scorer runs in a second sandbox that never holds submitted code. |

Nothing read that way can leave the sandbox: it has no network, and participants receive counts only, never the output of a check that uses hidden files.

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
- **Guessable material (fixed for new agreements, manifest schema 4).** Schema 3 manifests carry each hidden file's plain SHA-256 and size, and a small or predictable hidden file (a short expected output) can be confirmed offline by hashing guesses. From schema 4 a hidden input appears in the manifest and in evidence receipts only as `commitment = HMAC-SHA256(salt, bytes)` under scheme `hmac-sha256-salted@1`, with a 32-byte random salt per input. The salt is written once in the commitment transaction (`vector_competitive_hidden_salts`, immutable, only for hidden inputs of a sealed agreement) and returned only to the sponsor and appointed reviewers, in their replay bundles as `hiddenSalts`. The worker opens the commitment against the stored bytes before every evaluation (`input-integrity`, unresolved, otherwise); replay does the same with the bundle's salt. Size is no longer published either. Schema 3 agreements keep their plain hashes, since rewriting a committed agreement is not allowed: their hidden material stays guessable if it is small.
- **Integrity, not correctness.** A digest proves the material did not change. It does not prove the hidden tests are correct or fair.
- **Container isolation.** It is not a hardware boundary (see `docs/SANDBOX_HARDENING.md` once Milestone 2.6 lands).

## Result integrity (node-test@1, evaluator 1.1.0)

Submitted code runs in the same Node process as the committed tests, so anything that process prints can be forged. Until evaluator 1.0.0 the harness read the counts from the TAP summary on stdout, and a failing submission could print `# pass 1` / `# fail 0` and exit with code 0 to be reported as passed. Since 1.1.0:

- The counts come only from a trusted reporter (`lib/verification/sandbox-reporter.mjs`) that counts the test runner's own `test:pass`/`test:fail` events and ends with `VECTOR-RESULT <json> <hmac>`. The harness creates a 32-byte key per run, passes it to the runner on stdin and accepts only a line whose HMAC verifies. A forged line, a replayed one from another run, or a rewritten one is ignored; no verified line means the submission failed.
- The runner arms the reporter and waits until node:test has invoked it before loading any test file, so submitted code cannot become the reporter's first (signing) invocation. Later invocations sign nothing.
- The `node:test`, `node:assert` and `node:assert/strict` exports are frozen before tests load, so submitted code cannot replace `assert.equal` or `it` (including through `module.syncBuiltinESMExports`).
- Only tests declared in the committed test files count (each test event names its declaring file); tests the submission declares are reported as `foreign` and ignored. The signed line also records whether every committed test file finished loading and which produced no result; either makes the run a failure.
- The reporter captures `createHmac`, the Hmac methods, `JSON.stringify`, `String.prototype.slice` and the Set methods as values when it loads, so swapping `node:crypto` exports later cannot reach the key. It reads event fields only as own data properties and builds the signed body by string concatenation from counters (strings are quoted with `JSON.stringify` on primitives, which never consults `toJSON`), so inherited `toJSON`, `skip`/`todo` getters or Array index setters cannot change what is signed. `Readable.prototype.read` and `push`, through which node:test delivers events, are locked before tests load.
- If the reporter never starts, the runner prints a setup-failure marker signed with a capability only the runner holds, before any submitted code runs, and the result is an infrastructure error, not a participant failure. A submission cannot obtain that capability, so it cannot turn its own failure into an unresolved result.
- Public and hidden tests both use this path.

Tested against the real container in `tests/unit/verification-sandbox.test.ts`: forged summary with early exit and from an exit handler, assertion/test export swap, reporter replay with a fake event source, a forged result line, key theft through a swapped `node:crypto` export, a patched event stream, submission-declared tests with the committed file prevented from loading, a forged setup-failure marker, and a correct submission that floods its log.

The declaring file of a test is taken from the test runner's call-site metadata, which submitted code can spoof (for example with a `sourceURL` comment). That can only add passing tests: a committed test that fails still counts as a failure, and the runner (not the reporter's input) records whether the committed files loaded.

Not eliminated: code in the test process shares the tests' JavaScript realm. A submission can still return values crafted to satisfy weak assertions (for example `==` comparisons), observe the test inputs, or interfere with test-specific globals the committed tests rely on. Sponsors who need stronger guarantees should commit strict assertions or use an output-comparison criterion. Older schema 3 agreements committed to evaluator 1.0.0 no longer match this build's evaluator digest and become unresolved (infrastructure) rather than being evaluated by different code; none exist outside disposable local stacks.

## output-match@1 comparison budget (evaluator 1.2.0)

Comparison work depends only on the committed expected output: the artifact must have the same lengths, and the walk follows the expected structure. With `ignoreOrder`, each expected item may be compared with every actual item, so the worst case grows with the square of the list length. Commitment refuses an expected file whose worst case exceeds 2,000,000 comparison steps (roughly 1,400 unordered scalars, or 2,000,000 ordered values) and validates the file in the criterion's own deliverable format. If the budget is exceeded during evaluation anyway, the criterion is unresolved with cause `evaluator-config-defect`, never a participant failure. CSV with `ignoreOrder` compares data rows as a multiset but keeps each row's cells in column order.

## Sandbox controls

Every node-test@1 run uses `docker run` with `--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--user=65534:65534`, `--pids-limit=64`, `--memory=384m` (no swap), `--cpus=1`, `--ulimit=nofile=128:128`, size-limited `nosuid,nodev` tmpfs work and `noexec` tmp directories, `--pull=never` with an image pinned by digest, only `TZ` in the environment, and `--rm` (an outer timeout force-removes the container). Inside, the test process runs under the Node permission model (reads only `/work/src/*` and the two trusted entry files, no writes, child processes, workers, addons or inspector), a 192 MiB heap, a committed wall-clock limit and a 64 KiB output cap. Host output is capped at 256 KiB. Adversarial tests cover network, writes, outside reads, child processes, time and memory exhaustion, heap snapshots, hidden-test access, environment secrets and non-root identity.

**gVisor (milestone 2.7): not evaluated.** `runsc` is not installed on the development host, and installing it requires root and a Docker daemon configuration change, which is outside what this work may do on the owner's machine. No benchmark was run and none is reported. The runner keeps one boundary (`ISOLATION_FLAGS` plus `--runtime` is the only change needed), so an operator can evaluate it with `docker run --runtime=runsc` once installed.

## Replay

`vector evidence replay-competitive` checks the receipt's evaluator against its own build (`evaluator-package.json`). It refuses a different evaluator unless `--allow-evaluator-difference` is given, and the result then reports `evaluator.matches: false`.

| Bundle | What is replayed |
|---|---|
| Participant | Criteria that need withheld hidden material are reported in `notReplayed` and `withheld`, never as reproduced. |
| Sponsor or reviewer | Hidden material and the restricted record are included. The replay checks the sealed results, then the full results against the restricted record (`restrictedVerified: true`). |

A mismatch exits with code 7. The error names each criterion with its recorded and replayed result, so it can be cited in a `replay-mismatch` evidence correction. Replay is independent only when someone other than the original worker runs it, on materials they obtained themselves. The same worker repeating its own run proves nothing new.
