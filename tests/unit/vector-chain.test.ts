import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, getAddress, type Hex } from "viem";
import type { ReviewerGrant, StoredUser } from "../../lib/pilot-server/store";
import type { VectorEvent, VectorTask } from "../../lib/vector/types.ts";
import type { VectorRunResult } from "../../lib/vector/runner.ts";
import type { PolicyTerms } from "../../lib/vector/chain-contract.ts";

const harness = vi.hoisted(() => ({
  state: { tasks: [] as VectorTask[], users: [] as StoredUser[], events: [] as VectorEvent[], reviewerGrants: [] as ReviewerGrant[] },
  now: BigInt(1000),
  onchain: null as null | { terms: PolicyTerms; sponsor: string; agent: string; status: number; submissionHash: string; evidenceRoot: string; verification: number; proposal: number; proposalReason: string; proposalCriterion: string; sponsorChallenged: boolean; agentChallenged: boolean; primaryReviewed: boolean; backupReviewed: boolean },
  client: { getChainId: vi.fn(), getBlockNumber: vi.fn(), getBlock: vi.fn(), readContract: vi.fn(), getTransactionReceipt: vi.fn(), getTransaction: vi.fn(), call: vi.fn() },
}));
vi.mock("viem", async (importOriginal) => ({ ...await importOriginal<typeof import("viem")>(), createPublicClient: () => harness.client }));
vi.mock("../../lib/pilot-server/store.ts", () => ({ getPilotStore: () => ({ read: async () => structuredClone(harness.state), mutate: async (fn: (state: typeof harness.state) => unknown) => fn(harness.state) }) }));
vi.mock("../../lib/pilot-server/auth.ts", () => ({ requireUser: (_: unknown, token?: string) => ({ id: token || "sponsor", name: token || "Sponsor" }) }));
vi.mock("../../lib/vector/service.ts", () => ({ protocol: (state: typeof harness.state) => state, accessibleTask: (state: typeof harness.state, id: string) => state.tasks.find(task => task.id === id)!, event: vi.fn() }));

import { recordTransaction, synchronizeTask, termsFor, transactionPlan } from "../../lib/vector/chain.ts";
import { textHash } from "../../lib/vector/model.ts";
import { vectorPolicyEscrowAbi } from "../../lib/vector/chain-contract.ts";

const address = (letter: string) => `0x${letter.repeat(40)}` as Hex;
const digest = (letter: string) => `0x${letter.repeat(64)}` as Hex;
const sponsor = address("a"), agent = address("b"), primary = address("c"), backup = address("d"), contract = address("e"), token = address("f");
const txHash = digest("9"), blockHash = digest("8"), reason = "Criterion checks reproducibly passed.", reasonHash = textHash(reason);
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const missingReceipt = () => Object.assign(new Error("Receipt not found"), { name: "TransactionReceiptNotFoundError" });
function taskFixture(): VectorTask {
  return {
    id: "task-1", ownerId: "sponsor", agentId: "agent", primaryReviewerId: "primary", backupReviewerId: "backup", title: "Task", description: "Description", status: "submitted", createdAt: iso(900), updatedAt: iso(900),
    taskHash: digest("1"), manifestHash: digest("2"), policyHash: digest("3"), criteriaRoot: digest("4"),
    manifest: {
      schemaVersion: 1, taskId: "task-1", title: "Task", description: "Description", sponsor: { id: "sponsor", address: sponsor }, agent: { id: "agent", address: agent },
      reviewers: { primary: { id: "primary", address: primary, feeAtomic: "7" }, backup: { id: "backup", address: backup, feeAtomic: "11" } },
      acceptance: { minImprovementPct: 1, criteria: [{ id: "checks", description: "Pass checks" }] },
      inputs: { sourceSha256: "source", baseCommit: "commit", sourcePath: "input" }, adapter: { id: "test", sourceDigest: "source", imageDigest: "image", dependencyDigest: "deps" },
      environment: { architecture: "x64", seed: 1, locale: "C", timezone: "UTC", compiler: "c++" },
      deadlines: { submission: iso(2000), verification: iso(2100), proposal: iso(2200), challenge: iso(2300), primary: iso(2400), backup: iso(2500) },
      settlement: { chainId: 31337, contractAddress: contract, tokenAddress: token, rewardAtomic: "100" },
      limits: { timeMs: 1000, memoryMb: 128, cpu: 1, pids: 32, patchBytes: 1000, outputBytes: 1000, scratchMb: 64 }, retention: { days: 30, terms: "Terms" },
    },
    preflight: { status: "passed", attempts: 1 }, consents: [{ userId: "primary", manifestHash: digest("2"), at: iso(900) }, { userId: "backup", manifestHash: digest("2"), at: iso(900) }],
    submission: { id: "submission", taskId: "task-1", agentId: "agent", patch: "patch", artifactHash: "5".repeat(64), method: "external", createdAt: iso(950), evidenceRoot: `sha256:${"6".repeat(64)}`, runs: [{ outcome: "passed" } as VectorRunResult], job: { status: "complete", attempts: 1, availableAt: iso(950) } },
    chain: { escrowId: "1", blockNumber: "99", blockHash, status: 2, reserved: false, submitted: true, verification: 0, challenged: false, proposal: 0, primaryReviewed: false, backupReviewed: false },
    challenges: [], reviews: [], transactions: [],
  };
}
function chainFixture(task: VectorTask) {
  const terms = termsFor(task);
  // viem returns checksummed addresses, while validated manifests use lower case.
  terms.token = getAddress(terms.token); terms.agent = getAddress(terms.agent); terms.verifier = getAddress(terms.verifier); terms.primaryReviewer = getAddress(terms.primaryReviewer); terms.backupReviewer = getAddress(terms.backupReviewer);
  return { terms, sponsor: getAddress(sponsor), agent: getAddress(agent), status: 2, submissionHash: digest("5"), evidenceRoot: digest("6"), verification: 0, proposal: 0, proposalReason: digest("0"), proposalCriterion: digest("0"), sponsorChallenged: false, agentChallenged: false, primaryReviewed: false, backupReviewed: false };
}
function receipt(logs: unknown[] = [], overrides: Record<string, unknown> = {}) {
  return { blockNumber: BigInt(100), blockHash, status: "success", transactionHash: txHash, logs, ...overrides };
}
function proposalLog() {
  return { address: contract, removed: false, topics: encodeEventTopics({ abi: vectorPolicyEscrowAbi, eventName: "ProposalRecorded", args: { escrowId: BigInt(1) } }), data: encodeAbiParameters([{ type: "uint8" }, { type: "bytes32" }, { type: "bytes32" }], [1, digest("4"), reasonHash]) };
}
function challengeLog(party = sponsor) {
  return { address: contract, removed: false, topics: encodeEventTopics({ abi: vectorPolicyEscrowAbi, eventName: "Challenged", args: { escrowId: BigInt(1), party } }), data: encodeAbiParameters([{ type: "bytes32" }], [reasonHash]) };
}
function reviewLog(stage = 1, authority = primary) {
  return { address: contract, removed: false, topics: encodeEventTopics({ abi: vectorPolicyEscrowAbi, eventName: "ReviewRecorded", args: { escrowId: BigInt(1), authority } }), data: encodeAbiParameters([{ type: "uint8" }, { type: "uint8" }, { type: "bytes32" }], [stage, 3, reasonHash]) };
}
function tx(data: Hex, from = sponsor) { return { input: data, from, to: contract, value: BigInt(0), chainId: 31337 }; }
function decision(overrides: Record<string, unknown> = {}) {
  return { escrowId: BigInt(1), taskHash: digest("1"), manifestHash: digest("2"), policyHash: digest("3"), submissionHash: digest("5"), evidenceRoot: digest("6"), outcome: 1, recipient: agent, token, amount: BigInt(100), authority: primary, stage: 1, nonce: BigInt(1), expiry: BigInt(2400), reasonHash, ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VECTOR_CHAIN_ID", "31337"); vi.stubEnv("VECTOR_ESCROW_ADDRESS", contract); vi.stubEnv("VECTOR_TOKEN_ADDRESS", token); vi.stubEnv("VECTOR_CONFIRMATIONS", "1"); vi.stubEnv("VECTOR_VERIFIER_IMAGE", "development-reference");
  harness.state = {
    tasks: [taskFixture()], events: [],
    users: ["primary", "backup", "sponsor", "agent", "admin"].map(id => ({ id, name: id, role: id === "admin" ? "admin" : "member", email: `${id}@example.test`, createdAt: iso(900), emailVerifiedAt: iso(900), passwordHash: "" })),
    reviewerGrants: ["primary", "backup"].map(userId => ({ userId, grantedBy: "admin", grantedAt: iso(900) })),
  }; harness.onchain = chainFixture(harness.state.tasks[0]); harness.now = BigInt(1000);
  harness.client.getChainId.mockResolvedValue(31337); harness.client.getBlockNumber.mockResolvedValue(BigInt(100));
  harness.client.getBlock.mockImplementation(async ({ blockNumber }: { blockNumber?: bigint } = {}) => ({ number: blockNumber ?? BigInt(100), hash: blockHash, timestamp: harness.now }));
  harness.client.readContract.mockImplementation(async ({ functionName }: { functionName: string }) => functionName === "taskEscrows" ? harness.onchain ? BigInt(1) : BigInt(0) : harness.onchain);
  harness.client.getTransactionReceipt.mockRejectedValue(missingReceipt()); harness.client.call.mockResolvedValue({ data: "0x" });
});
afterEach(() => vi.unstubAllEnvs());

describe("Vector canonical chain reconciliation", () => {
  it("compares checksummed addresses semantically against lowercase committed terms", async () => {
    await synchronizeTask("task-1", "sponsor");
    expect(harness.state.tasks[0].syncError).toBeUndefined(); expect(harness.state.tasks[0].chain?.blockNumber).toBe("100");
  });
  it("rejects changed immutable terms and evidence commitments", async () => {
    harness.onchain!.terms.reward = BigInt(101); await synchronizeTask("task-1", "sponsor");
    expect(harness.state.tasks[0].syncError).toMatch(/differs/);
    harness.onchain = chainFixture(harness.state.tasks[0]); harness.onchain.evidenceRoot = digest("7"); await synchronizeTask("task-1", "sponsor");
    expect(harness.state.tasks[0].syncError).toMatch(/evidence/);
  });
  it("does not present a verifier attestation that contradicts the committed report", async () => {
    harness.onchain!.verification = 2; harness.onchain!.status = 3; await synchronizeTask("task-1", "sponsor");
    expect(harness.state.tasks[0].syncError).toMatch(/execution report/); expect(harness.state.tasks[0].status).toBe("released");
  });
  it("rebuilds a proposal only from a matching confirmed event and uses chain time", async () => {
    Object.assign(harness.onchain!, { proposal: 1, verification: 1, proposalReason: reasonHash, proposalCriterion: digest("4") });
    harness.state.tasks[0].transactions = [{ hash: txHash, action: "propose", status: "pending", at: iso(9999), userId: "sponsor", reason, release: true }];
    harness.client.getTransactionReceipt.mockResolvedValue(receipt([proposalLog()])); await synchronizeTask("task-1", "sponsor");
    expect(harness.state.tasks[0].proposal).toEqual({ release: true, criterionId: "checks", reason, at: iso(1000) });
    expect(harness.state.tasks[0].transactions[0].status).toBe("confirmed");
  });
  it.each(["pending", "failed", "reorged", "missing-event"])("removes authoritative history for a %s receipt", async (kind) => {
    Object.assign(harness.onchain!, { proposal: 1, verification: 1, proposalReason: reasonHash, proposalCriterion: digest("4") });
    harness.state.tasks[0].proposal = { release: true, criterionId: "checks", reason, at: iso(990) };
    harness.state.tasks[0].transactions = [{ hash: txHash, action: "propose", status: "confirmed", at: iso(990), blockNumber: "99", blockHash, userId: "sponsor", reason, release: true }];
    harness.client.getTransactionReceipt.mockResolvedValue(receipt(kind === "missing-event" ? [] : [proposalLog()], kind === "pending" ? { blockNumber: BigInt(101) } : kind === "failed" ? { status: "reverted" } : kind === "reorged" ? { blockHash: digest("7") } : {}));
    await synchronizeTask("task-1", "sponsor"); expect(harness.state.tasks[0].proposal).toBeUndefined();
    if (kind === "pending" || kind === "reorged") expect(harness.state.tasks[0].transactions[0].blockHash).toBeUndefined();
  });
  it("clears a disappeared canonical receipt but preserves history on transport outages", async () => {
    const task = harness.state.tasks[0]; task.proposal = { release: true, criterionId: "checks", reason, at: iso(990) };
    task.transactions = [{ hash: txHash, action: "propose", status: "confirmed", at: iso(990), userId: "sponsor", reason, release: true }];
    harness.client.getTransactionReceipt.mockRejectedValue(new Error("RPC connection refused")); await synchronizeTask("task-1", "sponsor");
    expect(task.syncError).toMatch(/unavailable/); expect(task.proposal).toBeDefined(); expect(task.transactions[0].status).toBe("confirmed");
    harness.client.getTransactionReceipt.mockRejectedValue(missingReceipt()); await synchronizeTask("task-1", "sponsor");
    expect(task.syncError).toBeUndefined(); expect(task.proposal).toBeUndefined(); expect(task.transactions[0].status).toBe("reorged");
  });
  it("does not assign another party's challenge or another review stage to stored metadata", async () => {
    Object.assign(harness.onchain!, { sponsorChallenged: true, primaryReviewed: true });
    harness.state.tasks[0].transactions = [
      { hash: txHash, action: "challenge", status: "pending", at: iso(900), userId: "agent", reason },
      { hash: digest("a"), action: "adjudicate", status: "pending", at: iso(900), userId: "backup", reason, outcome: "unresolved" },
    ];
    harness.client.getTransactionReceipt.mockImplementation(async ({ hash }: { hash: string }) => receipt(hash === txHash ? [challengeLog(sponsor)] : [reviewLog(1, primary)]));
    await synchronizeTask("task-1", "sponsor"); expect(harness.state.tasks[0].challenges).toEqual([]); expect(harness.state.tasks[0].reviews).toEqual([]);
  });
  it("records the correct challenge party and consumed reviewer stage", async () => {
    Object.assign(harness.onchain!, { sponsorChallenged: true, primaryReviewed: true });
    harness.state.tasks[0].transactions = [
      { hash: txHash, action: "challenge", status: "pending", at: iso(900), userId: "sponsor", reason },
      { hash: digest("a"), action: "adjudicate", status: "pending", at: iso(900), userId: "primary", reason, outcome: "unresolved" },
    ];
    harness.client.getTransactionReceipt.mockImplementation(async ({ hash }: { hash: string }) => receipt(hash === txHash ? [challengeLog()] : [reviewLog()]));
    await synchronizeTask("task-1", "sponsor"); expect(harness.state.tasks[0].challenges[0].userId).toBe("sponsor"); expect(harness.state.tasks[0].reviews[0].userId).toBe("primary");
  });
  it("aborts snapshots whose canonical block changes during reconciliation", async () => {
    harness.client.getBlock.mockResolvedValueOnce({ hash: blockHash, timestamp: BigInt(1000) }).mockResolvedValueOnce({ hash: digest("7"), timestamp: BigInt(1000) });
    await synchronizeTask("task-1", "sponsor"); expect(harness.state.tasks[0].chain?.blockNumber).toBe("99"); expect(harness.state.tasks[0].syncError).toMatch(/unavailable/);
  });
});

describe("Vector transaction binding", () => {
  it("accepts funding calldata with checksummed addresses", async () => {
    harness.onchain = null; harness.state.tasks[0].status = "draft"; delete harness.state.tasks[0].chain;
    harness.client.getTransaction.mockResolvedValue(tx(encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "createEscrow", args: [termsFor(harness.state.tasks[0])] })));
    await expect(recordTransaction("task-1", { action: "fund", txHash }, "sponsor")).resolves.toMatchObject({ recorded: true });
  });
  it.each(["artifact", "evidence"])("rejects a changed submitted %s", async (field) => {
    harness.client.getTransaction.mockResolvedValue(tx(encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "submit", args: [BigInt(1), digest(field === "artifact" ? "7" : "5"), digest(field === "evidence" ? "7" : "6")] }), agent));
    await expect(recordTransaction("task-1", { action: "submit", txHash }, "agent")).rejects.toThrow(/artifact and evidence/);
    expect(harness.state.tasks[0].transactions).toHaveLength(0);
  });
  it("rejects role-confused calldata before treating its broadcast as an action", async () => {
    harness.client.getTransaction.mockResolvedValue(tx(encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "reserve", args: [BigInt(1)] })));
    await expect(recordTransaction("task-1", { action: "reserve", txHash }, "sponsor")).rejects.toMatchObject({ status: 403 });
  });
  it("rejects RPC chain confusion and nonzero native value", async () => {
    harness.client.getChainId.mockResolvedValue(84532);
    await expect(recordTransaction("task-1", { action: "fund", txHash }, "sponsor")).rejects.toThrow(/different chain/);
    harness.client.getChainId.mockResolvedValue(31337); harness.client.getTransaction.mockResolvedValue({ ...tx("0x"), value: BigInt(1) });
    await expect(recordTransaction("task-1", { action: "fund", txHash }, "sponsor")).rejects.toThrow(/value or chain/);
  });
  it("normalizes malformed calldata into a client error", async () => {
    harness.client.getTransaction.mockResolvedValue(tx("0x12345678"));
    await expect(recordTransaction("task-1", { action: "fund", txHash }, "sponsor")).rejects.toMatchObject({ status: 400 });
  });
  it.each(["manifestHash", "evidenceRoot", "recipient", "amount", "stage"])("rejects altered review %s even when the escrow ID matches", async (field) => {
    const override = field === "amount" ? BigInt(99) : field === "stage" ? 2 : field === "recipient" ? sponsor : digest("7");
    harness.client.getTransaction.mockResolvedValue(tx(encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "adjudicate", args: [decision({ [field]: override }), `0x${"1".repeat(130)}`] }), primary));
    await expect(recordTransaction("task-1", { action: "adjudicate", txHash, reason, outcome: "release" }, "primary")).rejects.toMatchObject({ status: 400 });
  });
});

describe("Vector signing stage boundaries", () => {
  it("blocks new decisions and attestations from revoked reviewers, then uses the committed backup window", async () => {
    const task = harness.state.tasks[0];
    task.reviews.push({ userId: "primary", outcome: "unresolved", reason, at: iso(2301) });
    harness.state.reviewerGrants[0].revokedAt = iso(2302);
    harness.now = BigInt(2303);
    const review = { action: "adjudicate", outcome: "release", reason };
    await expect(transactionPlan(task.id, review, "primary")).rejects.toMatchObject({ status: 403 });
    await expect(transactionPlan(task.id, { action: "attest" }, "primary")).rejects.toMatchObject({ status: 403 });
    await expect(recordTransaction(task.id, { ...review, txHash }, "primary")).rejects.toMatchObject({ status: 403 });
    expect(task.reviews).toContainEqual(expect.objectContaining({ userId: "primary" }));
    await expect(transactionPlan(task.id, review, "backup")).rejects.toMatchObject({ status: 403 });
    harness.now = BigInt(2400);
    await expect(transactionPlan(task.id, review, "backup")).resolves.toMatchObject({ typedData: { message: { authority: backup, stage: 2 } } });
  });

  it("denies approval of a new funding plan when an appointed reviewer loses their grant", async () => {
    const task = harness.state.tasks[0];
    task.status = "draft"; delete task.chain;
    harness.state.reviewerGrants[0].revokedAt = iso(1000);
    await expect(transactionPlan(task.id, { action: "fund" }, "sponsor")).rejects.toMatchObject({ status: 403 });
    expect(harness.client.getBlock).not.toHaveBeenCalled();
  });

  it("blocks conflicted assignments and administrator adjudication", async () => {
    const task = harness.state.tasks[0];
    harness.now = BigInt(2300);
    task.manifest.reviewers.primary.address = task.manifest.sponsor.address;
    const review = { action: "adjudicate", outcome: "refund", reason };
    for (const actor of ["primary", "sponsor", "admin"]) {
      await expect(transactionPlan(task.id, review, actor)).rejects.toMatchObject({ status: 403 });
    }
    expect(harness.client.getBlock).not.toHaveBeenCalled();
  });

  it("does not issue review typed data before challenge closure", async () => {
    harness.now = BigInt(2299);
    await expect(transactionPlan("task-1", { action: "adjudicate", outcome: "release", reason }, "primary")).rejects.toThrow(/not opened/);
  });
  it("switches exclusive authority exactly at the primary deadline", async () => {
    harness.now = BigInt(2400);
    await expect(transactionPlan("task-1", { action: "adjudicate", outcome: "release", reason }, "primary")).rejects.toMatchObject({ status: 403 });
    const plan = await transactionPlan("task-1", { action: "adjudicate", outcome: "release", reason }, "backup");
    expect(plan.typedData).toMatchObject({ message: { authority: backup, stage: 2, expiry: "2500" } });
  });
  it("allows only terminal timeout from the final deadline", async () => {
    harness.now = BigInt(2500);
    await expect(transactionPlan("task-1", { action: "adjudicate", outcome: "refund", reason }, "backup")).rejects.toThrow(/deadline/);
    const plan = await transactionPlan("task-1", { action: "timeout" }, "agent"); expect(plan.data).not.toBe("0x");
  });
  it("rejects repeated attestation and adjudication of an unchallenged valid proposal", async () => {
    harness.onchain!.verification = 1;
    await expect(transactionPlan("task-1", { action: "attest" }, "primary")).rejects.toThrow(/already been attested/);
    harness.onchain!.proposal = 1; harness.now = BigInt(2300);
    await expect(transactionPlan("task-1", { action: "adjudicate", outcome: "refund", reason }, "primary")).rejects.toThrow(/does not require adjudication/);
  });
  it("rejects oversized nonces and signatures missing their original payload values", async () => {
    await expect(transactionPlan("task-1", { action: "attest", nonce: "9".repeat(78) }, "primary")).rejects.toThrow(/valid nonce/);
    await expect(transactionPlan("task-1", { action: "attest", signature: `0x${"1".repeat(130)}` }, "primary")).rejects.toThrow(/nonce and expiry/);
  });
});
