import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import { stale, useLive } from "@/lib/app-data/live";
import type { OperationPart, ReviewerGrantRecord } from "@/lib/app-data/types";
import { count, date, day, time } from "@/lib/app-data/words";
import { useVectorApp } from "../app-provider";
import { Link, useTitle } from "../route";
import { Block } from "../ui/agent";
import { Mark } from "../ui/cords";
import { Button, Copy } from "../ui/kit";
import { Failed } from "../ui/sheet";

const ORDER: OperationPart["state"][] = ["attention", "ok", "off"], LOOK = 30_000;
const again = (text: string) => <>On the server, <code>{text}</code></>;

/** For the people who look after this Vector: whether every part of it works, who may review, and who is invited. */
export default function Administration() {
  const status = useLive("operations", vectorApi.operations, { every: LOOK }), { error } = status, data = error ? null : status.data, broken = data?.parts.filter(part => part.state === "attention").length ?? 0;
  useTitle("Administration");
  return (
    <main id="main" className="account admin">
      <div className="account-main">
        <h1 tabIndex={-1}>{error ? "The server does not say how it is." : !data ? "Looking at every part of the server." : !broken ? "Everything that is set up works." : `${count(broken, "thing needs", "things need")} attention.`}</h1>
        <p className="account-mail">{data ? `Checked at ${time(data.checkedAt)}. The page looks again every half a minute.` : error ? "So nothing here can be called working." : "This takes a moment."}</p>
        {error ? <><Failed error={error} again={status.again} />{isServiceUnavailableError(error) && <p className="admin-hint">{again("docker compose ps")} shows what is running, and <code>docker compose logs --tail 50 web db</code> why something is not.</p>}</> : data ? <Harness parts={ORDER.flatMap(state => data.parts.filter(part => part.state === state))} now={Date.parse(data.checkedAt)} /> : <i className="bone" style={{ height: 420 }} />}
      </div>
      <aside className="account-side"><Reviewers /><Invitation />
        <section><h2>An error with a reference</h2><p>When something unexpected goes wrong, the message ends with a reference such as 1a2b3c4d. The server writes down what happened under the same one.</p><Block title="On the server, with Docker Compose" text="docker compose logs --no-log-prefix | grep 1a2b3c4d" /></section>
        <p><Link className="inline" to="/settings">Your own account</Link></p>
      </aside>
    </main>
  );
}

const STEP = 4.5, OUT = 74;
/** Every part of the server hangs on its own line. The line of a broken one ends in a cross, and what is not set up is only dotted. */
function Harness({ parts, now }: { parts: OperationPart[]; now: number }) {
  const list = useRef<HTMLUListElement>(null), [spots, setSpots] = useState<number[]>([]);
  useLayoutEffect(() => {
    const box = list.current!, measure = () => setSpots([...box.children].map(item => (item as HTMLElement).offsetTop + 27)), watch = new ResizeObserver(measure);
    measure(); watch.observe(box); return () => watch.disconnect();
  }, [parts]);
  return (
    <div className="harness">
      <svg width={OUT + 10} height={(spots.at(-1) ?? 0) + 12} aria-hidden="true">{spots.length === parts.length && parts.map((part, index) => { const x = 4 + (parts.length - 1 - index) * STEP, y = spots[index], end = OUT - 4; return <g key={part.name} data-state={part.state}><path d={`M${x} 0V${y - 12}Q${x} ${y} ${x + 12} ${y}H${end - (part.state === "attention" ? 9 : 4)}`} /><g transform={`translate(${end} ${y})`}><Mark sign={part.state === "ok" ? "passed" : part.state === "off" ? "free" : "failed"} k={1.15} /></g></g>; })}</svg>
      <ul ref={list}>{parts.map(part => (
        <li key={part.name} data-state={part.state}>
          <p><strong>{part.name}</strong><span className="sr">{part.state === "ok" ? " works." : part.state === "off" ? " is not set up, or not known." : " needs attention."} </span>{part.at && <time dateTime={part.at}>{part.state === "attention" ? `since ${day(part.at, now)}, ${time(part.at)}` : `at ${time(part.at)}`}</time>}</p>
          <p>{part.text}</p>
          {part.tasks && <ul>{part.tasks.map(({ id, note }) => <li key={id}><code>{id}</code>{note && <span>{note}</span>}</li>)}</ul>}
          {part.todo && <p className="harness-todo">{part.todo}</p>}
          {part.commands && part.commands.length > 0 && <Block title="On the server, with Docker Compose" text={part.commands.join("\n")} />}
        </li>
      ))}</ul>
    </div>
  );
}

/** Sending a form with one address in it. */
function useForm() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<void>) => { setBusy(true); setError(null); try { await work(); } catch (failure) { setError(failure instanceof Error ? failure.message : "That did not work. Please try again."); } finally { setBusy(false); } };
  return { busy, error, run };
}

/** Who may be asked to review. */
function Reviewers() {
  const { notify } = useVectorApp(), grants = useLive("grants", vectorApi.listReviewerGrants, { fresh: 0 }), { busy, error, run } = useForm(), [email, setEmail] = useState(""), head = useRef<HTMLHeadingElement>(null), active = grants.data?.grants.filter(grant => !grant.revokedAt);
  const changed = async (said: string) => { notify(said); stale("grants"); await grants.again(); };
  const allow = (event: FormEvent) => { event.preventDefault(); void run(async () => { await vectorApi.grantReviewer(email.trim()); setEmail(""); await changed("Sponsors can ask them to review now."); }); };
  return (
    <section><h2 ref={head} tabIndex={-1}>Who may review</h2><p>Sponsors choose from these people. A reviewer can decide where a reward goes, so allow only people whom you trust to judge fairly.</p>
      {!active ? grants.error ? <Failed error={grants.error} again={grants.again} /> : <i className="bone" style={{ height: 96 }} /> : active.length > 0 && <ul className="grants">{active.map(grant => <Grant key={`${grant.userId} ${grant.grantedAt}`} grant={grant} onGone={async () => { await changed("They can no longer review."); head.current?.focus(); }} />)}</ul>}
      <form className="line-form" onSubmit={allow}><label htmlFor="grant-email">The address of their account</label><input id="grant-email" type="email" required value={email} onChange={event => setEmail(event.target.value)} /><Button type="submit" busy={busy}>Allow them</Button></form>{error && <p className="problem" role="alert">{error}</p>}
    </section>
  );
}

function Grant({ grant, onGone }: { grant: ReviewerGrantRecord; onGone: () => Promise<void> }) {
  const [asking, setAsking] = useState(false), { busy, error, run } = useForm(), keep = useRef<HTMLButtonElement>(null), ask = useRef<HTMLButtonElement>(null), who = grant.email ?? "Closed account";
  useLayoutEffect(() => { if (asking) keep.current?.focus(); }, [asking]);
  return (
    <li>{asking ? <><p><strong>Take the right to review from {who}?</strong><span>They can no longer decide anything, not even in agreements that already name them. There, only the other reviewer is left.</span></p>
      <div className="choices"><Button look="main" busy={busy} onClick={() => void run(async () => { await vectorApi.revokeReviewer(grant.userId); await onGone(); })}>Take it away</Button><button ref={keep} type="button" className="button button-quiet" disabled={busy} onClick={() => { setAsking(false); window.requestAnimationFrame(() => ask.current?.focus()); }}>Leave it</button></div>{error && <p className="problem" role="alert">{error}</p>}</>
      : <><p>{who}<span>Since {date(grant.grantedAt)}</span></p><button ref={ask} type="button" className="button button-text" aria-label={`Remove ${who}`} onClick={() => setAsking(true)}>Remove</button></>}</li>
  );
}

function Invitation() {
  const { busy, error, run } = useForm(), [email, setEmail] = useState(""), [made, setMade] = useState<{ email: string; token: string; expiresAt: string } | null>(null), link = made && `${window.location.origin}/workspace?invite=${made.token}`, box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (made) box.current?.focus(); }, [made]);
  return (
    <section><h2>Invite somebody</h2><p>They get an email with a link to create an account. It works once, for seven days.</p>
      <form className="line-form" onSubmit={event => { event.preventDefault(); void run(async () => { setMade(await vectorApi.createInvitation(email.trim())); setEmail(""); }); }}><label htmlFor="invite-email">Their email address</label><input id="invite-email" type="email" required value={email} onChange={event => setEmail(event.target.value)} /><Button type="submit" busy={busy}>Invite them</Button></form>{error && <p className="problem" role="alert">{error}</p>}
      {made && link && <div ref={box} className="secret" tabIndex={-1}><p><strong>{made.email} is invited until {date(made.expiresAt)}.</strong> You can also send the link yourself. Vector shows it only this once.</p><div className="secret-line"><code>{link}</code><Copy value={link} label="Copy the link" /></div></div>}
    </section>
  );
}
