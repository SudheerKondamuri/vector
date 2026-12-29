"use client";

import React, { useState } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { formatRelativeTime, formatShortTimestamp, truncateHash } from "@/lib/app-data/selectors";
import type { SignedWallet, WalletNetwork } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { CopyTextButton, StatusIndicator } from "./status-primitives";
import { chooseBrowserWallet } from "@/lib/app-data/browser-wallet";
import { useWalletView, WalletChoice } from "./wallet-waiting";

const running = (count: number) => `${count} running agreement${count === 1 ? "" : "s"}`;

/** What a browser wallet needs before it can fund a task: the network, the token, and test funds. */
function NetworkHelp({ network, busy, run }: { network: WalletNetwork; busy: boolean; run: (work: () => Promise<string | null>) => Promise<void> }) {
  const { token } = network;
  const rows: [string, string][] = [["Network name", network.name], ["RPC address", network.rpcUrl ?? "Ask whoever runs this deployment"], ["Chain ID", String(network.chainId)], ["Currency", "ETH"], [`Token ${token.symbol}`, token.address]];
  return (
    <div className="va-stack-sm" style={{ paddingTop: 14, borderTop: "1px solid var(--va-border)" }}>
      <h3 className="va-subhead">Network and test funds</h3>
      <p className="va-hint" style={{ margin: 0, maxWidth: "68ch" }}>
        Rewards are paid in {token.symbol} on {network.name}. To sponsor a task, your wallet needs the reward and a little ether for the network fee. To take on work it needs neither. {network.funds}
      </p>
      <div className="va-actions-row">
        <button type="button" className="va-btn va-btn-sm" disabled={busy} onClick={() => void run(async () => { await vectorApi.addNetwork(network); return `Your wallet uses ${network.name} now.`; })}>Add the network to my wallet</button>
        <button type="button" className="va-btn va-btn-sm" disabled={busy} onClick={() => void run(async () => { await vectorApi.showToken(network); return `Your wallet shows ${token.symbol} now.`; })}>Show {token.symbol} in my wallet</button>
      </div>
      <details className="va-details">
        <summary>Enter it by hand</summary>
        <dl className="va-facts" style={{ marginTop: 10 }}>
          {rows.map(([key, value]) => <React.Fragment key={key}><dt>{key}</dt><dd><CopyTextButton value={value} displayValue={value} /></dd></React.Fragment>)}
        </dl>
      </details>
    </div>
  );
}

/** The wallet of the account: linking it, and replacing it for later agreements. */
export function WalletSection() {
  const { wallet, walletError, refreshWallet, notify } = useVectorApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [signed, setSigned] = useState<SignedWallet | null>(null);
  const [lost, setLost] = useState(false);
  const [password, setPassword] = useState("");
  const { wallets } = useWalletView();

  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    try {
      const done = await work();
      if (done) {
        close();
        await refreshWallet();
        notify(done);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Your wallet did not answer.");
    } finally {
      setBusy(false);
    }
  };
  function close() {
    setReplacing(false);
    setSigned(null);
    setLost(false);
    setPassword("");
    setError(null);
  }
  const link = () => run(async () => `Linked wallet ${truncateHash((await vectorApi.linkWallet()).address, 8, 6)}.`);
  const choose = () => run(async () => { setSigned(await vectorApi.signNewWallet(wallet!.address)); return null; });
  const confirm = (proof: { password: string } | { currentWallet: string }) => run(async () => {
    const change = await vectorApi.replaceWallet(signed!, proof);
    return change.waits ? `The new wallet counts from ${formatShortTimestamp(change.effectiveAt)}.` : "Your wallet was replaced.";
  });
  const cancel = () => run(async () => { await vectorApi.cancelWalletChange(); return "The wallet stays as it was."; });

  const problem = error ?? (wallet ? null : walletError);
  const change = wallet?.change;

  return (
    <section className="va-pane va-pane-pad va-stack" aria-labelledby="wallet-title">
      <div>
        <h2 id="wallet-title" className="va-section-title">Wallet</h2>
        <p className="va-hint" style={{ marginTop: 4, maxWidth: "68ch" }}>
          Rewards and refunds go to it, it funds the tasks you sponsor, and it signs when you review. Vector never asks for its key.
        </p>
      </div>

      {wallet?.address && (
        <dl className="va-wallets">
          <div>
            <dt><StatusIndicator label="In use" tone="pass" /></dt>
            <dd><CopyTextButton value={wallet.address} displayValue={wallet.address} /><span className="va-hint">{wallet.agreements ? running(wallet.agreements) : "No running agreement"}</span></dd>
          </div>
          {wallet.former.map(item => (
            <div key={item.address}>
              <dt><StatusIndicator label={`Until ${formatShortTimestamp(item.until)}`} tone="neutral" /></dt>
              <dd><CopyTextButton value={item.address} displayValue={item.address} />
                <span className="va-hint">{item.agreements ? `${running(item.agreements)}. Rewards, refunds and signatures of ${item.agreements === 1 ? "it" : "them"} still need this wallet.` : "No running agreement"}</span></dd>
            </div>
          ))}
        </dl>
      )}

      {change && (
        <div className="va-callout" data-tone="warn">
          <div className="va-stack-sm">
            <div className="va-callout-title">{truncateHash(change.address, 8, 6)} replaces it on {formatShortTimestamp(change.effectiveAt)} ({formatRelativeTime(change.effectiveAt)})</div>
            <div>Until then you cannot start new work, fund a task or accept an appointment.</div>
            <div>If you did not ask for this, somebody else knows your password. Sign out and choose “Forgot password”. That also stops the change.</div>
            <div className="va-actions-row"><button type="button" className="va-btn" disabled={busy} onClick={() => void cancel()}>Cancel the change</button></div>
          </div>
        </div>
      )}

      {problem && <div className="va-callout" data-tone="warn" role="alert"><div>{problem}</div></div>}

      {wallet?.address && <WalletChoice disabled={busy} />}

      {!wallet?.address && (wallets.length > 1 && !busy ? (
        <div className="va-stack-sm">
          <h3 className="va-subhead">Which wallet do you want to link?</h3>
          <div className="va-actions-row">
            {wallets.map(item => <button key={item.id} type="button" className="va-btn" onClick={() => { chooseBrowserWallet(item.id); void link(); }}>Connect {item.name}</button>)}
          </div>
        </div>
      ) : (
        <div className="va-actions-row">
          <button type="button" className="va-btn va-btn-primary" onClick={() => void link()} disabled={busy}>{busy ? "Waiting for your wallet…" : "Connect a wallet and sign"}</button>
        </div>
      ))}

      {wallet?.address && !change && !replacing && (
        <div className="va-actions-row"><button type="button" className="va-btn" onClick={() => setReplacing(true)}>Replace this wallet</button></div>
      )}

      {wallet?.address && replacing && (
        <div className="va-stack">
          <div className="va-callout" data-tone={wallet.agreements ? "warn" : undefined}>
            <div>
              Agreements that you made before keep the old wallet: their rewards and refunds go to it, and it has to sign for them. Nobody can change that afterwards.
              {wallet.agreements ? ` You have ${running(wallet.agreements)}.` : " You have none that is running."}
            </div>
          </div>
          <div className="va-stack-sm">
            <h3 className="va-subhead">1. The new wallet</h3>
            {signed
              ? <div><StatusIndicator label="Signed" tone="pass" /> <span className="va-mono">{signed.address}</span></div>
              : <div className="va-actions-row"><button type="button" className="va-btn va-btn-primary" disabled={busy} onClick={() => void choose()}>{busy ? "Waiting for your wallet…" : "Choose the new wallet and sign"}</button></div>}
          </div>
          {signed && (
            <div className="va-stack-sm">
              <h3 className="va-subhead">2. Confirm that it is you</h3>
              <fieldset className="va-fieldset" disabled={busy}>
                <legend className="va-sr-only">How do you confirm?</legend>
                <label className="va-choice">
                  <input type="radio" name="wallet-proof" checked={!lost} onChange={() => setLost(false)} />
                  <span><span>Sign with the old wallet</span><span className="va-hint" style={{ display: "block" }}>The new wallet counts at once.</span></span>
                </label>
                <label className="va-choice">
                  <input type="radio" name="wallet-proof" checked={lost} onChange={() => setLost(true)} />
                  <span><span>I cannot use the old wallet any more</span><span className="va-hint" style={{ display: "block" }}>Your password confirms it. The new wallet counts after 48 hours. Until then you cannot start new work, fund a task or accept an appointment, and you can cancel the change.</span></span>
                </label>
              </fieldset>
              {lost ? (
                <form className="va-stack-sm" onSubmit={event => { event.preventDefault(); void confirm({ password }); }}>
                  <div className="va-field" style={{ maxWidth: 320 }}>
                    <label className="va-label" htmlFor="wallet-password">Password of your account</label>
                    <input id="wallet-password" className="va-input" type="password" autoComplete="current-password" required value={password} onChange={event => setPassword(event.target.value)} />
                  </div>
                  <div className="va-actions-row"><button type="submit" className="va-btn va-btn-primary" disabled={busy || !password}>{busy ? "One moment…" : "Replace it in 48 hours"}</button></div>
                </form>
              ) : (
                <div className="va-actions-row"><button type="button" className="va-btn va-btn-primary" disabled={busy} onClick={() => void confirm({ currentWallet: wallet.address! })}>{busy ? "Waiting for your wallet…" : `Sign with ${truncateHash(wallet.address, 8, 6)}`}</button></div>
              )}
            </div>
          )}
          <div className="va-actions-row"><button type="button" className="va-btn va-btn-ghost" disabled={busy} onClick={close}>Keep the wallet I have</button></div>
        </div>
      )}

      {wallet?.address && wallet.network && <NetworkHelp network={wallet.network} busy={busy} run={run} />}
    </section>
  );
}
