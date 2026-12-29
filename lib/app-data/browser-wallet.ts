/**
 * The wallet extensions of this browser, and whether one of them is waiting for a person. Extensions announce themselves
 * (EIP-6963), so that several can be installed. An older one is only found as `window.ethereum`.
 */
export interface EthereumProvider {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
}
export type BrowserWallet = { id: string; name: string };
/** What the wallet was asked for and has not answered. `stop` is missing for a transaction: it can still be sent after that. */
export type WalletWait = { stop?: () => void };
export type WalletView = { wallets: BrowserWallet[]; chosen: string | null; waiting: WalletWait | null };

const HINT_AFTER_MS = 4_000;
const REMEMBERED = "vector-wallet";
/** Requests that open the wallet's window. */
const asksPerson = (method: string) => /^(eth_requestAccounts$|eth_sendTransaction$|personal_sign$|eth_signTypedData|wallet_)/.test(method);

export const NO_ANSWER = "Vector stopped waiting for your wallet. Open the extension, unlock it, close any request that is still open there, and try again.";
const providers = new Map<string, BrowserWallet & { provider: EthereumProvider }>();
const nothing: WalletView = { wallets: [], chosen: null, waiting: null };
const listeners = new Set<() => void>();
let view = nothing;
let started = false;

function show(change: Partial<WalletView>) {
  view = { ...view, ...change };
  for (const listener of listeners) listener();
}

function remembered() {
  try { return localStorage.getItem(REMEMBERED); } catch { return null; } // Storage can be switched off.
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  window.addEventListener("eip6963:announceProvider", event => {
    const { info, provider } = (event as CustomEvent<{ info?: { rdns?: unknown; name?: unknown }; provider?: EthereumProvider }>).detail ?? {};
    if (typeof info?.rdns !== "string" || typeof info.name !== "string" || typeof provider?.request !== "function") return;
    providers.set(info.rdns, { id: info.rdns, name: info.name.slice(0, 40), provider });
    const wallets = [...providers.values()].map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    const wanted = view.chosen && providers.has(view.chosen) ? view.chosen : null;
    const before = remembered();
    show({ wallets, chosen: before && providers.has(before) ? before : wanted ?? wallets[0].id });
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

export function watchWallet(listener: () => void) {
  start();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const walletView = () => view;
export const noWalletView = () => nothing;

export function chooseBrowserWallet(id: string) {
  if (!providers.has(id)) return;
  try { localStorage.setItem(REMEMBERED, id); } catch { /* It counts for this page then. */ }
  show({ chosen: id });
}

/** The chosen wallet, or null if this browser has none. */
export function browserWallet(): EthereumProvider | null {
  start();
  const wallet = (view.chosen && providers.get(view.chosen)?.provider) || (window as unknown as { ethereum?: EthereumProvider }).ethereum;
  if (!wallet) return null;
  return { request: args => asksPerson(args.method) ? answered(wallet, args) : wallet.request(args) };
}

/** Asks the wallet, and says so on the page if it does not answer soon: extensions often wait in the background, locked. */
async function answered(wallet: EthereumProvider, args: { method: string; params?: unknown }) {
  let stop: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => { stop = () => reject({ message: NO_ANSWER, stopped: true }); });
  const wait: WalletWait = args.method === "eth_sendTransaction" ? {} : { stop };
  const timer = setTimeout(() => show({ waiting: wait }), HINT_AFTER_MS);
  try {
    return await Promise.race([wallet.request(args), stopped]);
  } finally {
    clearTimeout(timer);
    if (view.waiting === wait) show({ waiting: null });
  }
}
