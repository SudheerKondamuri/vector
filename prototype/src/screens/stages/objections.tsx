import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { participantName } from "@/lib/app-data/participants";
import { document, file, set, useStore } from "../../data";
import { numbers } from "../../lib/judge";
import { count, date, day } from "../../lib/say";
import { Button } from "../../ui/kit";
import { ends } from "../../ui/paper";
import { Delivered } from "../../ui/sheet";
import { saidBy } from "./checks";
import { Head, Mark, Reason, short, type StageProps } from "./shared";

/** Whether a number that is not in the count can be calculated from one line of it, with the numbers that the objection names. Plain arithmetic, no opinion. */
function comesFrom(number: string, tables: ReturnType<typeof document>[], said: string[]) {
  const goal = Number(number);
  for (const table of tables) if (table?.kind === "table") for (const row of table.rows) {
    const values = row.slice(1).map(Number).filter(Number.isFinite);
    for (const a of values) for (const b of values) if (a > b && a !== goal && b !== goal) { if (a - b === goal) return `${a} − ${b}, ${row[0]}`; const more = said.map(Number).find(c => c > 0 && ![a, b, goal].includes(c) && a - b + c === goal); if (more) return `${a} − ${b} + ${more}, ${row[0]}`; }
  }
  return null;
}

/** Two people read the same requirement differently. Both sides, the numbers they name, and where each number stands. */
export function Objections(props: StageProps) {
  const { id, terms, person, role, say } = props, store = useStore(), review = person.reviews[id], dispute = review?.disputes[0], [outcome, setOutcome] = useState<"upheld" | "dismissed" | null>(null), [reason, setReason] = useState(""), [tried, setTried] = useState(false), [traced, setTraced] = useState<string | null>(null);
  const until = ends(terms, "challenge"), reviewed = terms.policies?.settlement.reviewed !== false, said = dispute ? saidBy(props, dispute.submissionId, dispute.criterion ?? "") ?? "" : "", report = terms.deliverables[0].name, inputs = (person.materials[id] ?? terms.materials ?? []).filter(item => /\.csv$/.test(item.name));
  const table = useMemo(() => {
    if (!dispute) return [];
    const places = [said, dispute.reason, file(`${dispute.submissionId}/${report}`) ?? "", inputs.map(item => { const table = document(`${id}/${item.name}`); return table?.kind === "table" ? table.rows.flat().join(" ") : ""; }).join(" "), terms.scope].map(text => { const found = new Map<string, number>(); for (const match of text.matchAll(/\d+(?:[.,]\d+)?/g)) found.set(match[0], (found.get(match[0]) ?? 0) + 1); return found; });
    return [...new Set([...numbers(said), ...numbers(dispute.reason)])].map(number => ({ number, in: places.map(place => place.get(number) ?? 0) })).sort((a, b) => Number(b.in[0] > 0 && b.in[1] > 0) - Number(a.in[0] > 0 && a.in[1] > 0) || b.in[0] - a.in[0]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- recorded texts never change
  }, [dispute, said, id]);
  const from = useMemo(() => new Map(dispute ? table.filter(item => !item.in[4]).map(item => [item.number, comesFrom(item.number, inputs.map(each => document(`${id}/${each.name}`)), [...numbers(dispute.reason)])] as const) : []), [dispute, table, id]); // eslint-disable-line react-hooks/exhaustive-deps -- as above
  const ruling = review !== undefined && !["submission", "sponsor-review", "challenge", "unresolved"].includes(review.stage);
  if (!dispute) return (
    <>
      <Head title={review?.resolution ? "Nobody objected" : ruling ? "Somebody objects" : "Nobody has objected"}>{review?.resolution ? "The outcome is final." : ruling ? `It is not about your work. A reviewer who is not involved reads both sides and rules by ${day(ends(terms, "primary"))}. Until then nothing is final.` : `Everybody who takes part can object until ${date(until)}. ${reviewed ? "Then a reviewer who is not involved reads both sides and rules." : "Then the check runs once more, and that result stands."}`}</Head>
      {!review?.resolution && !ruling && <ol className="rules"><li><strong>What one can object to</strong><p>A rejection, the winner, or a check of one’s own work.</p></li><li><strong>How it goes</strong><p>Both sides write down their reasons. The reviewer sees the same work and the same checks as everybody else.</p></li><li><strong>If no reviewer answers</strong><p>The objection lapses and the result stands. The terms say so from the start.</p></li></ol>}
    </>
  );
  const name = participantName(review, dispute.submissionId), criterion = terms.criteria.find(item => item.id === dispute.criterion), mine = role === "reviewer" && review.activeReviewer && !dispute.outcome, named = new Set(table.map(item => item.number));
  const mark = (text: string): ReactNode => text.split(/(\d+(?:[.,]\d+)?)/).map((part, index) => index % 2 && named.has(part) ? <mark key={index} data-on={traced === part || undefined} onMouseEnter={() => setTraced(part)} onMouseLeave={() => setTraced(null)}>{part}</mark> : part);
  function rule(event: FormEvent) {
    event.preventDefault(); setTried(true);
    if (!outcome || short(reason)) return;
    set({ ruled: { ...store.ruled, [dispute.id]: { outcome, reason: reason.trim() } } }); say("Your ruling is recorded.", true);
  }
  return (
    <>
      <h2 className="sr">What both sides say</h2>
      <div className="faces" data-outcome={dispute.outcome ?? undefined}>
        <figure><figcaption>The sponsor rejects it</figcaption><blockquote>{mark(said)}</blockquote></figure>
        <div className="faces-need"><Mark status={dispute.outcome === "upheld" ? "passed" : dispute.outcome ? "failed" : "contested"} big /><p>{criterion?.description}</p></div>
        <figure><figcaption>{name} objects</figcaption><blockquote>{mark(dispute.reason)}</blockquote></figure>
      </div>
      {dispute.outcome && <div className="ruled"><h2>{dispute.outcome === "upheld" ? "The objection is right." : "The rejection stands."}</h2><p>“{dispute.ruling}”</p></div>}
      <div className="case">
        <div className="case-file"><h3>The report they talk about</h3><div className="sheet"><Delivered id={dispute.submissionId} name={report} mark={mark} /></div></div>
        <div className="case-side">
          {mine && <form className="ruling" onSubmit={rule}><h3>Your ruling</h3>
            <div className="either" role="radiogroup" aria-label="Your ruling">{([["dismissed", "The rejection stands", "The report cannot win."], ["upheld", "The objection is right", "The requirement counts as met."]] as const).map(([value, label, more]) => <button key={value} type="button" role="radio" aria-checked={outcome === value} onClick={() => setOutcome(value)}><strong>{label}</strong><small>{more}</small></button>)}</div>
            {tried && !outcome && <p className="small" role="alert">Choose one of the two.</p>}
            <Reason label="Why?" value={reason} onChange={setReason} tried={tried} hint={`Both sides read it. Rule by ${day(ends(terms, "primary"))}.`} /><Button type="submit" look="main">Rule on it</Button></form>}
          {!mine && !dispute.outcome && <p className="case-wait">{role === "sponsor" ? "You wrote down your reason. Now a reviewer who is not involved decides." : "A reviewer who is not involved decides."} They have until {day(ends(terms, "primary"))}.</p>}
          {table.length > 0 && <div className="traces"><h3>Where their numbers stand</h3><table><thead><tr><td /><th scope="col">Sponsor</th><th scope="col">{name}</th><th scope="col">Report</th><th scope="col">Count</th><th scope="col">Terms</th></tr></thead>
            <tbody>{table.map(item => <tr key={item.number} data-on={traced === item.number || undefined} onMouseEnter={() => setTraced(item.number)} onMouseLeave={() => setTraced(null)}><th scope="row">{item.number}{from.get(item.number) && <small>{from.get(item.number)}</small>}</th>{item.in.map((times, at) => <td key={at} data-in={times ? ["Sponsor", name, "Report", "Count", "Terms"][at] : undefined}>{times ? <><i aria-hidden="true" data-many={times > 1 || undefined} /><span className="sr">{count(times, "time")}</span></> : <span className="sr">no</span>}</td>)}</tr>)}</tbody></table></div>}
          {inputs.map(item => <div key={item.id}><h3>The count it starts from</h3><div className="sheet sheet-small">{document(`${id}/${item.name}`) && <Delivered id={id} name={item.name} mark={mark} />}</div></div>)}
        </div>
      </div>
    </>
  );
}
