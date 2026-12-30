/**
 * Marketplace discovery, reservations and funding against real PostgreSQL transactions and triggers.
 * Only the RPC boundary is replaced, by the loopback JSON-RPC stub in tests/support/stub-chain.ts: the observer, the
 * observation ordering and every database trigger run unchanged.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { decodeFunctionData, erc20Abi, type Hex } from "viem";
import { chainTimes, competitionAbi, competitionAbiV3, competitionAbiV4, fundingKey } from "../../lib/competitive/funding";
import { discover, discoveryQuery, discoverTask, fundingStatus, participationHistory, participationInput, planFunding, releaseSlot, reserveSlot } from "../../lib/competitive/marketplace";
import { reconcileChain } from "../../lib/competitive/reconcile";
import { poolFor } from "../../lib/platform/database";
import { appoint, disposableSchema, fixtureProfile, fixtureWallet, person, seedPeople, seedTask, testDatabaseUrl, type SeedOptions } from "../support/pg-fixture";
import { mirrorEscrow, StubChain, stubContract, stubProfile, stubProfileV3, stubProfileV4, stubToken } from "../support/stub-chain";

const deliverables = [{ name: "answer.json", format: "json" }];
const automatic = [{ id: "shape", method: "artifact-format@1", deliverable: "answer.json" }];
const human = [{ id: "quality", method: "sponsor-review@1", deliverable: "answer.json" }];
const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000));
const isoIn = (ms: number) => new Date(Math.ceil((Date.now() + ms) / 1000) * 1000).toISOString();

describe.skipIf(!testDatabaseUrl)("competitive marketplace on PostgreSQL", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const sponsor = person("mk-sponsor");
  const funder = person("mk-funder");
  const primary = person("mk-primary", true);
  const backup = person("mk-backup", true);
  const ungranted = person("mk-ungranted");
  const operators = Array.from({ length: 8 }, (_, index) => person(`mk-operator-${index}`));
  const [a, b] = operators;
  const agent = person("mk-agent");
  const reader = person("mk-reader");
  const walletless = person("mk-walletless");
  const outsider = person("mk-outsider");

  const link = (id: string, address = fixtureWallet(id)) => pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING", [id, address]);
  const reservations = async (taskId: string, operator?: string) => (await pool.query<{ id: string; state: string }>(
    `SELECT id, state FROM vector_competitive_reservations WHERE task_id = $1 AND ($2::text IS NULL OR operator_id = $2) ORDER BY created_at`, [taskId, operator ?? null])).rows;

  /** A funded task whose matching escrow is on the stub chain (unless `onChain` is false). */
  async function listed(options: Partial<SeedOptions> = {}, onChain: number | false = 1) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: stubProfile, deliverables, criteria: automatic, ...options });
    const escrow = onChain === false ? null : await mirrorEscrow(chain, pool, task, onChain);
    return { ...task, escrow, ...chainTimes(task.draft) };
  }

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "market"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    await seedPeople([sponsor, funder, primary, backup, ungranted, ...operators, walletless, outsider]);
    await seedPeople([agent], ["tasks:read", "reservations:write", "submissions:read", "submissions:write"]);
    await seedPeople([reader], ["submissions:read"]);
    for (const who of [...operators, agent, outsider]) await link(who.id);
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(() => {
    chain.reset();
    vi.stubEnv("VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK", undefined);
    vi.stubEnv("VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS", undefined);
    vi.stubEnv("VECTOR_COMPETITIVE_TOKEN_DISPLAY", undefined);
  });

  describe("discovery", () => {
    it("searches, filters, sorts and pages discovery in SQL, and refuses unknown or malformed parameters", async () => {
      const tag = `tag${randomUUID().slice(0, 8)}`;
      const small = await listed({ title: `${tag} small 50% done`, rewardAtomic: "1000000", deadline: "2031-01-01T00:00:00.000Z" });
      const large = await listed({ title: `${tag} large`, rewardAtomic: "9000000", deadline: "2032-01-01T00:00:00.000Z" });
      const reviewed = await listed({ title: `${tag} reviewed`, rewardAtomic: "5000000", criteria: human, capacity: 1, deadline: "2030-06-01T00:00:00.000Z" });
      await listed({ title: `${tag} unfunded` }, false);
      const search = async (params: Record<string, string>) => discover(a.session, discoveryQuery(new URLSearchParams({ q: tag, ...params })));
      const ids = (page: { tasks: { id: string }[] }) => page.tasks.map(task => task.id);

      expect(ids(await search({ sort: "reward" }))).toEqual([large.id, reviewed.id, small.id]);
      expect(ids(await search({ sort: "deadline" }))).toEqual([reviewed.id, small.id, large.id]);
      expect(ids(await search({}))).toEqual([reviewed.id, large.id, small.id]);
      expect(ids(await search({ mode: "sponsor-reviewed" }))).toEqual([reviewed.id]);
      expect(ids(await search({ mode: "automatic", sort: "reward" }))).toEqual([large.id, small.id]);
      expect(ids(await search({ mode: "hybrid" }))).toEqual([]);
      // LIKE wildcards in the search are literal: "50%" matches only the task whose title contains it.
      expect(ids(await discover(a.session, discoveryQuery(new URLSearchParams({ q: `${tag} small 50%` }))))).toEqual([small.id]);
      expect(ids(await discover(a.session, discoveryQuery(new URLSearchParams({ q: `${tag}_` }))))).toEqual([]);
      // A full task drops out of the open-slots filter.
      await reserveSlot(reviewed.id, b.session, reviewed.manifestHash);
      expect(ids(await search({ open: "true", sort: "reward" }))).toEqual([large.id, small.id]);

      // The share of free places decides, not their number.
      expect(ids(await search({ sort: "places" }))).toEqual([large.id, small.id, reviewed.id]);
      await reserveSlot(large.id, b.session, large.manifestHash);
      expect(ids(await search({ sort: "places" }))).toEqual([small.id, large.id, reviewed.id]);

      // A smallest reward includes the ones that pay exactly that.
      expect(ids(await search({ minRewardAtomic: "5000000", sort: "reward" }))).toEqual([large.id, reviewed.id]);
      expect(ids(await search({ minRewardAtomic: "9000001" }))).toEqual([]);
      expect(ids(await search({ minRewardAtomic: "0", sort: "reward" }))).toEqual([large.id, reviewed.id, small.id]);
      // One deliverable in one of the formats is enough.
      const code = await listed({ title: `${tag} code`, rewardAtomic: "2000000", deliverables: [...deliverables, { name: "fix.diff", format: "unified-diff" }] });
      expect(ids(await search({ format: "unified-diff" }))).toEqual([code.id]);
      expect(ids(await search({ format: "change-set,unified-diff", minRewardAtomic: "2000001" }))).toEqual([]);
      expect(ids(await search({ format: "json", sort: "reward" }))).toEqual([large.id, reviewed.id, code.id, small.id]);
      expect(ids(await search({ format: "markdown,csv" }))).toEqual([]);
      await pool.query("UPDATE vector_competitive_tasks SET state = 'abandoned' WHERE id = $1", [code.id]);

      const first = await search({ sort: "reward", limit: "2" });
      expect(ids(first)).toEqual([large.id, reviewed.id]);
      expect(first.nextCursor).toBe("o2");
      const second = await search({ sort: "reward", limit: "2", cursor: first.nextCursor! });
      expect([ids(second), second.nextCursor]).toEqual([[small.id], null]);

      for (const [params, field] of [[{ sort: "cheapest" }, "sort"], [{ limit: "0" }, "limit"], [{ limit: "51" }, "limit"], [{ cursor: "2" }, "cursor"],
        [{ mode: "manual" }, "mode"], [{ format: "json,exe" }, "format"], [{ minRewardAtomic: "1.5" }, "minRewardAtomic"], [{ minRewardAtomic: "-1" }, "minRewardAtomic"], [{ page: "1" }, "page"], [{ q: "x".repeat(201) }, "q"]] as const) {
        expect(() => discoveryQuery(new URLSearchParams(params))).toThrow(expect.objectContaining({ status: 400, fields: expect.objectContaining({ [field]: expect.any(String) }) }));
      }
      expect(() => discoveryQuery(new URLSearchParams("sort=reward&sort=newest"))).toThrow(expect.objectContaining({ status: 400 }));
    });

    it("says that the list is unavailable when the database fails, without its message", async () => {
      const shared = poolFor(database), query = shared.query.bind(shared) as (...values: unknown[]) => unknown;
      const failing = vi.spyOn(shared, "query").mockImplementation(((...values: unknown[]) =>
        String(values[0]).includes("OFFSET") ? Promise.reject(new Error("secret host 10.0.0.1 refused")) : query(...values)) as never);
      try {
        const error = await discover(a.credential).catch(problem => problem);
        expect(error).toMatchObject({ status: 503, message: expect.stringMatching(/Reference: /) });
        expect(error.message).not.toContain("secret");
      } finally { failing.mockRestore(); }
    });

    it("puts tasks without a deposit after every open one, and finds a deposit that arrives later", async () => {
      const tag = `tag${randomUUID().slice(0, 8)}`;
      const funded = await listed({ title: `${tag} funded`, rewardAtomic: "1000000" });
      const promised = await Promise.all([1, 2, 3].map(index => listed({ title: `${tag} promised ${index}`, rewardAtomic: `${index}000000000` }, 0)));
      const page = async (cursor?: string) => discover(a.session, discoveryQuery(new URLSearchParams({ q: tag, sort: "reward", limit: "2", ...(cursor ? { cursor } : {}) })));
      // Nobody has looked yet: the promised rewards are the highest, so the first page holds none that is open.
      expect(await page()).toMatchObject({ tasks: [], nextCursor: "o2" });
      await reconcileChain(database, { taskIds: [funded, ...promised].map(task => task.id) });
      expect((await page()).tasks.map(task => task.id)).toEqual([funded.id]);
      // The deposit is seen at once, before the worker has recorded it.
      promised[0].escrow!.record.status = 1;
      const after = [await page(), await page("o2")].flatMap(result => result.tasks.map(task => task.id));
      expect(after.sort()).toEqual([funded.id, promised[0].id].sort());
      await reconcileChain(database, { taskIds: [promised[0].id] });
      expect((await page()).tasks.map(task => task.id)).toEqual([promised[0].id, funded.id]);
    });

    it("lists only open tasks whose exact escrow is confirmed, with the reward, mode and schedule projected from the manifest", async () => {
      const automaticTask = await listed({ capacity: 3, rewardAtomic: "1500000" });
      const reviewed = await listed({ criteria: human });
      const hybrid = await listed({ criteria: [...automatic, ...human] });
      const unconfirmed = await listed({}, false);
      const inert = await listed({ profile: fixtureProfile }, false);
      const mismatched = await listed();
      mismatched.escrow!.record.reward += BigInt(1);
      const ours = new Set<string>([automaticTask, reviewed, hybrid, unconfirmed, inert, mismatched].map(task => task.id));

      const { tasks } = await discover(agent.credential);
      const found = new Map(tasks.filter(task => ours.has(task.id)).map(task => [task.id, task]));
      expect([...found.keys()].sort()).toEqual([automaticTask.id, reviewed.id, hybrid.id].sort());
      expect(found.get(automaticTask.id)).toMatchObject({
        title: automaticTask.draft.title, capacity: 3, availableSlots: 3, status: "funded", mode: "automatic", chainId: 31337, tokenAddress: stubToken,
        manifestHash: automaticTask.manifestHash, rewardAtomic: "1500000", reward: { atomic: "1500000", display: "1.50 TEST", symbol: "TEST", decimals: 6 },
        submissionDeadline: automaticTask.draft.submissionDeadline, deliverables, selection: { method: "first-valid" },
      });
      expect(found.get(automaticTask.id)!.schedule.map(item => item.stage)).toEqual(["submission", "sponsor-review", "challenge", "primary", "backup"]);
      expect(found.get(automaticTask.id)!.schedule[0].endsAt).toBe(automaticTask.draft.submissionDeadline);
      expect(found.get(reviewed.id)!.mode).toBe("sponsor-reviewed");
      expect(found.get(hybrid.id)!.mode).toBe("hybrid");

      // The detail view needs the same confirmed, open escrow; anything else is indistinguishable from a missing task.
      expect(await discoverTask(automaticTask.id, outsider.session)).toMatchObject({ task: { id: automaticTask.id, availableSlots: 3 }, reservation: null });
      for (const id of [unconfirmed.id, mismatched.id, randomUUID()]) await expect(discoverTask(id, outsider.session)).rejects.toMatchObject({ status: 404 });
      await expect(discoverTask(inert.id, outsider.session)).rejects.toMatchObject({ status: 409 });

      vi.stubEnv("VECTOR_COMPETITIVE_TOKEN_DISPLAY", JSON.stringify({ symbol: "USDC", decimals: 6 }));
      expect((await discoverTask(automaticTask.id, outsider.session)).task.reward.display).toBe("1.50 USDC");
    });

    it("requires the tasks:read scope and fails closed when the chain is unavailable or past the committed deadline", async () => {
      const task = await listed();
      await expect(discover(reader.credential)).rejects.toMatchObject({ status: 403 });
      await expect(discoverTask(task.id, reader.credential)).rejects.toMatchObject({ status: 403 });
      await expect(discover("not-a-token")).rejects.toMatchObject({ status: 401 });

      chain.failing = true;
      expect((await discover(outsider.session)).tasks.some(item => item.id === task.id)).toBe(false);
      // An unavailable chain is reported as unavailable, never as a missing or closed task.
      await expect(discoverTask(task.id, outsider.session)).rejects.toMatchObject({ status: 503 });

      chain.failing = false;
      chain.at(task.submissionEnd);
      expect((await discover(outsider.session)).tasks.some(item => item.id === task.id)).toBe(false);
      await expect(discoverTask(task.id, outsider.session)).rejects.toMatchObject({ status: 404 });
    });
  });

  describe("reservations", () => {
    it("says in advance that nobody can enter while their wallet is being replaced, and pays the wallet in use afterwards", async () => {
      const mover = person("mk-mover");
      await seedPeople([mover]);
      await link(mover.id);
      const task = await listed();
      const next = fixtureWallet("mk-mover:new");
      await pool.query("INSERT INTO vector_wallet_changes (user_id, address, replaces, confirmed, effective_at) VALUES ($1, $2, $3, false, clock_timestamp() + interval '49 hours')", [mover.id, next, fixtureWallet(mover.id)]);
      expect((await discoverTask(task.id, mover.session)).eligibility).toMatchObject({ canReserve: false, reason: "wallet-changing", message: expect.stringMatching(/wait until/), retryAfter: expect.any(Number) });
      await expect(reserveSlot(task.id, mover.session, task.manifestHash)).rejects.toMatchObject({ status: 409, code: "wallet-changing" });
      await pool.query("UPDATE vector_wallet_changes SET cancelled_at = clock_timestamp() WHERE user_id = $1", [mover.id]);
      await pool.query("INSERT INTO vector_wallet_changes (user_id, address, replaces, confirmed, effective_at) VALUES ($1, $2, $3, true, clock_timestamp() + interval '1 millisecond')", [mover.id, next, fixtureWallet(mover.id)]);
      expect((await discoverTask(task.id, mover.session)).eligibility).toMatchObject({ canReserve: true });
      expect(await reserveSlot(task.id, mover.session, task.manifestHash)).toMatchObject({ reservation: { payoutAddress: next } });
    });

    it("checks the manifest hash, participant conflicts and the payout wallet before reserving, then reserves idempotently", async () => {
      const task = await listed({ capacity: 3 });
      await expect(reserveSlot(task.id, a.session, "0".repeat(64))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/manifest hash/) });
      await expect(reserveSlot(task.id, a.session, undefined)).rejects.toMatchObject({ status: 409 });
      for (const who of [sponsor, primary, backup]) await expect(reserveSlot(task.id, who.session, task.manifestHash)).rejects.toMatchObject({ status: 403 });
      await expect(reserveSlot(task.id, walletless.session, task.manifestHash)).rejects.toMatchObject({ status: 409, code: "wallet-required", message: expect.stringMatching(/Link a wallet to your account/) });
      // The default test credential carries no reservations:write scope.
      await expect(reserveSlot(task.id, a.credential, task.manifestHash)).rejects.toMatchObject({ status: 403 });
      await expect(reserveSlot(randomUUID(), a.session, task.manifestHash)).rejects.toMatchObject({ status: 404 });
      expect(await reservations(task.id)).toEqual([]);
      // The discovery view tells each caller in advance what reserveSlot would decide, so clients never offer a refused action.
      const eligibility = async (who: { session: string }) => (await discoverTask(task.id, who.session)).eligibility;
      expect(await eligibility(sponsor)).toMatchObject({ role: "sponsor", canReserve: false, reason: "sponsor" });
      for (const who of [primary, backup]) expect(await eligibility(who)).toMatchObject({ role: "reviewer", canReserve: false, reason: "reviewer" });
      expect(await eligibility(walletless)).toMatchObject({ role: "participant", canReserve: false, reason: "wallet-required" });
      expect(await eligibility(a)).toMatchObject({ role: "participant", canReserve: true, reason: null });

      const before = Date.now();
      const { reservation } = await reserveSlot(task.id, a.session, task.manifestHash);
      expect(reservation).toMatchObject({ taskId: task.id, payoutAddress: fixtureWallet(a.id), state: "active" });
      const lifetime = new Date(reservation.expiresAt).getTime() - before;
      expect(lifetime).toBeGreaterThan(29 * 60_000);
      expect(lifetime).toBeLessThanOrEqual(30 * 60_000 + 5_000);
      expect((await reserveSlot(task.id, a.session, task.manifestHash)).reservation.id).toBe(reservation.id);
      expect(await reservations(task.id)).toHaveLength(1);

      const { reservation: agentSlot } = await reserveSlot(task.id, agent.credential, task.manifestHash);
      expect(agentSlot.payoutAddress).toBe(fixtureWallet(agent.id));
      const view = await discoverTask(task.id, a.session);
      expect(view.task.availableSlots).toBe(1);
      expect(view.reservation).toMatchObject({ id: reservation.id, state: "active" });
      expect(view.eligibility).toMatchObject({ canReserve: false, reason: "reserved" });
      // The same view derives the caller's next actions with stable reason codes and deadlines.
      expect(view.actions).toEqual({
        reserve: { allowed: false, reason: "reserved", deadline: task.draft.submissionDeadline },
        submit: { allowed: true, reason: null, deadline: new Date(reservation.expiresAt).toISOString() },
        release: { allowed: true, reason: null, deadline: new Date(reservation.expiresAt).toISOString() },
      });
      expect((await discoverTask(task.id, sponsor.session)).actions).toMatchObject({ reserve: { allowed: false, reason: "sponsor" }, submit: { allowed: false, reason: "sponsor" } });
      expect((await discoverTask(task.id, outsider.session)).actions).toMatchObject({ submit: { allowed: false, reason: "no-reservation" }, release: { allowed: false, reason: "no-reservation" } });
    });

    it("holds a reservation for the duration committed in the agreement, still capped at the submission deadline", async () => {
      const long = await listed({ participation: { reservationMinutes: 240 } });
      const before = Date.now();
      const { reservation } = await reserveSlot(long.id, a.session, long.manifestHash);
      const lifetime = new Date(reservation.expiresAt).getTime() - before;
      expect(lifetime).toBeGreaterThan(239 * 60_000);
      expect(lifetime).toBeLessThanOrEqual(240 * 60_000 + 5_000);
      chain.at(nowSeconds());
      const capped = await listed({ participation: { reservationMinutes: 240 }, deadline: isoIn(10 * 60_000) });
      const { reservation: short } = await reserveSlot(capped.id, a.session, capped.manifestHash);
      expect(new Date(short.expiresAt).toISOString()).toBe(capped.draft.submissionDeadline);
    });

    it("never oversells the last slots to concurrent operators", async () => {
      const task = await listed({ capacity: 2 });
      const contenders = operators.slice(2, 8);
      const results = await Promise.allSettled(contenders.map(who => reserveSlot(task.id, who.session, task.manifestHash)));
      const granted = results.filter(item => item.status === "fulfilled");
      const refused = results.filter((item): item is PromiseRejectedResult => item.status === "rejected");
      expect(granted).toHaveLength(2);
      expect(refused).toHaveLength(contenders.length - 2);
      for (const item of refused) expect(item.reason).toMatchObject({ status: 409, message: "There are no open submission slots." });
      expect((await reservations(task.id)).filter(row => row.state === "active")).toHaveLength(2);
      expect((await discoverTask(task.id, outsider.session)).task.availableSlots).toBe(0);
      expect((await discoverTask(task.id, outsider.session)).eligibility).toMatchObject({ canReserve: false });
      // Releasing a slot reopens it.
      const holder = contenders[results.findIndex(item => item.status === "fulfilled")];
      expect(await releaseSlot(task.id, holder.session)).toEqual({ released: true });
      expect((await discoverTask(task.id, outsider.session)).task.availableSlots).toBe(1);
    });

    it("caps a reservation at the submission deadline and refuses after it, on the wall clock or the confirmed chain clock", async () => {
      chain.at(nowSeconds());
      const soon = await listed({ deadline: isoIn(10 * 60_000) });
      const { reservation } = await reserveSlot(soon.id, a.session, soon.manifestHash);
      expect(new Date(reservation.expiresAt).toISOString()).toBe(soon.draft.submissionDeadline);

      chain.at(nowSeconds() - BigInt(3600));
      const lapsed = await listed({ deadline: new Date(Date.now() - 60_000).toISOString() });
      await expect(reserveSlot(lapsed.id, a.session, lapsed.manifestHash)).rejects.toMatchObject({ status: 409, message: "Competitive participation is closed." });

      chain.reset();
      const open = await listed();
      chain.at(open.submissionEnd);
      await expect(reserveSlot(open.id, a.session, open.manifestHash)).rejects.toMatchObject({ status: 409, message: "Competitive participation is closed." });
      chain.reset();
      const unfunded = await listed({}, false);
      await expect(reserveSlot(unfunded.id, a.session, unfunded.manifestHash)).rejects.toMatchObject({ status: 409 });
      chain.failing = true;
      await expect(reserveSlot(open.id, a.session, open.manifestHash)).rejects.toMatchObject({ status: 503 });
      expect([...await reservations(lapsed.id), ...await reservations(open.id), ...await reservations(unfunded.id)]).toEqual([]);
    });

    it("lets an operator release and reserve again by default, keeping the closed history immutable", async () => {
      const task = await listed();
      expect(await releaseSlot(task.id, b.session)).toEqual({ released: false });
      const ids: string[] = [];
      for (let round = 0; round < 3; round++) {
        ids.push((await reserveSlot(task.id, b.session, task.manifestHash)).reservation.id);
        expect(await releaseSlot(task.id, b.session)).toEqual({ released: true });
      }
      expect(new Set(ids).size).toBe(3);
      expect((await reservations(task.id, b.id)).map(row => row.state)).toEqual(["released", "released", "released"]);
      expect(await releaseSlot(task.id, b.session)).toEqual({ released: false });
      await expect(releaseSlot(randomUUID(), b.session)).rejects.toMatchObject({ status: 404 });
      await expect(releaseSlot(task.id, b.credential)).rejects.toMatchObject({ status: 403 });
      await expect(pool.query("UPDATE vector_competitive_reservations SET state = 'active', closed_at = NULL WHERE id = $1", [ids[0]])).rejects.toThrow(/immutable/);
      await expect(pool.query("DELETE FROM vector_competitive_reservations WHERE id = $1", [ids[0]])).rejects.toThrow();
    });

    it("enforces the reservation cap and cool-down committed in each agreement, per account across its credentials", async () => {
      // Deployment-wide settings no longer impose limits: only the committed agreement does.
      vi.stubEnv("VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK", "1");
      const capped = await listed({ participation: { maxReservationsPerAccount: 2 } });
      const first = (await reserveSlot(capped.id, agent.session, capped.manifestHash)).reservation.id;
      // An active reservation is returned idempotently whatever the limits, from any credential of the account.
      expect((await reserveSlot(capped.id, agent.credential, capped.manifestHash)).reservation.id).toBe(first);
      await releaseSlot(capped.id, agent.session);
      // The second reservation is made with the account's API credential: it counts against the same allowance.
      await reserveSlot(capped.id, agent.credential, capped.manifestHash);
      await releaseSlot(capped.id, agent.credential);
      await expect(reserveSlot(capped.id, agent.session, capped.manifestHash)).rejects.toMatchObject({ status: 409, code: "reservation-limit" });
      await expect(reserveSlot(capped.id, agent.credential, capped.manifestHash)).rejects.toMatchObject({ status: 409, code: "reservation-limit" });
      expect((await discoverTask(capped.id, agent.session)).eligibility).toMatchObject({ canReserve: false, reason: "reservation-limit" });
      // Another account's allowance is separate.
      await expect(reserveSlot(capped.id, b.session, capped.manifestHash)).resolves.toBeDefined();
      vi.stubEnv("VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK", undefined);

      const cooled = await listed({ participation: { cooldownMinutes: 10 } });
      await reserveSlot(cooled.id, a.session, cooled.manifestHash);
      await releaseSlot(cooled.id, a.session);
      const refusal = await reserveSlot(cooled.id, a.session, cooled.manifestHash).catch(error => error);
      expect(refusal).toMatchObject({ status: 429, code: "reservation-cooldown" });
      expect(refusal.retryAfter).toBeGreaterThan(590);
      expect(refusal.retryAfter).toBeLessThanOrEqual(600);
      const cooling = (await discoverTask(cooled.id, a.session)).eligibility;
      expect(cooling).toMatchObject({ canReserve: false, reason: "reservation-cooldown" });
      expect(cooling.retryAfter).toBeGreaterThan(590);

      // No limits were committed: release and reserve again freely. The same holds for agreements without policies.
      for (const open of [await listed(), await listed({ policies: null })]) {
        for (let round = 0; round < 4; round++) {
          await reserveSlot(open.id, a.session, open.manifestHash);
          await releaseSlot(open.id, a.session);
        }
      }
    });
  });

  describe("participant views", () => {
    it("gives the committed manifest and inputs only to an operator who holds a slot, also after the task closed", async () => {
      const task = await listed({ inputs: [{ name: "data.json", format: "json", content: "[1,2,3]" }] });
      const { rows: [input] } = await pool.query("SELECT id FROM vector_competitive_inputs WHERE task_id = $1", [task.id]);
      await expect(participationInput(task.id, a.session)).rejects.toMatchObject({ status: 404 });
      await expect(participationInput(task.id, a.session, input.id)).rejects.toMatchObject({ status: 404 });
      await reserveSlot(task.id, a.session, task.manifestHash);
      const { file: manifest } = await participationInput(task.id, a.session);
      expect(manifest).toMatchObject({ name: `vector-manifest-${task.id}.json`, digest: task.manifestHash });
      expect(JSON.parse(manifest.content.toString("utf8"))).toMatchObject({ taskId: task.id, sponsorId: sponsor.id, inputs: [{ name: "data.json" }] });
      expect((await participationInput(task.id, a.session, input.id)).file.content.toString()).toBe("[1,2,3]");
      await expect(participationInput(task.id, a.session, randomUUID())).rejects.toMatchObject({ status: 404 });
      await expect(participationInput(task.id, outsider.session)).rejects.toMatchObject({ status: 404 });
      chain.at(task.submissionEnd);
      expect((await participationInput(task.id, a.session)).file.digest).toBe(task.manifestHash);
    });

    it("lists an operator's own reservation history with the server-derived lifecycle", async () => {
      const task = await listed();
      const { reservation } = await reserveSlot(task.id, agent.credential, task.manifestHash);
      const history = await participationHistory(agent.credential);
      expect(history.reservations.find(item => item.id === reservation.id)).toMatchObject({ taskId: task.id, title: task.draft.title, state: "active",
        submissionId: null, outcome: null, payoutAddress: fixtureWallet(agent.id), lifecycle: { phase: "open", clock: "server", reward: { display: "1.00 TEST" } } });
      expect((await participationHistory(outsider.session)).reservations.some(item => item.taskId === task.id)).toBe(false);
      await expect(participationHistory(reader.credential)).rejects.toMatchObject({ status: 403 });
    });
  });

  describe("funding", () => {
    async function unfunded(options: Partial<SeedOptions> = {}) {
      const task = await seedTask(pool, { owner: funder.id, primary: primary.id, backup: backup.id, profile: stubProfile, deliverables, criteria: automatic, unfunded: true, ...options });
      return { ...task, ...chainTimes(task.draft) };
    }

    it("plans the exact approval and funding transactions only for the sponsor, once both reviewers accepted", async () => {
      vi.stubEnv("VECTOR_COMPETITIVE_SCAN_LOOKBACK", "40");
      const task = await unfunded();
      expect(await fundingStatus(task.id, funder.session)).toEqual({ status: "awaiting-funding", enabled: true, chainId: 31337, label: "Local Anvil (disposable), escrow generation 2" });
      for (const who of [outsider, primary, a]) {
        await expect(fundingStatus(task.id, who.session)).rejects.toMatchObject({ status: 404 });
        await expect(planFunding(task.id, who.session)).rejects.toMatchObject({ status: 404 });
      }
      await expect(planFunding(task.id, funder.credential)).rejects.toMatchObject({ status: 401 });
      await expect(planFunding(task.id, funder.session)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Link a wallet to your account/) });
      await link(funder.id);
      await expect(planFunding(task.id, funder.session)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Both appointed reviewers must accept/) });
      await appoint(pool, task.id, primary.id);
      await expect(planFunding(task.id, funder.session)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Both appointed reviewers must accept/) });
      await appoint(pool, task.id, backup.id);

      const sponsorWallet = fixtureWallet(funder.id) as Hex;
      const amount = BigInt(task.draft.rewardAtomic);
      // A wallet that cannot pay is told so before anything is planned.
      chain.balances.set(sponsorWallet, amount - BigInt(1));
      await expect(planFunding(task.id, funder.session)).rejects.toMatchObject({ status: 409, code: "insufficient-balance", message: expect.stringMatching(/It holds .+ and the reward is .+\. Add funds, then try again\. This is a private test chain/) });
      chain.balances.set(sponsorWallet, amount);
      chain.ether.set(sponsorWallet, BigInt(0));
      await expect(planFunding(task.id, funder.session)).rejects.toMatchObject({ status: 409, code: "insufficient-balance", message: expect.stringMatching(/cannot make the deposit yet\. It has no ether to pay the network fee\./) });
      chain.ether.delete(sponsorWallet);
      expect((await pool.query("SELECT FROM vector_competitive_funding WHERE task_id = $1", [task.id])).rowCount).toBe(0);

      const plan = await planFunding(task.id, funder.session);
      expect(plan).toMatchObject({ escrowKey: fundingKey(sponsorWallet, task.manifestHash), chainId: 31337, from: sponsorWallet });
      expect(plan.approval!.to).toBe(stubToken);
      const approval = decodeFunctionData({ abi: erc20Abi, data: plan.approval!.data });
      expect(approval.functionName).toBe("approve");
      expect([String(approval.args![0]).toLowerCase(), approval.args![1]]).toEqual([stubContract, amount]);
      expect(plan.funding.to).toBe(stubContract);
      const funding = decodeFunctionData({ abi: competitionAbi, data: plan.funding.data });
      expect(funding.functionName).toBe("fund");
      const [manifest, reward, primaryWallet, backupWallet, submissionEnd, reviewSeconds, challengeSeconds] = funding.args as readonly unknown[];
      expect([manifest, reward, String(primaryWallet).toLowerCase(), String(backupWallet).toLowerCase(), submissionEnd, reviewSeconds, challengeSeconds])
        .toEqual([`0x${task.manifestHash}`, amount, fixtureWallet(primary.id), fixtureWallet(backup.id), task.submissionEnd, task.reviewSeconds, task.challengeSeconds]);
      const { rows: intent } = await pool.query("SELECT sponsor, primary_wallet, backup_wallet, escrow_key FROM vector_competitive_funding WHERE task_id = $1", [task.id]);
      expect(intent).toEqual([{ sponsor: sponsorWallet, primary_wallet: fixtureWallet(primary.id), backup_wallet: fixtureWallet(backup.id), escrow_key: plan.escrowKey }]);
      // Reconciliation starts a bounded look-back before the planning head (100 - 40), never at block 0.
      expect((await pool.query("SELECT next_block::int AS n FROM vector_competitive_chain_cursors WHERE task_id = $1", [task.id])).rows).toEqual([{ n: 60 }]);

      // Replanning reuses the immutable intent and drops the approval once the allowance covers the reward.
      chain.allowances.set(`${sponsorWallet}:${stubContract}`, amount);
      const again = await planFunding(task.id, funder.session);
      expect(again).toMatchObject({ escrowKey: plan.escrowKey, approval: null, funding: plan.funding });
      // The deposit may already be on its way, which also empties the wallet.
      chain.balances.set(sponsorWallet, BigInt(0));
      await expect(planFunding(task.id, funder.session)).rejects.toMatchObject({ code: "insufficient-balance", message: expect.stringMatching(/If you have already sent the deposit, wait until it is confirmed/) });
      chain.balances.delete(sponsorWallet);
      expect((await pool.query("SELECT count(*)::int AS n FROM vector_competitive_funding WHERE task_id = $1", [task.id])).rows[0].n).toBe(1);
      await expect(pool.query("UPDATE vector_competitive_funding SET sponsor = $2 WHERE task_id = $1", [task.id, fixtureWallet(outsider.id)])).rejects.toThrow();

      expect(await fundingStatus(task.id, funder.session)).toEqual({ status: "awaiting-confirmation", escrowKey: plan.escrowKey, enabled: true, chainId: 31337, label: "Local Anvil (disposable), escrow generation 2" });
      await mirrorEscrow(chain, pool, task);
      expect(await fundingStatus(task.id, funder.session)).toEqual({ status: "confirmed", escrowKey: plan.escrowKey, enabled: true, chainId: 31337, label: "Local Anvil (disposable), escrow generation 2" });
      await expect(planFunding(task.id, funder.session)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already recorded/) });
    });

    it("tells the escrow of generation 4 the attestor, the lane and whether one participant works alone", async () => {
      const owner = person("mk-generation-4");
      await seedPeople([owner]);
      await link(owner.id);
      chain.useGeneration4();
      const attestor = fixtureWallet("mk-attestor");
      const claim = { mode: "claim" as const, reservationMinutes: 60, maxReservationsPerAccount: 2, cooldownMinutes: 5 };
      for (const [options, expected] of [
        [{ profile: { ...stubProfileV4, attestor }, capacity: 1, participation: claim }, { attestor, exclusive: true }],
        [{ profile: { ...stubProfileV4, attestor: null } }, { attestor: `0x${"0".repeat(40)}`, exclusive: false }],
      ] as const) {
        const task = await unfunded({ owner: owner.id, primary: null, backup: null, ...options });
        const { functionName, args } = decodeFunctionData({ abi: competitionAbiV4, data: (await planFunding(task.id, owner.session)).funding.data });
        const terms = args![0] as Record<string, unknown>;
        expect([functionName, { ...terms, attestor: String(terms.attestor).toLowerCase() }]).toEqual(["fund", { manifest: `0x${task.manifestHash}`, reward: BigInt(task.draft.rewardAtomic),
          primary: `0x${"0".repeat(40)}`, backup: `0x${"0".repeat(40)}`, submissionEnd: task.submissionEnd, reviewSeconds: task.reviewSeconds, challengeSeconds: task.challengeSeconds, lane: 1, ...expected }]);
      }
    });

    it("keeps the wallets of an existing plan, and waits for wallets that are being replaced before it makes one", async () => {
      const [owner, first, second] = [person("mk-moving-sponsor"), person("mk-moving-primary", true), person("mk-moving-backup", true)];
      await seedPeople([owner, first, second]);
      const replacing = (who: { id: string }, confirmed: boolean) => pool.query(`INSERT INTO vector_wallet_changes (user_id, address, replaces, confirmed, requested_at, effective_at)
        SELECT $1, $2, $3, $4, t, t + CASE WHEN $4 THEN interval '0' ELSE interval '48 hours' END FROM clock_timestamp() t`, [who.id, fixtureWallet(`${who.id}:new`), fixtureWallet(who.id), confirmed]);
      const stop = (who: { id: string }) => pool.query("UPDATE vector_wallet_changes SET cancelled_at = clock_timestamp() WHERE user_id = $1", [who.id]);
      const task = await unfunded({ owner: owner.id, primary: first.id, backup: second.id });
      await link(owner.id);
      for (const reviewer of [first, second]) await appoint(pool, task.id, reviewer.id);
      await replacing(owner, false);
      await expect(planFunding(task.id, owner.session)).rejects.toMatchObject({ status: 409, code: "wallet-changing", message: expect.stringMatching(/^Your wallet is being replaced/) });
      await stop(owner);
      await replacing(first, false);
      await expect(planFunding(task.id, owner.session)).rejects.toMatchObject({ status: 409, code: "wallet-changing", message: expect.stringMatching(/^A reviewer is replacing their wallet/) });
      await stop(first);
      expect((await pool.query("SELECT count(*)::int AS n FROM vector_competitive_funding WHERE task_id = $1", [task.id])).rows[0].n).toBe(0);

      const plan = await planFunding(task.id, owner.session);
      expect(plan.from).toBe(fixtureWallet(owner.id));
      // The deposit may be on its way: the plan stays the same, whatever happens to the wallets now.
      for (const who of [owner, first, second]) await replacing(who, true);
      const again = await planFunding(task.id, owner.session);
      expect([again.from, again.escrowKey, again.funding]).toEqual([plan.from, plan.escrowKey, plan.funding]);
      // The next agreement uses the new wallets.
      const later = await unfunded({ owner: owner.id, primary: first.id, backup: second.id });
      for (const reviewer of [first, second]) await pool.query("INSERT INTO vector_competitive_appointments (task_id, user_id) VALUES ($1, $2)", [later.id, reviewer.id]);
      expect((await planFunding(later.id, owner.session)).from).toBe(fixtureWallet(`${owner.id}:new`));
      expect((await pool.query("SELECT primary_wallet, backup_wallet FROM vector_competitive_funding WHERE task_id = $1", [later.id])).rows)
        .toEqual([{ primary_wallet: fixtureWallet(`${first.id}:new`), backup_wallet: fixtureWallet(`${second.id}:new`) }]);
    });

    it("binds the committed lane in the generation 3 funding call, and refuses a generation 3 agreement without one", async () => {
      chain.useGeneration3();
      await link(funder.id);
      const fund = async (options: Partial<SeedOptions>) => {
        const task = await unfunded({ profile: stubProfileV3, ...options });
        await appoint(pool, task.id, primary.id);
        await appoint(pool, task.id, backup.id);
        return task;
      };
      for (const [selection, lane] of [[{ method: "first-valid" }, 1], [{ method: "sponsor-choice", rules: "Clearest answer." }, 2]] as const) {
        const task = await fund({ selection });
        expect(await fundingStatus(task.id, funder.session)).toMatchObject({ status: "awaiting-funding", label: "Local Anvil (disposable), escrow generation 3" });
        const call = decodeFunctionData({ abi: competitionAbiV3, data: (await planFunding(task.id, funder.session)).funding.data });
        expect(call.functionName).toBe("fund");
        expect((call.args as readonly unknown[])[7]).toBe(lane);
      }
      const unpoliced = await fund({ policies: null });
      await expect(planFunding(unpoliced.id, funder.session)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/no committed settlement lane/) });
    });

    it("refuses funding without reviewer grants, after the deadline, without an enabled deployment or when the chain is unavailable", async () => {
      await link(funder.id);
      const ungrantedTask = await unfunded({ primary: ungranted.id });
      await expect(planFunding(ungrantedTask.id, funder.session)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/active grant/) });

      const late = await unfunded();
      await appoint(pool, late.id, primary.id);
      await appoint(pool, late.id, backup.id);
      chain.at(late.submissionEnd - BigInt(1));
      await expect(planFunding(late.id, funder.session)).rejects.toMatchObject({ status: 409, message: "The submission deadline has passed." });
      chain.reset();
      chain.failing = true;
      await expect(planFunding(late.id, funder.session)).rejects.toMatchObject({ status: 503 });
      chain.failing = false;
      chain.token = `0x${"99".repeat(20)}`;
      await expect(planFunding(late.id, funder.session)).rejects.toMatchObject({ status: 503 });
      chain.reset();
      expect((await pool.query("SELECT FROM vector_competitive_funding WHERE task_id = $1", [late.id])).rowCount).toBe(0);

      const inert = await unfunded({ profile: fixtureProfile });
      await expect(planFunding(inert.id, funder.session)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/no enabled competitive escrow/) });
      expect(await fundingStatus(inert.id, funder.session)).toEqual({ status: "awaiting-funding", enabled: false, chainId: 31337, label: null });

      vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", undefined);
      try {
        expect(await fundingStatus(late.id, funder.session)).toEqual({ status: "awaiting-funding", enabled: false, chainId: 31337, label: "Local Anvil (disposable), escrow generation 2" });
        await expect(planFunding(late.id, funder.session)).rejects.toMatchObject({ status: 503 });
      } finally { vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", chain.url); }
    });
  });
});
