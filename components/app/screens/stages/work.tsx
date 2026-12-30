import { useState } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { workCommands } from "@/lib/app-data/cli-commands";
import { fileTitle, oneAtATime, recordText } from "@/lib/app-data/judge";
import { participantName } from "@/lib/app-data/participants";
import type { ReceivedProposal } from "@/lib/app-data/types";
import { count, day, full, left, list, lower, noun, size, span } from "@/lib/app-data/words";
import { useVectorApp } from "../../app-provider";
import { changed, useOffers } from "../../facts";
import { Link } from "../../route";
import { useStart } from "../../start";
import { Code } from "../../ui/code";
import { Paragraphs } from "../../ui/contract";
import { Deliver } from "../../ui/deliver";
import { Materials } from "../../ui/files";
import { Button, Tray } from "../../ui/kit";
import { Failed, Loading, Words } from "../../ui/sheet";
import { Head, Mark, Problem, Reason, useAct, type StageProps } from "./shared";

const holdOf = ({ policies }: StageProps["task"]) => policies?.participation.reservationSeconds ?? 1800;

export function Work(props: StageProps) {
  const { task, detail, role, phase, review } = props, assigned = task.policies?.participation.mode === "assigned", place = detail.reservation?.state === "active" ? detail.reservation : null, open = phase === "open";
  return (
    <>
      {role === "sponsor" && assigned && <Offers {...props} />}
      {role !== "sponsor" && role !== "reviewer" && !place && detail.proposal && detail.proposal.state !== "accepted" && detail.reservation?.state !== "consumed" && <OwnOffer {...props} />}
      {open && place && <Start {...props} />}
      {(review?.candidates.length ?? 0) > 0 && <Arrived {...props} />}
      {open && detail.entry?.canRevise && <Start {...props} />}
      {!review?.candidates.length && !place && !assigned && role !== null && open && <section><Head title={task.availableSlots === task.capacity ? "Nobody has started yet" : "Nobody has delivered yet"}>{oneAtATime(task) ? task.availableSlots ? "One person works on it at a time." : "Somebody works on it now." : `${count(task.capacity - task.availableSlots, "place is", "places are")} taken, and ${lower(count(task.availableSlots, "place is", "places are"))} free.`} Everybody can deliver until {day(task.submissionDeadline)}.</Head></section>}
      {!review?.candidates.length && !open && phase !== "awaiting-funding" && phase !== "funding-unconfirmed" && role !== null && !(role === "sponsor" && assigned) && <section><Head title={["funding-lapsed", "abandoned"].includes(phase) ? "It never opened" : "Nobody delivered in time"}>{["funding-lapsed", "abandoned"].includes(phase) ? "Nobody could take part in it." : "Nothing came in before the end of the work."}</Head></section>}
      <Begin {...props} />
      {open && role === null && !props.visitor && <section><Head title="Your agent can do it">{assigned ? "It can send the offer for you, and do the work once the sponsor has chosen you." : "It can take a place by itself, and deliver when it is done."} It needs the <code>vector</code> command and a key of yours. <Link className="inline" to="/developers">Connect an agent</Link></Head><Code title="In your terminal" value={workCommands(task.id, task.manifestHash, assigned)} /></section>}
    </>
  );
}

/** What everybody gets to start with, and how the sponsor says that it is used. */
function Begin({ id, task, visitor }: StageProps) {
  const { materials, work, feasibility } = task, assigned = task.policies?.participation.mode === "assigned", project = feasibility?.repository, amount = materials?.length ?? feasibility?.count ?? 0;
  const lead = !amount ? "This agreement needs no files. The terms say everything." : work?.summary ? work.summary : materials === null ? "The files are only for whoever does the work." : visitor ? "You can open the files when you are signed in." : "Everybody who takes part gets the same files, byte for byte.";
  return (
    <section><Head title="What the work starts from">{lead}</Head>
      {amount > 0 && (materials === null && feasibility ? <p className="nothing">{assigned ? "The person whom the sponsor chooses gets" : "With a place you get"} {project ? `a project with ${lower(count(project.fileCount, "file"))}, mostly ${list(project.types.slice(0, 4).map(item => item.type === "other" ? "files of an unknown type" : `.${item.type}`))}` : lower(count(feasibility.count, "file"))}, {size(project?.contentBytes ?? feasibility.sizeBytes)}{project && feasibility.count > 1 ? `, and ${lower(count(feasibility.count - 1, "more file"))}` : ""}.</p>
        : visitor ? <ul className="named">{materials!.map(item => <li key={item.id}><strong>{item.name}</strong><span>{item.repository ? `A project with ${lower(count(item.repository.fileCount, "file"))}` : size(item.sizeBytes)}</span></li>)}</ul>
        : materials!.length ? <Materials taskId={id} materials={materials!} passed={task.continues?.map(item => item.name)} /> : null)}
      {(work?.runtime || work?.setup || work?.test) && <div className="running"><h3>How the sponsor runs it</h3>{work.runtime && <Paragraphs text={work.runtime} />}{work.setup && <Code title="Setting it up" value={work.setup} />}{work.test && <Code title="Its own tests" value={work.test} />}{(work.setup || work.test) && <p className="small">The sponsor wrote these commands. Read them first, and run them where unfamiliar code can do no harm.</p>}</div>}
    </section>
  );
}

/** Two ways to the same end: an agent works with the commands, a person hands the files in here. What somebody chose at the beginning comes first. */
function Start({ id, task, detail, row, now, say, open }: StageProps) {
  const { user } = useVectorApp(), { intent } = useStart(user?.id), { busy, error, act } = useAct(id, say), [leave, setLeave] = useState(false), { entry, actions, proposal } = detail, place = detail.reservation?.state === "active" ? detail.reservation : null, single = oneAtATime(task);
  const again = Boolean(entry), all = workCommands(id, task.manifestHash), commands = again ? all.split("\n").filter(line => /^(cd|vector work (check|submit))/.test(line)).join("\n") : all, most = task.policies?.participation.maxHoldSeconds;
  // More time counts from now, so right after the last time it adds nothing.
  const until = actions.extend?.allowed ? actions.extend.until : undefined, more = place && until && Date.parse(until) - Date.parse(place.expiresAt) >= 60_000 ? until : null, rest = place && left(place.expiresAt, now), agent = row?.place?.agent;
  const byAgent = <div key="agent"><h3>With your agent</h3><p>{again ? "It has the folder already." : "It makes a folder with the terms and the files, and checks them against the seal."}</p><Code title="In your terminal" value={commands} /></div>;
  const byHand = <Deliver key="self" task={task} entry={entry} onSent={created => { changed(id); say(created ? "Your work is in. Vector checks it now." : "This work was in already."); open("checks"); }} />;
  return (
    <section className="start">
      <Head title={again ? "Send another version" : agent ? `Your agent ${agent} holds the place` : "Your place is held. Start here."}
        side={place && !again && <div className="choices start-place">{more && <Button busy={busy === "more"} onClick={() => void act("more", () => vectorApi.extendSlot(id), "You have more time now.", true)}>Take more time, until {day(more, now)}</Button>}<Button look="text" onClick={() => setLeave(true)}>Give {single ? "it" : "your place"} back</Button></div>}>
        {again ? entry!.message : <>Deliver by {full(place!.expiresAt)}{rest && `, in ${rest}`}. Work with your agent, or by yourself.{actions.extend && !more && (actions.extend.allowed ? ` If you need longer, you can take more time here later, up to ${span(most!)} in total.` : " This is the longest that the agreement allows.")}</>}</Head>
      {!leave && <Problem text={error} />}
      {proposal?.state === "accepted" && proposal.reply && !again && <blockquote className="wrote"><p className="typed">{proposal.reply}</p><cite>The sponsor</cite></blockquote>}
      <div className="ways">{intent === "agent" || !intent ? [byAgent, byHand] : [byHand, byAgent]}</div>
      <Tray open={leave} onClose={() => setLeave(false)} title={single ? "Give the work back?" : "Give your place back?"} place="middle">
        <p className="tray-text">Somebody else can take it then. What you did not deliver stays only with you. {task.policies?.participation.maxReservationsPerAccount ? `You can take a place here ${lower(count(task.policies.participation.maxReservationsPerAccount, "time"))} in total.` : ""}</p>
        <Problem text={error} />
        <div className="tray-actions"><Button look="main" busy={busy === "leave"} onClick={() => void act("leave", () => vectorApi.releaseSlot(id), "Your place is free for somebody else.").then(done => { if (done) { setLeave(false); open("terms"); } })}>Give it back</Button><Button onClick={() => setLeave(false)}>Keep it</Button></div>
      </Tray>
    </section>
  );
}

/** Everything that came in, in the order in which people started. */
function Arrived({ id, task, review: judged, entry, detail }: StageProps) {
  const review = judged!, [one, many] = noun(task.deliverables), delivered = review.candidates, open = review.stage === "submission", single = delivered.length === 1 && delivered[0].id === review.ownSubmission;
  return (
    <section><Head title={single ? `Your ${one} is in` : `${count(delivered.length, `${one} is`, `${many} are`)} in`}>{open ? `Everybody can deliver until ${day(task.submissionDeadline)}.${review.maxRevisions > 1 ? " Only the last version of each counts." : ""}` : "Nobody can deliver any more. This is what counts."}</Head>
      <ol className="arrived">{delivered.map(item => {
        const versions = review.revisions[item.id] ?? [], files = review.deliveries[item.id] ?? [], at = versions.at(-1)?.createdAt ?? item.at, own = item.id === review.ownSubmission, asked = versions.at(-1)?.changeRequest;
        return <li key={item.id} data-asked={entry === item.id || undefined}><Link to={`/agreements/${id}/checks?entry=${item.id}`} move="none"><strong>{own ? "You" : participantName(review, item.id)}</strong><span>{files.map(each => each.change ? `${count(each.change.added + each.change.modified + each.change.deleted, "changed file")}` : `${fileTitle(each)}, ${size(each.sizeBytes)}`).join(" · ")}</span><span>{asked ? "Changes asked for" : versions.length > 1 ? `Version ${versions.length}` : review.maxRevisions > 1 ? "First version" : ""}</span><time dateTime={at}>{day(at)}</time><Mark status={item.outcomes.some(each => each.status === "failed") ? "failed" : item.outcomes.some(each => ["not-evaluated", "re-executing", "execution-error", "unresolved"].includes(each.status)) ? "waiting" : "passed"} /></Link></li>;
      })}</ol>
      {open && single && detail.entry && !detail.entry.canRevise && review.maxRevisions > 1 && <p className="small">{detail.entry.message}</p>}
    </section>
  );
}

/** What somebody wrote to the sponsor, and what became of it. */
function OwnOffer({ id, detail, task, phase, say, open }: StageProps) {
  const { busy, error, act } = useAct(id, say), offer = detail.proposal!, waits = offer.state === "open" && phase === "open", again = phase === "open" && detail.actions.propose?.allowed;
  return (
    <section><Head title={waits ? "Your offer is with the sponsor" : offer.state === "withdrawn" ? "You took your offer back" : "The sponsor did not choose your offer"}>{waits ? `They choose one person, ${day(task.submissionDeadline)} at the latest. If it is you, your ${span(holdOf(task))} start then.` : again ? "You can write another one." : "It is kept here for you."}</Head>
      {offer.reply && <blockquote className="wrote"><p className="typed">{offer.reply}</p><cite>The sponsor</cite></blockquote>}
      <div className="sheet offer-own"><Words text={offer.message} /></div>
      <Problem text={error} />
      <div className="choices">{waits && <Button busy={busy !== null} onClick={() => void act("back", () => vectorApi.withdrawProposal(id), "Your offer is taken back.")}>Take it back</Button>}{again && !waits && <Button look="main" onClick={() => open("terms")}>Write another one</Button>}</div>
    </section>
  );
}

const became = ({ reservation, holdsUntil }: ReceivedProposal) => reservation === "active" ? `Works on it until ${full(holdsUntil!)}` : reservation === "consumed" ? "Delivered" : reservation === "released" ? "Gave it back" : reservation === "expired" ? "Did not deliver in time" : "Chosen by you";

/** Offers side by side. The one who is chosen gets the work, and the other cords end here. */
function Offers({ id, task, entry, phase, now, say }: StageProps) {
  const { data, error: failed, again } = useOffers(id, { every: 30_000 }), [asked, setAsked] = useState<{ id: string; decision: "accept" | "decline" } | null>(null), [reply, setReply] = useState(""), { busy, error, act, forgive } = useAct(id, say);
  if (!data) return <section>{failed ? <Failed error={failed} again={again} /> : <Loading />}</section>;
  const offers = data.proposals.filter(item => item.state !== "withdrawn"), order = { accepted: 0, open: 1, declined: 2, withdrawn: 3 }, shown = [...offers].sort((a, b) => order[a.state] - order[b.state] || Date.parse(a.createdAt) - Date.parse(b.createdAt)), waiting = offers.filter(item => item.state === "open"), chosen = offers.find(item => item.state === "accepted" && (item.reservation === "active" || item.reservation === "consumed"));
  const open = phase === "open", who = offers.find(item => item.id === asked?.id)?.participant ?? "", close = () => { setAsked(null); setReply(""); forgive(); }, hold = span(holdOf(task));
  const send = () => { const { id: proposalId, decision } = asked!; void act(decision, () => vectorApi.decideProposal(id, { proposalId, decision, ...(reply.trim() ? { reply: reply.trim() } : {}) }), decision === "accept" ? `${who} can start now.` : `${who} has been told.`, decision === "decline").then(done => { if (done) close(); }); };
  return (
    <section>
      <Head title={chosen ? `${chosen.participant} does it` : waiting.length ? "Who should do it?" : offers.length ? "Nobody has the work now" : "Nobody has offered yet"}>{chosen ? chosen.reservation === "consumed" ? "The work is in." : `They hold the work until ${full(chosen.holdsUntil!)}. If nothing is delivered by then, you can choose somebody else.` : waiting.length ? `The one you choose holds the work for ${hold}. Nobody sees the offers of the others.` : open ? `People can offer to do it until ${day(task.submissionDeadline, now)}. You hear from us when somebody does.` : "Nobody can offer any more."}</Head>
      {shown.length > 0 && <div className="offers-table">{shown.map(item => { const lit = item === chosen; return (
        <article key={item.id} data-lit={lit || undefined} data-dim={(!lit && (Boolean(chosen) || item.state !== "open")) || undefined} data-asked={entry === item.id || undefined}>
          <header><h3>{item.participant}</h3><time dateTime={item.createdAt}>{day(item.createdAt, now)}</time><p>{recordText(item.record)}</p></header>
          <div className="sheet"><Words text={item.message} /></div>
          {item.state === "open" && open && <div className="choices">{!data.taken && <Button look="main" onClick={() => setAsked({ id: item.id, decision: "accept" })}>Choose {item.participant}</Button>}<Button look="text" onClick={() => setAsked({ id: item.id, decision: "decline" })}>Say no</Button></div>}
          {item.state !== "open" && <p className="settled"><Mark status={lit ? "passed" : "waiting"} /> {item.state === "declined" ? "You said no" : became(item)}</p>}
          {item.reply && <blockquote className="wrote"><p className="typed">{item.reply}</p><cite>You</cite></blockquote>}
        </article>); })}</div>}
      <Tray open={asked !== null} onClose={close} title={asked?.decision === "decline" ? `Say no to ${who}?` : `Give the work to ${who}?`} place="middle">
        <form onSubmit={event => { event.preventDefault(); send(); }}>
          <p className="tray-text">{asked?.decision === "decline" ? "They are told at once, and can write another offer while the agreement is open." : `They can start at once and hold the work for ${hold}. If nothing is delivered by then, you can choose again.`}</p>
          <Reason label={asked?.decision === "decline" ? "Why not? You may leave it empty." : "Something they should know? You may leave it empty."} value={reply} onChange={setReply} tried={false} />
          <Problem text={error} />
          <div className="tray-actions"><Button type="submit" look="main" busy={busy !== null}>{asked?.decision === "decline" ? "Say no" : "Give them the work"}</Button><Button onClick={close}>Not yet</Button></div>
        </form>
      </Tray>
    </section>
  );
}
