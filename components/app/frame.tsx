import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Row } from "@/lib/app-data/board";
import { isTestnetChainId } from "@/lib/app-data/client";
import { newsOf } from "@/lib/app-data/news";
import { count, day, lower } from "@/lib/app-data/words";
import { keeperOf } from "@/lib/app-data/keeper";
import { useNow } from "@/lib/app-data/live";
import { useVectorApp } from "./app-provider";
import { useLists } from "./lists";
import { go, Link, useRoute } from "./route";
import { Button, Tray } from "./ui/kit";
import { Palette } from "./ui/palette";
import { Seal } from "./ui/seal";

/** The mark and the word exactly as on the landing page. */
export const Brand = ({ to }: { to: string }) => <Link to={to} className="brand" aria-label="Vector home"><span className="brand-mark" aria-hidden="true"><i /><i /></span><span className="brand-word">VECTOR</span></Link>;

const NAV = [["/workspace", "Workspace", "M3 5.500H17M3 10H12M3 14.500H15"], ["/explore", "Explore", "M10 3V17M3 10H17M5.300 5.300L14.700 14.700M14.700 5.300L5.300 14.700"], ["/settlements", "Money", "M3 6C8 6 8 10 13 10H17M3 14C8 14 8 10 13 10"], ["/developers", "Developers", "M7 5.500L2.500 10L7 14.500M13 5.500L17.500 10L13 14.500"]] as const;
const KEYS: [string, [string[], string][]][] = [
  ["Everywhere", [[["Ctrl", "K"], "Go to anything"], [["?"], "This list"], [["Esc"], "Close what is open"]]],
  ["In the workspace", [[["←", "→"], "What waits for you, one after the other"], [["J", "K"], "Up and down the list"], [["Enter"], "Open an agreement"], [["/"], "Find by name"], [["D"], "Lines by stage or by date"]]],
  ["In an agreement", [[["1", "to", "6"], "From the terms to the payout"], [["J", "K"], "Next and previous delivery"]]],
  ["While you judge", [[["←", "↑", "↓", "→"], "Move over the table"], [["Y"], "Meets the requirement"], [["N"], "Does not meet it"], [["Enter"], "Write the reason"], [["Ctrl", "Enter"], "Save it"]]],
];

/** The frame around every page of the application. Without an account it leads to the pages that may be read, and to the way in. */
export function Frame({ children }: { children: ReactNode }) {
  const { path, parts } = useRoute(), { user, access, notifications, refreshNotifications, markNotificationsRead, wallet, observedChainId, notify } = useVectorApp(), { rows } = useLists({ wanted: Boolean(user) }), now = useNow();
  const [tray, setTray] = useState<"news" | "find" | "keys" | null>(null), close = useCallback(() => setTray(null), []), help = useCallback(() => setTray("keys"), []);
  const known = useMemo(() => new Map<string, Row>((rows ?? []).map(row => [row.id, row])), [rows]), news = useMemo(() => newsOf(notifications, id => known.get(id)?.role ?? null), [notifications, known]), fresh = news.filter(item => item.fresh).length;
  const here = parts[0] !== "agreements" ? path : parts[1] === "new" || known.has(parts[1] ?? "") || keeperOf(parts[1] ?? "") ? "/workspace" : "/explore", chain = wallet?.network?.chainId ?? observedChainId;
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); setTray(open => open === "find" ? null : "find"); return; }
      if (event.metaKey || event.ctrlKey || event.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName) || document.querySelector("dialog[open]")) return;
      if (event.key === "?") { event.preventDefault(); setTray("keys"); }
      if (event.key === "/" && path !== "/workspace") { event.preventDefault(); setTray("find"); }
    };
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  }, [path]);
  useEffect(() => {
    if (!user) return;
    const look = () => { if (document.visibilityState === "visible") void refreshNotifications(); }, timer = window.setInterval(look, 60_000);
    document.addEventListener("visibilitychange", look);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, [user, refreshNotifications]);
  const read = (ids: string[]) => { if (ids.length) markNotificationsRead(ids).catch(() => notify("That could not be saved. Try again in a moment.", "fail")); };
  return (
    <div className="app">
      <a className="skip" href="#main">Skip to the content</a>
      <header className="bar">
        <Brand to={user ? "/workspace" : "/"} />
        <nav aria-label="Main">{NAV.filter(([to]) => user || to === "/explore" || to === "/developers").map(([to, label, icon]) => <Link key={to} to={to} aria-current={here === to ? "page" : undefined}><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d={icon} /></svg><span>{label}</span></Link>)}</nav>
        <div className="bar-end">
          <button type="button" className="bar-find" aria-label="Go to anything" onClick={() => setTray("find")}><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.600" /><path d="M10.500 10.500L14 14" /></svg><span>Go to anything</span><kbd className="key">Ctrl K</kbd></button>
          {!user ? <><Link className="button button-quiet bar-in" to={`/auth/sign-in?next=${encodeURIComponent(path)}`} move="enter">Sign in</Link>{access?.signUp === "open" && <Link className="button button-main bar-in" to={`/auth/register?next=${encodeURIComponent(path)}`} move="enter" data-wide>Create an account</Link>}</> : <>
            <Link className="button button-quiet bar-new" to="/agreements/new" move="open"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.500V12.500M1.500 7H12.500" /></svg><span>New agreement</span></Link>
            <button type="button" className="bar-icon" aria-label={fresh ? `Notifications, news about ${lower(count(fresh, "agreement"))}` : "Notifications"} onClick={() => setTray("news")}>
              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M4.500 13.500V9a5.500 5.500 0 0 1 11 0v4.500l1.200 1.700H3.300zM8 17.300h4" /></svg>{fresh > 0 && <i>{fresh}</i>}
            </button>
            <Link className="bar-me" to="/settings" aria-label="Your account" title={user.email} aria-current={path === "/settings" ? "page" : undefined}>{(user.name.trim()[0] ?? "V").toUpperCase()}</Link>
          </>}
        </div>
      </header>
      {children}
      <footer className="foot"><span>{!chain || isTestnetChainId(chain) ? "Test network. The money here has no value." : ""}</span><button type="button" onClick={help}>Keyboard shortcuts <kbd className="key">?</kbd></button></footer>
      <Palette open={tray === "find"} onClose={close} onHelp={help} />
      <Tray open={tray === "news"} onClose={close} title="What happened">
        {!news.length ? <p className="tray-text">Nothing yet. Vector writes here when something happens to an agreement of yours.</p> : <>
          <ul className="news">{news.map(item => <li key={item.id} data-new={item.fresh || undefined}><button type="button" onClick={() => { close(); read(item.unread); go(`/agreements/${item.id}`, "open"); }}><Seal print={known.get(item.id)?.seal ?? null} size={34} wires={3} /><span><strong>{item.title}</strong><span>{item.text}</span><time dateTime={item.at}>{day(item.at, now)}</time></span></button></li>)}</ul>
          {fresh > 0 && <Button onClick={() => read(news.flatMap(item => item.unread))}>Mark all as read</Button>}
        </>}
      </Tray>
      <Tray open={tray === "keys"} onClose={close} title="Keyboard shortcuts" place="middle"><div className="keys">{KEYS.map(([title, list]) => <section key={title}><h3>{title}</h3><dl>{list.map(([keys, does]) => <div key={does}><dt>{keys.map(key => key === "to" ? <span key={key}>to</span> : <kbd key={key} className="key">{key}</kbd>)}</dt><dd>{does}</dd></div>)}</dl></section>)}</div></Tray>
    </div>
  );
}
