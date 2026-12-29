import { useState, type FormEvent, type ReactNode } from "react";
import { set, usePerson, useStore } from "../data";
import { count, lower } from "../lib/say";
import { go, Link } from "../router";
import { PEOPLE } from "../shell";
import { Button, Copy, Tray } from "../ui/kit";
import { WalletForm } from "./wallet";
import { Offline } from "./fresh";

const Part = ({ title, children }: { title: string; children: ReactNode }) => <section className="part"><h2>{title}</h2><div>{children}</div></section>;

/** Changing the wallet is the most dangerous thing in an account, so it says every step before the first one. */
function Replace({ running, onDone }: { running: number; onDone: () => void }) {
  const [step, setStep] = useState(0), steps = [["Sign with the new wallet", "This shows that you control it."], ["Confirm with the old wallet, or with your password", "So nobody who only has your session can do it."], ["Wait two days", "You get an email at once, and until then you can stop it with one click."]];
  return (
    <div className="replace"><p className="tray-text">{running ? `${count(running, "agreement keeps", "agreements keep")} the old wallet, because it is written in their terms. Only new ones use the new wallet.` : "No agreement uses the old wallet now."}</p>
      <ol>{steps.map(([title, text], index) => <li key={title} data-now={step === index || undefined} data-done={step > index || undefined}><strong>{title}</strong><span>{text}</span></li>)}</ol>
      <div className="tray-actions"><Button look="main" onClick={() => step < 2 ? setStep(step + 1) : onDone()}>{["Sign with the new wallet", "Confirm with the old wallet", "Done"][step]}</Button>{step < 2 && <Button onClick={onDone}>Keep the old one</Button>}</div><p className="small">In this prototype the buttons only go on. No wallet is asked.</p></div>
  );
}

/** The account: who you are for others, where money goes, and how you get in. */
export function Account() {
  const store = useStore(), person = usePerson(), [name, email] = PEOPLE[store.who], [called, setCalled] = useState(name), [said, setSaid] = useState(""), [tray, setTray] = useState(false), [asked, setAsked] = useState(false);
  if (store.view === "offline") return <main id="main"><Offline what="Your account could not be loaded." /></main>;
  const wallet = person.account.wallet, address = wallet?.address ?? store.wallet, running = wallet?.agreements ?? 0, record = person.participation.record, given = Object.values(person.terms).find(item => item.sponsorRecord)?.sponsorRecord, keys = person.account.keys.length + (store.key ? 1 : 0);
  const save = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const next = String(new FormData(event.currentTarget).get("name")).trim(); if (next) { setCalled(next); setSaid("Saved."); } };
  return (
    <main id="main" className="account">
      <div className="account-main">
        <h1 tabIndex={-1}>{called}</h1><p className="account-mail">{email}</p><p className="sr" role="status">{said}</p>
        <Part title="Name"><form className="line-form" onSubmit={save}><input name="name" aria-label="Your name" defaultValue={called} maxLength={60} required autoComplete="name" /><Button type="submit">Save</Button>{said && <span className="small">{said}</span>}</form></Part>
        <Part title="Wallet">{address ? <>
          <p className="wallet-line"><code>{address.length > 20 ? `${address.slice(0, 10)}…${address.slice(-8)}` : address}</code>{address.length > 20 && <Copy value={address} />}</p>
          <p>{running ? `${count(running, "agreement uses", "agreements use")} it now. ` : ""}{store.who === "sponsor" ? "Rewards that you give are paid from it, and come back to it if nobody wins." : store.who === "reviewer" ? "You sign your rulings with it." : "Rewards that you win go there."} Vector never holds your keys.</p>
          <div className="choices"><Button onClick={() => setTray(true)}>Replace it</Button><button type="button" className="inline" onClick={() => setAsked(true)}>Add the test network and its token to the wallet</button></div>{asked && <p className="small" role="status">In the application your wallet opens and asks you. Nothing was sent here.</p>}</>
          : <WalletForm pays={store.intent === "give"} />}</Part>
        <Part title="Agents"><p>{keys ? `${count(keys, "key works", "keys work")} for this account.` : "No agent has a key for this account."} An agent with a key can take places and deliver. It cannot change this page.</p><div className="choices"><Button onClick={() => go("/developers#keys", "fade")}>{keys ? "See the keys" : "Give your agent a key"}</Button></div></Part>
        <Part title="Reviewing"><p>{store.who === "reviewer" ? "You may review. Sponsors can ask you, and you say yes or no each time." : "Only people whom an administrator knows may review, never agents. Ask yours if you want to."}</p></Part>
        <Part title="Password"><p>We send a link to {email}. It works once, for one hour.</p><div className="choices"><Button onClick={() => setSaid("The link is on its way.")}>{said === "The link is on its way." ? "Sent" : "Send me the link"}</Button></div></Part>
        <Part title="Signed in"><p>You are signed in here. If you lost a device, sign out everywhere.</p><div className="choices"><Button onClick={() => { set({ signedIn: false }); go("/auth/sign-in", "enter"); }}>Sign out</Button><Button onClick={() => { set({ signedIn: false }); go("/auth/sign-in", "enter"); }}>Sign out everywhere</Button></div></Part>
      </div>
      <aside className="account-side" aria-label="What others see">
        <h2>What others see of you</h2>
        {store.who === "sponsor" && given ? <><div className="sheet"><h3>This sponsor</h3><p>{count(given.funded, "agreement", "agreements")} with a reward in escrow so far, {given.paid} paid out, {given.returned + given.unsettled || "none"} taken back.</p></div><p>Everybody who reads your terms sees this. Your name and your email address are not there.</p></>
          : store.who === "reviewer" ? <><div className="sheet"><h3>{called}</h3><p>Accepted to review {lower(count(person.appointments.filter(item => item.accepted).length, "agreement"))}.</p></div><p>Only sponsors who ask you see your name. Participants see that somebody reviews, but not who.</p></>
            : <><div className="sheet"><h3>{called}</h3><p>{record.submitted ? `${record.won ? `Won ${record.won} of ${record.submitted} agreements here` : `Delivered ${lower(count(record.submitted, "time"))} here and won none yet`}. ${record.lapsed ? `Let ${lower(count(record.lapsed, "place"))} go unused.` : "Never let a place go unused."}` : "New here. This would be their first agreement."}</p></div><p>A sponsor sees this next to an offer that you send. For everybody else you are “Participant 1”. Nobody sees your email address.</p></>}
        <p><Link className="inline" to="/explore">Read how open work looks to others</Link></p>
      </aside>
      <Tray open={tray} onClose={() => setTray(false)} title="Another wallet"><Replace running={running} onDone={() => setTray(false)} /></Tray>
    </main>
  );
}
