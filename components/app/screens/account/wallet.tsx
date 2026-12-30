import { useEffect, useRef, useState, type FormEvent } from "react";
import { formerText, usedBy, walletDoes } from "@/lib/app-data/account";
import { chooseBrowserWallet } from "@/lib/app-data/browser-wallet";
import { vectorApi } from "@/lib/app-data/client";
import type { SignedWallet, TaskRole, WalletNetwork, WalletStatus } from "@/lib/app-data/types";
import { count, full, shortAddress } from "@/lib/app-data/words";
import { useVectorApp } from "../../app-provider";
import { Button, Copy, Pick, Tray } from "../../ui/kit";
import { Failed } from "../../ui/sheet";
import { Address, Asked, useAsk, WalletForm, Wallets } from "../../ui/wallet";
import { useWalletView } from "../../wallet-waiting";

/** The wallet of the account: which one it is, what hangs on it, and how another one takes its place. */
export function Wallet({ roles }: { roles: TaskRole[] }) {
  const { wallet, walletError, refreshWallet, notify } = useVectorApp(), { wallets, chosen } = useWalletView(), [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  if (!wallet) return walletError ? <Failed error={new Error(walletError)} again={refreshWallet} /> : <i className="bone" style={{ height: 96 }} />;
  if (!wallet.address) return <WalletForm use="any" onDone={() => notify("Your wallet is linked.")} />;
  const { change, former } = wallet;
  async function stop() {
    setBusy(true); setError(null);
    try { await vectorApi.cancelWalletChange(); await refreshWallet(); notify("Your wallet stays as it was."); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The change could not be stopped. Please try again."); }
    finally { setBusy(false); }
  }
  return (
    <>
      <p className="wallet-line"><code>{wallet.address}</code><Copy value={wallet.address} /></p>
      <p>{usedBy(wallet.agreements)} {walletDoes(roles)} Vector never holds your keys.</p>
      {change ? <div className="wallet-change" role="status">
        <p><strong>{shortAddress(change.address)} takes its place on {full(change.effectiveAt)}.</strong> Until then you cannot start new work, pay a reward in or agree to review.</p>
        <p>If you did not request this change, stop it now. Then use the password link below to secure your account.</p>
        <Button look="main" busy={busy} onClick={() => void stop()}>{busy ? "Stopping it" : "Stop the change"}</Button>{error && <p className="problem" role="alert">{error}</p>}
      </div> : <div className="choices"><Button onClick={() => setOpen(true)}>Replace it</Button></div>}
      {wallets.length > 1 && <p className="wallet-asks">This browser has {count(wallets.length, "wallet").toLowerCase()}. Vector asks <Pick label="Which wallet Vector asks" value={chosen ?? wallets[0].id} options={Object.fromEntries(wallets.map(item => [item.id, item.name]))} onChange={chooseBrowserWallet} />.</p>}
      {former.length > 0 && <ul className="wallets-before">{former.map(item => <li key={item.address}><p className="wallet-line"><code>{item.address}</code><Copy value={item.address} /></p><p>{formerText(item)}</p></li>)}</ul>}
      <Tray open={open} onClose={() => setOpen(false)} title="Another wallet"><Replace wallet={wallet as WalletStatus & { address: string }} onDone={async said => { setOpen(false); if (said) { await refreshWallet(); notify(said); } }} /></Tray>
    </>
  );
}

/** Changing the wallet is the most dangerous thing in an account, so it says every step before the first one. */
function Replace({ wallet, onDone }: { wallet: WalletStatus & { address: string }; onDone: (said?: string) => Promise<void> }) {
  const { chosen } = useWalletView(), [before] = useState(chosen), after = useRef<string | null>(null), { asked, error, ask, clear } = useAsk(), [signed, setSigned] = useState<SignedWallet | null>(null), [lost, setLost] = useState(false), [password, setPassword] = useState(""), [sending, setSending] = useState(false), [refused, setRefused] = useState<string | null>(null), now = useRef<HTMLLIElement>(null);
  useEffect(() => { if (signed && !asked) now.current?.focus(); }, [signed, asked, lost]);
  const confirm = async (proof: { password: string } | { currentWallet: string }) => {
    const change = await vectorApi.replaceWallet(signed!, proof), next = change.waits ? before : after.current;
    // Vector goes on asking the wallet that counts now.
    if (next) chooseBrowserWallet(next);
    await onDone(change.waits ? `${shortAddress(change.address)} counts from ${full(change.effectiveAt)}.` : `${shortAddress(change.address)} is your wallet now.`);
  };
  // No wallet is asked here, so nothing waits for one.
  const send = async (event: FormEvent) => {
    event.preventDefault(); setSending(true); setRefused(null);
    try { await confirm({ password }); } catch (failure) { setRefused(failure instanceof Error ? failure.message : "The wallet could not be replaced. Please try again."); setSending(false); }
  };
  const steps = [
    { title: "The new wallet signs", says: signed ? <>It is <Address value={signed.address} />.</> : "Switch your wallet to the new account first. The signature shows that you control it.", done: Boolean(signed) },
    { title: lost ? "Your password confirms it" : "The old wallet signs too", says: lost ? "It takes the place of the old wallet’s signature." : "So nobody can do this who has only your password. The new wallet counts at once.", done: false },
    ...(lost ? [{ title: "Two days pass", says: "Until then you cannot start new work, pay a reward in or agree to review, and you can stop the change on this page.", done: false }] : []),
  ], at = signed ? 1 : 0;
  return (
    <div className="replace"><p className="tray-text">{wallet.agreements ? `${count(wallet.agreements, "running agreement keeps", "running agreements keep")} the old wallet, because it is written into the terms: you may still need it to sign or receive funds. New agreements use the new wallet.` : "No running agreement uses the old wallet. New ones will use the new one."} Vector sends you an email about every change.</p>
      <ol>{steps.map((step, index) => <li key={step.title} ref={index === at ? now : undefined} tabIndex={index === at ? -1 : undefined} data-now={index === at || undefined} data-done={step.done || undefined} aria-current={index === at ? "step" : undefined}><strong>{step.title}</strong><span>{step.says}</span></li>)}</ol>
      {asked ? <Asked name={asked} says="confirm the message. It costs nothing and moves no money." /> : !signed
        ? <div className="tray-actions"><Wallets verb="Sign with" alone="Sign with the new wallet" onAsk={(id, name) => void ask(id, name, async () => { const next = await vectorApi.signNewWallet(wallet.address); after.current = id; setSigned(next); })} /><Button onClick={() => void onDone()}>Keep the old one</Button></div>
        : lost ? <form className="line-form" onSubmit={event => void send(event)}><label htmlFor="wallet-password">The password of your account</label><input id="wallet-password" type="password" autoComplete="current-password" disabled={sending} required value={password} onChange={event => setPassword(event.target.value)} />
          <div className="tray-actions"><Button look="main" type="submit" busy={sending}>{sending ? "One moment" : "Replace it in two days"}</Button><Button disabled={sending} onClick={() => { setLost(false); setRefused(null); }}>Sign with the old wallet instead</Button></div></form>
        : <><div className="tray-actions"><Wallets verb={`Sign as ${shortAddress(wallet.address)} with`} alone={`Sign with ${shortAddress(wallet.address)}`} first={before} onAsk={(id, name) => void ask(id, name, () => confirm({ currentWallet: wallet.address }))} /><Button onClick={() => void onDone()}>Keep the old one</Button></div>
          <p className="replace-lost"><button type="button" className="inline" onClick={() => { clear(); setLost(true); }}>I cannot use the old wallet any more</button></p></>}
      {(refused ?? error) && !asked && <p className="problem" role="alert">{refused ?? error}</p>}
    </div>
  );
}

/** What a browser wallet needs before it can pay a reward in: the network, the token, and test money. */
export function Network({ network }: { network: WalletNetwork }) {
  const { token } = network, { asked, error, ask } = useAsk(), { wallets, chosen } = useWalletView(), [said, setSaid] = useState<string | null>(null), name = wallets.find(item => item.id === chosen)?.name ?? wallets[0]?.name ?? "Your wallet";
  const run = (work: () => Promise<void>, done: string) => { setSaid(null); void ask(null, name, async () => { await work(); setSaid(done); }); };
  return (
    <>
      <p>Rewards are paid in {token.symbol} on {network.name}. To give one, your wallet needs the reward and a little ether for the fee. To do work it needs neither. {network.funds}</p>
      {asked ? <Asked name={asked} says="allow it. It moves no money." /> : <div className="choices"><Button onClick={() => run(() => vectorApi.addNetwork(network), `${name} uses ${network.name} now.`)}>Add the network to the wallet</Button><Button onClick={() => run(() => vectorApi.showToken(network), `${name} shows ${token.symbol} now.`)}>Show {token.symbol} in the wallet</Button></div>}
      {said && <p className="network-said" role="status">{said}</p>}{error && <p className="problem" role="alert">{error}</p>}
      <details className="by-hand"><summary>Enter it by hand</summary><dl>{([["Name", network.name], ["RPC address", network.rpcUrl ?? ""], ["Chain ID", String(network.chainId)], ["Currency", "ETH"], [`Token ${token.symbol}`, token.address]] as const).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value ? <><code>{value}</code><Copy value={value} /></> : "Ask whoever runs this Vector."}</dd></div>)}</dl></details>
    </>
  );
}
