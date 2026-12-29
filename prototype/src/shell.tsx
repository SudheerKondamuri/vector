import { useState, type ReactNode } from "react";
import { go, Link, useRoute } from "./router";
import { restart, set, useStore, usePerson, type Person, type View, type Who } from "./data";
import { count, day, lower, roleOf } from "./lib/say";
import { Button, Tray } from "./ui/kit";

/** The mark and the word exactly as on the landing page. */
export const Brand = ({ to }: { to: string }) => <Link to={to} className="brand" aria-label="Vector home"><span className="brand-mark" aria-hidden="true"><i /><i /></span><span className="brand-word">VECTOR</span></Link>;

const PEOPLE: Record<Who, [string, string]> = { sponsor: ["Sponsor", "sponsor@example.test"], participant: ["Participant", "participant@example.test"], reviewer: ["Reviewer", "reviewer@example.test"], new: ["New account", "you@example.test"] };
const NAV = [["/workspace", "Workspace"], ["/explore", "Explore"], ["/developers", "Developers"]] as const;

type Note = Person["notifications"][number];
const TOLD: Record<string, (times: number, who: Who) => string> = {
  "appointment-accepted": times => times > 1 ? "Both reviewers said yes." : "A reviewer said yes.",
  "appointed": () => "A sponsor asks you to review it.",
  "verification-complete": (times, who) => who === "participant" ? "Your work is checked." : `${count(times, "result is", "results are")} checked.`,
  "proposal-received": times => `${count(times, "person wants", "people want")} to do it.`,
  "dispute-opened": () => "A participant objects to a decision.",
};
/** What happened to one task belongs together: one entry for every task, the newest first. */
function byTask(notes: Note[], who: Who) {
  const tasks = new Map<string, Note[]>();
  for (const note of notes) tasks.set(note.taskId, [...tasks.get(note.taskId) ?? [], note]);
  return [...tasks.values()].map(list => {
    const kinds = new Map<string, Note[]>(); for (const note of list) kinds.set(note.kind, [...kinds.get(note.kind) ?? [], note]);
    return { id: list[0].taskId, title: list[0].taskTitle, at: list[0].createdAt, fresh: list.some(item => !item.readAt), text: [...kinds].map(([kind, same]) => TOLD[kind]?.(same.length, who) ?? same[0].message).join(" ") };
  });
}

export function Shell({ children }: { children: ReactNode }) {
  const { path, parts } = useRoute(), store = useStore(), person = usePerson();
  const [tray, setTray] = useState<"news" | "account" | null>(null);
  const news = store.view === "empty" ? [] : byTask(person.notifications, store.who), unread = store.read ? 0 : news.filter(item => item.fresh).length;
  const here = parts[0] !== "agreements" ? path : parts[1] === "local" || roleOf(person, store.places, parts[1] ?? "") ? "/workspace" : "/explore";
  return (
    <div className="app">
      <a className="skip" href="#main">Skip to the content</a>
      <header className="bar">
        <Brand to="/workspace" />
        <nav aria-label="Main">{NAV.map(([to, label]) => <Link key={to} to={to} aria-current={here === to ? "page" : undefined}>{label}</Link>)}</nav>
        <div className="bar-end">
          <span className="net" title="Vector runs on a test network. The money here has no value.">Test network</span>
          <button type="button" className="bar-icon" aria-label={unread ? `Notifications, news about ${lower(count(unread, "task"))}` : "Notifications"} onClick={() => setTray("news")}>
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M4.500 13.500V9a5.500 5.500 0 0 1 11 0v4.500l1.200 1.700H3.300zM8 17.300h4" /></svg>{unread > 0 && <i>{unread}</i>}
          </button>
          <button type="button" className="bar-me" aria-label="Your account" onClick={() => setTray("account")}>{PEOPLE[store.who][0].slice(0, 1)}</button>
        </div>
      </header>
      {children}
      <Tray open={tray === "news"} onClose={() => setTray(null)} title="Notifications">
        {!news.length ? <p className="tray-text">Nothing yet. Vector writes here when something happens to a task of yours.</p> : (
          <>
            <ul className="news">{news.map(item => <li key={item.id} data-new={!store.read && item.fresh || undefined}><button type="button" onClick={() => { setTray(null); go(`/agreements/${item.id}`, "fade"); }}><strong>{item.title}</strong><time dateTime={item.at}>{day(item.at)}</time><span>{item.text}</span></button></li>)}</ul>
            {unread > 0 && <Button onClick={() => set({ read: true })}>Mark all as read</Button>}
          </>
        )}
      </Tray>
      <Tray open={tray === "account"} onClose={() => setTray(null)} title={PEOPLE[store.who][0]}>
        <dl className="facts"><div><dt>Signed in as</dt><dd>{PEOPLE[store.who][1]}</dd></div><div><dt>Wallet</dt><dd>{store.who === "new" ? store.wallet ?? "None linked yet" : "Linked. Rewards and refunds go there."}</dd></div><div><dt>Network</dt><dd>Local test chain, without real money</dd></div></dl>
        <div className="tray-actions">{store.who === "new" && <Button onClick={() => { setTray(null); go("/onboarding", "enter"); }}>Continue the setup</Button>}<Button onClick={() => { setTray(null); set({ signedIn: false }); go("/auth/sign-in", "enter"); }}>Sign out</Button></div>
      </Tray>
    </div>
  );
}

const VIEWS: [View, string][] = [["ready", "Recorded data"], ["loading", "Loading"], ["empty", "Nothing yet"], ["offline", "Service unreachable"]];
/** Not a part of the design: it changes who looks and what state the page is in. */
export function Controls() {
  const { who, view } = useStore(), [open, setOpen] = useState(false);
  return (
    <aside className="controls" data-open={open || undefined} aria-label="Prototype controls">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>Prototype</button>
      {open && <div>
        <fieldset><legend>Look as</legend>{(Object.keys(PEOPLE) as Who[]).map(id => <label key={id}><input type="radio" name="who" checked={who === id} onChange={() => { set({ who: id, signedIn: true, view: "ready" }); go("/workspace"); }} />{PEOPLE[id][0]}</label>)}</fieldset>
        <fieldset><legend>Show</legend>{VIEWS.map(([id, label]) => <label key={id}><input type="radio" name="view" checked={view === id} onChange={() => set({ view: id })} />{label}</label>)}</fieldset>
        <button type="button" onClick={() => { restart(); go("/workspace"); }}>Undo everything I did here</button>
        <p>Recorded from a real local run on 29 December. Nothing you do here is sent anywhere.</p>
      </div>}
    </aside>
  );
}
