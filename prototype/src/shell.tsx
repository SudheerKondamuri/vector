import { useCallback, useEffect, useState, type ReactNode } from "react";
import { go, Link, useRoute } from "./router";
import { restart, set, useStore, usePerson, type Person, type View, type Who } from "./data";
import { count, day, lower, roleOf } from "./lib/say";
import { Button, Tray } from "./ui/kit";
import { Palette } from "./ui/palette";
import { Seal } from "./ui/seal";

/** The mark and the word exactly as on the landing page. */
export const Brand = ({ to }: { to: string }) => <Link to={to} className="brand" aria-label="Vector home"><span className="brand-mark" aria-hidden="true"><i /><i /></span><span className="brand-word">VECTOR</span></Link>;

export const PEOPLE: Record<Who, [string, string]> = { sponsor: ["Sponsor", "sponsor@example.test"], participant: ["Participant", "participant@example.test"], reviewer: ["Reviewer", "reviewer@example.test"], new: ["New account", "you@example.test"] };
const NAV = [["/workspace", "Workspace", "M3 5.500H17M3 10H12M3 14.500H15"], ["/explore", "Explore", "M10 3V17M3 10H17M5.300 5.300L14.700 14.700M14.700 5.300L5.300 14.700"], ["/settlements", "Money", "M3 6C8 6 8 10 13 10H17M3 14C8 14 8 10 13 10"], ["/developers", "Developers", "M7 5.500L2.500 10L7 14.500M13 5.500L17.500 10L13 14.500"]] as const;

type Note = Person["notifications"][number];
const TOLD: Record<string, (times: number, who: Who) => string> = {
  "appointment-accepted": times => times > 1 ? "Both reviewers said yes." : "A reviewer said yes.",
  "appointed": () => "A sponsor asks you to review it.",
  "verification-complete": (times, who) => who === "participant" ? "Your work is checked." : `${count(times, "result is", "results are")} checked.`,
  "proposal-received": times => `${count(times, "person wants", "people want")} to do it.`,
  "dispute-opened": () => "A participant objects to a decision.",
};
/** What happened to one agreement belongs together: one entry for each, the newest first. */
function byTask(notes: Note[], who: Who) {
  const tasks = new Map<string, Note[]>();
  for (const note of notes) tasks.set(note.taskId, [...tasks.get(note.taskId) ?? [], note]);
  return [...tasks.values()].map(list => {
    const kinds = new Map<string, Note[]>(); for (const note of list) kinds.set(note.kind, [...kinds.get(note.kind) ?? [], note]);
    return { id: list[0].taskId, title: list[0].taskTitle, at: list[0].createdAt, fresh: list.some(item => !item.readAt), text: [...kinds].map(([kind, same]) => TOLD[kind]?.(same.length, who) ?? same[0].message).join(" ") };
  });
}

const KEYS: [string, [string[], string][]][] = [
  ["Everywhere", [[["Ctrl", "K"], "Go to anything"], [["?"], "This list"], [["Esc"], "Close what is open"]]],
  ["In the workspace", [[["←", "→"], "What waits for you, one after the other"], [["J", "K"], "Up and down the list"], [["Enter"], "Open an agreement"], [["/"], "Find by name"], [["D"], "Lines by stage or by date"]]],
  ["In an agreement", [[["1", "to", "6"], "From the terms to the payout"], [["J", "K"], "Next and previous delivery"]]],
  ["While you judge", [[["←", "↑", "↓", "→"], "Move over the table"], [["Y"], "Meets the requirement"], [["N"], "Does not meet it"], [["Enter"], "Write the reason"], [["Ctrl", "Enter"], "Save it"]]],
];

export function Shell({ children }: { children: ReactNode }) {
  const { path, parts } = useRoute(), store = useStore(), person = usePerson();
  const [tray, setTray] = useState<"news" | "find" | "keys" | null>(null), close = useCallback(() => setTray(null), []), help = useCallback(() => setTray("keys"), []);
  const news = store.view === "empty" ? [] : byTask(person.notifications, store.who), unread = store.read ? 0 : news.filter(item => item.fresh).length;
  const here = parts[0] !== "agreements" ? path : ["local", "new"].includes(parts[1]) || roleOf(person, store, parts[1] ?? "") ? "/workspace" : "/explore";
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); setTray(now => now === "find" ? null : "find"); return; }
      if (event.metaKey || event.ctrlKey || event.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName) || document.querySelector("dialog[open]")) return;
      if (event.key === "?") { event.preventDefault(); setTray("keys"); }
      if (event.key === "/" && path !== "/workspace") { event.preventDefault(); setTray("find"); }
    };
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  }, [path]);
  return (
    <div className="app">
      <a className="skip" href="#main">Skip to the content</a>
      <header className="bar">
        <Brand to="/workspace" />
        <nav aria-label="Main">{NAV.map(([to, label, icon]) => <Link key={to} to={to} aria-current={here === to ? "page" : undefined}><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d={icon} /></svg><span>{label}</span></Link>)}</nav>
        <div className="bar-end">
          <button type="button" className="bar-find" onClick={() => setTray("find")}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.600" /><path d="M10.500 10.500L14 14" /></svg><span>Go to anything</span><kbd className="key">Ctrl K</kbd></button>
          <Link className="button button-quiet bar-new" to="/agreements/new" move="open"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.500V12.500M1.500 7H12.500" /></svg><span>New agreement</span></Link>
          <button type="button" className="bar-icon" aria-label={unread ? `Notifications, news about ${lower(count(unread, "agreement"))}` : "Notifications"} onClick={() => setTray("news")}>
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M4.500 13.500V9a5.500 5.500 0 0 1 11 0v4.500l1.200 1.700H3.300zM8 17.300h4" /></svg>{unread > 0 && <i>{unread}</i>}
          </button>
          <Link className="bar-me" to="/settings" aria-label="Your account" aria-current={path === "/settings" ? "page" : undefined}>{PEOPLE[store.who][0].slice(0, 1)}</Link>
        </div>
      </header>
      {children}
      <footer className="foot"><span>Test network. The money here has no value.</span><button type="button" onClick={help}>Keyboard shortcuts <kbd className="key">?</kbd></button></footer>
      <Palette open={tray === "find"} onClose={close} onHelp={help} />
      <Tray open={tray === "news"} onClose={close} title="What happened">
        {!news.length ? <p className="tray-text">Nothing yet. Vector writes here when something happens to an agreement of yours.</p> : <>
          <ul className="news">{news.map(item => <li key={item.id} data-new={!store.read && item.fresh || undefined}><button type="button" onClick={() => { close(); go(`/agreements/${item.id}`, "open"); }}><Seal print={person.terms[item.id]?.manifestHash ?? null} size={34} wires={3} /><span><strong>{item.title}</strong><span>{item.text}</span><time dateTime={item.at}>{day(item.at)}</time></span></button></li>)}</ul>
          {unread > 0 && <Button onClick={() => set({ read: true })}>Mark all as read</Button>}
        </>}
      </Tray>
      <Tray open={tray === "keys"} onClose={close} title="Keyboard shortcuts" place="middle"><div className="keys">{KEYS.map(([title, list]) => <section key={title}><h3>{title}</h3><dl>{list.map(([keys, does]) => <div key={does}><dt>{keys.map(key => key === "to" ? <span key={key}>to</span> : <kbd key={key} className="key">{key}</kbd>)}</dt><dd>{does}</dd></div>)}</dl></section>)}</div></Tray>
    </div>
  );
}

const VIEWS: [View, string][] = [["ready", "Recorded data"], ["many", "Very many agreements (invented)"], ["loading", "Loading"], ["empty", "Nothing yet"], ["offline", "Service unreachable"]];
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
        <p>Recorded from a real local run on 30 December. Nothing you do here is sent anywhere.</p>
      </div>}
    </aside>
  );
}
