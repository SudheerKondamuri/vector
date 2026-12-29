import type { Terms } from "../data";
import { how, wins } from "../lib/judge";
import { full } from "../lib/say";

export const ends = (terms: Terms, stage: string) => terms.schedule.find(item => item.stage === stage)?.endsAt ?? "";

/** The text that everybody signs up to, in the order in which people ask: why, what, how it is judged, what it pays, by when. */
export function Paper({ terms, peek }: { terms: Terms; peek?: boolean }) {
  const policies = terms.policies!;
  const dates: [string, string][] = [["Deliver by", ends(terms, "submission")], ...(terms.mode === "automatic" ? [] : [["The sponsor decides by", ends(terms, "sponsor-review")] as [string, string]]), ["Object by", ends(terms, "challenge")], ...(policies.settlement.reviewed === false ? [] : [["A reviewer rules by", ends(terms, "primary")] as [string, string]])];
  return (
    <article className="sheet agreement-text" data-grow={`paper@${terms.id}`}>
      <h2 data-place="paper">{terms.title}</h2>
      {terms.objective.split("\n\n").map(part => <p key={part} className="lead">{part}</p>)}
      <h3>Limits</h3>{terms.scope.split("\n\n").map(part => <p key={part}>{part}</p>)}
      <h3>What to deliver</h3><ul className="files">{terms.deliverables.map(item => <li key={item.name}><code>{item.name === "changes" ? "Changed files" : item.name}</code><span>{item.format === "change-set" ? "in the attached project" : item.format === "markdown" ? "a text" : item.format === "file" ? "one file" : item.format.toUpperCase()}</span></li>)}</ul>
      <h3>What good work is</h3><ol className="needs">{terms.criteria.map(item => <li key={item.id}><p>{item.description}</p><small>{how(item)}</small></li>)}</ol>
      <h3>Who wins</h3><p>{wins(terms)}{terms.selection.rules && ` ${terms.selection.rules}`}</p>
      <h3>What it pays</h3><p>{terms.reward.display} for one result. {terms.status === "unfunded" ? "The sponsor pays it into escrow before the task opens." : terms.status === "settled" ? "It has been paid out." : "The money is already in escrow, and the sponsor cannot take it back early."}</p>
      <h3>When</h3><dl className="dates">{dates.map(([label, iso]) => <div key={label}><dt>{label}</dt><dd><time dateTime={iso}>{full(iso)}</time></dd></div>)}</dl>
      {!peek && <details><summary>Every rule in full</summary><h4>Taking part</h4><p>{policies.participation.summary}</p><h4>Deciding and paying</h4><p>{policies.settlement.summary}</p><h4>If nobody settles it</h4><p>{policies.fallback.summary}</p><h4>What you should know</h4><ul>{policies.fallback.limitations.map(item => <li key={item}>{item}</li>)}</ul></details>}
    </article>
  );
}
