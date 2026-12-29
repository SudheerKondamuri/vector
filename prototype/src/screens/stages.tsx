import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { workCommands } from "@/lib/app-data/cli-commands";
import { participantName } from "@/lib/app-data/selectors";
import type { CandidateView, Material } from "@/lib/app-data/types";
import { go } from "../router";
import { document, file, set, useStore, type Person, type Terms } from "../data";
import type { StageKey } from "../lib/course";
import { finding, how, numbers, PERSON, state, verdict, wins } from "../lib/judge";
import { count, date, day, lower, money, noun, type Row } from "../lib/say";
import { Evidence, Range } from "../ui/evidence";
import { Button, Copy, Fingerprint, Tray } from "../ui/kit";
import { ends, Paper } from "../ui/paper";
import { Change, Delivered, Design } from "../ui/sheet";
import { WalletForm } from "./onboarding";

export interface StageProps { id: string; terms: Terms; person: Person; role: Row["role"] | null; entry: string | null; open: (stage: StageKey, entry?: string | null) => void; say: (text: string, stay?: boolean) => void }

const size = (bytes: number) => bytes < 1024 ? `${bytes} bytes` : bytes < 1_048_576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`;
const Head = ({ title, children }: { title: string; children?: ReactNode }) => <header className="panel-head"><h2>{title}</h2>{children && <p>{children}</p>}</header>;
const Sign = ({ status }: { status: string }) => <svg className="sign" data-status={status} width="20" height="20" viewBox="-10 -10 20 20" aria-hidden="true">{status === "passed" ? <><circle r="8" /><path d="M-3.600 .2L-1 2.800L3.800 -2.800" /></> : status === "failed" ? <><circle r="8" /><path d="M-3 -3L3 3M3 -3L-3 3" /></> : <circle r="7.500" />}</svg>;

/** A reason that others read later. The rules ask for at least twelve characters. */
function Reason({ label, value, onChange, tried, hint }: { label: string; value: string; onChange: (value: string) => void; tried: boolean; hint?: string }) {
  const id = useId(), short = value.trim().length < 12;
  return <div className="reason" data-error={tried && short || undefined}><label htmlFor={id}>{label}</label><textarea id={id} rows={3} maxLength={2000} value={value} aria-invalid={tried && short || undefined} aria-describedby={`${id}-more`} onChange={event => onChange(event.target.value)} /><p id={`${id}-more`}>{tried && short ? "Please write a whole sentence. The others rely on it." : hint}</p></div>;
}

// ── Terms ──────────────────────────────────────────────────────────────────

export function TermsStage({ id, terms, person, role, say }: StageProps) {
  const store = useStore(), seat = person.appointments.find(item => item.id === id), answer = store.accepted[id], [tray, setTray] = useState(false), [refuse, setRefuse] = useState(false), [reason, setReason] = useState("");
  const record = terms.sponsorRecord, offers = terms.policies!.participation.mode === "assigned", place = store.places.includes(id), signedOut = !store.signedIn;
  const asked = role === "reviewer" && seat && !seat.accepted;
  return (
    <div className="terms">
      {(asked || !role || place) && <aside className="margin" aria-label="What you can do now">
        {asked && (answer === undefined ? <><h2>Will you review it?</h2><p>You are the {seat.role === "primary" ? "first" : "second"} reviewer. You decide only if somebody objects, or if the sponsor does not decide in time.</p>
          {refuse ? <form onSubmit={event => { event.preventDefault(); set({ accepted: { ...store.accepted, [id]: false } }); say("You declined."); }}><Reason label="Why not? The sponsor reads it. You may leave it empty." value={reason} onChange={setReason} tried={false} /><div className="choices"><Button type="submit" look="main">Decline</Button><Button onClick={() => setRefuse(false)}>Back</Button></div></form>
            : <div className="choices"><Button look="main" onClick={() => { set({ accepted: { ...store.accepted, [id]: true } }); say("You accepted."); }}>Yes, I will</Button><Button onClick={() => setRefuse(true)}>No</Button></div>}</>
          : <><h2>{answer ? "You said yes." : "You said no."}</h2><p>{answer ? "The task opens when the sponsor has paid the reward into escrow. You hear from us if somebody objects." : "The sponsor has to ask somebody else. Nothing more is needed from you."}</p></>)}
        {!role && <><h2>{offers ? "Do you want to do it?" : "Take a place"}</h2><p>{offers ? "Tell the sponsor how you would do it. They choose one person." : `${count(terms.availableSlots, "place is", "places are")} free. A place is held for ${holds(terms)}, so that you can work without a race.`}</p><Button look="main" onClick={() => signedOut ? go("/auth/sign-in", "enter") : setTray(true)}>{signedOut ? "Sign in to take part" : offers ? "Write an offer" : "Take a place"}</Button></>}
        {place && <><h2>Your place is held.</h2><p>Deliver within {holds(terms)}. The commands for your agent are under “Work”.</p><Button look="main" onClick={() => go(`/agreements/${id}/work`, "none")}>Go to the work</Button></>}
      </aside>}
      <Paper terms={terms} />
      <aside className="margin" aria-label="About this text">
        <h2>This text is fixed</h2><p>Its fingerprint is part of the escrow contract. If anybody changed one letter, the fingerprints would not match.</p><Fingerprint value={terms.manifestHash} />
        {record && role !== "sponsor" && <><h2>This sponsor</h2><p>{count(record.funded, "task", "tasks")} with a reward in escrow so far, {record.paid} paid out, {record.returned + record.unsettled || "none"} taken back.</p></>}
      </aside>
      <Tray open={tray} onClose={() => setTray(false)} title={offers ? "Your offer" : "You accept exactly this text"}>
        {store.who === "new" && !store.wallet ? <><p className="tray-text">One thing first: the reward needs an address to go to.</p><WalletForm /></>
          : <Accept terms={terms} offers={offers} onDone={() => { set({ places: [...store.places, id] }); setTray(false); say("Your place is held."); go(`/agreements/${id}/work`, "none"); }} />}
      </Tray>
    </div>
  );
}

function holds(terms: Terms) {
  const seconds = terms.policies!.participation.reservationSeconds ?? 1800;
  return seconds >= 7200 ? `${seconds / 3600} hours` : `${seconds / 60} minutes`;
}

function Accept({ terms, offers, onDone }: { terms: Terms; offers: boolean; onDone: () => void }) {
  const [text, setText] = useState(""), [tried, setTried] = useState(false), rules = terms.policies!.participation;
  return (
    <form onSubmit={event => { event.preventDefault(); setTried(true); if (!offers || text.trim().length >= 12) onDone(); }}>
      <ul className="agree"><li>You deliver {terms.deliverables.length === 1 ? terms.deliverables[0].name === "changes" ? "your changes" : terms.deliverables[0].name : `${terms.deliverables.length} files`} {offers ? "if the sponsor chooses you" : `within ${holds(terms)}`}, {day(terms.submissionDeadline)} at the latest.</li><li>You can deliver {(rules.maxRevisions ?? 1) === 1 ? "once" : `${lower(count(rules.maxRevisions!, "time", "times"))}, and the last one counts`}.</li><li>{wins(terms)}</li></ul>
      {offers && <Reason label="How would you do it?" value={text} onChange={setText} tried={tried} hint="The sponsor reads it next to the others." />}
      <Fingerprint value={terms.manifestHash} />
      <div className="tray-actions"><Button type="submit" look="main">{offers ? "Send the offer" : "Accept and take a place"}</Button></div>
    </form>
  );
}

// ── Work ───────────────────────────────────────────────────────────────────

export function Work({ id, terms, person, role, entry, say }: StageProps) {
  const store = useStore(), proposals = person.proposals[id] ?? [], picked = store.picked[id], materials = person.materials[id] ?? terms.materials ?? [], [choice, setChoice] = useState<string | null>(null);
  const place = store.places.includes(id);
  if (proposals.length) return (
    <>
      <Head title={picked ? `${proposals.find(item => item.id === picked)!.participant} does it.` : "Who should do it?"}>{picked ? `They hold the task for ${holds(terms)}. The others were told, and their offers are kept.` : `The one you choose holds the task for ${holds(terms)}. You read every offer before you decide, and nobody sees the offers of the others.`}</Head>
      <div className="columns">{proposals.map(item => (
        <article key={item.id} className="column" data-lit={picked === item.id || undefined} data-dim={picked && picked !== item.id || undefined} data-asked={entry === item.id || undefined}>
          <div className="sheet" data-grow={`${item.id}@${id}`}><h3>{item.participant}</h3><p className="sheet-note">{record(item.record)}</p><div className="prose">{item.message.split("\n\n").map(part => <p key={part}>{part}</p>)}</div></div>
          {!picked && <Button look="main" onClick={() => setChoice(item.id)}>Choose {item.participant}</Button>}{picked === item.id && <p className="done"><Sign status="passed" /> Chosen</p>}
        </article>
      ))}</div>
      <Tray open={choice !== null} onClose={() => setChoice(null)} title={`Give the work to ${proposals.find(item => item.id === choice)?.participant}?`}>
        <p className="tray-text">They can start at once and hold the task for {holds(terms)}. If nothing is delivered by then, you can choose again.</p>
        <div className="tray-actions"><Button look="main" onClick={() => { set({ picked: { ...store.picked, [id]: choice! } }); setChoice(null); say("Chosen. They can start now."); }}>Give them the work</Button><Button onClick={() => setChoice(null)}>Not yet</Button></div>
      </Tray>
    </>
  );
  const commands = workCommands(id, terms.manifestHash);
  return (
    <>
      <Head title={place ? "Your place is held. Start here." : role === "participant" ? "What you work with" : "What the work starts from"}>{terms.work && "summary" in terms.work && typeof terms.work.summary === "string" ? terms.work.summary : materials.length ? "Everybody who takes part gets the same files." : "This task needs no files. The terms say everything."}</Head>
      {(place || role === "participant") && <div className="paper-code start"><header><span>Your agent runs this. It prepares a folder with the terms and the files.</span><Copy value={commands} label="Copy" /></header><pre tabIndex={0}>{commands}</pre></div>}
      <Files id={id} terms={terms} materials={materials} hidden={!role && terms.work?.access === "participants" && !place} />
    </>
  );
}

const record = ({ won, submitted }: { won: number; submitted: number }) => submitted ? won ? `Won ${won} of ${submitted} tasks here` : `Delivered ${submitted} times here, won none yet` : "New here";

/** What the page shows of a table. A long one was recorded only from its beginning, and then this says so. */
function rows(key: string, bytes: number) {
  const read = /\.csv$/.test(key) ? document(key) : undefined, whole = (file(key)?.length ?? 0) >= bytes;
  return read?.kind !== "table" ? size(bytes) : whole ? `${read.rows.length} rows, ${size(bytes)}` : `${size(bytes)}, the first ${read.rows.length} rows are shown`;
}
function Files({ id, terms, materials, hidden }: { id: string; terms: Terms; materials: Material[]; hidden: boolean }) {
  const [name, setName] = useState(materials[0]?.name ?? ""), shown = materials.find(item => item.name === name);
  if (hidden) return <p className="tasks-none">You get the files when you take a place, because they hold the names of customers.</p>;
  if (!materials.length) return null;
  const passed = terms.continues?.some(item => item.name === name);
  return (
    <div className="work">
      <ul className="pick" aria-label="Files">{materials.map(item => <li key={item.id}><button type="button" aria-pressed={item.name === name} onClick={() => setName(item.name)}><strong>{item.name}</strong><small>{item.repository ? `${item.repository.fileCount} files, fixed version` : rows(`${id}/${item.name}`, item.sizeBytes)}</small></button></li>)}</ul>
      {shown && <div className="sheet" role="region" aria-label={shown.name} tabIndex={0}>{shown.repository ? <div className="prose"><h3>{shown.name}</h3><p>A project with {shown.repository.fileCount} files, {size(shown.repository.contentBytes)} together. Everybody starts from the same version{shown.repository.source.kind === "git" ? <>, commit <code>{shown.repository.source.commit.slice(0, 10)}</code></> : null}.</p>{terms.work && "test" in terms.work && terms.work.test ? <p>Its own tests run with <code>{String(terms.work.test)}</code>.</p> : null}</div>
        : /\.png$/.test(shown.name) ? <img className="picture" src={file(`${id}/${shown.name}`)} alt={shown.name} /* eslint-disable-line @next/next/no-img-element -- a recorded file */ /> : <Delivered id={id} name={shown.name} />}
        {passed && <p className="sheet-note">This is the accepted work of an earlier task, byte for byte.</p>}</div>}
    </div>
  );
}

// ── Checks ─────────────────────────────────────────────────────────────────

/** Which delivery is shown. The lines above select it too. */
function Which({ props, entries }: { props: StageProps; entries: CandidateView[] }) {
  const review = props.person.reviews[props.id];
  if (entries.length < 2) return null;
  const at = props.entry ?? entries[0].id;
  return <div className="switch" role="group" aria-label="Whose delivery">{entries.map(item => <button key={item.id} type="button" aria-pressed={at === item.id} onClick={() => go(`/agreements/${props.id}/checks?entry=${item.id}`, "none", true)}>{participantName(review, item.id)}</button>)}</div>;
}

export function Checks(props: StageProps) {
  const { id, terms, person, entry } = props, review = person.reviews[id], entries = review?.candidates ?? [], [active, setActive] = useState<string | null>(null);
  const shown = entries.find(item => item.id === entry) ?? entries.find(item => item.id === review?.ownSubmission) ?? entries[0], sent = shown && person.submissions[shown.id];
  const [name, setName] = useState("");
  if (!shown || !sent) return <><Head title="Nothing is checked yet.">When somebody delivers, Vector checks the work within minutes, by the same rules for everybody.</Head><ol className="requirements">{terms.criteria.map(item => <li key={item.id}><Sign status="waiting" /><div><p>{item.description}</p><small>{how(item)}</small></div></li>)}</ol></>;
  const receipt = sent.receipts.at(-1), files = sent.changes?.length ? sent.changes.map(item => item.path) : sent.artifacts.map(item => item.name), shownFile = files.includes(name) ? name : files.find(item => /\.md$/.test(item)) ?? files[0];
  const own = shown.id === review.ownSubmission, failed = shown.outcomes.filter(item => item.status === "failed").length, open = shown.outcomes.filter(item => item.status !== "passed" && item.status !== "failed").length;
  const ties = Object.fromEntries(terms.criteria.filter(item => item.deliverable === shownFile).map(item => [item.id, finding(item, receipt?.results.find(each => each.criterion === item.id), state(shown, item.id)).places]));
  const [one] = noun(terms), who = own ? "Your" : `The ${one} of ${participantName(review, shown.id)}`, subject = own ? `${who} ${one}` : who;
  return (
    <>
      <Head title={failed && own ? `${subject}, version ${sent.submission.revision}.` : failed ? `${subject} fails ${lower(count(failed, "requirement"))}.` : open ? `${subject} passes the automatic checks.` : `${subject} meets every requirement.`}>{failed && own && terms.policies?.participation.maxRevisions && terms.policies.participation.maxRevisions > sent.submission.revision ? `Sent ${day(sent.submission.createdAt)}. The next version replaces it, and only the last one counts.` : open ? `${count(open, "requirement needs", "requirements need")} a person.` : `Checked ${day(sent.submission.createdAt)}.`}</Head>
      <Which props={props} entries={entries} />
      <Evidence active={active} ties={ties} layout={`${shown.id}${shownFile}`}
        left={<><ol className="requirements">{terms.criteria.map(item => {
          const status = state(shown, item.id), found = finding(item, receipt?.results.find(each => each.criterion === item.id), status), person_ = item.method === PERSON, said = person_ ? said_(props, shown.id, item.id) : null;
          return <li key={item.id} data-status={status} onMouseEnter={() => { setActive(item.id); }} onMouseLeave={() => setActive(null)}><Sign status={status} /><div><p>{item.description}</p>
            {person_ ? <small>{said ? `“${said}”` : status === "passed" || status === "failed" ? `The sponsor says: ${lower(verdict(status))}.` : "Waits for the sponsor."}</small> : <>{found.range && <Range {...found.range} />}{found.text && <small data-from={item.id}>{found.text}</small>}</>}</div></li>;
        })}</ol>
          {failed > 0 && own && <div className="again"><p>Your agent can send the next version with this command.</p><div className="paper-code"><pre tabIndex={0}>vector work submit</pre><Copy value="vector work submit" label="Copy" /></div></div>}
          {receipt && <details className="provenance"><summary>How this was checked</summary><dl className="facts"><div><dt>Checked by</dt><dd>Vector’s evaluator {receipt.evaluator.version}<Fingerprint value={receipt.evaluator.digest} /></dd></div><div><dt>Where</dt><dd>{receipt.environment.isolation ? `In a sealed ${receipt.environment.isolation} without a network` : "In a separate process"}, with Node.js {receipt.environment.runtime.replace(/^v/, "")}</dd></div><div><dt>The delivered files</dt><dd><Fingerprint value={receipt.bundleHash} /></dd></div><div><dt>This result</dt><dd><Fingerprint value={receipt.evidenceHash} /></dd></div>{receipt.hidden.length > 0 && <div><dt>Hidden until the end</dt><dd>{receipt.hidden.join(", ")}</dd></div>}</dl>
            <p>Anybody with access can repeat the check on their own computer and must get the same fingerprint.</p><div className="paper-code"><pre tabIndex={0}>{`vector evidence export ${shown.id}`}</pre><Copy value={`vector evidence export ${shown.id}`} label="Copy" /></div><ul className="limits">{receipt.limitations.map(item => <li key={item}>{item}</li>)}</ul></details>}</>}
        right={<div className="sheet-stack">{files.length > 1 && <div className="tabs on-dark" role="group" aria-label="Delivered files">{files.map(item => <button key={item} type="button" aria-pressed={item === shownFile} onClick={() => setName(item)}>{item}</button>)}</div>}<div className="sheet" data-picture={/\.png$/.test(shownFile) || undefined}>{sent.changes?.length ? <><h3>{shownFile}</h3><Change id={shown.id} path={shownFile} /></> : <Delivered id={shown.id} name={shownFile} />}</div></div>} />
    </>
  );
}

function said_({ person, id }: StageProps, submission: string, criterion: string) {
  return person.reviews[id].audit?.decisions.find(item => item.kind === "sponsor-assessment" && item.subject === `${submission}/${criterion}`)?.reason ?? null;
}

// ── Decision ───────────────────────────────────────────────────────────────

function Judge({ props, candidate, criteria }: { props: StageProps; candidate: CandidateView; criteria: Terms["criteria"] }) {
  const store = useStore(), left = criteria.filter(item => !["passed", "failed"].includes(state(candidate, item.id)));
  const [marks, setMarks] = useState<Record<string, "passed" | "failed">>({}), [reason, setReason] = useState(""), [tried, setTried] = useState(false), ready = left.every(item => marks[item.id]);
  function save(event: FormEvent) {
    event.preventDefault(); setTried(true);
    if (!ready || reason.trim().length < 12) return;
    set({ judged: { ...store.judged, ...Object.fromEntries(left.map(item => [`${candidate.id}/${item.id}`, { outcome: marks[item.id], reason: reason.trim() }])) } });
    props.say("Your decision is saved.", true);
  }
  return (
    <form className="judge" onSubmit={save}>
      <ul>{criteria.map(item => { const status = state(candidate, item.id), done = status === "passed" || status === "failed"; return (
        <li key={item.id}><p>{item.description}</p>{done ? <span className="done"><Sign status={status} />{verdict(status)}</span> : <div className="yesno" role="group" aria-label={item.description}><button type="button" aria-pressed={marks[item.id] === "passed"} onClick={() => setMarks({ ...marks, [item.id]: "passed" })}>Yes</button><button type="button" aria-pressed={marks[item.id] === "failed"} onClick={() => setMarks({ ...marks, [item.id]: "failed" })}>No</button></div>}</li>
      ); })}</ul>
      {left.length > 0 && ready && <><Reason label="Why?" value={reason} onChange={setReason} tried={tried} hint="They read it. You cannot change it later." /><Button type="submit" look="main">Save my decision</Button></>}
    </form>
  );
}

export function Decision(props: StageProps) {
  const { id, terms, person, role, entry } = props, store = useStore(), review = person.reviews[id], entries = review?.candidates ?? [], [tray, setTray] = useState<string | null>(null), [reason, setReason] = useState(""), [tried, setTried] = useState(false);
  const byPerson = terms.criteria.filter(item => item.method === PERSON), chosen = review?.nomination ?? null, winner = chosen?.id ?? review?.current?.winner ?? null, [one, many] = noun(terms), picture = terms.deliverables.some(item => item.name === "design.png");
  const asked = useRef<HTMLElement>(null);
  useEffect(() => { asked.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }, [entry]);
  if (terms.selection.method !== "sponsor-choice") return <Automatic {...props} />;
  if (!entries.length) return <Head title="There is nothing to decide yet.">{terms.selection.rules}</Head>;
  const mine = role === "sponsor" && review.stage === "sponsor-review", can = mine && !chosen, eligible = entries.filter(item => item.eligibility === "eligible");
  function choose(event: FormEvent) {
    event.preventDefault(); setTried(true);
    if (reason.trim().length < 12) return;
    set({ chosen: { ...store.chosen, [id]: { id: tray!, reason: reason.trim() } } }); setTray(null); props.say(`You chose ${participantName(review, tray!)}.`);
  }
  return (
    <>
      <Head title={chosen ? `${role === "sponsor" ? "You chose" : "The sponsor chose"} ${participantName(review, chosen.id)}.` : mine ? `Which ${one} wins?` : `The sponsor compares ${lower(count(entries.length, one, many))}.`}>{chosen ? `“${chosen.reason}”` : terms.selection.rules}</Head>
      <div className="columns" data-count={entries.length} data-pictures={picture || undefined}>{entries.map(item => {
        const text = document(`${item.id}/explanation.md`), lit = winner === item.id;
        return (
          <article key={item.id} ref={entry === item.id ? asked : undefined} className="column" data-lit={lit || undefined} data-dim={winner && !lit || undefined} data-asked={entry === item.id || undefined}>
            <h3>{item.id === review.ownSubmission ? "Yours" : participantName(review, item.id)}</h3>
            {picture ? <><div className="showcase" data-grow={`${item.id}@${id}`}><Design id={item.id} alt={`Design by ${participantName(review, item.id)}`} /><span className="ticket"><Design id={item.id} small alt="" /><small>on a ticket, 5 mm</small></span></div>{text && <Delivered id={item.id} name="explanation.md" />}</> : <div className="sheet" data-grow={`${item.id}@${id}`}><Delivered id={item.id} name={terms.deliverables[0].name} /></div>}
            {(mine || item.eligibility !== "pending") && <Judge key={item.eligibility} props={props} candidate={item} criteria={byPerson} />}
            {can && item.eligibility === "eligible" && <Button look="main" onClick={() => { setTray(item.id); setReason(""); setTried(false); }}>Choose this one</Button>}
            {can && item.eligibility === "ineligible" && <p className="small">It cannot win, because it does not meet every requirement.</p>}
          </article>
        );
      })}</div>
      {can && !eligible.length && <p className="onward small">You can choose a winner as soon as one of them meets every requirement.</p>}
      {chosen && mine && <div className="onward"><Button onClick={() => props.open("objections", null)}>What happens now</Button></div>}
      <Tray open={tray !== null} onClose={() => setTray(null)} title={`${tray ? participantName(review, tray) : ""} wins ${terms.reward.display}?`} wide={picture}>
        <form onSubmit={choose}>{picture && tray && <Design id={tray} alt="The design you are choosing" />}<p className="tray-text">You choose once. The others can object until {date(ends(terms, "challenge"))}. After that the money goes to the winner.</p>
          <Reason label={`Why this ${one}?`} value={reason} onChange={setReason} tried={tried} hint="Everybody who took part reads it." /><div className="tray-actions"><Button type="submit" look="main">Choose {tray ? participantName(review, tray) : ""}</Button><Button onClick={() => setTray(null)}>Not yet</Button></div></form>
      </Tray>
    </>
  );
}

function Automatic({ id, terms, person }: StageProps) {
  const review = person.reviews[id], standings = review?.standings ?? [], winner = review?.resolution?.winner ?? review?.current?.winner;
  return (
    <>
      <Head title="Nobody has to choose here.">{wins(terms)} The checks decide, and nobody can prefer one of them.</Head>
      {standings.length > 0 ? <ol className="ranking">{standings.map((item, index) => <li key={item.id}><strong>{index + 1}</strong><span>{item.own ? "You" : item.id ? participantName(review, item.id) : "Another participant"}</span><b>{item.result.toLocaleString("en-GB")}</b></li>)}</ol>
        : winner ? <p className="result"><Sign status="passed" />{winner === review.ownSubmission ? "You were" : `${participantName(review, winner)} was`} the first to meet every requirement.</p> : <p className="tasks-none">Nobody meets every requirement yet.</p>}
    </>
  );
}

// ── Objections ─────────────────────────────────────────────────────────────

/** Numbers that a statement and the work have in common, so that a reader finds them again. */
const marker = (both: Set<string>, one: Set<string>) => function Marked(text: string) {
  return text.split(/(\d+(?:[.,]\d+)?)/).map((part, index) => index % 2 && (both.has(part) || one.has(part)) ? <mark key={index} data-both={both.has(part) || undefined}>{part}</mark> : part);
};

export function Objections(props: StageProps) {
  const { id, terms, person, role, say } = props, store = useStore(), review = person.reviews[id], dispute = review?.disputes[0], [outcome, setOutcome] = useState<"upheld" | "dismissed" | null>(null), [reason, setReason] = useState(""), [tried, setTried] = useState(false);
  const until = ends(terms, "challenge"), reviewed = terms.policies?.settlement.reviewed !== false;
  if (!dispute) return (
    <>
      <Head title={review?.resolution ? "Nobody objected." : "Nobody has objected."}>{review?.resolution ? "The outcome is final." : `Everybody who takes part can object until ${date(until)}. ${reviewed ? "Then a reviewer who is not involved reads both sides and rules." : "Then the check runs once more, and that result stands."}`}</Head>
      {!review?.resolution && <ol className="requirements plain"><li><div><p>A participant can object to a rejection, to the winner, or to a check of their own work.</p></div></li><li><div><p>Both sides write down their reasons. The reviewer sees the same work and the same checks as everybody else.</p></div></li><li><div><p>If no reviewer answers in time, the objection lapses and the result stands. The terms say so from the start.</p></div></li></ol>}
    </>
  );
  const name = participantName(review, dispute.submissionId), said = said_(props, dispute.submissionId, dispute.criterion ?? ""), a = numbers(said ?? ""), b = numbers(dispute.reason), both = new Set([...a].filter(item => b.has(item))), some = new Set([...a, ...b].filter(item => !both.has(item) && Number(item) > 5));
  const criterion = terms.criteria.find(item => item.id === dispute.criterion), mark = marker(both, some), mine = role === "reviewer" && review.activeReviewer && !dispute.outcome, inputs = (person.materials[id] ?? []).filter(item => /\.csv$/.test(item.name)), report = terms.deliverables[0].name, readable = Boolean(document(`${dispute.submissionId}/${report}`));
  function rule(event: FormEvent) {
    event.preventDefault(); setTried(true);
    if (!outcome || reason.trim().length < 12) return;
    set({ ruled: { ...store.ruled, [dispute.id]: { outcome, reason: reason.trim() } } }); say("Your ruling is recorded.");
  }
  return (
    <>
      <Head title={dispute.outcome ? dispute.outcome === "upheld" ? "The objection is right." : "The rejection stands." : `“${criterion?.description}”`}>{dispute.outcome ? `“${dispute.ruling}”` : `This is the requirement that the sponsor and ${name} see differently.`}</Head>
      <div className="sides"><figure><figcaption>The sponsor rejects it</figcaption><blockquote>{mark(said ?? "")}</blockquote></figure><figure><figcaption>{name} objects</figcaption><blockquote>{mark(dispute.reason)}</blockquote></figure></div>
      <div className="case">
        {readable && <div><h3>The report they talk about</h3><div className="sheet"><Delivered id={dispute.submissionId} name={report} mark={mark} /></div></div>}
        <div className="case-side">
          {inputs.map(item => <div key={item.id}><h3>What it starts from</h3><div className="sheet"><Delivered id={id} name={item.name} mark={mark} /></div></div>)}
          {mine ? <form className="ruling" onSubmit={rule}><h3>Your ruling</h3>
            <div className="either" role="radiogroup" aria-label="Your ruling">{([["dismissed", "The rejection stands", "The report cannot win."], ["upheld", "The objection is right", "The requirement counts as met."]] as const).map(([value, label, more]) => <button key={value} type="button" role="radio" aria-checked={outcome === value} onClick={() => setOutcome(value)}><strong>{label}</strong><small>{more}</small></button>)}</div>
            {tried && !outcome && <p className="small" role="alert">Choose one of the two.</p>}
            <Reason label="Why?" value={reason} onChange={setReason} tried={tried} hint={`Both sides read it. Rule by ${day(ends(terms, "primary"))}.`} /><Button type="submit" look="main">Rule on it</Button></form>
            : !dispute.outcome && <p className="small">{role === "sponsor" ? "You wrote down your reason. Now a reviewer who is not involved decides." : "A reviewer who is not involved decides."} They have until {day(ends(terms, "primary"))}.</p>}
        </div>
      </div>
    </>
  );
}

// ── Payout ─────────────────────────────────────────────────────────────────

export function Payout({ id, terms, person, role }: StageProps) {
  const settlement = person.settlements[id], review = person.reviews[id], funded = settlement?.history.find(item => item.event === "funded"), paid = settlement?.history.find(item => item.event === "paid"), winner = review?.resolution?.winner, sent = winner ? person.submissions[winner] : null;
  const steps: { title: string; text: string; status: "done" | "next" | "later"; hash?: string | null }[] = [
    { title: "In escrow", text: funded ? `${terms.reward.display}, paid in ${day(funded.observedAt)}. Neither side can take it out alone.` : "The sponsor pays the reward into the escrow contract before the task opens.", status: funded ? "done" : "next", hash: funded?.txHash },
    { title: "Outcome final", text: review?.resolution ? "Nobody objected, so the result stands." : `After ${date(ends(terms, "challenge"))}, when nobody can object any more.`, status: review?.resolution ? "done" : funded ? "next" : "later" },
    { title: "Paid", text: paid ? `${terms.reward.display} went to the winner ${day(paid.observedAt)}.` : "The contract sends the reward straight to the winner’s wallet.", status: paid ? "done" : "later", hash: paid?.txHash },
  ];
  const list = <ol className="pays">{steps.map(item => <li key={item.title} data-status={item.status}><Sign status={item.status === "done" ? "passed" : "waiting"} /><div><strong>{item.title}</strong><p>{item.text}</p>{item.hash && <Fingerprint value={item.hash} />}</div></li>)}</ol>;
  if (paid && sent && winner) return <div className="paid"><section><header><h2>How it was paid</h2></header>{list}<p className="small">Each fingerprint is a transaction that anybody can look up on the test chain.</p></section><Got id={winner} title={role === "sponsor" ? "What you got" : "What was delivered"} files={sent.artifacts} /></div>;
  return (
    <>
      <Head title={funded ? "The money waits in escrow." : "Nothing is paid in yet."}>{`One result gets ${money(terms.reward)} ${terms.reward.symbol}. ${wins(terms)}`}</Head>
      {list}
      <p className="fallback">{terms.policies!.fallback.summary.split(". ").slice(0, 2).join(". ")}.</p>
    </>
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
      <header><h2>{title}</h2>{files.length > 1 && <div className="tabs" role="group" aria-label="Files">{files.map(item => <button key={item.name} type="button" aria-pressed={item.name === name} onClick={() => setName(item.name)}>{item.name}</button>)}</div>}</header>
      <div className="sheet"><Delivered id={id} name={name} /></div>
      {content !== undefined && <div className="choices"><Button onClick={save}>Download {name}</Button><span className="small">{size(shown.sizeBytes)}, exactly as it was checked</span></div>}
    </section>
  );
}
