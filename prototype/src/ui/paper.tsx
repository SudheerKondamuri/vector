import type { Terms } from "../data";
import { how, PERSON, wins } from "../lib/judge";
import { full } from "../lib/say";
import { Seal } from "./seal";

export const ends = (terms: Terms, stage: string) => terms.schedule.find(item => item.stage === stage)?.endsAt ?? "";

/** The text that everybody signs up to, in the order in which people ask: why, what, how it is judged, what it pays, by when. */
export function Paper({ terms, peek, print = terms.manifestHash }: { terms: Terms; peek?: boolean; /** Another seal while somebody tries what a changed letter does. */ print?: string }) {
  const policies = terms.policies!;
  const dates: [string, string][] = [["Deliver by", ends(terms, "submission")], ...(terms.mode === "automatic" ? [] : [["The sponsor decides by", ends(terms, "sponsor-review")] as [string, string]]), ["Object by", ends(terms, "challenge")], ...(policies.settlement.reviewed === false ? [] : [["A reviewer rules by", ends(terms, "primary")] as [string, string]])];
  return (
    <article className="sheet contract">
      <div className="contract-seal" data-other={print !== terms.manifestHash || undefined}><Seal print={print} size={peek ? 84 : 116} wires={5} /></div>
      <h2 data-place="paper">{terms.title}</h2>
      {terms.objective.split("\n\n").map(part => <p key={part} className="contract-why">{part}</p>)}
      <section><h3>Limits</h3><div>{terms.scope.split("\n\n").map(part => <p key={part}>{part}</p>)}</div></section>
      <section><h3>What to deliver</h3><ul className="contract-files">{terms.deliverables.map(item => <li key={item.name}><code>{item.name === "changes" ? "Changed files" : item.name}</code><span>{item.format === "change-set" ? "in the attached project" : item.format === "markdown" ? "a text" : item.format === "file" ? "one file" : item.format.toUpperCase()}</span></li>)}</ul></section>
      <section><h3>What good work is</h3><ol className="contract-needs">{terms.criteria.map(item => <li key={item.id} data-person={item.method === PERSON || undefined}><p>{item.description}</p><small>{how(item)}</small></li>)}</ol></section>
      <section><h3>Who wins</h3><div><p>{wins(terms)}{terms.selection.rules && ` ${terms.selection.rules}`}</p></div></section>
      <section><h3>What it pays</h3><div><p><strong>{terms.reward.display}</strong> for one result. {terms.status === "unfunded" ? "The sponsor pays it into escrow before the agreement opens." : terms.status === "settled" ? "It has been paid out." : "The money is already in escrow, and the sponsor cannot take it back early."}</p></div></section>
      <section><h3>When</h3><dl className="contract-dates">{dates.map(([label, iso]) => <div key={label}><dt>{label}</dt><dd><time dateTime={iso}>{full(iso)}</time></dd></div>)}</dl></section>
      {!peek && <details><summary>Every rule in full</summary><h4>Taking part</h4><p>{policies.participation.summary}</p><h4>Deciding and paying</h4><p>{policies.settlement.summary}</p><h4>If nobody settles it</h4><p>{policies.fallback.summary}</p><h4>What you should know</h4><ul>{policies.fallback.limitations.map(item => <li key={item}>{item}</li>)}</ul></details>}
    </article>
  );
}
