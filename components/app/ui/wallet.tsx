import { useRef, useState } from "react";
import { chooseBrowserWallet } from "@/lib/app-data/browser-wallet";
import { vectorApi } from "@/lib/app-data/client";
import { shortAddress } from "@/lib/app-data/words";
import { useVectorApp } from "../app-provider";
import { useWalletView } from "../wallet-waiting";
import { Button } from "./kit";

/** An address, short enough to read and whole for whoever compares it. */
export const Address = ({ value }: { value: string }) => <code className="short-address" title={value}>{shortAddress(value)}</code>;

const WHY = {
  any: ["Rewards that you win go straight to it, and rewards that you give are paid from it. Vector never holds your keys and never asks for a recovery phrase.", ""],
  take: ["Rewards go straight to it. Vector never holds your keys and never asks for a recovery phrase.", "Rewards go there."],
  give: ["It pays the reward into escrow when you publish an agreement, and gets it back if nobody wins.", "It pays for your agreements and gets refunds."],
  review: ["You sign outcomes with it. Vector never holds your keys and never asks for a recovery phrase.", "You sign outcomes with it."],
} as const;

/** One question to a wallet at a time: which one was asked, and what went wrong. */
export function useAsk() {
  const [asked, setAsked] = useState<string | null>(null), [error, setError] = useState<string | null>(null), running = useRef(false);
  const ask = async (id: string | null, name: string, work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true; setAsked(name); setError(null);
    try { if (id) chooseBrowserWallet(id); await work(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The wallet did not answer. Please try again."); }
    finally { running.current = false; setAsked(null); }
  };
  return { asked, error, ask, clear: () => setError(null) };
}

/** The moment in which nothing happens until somebody opens the wallet. */
export function Asked({ name, says = "confirm the message. Signing costs nothing and moves no money." }: { name: string; says?: string }) {
  const { waiting } = useWalletView();
  return (
    <div className="wallet-asked" role="status"><p><strong>{name} has the next move.</strong> Open it and {says}</p>
      {waiting && <p>Its window may be hidden. Look for its symbol in the toolbar of your browser, and unlock it there.</p>}{waiting?.stop && <Button onClick={waiting.stop}>Stop waiting</Button>}</div>
  );
}

/** Every wallet in the browser gets its own button. `alone`: what the only button says when there are not several to choose from. `first`: the likely one. */
export function Wallets({ verb, alone, first, onAsk }: { verb: string; alone?: string; first?: string | null; onAsk: (id: string | null, name: string) => void }) {
  const known = useWalletView().wallets, wallets = first ? [...known].sort((a, b) => Number(b.id === first) - Number(a.id === first)) : known;
  if (!wallets.length || (alone && wallets.length === 1)) return <Button look="main" onClick={() => onAsk(wallets[0]?.id ?? null, wallets[0]?.name ?? "Your wallet")}>{alone ?? `${verb} the wallet of this browser`}</Button>;
  return <>{wallets.map((item, index) => <Button key={item.id} look={index ? "quiet" : "main"} onClick={() => onAsk(item.id, item.name)}>{verb} {item.name}</Button>)}</>;
}

/** Linking a wallet. */
export function WalletForm({ use, onDone }: { use: keyof typeof WHY; onDone?: () => void }) {
  const { wallet, refreshWallet } = useVectorApp(), { asked, error, ask } = useAsk();
  if (wallet?.address) return <p>The wallet <Address value={wallet.address} /> is linked. {WHY[use][1]}</p>;
  if (asked) return <Asked name={asked} />;
  return (
    <div className="wallet-form"><p>{WHY[use][0]}</p>
      <div className="choices"><Wallets verb="Use" onAsk={(id, name) => void ask(id, name, async () => { await vectorApi.linkWallet(); await refreshWallet(); onDone?.(); })} /></div>
      {error && <p className="problem" role="alert">{error}</p>}</div>
  );
}
