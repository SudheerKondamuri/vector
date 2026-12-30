"use client";

import { useVectorApp } from "./app-provider";
import { Button } from "./ui/kit";
import { useWalletView } from "./wallet-waiting";

/** Says where to look when a wallet does not answer. */
function WalletAsked() {
  const { waiting, wallets, chosen } = useWalletView();
  if (!waiting) return null;
  return (
    <div className="message" data-wait>
      <strong>Vector is waiting for {wallets.find(item => item.id === chosen)?.name ?? "your wallet"}</strong>
      <span>Its window may be hidden. Open the extension from the toolbar of your browser (the puzzle piece), unlock it or finish setting it up, and answer the request there.</span>
      {waiting.stop && <Button onClick={waiting.stop}>Stop waiting</Button>}
    </div>
  );
}

/** Always there: screen readers announce what changes in a region, not a region that arrives with its text. */
export function Messages() {
  const { messages } = useVectorApp();
  return <div className="messages" aria-live="polite"><WalletAsked />{messages.map(item => <div key={item.id} className="message" data-tone={item.tone === "fail" ? "fail" : undefined}>{item.message}</div>)}</div>;
}
