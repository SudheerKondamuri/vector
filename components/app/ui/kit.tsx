import { createContext, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { RewardDisplay } from "@/lib/app-data/types";
import { amount } from "@/lib/app-data/words";

/** A busy button takes no second press. It is not `disabled` then, because that would take away the place of whoever uses a keyboard. */
export function Button({ look = "quiet", busy, children, className = "", onClick, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: "main" | "quiet" | "text"; busy?: boolean }) {
  return <button type="button" className={`button button-${look} ${className}`} aria-busy={busy || undefined} aria-disabled={busy || undefined} {...rest} onClick={event => { if (busy) event.preventDefault(); else onClick?.(event); }}>{children}</button>;
}

export const Money = ({ reward }: { reward: RewardDisplay }) => <span className="money">{amount(reward)}<small>{reward.symbol}</small></span>;

export function Copy({ value, label = "Copy" }: { value: string; label?: string }) {
  const [done, setDone] = useState<boolean | null>(null);
  useEffect(() => { if (done === null) return; const timer = window.setTimeout(() => setDone(null), done ? 1800 : 5000); return () => window.clearTimeout(timer); }, [done]);
  // Some browsers do not allow it, and then nobody may believe that they have it.
  const copy = () => (navigator.clipboard?.writeText(value) ?? Promise.reject()).then(() => setDone(true), () => setDone(false));
  return <button type="button" className="copy" data-done={done || undefined} onClick={() => void copy()}><span aria-live="polite">{done === null ? label : done ? "Copied" : "Not copied. Select it instead"}</span></button>;
}

export const Close = ({ onClick, label = "Close" }: { onClick: () => void; label?: string }) => <button type="button" className="close" aria-label={label} onClick={onClick}><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2L12 12M12 2L2 12" /></svg></button>;

/** A window over the page. `side` stands at the right edge, `top` under the bar. On a phone every one comes from the lower edge. */
export function Tray({ open, onClose, title, children, place = "side" }: { open: boolean; onClose: () => void; title: string; children: ReactNode; place?: "side" | "top" | "middle" }) {
  const box = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => {
    const dialog = box.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={box} className="tray" data-place={place} aria-labelledby={id} onClose={() => { if (open) onClose(); }} onClick={event => { if (event.target === box.current) onClose(); }}>
      {open && <div className="tray-body"><header data-quiet={place === "top" || undefined}><h2 id={id}>{title}</h2><Close onClick={onClose} /></header>{children}</div>}
    </dialog>
  );
}

/** Two or more ways to look at the same thing. */
export function Switch<Value extends string>({ label, value, options, onChange }: { label: string; value: Value; options: readonly (readonly [Value, ReactNode, string?])[]; onChange: (value: Value) => void }) {
  return <div className="switch" role="group" aria-label={label}>{options.map(([id, text, title]) => <button key={id} type="button" aria-pressed={value === id} aria-label={title} title={title} onClick={() => onChange(id)}>{text}</button>)}</div>;
}

/** The same, for choices that can be many: they are a switch while they fit on a line, and a list from then on. */
export function Choose<Value extends string>({ label, value, options, onChange, most = 4 }: { label: string; value: Value; options: readonly (readonly [Value, string])[]; onChange: (value: Value) => void; most?: number }) {
  if (options.length <= most) return <Switch label={label} value={value} options={options} onChange={onChange} />;
  return <span className="choose"><select aria-label={label} value={value} onChange={event => onChange(event.target.value as Value)}>{options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></span>;
}

/** Inside it, every field is plain text, because nobody can change it any more. */
export const Frozen = createContext(false);
/** A word of a sentence that can be another one. The native list lies over it, so it works with every keyboard and on every phone. */
export function Pick<Key extends string | number>({ label, value: now, options, onChange, id }: { label: string; value: Key; options: Partial<Record<Key, string>>; onChange: (value: Key) => void; id?: string }) {
  if (useContext(Frozen)) return <>{options[now]}</>;
  return <span className="pick"><span aria-hidden="true">{options[now]}</span><select id={id} aria-label={label} value={now} onChange={event => onChange((typeof now === "number" ? Number(event.target.value) : event.target.value) as Key)}>{Object.entries(options).map(([key, text]) => <option key={key} value={key}>{text as string}</option>)}</select></span>;
}
