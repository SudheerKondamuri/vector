"use client";

import React, { useSyncExternalStore } from "react";
import { chooseBrowserWallet, noWalletView, walletView, watchWallet } from "@/lib/app-data/browser-wallet";

export const useWalletView = () => useSyncExternalStore(watchWallet, walletView, noWalletView);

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
