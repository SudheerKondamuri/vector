import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";

/**
 * Concurrency, slow-RPC and reorganization checks against two real web processes, each behind its own RPC proxy.
 * Runs after verifyMarketplace, which links every wallet and issues the operators' credentials.
 */
export async function verifyConcurrency({ origin, secondary, accounts, chain, database, proxies }) {
  const [sponsor, primary, backup, a, b, c, admin] = accounts;
  const prefix = "/api/marketplace/v2";
  const [slowA, slowB] = proxies;
  const db = new pg.Client({ connectionString: database });
  await db.connect();

  async function call(path, account, { body, method, server = origin, headers = {} } = {}) {
    // Operators act through their external credentials; sponsors, reviewers and the administrator use human sessions.
    const credential = account.external?.token && /^\/(discovery|submissions)/.test(path) ? account.external.token : null;
    const response = await fetch(`${server}${prefix}${path}`, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: { origin: server, "content-type": "application/json", ...(credential ? { authorization: `Bearer ${credential}` } : { cookie: `vector_pilot_session=${account.session}` }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    return { status: response.status, data, headers: response.headers };
  }
  async function expectStatus(promise, status) {
    const result = await promise;
    assert.equal(result.status, status, JSON.stringify(result.data));
    return result.data;
  }
  async function send(wallet, plan) {
    const hash = await wallet.client.sendTransaction(plan);
    const receipt = await chain.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, "success");
  }
  async function deadline() {
    const chainNow = Number((await chain.getBlock()).timestamp);
    return new Date((Math.max(chainNow, Math.ceil(Date.now() / 1000)) + 3600) * 1000).toISOString();
  }
  async function fundedTask(title, capacity) {
    const terms = { title, objective: "Return the agreed JSON document", scope: "Concurrency fixture", capacity, submissionDeadline: await deadline(),
      reviewHours: 1, challengeHours: 1, rewardAtomic: "1000", primaryReviewerId: primary.id, backupReviewerId: backup.id,
      selection: { method: "first-valid" }, deliverables: [{ name: "result.json", format: "json" }],
      criteria: [{ id: "format", method: "artifact-format@1", deliverable: "result.json", description: "The result is strict JSON." }] };
    const { task: draft } = await expectStatus(call("/tasks", sponsor, { body: terms }), 201);
    const { task } = await expectStatus(call(`/tasks/${draft.id}/commit`, sponsor, { body: {}, headers: { "if-match": `"${draft.revision}"` } }), 200);
    for (const reviewer of [primary, backup]) await expectStatus(call(`/appointments/${task.id}`, reviewer, { body: { manifestHash: task.manifestHash } }), 200);
    const plan = await expectStatus(call(`/tasks/${task.id}/funding`, sponsor, { body: {} }), 200);
    if (plan.approval) await send(sponsor, plan.approval);
    const snapshot = await chain.request({ method: "evm_snapshot" });
    await send(sponsor, plan.funding);
    await chain.request({ method: "evm_mine" });
    return { task, plan, snapshot };
  }
  /** Longest time any app connection has sat inside an open transaction without running a statement, sampled until `until` settles. */
  // Reports the longest idle-in-transaction interval and the last statement that connection ran, so a failure names its cause.
  let worstStatement = "";
  async function idleInTransaction(until) {
    let worst = 0;
    let done = false;
    until.finally(() => { done = true; }).catch(() => undefined);
    while (!done) {
      const { rows: [row] } = await db.query(`SELECT extract(epoch FROM clock_timestamp() - state_change) * 1000 AS ms, left(query, 160) AS query
        FROM pg_stat_activity WHERE application_name = 'vector' AND state LIKE 'idle in transaction%' ORDER BY state_change LIMIT 1`);
      if (row && Number(row.ms) > worst) { worst = Number(row.ms); worstStatement = row.query.replace(/\s+/g, " "); }
      await delay(25);
    }
    return worst;
  }
  const history = async taskId => (await db.query("SELECT status FROM vector_competitive_chain_observations WHERE task_id = $1 ORDER BY id", [taskId])).rows.map(row => row.status);
  const artifact = (task, value) => ({ manifestHash: task.manifestHash, artifacts: [{ name: "result.json", base64: Buffer.from(JSON.stringify(value)).toString("base64") }] });

  try {
    const { task: first } = await fundedTask("Concurrent capacity fixture", 2);
    const accept = { manifestHash: first.manifestHash };
    const listed = await expectStatus(call("/discovery", b), 200);
    assert.ok(listed.tasks.some(item => item.id === first.id));

    // 1. Slow discovery holds no transaction or row lock while it waits for RPC, so writers on the same task proceed.
    slowA.state.delayMs = 700;
    const slowDiscovery = call("/discovery", a);
    const sampler = idleInTransaction(slowDiscovery);
    await delay(150);
    const started = performance.now();
    await expectStatus(call(`/discovery/${first.id}/reserve`, c, { body: accept, server: secondary }), 200);
    await expectStatus(call(`/discovery/${first.id}/release`, c, { body: {}, server: secondary }), 200);
    const writerLatency = performance.now() - started;
    const slowListing = await expectStatus(slowDiscovery, 200);
    const idle = await sampler;
    assert.ok(slowListing.tasks.some(item => item.id === first.id), "slow discovery still lists the funded task");
    assert.ok(writerLatency < 1500, `reservation and release waited ${Math.round(writerLatency)} ms behind a slow discovery`);
    assert.ok(idle < 300, `an application transaction stayed open for ${Math.round(idle)} ms during RPC (last statement: ${worstStatement})`);
    slowA.state.delayMs = 0;
    process.stdout.write(`  slow discovery: writers on the same task took ${Math.round(writerLatency)} ms; longest open idle transaction ${Math.round(idle)} ms\n`);

    // Discovery makes one head view plus one read per funded candidate, independent of the number of tasks it lists.
    const { rows: [{ candidates }] } = await db.query(`SELECT count(*)::int AS candidates FROM vector_competitive_tasks t JOIN vector_competitive_funding f ON f.task_id = t.id
      WHERE t.state = 'committed' AND (t.draft->>'submissionDeadline')::timestamptz > now()`);
    slowA.state.calls = 0;
    await expectStatus(call("/discovery", a), 200);
    assert.ok(slowA.state.calls <= 5 + candidates, `discovery made ${slowA.state.calls} RPC calls for ${candidates} candidates`);
    process.stdout.write(`  discovery RPC calls: ${slowA.state.calls} for ${candidates} funded candidates (previously six per candidate)\n`);

    // 2. Concurrent reservations and discovery across both processes never exceed capacity, with a slow provider on both.
    slowA.state.delayMs = 200;
    slowB.state.delayMs = 200;
    const reservations = [[a, origin], [b, secondary], [c, origin], [{ ...a, external: a.secondKey }, secondary]]
      .map(([account, server]) => call(`/discovery/${first.id}/reserve`, account, { body: accept, server }));
    const listings = Array.from({ length: 10 }, (_, index) => call("/discovery", [a, b, c][index % 3], { server: index % 2 ? secondary : origin }));
    const [reserved, listedDuring] = await Promise.all([Promise.all(reservations), Promise.all(listings)]);
    slowA.state.delayMs = 0;
    slowB.state.delayMs = 0;
    for (const listing of listedDuring) {
      assert.equal(listing.status, 200);
      for (const item of listing.data.tasks.filter(entry => entry.id === first.id)) assert.ok(item.availableSlots >= 0 && item.availableSlots <= 2);
    }
    assert.ok(reserved.every(result => [200, 409].includes(result.status)), JSON.stringify(reserved.map(result => result.data)));
    const winners = new Set(reserved.filter(result => result.status === 200).map(result => result.data.reservation.id));
    assert.equal(winners.size, 2, "exactly two distinct reservations for a capacity of two");
    if (reserved[0].status === 200 && reserved[3].status === 200) assert.equal(reserved[0].data.reservation.id, reserved[3].data.reservation.id);
    const { rows: [{ active }] } = await db.query("SELECT count(*)::int AS active FROM vector_competitive_reservations WHERE task_id = $1 AND state = 'active'", [first.id]);
    assert.equal(active, 2);
    const holders = [a, b, c].filter(account => reserved.some((result, index) => result.status === 200 && ([a, b, c, a][index] === account)));
    assert.equal(holders.length, 2);

    // 3. Concurrent submissions: identical retries converge on one submission; conflicting bytes are rejected.
    const [same, different] = holders;
    const sameKey = same === a ? { ...a, external: a.secondKey } : same;
    const submitted = await Promise.all([
      call(`/discovery/${first.id}/submissions`, same, { body: artifact(first, [1]), server: origin }),
      call(`/discovery/${first.id}/submissions`, sameKey, { body: artifact(first, [1]), server: secondary }),
      call(`/discovery/${first.id}/submissions`, different, { body: artifact(first, [2]), server: origin }),
      call(`/discovery/${first.id}/submissions`, different, { body: artifact(first, [3]), server: secondary }),
    ]);
    assert.deepEqual(submitted.slice(0, 2).map(result => result.status).sort(), [200, 201]);
    assert.equal(submitted[0].data.submission.id, submitted[1].data.submission.id);
    assert.deepEqual(submitted.slice(2).map(result => result.status).sort(), [201, 409]);
    const { rows: [counts] } = await db.query(`SELECT (SELECT count(*) FROM vector_competitive_submissions WHERE task_id = $1)::int AS submissions,
      (SELECT count(*) FROM vector_competitive_jobs j JOIN vector_competitive_submissions s ON s.id = j.submission_id WHERE s.task_id = $1)::int AS jobs,
      (SELECT count(*) FROM vector_competitive_reservations WHERE task_id = $1 AND state = 'consumed')::int AS consumed`, [first.id]);
    assert.deepEqual(counts, { submissions: 2, jobs: 2, consumed: 2 });

    // Many requests across new blocks stored only the first confirmed status: no redundant observations.
    for (let index = 0; index < 3; index++) {
      await chain.request({ method: "evm_mine" });
      await expectStatus(call("/discovery", b, { server: index % 2 ? secondary : origin }), 200);
      await expectStatus(call(`/tasks/${first.id}/funding`, sponsor), 200);
    }
    assert.deepEqual(await history(first.id), [1]);
    process.stdout.write("Concurrency verified: lock-free slow discovery, bounded RPC, capacity under concurrent reservations and convergent concurrent submissions.\n");

    // 4. A provider slower than the client timeout fails closed without holding transactions open.
    slowA.state.delayMs = 2300;
    const timedListing = call("/discovery", a);
    const timedReserve = call(`/discovery/${first.id}/reserve`, c, { body: accept });
    const timedIdle = idleInTransaction(Promise.all([timedListing, timedReserve]));
    const timeoutStart = performance.now();
    const [timedOut, refused] = await Promise.all([timedListing, timedReserve]);
    const elapsed = performance.now() - timeoutStart;
    assert.equal(timedOut.status, 200);
    assert.ok(!timedOut.data.tasks.some(item => item.id === first.id), "an unconfirmable task is not listed");
    assert.equal(refused.status, 503, JSON.stringify(refused.data));
    assert.ok(elapsed < 6000, `timed-out requests took ${Math.round(elapsed)} ms`);
    const timedIdleMs = await timedIdle;
    assert.ok(timedIdleMs < 300, `an application transaction stayed open for ${Math.round(timedIdleMs)} ms behind a timed-out provider (last statement: ${worstStatement})`);
    process.stdout.write(`  provider timeout: both requests answered in ${Math.round(elapsed)} ms; longest open idle transaction ${Math.round(timedIdleMs)} ms\n`);
    slowA.state.delayMs = 0;
    const recovered = await expectStatus(call("/discovery", a), 200);
    assert.ok(recovered.tasks.some(item => item.id === first.id));
    assert.deepEqual(await history(first.id), [1], "an unavailable provider is not recorded as a funding change");
    process.stdout.write("Slow RPC verified: timeouts fail closed, release no locks and are not recorded as funding changes.\n");

    // 5. A reorganization removes the deposit while slow requests are in flight.
    const { task: second, plan, snapshot } = await fundedTask("Reorganization fixture", 3);
    const reorgAccept = { manifestHash: second.manifestHash };
    await expectStatus(call(`/discovery/${second.id}/reserve`, c, { body: reorgAccept, server: secondary }), 200);
    slowA.state.delayMs = 600;
    const inFlight = [
      call("/discovery", a), call("/discovery", b), call(`/discovery/${second.id}`, a),
      call(`/discovery/${second.id}/reserve`, b, { body: reorgAccept }), call(`/discovery/${second.id}/reserve`, a, { body: reorgAccept }),
    ];
    await delay(100);
    assert.equal(await chain.request({ method: "evm_revert", params: [snapshot] }), true);
    const reorged = await expectStatus(call(`/tasks/${second.id}/funding`, sponsor, { server: secondary }), 200);
    assert.equal(reorged.status, "awaiting-confirmation");
    const outcomes = await Promise.all(inFlight);
    slowA.state.delayMs = 0;
    for (const listing of outcomes.slice(0, 2)) {
      assert.equal(listing.status, 200);
      assert.ok(!listing.data.tasks.some(item => item.id === second.id), "a reorganized deposit is never listed");
    }
    assert.ok([404, 503].includes(outcomes[2].status), JSON.stringify(outcomes[2].data));
    for (const attempt of outcomes.slice(3)) assert.ok([409, 503].includes(attempt.status), JSON.stringify(attempt.data));
    process.stdout.write(`  reorganization: in-flight statuses ${outcomes.map(result => result.status).join(", ")}\n`);
    const { rows: [{ entrants }] } = await db.query("SELECT count(*)::int AS entrants FROM vector_competitive_reservations WHERE task_id = $1", [second.id]);
    assert.equal(entrants, 1, "no reservation was created after the deposit disappeared");
    await expectStatus(call(`/discovery/${second.id}/reserve`, b, { body: reorgAccept }), 409);
    await expectStatus(call(`/discovery/${second.id}/submissions`, c, { body: artifact(second, [4]) }), 409);
    // Reads and refused writes record nothing (P2-6). The disappearance is recorded by reconciliation: the worker's
    // periodic pass or, as here, an explicit bounded pass requested by a party to the task.
    assert.ok(["1", "1,0"].includes(String(await history(second.id))), "only the worker's periodic pass may have recorded it yet");
    // If that periodic pass had already read the block of the deposit, the chain now ends before the last block that was read.
    // Reading cannot go on then, and the answer says why. What is true now is recorded either way.
    const { rows: [read] } = await db.query("SELECT next_block::int - 1 AS last FROM vector_competitive_chain_cursors WHERE task_id = $1 AND anchor_hash IS NOT NULL", [second.id]);
    const behind = Boolean(read) && Number(await chain.getBlockNumber({ cacheTime: 0 })) < read.last;
    const reconcile = async () => {
      const answer = await expectStatus(call(`/settlements/${second.id}/reconcile`, sponsor, { body: {} }), behind ? 503 : 200);
      if (behind) assert.equal(answer.code, "chain-behind", JSON.stringify(answer));
    };
    await reconcile();
    assert.equal((await expectStatus(call(`/settlements/${second.id}`, sponsor), 200)).status, "awaiting-confirmation");
    assert.deepEqual(await history(second.id), [1, 0]);
    await reconcile();
    assert.deepEqual(await history(second.id), [1, 0], "a repeated reconciliation records no duplicate transition");
    // The sponsor's original signed plan can be mined again on the new branch, which reopens the same task.
    // The approval was mined before the snapshot, so only the deposit needs to be replayed.
    await send(sponsor, plan.funding);
    await chain.request({ method: "evm_mine" });
    await expectStatus(call(`/discovery/${second.id}/reserve`, b, { body: reorgAccept, server: secondary }), 200);
    assert.deepEqual(await history(second.id), [1, 0, 1]);
    process.stdout.write(`Reorganization verified: in-flight requests fail closed, no entry after the deposit disappears, transitions recorded once${behind ? ", and a chain that ends before the last block read is named" : ""}.\n`);

    // 6. Per-account budgets are shared by both web processes and reported with Retry-After.
    let accepted = 0;
    let limited;
    for (let batch = 0; batch < 13 && !limited; batch++) {
      const results = await Promise.all(Array.from({ length: 10 }, (_, index) => call("/discovery", admin, { server: index % 2 ? secondary : origin })));
      accepted += results.filter(result => result.status === 200).length;
      limited = results.find(result => result.status === 429);
      assert.ok(results.every(result => [200, 429].includes(result.status)));
    }
    assert.ok(limited, "the discovery budget is enforced");
    const retry = Number(limited.headers.get("retry-after"));
    assert.ok(Number.isInteger(retry) && retry >= 1 && retry <= 60, `Retry-After ${retry}`);
    assert.ok(accepted >= 60 && accepted <= 120, `${accepted} discovery requests accepted before refusal`);
    process.stdout.write(`  rate limit: ${accepted} discovery listings accepted before 429 with Retry-After ${retry}\n`);
    await expectStatus(call("/discovery", b), 200);
    process.stdout.write("Rate limits verified: one per-account budget across processes, Retry-After reported, other accounts unaffected.\n");
  } finally {
    slowA.state.delayMs = 0;
    slowB.state.delayMs = 0;
    await db.end();
  }
}
