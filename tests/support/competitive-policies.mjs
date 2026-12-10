/**
 * End-to-end demonstrations of the provisional MVP policies (owner-approved 2026-12-05) against the real web process,
 * verifier worker, PostgreSQL and the local Anvil chain:
 *
 *  U-8  per-task-reservation-limits@1: the committed limit is disclosed before reservation and enforced per account
 *       across its session and API credential; a committed cool-down refuses an immediate re-reservation.
 *  P2-7 reviewer-evidence-correction@1: the active reviewer invalidates a receipt and verification re-runs on the same
 *       bytes (original receipt kept), and declares another verification unrecoverable (it stays unresolved).
 *       The live verifier is correct, so re-execution reproduces the same result here; the unit suite covers a
 *       simulated defective verifier.
 *  U-2  reviewer-signature@1: the reviewer only signs; the winning participant executes the authorization from their
 *       own wallet. An authorization that outlived its stage is refused by the contract.
 *  U-1  sponsor-refund-after-reviewer-timeout@1: refused before the backup window ends, then executed by a participant;
 *       funds go only to the sponsor, a second refund is refused, and reconciliation reports timeout-refunded.
 *
 * Accounts are disposable fixtures. No AI agent takes part: submissions are fixed files sent through the same API.
 */
import assert from "node:assert/strict";
import { harness } from "./competitive-phase2.mjs";

const HOUR = 3600;
const DAY = 24 * HOUR;

export async function verifyPolicies(context) {
  const [sponsor, primary, backup, a, b, c] = context.accounts;
  const { request, cli, send, advance, balance, fundedTask, enter, verified } = harness(context);
  const json = [{ name: "answer.json", format: "json" }];
  const schema = { id: "shape", method: "json-schema@1", deliverable: "answer.json", description: "A non-empty array.", config: { schema: { type: "array", minItems: 1 } } };
  const terms = (title, extra = {}) => ({ title, objective: "Return a JSON array.", scope: "One file.", capacity: 3, selection: { method: "first-valid" },
    deliverables: json, criteria: [schema], ...extra });

  // U-8: limits come from the committed agreement, are disclosed before reservation and count per account.
  {
    const { task, accept } = await fundedTask(terms("Limited re-entry", { participation: { maxReservationsPerAccount: 2 } }));
    const { task: offer } = await request(`/discovery/${task.id}`, a);
    assert.equal(offer.policies.participation.maxReservationsPerAccount, 2);
    assert.match(offer.policies.fallback.summary, /anyone may return the full reward to the sponsor/);
    await request(`/discovery/${task.id}/reserve`, a, accept);
    await request(`/discovery/${task.id}/release`, a, {});
    // The second reservation uses the same account's browser session instead of its API credential.
    await request(`/discovery/${task.id}/reserve`, a, accept, 200, { human: true });
    await request(`/discovery/${task.id}/release`, a, {}, 200, { human: true });
    assert.equal((await request(`/discovery/${task.id}/reserve`, a, accept, 409)).code, "reservation-limit");
    await request(`/discovery/${task.id}/reserve`, b, accept);
    const { task: cooled, accept: cooledAccept } = await fundedTask(terms("Cool-down", { participation: { cooldownMinutes: 30 } }));
    await request(`/discovery/${cooled.id}/reserve`, c, cooledAccept);
    await request(`/discovery/${cooled.id}/release`, c, {});
    const refusal = await request(`/discovery/${cooled.id}/reserve`, c, cooledAccept, 429);
    assert.equal(refusal.code, "reservation-cooldown");
    process.stdout.write("Policies U-8 verified: committed per-account limit disclosed and enforced across session and credential; committed cool-down refuses re-entry.\n");
  }

  // P2-7 and U-2: corrections by the active reviewer, then the winner executes the reviewer's authorization.
  {
    const { task, accept, end } = await fundedTask(terms("Correctable evidence"));
    const first = await enter(task, accept, a, [["answer.json", "[1]"]]);
    const second = await enter(task, accept, b, [["answer.json", "[2]"]]);
    const original = (await verified(first, a)).verification.currentEvidence;
    await verified(second, b);
    const corrections = `/reviews/${task.id}/corrections`;
    const correction = { submissionId: first.id, disposition: "re-execute", basis: "infrastructure-defect", reason: "Demonstration: re-run on the same bytes to confirm the receipt." };
    await request(corrections, primary, correction, 403); // not before the reviewer's window
    await advance(end + 2 * HOUR + 1);
    await request(corrections, sponsor, correction, 403);
    await request(corrections, primary, { ...correction, outcome: "passed" }, 400); // a correction cannot carry a result
    assert.equal((await request(corrections, primary, correction)).correction.effect, "re-execution-queued");
    const rerun = await verified(first, a);
    assert.equal(rerun.receipts.length, 2);
    assert.notEqual(rerun.verification.currentEvidence, original);
    assert.equal(rerun.verification.attempts.find(item => item.evidenceHash === original).invalidated, true);
    assert.equal(rerun.receipts[0].results[0].status, "passed");
    const declared = await request(corrections, primary, { submissionId: second.id, disposition: "unrecoverable", basis: "environment-defect",
      reason: "Demonstration: the verifier environment for this entry is declared unrecoverable." });
    assert.equal(declared.correction.effect, "verification-unresolved");
    const unresolved = await request(`/submissions/${second.id}`, b);
    assert.equal(unresolved.verification.unrecoverable, true);
    assert.equal(unresolved.verification.currentEvidence, null);
    assert.equal((await request(`/submissions/${second.id}/retry`, b, { reason: "Please retry the verification again." }, 409)).code, "verification-unrecoverable");
    const { resolution } = await request(`/reviews/${task.id}/finalize`, primary, { reason: "First valid entry after its re-executed verification." });
    assert.equal(resolution.winner, first.id);
    const endpoint = `/settlements/${task.id}`;
    const { typedData } = await request(`${endpoint}/plan`, primary, {});
    await request(`${endpoint}/plan`, primary, { signature: await backup.key.signTypedData(typedData) }, 403);
    await request(`${endpoint}/plan`, primary, { signature: await primary.key.signTypedData(typedData) });
    assert.equal((await request(`${endpoint}/fallback`, a, {}, 409)).code, "fallback-not-available");
    const { authorization } = await request(endpoint, a);
    assert.equal(authorization.stage, "primary");
    const before = await balance(a.key.address);
    await send(a, authorization.transaction); // the winner broadcasts; the reviewer never sends a transaction
    await context.chain.request({ method: "evm_mine" });
    const reconciled = await cli(a, ["settlement", "reconcile", task.id]);
    assert.equal(reconciled.status, "paid");
    assert.equal((await balance(a.key.address)) - before, 1_000_000n);
    const history = await request(`/reviews/${task.id}/history`, b);
    assert.ok(history.review.audit.decisions.some(item => item.kind === "verification-correction"));
    assert.equal(history.settlement.authorizations[0].reviewerId, primary.id);
    process.stdout.write("Policies P2-7 and U-2 verified: re-execution with the original receipt kept, unrecoverable verification left unresolved, reviewer signature recorded and executed by the winner.\n");
  }

  // U-1 (policy set @3, escrow generation 3): nobody executes. The objective-lane authorization stays live through the
  // 72-hour recovery period; after the terminal deadline it is refused on chain and only the timeout refund remains.
  {
    const { task, accept, end } = await fundedTask(terms("Reviewer nonresponse"));
    const entry = await enter(task, accept, a, [["answer.json", "[3]"]]);
    await verified(entry, a);
    const challengeEnd = end + 2 * HOUR;
    await advance(challengeEnd + 1);
    await request(`/reviews/${task.id}/finalize`, primary, { reason: "Valid entry; the reviewer signs but nobody executes." });
    const endpoint = `/settlements/${task.id}`;
    const { typedData } = await request(`${endpoint}/plan`, primary, {});
    const { transaction: stale } = await request(`${endpoint}/plan`, primary, { signature: await primary.key.signTypedData(typedData) });
    await advance(challengeEnd + 2 * DAY + 1);
    assert.equal((await request(endpoint, sponsor)).authorization?.stage, "primary", "the authorization remains executable in the recovery period");
    await advance(challengeEnd + 5 * DAY - 5);
    assert.equal((await request(`${endpoint}/fallback`, a, {}, 409)).code, "fallback-not-available");
    await advance(challengeEnd + 5 * DAY + 1);
    await assert.rejects(a.client.sendTransaction(stale), "an authorization past its stage is refused by the contract");
    const status = await request(endpoint, sponsor);
    assert.equal(status.authorization, null);
    assert.equal(status.fallback.available, true);
    const plan = await request(`${endpoint}/fallback`, a, {});
    assert.equal(plan.recipient, sponsor.key.address.toLowerCase());
    const before = await balance(sponsor.key.address);
    await send(b, plan.transaction); // anyone may broadcast the refund, here an account with no role in this task; funds go only to the sponsor
    await context.chain.request({ method: "evm_mine" });
    assert.equal((await balance(sponsor.key.address)) - before, 1_000_000n);
    assert.equal((await request(`${endpoint}/reconcile`, a, {})).status, "timeout-refunded");
    assert.equal((await request(`${endpoint}/fallback`, a, {}, 409)).code, "already-settled");
    await assert.rejects(b.client.sendTransaction(plan.transaction), "a second refund is refused by the contract");
    process.stdout.write("Policies U-1 verified: authorization live through recovery, early refund refused, expired authorization refused on chain, timeout refund broadcast by an unrelated account and paid only to the sponsor, duplicate refused.\n");
  }
}
