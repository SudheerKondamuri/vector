"use client";

import React, { useSyncExternalStore } from "react";
import { chooseBrowserWallet, noWalletView, walletView, watchWallet } from "@/lib/app-data/browser-wallet";

export const useWalletView = () => useSyncExternalStore(watchWallet, walletView, noWalletView);

/** Says where to look when a wallet does not answer. Lies in the region for short messages. */
export function WalletWaiting() {
  const { waiting, wallets, chosen } = useWalletView();
  if (!waiting) return null;
  const name = wallets.find(item => item.id === chosen)?.name ?? "your wallet";
  return (
    <div className="va-toast va-toast-wait">
      <strong>Vector is waiting for {name}</strong>
      <span>Its window may be hidden. Open the extension from your browser&apos;s toolbar (the puzzle piece), unlock it or finish setting it up, and answer the request there.</span>
      {waiting.stop && <button type="button" className="va-btn va-btn-sm" onClick={waiting.stop}>Stop waiting</button>}
    </div>
  );
}

/** Only for people who have more than one wallet extension. */
export function WalletChoice({ disabled }: { disabled: boolean }) {
  const { wallets, chosen } = useWalletView();
  if (wallets.length < 2) return null;
  return (
    <div className="va-field" style={{ maxWidth: 320 }}>
      <label className="va-label" htmlFor="browser-wallet">Wallet extension to use</label>
      <select id="browser-wallet" className="va-select" value={chosen ?? ""} disabled={disabled} onChange={event => chooseBrowserWallet(event.target.value)}>
        {wallets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </div>
  );
}
