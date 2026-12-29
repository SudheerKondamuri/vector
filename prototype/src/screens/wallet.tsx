import { useRef, useState } from "react";
import { set, useStore } from "../data";
import { Button } from "../ui/kit";

/** Linking a wallet, with the moment in which nothing happens until somebody opens the wallet. */
export function WalletForm({ pays }: { pays?: boolean }) {
  const { wallet } = useStore(), [asked, setAsked] = useState(false), timer = useRef(0);
  if (wallet) return <p>The wallet <code>{wallet}</code> is linked. {pays ? "It pays for your agreements and gets refunds." : "Rewards go there."}</p>;
  if (asked) return <div className="waiting" role="status"><p><strong>Your wallet has the next move.</strong> Open it and confirm the message. Signing costs nothing and moves no money.</p><Button onClick={() => { window.clearTimeout(timer.current); setAsked(false); }}>Stop waiting</Button></div>;
  return <div><p>{pays ? "It pays the reward into escrow when you publish an agreement, and gets it back if nobody wins." : "Rewards go straight to it. Vector never holds your keys and never asks for a recovery phrase."}</p>
    <div className="choices"><Button look="main" onClick={() => { setAsked(true); timer.current = window.setTimeout(() => { set({ wallet: "0x3C44…93BC" }); setAsked(false); }, 2600); }}>Use the example wallet</Button><span className="stand-in">In the application, every wallet in your browser gets its own button</span></div></div>;
}
