#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { getReferenceBundle } from "../lib/pilot-verifier/reference.ts";
import { canonicalJson, commitment, sha256 } from "../lib/vector/canonical.ts";
import { buildEvidenceBundle, compareEvidence, replayEvidenceBundle, validateEvidenceBundle } from "../lib/vector/evidence.ts";
import { containerArguments, referenceMetadata, runVerification, RUNNER_LIMITS } from "../lib/vector/runner.ts";

const execute = promisify(execFile);
const args = process.argv.slice(2);
const development = args.includes("--development-reference");
const image = args.includes("--image") ? args[args.indexOf("--image") + 1] : process.env.VECTOR_VERIFIER_IMAGE;
if (!development && !image) throw new Error("Supply --image sha256:IMAGE_ID or VECTOR_VERIFIER_IMAGE; alternatively explicitly opt into --development-reference");
const metadata = referenceMetadata(development ? "development-reference" : image);
const manifest = {
  schemaVersion: 1, taskId: `smoke-${randomUUID()}`,
  inputs: { sourceSha256: metadata.sourceSha256, sourcePath: metadata.sourcePath, baseCommit: metadata.baseCommit },
  adapter: { id: metadata.id, sourceDigest: metadata.sourceDigest, dependencyDigest: metadata.dependencyDigest, imageDigest: metadata.imageDigest },
  acceptance: { minImprovementPct: 10 },
  environment: { architecture: metadata.architecture, compiler: metadata.compiler, seed: 0, locale: "C", timezone: "UTC" }, limits: RUNNER_LIMITS
};
const mode = development ? "development-reference" : "container";
const patch = getReferenceBundle().patch;
const result = await runVerification({ manifest, patch, mode });
assert.equal(result.outcome, "passed", result.reason);
const bundle = buildEvidenceBundle({ manifest, patch, evidence: result });
const replayed = await replayEvidenceBundle(bundle, { expectedRoot: bundle.root, mode });
assert.equal(compareEvidence(result, replayed).diagnosis, "matching");
const tampered = structuredClone(bundle);
tampered.files["artifact.patch"] += "\n";
tampered.index["artifact.patch"] = `sha256:${sha256(tampered.files["artifact.patch"])}`;
tampered.root = commitment({ schemaVersion: 1, index: tampered.index });
assert.throws(() => validateEvidenceBundle(tampered, bundle.root), /trusted submission/);
const failure = await runVerification({ manifest, patch: patch.replace("+                total += i;", "+                total += 1;"), mode });
assert.equal(failure.outcome, "failed", failure.reason);
let isolation;
if (!development) {
  const stage = await mkdtemp(join(tmpdir(), "vector-isolation-smoke-"));
  const name = `vector-isolation-${randomUUID()}`;
  try {
    await chmod(stage, 0o755);
    const invocation = containerArguments(image, stage, name);
    const probe = `const fs=require('node:fs');const os=require('node:os');let readOnly=false;try{fs.writeFileSync('/must-not-write','x')}catch(e){readOnly=e.code==='EROFS'};const status=fs.readFileSync('/proc/self/status','utf8');console.log(JSON.stringify({uid:process.getuid(),readOnly,network:Object.keys(os.networkInterfaces()),capabilities:status.match(/^CapEff:\\s*(.+)$/m)[1],noNewPrivileges:status.match(/^NoNewPrivs:\\s*(.+)$/m)[1],memory:fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim(),pids:fs.readFileSync('/sys/fs/cgroup/pids.max','utf8').trim(),cpu:fs.readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim(),secrets:['VECTOR_TOKEN','DATABASE_URL','PRIVATE_KEY'].filter(k=>process.env[k])}));`;
    invocation.splice(invocation.length - 1, 1, "-e", probe);
    const output = await execute("docker", invocation, { timeout: 15_000, maxBuffer: 131_072 });
    isolation = JSON.parse(output.stdout);
    assert.equal(isolation.uid, 10001); assert.equal(isolation.readOnly, true);
    assert.deepEqual(isolation.network, ["lo"]); assert.match(isolation.capabilities, /^0+$/);
    assert.equal(isolation.noNewPrivileges, "1"); assert.equal(isolation.memory, String(768 * 1024 * 1024));
    assert.equal(isolation.pids, "64"); assert.equal(isolation.cpu, "100000 100000"); assert.deepEqual(isolation.secrets, []);
    const remaining = await execute("docker", ["ps", "-a", "--filter", `name=${name}`, "--format", "{{.Names}}"]);
    assert.equal(remaining.stdout.trim(), "");
  } finally {
    try { await execute("docker", ["rm", "--force", name]); } catch { /* --rm already removed it. */ }
    await rm(stage, { force: true, recursive: true });
  }
}
const report = { mode, imageDigest: metadata.imageDigest, evidenceRoot: bundle.root, original: result.outcome, replay: replayed.outcome, comparison: compareEvidence(result, replayed), negativeArtifact: failure.outcome, selfConsistentTamperRejected: true, checks: result.checks.length, metrics: result.metrics.length, elapsedMs: result.resources.elapsedMs, ...(isolation ? { isolation } : {}) };
if (args.includes("--output")) await writeFile(args[args.indexOf("--output") + 1], `${canonicalJson(report)}\n`, { flag: "wx", mode: 0o600 });
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
