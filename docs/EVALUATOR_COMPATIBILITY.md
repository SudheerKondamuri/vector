# Evaluator compatibility and upgrades

An agreement of manifest schema 3 or later commits the evaluator package that judges it: id, semantic version and a
digest of every evaluator file (`lib/verification/evaluator-package.json`). Schema 1 and 2 agreements commit none.
This document says what happens when the deployed evaluator differs from the committed one, and how to release a new
evaluator without changing what committed agreements mean.

## Rules

1. **Never substituted silently.** The worker evaluates a criterion with the current code only when
   `lib/verification/evaluator-lineage.ts` records that the current code for that method is the committed release's
   code (only other methods' files changed since). The receipt then carries
   `environment.compatibility = { lineage, committed, executed, criteria }`, naming both evaluators and the basis.
2. **Quarantine, never re-judge.** Where the committed release's code for a method was unsafe or defective, the
   criterion is not run, and not run with newer code either, because newer code can reach a different verdict
   than the one the agreement promised. It is recorded as `execution-error`, code `evaluator-quarantined`,
   cause `adapter-defect`, and the submission goes **unresolved at once**, without retries. It is never a
   participant failure.
3. **Unknown releases are refused.** A committed digest that is neither current nor in the lineage gives
   `evaluator-mismatch` (cause `environment-defect`), unresolved after the retry budget, as before.
4. **Vulnerable code is never restored.** Quarantined releases are not kept runnable. Only their identity and the
   reason they are quarantined are recorded.
5. **Replay follows the executing evaluator.** For a receipt with a compatibility record, `vector evidence replay`
   compares against `compatibility.executed`, the code that actually produced the results.

## Releases

| Release | Digest (prefix) | Compatible | Quarantined |
|---|---|---|---|
| unversioned (schema 1–2) | none | json-schema, artifact-format, csv-columns, patch-applies (one deviation: an adapter programming error now leaves the criterion unresolved instead of failing it) | node-test@1 (results were forgeable), output-match@1 (did not exist) |
| 1.0.0 | 867205979afc | all methods except those quarantined | node-test@1 (forgeable results), output-match@1 (CSV cell order under ignoreOrder; comparison budget failed correct submissions) |
| 1.1.0 revision 1 | 160adcc6bec7 | as 1.0.0 | node-test@1 (the result-signing key was readable; foreign tests counted), output-match@1 |
| 1.1.0 revision 2 | 22bfba03713f | as 1.0.0 | node-test@1 (prototype pollution could alter the signed result), output-match@1 |
| 1.1.0 final | 047e1a0dab69 | all methods including node-test@1 | output-match@1 |
| 1.2.0 | 452d26f46c7e | all methods; output-match@1 except the case below | output-match@1 with `ignoreOrder` and a tolerance (greedy pairing failed valid submissions) |
| 1.3.0 | 3180be871fb8 | all methods (1.4.0 adds methods and changes none) | none |
| 1.4.0 (current; digest in `lib/verification/evaluator-package.json`) | — | adds `repository-tests@1`, `program-output@1` and `score@1` | — |

Releases 1.1.0 revisions 1 and 2 only ever existed in local development stacks; they are listed so no digest is
unknown.

## Recovering a quarantined submission

A quarantined criterion leaves the submission unresolved with cause `adapter-defect`. The existing, committed
procedures apply unchanged:

- The appointed reviewer can declare the verification unrecoverable (a correction with `disposition: "unrecoverable"`, see the corrections endpoint in `docs/VECTOR_COMPETITIVE_API.md`).
  Selection then proceeds under the agreement's committed rules (selection-impact analysis decides whether the
  entry could change the outcome).
- If no valid outcome can be authorized, the committed timeout path ends in the refund kind the agreement names.

**Known consequence (policy note).** A participant whose work was correct may go unpaid on an affected agreement,
because Vector will not re-judge it with code the agreement did not commit. Allowing a migration to the current
evaluator with both parties' consent would be a new policy and needs an owner decision. It is not implemented.

## Releasing a new evaluator

1. Change the evaluator code (`EVALUATOR_FILES` in `lib/verification/evaluator.ts`).
2. Add the current release to `EVALUATOR_LINEAGE` with its digest and a rule per method: `compatible` only where
   that method's code is unchanged by your change, otherwise `quarantined` with the reason.
3. Raise `EVALUATOR_VERSION`.
4. Run `node scripts/evaluator-digest.mjs --write`. It refuses if the version was not raised, if the previous
   digest is missing from the lineage, or if the new digest equals an earlier release.
5. Run `npm run check` and `npm run test:competitive`. CI runs `--check`.
6. Deploy, then **restart every worker**. A worker measures the evaluator modules it has loaded at start and refuses
   to evaluate (`evaluator-mismatch`, "Restart the worker") if the files on disk change underneath it.

Committed manifests are never edited by this procedure: an upgrade changes which criteria can run, never what an
agreement says.

## Fingerprint integrity

Each attempt reads every evaluator file once, hashes those bytes, and writes them to a private read-only snapshot
directory in the worker (`VECTOR_EVALUATOR_SNAPSHOT_DIR`, else the system temp directory). The bounded evaluator process and the
sandbox entry files (harness, runner, reporter) run from that snapshot, so a change to the source tree after
measuring cannot change the code that runs. Code loaded into the worker process itself (adapters, engine) is
measured once at start; every attempt compares it with the files on disk. The remaining window is the moment
between the worker importing its modules and measuring them at start; restarting workers after an upgrade (step 6)
covers it.

In a container whose sandboxes run on the host's Docker daemon, the snapshot directory must be a host directory
mounted at the same path, because Docker resolves bind-mount sources on the host (`docker-compose.yml` does this).
