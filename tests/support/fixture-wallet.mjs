import assert from "node:assert/strict";

const LOCAL = "0x7a69";
/** Wallets reject with plain objects, not with errors. */
const refusal = (code, message) => ({ refused: { code, message } });

/**
 * Gives a page an injected browser wallet with one or more disposable fixture accounts. It signs and broadcasts for real on the local
 * chain. `fresh`: a wallet that was never used with Vector, so it is on another network and does not know this one.
 * Returns what a person decides in the wallet: `decline()` refuses the next request, and `holds(accounts)` changes what it contains.
 */
export async function connectWallet(page, accounts, chain, { fresh = false } = {}) {
  let held = [accounts].flat();
  let connected = held.slice(0, 1);
  let current = fresh ? "0x1" : LOCAL;
  const networks = new Set([current]);
  const shown = [];
  let declining = false;
  const holder = address => {
    const account = connected.find(item => item.key.address.toLowerCase() === address.toLowerCase());
    assert.ok(account, `the wallet is not connected with ${address}`);
    return account;
  };
  const addresses = () => connected.map(item => item.key.address);
  const methods = {
    eth_accounts: addresses,
    eth_requestAccounts: addresses,
    /** Whoever uses the wallet connects every account in it, the newest first. */
    wallet_requestPermissions: () => { connected = [...held].reverse(); return [{ parentCapability: "eth_accounts" }]; },
    eth_chainId: () => current,
    wallet_switchEthereumChain: ([{ chainId }]) => {
      if (!networks.has(chainId)) return refusal(4902, `Unrecognized chain ID "${chainId}".`);
      current = chainId;
      return null;
    },
    wallet_addEthereumChain: async ([network]) => {
      const answer = await fetch(network.rpcUrls[0], { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) });
      assert.equal((await answer.json()).result, network.chainId, "a wallet checks that the address serves the chain it was told");
      networks.add(network.chainId);
      current = network.chainId;
      return null;
    },
    wallet_watchAsset: ({ options }) => { shown.push(options); return true; },
    personal_sign: ([message, address]) => holder(address).key.signMessage({ message }),
    eth_signTypedData_v4: ([address, typedData]) => holder(address).key.signTypedData(JSON.parse(typedData)),
    eth_sendTransaction: ([transaction]) => {
      assert.equal(current, LOCAL, "the wallet is on the local chain before it sends");
      return holder(transaction.from).client.sendTransaction({ to: transaction.to, data: transaction.data });
    },
    // A second block confirms the transaction, as time does on a real chain.
    eth_getTransactionReceipt: async ([hash]) => {
      const receipt = await chain.request({ method: "eth_getTransactionReceipt", params: [hash] });
      if (receipt) await chain.request({ method: "evm_mine" });
      return receipt;
    },
  };
  await page.exposeFunction("fixtureWallet", async ({ method, params }) => {
    if (!methods[method]) throw new Error(`Unhandled wallet fixture method ${method}`);
    if (declining && /^(personal_sign|eth_sign|eth_send|wallet_)/.test(method)) {
      declining = false;
      return refusal(4001, "User rejected the request.");
    }
    const result = await methods[method](params);
    return result?.refused ? result : { result };
  });
  await page.addInitScript(() => {
    window.ethereum = { request: async args => {
      const answer = await window.fixtureWallet(args);
      if (answer.refused) throw answer.refused;
      return answer.result;
    } };
  });
  return { decline() { declining = true; }, holds(next) { held = next; connected = connected.filter(item => next.includes(item)); if (!connected.length) connected = next.slice(0, 1); }, shown };
}
