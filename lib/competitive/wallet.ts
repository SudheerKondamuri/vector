import { randomUUID } from "node:crypto";
import { verifyMessage, type Address, type Hex } from "viem";
import type { Pool, PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { transaction } from "./service.ts";

export function walletAddress(value: unknown): Address {
  if (typeof value !== "string" || !/^0x[0-9a-f]{40}$/i.test(value) || /^0x0{40}$/i.test(value)) {
    throw new PilotError(400, "Provide a valid EVM wallet address.");
  }
  return value.toLowerCase() as Address;
}

export async function linkedWallet(client: Pool | PoolClient, userId: string): Promise<Address | null> {
  const { rows: [wallet] } = await client.query<{ address: Address }>("SELECT address FROM vector_competitive_wallets WHERE user_id = $1", [userId]);
  return wallet?.address ?? null;
}

export function walletStatus(token: string) {
  return transaction(token, async (client, actor) => ({ address: await linkedWallet(client, actor.id) }));
}

export function walletChallenge(token: string, address: Address, origin: string) {
  return transaction(token, async (client, actor) => {
    if (await linkedWallet(client, actor.id)) throw new PilotError(409, "A competitive wallet is already linked to this account.");
    const expires = new Date(Date.now() + 300_000);
    const message = `${origin} requests verification of your Vector competitive wallet.\nThis signature only proves wallet ownership.\n\nAccount: ${actor.id}\nWallet: ${address}\nNonce: ${randomUUID()}\nExpires: ${expires.toISOString()}`;
    await client.query(`INSERT INTO vector_competitive_wallet_challenges (user_id, address, message, expires_at) VALUES ($1, $2, $3, $4)
      ON CONFLICT (user_id) DO UPDATE SET address = $2, message = $3, expires_at = $4`, [actor.id, address, message, expires]);
    return { message, expiresAt: expires.toISOString() };
  });
}

export function linkWallet(token: string, signature: unknown) {
  if (typeof signature !== "string" || !/^0x[0-9a-f]{130}$/i.test(signature)) throw new PilotError(400, "Provide a wallet signature.");
  return transaction(token, async (client, actor) => {
    const { rows: [challenge] } = await client.query<{ address: Address; message: string }>(
      "SELECT address, message FROM vector_competitive_wallet_challenges WHERE user_id = $1 AND expires_at > clock_timestamp() FOR UPDATE", [actor.id],
    );
    if (!challenge) throw new PilotError(409, "Request a fresh wallet challenge.");
    const valid = await verifyMessage({ ...challenge, signature: signature as Hex }).catch(() => false);
    if (!valid) throw new PilotError(403, "The signature does not match the challenged wallet.");
    const result = await client.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [actor.id, challenge.address]);
    if (!result.rowCount) throw new PilotError(409, "The wallet or the account already has a competitive association.");
    await client.query("DELETE FROM vector_competitive_wallet_challenges WHERE user_id = $1", [actor.id]);
    return { address: challenge.address };
  });
}
