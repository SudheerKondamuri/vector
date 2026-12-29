import { useState } from "react";
import { file } from "../../data";
import { wins } from "../../lib/judge";
import { date, day } from "../../lib/say";
import { Button, Copy, Money, Switch } from "../../ui/kit";
import { ends } from "../../ui/paper";
import { Seal } from "../../ui/seal";
import { Delivered } from "../../ui/sheet";
import { Mark, size, type StageProps } from "./shared";

/** The way of the money: where it is now, what moved it, and what it still waits for. */
export function Payout({ id, terms, person, role }: StageProps) {
  const settlement = person.settlements[id], review = person.reviews[id], funded = settlement?.history.find(item => item.event === "funded"), paid = settlement?.history.find(item => item.event === "paid"), winner = review?.resolution?.winner, sent = winner ? person.submissions[winner] : null;
  const steps: { title: string; text: string; status: "done" | "next" | "later"; hash?: string | null }[] = [
    { title: "In escrow", text: funded ? `Paid in ${day(funded.observedAt)}. Neither side can take it out alone.` : "The sponsor pays the reward into the escrow contract before the agreement opens.", status: funded ? "done" : "next", hash: funded?.txHash },
    { title: "Outcome final", text: review?.resolution ? "Nobody objected, so the result stands." : `After ${date(ends(terms, "challenge"))}, when nobody can object any more.`, status: review?.resolution ? "done" : funded ? "next" : "later" },
    { title: "Paid out", text: paid ? `It went to the winner ${day(paid.observedAt)}.` : "The contract sends it straight to the winner’s wallet.", status: paid ? "done" : "later", hash: paid?.txHash },
  ];
  return (
    <div className="payout" data-paid={paid ? true : undefined}>
      <article className="sheet receipt">
        <Seal print={terms.manifestHash} size={132} />
        <p className="receipt-sum"><Money reward={terms.reward} /></p>
        <h2>{paid ? "Paid to the winner" : funded ? "Waits in escrow" : "Not paid in yet"}</h2>
        <p>{paid ? terms.title : wins(terms)}</p>
        <ol>{steps.map(item => <li key={item.title} data-status={item.status}><Mark status={item.status === "done" ? "passed" : "waiting"} /><div><strong>{item.title}</strong><p>{item.text}</p>{item.hash && <span className="proof-print"><code title={item.hash}>{item.hash.slice(0, 14)}…{item.hash.slice(-6)}</code><Copy value={item.hash} /></span>}</div></li>)}</ol>
      </article>
      {paid && sent && winner ? <Got id={winner} title={role === "sponsor" ? "What you got" : "What was delivered"} files={sent.artifacts} /> : <section className="payout-else"><h2>If nobody settles it</h2><p>{terms.policies!.fallback.summary.split(". ").slice(0, 2).join(". ")}.</p><h2>Who can move the money</h2><p>Only the escrow contract, and only as the sealed terms say. Vector has no key to it.</p></section>}
    </div>
  );
}

/** The accepted work, ready to be used. */
function Got({ id, title, files }: { id: string; title: string; files: { name: string; sizeBytes: number }[] }) {
  const [name, setName] = useState(files[0].name), content = file(`${id}/${name}`), shown = files.find(item => item.name === name)!;
  function save() {
    const link = window.document.createElement("a");
    link.href = /^data:|^\//.test(content ?? "") ? content! : URL.createObjectURL(new Blob([content ?? ""])); link.download = name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return (
    <section className="got">
      <header><h2>{title}</h2>{files.length > 1 && <Switch label="Files" value={name} options={files.map(item => [item.name, item.name] as const)} onChange={setName} />}</header>
      <div className="sheet"><Delivered id={id} name={name} /></div>
      {content !== undefined && <div className="choices"><Button look="main" onClick={save}>Download {name}</Button><span className="small">{size(shown.sizeBytes)}, exactly as it was checked</span></div>}
    </section>
  );
}
