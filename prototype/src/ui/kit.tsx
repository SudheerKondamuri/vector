import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { RewardDisplay } from "@/lib/app-data/types";
import { money } from "../lib/say";

export function Button({ look = "quiet", busy, children, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: "main" | "quiet" | "text"; busy?: boolean }) {
  return <button type="button" className={`button button-${look} ${className}`} aria-busy={busy || undefined} {...rest}>{children}</button>;
}

export const Money = ({ reward }: { reward: RewardDisplay }) => <span className="money">{money(reward)}<small> {reward.symbol}</small></span>;

/** Two sentences of one heading: what is so, and what follows from it. */
export const Say = ({ as: Tag = "h1", first, then, id }: { as?: "h1" | "h2"; first: string; then?: string; id?: string }) => <Tag id={id} className="say" tabIndex={-1}>{first}{then && <> <span>{then}</span></>}</Tag>;

export function Copy({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const timer = window.setTimeout(() => setDone(false), 1800); return () => window.clearTimeout(timer); }, [done]);
  return <button type="button" className="copy" onClick={() => { void navigator.clipboard?.writeText(value).then(() => setDone(true)); }}><span aria-live="polite">{done ? "Copied" : label}</span></button>;
}

export const Fingerprint = ({ value }: { value: string }) => <span className="print"><code title={value}>{value.slice(0, 10)}…{value.slice(-6)}</code><Copy value={value} label="Copy" /></span>;

/** A panel that belongs to what opened it. On a phone it comes from the lower edge. */
export function Tray({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => {
    const dialog = box.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={box} className="tray" data-wide={wide || undefined} aria-labelledby={id} onClose={onClose} onClick={event => { if (event.target === box.current) onClose(); }}>
      {open && <div className="tray-body"><header><h2 id={id}>{title}</h2><button type="button" className="tray-close" aria-label="Close" onClick={onClose}><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2L12 12M12 2L2 12" /></svg></button></header>{children}</div>}
    </dialog>
  );
}
