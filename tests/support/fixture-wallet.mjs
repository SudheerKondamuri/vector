import assert from "node:assert/strict";

/** Gives a page an injected browser wallet that holds one disposable fixture account: it signs and broadcasts for real on the local chain. */
export async function connectWallet(page, account, chain) {
  await page.exposeFunction("broadcastFixtureWallet", async transaction => {
    assert.equal(transaction.from.toLowerCase(), account.key.address.toLowerCase());
    return account.client.sendTransaction({ to: transaction.to, data: transaction.data });
  });
  await page.exposeFunction("signFixtureWallet", async (address, typedData) => {
    assert.equal(address.toLowerCase(), account.key.address.toLowerCase());
    return account.key.signTypedData(JSON.parse(typedData));
  });
  // A second block confirms the transaction, as time does on a real chain.
  await page.exposeFunction("fixtureTransactionReceipt", async hash => {
    const receipt = await chain.request({ method: "eth_getTransactionReceipt", params: [hash] });
    if (receipt) await chain.request({ method: "evm_mine" });
    return receipt;
  });
  await page.addInitScript(address => {
    window.ethereum = { request: ({ method, params }) => {
      if (method === "eth_requestAccounts" || method === "eth_accounts") return Promise.resolve([address]);
      if (method === "eth_chainId") return Promise.resolve("0x7a69");
      if (method === "eth_sendTransaction") return window.broadcastFixtureWallet(params[0]);
      if (method === "eth_signTypedData_v4") return window.signFixtureWallet(params[0], params[1]);
      if (method === "eth_getTransactionReceipt") return window.fixtureTransactionReceipt(params[0]);
      throw new Error(`Unhandled wallet fixture method ${method}`);
    } };
  }, account.key.address);
}
