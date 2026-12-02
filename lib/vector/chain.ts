import { randomBytes } from "node:crypto";
import { createPublicClient, decodeEventLog, decodeFunctionData, encodeFunctionData, erc20Abi, http, type Address, type Hex } from "viem";
import { getPilotStore } from "../pilot-server/store.ts";
import type { MarketplaceScope } from "../marketplace-access.ts";
import { requireFundingReviewers, requireTaskReviewer } from "./reviewer.ts";
import { requireUser } from "../pilot-server/auth.ts";
import { PilotError } from "../pilot-server/errors.ts";
import { accessibleTask, event, participantTask, protocol } from "./service.ts";
import { inputObject, requiredText, taskRole, textHash, vectorConfig, ZERO_ADDRESS } from "./model.ts";
import { canonicalJson } from "./canonical.ts";
import { decisionTypes, policyDomain, vectorPolicyEscrowAbi, verificationTypes, type PolicyDecision, type PolicyTerms, type VerificationAttestation } from "./chain-contract.ts";
import type { VectorTask, VectorTaskStatus, VectorTransactionPlan } from "./types.ts";

const bytes32 = (value: string): Hex => {
  const normalized = value.replace(/^sha256:/, "0x");
  if (!/^0x[a-fA-F0-9]{64}$/.test(normalized)) throw new PilotError(409, "The required content commitment is not available.");
  return normalized as Hex;
};
const ZERO_HASH = `0x${"0".repeat(64)}`;
const sameHex = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const normalizedTerms = (terms: PolicyTerms) => Object.fromEntries(Object.entries(terms).map(([key, value]) => [key, typeof value === "string" && /^0x[0-9a-f]+$/i.test(value) ? value.toLowerCase() : typeof value === "bigint" ? value.toString() : value]));
const termsMatch = (actual: PolicyTerms, expected: PolicyTerms) => canonicalJson(normalizedTerms(actual)) === canonicalJson(normalizedTerms(expected));
const verificationResult = (task: VectorTask) => {
  const run = task.submission?.runs.at(-1);
  return !run ? 0 : run.outcome === "passed" ? 1 : run.outcome === "failed" ? 2 : 3;
};
const isReceiptMissing = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: string; cause?: unknown };
  return candidate.name === "TransactionReceiptNotFoundError" || Boolean(candidate.cause && isReceiptMissing(candidate.cause));
};
const seconds = (value: string) => BigInt(Math.floor(Date.parse(value) / 1000));
export const jsonSafe = <T>(value: T): T => JSON.parse(JSON.stringify(value, (_, item) => typeof item === "bigint" ? item.toString() : item));
export function chainClient() {
  const config = vectorConfig();
  const url = process.env.VECTOR_RPC_URL || config.rpcUrl;
  return createPublicClient({ transport: http(url, { timeout: 8000, retryCount: 1 }) });
}
export function termsFor(task: VectorTask): PolicyTerms {
  const m = task.manifest;
  return { taskHash: bytes32(task.taskHash), manifestHash: bytes32(task.manifestHash), policyHash: bytes32(task.policyHash), criteriaRoot: bytes32(task.criteriaRoot),
    token: m.settlement.tokenAddress as Address, agent: m.agent.address as Address, reward: BigInt(m.settlement.rewardAtomic),
    primaryFee: BigInt(m.reviewers.primary.feeAtomic), backupFee: BigInt(m.reviewers.backup.feeAtomic), verifier: m.reviewers.primary.address as Address,
    primaryReviewer: m.reviewers.primary.address as Address, backupReviewer: m.reviewers.backup.address as Address,
    submissionDeadline: seconds(m.deadlines.submission), verificationDeadline: seconds(m.deadlines.verification), proposalDeadline: seconds(m.deadlines.proposal),
    challengeDeadline: seconds(m.deadlines.challenge), primaryDeadline: seconds(m.deadlines.primary), backupDeadline: seconds(m.deadlines.backup) };
}
export async function synchronizeTask(id: string, token?: string, system = false, scope?: MarketplaceScope): Promise<void> {
  const store = getPilotStore(); const snapshot = await store.read();
  const task = system ? protocol(snapshot).tasks.find(t => t.id === id) : scope ? participantTask(snapshot, id, token, scope).task : accessibleTask(snapshot, id, requireUser(snapshot, token).id);
  if (!task) return;
  const config = vectorConfig();
  if (!config.configured) return;
  try {
    const client = chainClient();
    if (await client.getChainId() !== task.manifest.settlement.chainId) throw new Error("Configured RPC is connected to a different chain");
    const tip = await client.getBlockNumber(); const depth = BigInt(config.confirmations - 1); const blockNumber = tip > depth ? tip - depth : BigInt(0);
    const block = await client.getBlock({ blockNumber });
    if (!block.hash) throw new Error("Confirmed block is unavailable");
    const address = task.manifest.settlement.contractAddress as Address;
    const escrowId = await client.readContract({ address, abi: vectorPolicyEscrowAbi, functionName: "taskEscrows", args: [task.manifest.sponsor.address as Address, bytes32(task.taskHash)], blockNumber });
    const onchain = escrowId ? await client.readContract({ address, abi: vectorPolicyEscrowAbi, functionName: "getEscrow", args: [escrowId], blockNumber }) : null;
    if (onchain && (!termsMatch(onchain.terms, termsFor(task)) || !sameHex(onchain.sponsor, task.manifest.sponsor.address))) throw new Error("On-chain escrow differs from the committed task terms");
    if (onchain && onchain.submissionHash !== ZERO_HASH && (!task.submission || !sameHex(onchain.submissionHash, bytes32(`0x${task.submission.artifactHash}`)) || !task.submission.evidenceRoot || !sameHex(onchain.evidenceRoot, bytes32(task.submission.evidenceRoot)))) throw new Error("On-chain submission does not match stored artifact and evidence");
    const attestationMismatch = Boolean(onchain?.verification && onchain.verification !== verificationResult(task));
    const receipts: { hash: string; status: "pending" | "confirmed" | "failed" | "reorged"; blockNumber?: string; blockHash?: string; messages?: string[] }[] = [];
    let proposal: VectorTask["proposal"];
    const challenges: VectorTask["challenges"] = [], reviews: VectorTask["reviews"] = [];
    // Only canonical successful contract events establish the readable decision history.
    // A broadcast record or a matching global flag cannot establish its party/stage/reason.
    for (const transaction of task.transactions) {
      let receipt;
      try { receipt = await client.getTransactionReceipt({ hash: transaction.hash as Hex }); }
      catch (error) {
        if (!isReceiptMissing(error)) throw error;
        receipts.push({ hash: transaction.hash, status: transaction.status === "confirmed" || transaction.status === "failed" || transaction.status === "reorged" ? "reorged" : "pending" });
        continue;
      }
      if (receipt.blockNumber > blockNumber) { receipts.push({ hash: transaction.hash, status: "pending" }); continue; }
      const canonicalBlock = receipt.blockNumber === blockNumber ? block : await client.getBlock({ blockNumber: receipt.blockNumber });
      if (!canonicalBlock.hash || !sameHex(canonicalBlock.hash, receipt.blockHash)) { receipts.push({ hash: transaction.hash, status: "reorged" }); continue; }
      const status = receipt.status === "success" ? "confirmed" : "failed";
      const messages: string[] = [];
      receipts.push({ hash: transaction.hash, status, blockNumber: receipt.blockNumber.toString(), blockHash: receipt.blockHash, messages });
      if (status !== "confirmed" || !transaction.userId) continue;
      const at = new Date(Number(canonicalBlock.timestamp) * 1000).toISOString();
      const role = taskRole(task, transaction.userId);
      for (const log of receipt.logs) {
        if (transaction.action === "approve" && role === "sponsor" && sameHex(log.address, task.manifest.settlement.tokenAddress) && !log.removed) {
          try {
            const approval = decodeEventLog({ abi: erc20Abi, data: log.data, topics: log.topics });
            if (approval.eventName === "Approval" && sameHex(approval.args.owner, task.manifest.sponsor.address) && sameHex(approval.args.spender, address)
              && approval.args.value === BigInt(task.manifest.settlement.rewardAtomic) + BigInt(task.manifest.reviewers.primary.feeAtomic) + BigInt(task.manifest.reviewers.backup.feeAtomic)) messages.push("The sponsor's token approval for the committed task budget is confirmed.");
          } catch { /* Only a matching standard approval event supports an allowance claim. */ }
        }
        if (!onchain || !sameHex(log.address, address) || log.removed) continue;
        let decoded;
        try { decoded = decodeEventLog({ abi: vectorPolicyEscrowAbi, data: log.data, topics: log.topics }); } catch { continue; }
        if (!("escrowId" in decoded.args) || decoded.args.escrowId !== escrowId) continue;
        if (decoded.eventName === "EscrowFunded" && transaction.action === "fund" && role === "sponsor"
          && sameHex(decoded.args.sponsor, task.manifest.sponsor.address) && sameHex(decoded.args.manifestHash, bytes32(task.manifestHash))
          && sameHex(decoded.args.policyHash, bytes32(task.policyHash))
          && decoded.args.deposited === BigInt(task.manifest.settlement.rewardAtomic) + BigInt(task.manifest.reviewers.primary.feeAtomic) + BigInt(task.manifest.reviewers.backup.feeAtomic)) {
          messages.push("Escrow funding confirmed for the committed reward and review fees.");
        }
        if (decoded.eventName === "Reserved" && transaction.action === "reserve" && role === "agent" && sameHex(decoded.args.agent, task.manifest.agent.address)) {
          messages.push("The assigned agent's reservation is confirmed.");
        }
        if (decoded.eventName === "ReservationReleased" && transaction.action === "release" && role === "agent" && sameHex(decoded.args.agent, task.manifest.agent.address)) {
          messages.push("The agent's reservation release is confirmed; escrow funds remain under the committed policy.");
        }
        if (decoded.eventName === "Submitted" && transaction.action === "submit" && role === "agent" && task.submission?.evidenceRoot
          && sameHex(decoded.args.submissionHash, bytes32(`0x${task.submission.artifactHash}`)) && sameHex(decoded.args.evidenceRoot, bytes32(task.submission.evidenceRoot))) {
          messages.push("Final artifact and evidence commitments are confirmed on chain.");
        }
        if (decoded.eventName === "VerificationRecorded" && transaction.action === "attest" && role === "primary" && task.submission?.evidenceRoot
          && decoded.args.result === onchain.verification && decoded.args.result === verificationResult(task)
          && sameHex(decoded.args.evidenceRoot, bytes32(task.submission.evidenceRoot))) {
          messages.push(`The primary reviewer's verification attestation is confirmed: ${["unrecorded", "passed", "failed", "inconclusive"][decoded.args.result]}.`);
        }
        if (decoded.eventName === "ProposalRecorded" && transaction.action === "propose" && role === "sponsor"
          && transaction.reason
          && decoded.args.outcome === onchain.proposal && decoded.args.outcome === (transaction.release ? 1 : 2)
          && sameHex(decoded.args.reasonHash, onchain.proposalReason) && sameHex(decoded.args.reasonHash, textHash(transaction.reason))
          && sameHex(decoded.args.criterionHash, onchain.proposalCriterion)) {
          proposal = { release: decoded.args.outcome === 1, criterionId: "checks", reason: transaction.reason, at };
          messages.push(`The sponsor's proposal to ${decoded.args.outcome === 1 ? "release the reward to the agent" : "refund the reward to the sponsor"} is confirmed for the checks criterion.`);
        }
        if (decoded.eventName === "Challenged" && transaction.action === "challenge"
          && transaction.reason
          && ((role === "sponsor" && onchain.sponsorChallenged && sameHex(decoded.args.party, task.manifest.sponsor.address))
            || (role === "agent" && onchain.agentChallenged && sameHex(decoded.args.party, task.manifest.agent.address)))
          && sameHex(decoded.args.reasonHash, textHash(transaction.reason)) && !challenges.some(item => item.userId === transaction.userId)) {
          challenges.push({ userId: transaction.userId, criterionId: "checks", reason: transaction.reason, at });
          messages.push(`The ${role === "sponsor" ? "sponsor's" : "agent's"} challenge is confirmed; the committed review process applies.`);
        }
        if (decoded.eventName === "ReviewRecorded" && transaction.action === "adjudicate"
          && transaction.reason
          && ((role === "primary" && decoded.args.stage === 1 && onchain.primaryReviewed && sameHex(decoded.args.authority, task.manifest.reviewers.primary.address))
            || (role === "backup" && decoded.args.stage === 2 && onchain.backupReviewed && sameHex(decoded.args.authority, task.manifest.reviewers.backup.address)))
          && ["", "release", "refund", "unresolved"][decoded.args.outcome] === transaction.outcome
          && sameHex(decoded.args.reasonHash, textHash(transaction.reason)) && !reviews.some(item => item.userId === transaction.userId)) {
          reviews.push({ userId: transaction.userId, outcome: transaction.outcome!, reason: transaction.reason, at });
          messages.push(`The ${decoded.args.stage === 1 ? "primary" : "backup"} review decision is confirmed: ${transaction.outcome}.`);
        }
        if (decoded.eventName === "Settled" && ["finalize", "adjudicate", "refund", "timeout"].includes(transaction.action)
          && decoded.args.status === onchain.status && [3, 4, 5].includes(decoded.args.status)
          && decoded.args.reward === BigInt(task.manifest.settlement.rewardAtomic)
          && sameHex(decoded.args.recipient, decoded.args.status === 3 ? task.manifest.agent.address : task.manifest.sponsor.address)) {
          messages.push(decoded.args.status === 3 ? "Reward release to the agent is confirmed."
            : decoded.args.status === 4 ? "Reward refund to the sponsor is confirmed."
            : "The unresolved review timeout is confirmed; the reward was returned to the sponsor under the committed policy.");
        }
      }
    }
    // Detect a reorganization during this multi-read snapshot before publishing it.
    const checkedBlock = await client.getBlock({ blockNumber });
    if (!checkedBlock.hash || !sameHex(checkedBlock.hash, block.hash)) throw new Error("Chain reorganized during reconciliation");
    await store.mutate(state => {
      const current = protocol(state).tasks.find(t => t.id === id); if (!current) return;
      // Another reconciliation may have published a newer snapshot while RPC reads ran.
      if (current.chain && BigInt(current.chain.blockNumber) > blockNumber && current.chain.blockHash !== task.chain?.blockHash) return;
      const oldStatus = current.status; delete current.syncError;
      if (attestationMismatch) current.syncError = "On-chain verifier attestation differs from the committed execution report. The displayed escrow state is confirmed; further signing is disabled.";
      if (!onchain) { delete current.chain; current.status = "draft"; }
      else {
        const statuses: VectorTaskStatus[] = ["funded", "reserved", "submitted", "released", "refunded", "unresolved_timeout"];
        current.status = statuses[onchain.status];
        current.chain = { escrowId: escrowId.toString(), blockNumber: blockNumber.toString(), blockHash: block.hash!, timestamp: new Date(Number(block.timestamp) * 1000).toISOString(), status: onchain.status,
          reserved: onchain.status === 1, submitted: onchain.submissionHash !== ZERO_HASH, verification: onchain.verification,
          challenged: onchain.agentChallenged || onchain.sponsorChallenged, proposal: onchain.proposal, primaryReviewed: onchain.primaryReviewed, backupReviewed: onchain.backupReviewed };
      }
      for (const observation of receipts) {
        const item = current.transactions.find(t => sameHex(t.hash, observation.hash));
        if (!item) continue;
        const actor = state.users.find(user => user.id === item.userId) ?? { id: "chain-reconciler", name: "Chain confirmation" };
        const priorBlockHash = item.blockHash; const priorBlockNumber = item.blockNumber;
        const finalized = observation.status === "confirmed" || observation.status === "failed";
        const activity = () => protocol(state).events.filter(entry => entry.taskId === current.id && entry.txHash && sameHex(entry.txHash, item.hash) && entry.transactionStatus);
        // Preserve the old occurrence before replacing the transaction's current
        // checkpoint. A withdrawal is an audit entry, never deletion of history.
        if (priorBlockHash && (!finalized || !observation.blockHash || !sameHex(priorBlockHash, observation.blockHash))) {
          const previous = activity().filter(entry => entry.blockHash && sameHex(entry.blockHash, priorBlockHash)).at(-1);
          if (previous?.transactionStatus !== "reorged") event(state, current, actor, "transaction.reorged", "The previous transaction confirmation no longer meets the canonical confirmation policy. Its earlier activity remains in the audit history.", item.hash, { blockNumber: priorBlockNumber, blockHash: priorBlockHash, transactionStatus: "reorged" });
        }
        delete item.blockNumber; delete item.blockHash;
        Object.assign(item, { hash: observation.hash, status: observation.status, ...(observation.blockNumber ? { blockNumber: observation.blockNumber } : {}), ...(observation.blockHash ? { blockHash: observation.blockHash } : {}) });
        if (finalized && observation.blockHash) {
          const previous = activity().filter(entry => entry.blockHash && sameHex(entry.blockHash, observation.blockHash!)).at(-1);
          if (previous?.transactionStatus === observation.status) continue;
          const restored = previous?.transactionStatus === "reorged";
          const message = observation.status === "failed" ? "Transaction reverted on chain; the requested action did not take effect."
            : observation.messages?.length ? observation.messages.join(" ")
            : "Transaction inclusion is confirmed. No matching task event was reconstructed for this transaction.";
          event(state, current, actor, restored ? "transaction.restored" : `transaction.${observation.status}`, `${restored ? "Canonical confirmation restored. " : ""}${message}`, item.hash, { blockNumber: observation.blockNumber, blockHash: observation.blockHash, transactionStatus: observation.status });
        }
      }
      current.proposal = proposal; current.challenges = challenges; current.reviews = reviews;
      if (oldStatus !== current.status) event(state, current, { id: "chain-reconciler", name: "Chain confirmation" }, "chain.state", `Confirmed escrow state: ${current.status}.`);
    });
  } catch (error) {
    await store.mutate(state => { const current = protocol(state).tasks.find(t => t.id === id); if (current) current.syncError = error instanceof Error && /differs|match|different chain/.test(error.message) ? error.message : "Chain confirmation is unavailable. Stored status may be stale; settlement actions are disabled until reconciliation succeeds."; });
  }
}
export async function transactionPlan(id: string, value: unknown, token?: string, reservationRoute?: { reservation?: Record<string, unknown> }): Promise<VectorTransactionPlan> {
  const input = inputObject(value, ["action", "release", "reason", "criterionId", "outcome", "signature", "nonce", "expiry"]);
  const action = requiredText(input.action, "Action", 30);
  const scope = reservationRoute && (action === "reserve" || action === "release") ? "reservations:write" : undefined;
  const state = await getPilotStore().read();
  const getParticipant = (current: typeof state) => {
    if (scope) return participantTask(current, id, token, scope);
    const user = requireUser(current, token);
    return { user, task: accessibleTask(current, id, user.id) };
  };
  const authorize = (current: typeof state) => {
    const { user, task } = getParticipant(current);
    const role = taskRole(task, user.id)!;
    if (action === "attest") requireTaskReviewer(current, task, user.id, "primary");
    if (action === "adjudicate") {
      if (role !== "primary" && role !== "backup") throw new PilotError(403, "Only an appointed reviewer can adjudicate.");
      requireTaskReviewer(current, task, user.id, role);
    }
    if ((action === "approve" || action === "fund") && role === "sponsor" && task.status === "draft") requireFundingReviewers(current, task);
    return { task, role };
  };
  authorize(state);
  await synchronizeTask(id, token, false, scope);
  const { task, role } = authorize(await getPilotStore().read());
  if (reservationRoute?.reservation) {
    const { manifestHash, payoutAddress } = reservationRoute.reservation;
    if (manifestHash !== task.manifestHash || typeof payoutAddress !== "string" || !sameHex(payoutAddress, task.manifest.agent.address)) {
      throw new PilotError(409, "Reservation must accept the exact manifest and assigned payout wallet.");
    }
  }
  const config = vectorConfig();
  if (!config.configured || task.syncError) throw new PilotError(503, task.syncError || "Configure the policy escrow before signing transactions.");
  const client = chainClient(); const now = (await client.getBlock()).timestamp;
  const m = task.manifest; const from = (role === "sponsor" ? m.sponsor.address : role === "agent" ? m.agent.address : role === "primary" ? m.reviewers.primary.address : m.reviewers.backup.address) as Address;
  const contractAddress = m.settlement.contractAddress as Address;
  const plan: VectorTransactionPlan = { chainId: m.settlement.chainId, from, to: contractAddress, data: "0x", value: "0x0", action, taskId: id };
  const requireRole = (...roles: string[]) => { if (!roles.includes(role)) throw new PilotError(403, "Your role cannot perform this action."); };
  const requireBefore = (end: string) => { if (now >= seconds(end)) throw new PilotError(409, "The deadline for this action has passed."); };
  const requireAfter = (start: string) => { if (now < seconds(start)) throw new PilotError(409, "This review stage has not opened yet."); };
  const escrowId = BigInt(task.chain?.escrowId || 0);
  const requireEscrow = () => { if (!escrowId) throw new PilotError(409, "Funding is not confirmed yet."); };
  const requireStatus = (...allowed: VectorTaskStatus[]) => { if (!allowed.includes(task.status)) throw new PilotError(409, "This action is not available in the confirmed task state."); };
  const requiresReview = () => Boolean(task.chain && (task.chain.challenged || !task.chain.proposal || task.chain.verification === 0 || task.chain.verification === 3));
  if (action === "approve" || action === "fund") {
    requireRole("sponsor"); requireBefore(m.deadlines.submission);
    if (task.status !== "draft") throw new PilotError(409, "The task is already funded.");
    if (task.preflight.status !== "passed") throw new PilotError(409, "Baseline preflight must pass before funding.");
    if (action === "approve") { plan.to = m.settlement.tokenAddress; plan.data = encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [contractAddress, BigInt(m.settlement.rewardAtomic) + BigInt(m.reviewers.primary.feeAtomic) + BigInt(m.reviewers.backup.feeAtomic)] }); }
    else plan.data = encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "createEscrow", args: [termsFor(task)] });
  } else {
    requireEscrow();
    if (action === "reserve" || action === "release") {
      requireRole("agent"); requireBefore(m.deadlines.submission); requireStatus(action === "reserve" ? "funded" : "reserved");
      if (action === "release" && task.submission) throw new PilotError(409, "A final artifact was uploaded; reservation release is no longer allowed through Vector.");
      plan.data = action === "reserve" ? encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "reserve", args: [escrowId] }) : encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "releaseReservation", args: [escrowId] });
    } else if (action === "submit") {
      requireRole("agent"); requireBefore(m.deadlines.submission); requireStatus("reserved");
      if (!task.submission?.evidenceRoot || task.submission.job.status !== "complete") throw new PilotError(409, "Wait for the final bounded verification attempt and evidence export before submitting on chain.");
      plan.data = encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "submit", args: [escrowId, bytes32(`0x${task.submission.artifactHash}`), bytes32(task.submission.evidenceRoot)] });
    } else if (action === "attest" || action === "adjudicate") {
      requireStatus("submitted");
      if (!task.submission?.evidenceRoot || !task.chain?.submitted) throw new PilotError(409, "A matching on-chain artifact and evidence commitment is required.");
      const stage = now < seconds(m.deadlines.primary) ? 1 : 2;
      if (action === "attest") {
        requireRole("primary"); requireBefore(m.deadlines.verification);
        if (task.chain.verification !== 0) throw new PilotError(409, "Verification has already been attested.");
      } else {
        requireRole(stage === 1 ? "primary" : "backup"); requireAfter(m.deadlines.challenge); requireBefore(m.deadlines.backup);
        if (!requiresReview()) throw new PilotError(409, "This unchallenged proposal does not require adjudication.");
        if (stage === 1 ? task.chain.primaryReviewed : task.chain.backupReviewed) throw new PilotError(409, "The active reviewer has already recorded a decision.");
      }
      if (input.signature !== undefined && (input.nonce === undefined || input.expiry === undefined)) throw new PilotError(400, "Include the nonce and expiry from the signed payload.");
      const deadline = action === "attest" ? seconds(m.deadlines.verification) : stage === 1 ? seconds(m.deadlines.primary) : seconds(m.deadlines.backup);
      const nonce = input.nonce === undefined ? BigInt(`0x${randomBytes(16).toString("hex")}`) : parseUnsigned(input.nonce, "nonce");
      const expiry = input.expiry === undefined ? (deadline < now + BigInt(600) ? deadline : now + BigInt(600)) : parseUnsigned(input.expiry, "expiry");
      if (expiry > deadline || expiry <= now) throw new PilotError(400, "Signature expiry must fall within the active review window.");
      const base = { escrowId, taskHash: bytes32(task.taskHash), manifestHash: bytes32(task.manifestHash), policyHash: bytes32(task.policyHash), submissionHash: bytes32(`0x${task.submission.artifactHash}`), evidenceRoot: bytes32(task.submission.evidenceRoot), nonce, expiry };
      const domain = policyDomain(m.settlement.chainId, contractAddress);
      if (action === "attest") {
        const run = task.submission.runs.at(-1); if (!run) throw new PilotError(409, "Verification result is unavailable.");
        const attestation: VerificationAttestation = { ...base, result: run.outcome === "passed" ? 1 : run.outcome === "failed" ? 2 : 3 };
        plan.typedData = jsonSafe({ domain, types: verificationTypes, primaryType: "Verification", message: attestation });
        if (input.signature) plan.data = encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "attestVerification", args: [attestation, validSignature(input.signature)] });
      } else {
        const outcome = input.outcome === "release" ? 1 : input.outcome === "refund" ? 2 : input.outcome === "unresolved" ? 3 : 0;
        if (!outcome) throw new PilotError(400, "Choose release, refund or unresolved.");
        const reason = requiredText(input.reason, "Review reason");
        const decision: PolicyDecision = { ...base, outcome, recipient: (outcome === 1 ? m.agent.address : outcome === 2 ? m.sponsor.address : ZERO_ADDRESS) as Address, token: m.settlement.tokenAddress as Address, amount: BigInt(m.settlement.rewardAtomic), authority: from, stage, reasonHash: textHash(reason) };
        plan.typedData = jsonSafe({ domain, types: decisionTypes, primaryType: "Decision", message: decision });
        if (input.signature) plan.data = encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "adjudicate", args: [decision, validSignature(input.signature)] });
      }
    } else if (action === "propose") {
      requireRole("sponsor"); requireBefore(m.deadlines.proposal); requireStatus("submitted");
      if (task.chain?.proposal) throw new PilotError(409, "The sponsor proposal is immutable once recorded.");
      if (!task.chain?.verification || task.chain.verification === 3) throw new PilotError(409, "A conclusive verification attestation is required before proposing.");
      if (input.release === true && task.chain.verification !== 1) throw new PilotError(409, "Acceptance requires passing committed checks.");
      if (typeof input.release !== "boolean") throw new PilotError(400, "Choose acceptance or rejection.");
      if (input.criterionId !== "checks") throw new PilotError(400, "Reference the committed checks criterion.");
      const reason = requiredText(input.reason, "Proposal reason");
      plan.data = encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "propose", args: [escrowId, input.release, bytes32(task.criteriaRoot), textHash(reason), []] });
    } else if (action === "challenge") {
      requireRole("sponsor", "agent"); requireBefore(m.deadlines.challenge); requireStatus("submitted");
      if (input.criterionId !== "checks") throw new PilotError(400, "Reference the committed checks criterion.");
      plan.data = encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "challenge", args: [escrowId, textHash(requiredText(input.reason, "Challenge reason"))] });
    } else if (action === "finalize") {
      requireStatus("submitted"); requireAfter(m.deadlines.challenge); requireBefore(m.deadlines.backup);
      if (requiresReview()) throw new PilotError(409, "An authorized reviewer must adjudicate this task.");
      plan.data = encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "finalizeProposal", args: [escrowId] });
    } else if (action === "refund") {
      requireStatus("funded", "reserved"); requireAfter(m.deadlines.submission);
      plan.data = encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "refundNoSubmission", args: [escrowId] });
    } else if (action === "timeout") {
      requireStatus("submitted"); requireAfter(m.deadlines.backup);
      plan.data = encodeFunctionData({ abi: vectorPolicyEscrowAbi, functionName: "timeout", args: [escrowId] });
    }
    else throw new PilotError(400, "Unknown transaction action.");
  }
  if (plan.data !== "0x") {
    try { await client.call({ account: from, to: plan.to as Address, data: plan.data as Hex }); }
    catch { throw new PilotError(409, "The chain rejected this action. Check the current task stage, wallet balance, token allowance and reviewer authority, then refresh."); }
  }
  authorize(await getPilotStore().read());
  return plan;
}
function parseUnsigned(value: unknown, label: string): bigint {
  if (typeof value !== "string" || !/^[0-9]{1,78}$/.test(value)) throw new PilotError(400, `Provide a valid ${label}.`);
  const parsed = BigInt(value);
  if (parsed >= BigInt(2) ** BigInt(256)) throw new PilotError(400, `Provide a valid ${label}.`);
  return parsed;
}
function validSignature(value: unknown): Hex {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(value)) throw new PilotError(400, "Invalid signature encoding.");
  return value as Hex;
}
export async function recordTransaction(id: string, value: unknown, token?: string) {
  const input = inputObject(value, ["action", "txHash", "reason", "criterionId", "release", "outcome"]);
  const requestedAction = requiredText(input.action, "Action", 30);
  const hash = requiredText(input.txHash, "Transaction hash", 66);
  if (!/^0x[a-fA-F0-9]{64}$/.test(hash)) throw new PilotError(400, "Invalid transaction hash.");
  const state = await getPilotStore().read(); const user = requireUser(state, token); const task = accessibleTask(state, id, user.id);
  const requireActionAuthority = (current: typeof state, item: VectorTask) => {
    if (requestedAction === "attest") requireTaskReviewer(current, item, user.id, "primary");
    if (requestedAction === "adjudicate") {
      const assigned = taskRole(item, user.id);
      if (assigned !== "primary" && assigned !== "backup") throw new PilotError(403, "Only an appointed reviewer can adjudicate.");
      requireTaskReviewer(current, item, user.id, assigned);
    }
    if ((requestedAction === "fund" || requestedAction === "approve") && !item.chain) requireFundingReviewers(current, item);
  };
  if (task.transactions.some(item => sameHex(item.hash, hash) && item.userId === user.id && item.action === requestedAction)) {
    await synchronizeTask(id, token);
    return { recorded: true, txHash: hash };
  }
  requireActionAuthority(state, task);
  if (!vectorConfig().configured) throw new PilotError(503, "Configure the policy escrow before recording transactions.");
  const client = chainClient();
  if (await client.getChainId() !== task.manifest.settlement.chainId) throw new PilotError(503, "Configured RPC is connected to a different chain.");
  let tx;
  try { tx = await client.getTransaction({ hash: hash as Hex }); } catch { throw new PilotError(409, "Transaction not visible yet. Keep the hash and retry recording it."); }
  const role = taskRole(task, user.id)!; const m = task.manifest;
  const expectedSender = role === "sponsor" ? m.sponsor.address : role === "agent" ? m.agent.address : role === "primary" ? m.reviewers.primary.address : m.reviewers.backup.address;
  if (!sameHex(tx.from, expectedSender)) throw new PilotError(403, "Transaction sender does not match your committed wallet.");
  if (tx.value !== BigInt(0) || (tx.chainId !== undefined && tx.chainId !== m.settlement.chainId)) throw new PilotError(400, "Transaction value or chain does not match the task.");
  const allowedRoles: Record<string, string[]> = { approve: ["sponsor"], fund: ["sponsor"], reserve: ["agent"], release: ["agent"], submit: ["agent"], attest: ["primary"], propose: ["sponsor"], challenge: ["sponsor", "agent"], adjudicate: ["primary", "backup"], finalize: ["sponsor", "agent", "primary", "backup"], refund: ["sponsor", "agent", "primary", "backup"], timeout: ["sponsor", "agent", "primary", "backup"] };
  if (!allowedRoles[requestedAction]) throw new PilotError(400, "Unknown transaction action.");
  if (!allowedRoles[requestedAction].includes(role)) throw new PilotError(403, "Your role cannot perform this action.");
  const isApproval = requestedAction === "approve";
  if (!tx.to || !sameHex(tx.to, isApproval ? m.settlement.tokenAddress : m.settlement.contractAddress)) throw new PilotError(400, "Transaction destination does not match this task.");
  let action = ""; let reasonCommitment: string | undefined;
  const assertSubmissionContext = (data: VerificationAttestation | PolicyDecision) => {
    if (!task.submission?.evidenceRoot || !sameHex(data.taskHash, bytes32(task.taskHash)) || !sameHex(data.manifestHash, bytes32(task.manifestHash))
      || !sameHex(data.policyHash, bytes32(task.policyHash)) || !sameHex(data.submissionHash, bytes32(`0x${task.submission.artifactHash}`))
      || !sameHex(data.evidenceRoot, bytes32(task.submission.evidenceRoot))) throw new PilotError(400, "Transaction changes the committed task, artifact or evidence context.");
  };
  try {
    if (isApproval) {
      const decoded = decodeFunctionData({ abi: erc20Abi, data: tx.input });
      if (decoded.functionName !== "approve" || !sameHex(decoded.args[0], m.settlement.contractAddress) || decoded.args[1] !== BigInt(m.settlement.rewardAtomic) + BigInt(m.reviewers.primary.feeAtomic) + BigInt(m.reviewers.backup.feeAtomic)) throw new PilotError(400, "Approval does not match the exact task budget.");
      action = "approve";
    } else {
      const decoded = decodeFunctionData({ abi: vectorPolicyEscrowAbi, data: tx.input });
      const map: Record<string, string> = { createEscrow: "fund", reserve: "reserve", releaseReservation: "release", submit: "submit", attestVerification: "attest", propose: "propose", challenge: "challenge", finalizeProposal: "finalize", adjudicate: "adjudicate", refundNoSubmission: "refund", timeout: "timeout" };
      action = map[decoded.functionName];
      if (!action || requestedAction !== action) throw new PilotError(400, "Transaction action does not match the requested operation.");
      if (decoded.functionName === "createEscrow") {
        if (!termsMatch(decoded.args[0], termsFor(task))) throw new PilotError(400, "Funding transaction changes the committed terms.");
      } else {
        const arg = decoded.args?.[0]; const targetId = typeof arg === "object" && arg && "escrowId" in arg ? arg.escrowId : arg;
        if (String(targetId) !== task.chain?.escrowId) throw new PilotError(400, "Transaction targets another escrow.");
      }
      if (decoded.functionName === "submit" && (!task.submission?.evidenceRoot || task.submission.job.status !== "complete" || !sameHex(decoded.args[1], bytes32(`0x${task.submission.artifactHash}`)) || !sameHex(decoded.args[2], bytes32(task.submission.evidenceRoot)))) throw new PilotError(400, "Submission does not match the final artifact and evidence bundle.");
      if (decoded.functionName === "attestVerification") {
        assertSubmissionContext(decoded.args[0]);
        if (!verificationResult(task) || decoded.args[0].result !== verificationResult(task)) throw new PilotError(400, "Attestation does not match the committed execution report.");
      }
      if (decoded.functionName === "propose") {
        reasonCommitment = decoded.args[3];
        if (decoded.args[1] !== input.release) throw new PilotError(400, "Proposal outcome does not match transaction.");
        if (input.criterionId !== "checks" || !sameHex(decoded.args[2], bytes32(task.criteriaRoot)) || decoded.args[4].length !== 0) throw new PilotError(400, "Proposal must reference the exact committed checks criterion.");
      }
      if (decoded.functionName === "challenge") {
        reasonCommitment = decoded.args[1];
        if (input.criterionId !== "checks") throw new PilotError(400, "Reference the committed checks criterion.");
      }
      if (decoded.functionName === "adjudicate") {
        const decision = decoded.args[0]; assertSubmissionContext(decision); reasonCommitment = decision.reasonHash;
        const expected = ["", "release", "refund", "unresolved"][decision.outcome];
        if (!expected || expected !== input.outcome) throw new PilotError(400, "Review outcome does not match transaction.");
        const recipient = decision.outcome === 1 ? m.agent.address : decision.outcome === 2 ? m.sponsor.address : ZERO_ADDRESS;
        if (!sameHex(decision.recipient, recipient) || !sameHex(decision.token, m.settlement.tokenAddress) || decision.amount !== BigInt(m.settlement.rewardAtomic)
          || !sameHex(decision.authority, expectedSender) || decision.stage !== (role === "primary" ? 1 : 2)) throw new PilotError(400, "Review changes the committed recipient, amount or authority stage.");
      }
    }
  } catch (error) {
    if (error instanceof PilotError) throw error;
    throw new PilotError(400, "Transaction input does not encode a valid task operation.");
  }
  if (reasonCommitment && !sameHex(textHash(requiredText(input.reason, "Decision reason")), reasonCommitment)) throw new PilotError(400, "Reason does not match the transaction commitment.");
  await getPilotStore().mutate(current => {
    requireUser(current, token); const item = accessibleTask(current, id, user.id);
    if (item.transactions.some(t => sameHex(t.hash, hash))) return;
    requireActionAuthority(current, item);
    if (item.transactions.length >= 500) throw new PilotError(429, "This task has reached its transaction record limit.");
    const at = new Date().toISOString(); item.transactions.push({ hash, action, status: "pending", at, userId: user.id, ...(reasonCommitment ? { reason: requiredText(input.reason, "Decision reason") } : {}), ...(action === "propose" ? { release: input.release as boolean } : {}), ...(action === "adjudicate" ? { outcome: input.outcome as "release" | "refund" | "unresolved" } : {}) }); item.lastTxHash = hash;
    if (action === "fund") item.fundingTxHash = hash;
    const actionLabels: Record<string, string> = { approve: "Token approval", fund: "Escrow funding", reserve: "Agent reservation", release: "Reservation release", submit: "Artifact commitment", attest: "Verification attestation", propose: "Sponsor proposal", challenge: "Challenge", adjudicate: "Review decision", finalize: "Proposal finalization", refund: "No-submission refund", timeout: "Unresolved review timeout" };
    event(current, item, user, "transaction.broadcast", `${actionLabels[action] || "Task action"} transaction recorded; awaiting canonical confirmations.`, hash, { transactionStatus: "pending" });
  });
  await synchronizeTask(id, token);
  return { recorded: true, txHash: hash };
}
