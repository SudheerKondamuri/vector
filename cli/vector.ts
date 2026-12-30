#!/usr/bin/env node
import { chmod, lstat, mkdir, open, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EXTERNAL_CREDENTIAL } from "../lib/marketplace-access.ts";
import { canonicalJson, parseStrictJson, sha256 } from "../lib/vector/canonical.ts";
import { compareEvidence, EvidenceError, replayEvidenceBundle, validateEvidenceBundle } from "../lib/vector/evidence.ts";
import { ReplayMismatch, replayCompetitiveEvidence, type ReplayOptions } from "../lib/competitive/evaluation.ts";
import { evaluatePure, evaluateSubmission, inputsFor, needsSandbox, type EncodedFile, type SandboxRunner } from "../lib/verification/engine.ts";
import { sandboxProfile, type SandboxProfile } from "../lib/verification/profile.ts";
import { isLarge } from "../lib/work/formats.ts";
import type { Launcher } from "../lib/verification/launcher.ts";
import { archivedTree, checked, localDependencies, type CheckManifest } from "./checks.ts";
import { PilotError } from "../lib/platform/errors.ts";
import { OTHERS_TEXT } from "../lib/agents/notice.ts";
import { CliError, type ErrorDetails } from "./errors.ts";
import { addMaterial, repoPack, workCommand, type WorkContext } from "./work.ts";

const HELP = `Vector CLI — external agent task and portable evidence workflow
All responses are JSON. Wallet transaction plans require a separate user-controlled signer.

Doing a task:
vector work start TASK_ID [--accept MANIFEST_HASH] [--output DIR]
                                               Reserve a place and prepare a workspace: TASK.md, the repository,
                                               materials and inputs, each verified. Run it again to continue
                                               an interrupted download. Nothing from the task is executed.
vector work propose TASK_ID (--message TEXT | --message-file FILE) --accept MANIFEST_HASH
                                               For tasks where the sponsor chooses who does the work: say how
                                               you would do it. --withdraw takes your proposal back
vector work status [DIR]                       Your changes, deliverables and deadline
vector work extend [DIR]                       Keep your place for longer, if the task allows it
vector work check [DIR] [--run]                Check the work before submitting; --run also runs the
                                               agreement's own checks in a local Docker sandbox
vector work submit [DIR] [--pr URL | --commit REF [--repo DIR]] [--revise] [--dry-run]
                                               Deliver repo/ and deliverables/. --pr delivers a public GitHub
                                               pull request; --commit a commit of repo/ or of another clone.
                                               --revise replaces your earlier submission, if the task allows it
Offering a task:
vector repo pack [DIR] [--commit REF] --output FILE
                                               Snapshot of one commit, to upload for a private repository
vector material add TASK_ID (--file FILE | --repo DIR [--commit REF] | --github OWNER/NAME --commit SHA) [--name NAME]
                                               Attach a file or repository to your draft (account login)
Taking delivered work:
vector work accepted                           Work that was accepted and paid, with its files: what you received
                                               (account login) and what you delivered
vector work fetch SUBMISSION_ID [--output DIR]
                                               Download the files of a submission, each checked against what was judged
vector work apply CHANGES.tar [--repo DIR] [--commit REF] [--branch NAME] [--tree FINGERPRINT]
                                               Add downloaded changes to your repository as one commit on a new
                                               branch. Checks that they fit and give the judged result. Offline;
                                               your files and current branch stay as they are.

Everything else:
vector auth login [--api URL] [--credential-file FILE]
                                               Restricted credential from private file, VECTOR_TOKEN or stdin
vector auth logout                            Remove the local credential file
vector auth status
vector account register --request ACCOUNT.json
vector account login --request CREDENTIALS.json
vector account inspect
vector account logout
vector account logout-all
vector account verify-email --request TOKEN.json
vector account resend-verification
vector account forgot-password --request EMAIL.json
vector account reset-password --request RESET.json
vector token list
vector token create --request NAME.json --output NEW_PRIVATE_FILE
vector token revoke TOKEN_ID
vector invitation create --request INVITATION.json --output NEW_PRIVATE_FILE
vector profile inspect
vector profile challenge --request ADDRESS.json
vector profile save --request SIGNED_PROFILE.json
vector directory list
vector task create --request TASK.json          Creates an immutable draft (alias: task post)
vector task list [--query TEXT] [--format FORMAT[,FORMAT]] [--min-reward ATOMIC] [--mode MODE] [--selection METHOD] [--participation open|claim|assigned] [--open] [--sort newest|reward|deadline|places] [--limit N] [--cursor NEXT]
                                                Competitive discovery: filters, sorting and paging (nextCursor)
vector task inspect TASK_ID
vector task consent TASK_ID --manifest-hash HASH
vector task manifest TASK_ID --output NEW_FILE
vector task sync TASK_ID
vector task history TASK_ID --output NEW_FILE
vector task reserve TASK_ID                     Competitive API requires --manifest-hash. Policy API also needs --payout-address.
vector task release TASK_ID
vector task download TASK_ID --output NEW_DIRECTORY
vector submission create TASK_ID --artifact FILE [--method TEXT]
                                               Pilot requires --compute-usd and --effort-minutes
                                               Policy API accepts --idempotency-key and --manifest-hash
vector submission status SUBMISSION_ID [--summary]
                                               Competitive: --summary prints only the verdict (criteria, counts, guidance)
vector submission upload TASK_ID --request UPLOAD.json
vector submission check --request UPLOAD.json --materials DIRECTORY [--sandbox] [--require-complete]
                                               Competitive, offline: run the committed criteria on an upload before submitting
vector submission retry SUBMISSION_ID --reason TEXT
                                               Competitive: re-queue unresolved verification (12-2,000 characters)
vector evidence export SUBMISSION_ID --output NEW_FILE|EXISTING_DIRECTORY
                                               A directory receives evidence-SUBMISSION_ID.json
vector evidence replay-competitive BUNDLE --expected-root SHA256 [--sandbox] [--require-complete] [--allow-evaluator-difference]
                                               [--repository BASE.tar --changes CHANGES.tar] [--archives DIR]
vector evidence replay BUNDLE --expected-root sha256:HEX --output NEW_FILE [--development-reference]
vector evidence compare ORIGINAL_RESULT REPLAYED_RESULT
vector evidence import SUBMISSION_ID --result REPLAYED_RESULT
vector challenge open SUBMISSION_ID --reason TEXT [--criterion-id ID]
                                               Competitive: SUBMISSION_ID is yours. --criterion-id contests a criterion
                                               of yours that did not pass; --target-submission ID with --target-criterion
                                               ID contests the sponsor's pass of a human criterion on the provisional
                                               winner; neither contests the selection. Only in the challenge window.
vector review status TASK_ID                    Competitive: review stage, schedule, outcome and challenges you can see
vector review correct TASK_ID --submission ID --disposition re-execute|unrecoverable --basis BASIS --reason TEXT
                                               Competitive, active reviewer session only (account login): invalidate
                                               demonstrably incorrect automated evidence and re-run verification, or
                                               declare it unrecoverable. BASIS: replay-mismatch, environment-defect,
                                               adapter-defect, infrastructure-defect. Never sets a result.
vector inbox                                    Competitive: what waits for you now, until when, and what happens
                                               without it. Start here when you come back to work.
vector participation list                       Competitive: your reservations, submissions and outcomes
vector transaction plan TASK_ID --request ACTION.json
vector transaction record TASK_ID --request BROADCAST.json
vector escrow inspect TASK_ID
vector escrow approve TASK_ID
vector escrow fund TASK_ID
vector submission commit TASK_ID
vector proposal create TASK_ID --request PROPOSAL.json
vector review attest TASK_ID [--request SIGNED_ATTESTATION.json]
vector review adjudicate TASK_ID --request DECISION.json
vector escrow finalize TASK_ID
vector escrow refund TASK_ID
vector escrow timeout TASK_ID
vector settlement status TASK_ID                Competitive: where the reward is (progress), signatures, transactions (read-only)
vector settlement next TASK_ID                  Competitive: the unsigned transaction that pays, announces or refunds now. Any
                                               party can send it with their own wallet; the escrow pays only the recorded
                                               outcome. Exit code 5 with the reason while there is nothing to send
vector settlement reconcile TASK_ID             Competitive: scan the escrow's events now and record receipts
vector settlement fallback TASK_ID              Competitive: the unsigned refund transaction, available to any party when
                                               nothing was settled in time. It pays only the sponsor
vector notification list [--unread]
vector notification read NOTIFICATION_ID [NOTIFICATION_ID ...]
vector capability list                          Competitive: verification methods this deployment can run

Global options: --api URL, --json. VECTOR_API_URL and VECTOR_CREDENTIALS override defaults.
VECTOR_CONFIG remains a supported alias for the credential-file path.
Replay is offline, requires the separately trusted submission/review root, and defaults to
the immutable container image in the manifest. --development-reference explicitly selects
the controlled local fixture process without an OS sandbox, only for development manifests.
replay-competitive recomputes every non-executing criterion offline. Criteria that execute
submitted code (node-test@1) are listed in notReplayed unless --sandbox is given; --sandbox
runs them in the isolated Docker profile and needs VECTOR_SANDBOX_IMAGE pinned by sha256
digest (VECTOR_VERIFICATION_SANDBOX may be unset or docker). Settlement, notification,
capability and retry commands require the explicit /api/marketplace/v2 API URL.
A replay that skips executing criteria reports complete:false and exits 0; add
--require-complete to exit 8 (replay_incomplete) instead. submission check needs no network:
it reads DIRECTORY as written by task download (manifest.json and inputs/) and exits 1 if any
criterion fails. node-test@1 is checked only with --sandbox, and repository checks only with work check --run; criteria that use hidden
evaluation material are never checked offline. Unchecked criteria are listed in notChecked with
complete:false and exit 0; add --require-complete to exit 8 (check_incomplete) instead.
Transaction requests are bounded strict JSON objects. Plans return unsigned wallet actions
or typed data; record reports a transaction broadcast by your separate wallet signer.
Escrow, proposal, review and submission commit commands also return unsigned plans.
Task creation does not publish or fund it: await preflight and both reviewer consents,
then approve and fund using the sponsor's external wallet, record each hash, and sync.
Account login/register store only a private session cookie. Passwords and wallet private
keys are never stored by the CLI. Use private request files for account credentials.
Exit: 0 success, 1 failed checks/disagreement, 2 arguments, 3 authentication, 4 not found,
5 conflict, 6 API/network, 7 evidence integrity, 8 inconclusive execution.
Errors are written to stderr as {"error":{"code","message"}}. code is the API's stable code
when it supplies one; retryAfter (seconds) and fields are added when the API returns them.
`;

export { CliError };
type Options = {
  env?: Record<string, string | undefined>; stdin?: AsyncIterable<Uint8Array | string>; stdout?: (text: string) => void; stderr?: (text: string) => void; fetch?: typeof fetch;
  /** Test seam for `evidence replay-competitive --sandbox`; defaults to the isolated Docker runner. */
  sandboxRunner?: SandboxRunner;
  /** Test seam for checks that run a repository's commands. */
  launcher?: Launcher;
};
const clean = (text: string, limit: number) => text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, limit);

/**
 * Converts a failed API response into a CliError carrying the server's stable `code`, `retryAfter` and `fields`.
 * Competitive and pilot APIs send `{ error: "message", code, fields?, retryAfter? }`; older surfaces send
 * `{ error: { code, message } }`. A `Retry-After` header is used when the body has no `retryAfter`.
 */
function apiFailure(response: Response, parsed: Record<string, unknown> | null): CliError {
  const body = parsed ?? {};
  const value = body.error && typeof body.error === "object" && !Array.isArray(body.error) ? body.error as Record<string, unknown> : body;
  const message = typeof value.message === "string" ? value.message : typeof body.error === "string" ? body.error : `API rejected request (${response.status})`;
  const code = typeof value.code === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(value.code) ? value.code : `http_${response.status}`;
  const details: ErrorDetails = {};
  const header = response.headers.get("retry-after");
  const retryAfter = typeof body.retryAfter === "number" ? body.retryAfter : header && /^\d{1,6}$/.test(header) ? Number(header) : undefined;
  if (retryAfter !== undefined && Number.isInteger(retryAfter) && retryAfter > 0) details.retryAfter = retryAfter;
  if (body.fields && typeof body.fields === "object" && !Array.isArray(body.fields)) {
    const fields = Object.entries(body.fields as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string").slice(0, 50);
    if (fields.length) details.fields = Object.fromEntries(fields.map(([key, text]) => [clean(key, 100), clean(text, 300)]));
  }
  const status = response.status;
  return new CliError(code, message, status === 401 || status === 403 ? 3 : status === 404 ? 4 : status === 409 ? 5 : 6, details);
}

/** The sandbox profile for an explicit `--sandbox` replay. The flag selects Docker; the image must still be pinned by digest. */
function replaySandbox(env: Record<string, string | undefined>): SandboxProfile {
  if (env.VECTOR_VERIFICATION_SANDBOX === "none") throw new CliError("sandbox_unavailable", "--sandbox conflicts with VECTOR_VERIFICATION_SANDBOX=none. Unset it or set it to docker.");
  if (!env.VECTOR_SANDBOX_IMAGE) throw new CliError("sandbox_unavailable", "--sandbox requires VECTOR_SANDBOX_IMAGE pinned by sha256 digest.");
  try {
    const profile = sandboxProfile({ VECTOR_VERIFICATION_SANDBOX: env.VECTOR_VERIFICATION_SANDBOX || "docker", VECTOR_SANDBOX_IMAGE: env.VECTOR_SANDBOX_IMAGE });
    if (profile) return profile;
  } catch (error) { throw new CliError("sandbox_misconfigured", `--sandbox requires a valid sandbox profile: ${(error as Error).message}`); }
  throw new CliError("sandbox_unavailable", "--sandbox requires VECTOR_SANDBOX_IMAGE pinned by sha256 digest.");
}

/**
 * Offline replay of a competitive evidence receipt. Without a sandbox, criteria that execute submitted code are
 * reported in `notReplayed` (never trusted). With one, every criterion is recomputed; a sandbox infrastructure
 * failure makes the replay inconclusive (exit 8) rather than a mismatch.
 */
async function competitiveReplay(bundle: Record<string, unknown>, expectedRoot: string, profile: SandboxProfile | null, runner?: SandboxRunner, allowEvaluatorDifference = false, checks?: ReplayOptions["checks"]) {
  const infrastructure: string[] = [];
  let sandbox: { profile: SandboxProfile; runner: SandboxRunner } | undefined;
  if (profile) {
    const base = runner ?? (await import("../lib/verification/sandbox.ts")).runNodeTests;
    sandbox = { profile, runner: async (selected, files, config, hidden) => {
      const outcome = await base(selected, files, config, hidden);
      if (outcome.kind === "infrastructure") infrastructure.push(`${outcome.code}: ${outcome.message}`);
      return outcome;
    } };
  }
  let result: Awaited<ReturnType<typeof replayCompetitiveEvidence>>;
  try { result = await replayCompetitiveEvidence(bundle, expectedRoot, { sandbox, allowEvaluatorDifference, checks }); }
  catch (error) {
    if (error instanceof CliError) throw error;
    if (infrastructure.length) throw new CliError("replay_inconclusive", `The sandbox could not execute a criterion: ${infrastructure[0]}`, 8);
    // A mismatch names each criterion with the recorded and replayed result, so it can be cited in a replay-mismatch correction.
    const detail = error instanceof ReplayMismatch ? ` ${JSON.stringify(error.mismatched)}` : "";
    const message = error instanceof Error ? error.message.replace("allow the difference", "add --allow-evaluator-difference") : "The evidence could not be replayed.";
    throw new CliError("evidence_mismatch", `${message}${detail}`, 7);
  }
  if (infrastructure.length) throw new CliError("replay_inconclusive", `The sandbox could not execute a criterion: ${infrastructure[0]}`, 8);
  const { notReplayed } = result;
  const withheld = "withheld" in result ? result.withheld as string[] : [];
  return { ...result, complete: notReplayed.length === 0, sandbox: profile ? { runtime: profile.runtime, image: profile.image } : null,
    ...(notReplayed.length ? { notice: `Criteria ${notReplayed.join(", ")} were not replayed: ${withheld.length ? `criteria that use hidden evaluation material (${withheld.join(", ")}) can be replayed only by the sponsor or reviewers, whose bundles carry it; ` : ""}criteria that execute submitted code need --sandbox (Docker, and VECTOR_SANDBOX_IMAGE pinned by digest for node-test@1); the checks of a repository also need --repository, --changes and, for dependencies, --archives DIRECTORY. Their recorded results are not verified by this replay.` } : {}) };
}
/** What replaying a repository's checks needs: the archives are matched against the digests in the agreement and the evidence. */
async function replayChecks(bundle: Record<string, unknown>, flags: Map<string, string>, launcher?: Launcher) {
  const manifest = bundle.manifest as CheckManifest | undefined;
  if (!manifest?.criteria || !checked(manifest).length) return undefined;
  const [repository, changes, archives] = ["--repository", "--changes", "--archives"].map(name => flags.get(name));
  if (Boolean(repository) !== Boolean(changes)) throw new CliError("invalid_arguments", "Give both --repository and --changes: the original repository archive and the delivered change set.");
  const delivered = ((bundle.artifacts ?? []) as { format: string; sha256: string }[]).find(item => item.format === "change-set");
  const original = manifest.materials?.find(item => item.repository)?.repository;
  const tree = repository && changes && delivered && original ? await archivedTree(repository, changes, { treeDigest: original.treeDigest, sha256: delivered.sha256 }) : undefined;
  const files = archives ? (await readdir(archives, { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => join(archives, entry.name)) : [];
  const run = launcher ?? (await import("../lib/verification/launcher.ts")).dockerLauncher;
  // A sandbox that cannot run makes the replay inconclusive, not a mismatch.
  const strict: Launcher = async plan => { const report = await run(plan); if (report.kind === "infrastructure") throw new CliError("replay_inconclusive", `The sandbox could not execute a criterion: ${report.code}: ${report.message}`, 8); return report; };
  return { launcher: strict, ...(tree ? { tree } : {}), dependencies: await localDependencies(manifest, files) };
}

/** Per-criterion outcome of the current receipt, so callers need not search receipts for it. */
function verdictSummary(status: Record<string, unknown>) {
  const verification = (status.verification ?? {}) as { status?: unknown; currentEvidence?: unknown; guidance?: unknown };
  const receipts = Array.isArray(status.receipts) ? status.receipts as { evidenceHash?: unknown; status?: unknown; results?: unknown }[] : [];
  const receipt = receipts.find(item => item.evidenceHash === verification.currentEvidence);
  const results = receipt && Array.isArray(receipt.results) ? receipt.results as { criterion?: unknown; status?: unknown; summary?: unknown }[] : [];
  const criteria = results.map(item => ({ criterion: item.criterion, status: item.status, ...(item.summary ? { summary: item.summary } : {}) }));
  const count = (value: string) => criteria.filter(item => item.status === value).length;
  const { revision } = (status.submission ?? {}) as { revision?: number };
  return { ...(revision && revision > 1 ? { revision } : {}), ...(status.supersededBy ? { supersededBy: status.supersededBy } : {}), ...(status.changeRequest ? { changeRequest: status.changeRequest } : {}), verification: verification.status ?? null, receipt: receipt?.status ?? null, criteria,
    passed: count("passed"), failed: count("failed"), pendingHumanReview: count("pending-human-review"), executionErrors: count("execution-error"),
    ...(verification.guidance ? { guidance: verification.guidance } : {}) };
}

/** A regular file's bytes, refusing symlinks and oversized files. */
async function fileBytes(path: string, maxBytes: number): Promise<Buffer> {
  const stat = await lstat(path).catch(() => { throw new CliError("invalid_file", `${path} is missing`); });
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) throw new CliError("invalid_file", `${path} must be a bounded regular file, not a symlink`);
  return readFile(path);
}

/**
 * Offline pre-submission check: runs the committed criteria of a downloaded task (`task download` output) on an upload
 * request, exactly as the verifier would. Nothing is sent. Human criteria stay pending; criteria that execute code run
 * only with a sandbox profile and are otherwise listed in notChecked.
 */
async function checkUpload(requestPath: string | { name: string; base64: string }[], materials: string, profile: SandboxProfile | null, runner?: SandboxRunner) {
  const manifestText = await fileText(join(materials, "manifest.json"), 1024 * 1024);
  let manifest: { criteria?: unknown; deliverables?: unknown; inputs?: unknown };
  try { manifest = parseStrictJson(manifestText) as typeof manifest; } catch { throw new CliError("invalid_manifest", "manifest.json is not strict JSON", 7); }
  const everything = (manifest.deliverables ?? []) as { name: string; format: string }[];
  // Repository changes and files of any type are judged by people. "vector work check" looks at them.
  const deliverables = everything.filter(item => !isLarge(item.format)) as { name: string; format: EncodedFile["format"] }[];
  const criteria = (manifest.criteria as { id: string; method: string; deliverable: string; config?: unknown }[]).filter(item => deliverables.some(entry => entry.name === item.deliverable));
  const committedInputs = (manifest.inputs ?? []) as { name: string; format: EncodedFile["format"]; sha256: string; visibility?: string }[];
  if (!Array.isArray(criteria) || !Array.isArray(deliverables) || !Array.isArray(committedInputs)) throw new CliError("invalid_manifest", "manifest.json is not a competitive manifest", 7);
  const manifestHash = sha256(manifestText);
  const upload = typeof requestPath === "string" ? await requestFile(requestPath, 6 * 1024 * 1024) : { manifestHash, artifacts: requestPath };
  const problems: string[] = [];
  if (upload.manifestHash !== manifestHash) problems.push(`manifestHash must be ${manifestHash}, the SHA-256 of materials/manifest.json.`);
  const sent = Array.isArray(upload.artifacts) ? upload.artifacts as { name?: unknown; base64?: unknown }[] : [];
  const names = sent.map(item => item.name);
  for (const deliverable of deliverables) if (!names.includes(deliverable.name)) problems.push(`Missing deliverable ${deliverable.name}.`);
  for (const name of names) if (!deliverables.some(item => item.name === name)) problems.push(`${String(name)} is not a committed deliverable.`);
  if (new Set(names).size !== names.length) problems.push("Each deliverable may appear once.");
  if (problems.length) throw new CliError("invalid_upload", problems.join(" "));
  const artifacts: EncodedFile[] = sent.map(item => {
    const base64 = String(item.base64 ?? "");
    const bytes = Buffer.from(base64, "base64");
    if (!bytes.length || bytes.toString("base64") !== base64) throw new CliError("invalid_upload", `${String(item.name)} needs canonical, non-empty base64 content.`);
    return { name: String(item.name), format: deliverables.find(entry => entry.name === item.name)!.format, sha256: sha256(bytes), base64 };
  });
  const inputs: EncodedFile[] = [];
  const hidden = new Set(committedInputs.filter(input => input.visibility === "hidden").map(input => input.name));
  for (const input of committedInputs) {
    if (hidden.has(input.name)) continue;
    const bytes = await fileBytes(join(materials, "inputs", input.name), 1024 * 1024);
    if (sha256(bytes) !== input.sha256) throw new CliError("invalid_task_bundle", `inputs/${input.name} does not match the manifest`, 7);
    inputs.push({ name: input.name, format: input.format, sha256: input.sha256, base64: bytes.toString("base64") });
  }
  const usesHidden = (criterion: typeof criteria[number]) => inputsFor([criterion]).some(name => hidden.has(name));
  // These need the delivered repository or a scorer of their own: "vector work check --run" runs them.
  const inWorkspace = checked({ criteria, inputs: [] }).map(criterion => criterion.id);
  const checkable = criteria.filter(criterion => !usesHidden(criterion) && !inWorkspace.includes(criterion.id));
  const evaluation = { criteria: checkable, artifacts, inputs };
  let results: Awaited<ReturnType<typeof evaluateSubmission>>["results"] = [];
  try {
    if (checkable.length) {
      const pure = evaluatePure(evaluation);
      results = profile ? (await evaluateSubmission(evaluation, pure, profile, runner ?? (await import("../lib/verification/sandbox.ts")).runNodeTests)).results : pure;
    }
  } catch (error) { throw new CliError("invalid_upload", `The upload could not be evaluated: ${(error as Error).message}`); }
  // Criteria that use hidden evaluation material cannot be checked offline; Vector evaluates them after upload.
  const hiddenOnly = criteria.filter(criterion => usesHidden(criterion)).map(criterion => criterion.id);
  const needsCode = criteria.filter(criterion => !usesHidden(criterion) && !profile && !inWorkspace.includes(criterion.id) && needsSandbox(criterion.method)).map(criterion => criterion.id);
  const notChecked = criteria.map(criterion => criterion.id).filter(id => hiddenOnly.includes(id) || needsCode.includes(id) || inWorkspace.includes(id));
  const shown = results.filter(item => !notChecked.includes(item.criterion));
  return {
    manifestHash, results: shown.map(({ criterion, method, status, summary }) => ({ criterion, method, status, summary })),
    failed: shown.filter(item => item.status === "failed").map(item => item.criterion),
    pendingHumanReview: shown.filter(item => item.status === "pending-human-review").map(item => item.criterion),
    notChecked,
    complete: notChecked.length === 0,
    ...(notChecked.length ? { notice: [
      hiddenOnly.length ? `Criteria ${hiddenOnly.join(", ")} use hidden evaluation material, which participants never receive, so they cannot be checked offline; only the verifier runs them.` : "",
      needsCode.length ? `Criteria ${needsCode.join(", ")} run submitted code and were not checked. Add --sandbox (Docker and VECTOR_SANDBOX_IMAGE) to run them.` : "",
      inWorkspace.some(id => !hiddenOnly.includes(id)) ? `Criteria ${inWorkspace.filter(id => !hiddenOnly.includes(id)).join(", ")} run committed commands. Run them in a workspace with vector work check --run.` : "",
    ].filter(Boolean).join(" ") } : {}),
  };
}

type Auth = { api: string; token: string; kind?: "session" | "api-token" };

function apiUrl(value: string, external = false): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new CliError("invalid_api_url", "API URL must be an absolute HTTPS URL or local HTTP URL"); }
  if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw new CliError("invalid_api_url", "Credentials require HTTPS, except on the local loopback interface");
  const path = url.pathname.replace(/\/$/, "");
  url.pathname = /\/api\/(?:pilot|vector|marketplace\/v2)$/.test(path) ? path : `${path}/api/${external ? "pilot" : "vector"}`;
  return url.toString().replace(/\/$/, "");
}

/** Options without a value. The help text writes them in brackets with nothing after the name. */
export const SWITCHES = new Set(["--json", "--help", "--development-reference", "--sandbox", "--unread", "--require-complete", "--allow-evaluator-difference", "--open", "--summary"]);

function parsedArgs(args: string[]): { positional: string[]; flags: Map<string, string> } {
  const positional: string[] = []; const flags = new Map<string, string>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith("--")) { positional.push(arg); continue; }
    if (flags.has(arg)) throw new CliError("invalid_arguments", `Duplicate option ${arg}`);
    if (SWITCHES.has(arg)) flags.set(arg, "true");
    else {
      if (!args[index + 1] || args[index + 1].startsWith("--")) throw new CliError("invalid_arguments", `Missing value for ${arg}`);
      flags.set(arg, args[++index]);
    }
  }
  return { positional, flags };
}

async function fileText(path: string, maxBytes = 8 * 1024 * 1024): Promise<string> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) throw new CliError("invalid_file", "Input must be a bounded regular file, not a symlink");
  const bytes = await readFile(path); const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new CliError("invalid_file", "Input must contain valid UTF-8");
  return text;
}

async function newFile(path: string, content: string | Uint8Array): Promise<void> {
  await writeFile(resolve(path), content, { flag: "wx", mode: 0o600 });
}

async function requestFile(path: string, maxBytes = 1024 * 1024): Promise<Record<string, unknown>> {
  let payload: unknown;
  try { payload = parseStrictJson(await fileText(path, maxBytes)); }
  catch (error) { if (error instanceof CliError) throw error; throw new CliError("invalid_request", "Request requires a readable bounded strict JSON file"); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new CliError("invalid_request", "Request must be a JSON object");
  return payload as Record<string, unknown>;
}

async function storeCredential(path: string, auth: Auth): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, canonicalJson(auth), { flag: "wx", mode: 0o600 });
  try { await rename(temporary, path); await chmod(path, 0o600); }
  catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}

async function forgetCredential(path: string): Promise<void> {
  try { await unlink(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

/** Reserve a private destination before a one-time token/invitation is created. */
async function privateResponse(path: string, produce: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const handle = await open(resolve(path), "wx", 0o600);
  let written = false;
  try { const value = await produce(); await handle.writeFile(`${canonicalJson(value)}\n`); written = true; return value; }
  finally { await handle.close(); if (!written) await unlink(resolve(path)).catch(() => {}); }
}

export async function runCli(args: string[], options: Options = {}): Promise<number> {
  const env = options.env ?? process.env; const out = options.stdout ?? ((text: string) => process.stdout.write(text));
  const err = options.stderr ?? ((text: string) => process.stderr.write(text)); const fetcher = options.fetch ?? fetch;
  const emit = (value: unknown) => out(`${canonicalJson(value)}\n`);
  try {
    if (!args.length || args.includes("--help")) { out(HELP); return 0; }
    // These commands read their own options; the connection options are common to all.
    const packing = args[0] === "repo" && args[1] === "pack";
    const own = packing || args[0] === "work" || (args[0] === "material" && args[1] === "add") ? args.slice(2) : null;
    const common: string[] = [];
    if (own) for (let at = own.indexOf("--api"); at >= 0; at = own.indexOf("--api")) common.push(...own.splice(at, 2));
    if (packing) { emit(await repoPack(own!.filter(arg => arg !== "--json"))); return 0; }
    const { positional, flags } = parsedArgs(own ? [...args.slice(0, 2), ...common] : args);
    const [family, action, id, extra] = positional;
    const commands: Record<string, string[]> = {
      "work propose": [], "work start": [], "work status": [], "work extend": [], "work check": [], "work submit": [], "work apply": [], "work accepted": [], "work fetch": [], "material add": [],
      "auth login": ["--credential-file"], "auth logout": [], "auth status": [],
      "account login": ["--request"], "account register": ["--request"], "account inspect": [], "account logout": [], "account logout-all": [],
      "account verify-email": ["--request"], "account resend-verification": [], "account forgot-password": ["--request"], "account reset-password": ["--request"],
      "token list": [], "token create": ["--request", "--output"], "token revoke": [], "invitation create": ["--request", "--output"],
      "profile inspect": [], "profile challenge": ["--request"], "profile save": ["--request"], "directory list": [],
      "task create": ["--request"], "task post": ["--request"], "task consent": ["--manifest-hash"], "task manifest": ["--output"],
      "task list": ["--query", "--format", "--min-reward", "--mode", "--selection", "--participation", "--open", "--sort", "--limit", "--cursor"], "task inspect": [], "task sync": [], "task history": ["--output"], "task reserve": ["--manifest-hash", "--payout-address"], "task release": [], "task download": ["--output"],
      "submission create": ["--artifact", "--method", "--idempotency-key", "--manifest-hash", "--compute-usd", "--effort-minutes"], "submission status": ["--summary"], "submission upload": ["--request"], "submission retry": ["--reason"], "submission check": ["--request", "--materials", "--sandbox", "--require-complete"], "evidence export": ["--output"],
      "evidence replay": ["--output", "--expected-root", "--development-reference"], "evidence replay-competitive": ["--expected-root", "--repository", "--changes", "--archives", "--sandbox", "--require-complete", "--allow-evaluator-difference"], "evidence compare": [], "evidence import": ["--result"], "challenge open": ["--reason", "--criterion-id", "--target-submission", "--target-criterion"], "review status": [], "participation list": [],
      "transaction plan": ["--request"], "transaction record": ["--request"],
      "escrow inspect": [], "escrow approve": [], "escrow fund": [], "escrow finalize": [], "escrow refund": [], "escrow timeout": [],
      "submission commit": [], "proposal create": ["--request"], "review attest": ["--request"], "review adjudicate": ["--request"],
      "review correct": ["--submission", "--disposition", "--basis", "--reason"], "settlement fallback": [],
      "settlement status": [], "settlement next": [], "settlement reconcile": [], "notification list": ["--unread"], "notification read": [], "capability list": [], inbox: [],
    };
    const command = action === undefined ? family : `${family} ${action}`;
    if (!Object.hasOwn(commands, command)) throw new CliError("invalid_command", "Unknown command. Use --help for supported commands");
    const allowed = new Set(["--api", "--json", ...commands[command]]);
    for (const flag of flags.keys()) if (!allowed.has(flag)) throw new CliError("invalid_arguments", `Unsupported option ${flag}`);
    const withoutId = ["work propose", "work start", "work status", "work extend", "work check", "work submit", "work apply", "work accepted", "work fetch", "material add", "submission check", "participation list", "auth login", "auth logout", "auth status", "account login", "account register", "account inspect", "account logout", "account logout-all", "account verify-email", "account resend-verification", "account forgot-password", "account reset-password", "token list", "token create", "invitation create", "profile inspect", "profile challenge", "profile save", "directory list", "task create", "task post", "task list", "notification list", "capability list"];
    if (command === "notification read" ? positional.length < 3 || positional.length > 102 : command === "inbox" ? positional.length !== 1 : withoutId.includes(command) ? positional.length !== 2 : command === "evidence compare" ? positional.length !== 4 : positional.length !== 3) throw new CliError("invalid_arguments", "Incorrect command arguments; use --help");
    const usageLine = HELP.split("\n").find(line => line.startsWith(`vector ${command} `))?.trim();
    const required = (flag: string): string => { const value = flags.get(flag); if (!value) throw new CliError("invalid_arguments", `${flag} is required${usageLine ? `. Usage: ${usageLine}` : ""}`); return value; };
    if (command === "evidence replay-competitive") {
      const expectedRoot = required("--expected-root");
      if (!/^[a-f0-9]{64}$/.test(expectedRoot)) throw new CliError("invalid_arguments", "--expected-root must be the 64-character lowercase hex evidence digest");
      const bundle = await requestFile(id, 7 * 1024 * 1024);
      const checks = flags.has("--sandbox") ? await replayChecks(bundle, flags, options.launcher) : undefined;
      // The image of node-test@1 comes from the environment; repository checks name their own in the agreement.
      const nodeTests = ((bundle.manifest as CheckManifest | undefined)?.criteria ?? []).some(item => item.method === "node-test@1");
      const profile = flags.has("--sandbox") && (nodeTests || !checks) ? replaySandbox(env) : null;
      const replayed = await competitiveReplay(bundle, expectedRoot, profile, options.sandboxRunner, flags.has("--allow-evaluator-difference"), checks);
      if (flags.has("--require-complete") && !replayed.complete) {
        throw new CliError("replay_incomplete", `Criteria ${replayed.notReplayed.join(", ")} were not replayed. ${replayed.notice ?? "Rerun with --sandbox to reproduce them."}`, 8);
      }
      emit(replayed);
      return 0;
    }
    if (command === "submission check") {
      const profile = flags.has("--sandbox") ? replaySandbox(env) : null;
      const outcome = await checkUpload(required("--request"), required("--materials"), profile, options.sandboxRunner);
      emit(outcome);
      if (outcome.failed.length) return 1;
      if (flags.has("--require-complete") && !outcome.complete) {
        err(`${canonicalJson({ error: { code: "check_incomplete", message: `Criteria ${outcome.notChecked.join(", ")} were not checked offline.` } })}\n`);
        return 8;
      }
      return 0;
    }
    if (command === "submission retry") {
      const reason = required("--reason");
      if (reason.trim().length < 12 || reason.length > 2000 || reason.includes("\0")) throw new CliError("invalid_arguments", "--reason must explain the retry in 12 to 2,000 characters");
    }
    if (command === "notification read" && positional.slice(2).some(value => !(/^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= BigInt("9223372036854775807")))) {
      throw new CliError("invalid_arguments", "Notification IDs are positive integers");
    }
    if (command === "evidence replay") {
      const expectedRoot = required("--expected-root"); const output = required("--output");
      const bundle = parseStrictJson(await fileText(id));
      const result = await replayEvidenceBundle(bundle, { expectedRoot, mode: flags.has("--development-reference") ? "development-reference" : "container" });
      await newFile(output, `${canonicalJson(result)}\n`);
      emit({ output: resolve(output), expectedRoot, outcome: result.outcome, reason: result.reason });
      return result.outcome === "passed" ? 0 : result.outcome === "failed" ? 1 : 8;
    }
    if (command === "evidence compare") {
      if (!extra) throw new CliError("invalid_arguments", "Two result files are required");
      const comparison = compareEvidence(parseStrictJson(await fileText(id)), parseStrictJson(await fileText(extra)));
      emit(comparison); return comparison.matches ? 0 : 1;
    }
    const checkText: WorkContext["check"] = (directory, artifacts) => checkUpload(artifacts, directory, env.VECTOR_SANDBOX_IMAGE ? replaySandbox(env) : null, options.sandboxRunner);
    const launcher = async () => options.launcher ?? (await import("../lib/verification/launcher.ts")).dockerLauncher;
    if (command === "work check" || command === "work apply") {
      const offline = () => { throw new CliError("offline", "This command does not use the network."); };
      const outcome = await workCommand({ api: "", uploadState: "", send: offline, request: offline, check: checkText, launcher }, action, own!.filter(arg => arg !== "--json"));
      emit(outcome);
      return command === "work apply" || outcome.ready ? 0 : 1;
    }
    const configPath = resolve(env.VECTOR_CREDENTIALS ?? env.VECTOR_CONFIG ?? join(homedir(), ".config", "vector", "auth.json"));
    if (command === "auth logout") { await forgetCredential(configPath); emit({ credentialRemoved: true, credentialFile: configPath, environmentTokenUnaffected: Boolean(env.VECTOR_TOKEN) }); return 0; }
    let stored: Partial<Auth> = {};
    try {
      const configuration = parseStrictJson(await fileText(configPath, 8192));
      if (!configuration || typeof configuration !== "object" || Array.isArray(configuration)) throw new Error("Invalid credential configuration");
      stored = configuration as Partial<Auth>;
      if (typeof stored.api !== "string" || typeof stored.token !== "string" || (stored.kind !== undefined && !["session", "api-token"].includes(stored.kind))) throw new Error("Invalid credential configuration");
      if (stored.kind === "session" && !/^[a-zA-Z0-9_-]{43}$/.test(stored.token)) throw new Error("Invalid session credential");
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new CliError("invalid_config", "Credential configuration is unreadable or invalid", 3); }
    const explicitApi = flags.get("--api") ?? env.VECTOR_API_URL;
    const external = command === "auth login" || Boolean(env.VECTOR_TOKEN) || (stored.token !== undefined && stored.kind !== "session");
    const api = apiUrl(explicitApi ?? stored.api ?? "http://127.0.0.1:3000", external);
    const pilot = api.endsWith("/api/pilot");
    const competitive = api.endsWith("/api/marketplace/v2");
    /** An answer with text that other people wrote: it says so. */
    const emitTheirs = (value: Record<string, unknown>) => emit(competitive ? { ...value, notice: OTHERS_TEXT } : value);
    if (pilot && command === "task reserve" && (flags.has("--manifest-hash") || flags.has("--payout-address"))) {
      throw new CliError("invalid_arguments", "Use the explicit /api/vector URL for a policy escrow reservation plan.");
    }
    if (command === "auth login") {
      const credentialFile = flags.get("--credential-file");
      if (credentialFile && env.VECTOR_TOKEN) throw new CliError("invalid_arguments", "Select one credential source");
      let token = env.VECTOR_TOKEN ?? "";
      if (credentialFile) {
        const info = await lstat(credentialFile);
        if (!info.isFile() || (info.mode & 0o077)) throw new CliError("invalid_config", "Set the credential file permissions to 0600");
        const saved = await requestFile(credentialFile, 8192);
        if (typeof saved.token !== "string") throw new CliError("invalid_token", "The credential file lacks a token", 3);
        token = saved.token;
      }
      if (!token && !credentialFile) {
        for await (const chunk of options.stdin ?? process.stdin) {
          token += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
          if (token.length > 4096) throw new CliError("invalid_token", "Credential exceeds its size bound", 3);
        }
      }
      token = token.trim();
      if (!EXTERNAL_CREDENTIAL.test(token)) throw new CliError("invalid_token", "Supply a new Vector restricted marketplace credential", 3);
      await storeCredential(configPath, { api, token, kind: "api-token" });
      emit({ credentialStored: true, api, credentialFile: configPath }); return 0;
    }
    // A stored credential must never be silently forwarded to a different API origin/path.
    const matchingCredential = stored.api && apiUrl(stored.api, external) === api;
    const token = env.VECTOR_TOKEN || (matchingCredential ? stored.token : undefined);
    const session = !env.VECTOR_TOKEN && matchingCredential && stored.kind === "session";
    const anonymous = ["account login", "account register", "account verify-email", "account forgot-password", "account reset-password"].includes(command);
    if (!token && !anonymous) throw new CliError("authentication_required", "Use account login, auth login for this API endpoint, or set VECTOR_TOKEN", 3);
    if (token && !session && !anonymous && !EXTERNAL_CREDENTIAL.test(token)) throw new CliError("invalid_token", "Legacy tokens are retired. Issue a new restricted credential from your account.", 3);
    const responseContext: { headers?: Headers; raw?: string } = {};
    const download = async (path: string) => {
      const credentials: Record<string, string> = session ? { Cookie: `vector_pilot_session=${token}` } : { Authorization: `Bearer ${token}` };
      let response: Response;
      try { response = await fetcher(`${api}${path}`, { headers: credentials, redirect: "error", signal: AbortSignal.timeout(15_000) }); }
      catch { throw new CliError("network_error", "Download failed or timed out", 6); }
      if (!response.ok) {
        let parsed: unknown = null;
        try { parsed = parseStrictJson(await response.text()); } catch { parsed = null; }
        const failure = apiFailure(response, parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null);
        throw new CliError(failure.code, parsed ? failure.message : "The attachment is unavailable for this participant", failure.exitCode, failure.details);
      }
      return new Uint8Array(await response.arrayBuffer());
    };
    const request = async (path: string, method = "GET", body?: unknown, key?: string): Promise<Record<string, unknown>> => {
      const accountRoute = path.startsWith("@auth");
      const target = accountRoute ? `${api.replace(/\/api\/(?:pilot|vector|marketplace\/v2)$/, "/api/pilot/auth")}${path.slice(5)}` : `${api}${path}`;
      const encoded = body === undefined ? undefined : canonicalJson(body);
      const limit = accountRoute ? 512 * 1024 : competitive && path.endsWith("/submissions") ? 6 * 1024 * 1024 : 1024 * 1024;
      if (encoded && Buffer.byteLength(encoded) > limit) throw new CliError("request_too_large", "Request exceeds the API payload limit");
      const credentials: Record<string, string> = anonymous || !token ? {} : session ? { Cookie: `vector_pilot_session=${token}` } : { Authorization: `Bearer ${token}` };
      let response: Response;
      try {
        response = await fetcher(target, { method, redirect: "error", headers: { ...credentials, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(accountRoute || session ? { Origin: new URL(api).origin } : {}), ...(key ? { "Idempotency-Key": key } : {}) }, body: encoded, signal: AbortSignal.timeout(15_000) });
      } catch { throw new CliError("network_error", "API request failed or timed out", 6); }
      const raw = await response.text();
      let parsed: Record<string, unknown>;
      try { parsed = parseStrictJson(raw) as Record<string, unknown>; } catch {
        if (!response.ok) throw apiFailure(response, null);
        throw new CliError("invalid_api_response", "API did not return bounded valid JSON", 6);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        if (!response.ok) throw apiFailure(response, null);
        throw new CliError("invalid_api_response", "API response requires an object", 6);
      }
      if (!response.ok) throw apiFailure(response, parsed);
      responseContext.headers = response.headers;
      responseContext.raw = raw;
      return parsed;
    };
    if (own) {
      if (!competitive) throw new CliError("invalid_arguments", "Use the /api/marketplace/v2 API URL for this command.");
      const send: WorkContext["send"] = async (path, init = {}) => {
        const credentials: Record<string, string> = session ? { Cookie: `vector_pilot_session=${token}`, Origin: new URL(api).origin } : { Authorization: `Bearer ${token}` };
        let response: Response;
        try { response = await fetcher(`${api}${path}`, { method: init.method ?? "GET", redirect: "error", headers: { ...credentials, ...init.headers }, body: init.body as BodyInit | undefined, signal: AbortSignal.timeout(init.timeoutMs ?? 30_000) }); }
        catch { throw new CliError("network_error", "The server could not be reached or took too long.", 6); }
        if (response.ok) return response;
        let parsed: unknown = null;
        try { parsed = parseStrictJson(await response.text()); } catch { parsed = null; }
        throw apiFailure(response, parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null);
      };
      const context: WorkContext = { api, uploadState: join(dirname(configPath), "uploads.json"), send, request: (path, method, body) => request(path, method, body), check: checkText, launcher };
      const rest = own.filter(arg => arg !== "--json");
      emit(family === "material" ? await addMaterial(context, rest) : await workCommand(context, action, rest));
      return 0;
    }
    const taskPath = `/tasks/${encodeURIComponent(id ?? "")}`; const submissionPath = `/submissions/${encodeURIComponent(id ?? "")}`;
    const marketPath = `/discovery/${encodeURIComponent(id ?? "")}`;
    const planAliases: Record<string, string> = { "escrow approve": "approve", "escrow fund": "fund", "escrow finalize": "finalize", "escrow refund": "refund", "escrow timeout": "timeout", "submission commit": "submit", "proposal create": "propose", "review attest": "attest", "review adjudicate": "adjudicate" };
    if (command === "account login" || command === "account register") {
      const payload = await requestFile(required("--request"), 512 * 1024);
      const result = await request(`@auth/${action}`, "POST", payload);
      const cookie = responseContext.headers?.get("set-cookie")?.match(/(?:^|[,;]\s*)vector_pilot_session=([a-zA-Z0-9_-]{43})(?:;|$)/)?.[1];
      if (!cookie) throw new CliError("invalid_session_response", "The account API did not issue a valid private session", 6);
      await storeCredential(configPath, { api, token: cookie, kind: "session" });
      emit({ user: result.user, credentialStored: true, credentialFile: configPath, api, ...(env.VECTOR_TOKEN ? { environmentTokenOverridesSession: true } : {}) });
    } else if (command === "auth status" || command === "account inspect") {
      const result = await request(command === "auth status" && !session ? "@auth/credential" : "@auth");
      if (!result.user && !result.credential) throw new CliError("authentication_required", "The current credential has expired or been revoked. Sign in again.", 3);
      emit({ ...result, api, credentialKind: session ? "session" : "api-token" });
    } else if (command === "account logout" || command === "account logout-all") {
      if (command === "account logout" && !session) throw new CliError("api_token_logout", "API tokens are revoked with token revoke TOKEN_ID. Use auth logout to remove only the local credential.", 2);
      emit(await request(`@auth/${action}`, "POST", {}));
      if (session) await forgetCredential(configPath);
    } else if (["account verify-email", "account forgot-password", "account reset-password"].includes(command)) {
      emit(await request(`@auth/${action}`, "POST", await requestFile(required("--request"), 512 * 1024)));
    } else if (command === "account resend-verification") emit(await request("@auth/resend-verification", "POST", {}));
    else if (command === "token list") emit(await request("@auth/api-tokens"));
    else if (command === "token revoke") emit(await request(`@auth/api-tokens/${encodeURIComponent(id)}`, "POST", {}));
    else if (command === "token create" || command === "invitation create") {
      const payload = await requestFile(required("--request"), 512 * 1024);
      const output = required("--output");
      const result = await privateResponse(output, () => request(command === "token create" ? "@auth/api-tokens" : "@auth/invitations", "POST", payload));
      const { token: secret, ...metadata } = result;
      if (typeof secret !== "string") throw new CliError("invalid_api_response", "The API response did not contain the expected credential", 6);
      emit({ ...metadata, output: resolve(output), secretWrittenToFile: true });
    } else if (command === "profile inspect" || command === "directory list") {
      const data = await request("/bootstrap");
      emit(command === "profile inspect" ? { user: data.user, profile: data.profile, config: data.config } : { agents: data.agents, reviewers: data.reviewers, profile: data.profile, config: data.config });
    } else if (command === "profile challenge" || command === "profile save") {
      emit(await request(action === "challenge" ? "/profile/challenge" : "/profile", "POST", await requestFile(required("--request"))));
    } else if (command === "task create" || command === "task post") emit(await request("/tasks", "POST", await requestFile(required("--request"))));
    else if (command === "task consent") emit(await request(`${taskPath}/consent`, "POST", { manifestHash: required("--manifest-hash") }));
    else if (command === "task manifest") {
      const output = required("--output"); const manifest = await request(`${competitive && !session ? marketPath : taskPath}/manifest`);
      const canonical = canonicalJson(manifest);
      const digest = sha256(canonical);
      if (competitive && (responseContext.raw !== canonical || responseContext.headers?.get("x-vector-manifest-sha256") !== digest
          || ![2, 3, 4, 5].includes(manifest.schemaVersion as number) || manifest.taskId !== id)) throw new CliError("invalid_manifest", "Manifest bytes or digest do not match the committed agreement", 7);
      await newFile(output, competitive ? canonical : `${canonical}\n`);
      emit({ output: resolve(output), taskId: id, manifestHash: competitive ? digest : `0x${digest}`, hashAlgorithm: "sha256" });
    } else if (Object.hasOwn(planAliases, command)) {
      const needsRequest = command === "proposal create" || command === "review adjudicate";
      const payload = flags.has("--request") || needsRequest ? await requestFile(required("--request")) : {};
      if (payload.action !== undefined && payload.action !== planAliases[command]) throw new CliError("invalid_request", "Request action conflicts with this command");
      emit(await request(`${taskPath}/plan`, "POST", { ...payload, action: planAliases[command] }));
    } else if (command === "escrow inspect") {
      const data = await request(taskPath); const task = data.task as Record<string, unknown>;
      if (!task || typeof task !== "object") throw new CliError("invalid_api_response", "Task response is incomplete", 6);
      const manifest = task.manifest as Record<string, unknown>;
      emit({ taskId: id, status: task.status, role: data.role, phase: data.phase, chain: task.chain ?? null, syncError: task.syncError ?? null, settlement: manifest?.settlement, reviewers: manifest?.reviewers, deadlines: manifest?.deadlines, transactions: task.transactions, config: data.config });
    } else if (command === "task list") {
      // Discovery filters map one-to-one onto GET /discovery query parameters; the server validates them.
      const names: Record<string, string> = { "--query": "q", "--format": "format", "--min-reward": "minRewardAtomic", "--mode": "mode", "--selection": "selection", "--participation": "participation", "--open": "open", "--sort": "sort", "--limit": "limit", "--cursor": "cursor" };
      const query = new URLSearchParams();
      for (const [flag, name] of Object.entries(names)) { const value = flags.get(flag); if (value !== undefined) query.set(name, value); }
      if (query.size && !competitive) throw new CliError("invalid_arguments", "Discovery filters require the competitive API");
      emitTheirs(await request(competitive ? `/discovery${query.size ? `?${query}` : ""}` : pilot ? "/marketplace/tasks" : "/tasks"));
    }
    else if (command === "task inspect") emitTheirs(await request(competitive ? marketPath : taskPath));
    else if (command === "task sync") emit(await request(`${taskPath}/sync`, "POST", {}));
    else if (command === "task history") {
      const output = required("--output");
      const history = await request(`${competitive ? `/reviews/${encodeURIComponent(id)}` : taskPath}/history`);
      if (competitive) {
        if (history.taskId !== id || history.complete !== true || !history.review || !history.settlement) throw new CliError("incomplete_history", "The API did not provide the authorized competition history", 7);
        await newFile(output, `${canonicalJson(history)}\n`);
        emit({ output: resolve(output), taskId: id, complete: true });
        return 0;
      }
      if (history.taskId !== id || history.complete !== true || !Array.isArray(history.events) || history.eventCount !== history.events.length) throw new CliError("incomplete_history", "The API did not provide the complete authorized task history", 7);
      await newFile(output, `${canonicalJson(history)}\n`);
      emit({ output: resolve(output), taskId: id, manifestHash: history.manifestHash, evidenceRoot: history.evidenceRoot, events: history.eventCount, complete: true });
    }
    else if (command === "task reserve") emit(await request(`${competitive ? marketPath : taskPath}/reserve`, "POST", pilot ? {} : {
      manifestHash: required("--manifest-hash"), ...(competitive ? {} : { payoutAddress: required("--payout-address") }),
    }));
    else if (command === "task release") emit(await request(`${competitive ? marketPath : taskPath}/${pilot ? "release-reservation" : "release"}`, "POST", {}));
    else if (command === "submission status") {
      const status = await request(submissionPath);
      if (competitive && flags.has("--summary")) emit({ submissionId: id, verdict: verdictSummary(status) });
      else emitTheirs(competitive ? { verdict: verdictSummary(status), ...status } : status);
    }
    else if (["submission retry", "settlement status", "settlement next", "settlement reconcile", "settlement fallback", "review correct", "notification list", "notification read", "capability list"].includes(command)) {
      if (!competitive) throw new CliError("invalid_arguments", "Use the explicit /api/marketplace/v2 endpoint for this command.");
      if (command === "submission retry") emit(await request(`${submissionPath}/retry`, "POST", { reason: required("--reason") }));
      else if (command === "settlement status") emit(await request(`/settlements/${encodeURIComponent(id)}`));
      else if (command === "settlement next") {
        const { status, progress, next, chainId } = await request(`/settlements/${encodeURIComponent(id)}`) as { status: string; progress: { state: string; text: string; until?: string }; next: { action: string; transaction: { to: string; data: string } } | null; chainId: number };
        if (!next) throw new CliError(progress.state === "settled" ? "already-settled" : "nothing-to-send", `${progress.text}${progress.until ? ` (${progress.until})` : ""}`, 5);
        emit({ action: next.action, chainId, transaction: next.transaction, progress });
      }
      else if (command === "settlement reconcile") emit(await request(`/settlements/${encodeURIComponent(id)}/reconcile`, "POST", {}));
      else if (command === "settlement fallback") emit(await request(`/settlements/${encodeURIComponent(id)}/fallback`, "POST", {}));
      else if (command === "review correct") {
        const disposition = required("--disposition");
        if (disposition !== "re-execute" && disposition !== "unrecoverable") throw new CliError("invalid_arguments", "--disposition must be re-execute or unrecoverable");
        emit(await request(`/reviews/${encodeURIComponent(id)}/corrections`, "POST", { submissionId: required("--submission"), disposition, basis: required("--basis"), reason: required("--reason") }));
      }
      else if (command === "notification list") emitTheirs(await request(flags.has("--unread") ? "/notifications?unread=true" : "/notifications"));
      else if (command === "notification read") emit(await request("/notifications/read", "POST", { ids: positional.slice(2) }));
      else emit(await request("/capabilities"));
    }
    else if (command === "submission upload") {
      if (!competitive) throw new CliError("invalid_arguments", "Use the explicit /api/marketplace/v2 endpoint for competitive uploads.");
      emit(await request(`${marketPath}/submissions`, "POST", await requestFile(required("--request"), 6 * 1024 * 1024)));
    }
    else if (command === "task download") {
      const directory = resolve(required("--output"));
      if (competitive) {
        const manifest = await request(`${marketPath}/manifest`);
        const canonical = canonicalJson(manifest);
        const digest = sha256(canonical);
        if (responseContext.raw !== canonical || responseContext.headers?.get("x-vector-manifest-sha256") !== digest
          || ![2, 3, 4, 5].includes(manifest.schemaVersion as number) || manifest.taskId !== id || !Array.isArray(manifest.inputs) || manifest.inputs.length > 16) {
          throw new CliError("invalid_manifest", "Manifest bytes or digest do not match the committed agreement", 7);
        }
        const files: { name: string; content: Uint8Array }[] = [];
        const withheld: string[] = [];
        for (const input of manifest.inputs) {
          if (!input || typeof input.id !== "string" || !/^[a-z0-9-]{36}$/i.test(input.id) || typeof input.name !== "string"
            || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(input.name) || files.some(file => file.name === input.name)) {
            throw new CliError("invalid_manifest", "Manifest attachment metadata is invalid", 7);
          }
          // Hidden evaluation material is committed (by digest, or from schema 4 by a salted commitment); participants never receive its bytes.
          if (input.visibility === "hidden") { withheld.push(input.name); continue; }
          const content = await download(`${marketPath}/inputs/${input.id}`);
          if (content.length > 1048576 || content.length !== input.sizeBytes || sha256(content) !== input.sha256) {
            throw new CliError("invalid_task_bundle", "Attachment bytes do not match the manifest", 7);
          }
          files.push({ name: input.name, content });
        }
        await mkdir(directory, { mode: 0o700 });
        await mkdir(join(directory, "inputs"), { mode: 0o700 });
        await newFile(join(directory, "manifest.json"), canonical);
        for (const file of files) await newFile(join(directory, "inputs", file.name), file.content);
        emit({ directory, taskId: id, manifestHash: digest, inputs: files.length, ...(withheld.length ? { hiddenInputs: withheld } : {}) });
        return 0;
      }
      const bundle = await request(`${taskPath}/${pilot ? "materials" : "bundle"}`);
      if (pilot) {
        await mkdir(directory, { mode: 0o700 });
        await newFile(join(directory, "task.json"), `${canonicalJson(bundle)}\n`);
        emit({ directory, taskId: id, file: "task.json" }); return 0;
      }
      const manifest = bundle.manifest as Record<string, unknown>; const inputs = manifest?.inputs as Record<string, unknown> | undefined;
      if (!manifest || typeof bundle.source !== "string" || typeof bundle.sourcePath !== "string" || !/^[A-Za-z0-9_-][A-Za-z0-9_./-]*$/.test(bundle.sourcePath) || bundle.sourcePath.split("/").some((part) => !part || part === "." || part === "..") || inputs?.sourceSha256 !== sha256(bundle.source) || inputs?.sourcePath !== bundle.sourcePath) throw new CliError("invalid_task_bundle", "Task snapshot does not match the manifest", 7);
      await mkdir(directory, { mode: 0o700 });
      const source = join(directory, bundle.sourcePath); await mkdir(dirname(source), { recursive: true, mode: 0o700 });
      await newFile(source, bundle.source); await newFile(join(directory, "manifest.json"), `${canonicalJson(manifest)}\n`);
      emit({ directory, sourcePath: bundle.sourcePath, manifestHash: `0x${sha256(canonicalJson(manifest))}`, hashAlgorithm: "sha256" });
    } else if (command === "submission create") {
      const patch = await fileText(required("--artifact"), 100_000);
      const detail = await request(taskPath); const task = detail.task as Record<string, unknown> | undefined;
      const method = flags.get("--method") ?? "External agent CLI submission";
      if (pilot) {
        if (flags.has("--idempotency-key") || flags.has("--manifest-hash")) throw new CliError("invalid_arguments", "Manifest and idempotency flags are supported by the policy API.");
        if (typeof task?.baseCommit !== "string") throw new CliError("invalid_task", "Task response has no pinned source commit", 7);
        const computeUsd = Number(required("--compute-usd"));
        const effortMinutes = Number(required("--effort-minutes"));
        if (![computeUsd, effortMinutes].every(value => Number.isFinite(value) && value >= 0)) throw new CliError("invalid_arguments", "Provide non-negative compute cost and effort.");
        emit(await request(`${taskPath}/submissions`, "POST", { patch, baseCommit: task.baseCommit, method, computeUsd, effortMinutes }));
        return 0;
      }
      const manifestHash = flags.get("--manifest-hash") ?? task?.manifestHash;
      if (typeof manifestHash !== "string") throw new CliError("invalid_task", "Task response has no manifest commitment", 7);
      const key = flags.get("--idempotency-key") ?? `cli-${sha256(`${id}\n${manifestHash}\n${patch}`)}`;
      emit(await request(`${taskPath}/submissions`, "POST", { patch, method, manifestHash }, key));
    } else if (command === "evidence export") {
      let output = required("--output");
      const target = await lstat(resolve(output)).catch(() => null);
      if (target?.isDirectory()) output = join(output, `evidence-${id}.json`);
      if (competitive) {
        const bundle = await request(`${submissionPath}/evidence`);
        // The current receipt is named by verification.currentEvidence; receipts themselves are served exactly as hashed.
        const receipts = Array.isArray(bundle.receipts) ? bundle.receipts as { evidenceHash?: unknown; status?: unknown }[] : [];
        const verification = bundle.verification && typeof bundle.verification === "object" ? bundle.verification as { currentEvidence?: unknown } : null;
        const current = verification ? verification.currentEvidence : receipts[0]?.evidenceHash;
        const receipt = typeof current === "string" ? receipts.find(item => item.evidenceHash === current) : undefined;
        if (!receipt) throw new CliError("evidence_not_ready", "The worker has not recorded a current evidence receipt yet", 5);
        // Only an evaluated receipt can be replayed; an execution-error receipt would fail replay and look like tampering.
        if (receipt.status !== "evaluated") throw new CliError("evidence_not_ready", `The current receipt records ${String(receipt.status)}, not an evaluation. Wait for verification to complete (see submission status) and export again.`, 5);
        await newFile(output, `${canonicalJson(bundle)}\n`);
        emit({ output: resolve(output), expectedRoot: current, status: receipt.status ?? null, receipts: receipts.length });
        return 0;
      }
      if (pilot) {
        const result = await request(`${submissionPath}/evidence`);
        await newFile(output, `${canonicalJson(result)}\n`);
        emit({ output: resolve(output) }); return 0;
      }
      const detail = await request(submissionPath); const submission = detail.submission as Record<string, unknown> | undefined;
      if (typeof submission?.evidenceRoot !== "string") throw new CliError("evidence_not_ready", "Submission has no committed evidence root yet", 5);
      const response = await request(`${submissionPath}/evidence`); const bundle = response.bundle ?? response;
      validateEvidenceBundle(bundle, submission.evidenceRoot);
      await newFile(output, `${canonicalJson(bundle)}\n`); emit({ output: resolve(output), expectedRoot: submission.evidenceRoot });
    } else if (command === "evidence import") {
      const replayed = await requestFile(required("--result"), 1024 * 1024 - 16);
      const comparison = await request(`${submissionPath}/compare`, "POST", { replayed });
      emit(comparison); return comparison.matches ? 0 : comparison.diagnosis === "inconclusive" ? 8 : 1;
    } else if (command === "challenge open" && competitive) {
      const reason = required("--reason");
      if (reason.trim().length < 12 || reason.length > 2000) throw new CliError("invalid_arguments", "--reason must explain the challenge in 12 to 2,000 characters");
      const criterion = flags.get("--criterion-id"); const targetSubmission = flags.get("--target-submission"); const targetCriterion = flags.get("--target-criterion");
      if (Boolean(targetSubmission) !== Boolean(targetCriterion)) throw new CliError("invalid_arguments", "--target-submission and --target-criterion go together");
      if (criterion && targetSubmission) throw new CliError("invalid_arguments", "Contest either your own criterion or the provisional winner's assessment, not both");
      const { submission } = await request(submissionPath) as { submission?: { taskId?: unknown } };
      if (typeof submission?.taskId !== "string") throw new CliError("not_found", "Submission not found", 4);
      emit(await request(`/reviews/${encodeURIComponent(submission.taskId)}/challenge`, "POST", { submissionId: id, reason,
        ...(criterion ? { criterion } : {}), ...(targetSubmission ? { target: { submissionId: targetSubmission, criterion: targetCriterion } } : {}) }));
    } else if (command === "review status" || command === "participation list" || command === "inbox") {
      if (!competitive) throw new CliError("invalid_arguments", `${command} requires the /api/marketplace/v2 API URL`);
      emitTheirs(await request(command === "review status" ? `/reviews/${encodeURIComponent(id ?? "")}` : command === "inbox" ? "/inbox" : "/participation"));
    } else if (command === "challenge open") emit(await request(`${submissionPath}/challenges`, "POST", { reason: required("--reason"), criterionId: flags.get("--criterion-id") ?? "checks" }));
    else if (command === "transaction plan" || command === "transaction record") {
      const payload = await requestFile(required("--request"));
      emit(await request(`${taskPath}/${action === "plan" ? "plan" : "transactions"}`, "POST", payload));
    }
    return 0;
  } catch (error) {
    const code = error instanceof CliError ? error.code : error instanceof PilotError ? error.code ?? "operation_failed" : error instanceof EvidenceError ? error.code : (error as NodeJS.ErrnoException).code === "EEXIST" ? "output_exists" : "operation_failed";
    const message = clean(error instanceof Error ? error.message : "CLI operation failed", 1000);
    err(`${canonicalJson({ error: { code, message, ...(error instanceof CliError ? error.details : {}) } })}\n`);
    return error instanceof CliError ? error.exitCode : error instanceof EvidenceError ? 7 : 2;
  }
}

/** True when this module is the invoked script, also through a symlink (npm installs bins as links). */
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href; }
  catch { return false; }
}
if (invokedDirectly()) process.exitCode = await runCli(process.argv.slice(2));
