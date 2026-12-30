import { useEffect, useRef, useState, type FormEvent } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { replayCommands } from "@/lib/app-data/cli-commands";
import { PERSON } from "@/lib/app-data/course";
import { BASES, correctionText, finding, how, judgedOf, mayAskAgain, mayJudge, outputOf, proofOf, receiptOf, signOf, standingAgain, standingOf, unfinished, type Judged, type Said } from "@/lib/app-data/judge";
import { participantName } from "@/lib/app-data/participants";
import type { CorrectionBasis, SubmissionEvidenceView } from "@/lib/app-data/types";
import { count, day, lower, noun } from "@/lib/app-data/words";
import { changed, useDelivery } from "../../facts";
import { go, Link } from "../../route";
import { Code } from "../../ui/code";
import { Delivered } from "../../ui/delivered";
import { Evidence, Range } from "../../ui/evidence";
import { Button, Choose, Copy, Tray } from "../../ui/kit";
import { Failed, Loading } from "../../ui/sheet";
import { Head, Mark, Problem, Reason, short, useAct, type StageProps } from "./shared";

/** Before anything was delivered: what will be checked, and how. */
function Before({ task, onThread, phase, role }: StageProps) {
  const over = !["open", "awaiting-funding", "funding-unconfirmed"].includes(phase) && role !== null;
  return (
    <>
      <Head title={over ? "Nothing was checked" : "Nothing is checked yet"}>{over ? "Nobody delivered anything." : "When somebody delivers, Vector checks the work within minutes, by the same rules for everybody."}</Head>
      <ol className="needs">{task.criteria.map(item => <li key={item.id} onMouseEnter={() => onThread(item.id)} onMouseLeave={() => onThread(null)}><Mark status="waiting" /><div><p>{item.description}</p><small>{how(item)}</small></div></li>)}</ol>
    </>
  );
}

export function Checks(props: StageProps) {
  const { id, task, detail, role, review, entry, version, onThread } = props, entries = review?.candidates ?? [], shown = entries.find(item => item.id === entry) ?? entries.find(item => item.id === review?.ownSubmission) ?? entries.find(item => item.id === (review?.resolution ?? review?.current)?.winner) ?? entries[0];
  const versions = shown ? review!.revisions[shown.id] ?? [] : [], at = versions.find(item => item.id === version) ?? versions.at(-1), which = at?.id ?? shown?.id ?? null, latest = which === shown?.id;
  const [active, setActive] = useState<string | null>(null), [quick, setQuick] = useState(false), { data, error, again } = useDelivery(which, { every: quick ? 4000 : undefined }), delivery = data?.submission.id === which ? data : null;
  const judged = shown ? judgedOf(review!, shown, delivery, latest) : [], own = shown?.id === review?.ownSubmission && Boolean(shown), [one] = noun(task.deliverables), name = shown ? participantName(review!, shown.id) : "", subject = own ? `Your ${one}` : `The ${one} of ${name}`;
  const recorded = standingOf(judged, subject, review?.role ?? "participant"), checking = delivery?.verification?.status, stopped = latest && recorded.kind === "stopped";
  // What was recorded before the checks started again says nothing about how it stands now.
  const stands = stopped && (checking === "queued" || checking === "running") ? standingAgain(subject) : recorded, running = latest && stands.kind === "running";
  // While a check runs, the page looks again every few seconds.
  useEffect(() => { setQuick(running); }, [running]);
  // A new result changes the whole agreement, and not only this delivery.
  const before = useRef(checking);
  useEffect(() => { if (before.current && checking && before.current !== checking) changed(id); before.current = checking; }, [checking, id]);
  const light = (item: string | null) => { setActive(item); onThread(item); };
  if (!review || !shown) return <Before {...props} />;
  const receipt = delivery && receiptOf(delivery), best = review.selection.method === "best-measured" ? review.selection : null, found = Object.fromEntries(judged.map(item => [item.criterion.id, finding(item.criterion, receipt?.results.find(each => each.criterion === item.criterion.id), item.outcome?.status ?? "not-evaluated", best?.metric === item.criterion.id ? best.direction : undefined)]));
  const wrong = judged.find(item => item.outcome?.status === "failed" && item.criterion.method !== PERSON) ?? judged.find(item => found[item.criterion.id].places.length), several = task.deliverables.length > 1, asked = at?.changeRequest ?? delivery?.changeRequest;
  const sent = `${at && review.maxRevisions > 1 ? `Version ${at.revision}, sent` : "Sent"} ${day(at?.createdAt ?? shown.at)}${delivery?.agent ? ` by your agent ${delivery.agent}` : ""}.`;
  const goTo = (to: string) => go(`/agreements/${id}/checks?entry=${to}`, "none", true);
  return (
    <>
      <Head title={latest ? stands.title : `Version ${at!.revision} of ${lower(subject)}`} side={(entries.length > 1 || versions.length > 1) && <div className="choices">
        {versions.length > 1 && <Choose label="Which version" value={which!} options={versions.map(item => [item.id, item.id === shown.id ? `Version ${item.revision}, the last` : `Version ${item.revision}`] as const)} onChange={goTo} most={3} />}
        {entries.length > 1 && <Choose label="Whose delivery" value={shown.id} options={entries.map(item => [item.id, item.id === review.ownSubmission ? "You" : participantName(review, item.id)] as const)} onChange={goTo} />}</div>}>
        {latest ? `${stands.text} ${sent}` : `${sent} A newer version replaced it. It stays on record, but only the last one counts.`}</Head>
      {asked && <blockquote className="wrote"><p className="typed">{asked.message}</p><cite>{own ? "The sponsor asked you for this" : review.role === "sponsor" ? "You asked for this" : "The sponsor asked for this"}, {day(asked.createdAt)}{asked.criteria.length ? `, about ${asked.criteria.map(item => `“${task.criteria.find(each => each.id === item)?.description ?? item}”`).join(" and ")}` : ""}</cite></blockquote>}
      {delivery && (latest ? stopped : delivery.verification?.status === "unresolved") && <Stopped {...props} delivery={delivery} />}
      {error && !delivery ? <div className="sheet"><Failed error={error} again={again} /></div> : <Evidence active={active} ties={Object.fromEntries(judged.map(item => [item.criterion.id, found[item.criterion.id].places]))} layout={`${which}${delivery ? "" : "…"}`}
        left={<>
          <ol className="needs">{judged.map(item => <Need key={item.criterion.id} item={item} found={found[item.criterion.id]} lit={active === item.criterion.id} light={light} delivery={delivery} file={several ? item.criterion.deliverable : null} decide={latest && mayJudge(review, item.outcome) ? `/agreements/${id}/decision?entry=${shown.id}` : null} role={review.role} />)}</ol>
          {latest && mayAskAgain(review, shown) && <Ask key={shown.id} {...props} submissionId={shown.id} left={review.maxRevisions - (at?.revision ?? 1)} />}
          {own && latest && detail.entry?.canRevise && <div className="next-version"><p>Your agent sends the next version with this command. <Link className="inline" to={`/agreements/${id}/work`} move="none">Send it by hand</Link></p><Code value="vector work submit" /></div>}
        </>}
        right={delivery ? <Delivered key={which} taskId={id} delivery={delivery} start={wrong?.criterion.deliverable} others={review.role === "participant" ? [] : entries.filter(item => item.id !== shown.id).map(item => ({ id: item.id, name: participantName(review, item.id) }))} /> : <div className="delivered"><div className="sheet"><Loading lines={8} /></div></div>} />}
      {delivery && receipt && task.criteria.some(item => item.method !== PERSON) && <Proof key={which} {...props} delivery={delivery} />}
    </>
  );
}

const SAID: Record<Said["by"], [string, string]> = { sponsor: ["says the sponsor", "you said"], reviewer: ["says a reviewer, and that counts", "says a reviewer, and that counts"], silence: ["", ""] };
/** One requirement, what counts for it and why. */
function Need({ item: { criterion, status, outcome, said }, found, lit, light, delivery, file, decide, role }: { item: Judged; found: ReturnType<typeof finding>; lit: boolean; light: (id: string | null) => void; delivery: SubmissionEvidenceView | null; file: string | null; decide: string | null; role: "sponsor" | "reviewer" | "participant" }) {
  const person = criterion.method === PERSON, now = outcome?.status ?? "not-evaluated", printed = delivery ? outputOf(criterion.id, delivery) : null;
  return (
    <li data-status={now} data-lit={lit || undefined} onMouseEnter={() => light(criterion.id)} onMouseLeave={() => light(null)}>
      <Mark status={signOf(status)} />
      <div><p>{criterion.description}{file && <span className="need-file"> in {file}</span>}</p>
        {person && !said.length ? <small>{now === "pending-human-review" ? decide ? <Link className="inline" to={decide} move="none">Decide this</Link> : outcome?.escalated ? "Waits for a reviewer." : role === "sponsor" ? "Waits for you." : "Waits for the sponsor." : `${found.text}`}</small>
          : person ? said.map(each => <small key={each.by}>{each.by === "silence" ? <>{each.text}{decide && <> <Link className="inline" to={decide} move="none">Decide it yourself</Link></>}</> : <>{each.outcome === "passed" ? "Meets it" : "Does not meet it"}, {SAID[each.by][Number(role === "sponsor")]}: “{each.text}”</>}</small>)
          : <>{found.range && <Range {...found.range} />}{found.text && <small data-from={criterion.id}>{found.text}</small>}{!found.text && !found.range && <small>{how(criterion)}</small>}{outcome?.source === "reviewer" && <small>A reviewer decided this after an objection.</small>}</>}
        {!person && found.more.length > 0 && <More list={found.more} />}
        {printed && printed.lines.length > 0 && <details className="printed" open={now === "failed" && printed.lines.length < 13}><summary>What it printed</summary>{printed.hidden && <p>Only the sponsor and the reviewers see this, because it comes from hidden files.</p>}<pre tabIndex={0} aria-label={`What the check of “${criterion.description}” printed`}>{printed.lines.join("\n")}</pre></details>}
        {status === "contested" && <small>Somebody objects to this result.</small>}
      </div>
    </li>
  );
}
function More({ list }: { list: string[] }) {
  const items = <ul className="found-more">{list.map((item, index) => <li key={index}>{item}</li>)}</ul>;
  return list.length < 4 ? items : <details className="printed"><summary>All {list.length} that were recorded</summary>{items}</details>;
}

/** The checks ended without a result: whose problem that is, and what comes next. */
function Stopped({ id, delivery, review, say }: StageProps & { delivery: SubmissionEvidenceView }) {
  const { busy, error, act } = useAct(id, say), checks = delivery.verification;
  if (!checks) return null;
  const next = unfinished(checks, { replaced: Boolean(delivery.supersededBy), reviewed: review!.reviewed });
  return (
    <div className="stopped"><p>{next.text}</p>
      {next.again && <Button look="main" busy={busy !== null} onClick={() => void act("again", () => vectorApi.retryVerification(delivery.submission.id, "Asked for on the page after a technical failure."), "The checks run again.", true)}>Run the checks again</Button>}<Problem text={error} />
      {(checks.lastError || checks.guidance) && <details className="printed"><summary>For whoever runs this server</summary><p>{checks.guidance} Attempt {checks.roundAttempts} of {checks.maxRoundAttempts} in round {checks.round} of {checks.maxRounds}.</p>{checks.lastError && <pre tabIndex={0} aria-label="The last error">{checks.lastError}</pre>}</details>}
    </div>
  );
}

/** The sponsor says what a better version needs. Once for every version. */
function Ask({ id, task, submissionId, left, say }: StageProps & { submissionId: string; left: number }) {
  const [open, setOpen] = useState(false), [message, setMessage] = useState(""), [about, setAbout] = useState<string[]>([]), [tried, setTried] = useState(false), { busy, error, act } = useAct(id, say);
  const send = (event: FormEvent) => { event.preventDefault(); setTried(true); if (!short(message)) void act("ask", () => vectorApi.requestChanges(id, { submissionId, message: message.trim(), criteria: about }), "They can read it now.", true).then(done => { if (done) setOpen(false); }); };
  return (
    <div className="next-version"><p>They can still send {lower(count(left, "better version", "better versions"))} until {day(task.submissionDeadline)}.</p><Button onClick={() => setOpen(true)}>Say what to change</Button>
      <Tray open={open} onClose={() => setOpen(false)} title="What should they change?">
        <form className="fields" onSubmit={send}>
          <Reason label="Your request" value={message} onChange={setMessage} tried={tried} rows={6} most={4000} hint="Only this person, you and the reviewers read it. You can ask once for each version." />
          <fieldset className="ticks"><legend>What is it about? You may leave this open.</legend>{task.criteria.map(item => <label key={item.id}><input type="checkbox" checked={about.includes(item.id)} onChange={event => setAbout(from => event.target.checked ? [...from, item.id] : from.filter(each => each !== item.id))} /><span>{item.description}</span></label>)}</fieldset>
          <Problem text={error} /><div className="tray-actions"><Button type="submit" look="main" busy={busy !== null}>Send it</Button></div>
        </form>
      </Tray>
    </div>
  );
}

/** Where a result comes from, step by step, each with the fingerprint that proves it, and how to repeat it. */
function Proof(props: StageProps & { delivery: SubmissionEvidenceView }) {
  const { delivery, review, say } = props, receipt = receiptOf(delivery)!, { id } = delivery.submission, commands = replayCommands(id).replace("EXPECTED_ROOT", receipt.evidenceHash), checks = delivery.verification, runs = checks?.attempts ?? [], [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setError(null);
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(await vectorApi.exportEvidenceBundle(id), null, 2)], { type: "application/json" })), link = document.createElement("a");
      link.href = url; link.download = `vector-evidence-${id.slice(0, 10)}.json`; document.body.append(link); link.click(); link.remove(); URL.revokeObjectURL(url); say("The evidence is on your computer.", true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "The evidence could not be downloaded."); } finally { setBusy(false); }
  };
  return (
    <section className="proof" aria-labelledby="proof-title">
      <header><h3 id="proof-title">How this was checked</h3><p>Anybody with access can repeat it on their own computer and must get the same result.</p></header>
      <ol>{proofOf(receipt).map(({ title, text, print }) => <li key={title}><strong>{title}</strong><span>{text}</span>{print && <span className="proof-print"><code title={print}>{print.slice(0, 12)}</code><Copy value={print} /></span>}</li>)}</ol>
      <Code title="Repeat it yourself" value={commands} />
      <div className="take"><button type="button" className="inline" disabled={busy} onClick={() => void save()}>{busy ? "Collecting the evidence…" : "Download the evidence"}</button>{review?.actions.correct && <Correct {...props} />}</div><Problem text={error} />
      {receipt.limitations && receipt.limitations.length > 0 && <details><summary>What this check does not prove</summary><ul>{receipt.limitations.map(item => <li key={item}>{item}</li>)}</ul></details>}
      {(runs.length > 1 || Boolean(checks?.corrections?.length)) && <details open={Boolean(checks?.corrections?.length)}><summary>Every time it was checked</summary><ol className="runs">{runs.map((run, index) => <li key={index}><span>{day(run.finishedAt ?? run.startedAt)}</span><span>{run.invalidated ? "Set aside" : run.current ? "This one counts" : run.outcome === "evaluated" ? "Finished" : "Did not finish"}{run.diagnostic && <small>{run.diagnostic}</small>}</span>{run.evidenceHash && <code title={run.evidenceHash}>{run.evidenceHash.slice(0, 12)}</code>}</li>)}</ol>
        {checks?.corrections?.map(item => <p key={item.sequence}>{correctionText(item)} “{item.reason}”</p>)}</details>}
    </section>
  );
}

/** For a reviewer: evidence that is demonstrably wrong is set aside, also when nobody objected. Nobody can set a result. */
function Correct({ id, delivery, say }: StageProps & { delivery: SubmissionEvidenceView }) {
  const [open, setOpen] = useState(false), [basis, setBasis] = useState<CorrectionBasis | null>(null), [next, setNext] = useState<"re-execute" | "unrecoverable">("re-execute"), [reason, setReason] = useState(""), [tried, setTried] = useState(false), { busy, error, act } = useAct(id, say);
  const send = (event: FormEvent) => { event.preventDefault(); setTried(true); if (basis && !short(reason)) void act("correct", () => vectorApi.correctVerification(id, { submissionId: delivery.submission.id, disposition: next, basis, reason: reason.trim() }), next === "re-execute" ? "The check runs again." : "It stays without a result.").then(done => { if (done) setOpen(false); }); };
  return (
    <><button type="button" className="inline" onClick={() => setOpen(true)}>The check itself is wrong</button>
      <Tray open={open} onClose={() => setOpen(false)} title="What is wrong with the check?">
        <form className="fields" onSubmit={send}>
          <p className="tray-text">Only for a result that others can see is wrong, also when nobody objected. The old one stays on record. You cannot set the new one: the check does.</p>
          <fieldset className="either-list"><legend className="sr">What is wrong</legend>{(Object.entries(BASES) as [CorrectionBasis, string][]).map(([key, text]) => <label key={key}><input type="radio" name="basis" checked={basis === key} onChange={() => setBasis(key)} /><span>{text}</span></label>)}</fieldset>{tried && !basis && <p className="problem" role="alert">Choose what is wrong.</p>}
          <fieldset className="either-list"><legend>What should happen?</legend><label><input type="radio" name="next" checked={next === "re-execute"} onChange={() => setNext("re-execute")} /><span>The check runs again on the same files.</span></label><label><input type="radio" name="next" checked={next === "unrecoverable"} onChange={() => setNext("unrecoverable")} /><span>Nothing. No correct result can be made, so there is none.</span></label></fieldset>
          <Reason label="How can others see that it is wrong?" value={reason} onChange={setReason} tried={tried} rows={5} />
          <Problem text={error} /><div className="tray-actions"><Button type="submit" look="main" busy={busy !== null}>Set the result aside</Button></div>
        </form>
      </Tray></>
  );
}

