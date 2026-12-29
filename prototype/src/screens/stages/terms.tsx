import { useEffect, useRef, useState } from "react";
import { sealed, set, useStore, type Terms } from "../../data";
import { wins } from "../../lib/judge";
import { count, day, holds, lower } from "../../lib/say";
import { fingerprint } from "../../lib/seal";
import { go } from "../../router";
import { Button, Copy, Tray } from "../../ui/kit";
import { Paper } from "../../ui/paper";
import { Seal } from "../../ui/seal";
import { WalletForm } from "../wallet";
import { Reason, short, type StageProps } from "./shared";

/** The fingerprint in groups, with the characters that differ from the sealed one. */
export const Digits = ({ value, than }: { value: string; than?: string }) => <code className="digits" aria-label={value}>{value.match(/.{8}/g)!.map((group, at) => <span key={at}>{than ? [...group].map((digit, index) => <i key={index} data-other={than[at * 8 + index] !== digit || undefined}>{digit}</i>) : group}</span>)}</code>;

/** Anybody can check that the text is the sealed one: this computes the fingerprint here, in the reader's own browser. */
function SealCheck({ id, terms, onPrint }: { id: string; terms: Terms; onPrint: (print: string, title: string | null) => void }) {
  const text = sealed(id)?.text, [state, setState] = useState<"idle" | "same" | "wrong">("idle"), [title, setTitle] = useState(terms.title), [other, setOther] = useState<string | null>(null), field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let late = false;
    if (!text || title === terms.title) { setOther(null); onPrint(terms.manifestHash, null); return; }
    void fingerprint(text.replace(JSON.stringify(terms.title).slice(1, -1), () => JSON.stringify(title).slice(1, -1))).then(value => { if (!late) { setOther(value); onPrint(value, title); } });
    return () => { late = true; };
  }, [title, text, terms, onPrint]);
  const check = () => { if (text) void fingerprint(text).then(value => setState(value === terms.manifestHash ? "same" : "wrong")); };
  return (
    <section className="seal-check" data-other={Boolean(other) || undefined}>
      <h3>This text is sealed</h3>
      <p>The knot is drawn from the fingerprint of the text, and the fingerprint is part of the escrow contract. One other letter gives another knot.</p>
      <Digits value={other ?? terms.manifestHash} than={other ? terms.manifestHash : undefined} />
      {text ? <>
        <div className="seal-act">{other ? <p role="status" data-state="wrong">Another fingerprint. The contract would refuse this text. <button type="button" className="inline" onClick={() => { setTitle(terms.title); field.current?.focus(); }}>Put the title back</button></p> : state === "idle" ? <Button onClick={check}>Compute it again here</Button> : <p role="status" data-state={state}>{state === "same" ? `Your browser read all ${text.length.toLocaleString("en-GB")} characters and got the same fingerprint.` : "Your browser got another fingerprint. This is not the sealed text."}</p>}<Copy value={terms.manifestHash} /></div>
        <label className="seal-try"><span>Change a letter of the title and watch the knot</span><input ref={field} value={title} maxLength={120} onChange={event => setTitle(event.target.value)} spellCheck={false} /></label>
      </> : <Copy value={terms.manifestHash} />}
    </section>
  );
}

export function TermsStage({ id, terms, person, role, say }: StageProps) {
  const store = useStore(), seat = person.appointments.find(item => item.id === id), answer = store.accepted[id], [tray, setTray] = useState(false), [refuse, setRefuse] = useState(false), [reason, setReason] = useState("");
  const [print, setPrint] = useState<{ print: string; title: string | null }>({ print: terms.manifestHash, title: null }), onPrint = useState(() => (print: string, title: string | null) => setPrint({ print, title }))[0];
  const record = terms.sponsorRecord, offers = terms.policies!.participation.mode === "assigned", place = store.places.includes(id) && !(id in store.sent), offered = id in store.offers || person.participation.proposals.some(item => item.taskId === id), homeless = store.who === "new" && !store.wallet, signedOut = !store.signedIn, asked = role === "reviewer" && seat && !seat.accepted;
  return (
    <div className="terms">
      <Paper terms={print.title === null ? terms : { ...terms, title: print.title }} print={print.print} />
      <aside className="terms-side">
        {asked && <section className="ask">{answer === undefined ? <><h3>Will you review it?</h3><p>You are the {seat.role === "primary" ? "first" : "second"} reviewer. You decide only if somebody objects, or if the sponsor does not decide in time.</p>
          {refuse ? <form onSubmit={event => { event.preventDefault(); set({ accepted: { ...store.accepted, [id]: false } }); say("You declined."); }}><Reason label="Why not? The sponsor reads it. You may leave it empty." value={reason} onChange={setReason} tried={false} /><div className="choices"><Button type="submit" look="main">Decline</Button><Button onClick={() => setRefuse(false)}>Back</Button></div></form>
            : <div className="choices"><Button look="main" onClick={() => { set({ accepted: { ...store.accepted, [id]: true } }); say("You accepted."); }}>Yes, I will</Button><Button onClick={() => setRefuse(true)}>No</Button></div>}</>
          : <><h3>{answer ? "You said yes." : "You said no."}</h3><p>{answer ? "It opens when the sponsor has paid the reward into escrow. You hear from us if somebody objects." : "The sponsor has to ask somebody else. Nothing more is needed from you."}</p></>}</section>}
        {!role && <section className="ask"><h3>{offers ? "Do you want to do it?" : `${count(terms.availableSlots, "place is", "places are")} free`}</h3><p>{offers ? "Tell the sponsor how you would do it. They choose one person." : `A place is held for ${holds(terms)}, so that you can work without a race.`}</p><Button look="main" onClick={() => signedOut ? go("/auth/sign-in", "enter") : setTray(true)}>{signedOut ? "Sign in to take part" : offers ? "Write an offer" : "Take a place"}</Button></section>}
        {place && <section className="ask"><h3>Your place is held.</h3><p>Deliver within {holds(terms)}. Everything you need for it is under “Work”.</p><Button look="main" onClick={() => go(`/agreements/${id}/work`, "none")}>Go to the work</Button></section>}
        {offered && <section className="ask"><h3>Your offer is with the sponsor.</h3><p>They choose one person, {day(terms.submissionDeadline)} at the latest. You hear from us either way.</p></section>}
        <SealCheck id={id} terms={terms} onPrint={onPrint} />
        {record && role !== "sponsor" && <section><h3>This sponsor</h3><p>{count(record.funded, "agreement", "agreements")} with a reward in escrow so far, {record.paid} paid out, {record.returned + record.unsettled || "none"} taken back.</p></section>}
      </aside>
      <Tray open={tray} onClose={() => setTray(false)} place="middle" title={homeless ? "First: where should the reward go?" : offers ? "Your offer for exactly this text" : "You accept exactly this text"}>
        <div className="crown" data-picture="seal">
          <div className="crown-seal"><Seal print={terms.manifestHash} size={172} /><Digits value={terms.manifestHash} /></div>
          {homeless ? <WalletForm /> : <Accept terms={terms} offers={offers} onDone={text => {
            set(offers ? { offers: { ...store.offers, [id]: text } } : { places: [...store.places, id] });
            setTray(false); say(offers ? "Your offer is sent." : "Your place is held."); go(`/agreements/${id}/work`, "none");
          }} />}
        </div>
      </Tray>
    </div>
  );
}

function Accept({ terms, offers, onDone }: { terms: Terms; offers: boolean; onDone: (text: string) => void }) {
  const [text, setText] = useState(""), [tried, setTried] = useState(false), rules = terms.policies!.participation;
  return (
    <form onSubmit={event => { event.preventDefault(); setTried(true); if (!offers || !short(text)) onDone(text.trim()); }}>
      <ul className="agree"><li>You deliver {terms.deliverables.length === 1 ? terms.deliverables[0].name === "changes" ? "your changes" : terms.deliverables[0].name : `${terms.deliverables.length} files`} {offers ? "if the sponsor chooses you" : `within ${holds(terms)}`}, {day(terms.submissionDeadline)} at the latest.</li><li>You can deliver {(rules.maxRevisions ?? 1) === 1 ? "once" : `${lower(count(rules.maxRevisions!, "time", "times"))}, and the last one counts`}.</li><li>{wins(terms)}</li></ul>
      {offers && <Reason label="How would you do it?" value={text} onChange={setText} tried={tried} hint="The sponsor reads it next to the others." />}
      <div className="tray-actions"><Button type="submit" look="main">{offers ? "Send the offer" : "Accept and take a place"}</Button></div>
    </form>
  );
}
