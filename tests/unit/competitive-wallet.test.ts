/**
 * Competitive wallet linking (challenge, signature, immutable association) on PostgreSQL, signed by viem local accounts.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { linkWallet, walletAddress, walletChallenge, walletStatus } from "../../lib/competitive/wallet";
import { poolFor } from "../../lib/platform/database";
import { disposableSchema, person, seedPeople, testDatabaseUrl } from "../support/pg-fixture";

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
    expect(await walletStatus(alice.session)).toEqual({ address: null });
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
    expect(await walletStatus(alice.session)).toEqual({ address });
    // The challenge is consumed: the same signature cannot be replayed, and a linked account cannot start another.
    await expect(linkWallet(alice.session, signature)).rejects.toMatchObject({ status: 409, message: "Request a fresh wallet challenge." });
    await expect(walletChallenge(alice.session, walletAddress(impostor.address), origin)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already linked/) });

    // The association is immutable, even to direct writes.
    await expect(pool.query("UPDATE vector_competitive_wallets SET address = $2 WHERE user_id = $1", [alice.id, walletAddress(impostor.address)])).rejects.toThrow();
    await expect(pool.query("DELETE FROM vector_competitive_wallets WHERE user_id = $1", [alice.id])).rejects.toThrow();

    // One wallet cannot serve two accounts.
    const second = await walletChallenge(bob.session, address, origin);
    await expect(linkWallet(bob.session, await owner.signMessage({ message: second.message }))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already has a competitive association/) });
    expect(await walletStatus(bob.session)).toEqual({ address: null });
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
    expect(await walletStatus(dave.session)).toEqual({ address: null });
  });

  it("requires a signed-in human session", async () => {
    const owner = privateKeyToAccount(generatePrivateKey());
    await expect(walletStatus(alice.credential)).rejects.toMatchObject({ status: 401 });
    await expect(walletChallenge(carol.credential, walletAddress(owner.address), origin)).rejects.toMatchObject({ status: 401 });
    await expect(attempt(() => linkWallet(carol.credential, `0x${"1".repeat(130)}`))).rejects.toMatchObject({ status: 401 });
    await expect(walletStatus("not-a-session")).rejects.toMatchObject({ status: 401 });
  });
});
