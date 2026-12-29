import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { usePerson, useStore } from "../data";
import { draw, STAGE_KEYS, STAGES } from "../lib/course";
import { rowsOf } from "../lib/say";
import { go, useRoute } from "../router";
import { Cords } from "./cords";
import { Seal } from "./seal";

interface Entry { id: string; group: string; text: string; note?: string; find: string; key?: string; run: () => void; row?: ReturnType<typeof rowsOf>[number] }

/** Everything one can go to or do, by typing. An agreement shows its seal and its cords here too. */
export function Palette({ open, onClose, onHelp, start = "" }: { open: boolean; onClose: () => void; onHelp: () => void; start?: string }) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = box.current; if (!dialog) return; if (open && !dialog.open) dialog.showModal(); if (!open && dialog.open) dialog.close(); }, [open]);
  return <dialog ref={box} className="tray palette" data-place="top" aria-label="Go to anything" onClose={onClose} onClick={event => { if (event.target === box.current) onClose(); }}>{open && <Inside onClose={onClose} onHelp={onHelp} start={start} />}</dialog>;
}

function Inside({ onClose, onHelp, start }: { onClose: () => void; onHelp: () => void; start: string }) {
  const store = useStore(), person = usePerson(), { parts } = useRoute(), [text, setText] = useState(start), [at, setAt] = useState(0), list = useRef<HTMLUListElement>(null);
  const all = useMemo((): Entry[] => {
    const rows = rowsOf(person, store).filter(row => !row.invented), here = parts[0] === "agreements" && parts[1] ? rows.find(row => row.id === parts[1]) ?? null : null, to = (path: string, move: "open" | "fade" | "none" = "fade") => () => { onClose(); go(path, move); };
    const mine = new Set(rows.map(row => row.id)), offers = person.open.filter(item => !mine.has(item.id));
    return [
      ...(here ? STAGES.map((stage, index): Entry => ({ id: `stage-${index}`, group: here.title, text: stage, find: `${stage} stage`, key: String(index + 1), run: to(`/agreements/${here.id}/${STAGE_KEYS[index]}`, "none") })) : []),
      ...rows.map((row): Entry => ({ id: row.id, group: "Your agreements", text: row.title, note: row.says, find: `${row.title} ${row.turn ? "waiting your move" : ""} ${row.phase}`, run: to(`/agreements/${row.id}`, "open"), row })),
      ...offers.map((item): Entry => ({ id: item.id, group: "Open work", text: item.title, note: `Pays ${item.reward.display}`, find: `${item.title} open work`, run: to(`/agreements/${item.id}/terms`, "open") })),
      { id: "new", group: "Do", text: "Write a new agreement", find: "new create task agreement write", run: to("/agreements/new", "open") },
      { id: "key", group: "Do", text: "Give an agent a key", find: "agent key token credential connect", run: to("/developers#key") },
      { id: "wallet", group: "Do", text: "Change the payout wallet", find: "wallet payout change link account", run: to("/settings") },
      ...([["/workspace", "Workspace"], ["/explore", "Explore open work"], ["/settlements", "Money"], ["/developers", "Developers"], ["/settings", "Account"]] as const).map(([path, label]): Entry => ({ id: path, group: "Go to", text: label, find: label, run: to(path) })),
      { id: "help", group: "Go to", text: "Keyboard shortcuts", find: "keyboard shortcuts help", key: "?", run: () => { onClose(); onHelp(); } },
    ];
  }, [person, store, parts, onClose, onHelp]);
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
            {item.row ? <Seal print={item.row.seal} size={24} /> : item.group === "Open work" ? <Seal print={person.terms[item.id]?.manifestHash ?? null} size={24} /> : <i className="palette-dot" aria-hidden="true" />}
            <span><strong>{item.text}</strong>{item.note && <small>{item.note}</small>}</span>
            {item.row && item.row.course.lanes.length > 0 && <Small row={item.row} />}{item.key && <kbd className="key">{item.key}</kbd>}
          </div>
        </li>
      ))}</ul>}
    </div>
  );
}

const Small = ({ row }: { row: NonNullable<Entry["row"]> }) => {
  const count = row.course.lanes.length, gap = Math.min(11, 26 / Math.max(1, count - 1)), drawing = draw(row.course, { x: [0, 30, 58, 86, 114, 142].map(x => x + 6), middle: 18, gap, tight: 1.8, open: 2, from: 2, arrive: 12 });
  return <Cords drawing={drawing} course={row.course} width={156} height={36} detail="row" k={.78} />;
};
