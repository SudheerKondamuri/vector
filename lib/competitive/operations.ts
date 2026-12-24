/**
 * How this deployment is doing, for the people who run it: each part in plain words and, where something does not work, what to do.
 * Only administrators see it, and only in the browser. An administrator is no party to a task, so tasks appear by their ID alone.
 */
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { signUpTerms } from "../platform/request.ts";
import { storeFromEnv, storeWorks } from "../storage/store.ts";
import { committedEvaluator } from "../verification/evaluator.ts";
import { configurationReport } from "./config.ts";
import { walletNetwork } from "./network.ts";
import { recentRestore } from "./restores.ts";
import { transaction } from "./service.ts";
import { settlementProfile } from "./validation.ts";
import { explainError } from "./verification.ts";

export interface Part {
  name: string;
  /** `off`: not set up, or not known. Nothing is wrong. */
  state: "ok" | "attention" | "off";
  text: string;
  /** When it was last seen to work, or since when it does not. */
  at?: string;
  todo?: string;
  /** For a Docker Compose deployment, on the server. */
  commands?: string[];
  tasks?: { id: string; note?: string }[];
}

/** Seconds after which a process that reports every 15 seconds counts as stopped. */
const SILENT = 120;
const LONG_WAIT = 1800;
const MAX_ACCOUNTS = 10_000;
const GIB = 1024 ** 3;

const counted = (n: number, one: string, many: string) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
const size = (bytes: number) => bytes >= GIB ? `${(bytes / GIB).toFixed(1)} GiB` : `${Math.ceil(bytes / 1024 ** 2)} MiB`;
const logs = (service: string) => `docker compose logs --tail 50 ${service}`;
const start = (service: string) => `docker compose up -d ${service}`;

type Process = { kind: string | null; address: string | null; version: string; sandbox: string | null; boundary: string | null; funded: boolean | null; at: Date; age: number };
type Facts = Awaited<ReturnType<typeof facts>>;

async function facts(client: PoolClient, chainId: number | null) {
  const rows = async <T extends object>(sql: string, values: unknown[] = []) => (await client.query<T>(sql, values)).rows;
  const one = async <T extends object>(sql: string, values: unknown[] = []) => (await rows<T>(sql, values))[0];
  return {
    processes: await rows<Process>(`SELECT DISTINCT ON (kind, address) * FROM (SELECT capabilities->>'kind' AS kind, capabilities->>'address' AS address, version, capabilities->>'sandbox' AS sandbox,
        capabilities->>'boundary' AS boundary, (capabilities->>'funded')::boolean AS funded, last_seen_at AS at, extract(epoch FROM clock_timestamp() - last_seen_at)::float8 AS age
      FROM vector_worker_heartbeats) p ORDER BY kind, address, at DESC`),
    // A sponsor's trial of the checks waits in the same way as a submission.
    queue: await one<{ waiting: number; running: number; oldest: Date | null; age: number | null }>(`SELECT count(*) FILTER (WHERE NOT running)::int AS waiting, count(*) FILTER (WHERE running)::int AS running,
        min(since) FILTER (WHERE NOT running) AS oldest, extract(epoch FROM clock_timestamp() - min(since) FILTER (WHERE NOT running))::float8 AS age
      FROM (SELECT status = 'running' AS running, available_at AS since FROM vector_competitive_jobs WHERE status = 'running' OR (status = 'queued' AND available_at <= clock_timestamp())
        UNION ALL SELECT status = 'running', requested_at FROM vector_setup_checks WHERE status IN ('queued', 'running')) j`),
    // What a reviewer declared impossible to check, and what is decided already, waits for nobody here.
    unchecked: await rows<{ id: string; code: string; diagnostic: string | null; at: Date; total: number }>(`SELECT s.task_id AS id, j.last_error AS code, j.unresolved_at AS at, count(*) OVER ()::int AS total,
        (SELECT a.diagnostic FROM vector_competitive_verification_attempts a WHERE a.submission_id = j.submission_id ORDER BY a.attempt DESC LIMIT 1) AS diagnostic
      FROM vector_competitive_jobs j JOIN vector_competitive_submissions s ON s.id = j.submission_id WHERE j.status = 'unresolved' AND j.last_error <> 'declared-unrecoverable'
        AND NOT EXISTS (SELECT FROM vector_competitive_resolutions r WHERE r.task_id = s.task_id)
        AND NOT EXISTS (SELECT FROM vector_competitive_chain_cursors c WHERE c.task_id = s.task_id AND c.complete) ORDER BY j.unresolved_at DESC LIMIT 5`),
    clock: await one<{ block: string; at: Date; age: number; behind: number }>(`SELECT head_number::text AS block, observed_at AS at, extract(epoch FROM clock_timestamp() - observed_at)::float8 AS age,
        extract(epoch FROM observed_at)::float8 - head_timestamp::float8 AS behind FROM vector_competitive_chain_clock WHERE chain_id = $1`, [chainId]),
    replaced: await rows<{ id: string }>("SELECT task_id AS id FROM vector_competitive_chain_cursors WHERE last_error = 'reorg-detected' AND NOT complete ORDER BY updated_at LIMIT 5"),
    // Rewards in escrow, as recorded last, by the attestor that their agreements name.
    held: await rows<{ attestor: string | null; tasks: number }>(`SELECT convert_from(m.content, 'UTF8')::jsonb->'settlement'->>'attestor' AS attestor, count(*)::int AS tasks
      FROM vector_competitive_tasks t JOIN vector_competitive_manifests m ON m.task_id = t.id
      WHERE (SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1) = 1 GROUP BY 1`),
    contradicted: await rows<{ id: string; tx: string; recorded: boolean }>(`SELECT s.task_id AS id, s.tx_hash AS tx, r.task_id IS NOT NULL AS recorded
      FROM vector_competitive_settlement_receipts s LEFT JOIN vector_competitive_resolutions r ON r.task_id = s.task_id
      CROSS JOIN LATERAL (SELECT convert_from(r.content, 'UTF8')::jsonb AS document) d
      WHERE s.event IN ('paid', 'refunded', 'unresolved-refunded') AND s.observed_at > clock_timestamp() - interval '30 days'
        AND (r.task_id IS NULL OR s.content->>'resolutionHash' <> r.digest OR lower(s.content->>'recipient') <> lower(d.document->>'recipient')
          OR s.event <> CASE d.document->>'decision' WHEN 'pay' THEN 'paid' WHEN 'refund' THEN 'refunded' ELSE 'unresolved-refunded' END) ORDER BY s.observed_at DESC LIMIT 5`),
    // Failures count until an email got through after them.
    email: await one<{ failed: number; error: string | null; at: Date | null }>(`SELECT count(*)::int AS failed, (array_agg(error_message ORDER BY claimed_at DESC))[1] AS error, max(claimed_at) AS at
      FROM vector_outbox WHERE sent_at IS NULL AND error_message IS NOT NULL AND claimed_at > coalesce((SELECT max(sent_at) FROM vector_outbox), '-infinity')`),
    files: await one<{ files: number; bytes: number }>("SELECT count(*)::int AS files, coalesce(sum(size_bytes), 0)::float8 AS bytes FROM vector_objects"),
    database: await one<{ bytes: number }>("SELECT pg_database_size(current_database())::float8 AS bytes"),
    accounts: await one<{ accounts: number }>("SELECT count(*)::int AS accounts FROM vector_accounts"),
    backup: await one<{ at: Date | null; age: number | null }>("SELECT max(finished_at) AS at, extract(epoch FROM clock_timestamp() - max(finished_at))::float8 AS age FROM vector_backups"),
    restored: await recentRestore(client),
  };
}

function worker({ processes }: Facts): Part {
  const name = "Worker";
  const found = processes.find(item => item.kind === "competitive");
  if (!found || found.age > SILENT) return { name, state: "attention", at: found?.at.toISOString(),
    text: `${found ? "The worker has stopped." : "No worker has ever run."} Until it runs, no submission is checked, no email is sent, and payments on the chain go unnoticed.`,
    todo: "Start it, and read why it stopped.", commands: [start("worker"), logs("worker")] };
  const at = found.at.toISOString();
  if (found.version !== `competitive/${committedEvaluator().version}`) return { name, state: "attention", at,
    text: "The worker and the website are from different releases, so they may not check work in the same way.", todo: "Start both from the same release.", commands: ["docker compose up -d --build"] };
  if (found.sandbox !== "none" && !found.boundary) return { name: "Sandbox", state: "attention", at,
    text: "The worker runs, but the sandbox does not answer. Checks that run submitted code fail.", todo: "Start it, and read why it stopped.", commands: [start("sandbox"), logs("sandbox")] };
  return { name, state: "ok", at, text: found.sandbox === "none" ? "It runs. Checks that run submitted code are switched off." : `It runs. Submitted code is run in ${found.boundary === "microvm" ? "virtual machines" : "containers"}.` };
}

function checks({ queue, unchecked }: Facts): Part[] {
  const { waiting, running, oldest, age } = queue;
  const parts: Part[] = [{ name: "Checks", state: age !== null && age > LONG_WAIT ? "attention" : "ok", at: oldest?.toISOString(),
    text: waiting || running ? `${counted(waiting, "check waits", "checks wait")}, ${running} running.` : "Nothing is waiting.",
    ...(age !== null && age > LONG_WAIT ? { todo: "Checks run one after the other, each for as long as its agreement allows. If the worker runs and nothing moves for hours, read what it says.", commands: [logs("worker")] } : {}) }];
  if (unchecked.length) parts.push({ name: "Failed checks", state: "attention", at: unchecked[0].at.toISOString(),
    text: `${counted(unchecked[0].total, "submission", "submissions")} could not be checked, because the check itself failed.`,
    todo: "Repair the cause. After that the participant or the sponsor can ask for another try on the task's page.", commands: [logs("worker"), logs("sandbox")],
    tasks: unchecked.map(({ id, code, diagnostic }) => ({ id, note: `${explainError(code)}${diagnostic ? ` Reported: ${diagnostic.slice(0, 300)}` : ""}` })) });
  return parts;
}

function chain({ clock, replaced }: Facts, working: boolean): Part[] {
  const name = "Chain";
  const network = walletNetwork();
  if (!network || !process.env.VECTOR_COMPETITIVE_RPC_URL) return [{ name, state: "off", text: "No chain is set up. Tasks can be written, but not committed or funded." }];
  const at = clock?.at.toISOString();
  const own = network.chainId === 31337;
  const parts: Part[] = [];
  // The worker reads the chain. While it does not run, the last look says nothing about the chain.
  if (!working) parts.push({ name, state: "off", at, text: `Not known, because the worker reads ${network.name}.` });
  else if (!clock || clock.age > SILENT) parts.push({ name, state: "attention", at, text: `${network.name} does not answer. Nobody can fund, submit, review or be paid until it does.`,
    todo: own ? "Start the chain, and read why it stopped." : "Check the RPC service named in VECTOR_COMPETITIVE_RPC_URL.", commands: own ? [start("anvil"), logs("anvil")] : [logs("worker")] });
  else if (!own && clock.behind > 600) parts.push({ name, state: "attention", at, text: `The RPC service is ${Math.round(clock.behind / 60)} minutes behind ${network.name}. Deadlines are judged by its last block, ${clock.block}.`,
    todo: "Ask the provider of the RPC service, or use another one in VECTOR_COMPETITIVE_RPC_URL." });
  else parts.push({ name, state: "ok", at, text: `${network.name} answers. Its last block is ${clock.block}.` });
  if (replaced.length) parts.push({ name: "Replaced blocks", state: "attention", tasks: replaced, text: "The chain no longer has a block that Vector had read already. For these tasks it stopped reading.",
    todo: "Find the block from which the chain differs, then read the tasks again from there: docs/BASE_SEPOLIA_DEPLOYMENT.md, “Reorganizations”.", commands: ["docker compose exec -T worker node scripts/competitive-cursor.mjs --status"] });
  return parts;
}

function payments({ held, contradicted }: Facts): Part {
  const name = "Payments";
  if (contradicted.length) return { name, state: "attention", tasks: contradicted.map(({ id, tx, recorded }) => ({ id, note: `${recorded ? "The transaction differs from the recorded outcome" : "No outcome is recorded"}: ${tx}` })),
    text: "The escrow was settled in a way that Vector's records do not explain.", todo: "Compare each transaction with the task's submissions. After a restore from a backup it can be a payment whose records are lost; otherwise a key was misused." };
  const total = held.reduce((sum, item) => sum + item.tasks, 0);
  return { name, state: "ok", text: total ? `${counted(total, "reward is", "rewards are")} in escrow.` : "No reward is in escrow." };
}

/** One for new agreements, and one for each earlier address that a reward in escrow still depends on. */
function attestors({ processes, held }: Facts, current: string | null): Part[] {
  const needed = new Map(held.filter(item => item.attestor).map(item => [item.attestor!, item.tasks]));
  if (current && !needed.has(current)) needed.set(current, 0);
  if (!needed.size) return [{ name: "Attestor", state: "off", text: "None is set up. Every task needs two reviewers, and a winner is paid when a reviewer or the sponsor signs." }];
  return [...needed].map(([address, tasks]): Part => {
    const name = address === current ? "Attestor" : "Earlier attestor";
    const found = processes.find(item => item.kind === "attestor" && item.address === address);
    const depend = tasks ? ` ${counted(tasks, "reward in escrow depends", "rewards in escrow depend")} on it.` : "";
    if (!found || found.age > SILENT) return { name, state: "attention", at: found?.at.toISOString(), text: `The attestor ${address} ${found ? "has stopped" : "has never run"}. Until it runs, winners are paid only if a reviewer or the sponsor signs, and nobody stops a wrong announcement.${depend}`,
      todo: address === current ? "Start it, and read why it stopped." : "Agreements keep the attestor they were made with. Run a second one with its key until they are settled.", commands: address === current ? [start("attestor"), logs("attestor")] : [] };
    const at = found.at.toISOString();
    if (found.funded === false) return { name, state: "attention", at, text: `The attestor ${address} has no ether for network fees. It signs, but somebody else has to send every transaction.${depend}`, todo: "Send it a little test ether." };
    return { name, state: "ok", at, text: `It runs as ${address}.${depend}` };
  });
}

function email({ email: { failed, error, at } }: Facts): Part {
  const name = "Email";
  const open = signUpTerms() === "open";
  if ((process.env.EMAIL_PROVIDER || "log") === "log") return { name, state: "off", text: `Emails are not sent. Nobody can ${open ? "confirm a new account or " : ""}reset a password by email.` };
  if (failed) return { name, state: "attention", at: at?.toISOString(), text: `${counted(failed, "email", "emails")} could not be sent. The mail server's last answer: ${error!.slice(0, 300)}`,
    todo: "Check SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD and EMAIL_FROM in .env, then start Vector again. Links that ended meanwhile are not sent any more: people have to ask for new ones.", commands: ["docker compose up -d"] };
  return { name, state: "ok", text: "Emails are sent." };
}

async function files({ files: { files: stored, bytes } }: Facts): Promise<Part> {
  const name = "Files";
  const store = storeFromEnv();
  if (!store) return { name, state: "off", text: "No file storage is set up. Repositories, large files and change sets cannot be uploaded." };
  const amount = `${counted(stored, "file", "files")}, ${size(bytes)}.`;
  if (!await storeWorks(store)) return { name, state: "attention", text: `Files cannot be written, so uploads and deliveries fail. Stored: ${amount}`,
    todo: "Read what the website says about the file storage. A full disk is the most common cause.", commands: ["df -h", logs("web")] };
  const space = await store.space?.();
  if (space && (space.free < 2 * GIB || space.free < space.total / 20)) return { name, state: "attention", text: `Only ${size(space.free)} of the disk is free. When it is full, uploads and the database stop. Stored: ${amount}`,
    todo: "Free some space, or use a larger disk.", commands: ["df -h", "docker system df"] };
  return { name, state: "ok", text: `${amount}${space ? ` ${size(space.free)} of the disk is free.` : ""}` };
}

function records({ database, accounts: { accounts }, backup, restored }: Facts): Part[] {
  const join = signUpTerms() === "open" ? "Anybody can create one." : "New people need an invitation.";
  return [
    { name: "Database", state: "ok", text: `PostgreSQL answers. It uses ${size(database.bytes)}.` },
    accounts >= MAX_ACCOUNTS * 0.9
      ? { name: "Accounts", state: "attention", text: `${counted(accounts, "account", "accounts")} of at most ${MAX_ACCOUNTS.toLocaleString("en")}. After that nobody else can join.` }
      : { name: "Accounts", state: "ok", text: `${counted(accounts, "account", "accounts")}. ${join}` },
    !backup.at ? { name: "Backup", state: "off", text: "Vector knows of no backup. scripts/backup-host.sh makes one of everything that would be lost with this server.", commands: ["scripts/backup-host.sh /var/backups/vector"] }
      : backup.age! > 25 * 3600 ? { name: "Backup", state: "attention", at: backup.at.toISOString(), text: "The last backup is more than a day old. Whatever was recorded since would be lost with this server.",
        todo: "Make one, and see why it no longer happens by itself.", commands: ["scripts/backup-host.sh /var/backups/vector"] }
      : { name: "Backup", state: "ok", at: backup.at.toISOString(), text: "Made in the last day." },
    ...(restored ? [{ name: "Restore", state: "off", at: restored.until, text: `This server was restored from a backup. What was recorded from ${restored.from} to ${restored.until} is missing, and everybody is told so for two weeks.` } satisfies Part] : []),
  ];
}

export async function operations(token: string) {
  const { problems } = configurationReport();
  let profile: ReturnType<typeof settlementProfile> = null;
  try { profile = settlementProfile(); } catch { /* One of the problems. */ }
  const found = await transaction(token, (client, actor) => {
    if (!actor.isAdmin) throw new PilotError(403, "Only an administrator can see how this server is doing.");
    return facts(client, profile?.chainId ?? null);
  });
  const settings: Part = problems.length
    ? { name: "Settings", state: "attention", text: problems.join(" "), todo: "Correct them in .env, then start Vector again.", commands: ["docker compose up -d"] }
    : { name: "Settings", state: "ok", text: "All settings are valid." };
  const running = worker(found);
  const working = running.state === "ok" || running.name === "Sandbox";
  return { checkedAt: new Date().toISOString(),
    parts: [settings, running, ...checks(found), ...(profile || !problems.length ? chain(found, working) : []), payments(found), ...attestors(found, profile?.attestor ?? null), email(found), await files(found), ...records(found)] };
}
