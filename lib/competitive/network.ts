/** The settlement chain as people see it: what their browser wallet needs to reach it, and where test funds come from. */
import { PilotError } from "../platform/errors.ts";
import { tokenDisplay } from "./status.ts";
import { settlementProfile } from "./validation.ts";

type Env = Record<string, string | undefined>;
const PUBLIC = { 84532: { name: "Base Sepolia", rpcUrl: "https://sepolia.base.org", explorer: "https://sepolia.basescan.org" } } as const;
const onThisMachine = (url: URL) => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);

export const testFunds = (chainId: number) => chainId === 31337
  ? "This is a private test chain: whoever runs this deployment hands out its test funds."
  : "Test funds for Base Sepolia are free from faucets.";

/** Where browser wallets reach the chain. Vector's own RPC address is given out only on this machine: elsewhere it may carry a provider's key. */
export function publicRpc(chainId: number, env: Env = process.env): string | null {
  const configured = env.VECTOR_PUBLIC_RPC_URL?.trim();
  if (configured) {
    const url = URL.canParse(configured) ? new URL(configured) : null;
    if (!url || url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" && onThisMachine(url)))) {
      throw new PilotError(503, "must be an https address without a password, or an address on this machine.");
    }
    return url.href;
  }
  if (chainId === 84532) return PUBLIC[84532].rpcUrl;
  const own = env.VECTOR_COMPETITIVE_RPC_URL ?? "";
  return URL.canParse(own) && onThisMachine(new URL(own)) ? own : null;
}

/** Null if this deployment has no settlement chain. */
export function walletNetwork(env: Env = process.env) {
  const profile = settlementProfile(env.VECTOR_COMPETITIVE_SETTLEMENT_PROFILE);
  if (!profile) return null;
  const { chainId, tokenAddress: address } = profile;
  const { symbol, decimals } = tokenDisplay(env.VECTOR_COMPETITIVE_TOKEN_DISPLAY);
  return { chainId, name: chainId === 84532 ? PUBLIC[84532].name : "Vector test chain", rpcUrl: publicRpc(chainId, env), explorer: chainId === 84532 ? PUBLIC[84532].explorer : null,
    token: { address, symbol, decimals }, funds: testFunds(chainId) };
}
