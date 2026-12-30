import { useRef, useState } from "react";
import { chooseBrowserWallet } from "@/lib/app-data/browser-wallet";
import { vectorApi } from "@/lib/app-data/client";
import { useVectorApp } from "../app-provider";
import { useWalletView } from "../wallet-waiting";
import { Button } from "./kit";

export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
/** An address, short enough to read and whole for whoever compares it. */
export const Address = ({ value }: { value: string }) => <code className="short-address" title={value}>{shortAddress(value)}</code>;

const WHY = {
  take: ["Rewards go straight to it. Vector never holds your keys and never asks for a recovery phrase.", "Rewards go there."],
  give: ["It pays the reward into escrow when you publish an agreement, and gets it back if nobody wins.", "It pays for your agreements and gets refunds."],
  review: ["You sign outcomes with it. Vector never holds your keys and never asks for a recovery phrase.", "You sign outcomes with it."],
} as const;

/** Linking a wallet, with the moment in which nothing happens until somebody opens the wallet. Every wallet in the browser gets its own button. */
export function WalletForm({ use, onDone }: { use: keyof typeof WHY; onDone?: () => void }) {
  const { wallet, refreshWallet } = useVectorApp(), { wallets, waiting } = useWalletView(), [asked, setAsked] = useState<string | null>(null), [error, setError] = useState<string | null>(null), running = useRef(false);
  if (wallet?.address) return <p>The wallet <Address value={wallet.address} /> is linked. {WHY[use][1]}</p>;
  const link = async (id: string | null, name: string) => {
    if (running.current) return;
    running.current = true; setAsked(name); setError(null);
    try { if (id) chooseBrowserWallet(id); await vectorApi.linkWallet(); await refreshWallet(); onDone?.(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The wallet could not be linked. Please try again."); }
    finally { running.current = false; setAsked(null); }
  };
  if (asked) return (
    <div className="wallet-asked" role="status"><p><strong>{asked} has the next move.</strong> Open it and confirm the message. Signing costs nothing and moves no money.</p>
      {waiting && <p>Its window may be hidden. Look for its symbol in the toolbar of your browser, and unlock it there.</p>}{waiting?.stop && <Button onClick={waiting.stop}>Stop waiting</Button>}</div>
  );
  return (
    <div className="wallet-form"><p>{WHY[use][0]}</p>
      <div className="choices">{wallets.length ? wallets.map((item, index) => <Button key={item.id} look={index ? "quiet" : "main"} onClick={() => void link(item.id, item.name)}>Use {item.name}</Button>) : <Button look="main" onClick={() => void link(null, "Your wallet")}>Use the wallet of this browser</Button>}</div>
      {error && <p className="problem" role="alert">{error}</p>}</div>
  );
}
