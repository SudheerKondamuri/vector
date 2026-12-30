import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { readAside, readableKind } from "@/lib/app-data/aside";
import { vectorApi } from "@/lib/app-data/client";
import { PERSON } from "@/lib/app-data/course";
import { contestedOf, whereabouts, whom, writtenOf } from "@/lib/app-data/decide";
import { BASES, endOf, finding, receiptOf } from "@/lib/app-data/judge";
import { useLive } from "@/lib/app-data/live";
import { isPicture } from "@/lib/app-data/pictures";
import { contestable, type Contestable } from "@/lib/app-data/participants";
import type { CorrectionBasis, DisputeRecord, ReviewView } from "@/lib/app-data/types";
import { artifactUrl, materialUrl, readText } from "@/lib/app-data/work";
import { count, day, list, noun } from "@/lib/app-data/words";
import { useDelivery } from "../../facts";
import { Link } from "../../route";
import { isPacked } from "../../ui/files";
import { Button, Choose, Pick, Tray } from "../../ui/kit";
import { Delivered } from "../../ui/delivered";
import { Failed, FileSheet, Loading, type FileAt } from "../../ui/sheet";
import { Head, Mark, Problem, Reason, short, useAct, type StageProps } from "./shared";

const isOpen = (item: DisputeRecord) => !item.outcome && !item.lapsed;
/** Until when somebody can rule: the reviewer whose turn it is, or the first one while the objections are still open. */
const rulingBy = (review: ReviewView) => review.reviewersActUntil ?? endOf(review, ["challenge", "sponsor-review", "submission"].includes(review.stage) ? "primary" : review.stage);
const BASIS = Object.entries(BASES) as [CorrectionBasis, string][];

/** Two people read the same requirement differently. Both sides, the numbers they name, and where each number stands. */
export function Objections(props: StageProps) {
  const { review, task, phase } = props, [chosen, setChosen] = useState<string | null>(null);
  if (!review?.disputes.length) return <Quiet {...props} />;
  const { disputes, actions } = review, turn = (item: DisputeRecord) => isOpen(item) && (actions.rule || (actions.counter && !item.counterargument)), shown = disputes.find(item => item.id === chosen) ?? disputes.find(turn) ?? disputes.find(isOpen) ?? disputes[0];
  const label = (item: DisputeRecord) => { const about = contestedOf(review, item); return `${about.criterion ? `${about.who}: ${about.text}` : about.text}${isOpen(item) ? "" : ", decided"}`; };
  return (
    <>
      {disputes.length > 1 && <div className="turns"><p>{count(disputes.length, "objection")}</p><Choose label="Which objection" value={shown.id} options={disputes.map((item, index) => [item.id, `${index + 1}. ${label(item)}`] as const)} onChange={setChosen} most={1} /></div>}
      <Case key={shown.id} {...props} review={review} dispute={shown} />
      {review.actions.challenge && contestable(review).length > 0 && <Another {...props} review={review} />}
      {phase === "resolved" && !isOpen(shown) && <p className="small">The outcome is final. {task.reward.display} can be paid now.</p>}
    </>
  );
}

/** Nobody objected, or nobody can yet. */
function Quiet(props: StageProps) {
  const { review, task, role } = props, until = endOf(task, "challenge"), from = endOf(task, task.mode === "automatic" && task.selection.method !== "sponsor-choice" ? "submission" : "sponsor-review"), reviewed = task.policies?.settlement.reviewed !== false, lapses = task.policies?.settlement.id === "standing-outcome@1", [one] = noun(task.deliverables);
  const stage = review?.stage ?? "submission", early = stage === "submission" || stage === "sponsor-review", mine = role === "participant" && review?.actions.challenge, choices = review && mine ? contestable(review) : [];
  if (mine && review && choices.length) return <><Head title="Is a result wrong?">{reviewed ? "Say what is wrong and where others can see it. The sponsor can answer, and a reviewer who is not involved decides." : "Say what is wrong. This agreement has no reviewers: the check runs once more on the same files, and that result stands."} You can do this until {day(until!)}.</Head><Objecting {...props} review={review} choices={choices} /></>;
  const over = Boolean(review) && !early && stage !== "challenge";
  return (
    <>
      <Head title={over ? role === "participant" ? "The time for objections is over" : "Nobody objected" : early ? "Objections come after the decision" : mine ? "There is nothing to object to" : "Nobody has objected"}>{over ? role === "participant" ? "You did not object." : "The results stand as they are." : mine ? `Your ${one} meets every requirement and is ahead.` : `Everybody who delivered can object${early && from ? ` from ${day(from)}` : ""} until ${day(until!)}. ${reviewed ? "Then a reviewer who is not involved reads both sides and rules." : "Then the check runs once more, and that result stands."}`}</Head>
      {!over && <ol className="rules"><li><strong>What one can object to</strong><p>{reviewed ? "A rejection, the winner, or a check of one’s own work." : "An automatic check of one’s own work, once."}</p></li><li><strong>How it goes</strong><p>{reviewed ? "Both sides write down their reasons. The reviewer sees the same work and the same checks as everybody else." : "Nobody decides. The same check runs again on the same files, and the new result counts."}</p></li>
        {reviewed && <li><strong>If no reviewer answers</strong><p>{lapses ? "The objection lapses and the result stands. The terms say so from the start." : `Then nobody can settle the agreement, and the reward can go back to the sponsor${task.policies ? ` from ${day(task.policies.fallback.availableAt)}` : ""}.`}</p></li>}</ol>}
    </>
  );
}

function Case(props: StageProps & { review: ReviewView; dispute: DisputeRecord }) {
  const { id, task, review, dispute, say } = props, about = contestedOf(review, dispute), criterion = task.criteria.find(item => item.id === about.criterion), viewer = review.role, own = dispute.submissionId === review.ownSubmission, [one] = noun(task.deliverables), [traced, setTraced] = useState<string | null>(null);
  // A participant sees only their own files, and of the others what people wrote.
  const target = about.submissionId && (viewer !== "participant" || about.submissionId === review.ownSubmission) ? about.submissionId : null, { data: delivery, error: lost, again } = useDelivery(target), open = isOpen(dispute), until = rulingBy(review);
  const words = about.submissionId ? writtenOf(review, about.submissionId).find(item => item.criterion === about.criterion && item.by === "sponsor")?.text : undefined, lead = review.leading?.submissionId === about.submissionId ? review.leading : null;
  const found = about.automatic && criterion && delivery ? finding(criterion, delivery.receipts.length ? delivery.receipts.at(-1)!.results.find(item => item.criterion === about.criterion) : undefined, "failed") : null;
  const sponsor = about.result === "chosen" ? review.nomination?.reason ?? lead?.chosen?.reason ?? "" : about.automatic ? found?.text || "The check failed." : words ?? lead?.decisions.find(item => item.criterion === about.criterion)?.reason ?? "The sponsor did not decide in time. By the agreement that counts as met.";
  const side = about.automatic ? "The check fails it" : about.result === "chosen" ? "The sponsor chooses it" : about.result === "passed" ? "The sponsor accepts it" : "The sponsor rejects it", objector = own ? "You object" : `${whom(review, dispute.submissionId)} objects`;
  // Texts that the two sides can be compared with.
  const file = criterion && task.deliverables.find(item => item.name === criterion.deliverable), text = target && file && file.format !== "change-set" && !isPicture(file.name) && !isPacked(file.name) ? { url: artifactUrl(target, file.name), name: file.name, format: file.format, sizeBytes: delivery?.artifacts.find(item => item.name === file.name)?.sizeBytes ?? 0 } : null;
  const inputs = useMemo(() => (task.materials ?? []).filter(item => !item.repository && Boolean(readableKind(item.name, item.format)) && item.sizeBytes <= 512 * 1024).slice(0, 2).map((item): FileAt => ({ url: materialUrl(id, item.id), name: item.name, format: item.format, sizeBytes: item.sizeBytes })), [task.materials, id]);
  const read = [...(text && delivery ? [text] : []), ...inputs], { data: files } = useLive(read.length ? `texts:${read.map(item => item.url).join(" ")}` : null, () => Promise.all(read.map(async each => { const got = await readText(each.url, each.sizeBytes), kind = readableKind(each.name, each.format); return "reason" in got ? null : { name: each.name, given: each !== text, text: got.text, kind, rows: kind === "table" ? ((table => table?.kind === "table" ? table.rows : [])(await readAside("table", got.text))) : [] }; })), { fresh: Infinity });
  const answer = dispute.counterargument;
  // Without the work that they talk about, it would look as if no number stood there.
  const whole = (!target || delivery) && (files || !read.length);
  const { names, traces } = useMemo(() => whole ? whereabouts([`${sponsor} ${answer ?? ""}`, dispute.reason], files ?? [], `${task.objective} ${task.scope}`) : { names: [], traces: [] }, [whole, files, sponsor, answer, dispute.reason, task.objective, task.scope]), places = [side.startsWith("The check") ? "Check" : "Sponsor", own ? "You" : whom(review, dispute.submissionId), ...names, "Terms"], named = useMemo(() => new Set(traces.map(item => item.number)), [traces]);
  const mark = (words: string): ReactNode => words.split(/(\d+(?:[.,]\d+)?)/).map((part, index) => index % 2 && named.has(part) ? <mark key={index} data-on={traced === part || undefined} onMouseEnter={() => setTraced(part)} onMouseLeave={() => setTraced(null)}>{part}</mark> : part);
  const upheld = dispute.outcome === "upheld", now = review.candidates.find(item => item.id === about.submissionId)?.outcomes.find(item => item.criterion === about.criterion)?.status, sign = open ? "contested" : about.automatic ? now === "passed" || now === "failed" ? now : "waiting" : about.result === "failed" ? upheld ? "passed" : "failed" : upheld ? "failed" : "passed";
  const [input, setInput] = useState(0), start = inputs[input];
  return (
    <>
      <h2 className="sr">What both sides say</h2>
      <div className="faces" data-outcome={open ? undefined : dispute.outcome ?? "lapsed"}>
        <figure><figcaption>{side}</figcaption><blockquote>{mark(sponsor)}</blockquote>{answer && <div className="faces-answer"><p>{viewer === "sponsor" ? "You answered" : "The sponsor answers"}</p><blockquote>{mark(answer)}</blockquote></div>}</figure>
        <div className="faces-need"><Mark status={sign} big /><p>{about.criterion ? about.text : `${about.who === "You" ? "Your" : "Its"} ${one} was chosen as the winner`}</p></div>
        <figure><figcaption>{objector}</figcaption><blockquote>{mark(dispute.reason)}</blockquote></figure>
      </div>
      {!open && <Ruled {...props} dispute={dispute} automatic={about.automatic} result={about.result} status={now} one={one} />}
      <div className="case">
        <div className="case-file">{target ? <><h3>{about.who === "You" ? `Your ${one}` : `The ${one} they talk about`}</h3>{delivery ? <Delivered taskId={id} delivery={delivery} start={file?.name} mark={mark} take={false} /> : <div className="sheet">{lost ? <Failed error={lost} again={again} /> : <Loading lines={8} />}</div>}</>
          : <p className="case-wait">This is about the {one} of somebody else. Participants do not see each other’s files, so here stands only what people wrote about it.</p>}</div>
        <div className="case-side">
          {open && review.actions.rule && <Ruling {...props} dispute={dispute} about={about} one={one} until={until} />}
          {open && !review.actions.rule && review.actions.counter && !answer && <Answer id={id} say={say} dispute={dispute} until={endOf(review, "challenge")} />}
          {open && !review.actions.rule && !(review.actions.counter && !answer) && <p className="case-wait">{viewer === "sponsor" ? "Both sides are written down. Now a reviewer who is not involved decides." : viewer === "reviewer" ? review.stage === "challenge" ? `You can rule on it from ${day(endOf(review, "challenge")!)}, when nobody can object any more.` : "It is the turn of the other reviewer." : "A reviewer who is not involved decides."}{until && viewer !== "reviewer" && ` They have until ${day(until)}.`}</p>}
          {traces.length > 0 && <div className="traces"><h3>Where their numbers stand</h3><table><thead><tr><td />{places.map((place, at) => <th key={at} scope="col">{place}</th>)}</tr></thead>
            <tbody>{traces.map(item => <tr key={item.number} data-on={traced === item.number || undefined} onMouseEnter={() => setTraced(item.number)} onMouseLeave={() => setTraced(null)}><th scope="row">{item.number}{item.from && <small>{item.from}</small>}</th>{item.in.map((times, at) => <td key={at} data-in={times ? places[at] : undefined}>{times ? <><i aria-hidden="true" data-many={times > 1 || undefined} /><span className="sr">{count(times, "time")}</span></> : <span className="sr">no</span>}</td>)}</tr>)}</tbody></table><p className="small">Searched: {list(["what both sides wrote", ...names, "the terms"])}.</p></div>}
          {start && <div><h3>What the work started from</h3>{inputs.length > 1 && <p className="small">Shown: <Pick label="Which file" value={input} options={Object.fromEntries(inputs.map((item, index) => [index, item.name])) as Record<number, string>} onChange={setInput} /></p>}<div className="sheet sheet-small" tabIndex={0} role="region" aria-label={start.name}><FileSheet key={start.url} file={start} mark={mark} /></div></div>}
        </div>
      </div>
    </>
  );
}

/** How it ended, and what that means for the results. */
function Ruled({ id, review, dispute, automatic, result, status, one }: StageProps & { dispute: DisputeRecord; automatic: boolean; result: "failed" | "passed" | "chosen"; /** What counts now. */ status?: string; one: string }) {
  const upheld = dispute.outcome === "upheld", alone = review?.reviewed === false;
  const title = dispute.lapsed && !dispute.outcome ? "No reviewer ruled in time, so the result stands." : alone ? "The check ran once more." : !upheld ? result === "failed" ? automatic ? "The result stands." : "The rejection stands." : result === "chosen" ? "The choice stands." : "The answer of the sponsor stands." : "The objection is right.";
  const effect = !upheld ? "" : automatic ? status === "passed" ? "The check ran again, and it passes now." : status === "failed" ? "The check ran again and fails as before. That result counts." : "The check runs again, and its new result counts." : result === "failed" ? "The requirement counts as met." : result === "chosen" ? "The choice does not count any more, and a reviewer chooses the winner." : `That ${one} does not meet the requirement.`;
  return <div className="ruled"><h2>{title}</h2>{dispute.ruling && !alone && <p className="typed">“{dispute.ruling}”</p>}{effect && <p>{effect} {automatic && <Link className="inline" to={`/agreements/${id}/checks?entry=${dispute.submissionId}`} move="none">See the check</Link>}</p>}</div>;
}

/** A reviewer decides between the two sides. An automatic check cannot be overruled: agreeing has it run again. */
function Ruling({ id, say, dispute, about, one, until }: StageProps & { dispute: DisputeRecord; about: ReturnType<typeof contestedOf>; one: string; until?: string }) {
  const [outcome, setOutcome] = useState<"upheld" | "dismissed" | null>(null), [basis, setBasis] = useState<CorrectionBasis | null>(null), [reason, setReason] = useState(""), [tried, setTried] = useState(false), { busy, error, act } = useAct(id, say), only = dispute.upholdable === false;
  const [stands, stays] = about.automatic ? ["The result stands", "It counts as it was checked."] : about.result === "failed" ? ["The rejection stands", `The ${one} cannot win.`] : about.result === "chosen" ? ["The choice stands", "The winner stays the winner."] : ["The sponsor is right", "The requirement stays met."];
  const effect = about.automatic ? "The check runs again on the same files, and its new result counts." : about.result === "failed" ? "The requirement counts as met." : about.result === "chosen" ? "The choice does not count, and a reviewer chooses." : `That ${one} does not meet it.`;
  function rule(event: FormEvent) {
    event.preventDefault(); setTried(true);
    if (!outcome || short(reason) || (outcome === "upheld" && about.automatic && !basis)) return;
    void act("rule", () => vectorApi.ruleDispute(id, { disputeId: dispute.id, outcome, reason: reason.trim(), basis: outcome === "upheld" && about.automatic ? basis! : undefined }), "Your ruling is recorded.", true);
  }
  return (
    <form className="ruling" onSubmit={rule}><h3>Your ruling</h3>
      <div className="either" role="radiogroup" aria-label="Your ruling">{([["dismissed", stands, stays], ["upheld", "The objection is right", effect]] as const).map(([value, label, more]) => <button key={value} type="button" role="radio" aria-checked={outcome === value} disabled={value === "upheld" && only} onClick={() => setOutcome(value)}><strong>{label}</strong><small>{more}</small></button>)}</div>
      {only && <p className="small">{about.result === "chosen" ? "The winner follows from the rule in the agreement, so no ruling can change it. If a check behind it is wrong, have that check corrected instead." : "This agreement does not let anybody repeat an automatic check, so the objection can only be rejected."}</p>}
      {tried && !outcome && <p className="problem" role="alert">Choose one of the two.</p>}
      {outcome === "upheld" && about.automatic && <fieldset className="either-list"><legend>What is wrong with the check?</legend>{BASIS.map(([key, text]) => <label key={key}><input type="radio" name="basis" checked={basis === key} onChange={() => setBasis(key)} /><span>{text}</span></label>)}{tried && !basis && <p className="problem" role="alert">Choose what is wrong with it.</p>}</fieldset>}
      <Reason label="Why?" value={reason} onChange={setReason} tried={tried} hint={`Both sides read it, and you cannot change it later.${until ? ` Rule by ${day(until)}.` : ""}`} /><Problem text={error} /><Button type="submit" look="main" busy={busy !== null}>Rule on it</Button></form>
  );
}

/** The sponsor answers once, before the reviewer reads both sides. */
function Answer({ id, say, dispute, until }: { id: string; say: StageProps["say"]; dispute: DisputeRecord; until?: string }) {
  const [reason, setReason] = useState(""), [tried, setTried] = useState(false), { busy, error, act } = useAct(id, say);
  const send = (event: FormEvent) => { event.preventDefault(); setTried(true); if (!short(reason)) void act("answer", () => vectorApi.counterChallenge(id, { disputeId: dispute.id, reason: reason.trim() }), "The reviewer reads your answer too.", true); };
  return <form className="ruling" onSubmit={send}><h3>Do you want to answer?</h3><Reason label="Your answer" value={reason} onChange={setReason} tried={tried} rows={5} hint={`You can answer once${until ? `, until ${day(until)}` : ""}. The participant and the reviewers read it.`} /><Problem text={error} /><Button type="submit" look="main" busy={busy !== null}>Send your answer</Button></form>;
}

/** What a participant can object to, each with the reason that they object to. */
function Objecting({ id, review, task, say, choices, onDone }: StageProps & { review: ReviewView; choices: Contestable[]; onDone?: () => void }) {
  const [key, setKey] = useState(choices.length === 1 ? choices[0].key : ""), [reason, setReason] = useState(""), [tried, setTried] = useState(false), { busy, error, act } = useAct(id, say), chosen = choices.find(item => item.key === key), { data } = useDelivery(review.ownSubmission), [one] = noun(task.deliverables);
  const about = (item: Contestable) => { const need = item.criterion ?? item.target?.criterion; return task.criteria.find(each => each.id === need); };
  const says = ({ about: whose, ...item }: Contestable) => { const need = about({ about: whose, ...item })?.description; return whose === "own" ? `Your ${one} does not ${/^No result/.test(item.text) ? "have a result for" : "meet"} “${need}”` : need ? `The other ${one} meets “${need}”` : `The other ${one} was chosen as the winner`; };
  const why = (item: Contestable) => {
    if (item.about === "leader") return item.target ? review.leading?.decisions.find(each => each.criterion === item.target!.criterion)?.reason : review.leading?.chosen?.reason;
    const need = about(item)!, status = review.candidates.find(each => each.id === review.ownSubmission)?.outcomes.find(each => each.criterion === need.id)?.status ?? "failed";
    return need.method === PERSON ? writtenOf(review, review.ownSubmission!).find(each => each.criterion === need.id)?.text : data ? finding(need, receiptOf(data)?.results.find(each => each.criterion === need.id), status).text : undefined;
  };
  const send = (event: FormEvent) => { event.preventDefault(); setTried(true); if (chosen && !short(reason)) void act("object", () => vectorApi.openChallenge(id, { submissionId: review.ownSubmission!, criterion: chosen.criterion, target: chosen.target, reason: reason.trim() }), review.reviewed ? "Your objection is recorded. A reviewer rules on it." : "Your objection is recorded. The check runs again.").then(done => { if (done) onDone?.(); }); };
  return (
    <form className="fields objecting" onSubmit={send}>
      <fieldset className="either-list"><legend>What do you object to?</legend>{choices.map(item => { const words = why(item); return <label key={item.key}><input type="radio" name="about" checked={key === item.key} onChange={() => setKey(item.key)} /><span>{says(item)}{words && <small>{item.about === "own" && about(item)!.method !== PERSON ? words : `“${words}”`}</small>}</span></label>; })}{tried && !chosen && <p className="problem" role="alert">Choose what you object to.</p>}</fieldset>
      <Reason label="What is wrong, and where can others see it?" value={reason} onChange={setReason} tried={tried} rows={6} hint={review.reviewed ? "The sponsor and the reviewers read it. You cannot change it later." : "It is recorded with the agreement. You cannot change it later."} />
      <Problem text={error} /><Button type="submit" look="main" busy={busy !== null}>{review.reviewed ? "Object" : "Have it checked again"}</Button>
    </form>
  );
}
function Another(props: StageProps & { review: ReviewView }) {
  const [open, setOpen] = useState(false), choices = contestable(props.review);
  return <div className="take"><button type="button" className="inline" onClick={() => setOpen(true)}>Object to something else</button><Tray open={open} onClose={() => setOpen(false)} title="Object to something else"><Objecting {...props} choices={choices} onDone={() => setOpen(false)} /></Tray></div>;
}
