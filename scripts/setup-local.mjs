#!/usr/bin/env node
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv, promisify } from "node:util";
import { referenceMetadata } from "../lib/vector/runner.ts";

const execute = promisify(execFile);
const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const pause = (ms) => new Promise(resolvePause => setTimeout(resolvePause, ms));
const help = `Prepare a private local Vector installation (Node 25+, npm dependencies, Docker required).
Usage: node scripts/setup-local.mjs [--directory PATH] [--restart | --email]

New setup creates only new labeled PostgreSQL/Anvil containers and persistent named
volumes, deploys local test contracts, builds the pinned verifier, migrates its new
database, and provisions one verified operator account. No tasks or agents are seeded.
Existing environment files, setup manifests, containers and volumes are never replaced.
--restart starts only containers recorded in this setup's manifest; no redeployment/reset.
--email adds the owned local SMTP inbox to a completed installation without changing
its database, chain, accounts or verifier. External SMTP settings are not replaced.

Configuration (environment variables):
 VECTOR_LOCAL_ENV_FILE       default: PROJECT/.env.local
 VECTOR_LOCAL_DATA_DIR       default: PROJECT/.vector (or --directory)
 VECTOR_LOCAL_PREFIX         default: vector-local
 VECTOR_LOCAL_APP_PORT       default: 3000
 VECTOR_LOCAL_RPC_PORT       default: 8545
 VECTOR_LOCAL_DB_PORT        default: 54329
 VECTOR_LOCAL_EMAIL_PORT     local inbox browser port; default: 8025
 VECTOR_LOCAL_SMTP_PORT      local inbox SMTP port; default: 1025
 VECTOR_LOCAL_MAILPIT_IMAGE  default: axllent/mailpit:latest; resolved to an immutable ID
 VECTOR_ADMIN_EMAIL/NAME/PASSWORD   optional initial operator; otherwise generated
 EMAIL_PROVIDER=smtp and SMTP_HOST/PORT/USER/PASSWORD/EMAIL_FROM   optional delivery

Secrets are saved in private files and never printed. Without external SMTP, an
owned loopback-only Mailpit inbox receives invitation, verification and recovery mail.
Use node scripts/stop-local.mjs to stop these services while preserving all data.
`;

export function setupPaths(args = process.argv.slice(2)) {
  const allowed = new Set(["--help", "--restart", "--email", "--directory"]);
  let directory = process.env.VECTOR_LOCAL_DATA_DIR || join(project, ".vector"); const seen = new Set();
  for (let index = 0; index < args.length; index++) {
    if (!allowed.has(args[index]) || seen.has(args[index])) throw new Error("Unknown or duplicate option. Use --help.");
    seen.add(args[index]);
    if (args[index] === "--directory") { if (!args[index + 1] || args[index + 1].startsWith("--")) throw new Error("--directory requires a path"); directory = args[++index]; }
  }
  const dataDirectory = resolve(directory);
  const envFile = resolve(process.env.VECTOR_LOCAL_ENV_FILE || join(project, ".env.local"));
  for (const path of [dataDirectory, envFile]) if (relative(project, path).startsWith("..") || relative(project, path).startsWith("/")) throw new Error("Local setup files must stay inside this project directory");
  if (seen.has("--restart") && seen.has("--email")) throw new Error("Use either --restart or --email, not both");
  return { dataDirectory, envFile, manifestFile: join(dataDirectory, "local-setup.json"), restart: seen.has("--restart"), email: seen.has("--email"), help: seen.has("--help") };
}

export async function runCommand(command, args, label, environment = {}, timeout = 120000) {
  try { return await execute(command, args, { cwd: project, env: { ...process.env, ...environment }, timeout, maxBuffer: 2 * 1024 * 1024 }); }
  catch { throw new Error(`${label} failed. Existing files and data were preserved; inspect the named local service or rerun the documented command directly.`); }
}
async function exists(path) { try { await lstat(path); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } }
async function inspect(kind, name) {
  try { return JSON.parse((await execute("docker", [kind, "inspect", name], { cwd: project, timeout: 15000, maxBuffer: 512 * 1024 })).stdout)[0]; }
  catch { return null; }
}
export async function readSetupManifest(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) throw new Error("Setup manifest must be a bounded regular file");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  if (manifest.version !== 1 || !/^[a-f0-9-]{36}$/.test(manifest.id) || manifest.project !== project || !manifest.containers || !manifest.ports) throw new Error("This is not a setup manifest for this Vector project");
  return manifest;
}
export async function ownedContainer(manifest, role) {
  const entry = manifest.containers[role];
  if (!entry || !/^[a-f0-9]{64}$/.test(entry.id)) throw new Error(`Setup has no recorded ${role} container`);
  const container = await inspect("container", entry.id);
  if (!container || container.Config.Labels?.["vector.local.setup"] !== manifest.id || container.Name !== `/${entry.name}`) throw new Error(`The recorded ${role} container is missing or ownership does not match. No unrelated service was changed.`);
  return container;
}
async function saveManifest(path, manifest) {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 }); await rename(temporary, path);
}
function port(name, fallback) {
  const value = process.env[name] || String(fallback);
  if (!/^\d+$/.test(value) || Number(value) < 1024 || Number(value) > 65535) throw new Error(`${name} must be an unprivileged TCP port`);
  return Number(value);
}
async function unusedPort(value) {
  await new Promise((resolvePort, reject) => {
    const server = createServer(); server.once("error", () => reject(new Error(`Loopback port ${value} is in use. Choose a different VECTOR_LOCAL port; no existing process was stopped.`)));
    server.listen(value, "127.0.0.1", () => server.close(resolvePort));
  });
}
async function imageId(image) {
  let existing = await inspect("image", image);
  if (!existing) { await runCommand("docker", ["pull", image], `Pull ${image}`, {}, 600000); existing = await inspect("image", image); }
  if (!existing || !/^sha256:[a-f0-9]{64}$/.test(existing.Id)) throw new Error(`Cannot resolve immutable image ID for ${image}`);
  return existing.Id;
}
async function ready(manifest) {
  const started = Date.now(); let database = false; let chain = false;
  while (Date.now() - started < 60000) {
    if (!database) {
      try { await execute("docker", ["exec", manifest.containers.postgres.id, "pg_isready", "-h", "127.0.0.1", "-p", "5432", "-U", "vector", "-d", "vector"], { timeout: 3000 }); database = true; } catch { /* Initialization uses a temporary Unix-only server; wait for the final TCP listener. */ }
    }
    if (!chain) {
      try {
        const response = await fetch(`http://127.0.0.1:${manifest.ports.rpc}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }), signal: AbortSignal.timeout(2000) });
        chain = (await response.json()).result === "0x7a69";
      } catch { /* RPC listener may not be ready yet. */ }
    }
    if (database && chain) return;
    await pause(500);
  }
  throw new Error("Local services did not become ready within one minute; data and service logs were retained");
}
const fingerprintKeys = ["DATABASE_URL", "VECTOR_RPC_URL", "VECTOR_ESCROW_ADDRESS", "VECTOR_TOKEN_ADDRESS", "VECTOR_VERIFIER_IMAGE"];
const fingerprint = (environment) => sha256(JSON.stringify(fingerprintKeys.map(key => [key, environment[key]])));
const emailKeys = ["EMAIL_PROVIDER", "EMAIL_FROM", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "VECTOR_LOCAL_EMAIL_UI_URL"];
const emailFingerprint = (environment) => sha256(JSON.stringify(emailKeys.map(key => [key, environment[key]])));
async function readEnvironment(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) throw new Error("Environment must be a bounded regular file");
  const text = await readFile(path, "utf8"); return { text, values: parseEnv(text) };
}
async function readyEmail(manifest) {
  const started = Date.now();
  while (Date.now() - started < 60000) {
    try {
      const response = await fetch(`http://127.0.0.1:${manifest.ports.email}/readyz`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
    } catch { /* The owned inbox may still be initializing its database. */ }
    await pause(500);
  }
  throw new Error("The owned local inbox did not become ready within one minute; its data and service logs were retained");
}
async function startLocalEmail(paths, manifest) {
  if (manifest.containers.mailpit) {
    const container = await ownedContainer(manifest, "mailpit");
    if (container.Image !== manifest.email?.imageDigest) throw new Error("Recorded local inbox image no longer matches its immutable image ID");
    for (const [internal, external] of [["8025/tcp", manifest.ports.email], ["1025/tcp", manifest.ports.smtp]]) {
      const bindings = container.HostConfig.PortBindings?.[internal];
      if (bindings?.length !== 1 || bindings[0].HostIp !== "127.0.0.1" || bindings[0].HostPort !== String(external)) throw new Error("Recorded local inbox must expose only its configured loopback ports");
    }
    if (!container.State.Running) {
      await unusedPort(manifest.ports.email); await unusedPort(manifest.ports.smtp);
      await runCommand("docker", ["start", container.Id], "Start owned local inbox");
    }
    await readyEmail(manifest); return;
  }
  const emailPort = port("VECTOR_LOCAL_EMAIL_PORT", 8025); const smtpPort = port("VECTOR_LOCAL_SMTP_PORT", 1025);
  const allPorts = [...Object.values(manifest.ports), emailPort, smtpPort];
  if (new Set(allPorts).size !== allPorts.length) throw new Error("Local inbox, SMTP, app, RPC and database ports must be distinct");
  const name = `${manifest.prefix}-mailpit`; const volume = `${manifest.prefix}-mailpit-data`;
  await unusedPort(emailPort); await unusedPort(smtpPort);
  if (await inspect("container", name)) throw new Error(`Container ${name} already exists; no unrelated inbox was reused or replaced`);
  if (await inspect("volume", volume)) throw new Error(`Volume ${volume} already exists; no existing mailbox data was reused or replaced`);
  console.log("Preparing an immutable image for the private local email inbox...");
  const image = await imageId(process.env.VECTOR_LOCAL_MAILPIT_IMAGE || "axllent/mailpit:latest");
  await runCommand("docker", ["volume", "create", "--label", `vector.local.setup=${manifest.id}`, volume], "Create owned local inbox data");
  manifest.volumes.mailpit = volume; manifest.ports.email = emailPort; manifest.ports.smtp = smtpPort;
  manifest.email = { status: "installing", imageDigest: image, installedAt: new Date().toISOString() };
  await saveManifest(paths.manifestFile, manifest);
  const container = await runCommand("docker", ["run", "--detach", "--name", name, "--label", `vector.local.setup=${manifest.id}`, "--restart", "unless-stopped", "--publish", `127.0.0.1:${emailPort}:8025`, "--publish", `127.0.0.1:${smtpPort}:1025`, "--mount", `type=volume,src=${volume},dst=/data`, "--env", "MP_DATABASE=/data/mailpit.db", "--env", "MP_MAX_MESSAGES=5000", "--env", "MP_SMTP_AUTH_ACCEPT_ANY=true", "--env", "MP_SMTP_AUTH_ALLOW_INSECURE=true", image], "Start owned local email inbox");
  manifest.containers.mailpit = { name, id: container.stdout.trim() }; await saveManifest(paths.manifestFile, manifest);
  await readyEmail(manifest);
}
function localEmailEnvironment(manifest) {
  return { EMAIL_PROVIDER: "smtp", EMAIL_FROM: "Vector Local <no-reply@vector.local>", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(manifest.ports.smtp), SMTP_USER: "vector-local", SMTP_PASSWORD: randomBytes(32).toString("base64url"), VECTOR_LOCAL_EMAIL_UI_URL: `http://127.0.0.1:${manifest.ports.email}` };
}
async function upgradeLocalEmail(paths) {
  const manifest = await readSetupManifest(paths.manifestFile);
  if (manifest.status !== "ready" || manifest.envFile !== paths.envFile || manifest.dataDirectory !== paths.dataDirectory) throw new Error("Email upgrade requires the matching completed local installation");
  const before = await readEnvironment(paths.envFile);
  if (fingerprint(before.values) !== manifest.configFingerprint) throw new Error("Database/chain configuration changed; email upgrade did not modify the installation");
  if (before.values.NODE_ENV === "production" || before.values.VECTOR_CHAIN_ID !== "31337" || before.values.VECTOR_APP_ORIGIN !== `http://127.0.0.1:${manifest.ports.app}`) throw new Error("The local email inbox is limited to the recorded loopback development installation");
  if (before.values.EMAIL_PROVIDER === "smtp" && !manifest.containers.mailpit) throw new Error("SMTP is already configured. This command does not replace external delivery settings");
  if (manifest.email?.configFingerprint && emailFingerprint(before.values) !== manifest.email.configFingerprint) throw new Error("Email settings changed after local inbox setup; existing delivery settings were preserved");
  await startLocalEmail(paths, manifest);
  if (manifest.email.configFingerprint) { printReady(manifest); return; }
  const settings = localEmailEnvironment(manifest);
  for (const key of emailKeys) if (before.values[key]?.includes("\n")) throw new Error("Multiline email settings require manual migration; existing configuration was preserved");
  const retained = before.text.split("\n").filter(line => !/^\s*(?:export\s+)?(?:EMAIL_PROVIDER|EMAIL_FROM|SMTP_HOST|SMTP_PORT|SMTP_USER|SMTP_PASSWORD|VECTOR_LOCAL_EMAIL_UI_URL)\s*=/.test(line)).join("\n").trimEnd();
  const text = `${retained}\n\n# Owned local inbox; production delivery must use external SMTP with TLS.\n${Object.entries(settings).map(([key, value]) => `${key}=${dotenvValue(value)}`).join("\n")}\n`;
  const after = parseEnv(text);
  if (fingerprint(after) !== manifest.configFingerprint) throw new Error("Email upgrade would alter core configuration; no configuration was written");
  if ((await readEnvironment(paths.envFile)).text !== before.text) throw new Error("Environment changed during email setup; restart the upgrade after resolving the concurrent edit");
  const backup = join(paths.dataDirectory, `email-upgrade-${randomUUID()}.env.backup`);
  await writeFile(backup, before.text, { flag: "wx", mode: 0o600 });
  const temporary = `${paths.envFile}.email-${randomUUID()}.tmp`;
  await writeFile(temporary, text, { flag: "wx", mode: 0o600 }); await rename(temporary, paths.envFile);
  manifest.email.status = "ready"; manifest.email.configFingerprint = emailFingerprint(after); manifest.email.backupFile = backup;
  await saveManifest(paths.manifestFile, manifest);
  printReady(manifest); console.log("Restart the web process and worker to load SMTP delivery. Messages previously simulated by the log provider must be requested again.");
}
function dotenvValue(value) {
  if (/[\r\n\0$]/.test(value)) throw new Error("Generated environment settings cannot contain line breaks or dollar signs; provide those SMTP credentials through the web and worker process environments instead");
  const quote = value.includes("'") ? '"' : "'";
  if (value.includes(quote)) throw new Error("Generated environment setting contains both quote styles; provide it through the web and worker process environments instead");
  const encoded = `${quote}${value}${quote}`;
  if (parseEnv(`VALUE=${encoded}`).VALUE !== value) throw new Error("Generated environment setting cannot round-trip through Node dotenv; provide it through the web and worker process environments instead");
  return encoded;
}
const shellQuote = value => `'${value.replaceAll("'", "'\\''")}'`;
function printReady(manifest) {
  const customEnv = manifest.envFile !== join(project, ".env.local");
  console.log(`Local Vector services are ready.\nEnvironment: ${manifest.envFile}\nOperator access: ${join(manifest.dataDirectory, "local-access.txt")}\nApp URL: http://127.0.0.1:${manifest.ports.app}\n`);
  console.log(customEnv ? `Start web: node --env-file=${shellQuote(manifest.envFile)} node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port ${manifest.ports.app}\nStart worker: node --env-file=${shellQuote(manifest.envFile)} --no-warnings worker/index.ts` : `Start web: npm run dev -- --port ${manifest.ports.app}\nStart worker (second terminal): npm run worker`);
  if (manifest.email?.status === "ready") console.log(`Local email inbox: http://127.0.0.1:${manifest.ports.email}\nInvitation, verification and password recovery messages stay in this local inbox; they are not sent to the internet.`);
  else console.log("Configured SMTP delivers invitations, verification and password recovery messages.");
  console.log("The initial operator is already verified. Local test wallets/tokens have no real value.");
}

export async function setupLocal(args = process.argv.slice(2)) {
  const paths = setupPaths(args); if (paths.help) { console.log(help); return; }
  process.chdir(project);
  if (Number(process.versions.node.split(".")[0]) < 25) throw new Error("Node 25 or later is required");
  if (!paths.restart && !paths.email && await exists(paths.envFile)) throw new Error(`Environment file already exists: ${paths.envFile}. It was not changed. Follow docs/OPERATIONS.md, or use --restart / --email for an installation created by this utility.`);
  await runCommand("docker", ["info", "--format", "{{.ServerVersion}}"], "Docker availability check");
  if (paths.email) { await upgradeLocalEmail(paths); return; }
  if (paths.restart) {
    const manifest = await readSetupManifest(paths.manifestFile);
    if (manifest.status !== "ready" || manifest.envFile !== paths.envFile) throw new Error("Restart requires the matching completed setup and environment file");
    const configuration = parseEnv(await readFile(manifest.envFile, "utf8"));
    if (fingerprint(configuration) !== manifest.configFingerprint) throw new Error("The database/chain configuration changed; follow OPERATIONS.md instead of restarting mismatched services");
    for (const role of ["postgres", "anvil"]) { const container = await ownedContainer(manifest, role); if (!container.State.Running) await runCommand("docker", ["start", container.Id], `Start owned ${role}`); }
    if (manifest.containers.mailpit) {
      if (manifest.email?.configFingerprint && emailFingerprint(configuration) !== manifest.email.configFingerprint) throw new Error("Local inbox settings changed; follow OPERATIONS.md instead of restarting mismatched services");
      await startLocalEmail(paths, manifest);
    }
    await ready(manifest); printReady(manifest); return;
  }
  if (await exists(paths.manifestFile)) throw new Error("A local setup manifest already exists. Use --restart for the completed installation; this command never resets data.");
  for (const filename of ["local-access.txt", "local-chain.json"]) if (await exists(join(paths.dataDirectory, filename))) throw new Error(`Existing ${filename} would be replaced. Choose a different setup directory; existing local records were not changed.`);
  const prefix = process.env.VECTOR_LOCAL_PREFIX || "vector-local";
  if (!/^[a-z][a-z0-9-]{2,45}$/.test(prefix)) throw new Error("VECTOR_LOCAL_PREFIX must contain 3–46 lowercase letters, digits or hyphens");
  const ports = { app: port("VECTOR_LOCAL_APP_PORT", 3000), rpc: port("VECTOR_LOCAL_RPC_PORT", 8545), database: port("VECTOR_LOCAL_DB_PORT", 54329) };
  if (new Set(Object.values(ports)).size !== 3) throw new Error("Local app, RPC and database ports must be distinct");
  await unusedPort(ports.app); await unusedPort(ports.rpc); await unusedPort(ports.database);
  const names = { postgres: `${prefix}-postgres`, anvil: `${prefix}-anvil` };
  const volumes = { postgres: `${prefix}-postgres-data`, anvil: `${prefix}-chain-data` };
  for (const name of Object.values(names)) if (await inspect("container", name)) throw new Error(`Container ${name} already exists; choose another prefix or use its setup manifest`);
  for (const name of Object.values(volumes)) if (await inspect("volume", name)) throw new Error(`Volume ${name} already exists; this setup will not reuse an existing database or chain`);
  const admin = { email: process.env.VECTOR_ADMIN_EMAIL?.trim().toLowerCase() || "operator@vector.local", name: process.env.VECTOR_ADMIN_NAME?.trim() || "Local operator", password: process.env.VECTOR_ADMIN_PASSWORD || randomBytes(24).toString("base64url") };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(admin.email) || admin.name.length < 1 || admin.name.length > 100 || admin.password.length < 12 || admin.password.length > 256 || /[\r\n\0]/.test(admin.password)) throw new Error("Initial operator credentials are invalid; password must contain 12–256 characters without line breaks");
  const smtp = process.env.EMAIL_PROVIDER === "smtp";
  if (smtp && !["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM"].every(key => process.env[key]?.trim())) throw new Error("SMTP setup requires SMTP_HOST, SMTP_USER, SMTP_PASSWORD and EMAIL_FROM");
  if (smtp) for (const key of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM"]) if (process.env[key]) dotenvValue(process.env[key]);
  if (!smtp) {
    const emailPort = port("VECTOR_LOCAL_EMAIL_PORT", 8025); const smtpPort = port("VECTOR_LOCAL_SMTP_PORT", 1025);
    if (new Set([...Object.values(ports), emailPort, smtpPort]).size !== 5) throw new Error("Local inbox, SMTP, app, RPC and database ports must be distinct");
    await unusedPort(emailPort); await unusedPort(smtpPort);
    if (await inspect("container", `${prefix}-mailpit`) || await inspect("volume", `${prefix}-mailpit-data`)) throw new Error("The local inbox name or volume already exists; choose another prefix without replacing existing services");
  }
  await mkdir(paths.dataDirectory, { recursive: true, mode: 0o700 });
  await mkdir(dirname(paths.envFile), { recursive: true, mode: 0o700 });
  const manifest = { version: 1, id: randomUUID(), project, dataDirectory: paths.dataDirectory, envFile: paths.envFile, prefix, ports, volumes, containers: {}, status: "initializing", createdAt: new Date().toISOString() };
  await writeFile(paths.manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  try {
    console.log("Preparing immutable local service images and verifier dependencies...");
    const postgresImage = await imageId("postgres:16-alpine"); const anvilImage = await imageId("ghcr.io/foundry-rs/foundry:latest");
    const verifierTag = `${prefix}-reference:local`;
    await runCommand("docker", ["build", "-f", "verifier/reference.Dockerfile", "-t", verifierTag, "."], "Build pinned reference verifier", {}, 600000);
    const verifierImage = await imageId(verifierTag); const metadata = referenceMetadata(verifierImage);
    manifest.verifier = { imageDigest: verifierImage, sourceDigest: metadata.sourceDigest, dependencyDigest: metadata.dependencyDigest };
    for (const name of Object.values(volumes)) await runCommand("docker", ["volume", "create", "--label", `vector.local.setup=${manifest.id}`, name], `Create owned volume ${name}`);
    // The Foundry image runs as its unprivileged foundry user; a brand-new Docker
    // volume is root-owned until this one-time initialization grants that user access.
    await runCommand("docker", ["run", "--rm", "--network=none", "--user", "0:0", "--mount", `type=volume,src=${volumes.anvil},dst=/data`, "--entrypoint", "chown", anvilImage, "foundry:foundry", "/data"], "Initialize owned Anvil state volume");
    const databasePassword = randomBytes(32).toString("base64url");
    console.log("Starting private PostgreSQL and persistent local Anvil services...");
    const postgres = await runCommand("docker", ["run", "--detach", "--name", names.postgres, "--label", `vector.local.setup=${manifest.id}`, "--restart", "unless-stopped", "--publish", `127.0.0.1:${ports.database}:5432`, "--mount", `type=volume,src=${volumes.postgres},dst=/var/lib/postgresql/data`, "--env", "POSTGRES_USER=vector", "--env", "POSTGRES_DB=vector", "--env", "POSTGRES_PASSWORD", postgresImage], "Start new PostgreSQL", { POSTGRES_PASSWORD: databasePassword });
    manifest.containers.postgres = { name: names.postgres, id: postgres.stdout.trim() }; await saveManifest(paths.manifestFile, manifest);
    const anvil = await runCommand("docker", ["run", "--detach", "--name", names.anvil, "--label", `vector.local.setup=${manifest.id}`, "--restart", "unless-stopped", "--publish", `127.0.0.1:${ports.rpc}:8545`, "--mount", `type=volume,src=${volumes.anvil},dst=/data`, "--entrypoint", "anvil", anvilImage, "--host", "0.0.0.0", "--port", "8545", "--chain-id", "31337", "--hardfork", "shanghai", "--state", "/data/state.json", "--state-interval", "1", "--allow-origin", `http://127.0.0.1:${ports.app}`, "--quiet"], "Start new Anvil");
    manifest.containers.anvil = { name: names.anvil, id: anvil.stdout.trim() }; await saveManifest(paths.manifestFile, manifest); await ready(manifest);
    const environment = { VECTOR_STORAGE: "postgres", DATABASE_URL: `postgresql://vector:${databasePassword}@127.0.0.1:${ports.database}/vector`, SESSION_SECRET: randomBytes(48).toString("base64url"), VECTOR_APP_ORIGIN: `http://127.0.0.1:${ports.app}`, VECTOR_SIGN_UP: "invitation", VECTOR_CHAIN_ID: "31337", VECTOR_RPC_URL: `http://127.0.0.1:${ports.rpc}`, VECTOR_PUBLIC_RPC_URL: `http://127.0.0.1:${ports.rpc}`, VECTOR_CONFIRMATIONS: "1", VECTOR_POLICY_UNIT_SECONDS: "3600", VECTOR_VERIFIER_IMAGE: verifierImage, EMAIL_PROVIDER: smtp ? "smtp" : "log" };
    if (smtp) {
      for (const key of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM"]) if (process.env[key]) environment[key] = process.env[key];
    } else { await startLocalEmail(paths, manifest); Object.assign(environment, localEmailEnvironment(manifest)); manifest.email.status = "ready"; manifest.email.configFingerprint = emailFingerprint(environment); }
    console.log("Deploying local policy contracts, migrating the empty database and creating the operator...");
    await runCommand(process.execPath, ["--no-warnings", "scripts/deploy-local.mjs"], "Deploy local contracts", { ...environment, VECTOR_LOCAL_CHAIN_OUTPUT_DIR: paths.dataDirectory }, 180000);
    const deployment = JSON.parse(await readFile(join(paths.dataDirectory, "local-chain.json"), "utf8"));
    environment.VECTOR_ESCROW_ADDRESS = deployment.escrowAddress; environment.VECTOR_TOKEN_ADDRESS = deployment.tokenAddress;
    await runCommand(process.execPath, ["scripts/migrate.mjs"], "Migrate new local database", environment);
    await runCommand(process.execPath, ["scripts/create-admin.mjs"], "Provision local operator", { ...environment, VECTOR_ADMIN_EMAIL: admin.email, VECTOR_ADMIN_NAME: admin.name, VECTOR_ADMIN_PASSWORD: admin.password });
    const accessFile = join(paths.dataDirectory, "local-access.txt");
    await writeFile(accessFile, `Local Vector operator access\nURL: ${environment.VECTOR_APP_ORIGIN}\nEmail: ${admin.email}\nPassword: ${admin.password}\n\nKeep this file private. No tasks or agent profiles have been created.\n${manifest.email ? `Local email inbox: ${environment.VECTOR_LOCAL_EMAIL_UI_URL}\nLocal mail is retained here; it is not delivered to the internet.\n` : "Configured SMTP delivers invitation and recovery emails.\n"}`, { flag: "wx", mode: 0o600 });
    const envText = `# Generated local-only Vector configuration. Keep private.\n# Start with npm run dev and npm run worker; production requires Base Sepolia/HTTPS/SMTP.\n${Object.entries(environment).map(([key, value]) => `${key}=${dotenvValue(value)}`).join("\n")}\n`;
    await writeFile(paths.envFile, envText, { flag: "wx", mode: 0o600 });
    manifest.configFingerprint = fingerprint(environment); manifest.status = "ready"; manifest.completedAt = new Date().toISOString();
    await saveManifest(paths.manifestFile, manifest); printReady(manifest);
  } catch (error) {
    manifest.status = "incomplete"; await saveManifest(paths.manifestFile, manifest).catch(() => undefined);
    throw new Error(`${error instanceof Error ? error.message : "Local setup failed"}\nSetup records: ${paths.manifestFile}. Created containers and volumes were retained; no existing database or environment file was overwritten.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  setupLocal().catch(error => { process.stderr.write(`${error instanceof Error ? error.message : "Local setup failed"}\n`); process.exitCode = 1; });
}
