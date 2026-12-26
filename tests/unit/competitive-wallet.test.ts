/**
 * Linking a wallet and replacing it, on PostgreSQL, signed by viem local accounts.
 */
import { randomUUID, scryptSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { cancelWalletChange, linkedWallet, linkWallet, replaceWallet, requireWallet, walletAddress, walletChallenge, walletStatus } from "../../lib/competitive/wallet";
import { forgotPassword, login, openOutboxPayload, resetPassword } from "../../lib/pilot-server/auth";
import { poolFor } from "../../lib/platform/database";
import { sendNextEmail } from "../../lib/production/email";
import { disposableSchema, person, seedPeople, seedTask, testDatabaseUrl, type Person } from "../support/pg-fixture";

const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string; text: string }[] }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: async (message: { to: string; subject: string; text: string }) => { mail.sent.push(message); } }) } }));

const origin = "http://127.0.0.1:3000";
const attempt = <T>(run: () => Promise<T>) => Promise.resolve().then(run);

describe.skipIf(!testDatabaseUrl)("competitive wallet linking on PostgreSQL", () => {
  let pool: pg.Pool;
  let database: string;
  const [alice, bob, carol, dave] = ["wl-alice-account", "wl-bob-account", "wl-carol-account", "wl-dave-account"].map(id => person(id));

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "wallet"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    await seedPeople([alice, bob, carol, dave]);
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); if (database) await poolFor(database).end(); });

  it("normalizes addresses and rejects malformed or zero addresses and signatures", () => {
    const account = privateKeyToAccount(generatePrivateKey());
    expect(walletAddress(account.address)).toBe(account.address.toLowerCase());
    for (const value of [`0x${"0".repeat(40)}`, "0x1234", account.address.slice(2), 42, null]) expect(() => walletAddress(value)).toThrow(expect.objectContaining({ status: 400 }));
    for (const value of ["0x1234", 7, `0x${"g".repeat(130)}`]) expect(() => linkWallet(alice.session, value)).toThrow(expect.objectContaining({ status: 400 }));
  });

  it("links a wallet only with a signature over the current, unexpired challenge, exactly once", async () => {
    const owner = privateKeyToAccount(generatePrivateKey());
    const impostor = privateKeyToAccount(generatePrivateKey());
    const address = walletAddress(owner.address);
    expect(await walletStatus(alice.session)).toMatchObject({ address: null });
    await expect(linkWallet(alice.session, await owner.signMessage({ message: "anything" }))).rejects.toMatchObject({ status: 409, message: "Request a fresh wallet challenge." });

    const before = Date.now();
    const challenge = await walletChallenge(alice.session, address, origin);
    expect(challenge.message).toContain(`${origin} requests verification of your Vector competitive wallet.`);
    expect(challenge.message).toContain(`Account: ${alice.id}\nWallet: ${address}\nNonce: `);
    expect(challenge.message).toContain(`Expires: ${challenge.expiresAt}`);
    const lifetime = Date.parse(challenge.expiresAt) - before;
    expect(lifetime).toBeGreaterThan(290_000);
    expect(lifetime).toBeLessThanOrEqual(301_000);

    // A different key, or the right key over a different message, does not prove ownership; the challenge survives.
    await expect(linkWallet(alice.session, await impostor.signMessage({ message: challenge.message }))).rejects.toMatchObject({ status: 403 });
    await expect(linkWallet(alice.session, await owner.signMessage({ message: `${challenge.message}\n` }))).rejects.toMatchObject({ status: 403 });
    // Another account cannot use Alice's challenge.
    await expect(linkWallet(bob.session, await owner.signMessage({ message: challenge.message }))).rejects.toMatchObject({ status: 409 });

    const signature = await owner.signMessage({ message: challenge.message });
    expect(await linkWallet(alice.session, signature)).toEqual({ address });
    expect(await walletStatus(alice.session)).toEqual({ address, agreements: 0, change: null, former: [], network: null });
    // The challenge is consumed: the same signature cannot be replayed. The next challenge is for a replacement, and does not link.
    await expect(linkWallet(alice.session, signature)).rejects.toMatchObject({ status: 409, message: "Request a fresh wallet challenge." });
    await expect(walletChallenge(alice.session, address, origin)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already linked/) });
    const next = await walletChallenge(alice.session, walletAddress(impostor.address), origin);
    expect(next.replaces).toBe(address);
    await expect(linkWallet(alice.session, await impostor.signMessage({ message: next.message }))).rejects.toMatchObject({ status: 409, message: "Request a fresh wallet challenge." });

    // The association is immutable, even to direct writes.
    await expect(pool.query("UPDATE vector_competitive_wallets SET address = $2 WHERE user_id = $1", [alice.id, walletAddress(impostor.address)])).rejects.toThrow();
    await expect(pool.query("DELETE FROM vector_competitive_wallets WHERE user_id = $1", [alice.id])).rejects.toThrow();

    // One wallet cannot serve two accounts.
    const second = await walletChallenge(bob.session, address, origin);
    await expect(linkWallet(bob.session, await owner.signMessage({ message: second.message }))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/belongs to another account/) });
    expect(await walletStatus(bob.session)).toMatchObject({ address: null });
  });

  it("replaces an outstanding challenge and refuses an expired one", async () => {
    const owner = privateKeyToAccount(generatePrivateKey());
    const first = await walletChallenge(carol.session, walletAddress(owner.address), origin);
    const replaced = await walletChallenge(carol.session, walletAddress(owner.address), origin);
    expect(replaced.message).not.toBe(first.message);
    await expect(linkWallet(carol.session, await owner.signMessage({ message: first.message }))).rejects.toMatchObject({ status: 403 });

    const other = privateKeyToAccount(generatePrivateKey());
    const challenge = await walletChallenge(dave.session, walletAddress(other.address), origin);
    await pool.query("UPDATE vector_competitive_wallet_challenges SET expires_at = clock_timestamp() - interval '1 second' WHERE user_id = $1", [dave.id]);
    await expect(linkWallet(dave.session, await other.signMessage({ message: challenge.message }))).rejects.toMatchObject({ status: 409, message: "Request a fresh wallet challenge." });
    expect(await walletStatus(dave.session)).toMatchObject({ address: null });
  });

  it("keeps the wallet that an account got while the challenge was open", async () => {
    const erin = person("wl-erin-account"), [first, second] = [privateKeyToAccount(generatePrivateKey()), privateKeyToAccount(generatePrivateKey())];
    await seedPeople([erin]);
    const { message } = await walletChallenge(erin.session, walletAddress(second.address), origin);
    await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2)", [erin.id, first.address.toLowerCase()]);
    await expect(linkWallet(erin.session, await second.signMessage({ message }))).rejects.toMatchObject({ status: 409, message: "Your account has a wallet already." });
    expect((await pool.query("SELECT address FROM vector_competitive_wallets WHERE user_id = $1", [erin.id])).rows).toEqual([{ address: first.address.toLowerCase() }]);
  });

  it("requires a signed-in human session", async () => {
    const owner = privateKeyToAccount(generatePrivateKey());
    await expect(walletStatus(alice.credential)).rejects.toMatchObject({ status: 401 });
    await expect(walletChallenge(carol.credential, walletAddress(owner.address), origin)).rejects.toMatchObject({ status: 401 });
    await expect(attempt(() => linkWallet(carol.credential, `0x${"1".repeat(130)}`))).rejects.toMatchObject({ status: 401 });
    await expect(walletStatus("not-a-session")).rejects.toMatchObject({ status: 401 });
  });

  describe("replacing it", () => {
    const password = "a long password for the test";
    const people: Person[] = [];
    const key = () => privateKeyToAccount(generatePrivateKey());
    const at = (account: PrivateKeyAccount) => walletAddress(account.address);

    /** An account with a wallet and a password that the test knows. */
    async function owner() {
      const who = person(`wl-owner-${people.length}`);
      people.push(who);
      await seedPeople([who]);
      const salt = "5a".repeat(16);
      await pool.query("UPDATE vector_accounts SET password_hash = $2 WHERE id = $1", [who.id, `scrypt$16384$8$1$${salt}$${scryptSync(password, Buffer.from(salt, "hex"), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex")}`]);
      const wallet = key();
      const { message } = await walletChallenge(who.session, at(wallet), origin);
      await linkWallet(who.session, await wallet.signMessage({ message }));
      return { ...who, wallet };
    }
    async function replace(who: Person, next: PrivateKeyAccount, proof: { current?: PrivateKeyAccount; password?: string }) {
      const { message } = await walletChallenge(who.session, at(next), origin);
      return replaceWallet(who.session, { signature: await next.signMessage({ message }),
        ...(proof.current ? { currentSignature: await proof.current.signMessage({ message }) } : { password: proof.password }) }, "127.0.0.1");
    }
    /** A change as it looks when it was asked for `hours` ago. */
    const earlier = (who: Person, next: PrivateKeyAccount, replaces: string, hours: number, confirmed = false) => pool.query(`INSERT INTO vector_wallet_changes
      (user_id, address, replaces, confirmed, requested_at, effective_at) SELECT $1, $2, $3, $4, t, t + CASE WHEN $4 THEN interval '0' ELSE interval '48 hours' END
      FROM (SELECT clock_timestamp() - make_interval(hours => $5) AS t) then_at`, [who.id, at(next), replaces, confirmed, hours]);
    const reserve = (who: Person, taskId: string, address: string) => pool.query(`INSERT INTO vector_competitive_reservations (id, task_id, operator_id, payout_address, expires_at)
      VALUES ($1, $2, $3, $4, clock_timestamp() + interval '1 hour')`, [randomUUID(), taskId, who.id, address]);
    const task = () => seedTask(pool, { deliverables: [{ name: "a.txt", format: "text" }], criteria: [{ id: "c", method: "text-exact@1", deliverable: "a.txt", config: { expected: "ok" } }] });

    it("counts at once when both wallets sign, and only for later agreements", async () => {
      const who = await owner();
      const before = await task();
      await reserve(who, before.id, at(who.wallet));
      const next = key();
      const challenge = await walletChallenge(who.session, at(next), origin);
      expect(challenge.message).toContain(`Account: ${who.id}\nWallet now: ${at(who.wallet)}\nNew wallet: ${at(next)}\nNonce: `);
      expect(challenge.message).toContain("This signature moves no funds.");
      const [signature, currentSignature] = await Promise.all([next, who.wallet].map(account => account.signMessage({ message: challenge.message })));
      // Neither signature stands in for the other.
      await expect(replaceWallet(who.session, { signature: currentSignature, currentSignature }, null)).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/new wallet did not sign/) });
      await expect(replaceWallet(who.session, { signature, currentSignature: signature }, null)).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/wallet in use did not sign/) });
      expect(await linkedWallet(pool, who.id)).toBe(at(who.wallet));

      expect(await replaceWallet(who.session, { signature, currentSignature }, null)).toMatchObject({ address: at(next), waits: false });
      expect(await requireWallet(pool, who.id)).toBe(at(next));
      expect(await walletStatus(who.session)).toMatchObject({ address: at(next), agreements: 0, change: null, former: [{ address: at(who.wallet), agreements: 1 }] });
      // The earlier reservation still pays the earlier wallet. A new one cannot.
      expect((await pool.query("SELECT payout_address FROM vector_competitive_reservations WHERE operator_id = $1", [who.id])).rows).toEqual([{ payout_address: at(who.wallet) }]);
      const after = await task();
      await expect(reserve(who, after.id, at(who.wallet))).rejects.toMatchObject({ code: "23514" });
      await reserve(who, after.id, at(next));
      expect(await walletStatus(who.session)).toMatchObject({ agreements: 1, former: [{ agreements: 1 }] });
      // Every change sends an email, so they cannot follow each other quickly.
      await expect(replace(who, key(), { current: next })).rejects.toMatchObject({ status: 429, retryAfter: 60 });
    });

    it("needs the password and 48 hours without the old wallet, and pauses new agreements until then", async () => {
      const who = await owner();
      const next = key();
      const { message } = await walletChallenge(who.session, at(next), origin);
      const signature = await next.signMessage({ message });
      await expect(replaceWallet(who.session, { signature }, null)).rejects.toMatchObject({ status: 400, fields: { password: expect.any(String) } });
      await expect(replaceWallet(who.session, { signature, password: "not the password" }, null)).rejects.toMatchObject({ status: 403, fields: { password: expect.any(String) } });
      expect(await walletStatus(who.session)).toMatchObject({ address: at(who.wallet), change: null });

      const change = await replaceWallet(who.session, { signature, password }, null);
      expect(change).toMatchObject({ address: at(next), waits: true });
      const wait = Date.parse(change.effectiveAt) - Date.now();
      expect(wait).toBeGreaterThan(48 * 3_600_000 - 60_000);
      expect(wait).toBeLessThanOrEqual(48 * 3_600_000);
      expect(await walletStatus(who.session)).toMatchObject({ address: at(who.wallet), change: { address: at(next), effectiveAt: change.effectiveAt }, former: [] });

      // Neither wallet can be used for something new, in the code and in the database.
      expect(await linkedWallet(pool, who.id)).toBeNull();
      await expect(requireWallet(pool, who.id)).rejects.toMatchObject({ status: 409, code: "wallet-changing", retryAfter: expect.any(Number), message: expect.stringMatching(/\d{4}-\d\d-\d\d \d\d:\d\d UTC/) });
      const open = await task();
      for (const address of [at(who.wallet), at(next)]) await expect(reserve(who, open.id, address)).rejects.toMatchObject({ code: "23514" });
      // One change at a time.
      await expect(walletChallenge(who.session, at(key()), origin)).rejects.toMatchObject({ status: 409, code: "wallet-changing" });

      expect(await cancelWalletChange(who.session)).toEqual({ cancelled: true });
      await expect(cancelWalletChange(who.session)).rejects.toMatchObject({ status: 409 });
      expect(await requireWallet(pool, who.id)).toBe(at(who.wallet));
      await reserve(who, open.id, at(who.wallet));
    });

    it("counts once the wait is over, and cannot be cancelled then", async () => {
      const who = await owner();
      const next = key();
      await earlier(who, next, at(who.wallet), 49);
      expect(await requireWallet(pool, who.id)).toBe(at(next));
      await expect(cancelWalletChange(who.session)).rejects.toMatchObject({ status: 409, message: "No wallet change is waiting." });
      await expect(pool.query("UPDATE vector_wallet_changes SET cancelled_at = requested_at WHERE user_id = $1", [who.id])).rejects.toMatchObject({ code: "23514" });
      // Back to the first wallet, which still belongs to this account.
      expect(await replace(who, who.wallet, { current: next })).toMatchObject({ address: at(who.wallet), waits: false });
      expect(await walletStatus(who.session)).toMatchObject({ address: at(who.wallet), former: [{ address: at(next) }] });
    });

    it("stops a waiting change when the password is reset, and not when its owner signs in", async () => {
      const who = await owner();
      await replace(who, key(), { password });
      expect(await linkedWallet(pool, who.id)).toBeNull();
      // Signing in usually renews a hash as old as this one.
      expect((await login({ email: `${who.id}@example.test`, password })).user.id).toBe(who.id);
      expect(await linkedWallet(pool, who.id)).toBeNull();
      await forgotPassword({ email: `${who.id}@example.test` });
      const { rows: [email] } = await pool.query("SELECT payload FROM vector_outbox WHERE recipient = $1 AND type = 'password-reset'", [`${who.id}@example.test`]);
      await resetPassword({ token: new URL(openOutboxPayload(email.payload).url).searchParams.get("reset"), password: "another long password" });
      expect(await linkedWallet(pool, who.id)).toBe(at(who.wallet));
    });

    it("stops a change that is made while the password is being reset", async () => {
      const who = await owner();
      const { message } = await walletChallenge(who.session, at(key()), origin);
      expect(message).toContain(who.id);
      const reset = await pool.connect();
      const newPassword = () => reset.query("UPDATE vector_accounts SET password_hash = replace(password_hash, '5a5a', 'a5a5') WHERE id = $1", [who.id]);
      try {
        // As the store does it: the reset reads everything first, and the change is made after that.
        await reset.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
        await reset.query("SELECT FROM vector_accounts");
        await replace(who, key(), { password });
        await expect(newPassword()).rejects.toMatchObject({ code: "40001" });
        await reset.query("ROLLBACK");
        // The store then starts over, and this time it sees the change.
        await reset.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
        await newPassword();
        await reset.query("COMMIT");
      } finally { reset.release(); }
      expect(await linkedWallet(pool, who.id)).toBe(at(who.wallet));
    });

    it("never lets another account have an address, not even a former one", async () => {
      const [who, other] = [await owner(), await owner()];
      const next = key();
      await replace(who, next, { current: who.wallet });
      for (const taken of [who.wallet, next]) await expect(replace(other, taken, { current: other.wallet })).rejects.toMatchObject({ status: 409, message: "This wallet belongs to another account." });
      const newcomer = person("wl-newcomer");
      await seedPeople([newcomer]);
      const { message } = await walletChallenge(newcomer.session, at(who.wallet), origin);
      await expect(linkWallet(newcomer.session, await who.wallet.signMessage({ message }))).rejects.toMatchObject({ status: 409, message: "This wallet belongs to another account." });
      // The database refuses it as well.
      await expect(pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2)", [newcomer.id, at(next)])).rejects.toMatchObject({ code: "23503" });
      await expect(earlier(other, who.wallet, at(other.wallet), 0, true)).rejects.toMatchObject({ code: "23503" });
    });

    it("makes one change of two requests at the same moment", async () => {
      const who = await owner();
      const next = key();
      const { message } = await walletChallenge(who.session, at(next), origin);
      const [signature, currentSignature] = await Promise.all([next, who.wallet].map(account => account.signMessage({ message })));
      const results = await Promise.allSettled([1, 2, 3].map(() => replaceWallet(who.session, { signature, currentSignature }, null)));
      expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected", "rejected"]);
      expect((await pool.query("SELECT count(*)::int AS n FROM vector_wallet_changes WHERE user_id = $1", [who.id])).rows[0].n).toBe(1);
    });

    it("keeps its records as they were written", async () => {
      const who = await owner();
      const next = key();
      const direct = (values: string, address = at(next), replaces = at(who.wallet)) => pool.query(`INSERT INTO vector_wallet_changes (user_id, address, replaces, confirmed, effective_at) VALUES ($1, $2, $3, ${values})`, [who.id, address, replaces]);
      // Without the old wallet's signature there is no shorter wait.
      await expect(direct("false, clock_timestamp() + interval '1 hour'")).rejects.toMatchObject({ code: "23514" });
      // It replaces the wallet in use, and no other.
      await expect(direct("true, clock_timestamp() + interval '1 second'", at(key()), at(next))).rejects.toMatchObject({ code: "23514" });
      await replace(who, next, { password });
      await expect(direct("false, clock_timestamp() + interval '49 hours'", at(key()))).rejects.toMatchObject({ code: "23514" });
      for (const change of [`address = '${at(who.wallet)}'`, "effective_at = clock_timestamp()", "confirmed = true", "requested_at = requested_at - interval '48 hours'"]) {
        await expect(pool.query(`UPDATE vector_wallet_changes SET ${change} WHERE user_id = $1`, [who.id]), change).rejects.toMatchObject({ code: "23514" });
      }
      for (const table of ["vector_wallet_changes", "vector_wallet_addresses"]) await expect(pool.query(`DELETE FROM ${table} WHERE user_id = $1`, [who.id]), table).rejects.toThrow();
      await cancelWalletChange(who.session);
      await expect(pool.query("UPDATE vector_wallet_changes SET cancelled_at = NULL WHERE user_id = $1", [who.id])).rejects.toMatchObject({ code: "23514" });
    });

    it("tells the owner by email about both kinds of change", async () => {
      vi.stubEnv("EMAIL_PROVIDER", "smtp");
      vi.stubEnv("EMAIL_FROM", "vector@example.test");
      for (const name of ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD"]) vi.stubEnv(name, "test");
      vi.stubEnv("VECTOR_APP_ORIGIN", origin);
      const drain = async () => { mail.sent.length = 0; while (await sendNextEmail(pool)) { /* everything that waits */ } return mail.sent.splice(0); };
      await drain();
      const [who, signer] = [await owner(), await owner()];
      const next = key();
      await replace(who, next, { password });
      const [notice, ...rest] = await drain();
      expect(rest).toEqual([]);
      expect(notice).toMatchObject({ to: `${who.id}@example.test`, subject: "Your Vector wallet is being replaced" });
      for (const part of [at(next), at(who.wallet), "Forgot password", "stops the change", `${origin}/workspace?view=profile`]) expect(notice.text).toContain(part);
      expect(await drain()).toEqual([]);

      await replace(signer, key(), { current: signer.wallet });
      expect(await drain()).toEqual([expect.objectContaining({ to: `${signer.id}@example.test`, subject: "Your Vector wallet was replaced", text: expect.stringContaining("both wallets signed") })]);
      // A change that was refused sends nothing.
      await expect(replace(signer, key(), { password })).rejects.toMatchObject({ status: 429 });
      expect(await drain()).toEqual([]);
    });
  });
});
