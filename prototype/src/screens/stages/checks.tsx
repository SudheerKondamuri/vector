import { useState } from "react";
import { participantName } from "@/lib/app-data/participants";
import { useStore, type Receipt } from "../../data";
import { finding, how, PERSON, state, verdict } from "../../lib/judge";
import { count, day, lower, noun } from "../../lib/say";
import { go } from "../../router";
import { Evidence, Range } from "../../ui/evidence";
import { Copy, Switch } from "../../ui/kit";
import { Change, Delivered } from "../../ui/sheet";
import { Head, Mark, type StageProps } from "./shared";

export const saidBy = ({ person, id }: Pick<StageProps, "person" | "id">, submission: string, criterion: string) => person.reviews[id].audit?.decisions.find(item => item.kind === "sponsor-assessment" && item.subject === `${submission}/${criterion}`)?.reason ?? null;

export function Checks(props: StageProps) {
  const { id, terms, person, role, entry, onThread } = props, store = useStore(), review = person.reviews[id], entries = review?.candidates ?? [], [active, setActive] = useState<string | null>(null), [name, setName] = useState("");
  const shown = entries.find(item => item.id === entry) ?? entries.find(item => item.id === review?.ownSubmission) ?? entries[0], sent = shown && person.submissions[shown.id];
  const light = (which: string | null) => { setActive(which); onThread(which); };
  if (!shown || !sent) return <>{store.sent[id] ? <Head title="Your work is being checked">The result comes within minutes, by the same rules for everybody. <span className="stand-in">The check itself does not run in this prototype</span></Head> : <Head title="Nothing is checked yet">When somebody delivers, Vector checks the work within minutes, by the same rules for everybody.</Head>}<ol className="needs">{terms.criteria.map(item => <li key={item.id} onMouseEnter={() => onThread(item.id)} onMouseLeave={() => onThread(null)}><Mark status="waiting" /><div><p>{item.description}</p><small>{how(item)}</small></div></li>)}</ol></>;
  const receipt = sent.receipts.at(-1), files = sent.changes?.length ? sent.changes.map(item => item.path) : sent.artifacts.map(item => item.name), shownFile = files.includes(name) ? name : files.find(item => /\.md$/.test(item)) ?? files[0];
  const own = shown.id === review.ownSubmission, broken = shown.outcomes.filter(item => item.status === "failed"), failed = broken.length, refused = failed > 0 && broken.every(item => terms.criteria.find(each => each.id === item.criterion)?.method === PERSON), open = shown.outcomes.filter(item => item.status !== "passed" && item.status !== "failed").length;
  const ties = Object.fromEntries(terms.criteria.filter(item => item.deliverable === shownFile).map(item => [item.id, finding(item, receipt?.results.find(each => each.criterion === item.id), state(shown, item.id)).places]));
  const [one] = noun(terms), subject = own ? `Your ${one}` : `The ${one} of ${participantName(review, shown.id)}`;
  return (
    <>
      <Head title={refused ? `${role === "sponsor" ? "You reject" : "The sponsor rejects"} ${lower(subject)}` : failed ? `${subject} fails ${lower(count(failed, "requirement"))}` : open ? `${subject} passes the automatic checks` : `${subject} meets every requirement`}
        side={entries.length > 1 && <Switch label="Whose delivery" value={shown.id} options={entries.map(item => [item.id, item.id === review.ownSubmission ? "You" : participantName(review, item.id)] as const)} onChange={which => go(`/agreements/${id}/checks?entry=${which}`, "none", true)} />}>
        {failed && own && (terms.policies?.participation.maxRevisions ?? 1) > sent.submission.revision ? `Version ${sent.submission.revision}, sent ${day(sent.submission.createdAt)}. The next version replaces it, and only the last one counts.` : refused ? `It passes the automatic checks. ${count(failed, "requirement is", "requirements are")} not met in the eyes of ${role === "sponsor" ? "you, and you said" : "the sponsor, who said"} why.` : open ? `${count(open, "requirement needs", "requirements need")} a person.` : `Checked ${day(sent.submission.createdAt)}.`}</Head>
      <Evidence active={active} ties={ties} layout={`${shown.id}${shownFile}`}
        left={<><ol className="needs">{terms.criteria.map(item => {
          const status = state(shown, item.id), found = finding(item, receipt?.results.find(each => each.criterion === item.id), status), byPerson = item.method === PERSON, said = byPerson ? saidBy(props, shown.id, item.id) : null;
          return <li key={item.id} data-status={status} data-lit={active === item.id || undefined} onMouseEnter={() => light(item.id)} onMouseLeave={() => light(null)}><Mark status={status} /><div><p>{item.description}</p>
            {byPerson ? <small>{said ? `“${said}”` : status === "passed" || status === "failed" ? `The sponsor says: ${lower(verdict(status))}.` : "Waits for the sponsor."}</small> : <>{found.range && <Range {...found.range} />}{found.text && <small data-from={item.id}>{found.text}</small>}</>}</div></li>;
        })}</ol>
          {failed > 0 && own && <div className="next-version"><p>Your agent sends the next version with this command.</p><div className="code" data-one=""><pre tabIndex={0}>vector work submit</pre><Copy value="vector work submit" /></div></div>}</>}
        right={<div className="delivered">{files.length > 1 && <Switch label="Delivered files" value={shownFile} options={files.map(item => [item, item] as const)} onChange={setName} />}<div className="sheet" data-code={sent.changes?.length ? true : undefined} data-picture={/\.png$/.test(shownFile) || undefined}>{sent.changes?.length ? <><h3>{shownFile}</h3><Change id={shown.id} path={shownFile} /></> : <Delivered id={shown.id} name={shownFile} />}</div></div>} />
      {receipt && <Provenance receipt={receipt} id={shown.id} />}
    </>
  );
}

/** Where a result comes from, step by step, each with the fingerprint that proves it. */
function Provenance({ receipt, id }: { receipt: Receipt; id: string }) {
  const steps = [["The delivered files", "exactly as they came in", receipt.bundleHash], [`Vector’s evaluator ${receipt.evaluator.version}`, "the version that the terms name", receipt.evaluator.digest], [receipt.environment.isolation ? "A sealed sandbox" : "A separate process", `${receipt.environment.isolation ? "without a network, " : ""}Node.js ${receipt.environment.runtime.replace(/^v/, "")}`, null], ["This result", receipt.hidden.length ? `${receipt.hidden.join(", ")} stays hidden until the end` : "nothing in it was hidden", receipt.evidenceHash]] as const;
  return (
    <section className="proof" aria-labelledby="proof-title">
      <header><h3 id="proof-title">How this was checked</h3><p>Anybody with access can repeat it on their own computer and must get the same fingerprint.</p></header>
      <ol>{steps.map(([title, text, print]) => <li key={title}><strong>{title}</strong><span>{text}</span>{print ? <span className="proof-print"><code title={print}>{print.slice(0, 12)}</code><Copy value={print} /></span> : null}</li>)}</ol>
      <div className="code"><header><span>Repeat it yourself</span><Copy value={`vector evidence export ${id}`} /></header><pre tabIndex={0}>{`vector evidence export ${id}`}</pre></div>
      {receipt.limitations.length > 0 && <details><summary>What this check does not prove</summary><ul>{receipt.limitations.map(item => <li key={item}>{item}</li>)}</ul></details>}
    </section>
  );
}
