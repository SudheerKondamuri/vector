import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Row } from "@/lib/app-data/board";
import { vectorApi } from "@/lib/app-data/client";
import { draw, STAGE_KEYS, STAGES } from "@/lib/app-data/course";
import { useLive } from "@/lib/app-data/live";
import { amount } from "@/lib/app-data/words";
import { useVectorApp } from "../app-provider";
import { useLists } from "../lists";
import { go, useRoute, type Move } from "../route";
import { Cords } from "./cords";
import { Seal } from "./seal";

interface Entry { id: string; group: string; text: string; note?: string; find: string; key?: string; run: () => void; row?: Row; seal?: string }

/** Everything one can go to or do, by typing. An agreement shows its seal and its cords here too. */
export function Palette({ open, onClose, onHelp }: { open: boolean; onClose: () => void; onHelp: () => void }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = box.current; if (!dialog) return; if (open && !dialog.open) dialog.showModal(); if (!open && dialog.open) dialog.close(); }, [open]);
  return <dialog ref={box} className="tray palette" data-place="top" aria-label="Go to anything" onClose={() => { if (open) onClose(); }} onClick={event => { if (event.target === box.current) onClose(); }}>{open && <Inside onClose={onClose} onHelp={onHelp} />}</dialog>;
}

function Inside({ onClose, onHelp }: { onClose: () => void; onHelp: () => void }) {
  const { user, logout } = useVectorApp(), { parts } = useRoute(), { rows } = useLists({ wanted: Boolean(user) }), work = useLive("open-work:palette", () => vectorApi.listDiscoveryTasks({ open: true, limit: 20 }), { fresh: 30_000 }).data;
  const [text, setText] = useState(""), [at, setAt] = useState(0), list = useRef<HTMLUListElement>(null), current = parts[0] === "agreements" && parts[1] !== "new" ? parts[1] : null;
  const all = useMemo((): Entry[] => {
    const to = (path: string, move: Move = "fade") => () => { onClose(); go(path, move); }, mine = rows ?? [], ids = new Set(mine.map(row => row.id)), offers = (work?.tasks ?? []).filter(item => !ids.has(item.id));
    const here = current ? mine.find(row => row.id === current)?.title ?? offers.find(item => item.id === current)?.title ?? "This agreement" : null;
    const page = (path: string, label: string): Entry => ({ id: path, group: "Go to", text: label, find: label, run: to(path) });
    return [
      ...(here ? STAGES.map((stage, index): Entry => ({ id: `stage-${index}`, group: here, text: stage, find: `${stage} stage`, key: String(index + 1), run: to(`/agreements/${current}/${STAGE_KEYS[index]}`, "none") })) : []),
      ...mine.map((row): Entry => ({ id: row.id, group: "Your agreements", text: row.title, note: row.says, find: `${row.title} ${row.turn ? "waiting your move" : ""} ${row.phase}`, run: to(`/agreements/${row.id}`, "open"), row })),
      ...offers.map((item): Entry => ({ id: item.id, group: "Open work", text: item.title, note: `Pays ${amount(item.reward)} ${item.reward.symbol}`, find: `${item.title} open work`, run: to(`/agreements/${item.id}/terms`, "open"), seal: item.manifestHash })),
      ...(user ? [
        { id: "new", group: "Do", text: "Write a new agreement", find: "new create task agreement write", run: to("/agreements/new", "open") },
        { id: "key", group: "Do", text: "Give an agent a key", find: "agent key token credential connect", run: to("/developers#keys") },
        { id: "wallet", group: "Do", text: "Change the payout wallet", find: "wallet payout change link account", run: to("/settings#wallet") },
        { id: "out", group: "Do", text: "Sign out", find: "sign out log out leave", run: () => { onClose(); void logout(); } },
      ] : [{ id: "in", group: "Do", text: "Sign in", find: "sign in log in", run: to("/auth/sign-in", "enter") }]),
      ...(user ? [page("/workspace", "Workspace")] : []), page("/explore", "Explore open work"), ...(user ? [{ ...page("/activity", "What happened"), find: "what happened notifications news activity" }, page("/settlements", "Money")] : []), page("/developers", "Developers"),
      ...(user ? [page("/settings", "Account")] : []), ...(user?.isAdmin ? [{ ...page("/settings/administration", "Administration"), find: "administration operate reviewers invitations health" }] : []),
      { id: "help", group: "Go to", text: "Keyboard shortcuts", find: "keyboard shortcuts help", key: "?", run: () => { onClose(); onHelp(); } },
    ];
  }, [rows, work, current, user, logout, onClose, onHelp]);
  const words = text.toLowerCase().split(/\s+/).filter(Boolean), found = all.filter(item => words.every(word => item.find.toLowerCase().includes(word))), index = Math.min(at, Math.max(0, found.length - 1));
  useEffect(() => { list.current?.querySelector(`[data-at="${index}"]`)?.scrollIntoView({ block: "nearest" }); }, [index]);
  function key(event: KeyboardEvent) {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) { event.preventDefault(); setAt((index + step + found.length) % Math.max(1, found.length)); }
    if (event.key === "Enter" && found[index]) { event.preventDefault(); found[index].run(); }
  }
  return (
    <div className="palette-in" onKeyDown={key}>
      <label className="palette-ask"><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.700" cy="8.700" r="5.700" /><path d="M13 13L17.500 17.500" /></svg><span className="sr">Go to anything</span><input autoFocus value={text} placeholder="Go to an agreement, a page or an action" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={found[index] ? `p-${found[index].id}` : undefined} onChange={event => { setText(event.target.value); setAt(0); }} /><kbd className="key">Esc</kbd></label>
      {!found.length ? <p className="palette-none">Nothing here is called “{text}”.</p> : <ul ref={list} id="palette-list" role="listbox" aria-label="Results">{found.map((item, position) => (
        <li key={item.id} role="presentation">{(position === 0 || found[position - 1].group !== item.group) && <h3 role="presentation">{item.group}</h3>}
          <div role="option" id={`p-${item.id}`} data-at={position} aria-selected={position === index} onMouseMove={() => { if (position !== index) setAt(position); }} onClick={item.run}>
            {item.row ? <Seal print={item.row.seal} size={24} /> : item.seal ? <Seal print={item.seal} size={24} /> : <i className="palette-dot" aria-hidden="true" />}
            <span><strong>{item.text}</strong>{item.note && <small>{item.note}</small>}</span>
            {item.row && item.row.course.lanes.length > 0 && <Small row={item.row} />}{item.key && <kbd className="key">{item.key}</kbd>}
          </div>
        </li>
      ))}</ul>}
    </div>
  );
}

const Small = ({ row }: { row: Row }) => {
  const count = row.course.lanes.length, gap = Math.min(11, 26 / Math.max(1, count - 1)), drawing = draw(row.course, { x: [0, 30, 58, 86, 114, 142].map(x => x + 6), middle: 18, gap, tight: 1.8, open: 2, from: 2, arrive: 12 });
  return <Cords drawing={drawing} course={row.course} width={156} height={36} detail="row" k={.78} />;
};
