import type { VectorConfig, VectorTransactionPlan } from "@/lib/vector/types";
import { request } from "./ui";

interface WalletProvider { request(args: { method: string; params?: unknown[] }): Promise<unknown> }
function walletErrorCode(cause: unknown): number | undefined {
  if (cause && typeof cause === "object" && "code" in cause) return Number(cause.code);
}
async function providerRequest(provider: WalletProvider, method: string, params?: unknown[]): Promise<unknown> {
  try { return await provider.request({ method, ...(params ? { params } : {}) }); }
  catch (cause) {
    if (walletErrorCode(cause) === 4001) throw new Error("The wallet request was cancelled. You can try again when you are ready.");
    if (walletErrorCode(cause) === -32002) throw new Error("A wallet request is already open. Finish or dismiss it in your wallet before trying again.");
    throw cause;
  }
}
export function wallet(): WalletProvider {
  const provider = (window as unknown as { ethereum?: WalletProvider }).ethereum;
  if (!provider) throw new Error("Open this workspace in a browser with an Ethereum wallet extension to sign and send transactions.");
  return provider;
}
export async function walletAccount(): Promise<string> {
  const accounts = await providerRequest(wallet(), "eth_requestAccounts") as string[];
  if (!accounts?.[0]) throw new Error("The wallet did not share an account.");
  return accounts[0];
}
export async function ensureWalletNetwork(config: Pick<VectorConfig, "chainId" | "chainName" | "rpcUrl" | "explorerUrl">): Promise<void> {
  const provider = wallet();
  const chainId = `0x${config.chainId.toString(16)}`;
  if (Number.parseInt(String(await providerRequest(provider, "eth_chainId")), 16) === config.chainId) return;
  try { await providerRequest(provider, "wallet_switchEthereumChain", [{ chainId }]); }
  catch (cause) {
    if (walletErrorCode(cause) !== 4902) throw cause;
    const rpc = new URL(config.rpcUrl);
    if (rpc.username || rpc.password || !["http:", "https:"].includes(rpc.protocol)) throw new Error("The operator must configure a public wallet RPC for this network.");
    await providerRequest(provider, "wallet_addEthereumChain", [{
      chainId, chainName: config.chainName,
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: [config.rpcUrl],
      ...(config.explorerUrl ? { blockExplorerUrls: [config.explorerUrl] } : {}),
    }]);
    await providerRequest(provider, "wallet_switchEthereumChain", [{ chainId }]);
  }
  if (Number.parseInt(String(await providerRequest(provider, "eth_chainId")), 16) !== config.chainId) throw new Error(`Select ${config.chainName} in your wallet before continuing.`);
}

export async function executePlan(taskId: string, payload: Record<string, unknown>, onBroadcast: (hash: string) => void, config?: VectorConfig): Promise<void> {
  let plan = await request<VectorTransactionPlan>(`/tasks/${taskId}/plan`, payload);
  const provider = wallet();
  const from = await walletAccount();
  if (from.toLowerCase() !== plan.from.toLowerCase()) throw new Error(`Select the registered wallet ${plan.from} before continuing.`);
  if (config) {
    if (config.chainId !== plan.chainId) throw new Error("The transaction network differs from the workspace configuration. Refresh the task before continuing.");
    await ensureWalletNetwork(config);
  } else {
    const chainId = String(await providerRequest(provider, "eth_chainId"));
    if (Number.parseInt(chainId, 16) !== plan.chainId) await providerRequest(provider, "wallet_switchEthereumChain", [{ chainId: `0x${plan.chainId.toString(16)}` }]);
  }
  if (plan.typedData) {
    const signedMessage = plan.typedData.message as Record<string, unknown>;
    const typedData = { ...plan.typedData, types: { EIP712Domain: [
      { name: "name", type: "string" }, { name: "version", type: "string" },
      { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" },
    ], ...(plan.typedData.types as Record<string, unknown>) } };
    const signature = await providerRequest(provider, "eth_signTypedData_v4", [from, JSON.stringify(typedData)]) as string;
    plan = await request<VectorTransactionPlan>(`/tasks/${taskId}/plan`, { ...payload, signature, nonce: signedMessage.nonce, expiry: signedMessage.expiry });
  }
  const accounts = await providerRequest(provider, "eth_accounts") as string[];
  if (!accounts?.[0] || accounts[0].toLowerCase() !== plan.from.toLowerCase()) throw new Error(`The selected account changed. Select the registered wallet ${plan.from} and try again.`);
  if (Number.parseInt(String(await providerRequest(provider, "eth_chainId")), 16) !== plan.chainId) throw new Error("The wallet network changed. Select the task network and try again.");
  const hash = await providerRequest(provider, "eth_sendTransaction", [{ from, to: plan.to, data: plan.data, value: plan.value }]) as string;
  onBroadcast(hash);
  await request(`/tasks/${taskId}/transactions`, { ...payload, txHash: hash });
}
