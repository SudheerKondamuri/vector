import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { dutiesOf, endOf, fileTitle, oneAtATime, sponsorText, turnsOf, wins } from "@/lib/app-data/judge";
import { useLive } from "@/lib/app-data/live";
import type { Phase } from "@/lib/competitive/lifecycle";
import { fingerprint } from "@/lib/app-data/seal";
import type { DiscoveryTask, TaskDetail } from "@/lib/app-data/types";
import { count, day, full, list, lower, networkOf, noun, span } from "@/lib/app-data/words";
import { useVectorApp } from "../../app-provider";
import { useSeat } from "../../facts";
import { go, Link } from "../../route";
import { Code } from "../../ui/code";
import { Contract } from "../../ui/contract";
import { Button, Copy, Tray } from "../../ui/kit";
import { Seal } from "../../ui/seal";
import { Failed, Loading } from "../../ui/sheet";
import { Address, WalletForm } from "../../ui/wallet";
import { Opening } from "./opening";
import { Problem, Reason, short, useAct, type StageProps } from "./shared";

const FOREVER = { fresh: Infinity };
/** The sealed text itself, exactly as it was fixed. */
const useSealed = (id: string | null) => useLive(id && `sealed:${id}`, () => vectorApi.getDiscoveryManifest(id!), FOREVER);

/** The fingerprint in groups, with the characters that differ from the sealed one. */
export const Digits = ({ value, than }: { value: string; than?: string }) => <code className="digits" aria-label={value}>{value.match(/.{8}/g)!.map((group, at) => <span key={at}>{than ? [...group].map((digit, index) => <i key={index} data-other={than[at * 8 + index] !== digit || undefined}>{digit}</i>) : group}</span>)}</code>;

/** Whoever belongs to the agreement can check that the text is the sealed one: this computes the fingerprint here, in the reader's own browser. */
function SealCheck({ id, task, inside, onPrint }: { id: string; task: DiscoveryTask; inside: boolean; onPrint: (print: string, title: string | null) => void }) {
  const [wanted, setWanted] = useState(false), { data, error, again } = useSealed(wanted ? id : null), text = data?.canonical;
  const [asked, setAsked] = useState(false), [found, setFound] = useState<string | null>(null), [title, setTitle] = useState(task.title), [other, setOther] = useState<string | null>(null), field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let late = false;
    if (!text || title === task.title) { setOther(null); onPrint(task.manifestHash, null); return; }
    void fingerprint(text.replace(`"title":${JSON.stringify(task.title)}`, () => `"title":${JSON.stringify(title)}`)).then(value => { if (!late) { setOther(value); onPrint(value, title); } });
    return () => { late = true; };
  }, [title, text, task, onPrint]);
  useEffect(() => { let late = false; if (asked && text) void fingerprint(text).then(value => { if (!late) setFound(value); }); return () => { late = true; }; }, [asked, text]);
  const state = found === null ? "idle" : found === task.manifestHash ? "same" : "wrong";
  return (
    <section className="seal-check" data-other={Boolean(other) || undefined}>
      <h3>This text is sealed</h3>
      <p>The knot is drawn from the fingerprint of the text, and the fingerprint is part of the escrow contract. One other letter gives another knot.</p>
      <Digits value={other ?? task.manifestHash} than={other ? task.manifestHash : undefined} />
      {!inside ? <div className="seal-act"><p>Whoever takes part gets the text itself and can compute this again.</p><Copy value={task.manifestHash} /></div> : <>
        <div className="seal-act">{other ? <p role="status" data-state="wrong">Another fingerprint. The contract would refuse this text. <button type="button" className="inline" onClick={() => { setTitle(task.title); field.current?.focus(); }}>Put the title back</button></p>
          : error && !text ? <p role="alert">The text could not be loaded. <button type="button" className="inline" onClick={() => void again()}>Try again</button></p>
          : state === "idle" ? <Button busy={asked} onClick={() => { setWanted(true); setAsked(true); }}>{asked ? "Computing…" : "Compute it again here"}</Button>
          : <p role="status" data-state={state}>{state === "same" ? `Your browser read all ${text!.length.toLocaleString("en-GB")} characters and got the same fingerprint.` : "Your browser got another fingerprint. This is not the sealed text."}</p>}<Copy value={task.manifestHash} /></div>
        <label className="seal-try"><span>Change a letter of the title and watch the knot</span><input ref={field} value={title} maxLength={200} onFocus={() => setWanted(true)} onChange={event => setTitle(event.target.value)} spellCheck={false} autoComplete="off" /></label>
      </>}
    </section>
  );
}

/** The agreement as data, for programs and for whoever wants to keep it. */
function Record({ id, task, inside }: { id: string; task: DiscoveryTask; inside: boolean }) {
  const [open, setOpen] = useState(false), { data, error, again } = useSealed(open && inside ? id : null);
  return (
    <details onToggle={event => { if ((event.target as HTMLElement) === event.currentTarget) setOpen(event.currentTarget.open); }}><summary>The same as data</summary>
      <dl className="contract-dates"><div><dt>Agreement</dt><dd><code>{task.id}</code></dd></div><div><dt>Chain</dt><dd>{networkOf(task.chainId)}, number {task.chainId}</dd></div><div><dt>Token contract</dt><dd><code>{task.tokenAddress}</code></dd></div>{task.policies && <div><dt>Rules</dt><dd><code>{task.policies.set}</code></dd></div>}</dl>
      {!inside ? <p>The sealed text itself opens for whoever takes part.</p> : data ? <Code title="The sealed text" value={JSON.stringify(data.manifest, null, 2)} /> : error ? <Failed error={error} again={again} /> : open && <Loading />}
    </details>
  );
}

const reservation = (task: DiscoveryTask) => task.policies?.participation.reservationSeconds ?? 1800;
const files = (task: DiscoveryTask) => task.deliverables.length === 1 ? task.deliverables[0].format === "change-set" ? "your changes" : fileTitle(task.deliverables[0]) : list(task.deliverables.map(item => lower(fileTitle(item))));

/** What somebody agrees to when they take a place, or offer to do it, in four lines. */
function Accept({ id, task, offers, payout, say, onDone }: { id: string; task: DiscoveryTask; offers: boolean; payout: string | null; say: StageProps["say"]; onDone: () => void }) {
  const [text, setText] = useState(""), [tried, setTried] = useState(false), { busy, error, act } = useAct(id, say), rules = task.policies?.participation, most = rules?.maxHoldSeconds, times = rules?.maxRevisions ?? 1;
  const send = async () => {
    setTried(true);
    if (offers && short(text, 20)) return;
    if (await act("accept", () => offers ? vectorApi.sendProposal(id, task.manifestHash, text.trim()) : vectorApi.reserveSlot(id, task.manifestHash), offers ? "Your offer is sent." : "Your place is held.")) onDone();
  };
  return (
    <form onSubmit={event => { event.preventDefault(); void send(); }}>
      <ul className="agree">
        <li>You deliver {files(task)} {offers ? `within ${span(reservation(task))} after the sponsor has chosen you` : `within ${span(reservation(task))}`}, {day(task.submissionDeadline)} at the latest.{most ? ` You can take more time, up to ${span(most)} in total.` : ""}</li>
        <li>You can deliver {times === 1 ? "once" : `${lower(count(times, "time"))}, and the last one counts`}.</li><li>{wins(task)}</li>{payout && <li>If you win, the reward goes to your wallet <Address value={payout} />.</li>}
      </ul>
      {offers && <Reason label="How would you do it?" value={text} onChange={setText} tried={tried} hint="The sponsor reads it next to the others." least={20} most={4000} rows={5} />}
      <Problem text={error} />
      <div className="tray-actions"><Button type="submit" look="main" busy={busy !== null}>{busy ? "One moment…" : offers ? "Send the offer" : "Accept and take a place"}</Button></div>
    </form>
  );
}

/** What somebody who could do the work can do here now, by what the server says. */
function Part({ id, task, detail, visitor, say, open }: Pick<StageProps, "id" | "task" | "detail" | "visitor" | "say" | "open">) {
  const { wallet, access } = useVectorApp(), [tray, setTray] = useState(false), { eligibility, reservation: place, proposal, entry, actions, lifecycle } = detail, { reason } = eligibility;
  const offers = task.policies?.participation.mode === "assigned", single = oneAtATime(task), here = `/agreements/${id}`, held = place?.state === "active", [one] = noun(task.deliverables);
  const block = (title: string, text: ReactNode, action?: ReactNode) => <section className="ask"><h3>{title}</h3>{text && <p>{text}</p>}{action}</section>;
  const main = (text: string, onClick: () => void) => <Button look="main" onClick={onClick}>{text}</Button>;
  const free = single ? "Nobody works on it now" : `${count(task.availableSlots, "place is", "places are")} free`, time = `for ${span(reservation(task))}, so that you can work without a race`;
  const asks = visitor ? block(offers ? "Do you want to do it?" : task.availableSlots ? free : "Every place is taken now", offers ? "Tell the sponsor how you would do it. They choose one person." : task.availableSlots ? `A place is held ${time}.` : "A place gets free when somebody gives it back or runs out of time.",
    <><div className="choices">{main("Sign in to take part", () => go(`/auth/sign-in?next=${encodeURIComponent(here)}`, "enter"))}<Button onClick={() => go(`/auth/register?next=${encodeURIComponent(here)}`, "enter")}>Create an account</Button></div><p>Taking part is free.{access?.signUp === "invitation" ? " New accounts need an invitation." : ""}</p></>)
    : held ? block("Your place is held.", `Deliver by ${full(place.expiresAt)}. Everything you need for it is under “Work”.`, main("Go to the work", () => open("work")))
    : place?.state === "consumed" ? entry?.canRevise ? block(`Your ${one} is in.`, entry.message, <div className="choices">{main("See the checks", () => open("checks"))}<Button onClick={() => open("work")}>Send another version</Button></div>) : null
    : proposal?.state === "open" ? block("Your offer is with the sponsor.", `They choose one person, ${day(task.submissionDeadline)} at the latest. You hear from us either way.`, <Button onClick={() => open("work")}>Read your offer</Button>)
    : reason === "assigned-by-sponsor" ? block(proposal?.state === "accepted" ? "Your time ended." : "Do you want to do it?", proposal?.state === "declined" ? "The sponsor did not choose your last offer. You can write another one." : proposal?.state === "accepted" ? "The sponsor had chosen you, but you did not deliver in time. You can offer to do it again." : "Tell the sponsor how you would do it. They choose one person.", actions.propose?.allowed !== false ? main("Write an offer", () => setTray(true)) : null)
    : reason === "wallet-required" ? block(offers ? "Do you want to do it?" : free, "First say where the reward should go. Then you can take part.", main(offers ? "Link a wallet and write an offer" : "Link a wallet and take a place", () => setTray(true)))
    : reason === "wallet-changing" ? block("Your wallet is being replaced", eligibility.message, <Button onClick={() => go("/settings")}>See the change</Button>)
    : eligibility.canReserve ? block(free, `A place is held ${time}.`, main("Take a place", () => setTray(true)))
    : lifecycle.phase === "open" && eligibility.message ? block(single ? "Somebody works on it now" : reason === "full" ? "Every place is taken now" : "You cannot take a place now", eligibility.message) : null;
  // The right to take part can end while the window is open, for example when the last place goes.
  const can = eligibility.canReserve || reason === "assigned-by-sponsor" || reason === "wallet-required", homeless = !wallet?.address;
  return (
    <>{asks}
      <Tray open={tray && can} onClose={() => setTray(false)} place="middle" title={homeless ? "First: where should the reward go?" : offers ? "Your offer for exactly this text" : "You accept exactly this text"}>
        <div className="crown" data-picture="seal">
          <div className="crown-seal"><Seal print={task.manifestHash} size={172} /><Digits value={task.manifestHash} /></div>
          {homeless ? <WalletForm use="take" /> : <Accept id={id} task={task} offers={offers} payout={wallet!.address} say={say} onDone={() => { setTray(false); open("work"); }} />}
        </div>
      </Tray>
    </>
  );
}

/** A named reviewer answers before the agreement can open: what may be asked of them, and when. */
function Request({ id, task, say }: Pick<StageProps, "id" | "task" | "say">) {
  const { wallet } = useVectorApp(), { data: seat, error: failed, again } = useSeat(id), [refuse, setRefuse] = useState(false), [reason, setReason] = useState(""), { busy, error, act } = useAct(id, say);
  if (!seat) return failed ? <section className="ask"><h3>Your part in it</h3><Failed error={failed} again={again} /></section> : null;
  const { answer, accept, role, sponsorName } = seat, first = role === "primary", state = answer.state, early = task.policies?.settlement.id === "standing-outcome@1" && first ? endOf(task, "sponsor-review") : undefined, turns = turnsOf(task, role);
  const duties = <><ul className="agree">{dutiesOf(task).map(text => <li key={text}>{text}</li>)}</ul>
    <dl className="turns"><dt>Your turn, if you are needed</dt>{turns.map(({ from, to }) => <dd key={from}>{full(from)} to {full(to)}</dd>)}{early && <dd>From {full(early)} you can already correct checks{task.mode === "automatic" ? "" : " and judge what is open"}.</dd>}{task.policies?.settlement.lane === "objective" && <dd>Either reviewer can sign the outcome at any time until {full(task.schedule.at(-1)!.endsAt)}.</dd>}</dl></>;
  if (state === "accepted") return <section className="ask"><h3>You review it.</h3><p>You are the {first ? "first" : "second"} of two independent reviewers of {sponsorName}, since {day(answer.at!)}. You hear from us when you are needed.</p><details><summary>What you may have to do</summary>{duties}</details></section>;
  return (
    <section className="ask"><h3>{state === "declined" ? "You said no." : "Will you review it?"}</h3>
      <p>{state === "declined" ? `${answer.reason ? `You wrote: “${answer.reason}” ` : ""}${sponsorName} has to ask somebody else. If you changed your mind, you can still accept.` : `${sponsorName} asks you to be the ${first ? "first" : "second"} independent reviewer. Accept only if the result makes no difference to you.`}</p>
      {duties}
      <p>You cannot withdraw after you accepted, and you cannot take part in it yourself. Vector does not pay reviewers.{seat.wallet && <> You would sign with <Address value={seat.wallet} />.</>}</p>
      {!accept.allowed && (!seat.wallet && !wallet?.address && Date.parse(task.submissionDeadline) > Date.now() ? <div className="ask-wallet"><p>First link the wallet that you sign with.</p><WalletForm use="review" onDone={() => void again()} /></div> : <p className="problem">{accept.message}</p>)}
      {refuse ? <form onSubmit={event => { event.preventDefault(); void act("decline", () => vectorApi.declineAppointment(id, reason.trim()), "You declined. The sponsor has been told.").then(done => { if (done) setRefuse(false); }); }}><Reason label="Why not? The sponsor reads it. You may leave it empty." value={reason} onChange={setReason} tried={false} most={500} /><div className="choices"><Button type="submit" look="main" busy={busy !== null}>Decline</Button><Button onClick={() => setRefuse(false)}>Back</Button></div></form>
        : <div className="choices"><Button look="main" busy={busy === "accept"} disabled={!accept.allowed} onClick={() => void act("accept", () => vectorApi.acceptAppointment(id, task.manifestHash), "You accepted. You hear from us if you are needed.")}>Yes, I will</Button>{state === "pending" && <Button onClick={() => setRefuse(true)}>No</Button>}</div>}
      <Problem text={error} />
    </section>
  );
}

/** The phases in which an agreement is not open yet, or never was. */
const CLOSED: Phase[] = ["awaiting-funding", "funding-unconfirmed", "funding-lapsed", "abandoned"];
export function Terms(props: StageProps) {
  const { id, task, detail, role, visitor, funds, open, say } = props, [shown, setShown] = useState<{ print: string; title: string | null }>({ print: task.manifestHash, title: null }), onPrint = useCallback((print: string, title: string | null) => setShown({ print, title }), []);
  const record = task.sponsorRecord, begins = Boolean(task.materials?.length || task.feasibility?.count), unread = task.materials === null || visitor;
  /** The server gives the sealed text itself only to the people of the agreement. */
  const inside = role === "sponsor" || role === "reviewer" || detail.reservation !== null;
  return (
    <div className="terms">
      <Contract task={task} funds={funds} role={role} network={networkOf(task.chainId)} title={shown.title ?? undefined} print={shown.print} work={begins && !unread ? <Link className="inline" to={`/agreements/${id}/work`} move="none">Look at the files</Link> : begins ? visitor && task.materials !== null ? "You can open them when you are signed in." : (task.materials?.length ?? task.feasibility?.count) === 1 ? "It opens for whoever takes part." : "They open for whoever takes part." : undefined} record={visitor ? undefined : <Record id={id} task={task} inside={inside} />} />
      <aside className="terms-side">
        {role === "sponsor" ? CLOSED.includes(props.phase) && <Opening id={id} task={task} phase={props.phase} say={say} /> : role === "reviewer" ? <Request id={id} task={task} say={say} /> : <Part id={id} task={task} detail={detail} visitor={visitor} say={say} open={open} />}
        <SealCheck id={id} task={task} inside={inside} onPrint={onPrint} />
        {record && role !== "sponsor" && <section><h3>This sponsor</h3><p>{sponsorText(record)}</p></section>}
      </aside>
    </div>
  );
}
