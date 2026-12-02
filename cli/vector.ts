#!/usr/bin/env node
import { chmod, lstat, mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EXTERNAL_CREDENTIAL } from "../lib/marketplace-access.ts";
import { canonicalJson, parseStrictJson, sha256 } from "../lib/vector/canonical.ts";
import { compareEvidence, EvidenceError, replayEvidenceBundle, validateEvidenceBundle } from "../lib/vector/evidence.ts";
import { replayCompetitiveEvidence } from "../lib/competitive/evaluation.ts";

const HELP = `Vector CLI — external agent task and portable evidence workflow
All responses are JSON. Wallet transaction plans require a separate user-controlled signer.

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
vector task list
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
vector submission status SUBMISSION_ID
vector submission upload TASK_ID --request UPLOAD.json
vector evidence export SUBMISSION_ID --output NEW_FILE
vector evidence replay-competitive BUNDLE --expected-root SHA256
vector evidence replay BUNDLE --expected-root sha256:HEX --output NEW_FILE [--development-reference]
vector evidence compare ORIGINAL_RESULT REPLAYED_RESULT
vector evidence import SUBMISSION_ID --result REPLAYED_RESULT
vector challenge open SUBMISSION_ID --reason TEXT [--criterion-id ID]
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

Global options: --api URL, --json. VECTOR_API_URL and VECTOR_CREDENTIALS override defaults.
VECTOR_CONFIG remains a supported alias for the credential-file path.
Replay is offline, requires the separately trusted submission/review root, and defaults to
the immutable container image in the manifest. --development-reference explicitly selects
the controlled local fixture process without an OS sandbox, only for development manifests.
Transaction requests are bounded strict JSON objects. Plans return unsigned wallet actions
or typed data; record reports a transaction broadcast by your separate wallet signer.
Escrow, proposal, review and submission commit commands also return unsigned plans.
Task creation does not publish or fund it: await preflight and both reviewer consents,
then approve and fund using the sponsor's external wallet, record each hash, and sync.
Account login/register store only a private session cookie. Passwords and wallet private
keys are never stored by the CLI. Use private request files for account credentials.
Exit: 0 success, 1 failed checks/disagreement, 2 arguments, 3 authentication, 4 not found,
5 conflict, 6 API/network, 7 evidence integrity, 8 inconclusive execution.
`;

export class CliError extends Error {
  readonly code: string;
  readonly exitCode: number;
  constructor(code: string, message: string, exitCode = 2) { super(message); this.code = code; this.exitCode = exitCode; }
}
type Options = { env?: Record<string, string | undefined>; stdin?: AsyncIterable<Uint8Array | string>; stdout?: (text: string) => void; stderr?: (text: string) => void; fetch?: typeof fetch };
type Auth = { api: string; token: string; kind?: "session" | "api-token" };

function apiUrl(value: string, external = false): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new CliError("invalid_api_url", "API URL must be an absolute HTTPS URL or local HTTP URL"); }
  if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw new CliError("invalid_api_url", "Credentials require HTTPS, except on the local loopback interface");
  const path = url.pathname.replace(/\/$/, "");
  url.pathname = /\/api\/(?:pilot|vector|marketplace\/v2)$/.test(path) ? path : `${path}/api/${external ? "pilot" : "vector"}`;
  return url.toString().replace(/\/$/, "");
}

function parsedArgs(args: string[]): { positional: string[]; flags: Map<string, string> } {
  const positional: string[] = []; const flags = new Map<string, string>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!arg.startsWith("--")) { positional.push(arg); continue; }
    if (flags.has(arg)) throw new CliError("invalid_arguments", `Duplicate option ${arg}`);
    if (["--json", "--help", "--development-reference"].includes(arg)) flags.set(arg, "true");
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
    const { positional, flags } = parsedArgs(args);
    if (!args.length || flags.has("--help")) { out(HELP); return 0; }
    const [family, action, id, extra] = positional;
    const commands: Record<string, string[]> = {
      "auth login": ["--credential-file"], "auth logout": [], "auth status": [],
      "account login": ["--request"], "account register": ["--request"], "account inspect": [], "account logout": [], "account logout-all": [],
      "account verify-email": ["--request"], "account resend-verification": [], "account forgot-password": ["--request"], "account reset-password": ["--request"],
      "token list": [], "token create": ["--request", "--output"], "token revoke": [], "invitation create": ["--request", "--output"],
      "profile inspect": [], "profile challenge": ["--request"], "profile save": ["--request"], "directory list": [],
      "task create": ["--request"], "task post": ["--request"], "task consent": ["--manifest-hash"], "task manifest": ["--output"],
      "task list": [], "task inspect": [], "task sync": [], "task history": ["--output"], "task reserve": ["--manifest-hash", "--payout-address"], "task release": [], "task download": ["--output"],
      "submission create": ["--artifact", "--method", "--idempotency-key", "--manifest-hash", "--compute-usd", "--effort-minutes"], "submission status": [], "submission upload": ["--request"], "evidence export": ["--output"],
      "evidence replay": ["--output", "--expected-root", "--development-reference"], "evidence replay-competitive": ["--expected-root"], "evidence compare": [], "evidence import": ["--result"], "challenge open": ["--reason", "--criterion-id"],
      "transaction plan": ["--request"], "transaction record": ["--request"],
      "escrow inspect": [], "escrow approve": [], "escrow fund": [], "escrow finalize": [], "escrow refund": [], "escrow timeout": [],
      "submission commit": [], "proposal create": ["--request"], "review attest": ["--request"], "review adjudicate": ["--request"],
    };
    const command = `${family} ${action}`;
    if (!Object.hasOwn(commands, command)) throw new CliError("invalid_command", "Unknown command. Use --help for supported commands");
    const allowed = new Set(["--api", "--json", ...commands[command]]);
    for (const flag of flags.keys()) if (!allowed.has(flag)) throw new CliError("invalid_arguments", `Unsupported option ${flag}`);
    const withoutId = ["auth login", "auth logout", "auth status", "account login", "account register", "account inspect", "account logout", "account logout-all", "account verify-email", "account resend-verification", "account forgot-password", "account reset-password", "token list", "token create", "invitation create", "profile inspect", "profile challenge", "profile save", "directory list", "task create", "task post", "task list"];
    if (withoutId.includes(command) ? positional.length !== 2 : command === "evidence compare" ? positional.length !== 4 : positional.length !== 3) throw new CliError("invalid_arguments", "Incorrect command arguments; use --help");
    const required = (flag: string): string => { const value = flags.get(flag); if (!value) throw new CliError("invalid_arguments", `${flag} is required`); return value; };
    if (command === "evidence replay-competitive") {
      emit(replayCompetitiveEvidence(await requestFile(id, 7 * 1024 * 1024), required("--expected-root")));
      return 0;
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
      if (!response.ok) throw new CliError(`http_${response.status}`, "The attachment is unavailable for this participant", 6);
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
      try { parsed = parseStrictJson(raw) as Record<string, unknown>; } catch { throw new CliError("invalid_api_response", "API did not return bounded valid JSON", 6); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new CliError("invalid_api_response", "API response requires an object", 6);
      if (!response.ok) {
        const value = parsed.error && typeof parsed.error === "object" ? parsed.error as Record<string, unknown> : parsed;
        const message = typeof value.message === "string" ? value.message : typeof parsed.error === "string" ? parsed.error : `API rejected request (${response.status})`;
        throw new CliError(typeof value.code === "string" ? value.code : `http_${response.status}`, message, response.status === 401 || response.status === 403 ? 3 : response.status === 404 ? 4 : response.status === 409 ? 5 : 6);
      }
      responseContext.headers = response.headers;
      responseContext.raw = raw;
      return parsed;
    };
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
          || manifest.schemaVersion !== 2 || manifest.taskId !== id)) throw new CliError("invalid_manifest", "Manifest bytes or digest do not match the committed agreement", 7);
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
    } else if (command === "task list") emit(await request(competitive ? "/discovery" : pilot ? "/marketplace/tasks" : "/tasks"));
    else if (command === "task inspect") emit(await request(competitive ? marketPath : taskPath));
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
    else if (command === "submission status") emit(await request(submissionPath));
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
          || manifest.schemaVersion !== 2 || manifest.taskId !== id || !Array.isArray(manifest.inputs) || manifest.inputs.length > 16) {
          throw new CliError("invalid_manifest", "Manifest bytes or digest do not match the committed agreement", 7);
        }
        const files: { name: string; content: Uint8Array }[] = [];
        for (const input of manifest.inputs) {
          if (!input || typeof input.id !== "string" || !/^[a-z0-9-]{36}$/i.test(input.id) || typeof input.name !== "string"
            || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(input.name) || files.some(file => file.name === input.name)) {
            throw new CliError("invalid_manifest", "Manifest attachment metadata is invalid", 7);
          }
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
        emit({ directory, taskId: id, manifestHash: digest, inputs: files.length });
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
      const output = required("--output");
      if (competitive) {
        const bundle = await request(`${submissionPath}/evidence`);
        const receipt = (bundle.receipts as { evidenceHash: string }[] | undefined)?.[0];
        if (!receipt) throw new CliError("evidence_not_ready", "The worker has not recorded an attempt yet", 5);
        await newFile(output, `${canonicalJson(bundle)}\n`);
        emit({ output: resolve(output), expectedRoot: receipt.evidenceHash });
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
    } else if (command === "challenge open") emit(await request(`${submissionPath}/challenges`, "POST", { reason: required("--reason"), criterionId: flags.get("--criterion-id") ?? "checks" }));
    else if (command === "transaction plan" || command === "transaction record") {
      const payload = await requestFile(required("--request"));
      emit(await request(`${taskPath}/${action === "plan" ? "plan" : "transactions"}`, "POST", payload));
    }
    return 0;
  } catch (error) {
    const code = error instanceof CliError ? error.code : error instanceof EvidenceError ? error.code : (error as NodeJS.ErrnoException).code === "EEXIST" ? "output_exists" : "operation_failed";
    const message = (error instanceof Error ? error.message : "CLI operation failed").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 1000);
    err(`${canonicalJson({ error: { code, message } })}\n`);
    return error instanceof CliError ? error.exitCode : error instanceof EvidenceError ? 7 : 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await runCli(process.argv.slice(2));
