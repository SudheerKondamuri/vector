import { useEffect, useState, type ReactNode } from "react";
import { go } from "../route";
import { Button } from "../ui/kit";

/** The service does not answer. The line that leads here is cut, and closes while Vector tries again. */
export function Offline({ what, retry }: { what: string; retry: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <section className="calm offline" data-busy={busy || undefined}>
      <svg className="cut" viewBox="0 0 1200 120" aria-hidden="true">{[0, 1, 2, 3].map(index => <g key={index}><path d={`M0 ${50 + index * 5}H${470 - index * 34}`} /><path d={`M1200 ${50 + index * 5}H${690 + index * 26}`} /><path className="mend" pathLength={1} d={`M${470 - index * 34} ${50 + index * 5}H${690 + index * 26}`} /></g>)}</svg>
      <h1 tabIndex={-1}>Vector cannot answer right now. <span>{what}</span></h1><p role="status">Nothing is lost. This page tries again by itself every few seconds, and then everything is where it was.</p>
      <div className="lead-act"><Button look="main" busy={busy} onClick={() => { setBusy(true); void Promise.all([retry(), new Promise(done => window.setTimeout(done, 1000))]).finally(() => setBusy(false)); }}>{busy ? "Trying again…" : "Try again"}</Button></div>
    </section>
  );
}

/** Something else than the page: what it is, and where to go from here. */
export function Notice({ title, then, children, actions }: { title: string; then?: string; children?: ReactNode; actions?: ReactNode }) {
  return <section className="calm"><h1 tabIndex={-1}>{title} {then && <span>{then}</span>}</h1>{children && <p>{children}</p>}<div className="lead-act">{actions}</div></section>;
}

export function Missing({ signedIn }: { signedIn: boolean }) {
  return <Notice title="There is no page here." then="The address may be old, or have a typing mistake in it." actions={<><Button look="main" onClick={() => go(signedIn ? "/workspace" : "/explore")}>{signedIn ? "To your workspace" : "See open work"}</Button>{signedIn && <Button onClick={() => go("/explore")}>See open work</Button>}</>} />;
}

/** Before Vector knows who looks. It only says so when that takes long enough to be noticed. */
export function Waiting({ what = "Checking who is signed in" }: { what?: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const timer = window.setTimeout(() => setSlow(true), 1200); return () => window.clearTimeout(timer); }, []);
  return <main id="main" className="waiting"><p role="status" className={slow ? undefined : "sr"}>{what}…</p></main>;
}
