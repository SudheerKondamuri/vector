import { useVectorApp } from "../app-provider";
import { Copy } from "./kit";

/** The number of a transaction. Where the network has a public explorer it leads there, and otherwise it can only be copied. */
export function Transaction({ hash, chainId }: { hash: string; chainId: number }) {
  const { wallet } = useVectorApp(), { network } = wallet ?? {}, explorer = network?.chainId === chainId ? network.explorer : null, short = `${hash.slice(0, 10)}…${hash.slice(-4)}`;
  return <span className="proof-print">{explorer ? <a className="inline" href={`${explorer}/tx/${hash}`} target="_blank" rel="noreferrer" title={hash}><code>{short}</code><span className="sr"> on {new URL(explorer).hostname}, opens a new tab</span></a> : <code title={hash}>{short}</code>}<Copy value={hash} /></span>;
}
