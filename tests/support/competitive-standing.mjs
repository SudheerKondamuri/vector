/**
 * End-to-end demonstrations of outcomes that stand when nobody responds (policy set @4, escrow generation 4) against the real web
 * process, verifier worker, attestor process, PostgreSQL and the local Anvil chain:
 *
 *  1. Two appointed reviewers never act. The rules decide, the attestor announces, and the winner sends the payment after 48 hours.
 *  2. An agreement without reviewers. A contested automatic result is checked once more, and the outcome stands the same way. The
 *     attestor sends the payment, here and in what follows.
 *  3. A sponsor who never decides on work that was claimed. Silence counts as acceptance, and the participant is paid.
 *  4. A sponsor who accepts early pays at once: both the sponsor and the attestor sign, and nobody waits.
 *  5. Somebody else uses the attestor's key to announce a payment to themselves. The attestor cancels it, a reviewer settles the
 *     recorded outcome, and the reward goes to the winner.
 *
 * Accounts are disposable fixtures. No AI agent takes part: submissions are fixed files sent through the same API.
 */
import assert from "node:assert/strict";
import { harness } from "./competitive-phase2.mjs";

const HOUR = 3600;

export async function verifyStanding(context) {
  const [sponsor, primary, , a, b, c] = context.accounts;
  const { attest, attestor, chain, contractAddress, pass } = context;
  const { request, connect, cli, send, advance, balance, fundedTask, enter, verified, outcome } = harness(context);
  await connect();
  const automatic = { id: "shape", method: "json-schema@1", deliverable: "answer.json", description: "A non-empty array.", config: { schema: { type: "array", minItems: 1 } } };
  const judged = { id: "clarity", method: "sponsor-review@1", deliverable: "answer.json", description: "The numbers answer the question." };
  const terms = (title, extra = {}) => ({ title, objective: "Return a JSON array.", scope: "One file.", capacity: 2, selection: { method: "first-valid" },
    deliverables: [{ name: "answer.json", format: "json" }], criteria: [automatic], ...extra });
  const claimed = { capacity: 1, participation: { mode: "claim", reservationMinutes: 60, maxReservationsPerAccount: 1 } };
  const settlement = (task, account = sponsor) => request(`/settlements/${task.id}`, account);
  const mine = (events, task) => events.filter(item => item.taskId === task.id).map(item => item.action);
  const mined = () => chain.request({ method: "evm_mine" });

  /** From a final outcome to the money, with nobody but the attestor. Or with the winner, who may send the payment as well. */
  async function stands(task, winner, sender = "attestor") {
    assert.deepEqual(mine(await attest(), task), ["signed", "sent"]);
    await mined();
    const { progress, standing } = await settlement(task, winner);
    assert.equal(progress.state, "announced", progress.text);
    assert.equal(standing.announced.matches, true);
    assert.equal(standing.transactions.execute, undefined, "nothing can be sent while others may still object");
    const ready = Date.parse(standing.announced.readyAt) / 1000;
    const before = await balance(winner.key.address);
    await advance(ready - 5);
    assert.equal((await settlement(task, winner)).standing.transactions.execute, undefined);
    await advance(ready + 1);
    const { progress: due, standing: open } = await settlement(task, winner);
    assert.equal(due.state, "ready", due.text);
    if (sender === "winner") await send(winner, open.transactions.execute);
    else assert.deepEqual(mine(await attest(), task), ["sent"]);
    await mined();
    assert.equal((await cli(winner, ["settlement", "reconcile", task.id])).status, "paid");
    assert.equal((await balance(winner.key.address)) - before, 1_000_000n);
    await assert.rejects(winner.client.sendTransaction(open.transactions.execute), "a second payment is refused by the contract");
    assert.equal((await settlement(task, winner)).progress.state, "settled");
  }

  {
    const { task, accept, end } = await fundedTask(terms("Nobody reviews"));
    const entry = await enter(task, accept, a, [["answer.json", "[1]"]]);
    await verified(entry, a);
    await advance(end + 2 * HOUR + 1);
    assert.equal((await outcome(task)).resolution.winner, entry.id);
    await stands(task, a, "winner");
    process.stdout.write("Absent reviewers verified: the rules decided, the attestor announced, an early payment was refused, and the winner was paid after 48 hours.\n");
  }

  {
    const { task, accept, end } = await fundedTask(terms("Nobody appointed"), [], { reviewed: false });
    assert.equal((await request(`/discovery/${task.id}`, b)).task.policies.settlement.reviewed, false, "participants see it before they enter");
    const rejected = await enter(task, accept, a, [["answer.json", "[]"]]);
    const entry = await enter(task, accept, b, [["answer.json", "[2]"]]);
    for (const [submission, account] of [[rejected, a], [entry, b]]) await verified(submission, account);
    await advance(end + HOUR + 1);
    await request(`/reviews/${task.id}/challenge`, a, { submissionId: rejected.id, criterion: "shape", reason: "An empty array should count as an array." }, 201);
    await verified(rejected, a);
    const again = await request(`/submissions/${rejected.id}`, a);
    assert.deepEqual(again.receipts.map(item => item.results[0].status), ["failed", "failed"], "checked once more, with the same result");
    await advance(end + 2 * HOUR + 1);
    assert.equal((await outcome(task, sponsor)).resolution.winner, entry.id);
    await stands(task, b);
    process.stdout.write("No reviewers verified: funded without appointments, a contested result was checked once more, and the winner was paid.\n");
  }

  {
    const { task, accept, end } = await fundedTask(terms("Nobody decides", { ...claimed, participation: { mode: "assigned", reservationMinutes: 60 }, criteria: [automatic, judged] }));
    const { proposal } = await request(`/discovery/${task.id}/proposal`, c, { ...accept, message: "I will read the file and return the numbers." }, 201);
    await request(`/tasks/${task.id}/proposals`, sponsor, { proposalId: proposal.id, decision: "accept" });
    const { submission: entry } = await request(`/discovery/${task.id}/submissions`, c, { ...accept, artifacts: [{ name: "answer.json", base64: Buffer.from("[3]").toString("base64") }] }, 201);
    await verified(entry, c);
    await advance(end + 2 * HOUR + 1);
    const review = await outcome(task);
    assert.equal(review.resolution.winner, entry.id, "work that the sponsor did not decide on counts as accepted");
    await stands(task, c);
    process.stdout.write("Silent sponsor verified: assigned work that passed its checks was accepted by silence and paid.\n");
  }

  {
    const { task, accept } = await fundedTask(terms("Pay at once", { ...claimed, criteria: [automatic, judged] }));
    const entry = await enter(task, accept, a, [["answer.json", "[4]"]]);
    await verified(entry, a);
    const release = `/settlements/${task.id}/release`;
    assert.equal((await request(release, sponsor, {}, 409)).code, "nothing-accepted");
    await request(`/tasks/${task.id}/assessments`, sponsor, { submissionId: entry.id, criterion: "clarity", outcome: "passed", reason: "The numbers are right." });
    await request(release, a, {}, 404);
    const { typedData } = await request(release, sponsor, {});
    await request(release, sponsor, { signature: await a.key.signTypedData(typedData) }, 403);
    await request(release, sponsor, { signature: await sponsor.key.signTypedData(typedData) });
    assert.equal((await settlement(task)).standing.transactions.release, undefined, "the sponsor alone cannot pay");
    const before = await balance(a.key.address);
    assert.deepEqual(mine(await attest(), task), ["agreed", "sent"]);
    await mined();
    assert.equal((await request(`/settlements/${task.id}/reconcile`, a, {})).status, "paid");
    assert.equal((await balance(a.key.address)) - before, 1_000_000n);
    process.stdout.write("Payment at once verified: accepted work was paid before the deadline with the signatures of the sponsor and the attestor.\n");
  }

  {
    const { task, accept, end } = await fundedTask(terms("Stolen attestor key"));
    const entry = await enter(task, accept, a, [["answer.json", "[5]"]]);
    await verified(entry, a);
    await advance(end + 2 * HOUR + 1);
    await outcome(task);
    const { encodeFunctionData, keccak256, toHex } = await import("viem");
    const { competitionAbiV4 } = await import("../../lib/competitive/funding.ts");
    const { typedData } = await request(`/settlements/${task.id}/plan`, primary, {});
    // The thief holds the attestor's key and any wallet, but no access to Vector.
    const message = { escrowId: typedData.message.escrowId, resolutionHash: keccak256(toHex("invented")), artifactHash: keccak256(toHex("nothing")), recipient: c.key.address, outcome: 1 };
    const fields = ["escrowId:bytes32", "resolutionHash:bytes32", "artifactHash:bytes32", "recipient:address", "outcome:uint8"].map(item => item.split(":"));
    const signature = await attestor.account.signTypedData({ domain: typedData.domain, primaryType: "Proposal", message, types: { Proposal: fields.map(([name, type]) => ({ name, type })) } });
    const [r, s, v] = [signature.slice(0, 66), `0x${signature.slice(66, 130)}`, Number.parseInt(signature.slice(130), 16)];
    await send(c, { to: contractAddress, data: encodeFunctionData({ abi: competitionAbiV4, functionName: "propose", args: [message, v, r, s] }) });
    await mined();
    await pass();
    const { progress } = await settlement(task);
    assert.equal(progress.state, "contradicted", progress.text);
    assert.deepEqual(mine(await attest(), task), ["withdrew", "sent"]);
    await mined();
    await pass();
    const { standing } = await settlement(task);
    assert.deepEqual([standing.attestorWithdrawn, standing.announced], [true, null], "the attestor cancelled the announcement on chain");
    const { typedData: plan } = await request(`/settlements/${task.id}/plan`, primary, {});
    await request(`/settlements/${task.id}/plan`, primary, { signature: await primary.key.signTypedData(plan) });
    const [honest, thief] = [await balance(a.key.address), await balance(c.key.address)];
    await send(a, (await settlement(task, a)).authorization.transaction);
    await mined();
    assert.equal((await request(`/settlements/${task.id}/reconcile`, a, {})).status, "paid");
    assert.deepEqual([(await balance(a.key.address)) - honest, (await balance(c.key.address)) - thief], [1_000_000n, 0n]);
    process.stdout.write("Stolen attestor key verified: the foreign announcement was cancelled, a reviewer settled the recorded outcome, and only the winner was paid.\n");
  }
}
