import { useContext, useEffect, useRef, useState, type ReactNode, type TextareaHTMLAttributes } from "react";
import { amountOf, amountText, nameOf, plainNumber, textsOf } from "@/lib/app-data/writing";
import { asFolder } from "../../ui/deliver";
import { Frozen, Pick } from "../../ui/kit";

/** The fields of the paper. Each of them is a part of the text, looks like it, and is only text once nobody can change it any more. */

/** Goes to a field and shows what it belongs to. */
export function goTo(field: string) {
  const at = document.getElementById(field);
  if (!at) return;
  for (let box = at.closest("details"); box; box = box.parentElement?.closest("details") ?? null) box.open = true;
  (at.closest("section, .grow") ?? at).scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  at.focus({ preventScroll: true });
}

/** A field that is as high as its text, in every browser. */
export function Grow({ label, value, className = "", placeholder, onText, ...rest }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange"> & { label: string; value: string; onText: (value: string) => void }) {
  if (useContext(Frozen)) return <span className={`still ${className}`}>{value}</span>;
  return <span className={`grow ${className}`} data-text={`${value || placeholder} `} data-blank={!value || undefined}><textarea rows={1} aria-label={label} value={value} placeholder={placeholder} onChange={event => onText(event.target.value.replace(/\n{3,}/g, "\n\n"))} {...rest} /></span>;
}

/**
 * A word that is typed. What the text cannot hold yet stays only in the field: `accept` says what a typed word means, or null for nothing
 * that can be used. Leaving the field with nothing usable in it brings back what the text says.
 */
function Typed({ id, label, value, mono, wide = 3, most, placeholder, decimal, accept, onValue }: { id?: string; label: string; value: string; mono?: boolean; /** In letters. */ wide?: number; most?: number; placeholder?: string; decimal?: boolean; accept: (text: string) => string | null; onValue: (value: string) => void }) {
  const [text, setText] = useState(value), typing = useRef(false);
  useEffect(() => { if (!typing.current) setText(value); }, [value]);
  if (useContext(Frozen)) return mono ? <code>{value}</code> : <>{value}</>;
  const wrong = accept(text) === null && text !== "";
  return <input id={id} className="word" data-mono={mono || undefined} aria-label={label} aria-invalid={wrong || undefined} value={text} maxLength={most} placeholder={placeholder} inputMode={decimal ? "decimal" : undefined} autoComplete="off" spellCheck={false}
    style={{ width: `calc(${Math.max(wide, (text || placeholder || "").length + (mono ? 1 : .6))}ch + 4px)` }}
    onFocus={() => { typing.current = true; }} onBlur={() => { typing.current = false; setText(value); }}
    onChange={event => { setText(event.target.value); const next = accept(event.target.value); if (next !== null && next !== value) onValue(next); }} />;
}
/** Any words in a sentence. */
export const Word = ({ onText, ...rest }: { id?: string; label: string; value: string; mono?: boolean; wide?: number; most?: number; placeholder?: string; onText: (value: string) => void }) => <Typed {...rest} accept={text => text} onValue={onText} />;
/** The name of a file: only letters that every system can use, and no name that another file has. */
export const FileName = ({ taken, onText, ...rest }: { id?: string; label: string; value: string; taken: string[]; placeholder?: string; onText: (value: string) => void }) => <Typed {...rest} mono wide={9} most={100} accept={text => { const name = nameOf(text); return name && !taken.includes(name) ? name : null; }} onValue={onText} />;
/** A number in a sentence. Empty means that there is none. */
export function Figure({ value, whole, least = -Infinity, most = Infinity, onValue, ...rest }: { id?: string; label: string; value: number | undefined; whole?: boolean; least?: number; most?: number; wide?: number; placeholder?: string; onValue: (value: number | undefined) => void }) {
  const read = (text: string) => { const plain = plainNumber(text), number = Number(plain); return plain !== null && Number.isFinite(number) && (!whole || Number.isInteger(number)) && number >= least && number <= most ? number : undefined; };
  return <Typed {...rest} decimal value={value === undefined ? "" : String(value)} accept={text => text.trim() === "" ? "" : read(text) === undefined ? null : String(read(text))} onValue={text => onValue(text === "" ? undefined : Number(text))} />;
}
/** An amount of money, exact to the last digit that the token has. */
export const Amount = ({ value, decimals, onValue, ...rest }: { id?: string; label: string; value: string | undefined; decimals: number; placeholder?: string; onValue: (atomic: string | undefined) => void }) => <Typed {...rest} decimal value={amountText(value, decimals)} accept={text => { const atomic = amountOf(text, decimals); return text.trim() === "" ? "" : atomic && amountText(atomic, decimals); }} onValue={text => onValue(amountOf(text, decimals) ?? undefined)} />;
/** Several values with a comma between them. The comma that was typed last stays while the next one is still missing. */
export const Several = ({ value, onList, ...rest }: { id?: string; label: string; value: string[]; mono?: boolean; wide?: number; placeholder?: string; onList: (value: string[]) => void }) => <Typed {...rest} value={value.join(", ")} accept={text => split(text, /,/).join(", ")} onValue={text => onList(split(text, /,/))} />;
const split = (text: string, by: RegExp) => [...new Set(text.split(by).map(item => item.trim()).filter(Boolean))];

/** One value on each line, such as commands and paths. */
export function Lines({ id, label, value, placeholder, mono = true, onList }: { id?: string; label: string; value: unknown; placeholder: string; mono?: boolean; onList: (value: string[]) => void }) {
  const now = textsOf(value).join("\n"), [text, setText] = useState(now), typing = useRef(false);
  useEffect(() => { if (!typing.current) setText(now); }, [now]);
  if (useContext(Frozen)) return <span className={`still${mono ? " mono" : ""}`}>{now}</span>;
  return <span className={`grow${mono ? " mono" : ""}`} data-text={`${text || placeholder} `} data-blank={!text || undefined}><textarea id={id} rows={1} aria-label={label} value={text} placeholder={placeholder} spellCheck={!mono} autoCapitalize="off" onFocus={() => { typing.current = true; }} onBlur={() => { typing.current = false; setText(now); }}
    onChange={event => { setText(event.target.value); onList(event.target.value.split("\n").map(item => item.trim()).filter(Boolean)); }} /></span>;
}

const pad = (value: number) => String(value).padStart(2, "0");
const localDay = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
/** The last day and its time, in the time of whoever writes. The text itself holds the exact moment. */
export function Moment({ id, value, onValue }: { id: string; value: string | undefined; onValue: (iso: string) => void }) {
  const at = value && Number.isFinite(Date.parse(value)) ? new Date(value) : null, still = useContext(Frozen);
  const text = at ? at.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : "choose the last day", hour = at ? `${pad(at.getHours())}:${pad(at.getMinutes())}` : "";
  const put = (day: string, time: string) => { const next = new Date(`${day}T${time}:00`); if (Number.isFinite(next.getTime()) && next.getFullYear() < 2100) onValue(next.toISOString()); };
  /** A day that is chosen first ends at six in the evening, today a minute before midnight. */
  const first = (day: string) => new Date(`${day}T18:00:00`).getTime() > Date.now() + 3_600_000 ? "18:00" : "23:59";
  const open = (event: { currentTarget: HTMLInputElement }) => { try { event.currentTarget.showPicker(); } catch { /* The field itself is still there. */ } };
  if (still) return <>{text}{hour && `, ${hour}`}</>;
  return <><span className="pick day"><span aria-hidden="true">{text}</span><input id={id} type="date" aria-label="The last day" min={localDay(new Date())} value={at ? localDay(at) : ""} onClick={open} onChange={event => { if (event.target.value) put(event.target.value, hour || first(event.target.value)); }} /></span>
    {at && <>, <span className="pick day" data-time=""><span aria-hidden="true">{hour}</span><input type="time" aria-label="The time of the last day" value={hour} onClick={open} onChange={event => { if (event.target.value) put(localDay(at), event.target.value); }} /></span></>}</>;
}

/** Files from this computer. */
export function FromDisk({ id, children, many, folder, accept, disabled, onFiles }: { id?: string; children: ReactNode; many?: boolean; folder?: boolean; accept?: string; disabled?: boolean; onFiles: (files: File[]) => void }) {
  if (useContext(Frozen)) return null;
  return <label className="from-disk" data-off={disabled || undefined}><input ref={folder ? asFolder : undefined} id={id} type="file" multiple={many || folder} accept={accept} disabled={disabled} onChange={event => { const files = [...event.target.files ?? []]; event.target.value = ""; if (files.length) onFiles(files); }} /><span>{children}</span></label>;
}

/** One line of settings: what it is, and its value. */
export const Setting = ({ name, children }: { name: ReactNode; children: ReactNode }) => <div className="setting"><span>{name}</span><div>{children}</div></div>;
/** What few people need. It says in one line what is set in it. */
export function More({ title = "More", children }: { title?: string; children: ReactNode }) {
  if (useContext(Frozen)) return null;
  return <details className="more"><summary>{title}</summary><div>{children}</div></details>;
}
/** A yes or no as words in a sentence. */
export const Either = ({ label, value, yes, no, onValue }: { label: string; value: boolean; yes: string; no: string; onValue: (value: boolean) => void }) => <Pick label={label} value={value ? "yes" : "no"} options={{ yes, no }} onChange={next => onValue(next === "yes")} />;

export const Cross = () => <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2L12 12M12 2L2 12" /></svg>;
export function Drop({ label, onClick }: { label: string; onClick: () => void }) {
  if (useContext(Frozen)) return null;
  return <button type="button" className="drop" aria-label={label} onClick={onClick}><Cross /></button>;
}
