import { useId, useRef, useState, type ReactNode } from "react";
import type { Phase } from "@/lib/competitive/lifecycle";
import type { Row } from "@/lib/app-data/board";
import type { StageKey } from "@/lib/app-data/course";
import type { Funds } from "@/lib/app-data/funds";
import type { DiscoveryTask, ReviewView, SettlementView, TaskDetail, TaskRole } from "@/lib/app-data/types";
import { changed } from "../../facts";

export interface StageProps {
  id: string; task: DiscoveryTask; detail: TaskDetail; phase: Phase; funds: Funds;
  /** What the viewer is in this agreement. Null for somebody who has no part in it. */
  role: TaskRole | null; /** Nobody is signed in. */ visitor: boolean; row: Row | null;
  /** How it is judged and paid. Null before anything was delivered, and for whoever has no part in it. */
  review: ReviewView | null; settlement: SettlementView | null;
  /** The delivery that the address names, by the latest version of it, and exactly that version. */
  entry: string | null; version: string | null; now: number;
  /** Lights one requirement on every cord of the map. */
  onThread: (id: string | null) => void;
  open: (stage: StageKey, entry?: string | null) => void;
  /** Says what was done, and goes to the top, where the page now says how things stand. */
  say: (text: string, stay?: boolean) => void;
}

/** One thing at a time. Whatever comes of it, the page asks again how things are now. */
export function useAct(id: string, say: StageProps["say"]) {
  const [busy, setBusy] = useState<string | null>(null), [error, setError] = useState<string | null>(null), running = useRef(false);
  const act = async (name: string, send: () => Promise<unknown>, done?: string, stay?: boolean): Promise<boolean> => {
    if (running.current) return false;
    running.current = true; setBusy(name); setError(null);
    try { await send(); if (done) say(done, stay); return true; }
    catch (failure) { setError(failure instanceof Error && failure.message ? failure.message : "This did not work. Please try again."); return false; }
    finally { running.current = false; setBusy(null); changed(id); }
  };
  return { busy, error, act, forgive: () => setError(null) };
}
/** Why something did not work, next to what was pressed. */
export const Problem = ({ text }: { text: string | null }) => text ? <p className="problem" role="alert">{text}</p> : null;

export const Head = ({ title, children, side }: { title: ReactNode; children?: ReactNode; side?: ReactNode }) => <header className="panel-head"><div><h2>{title}</h2>{children && <p>{children}</p>}</div>{side}</header>;

/** The result of one requirement, in the same signs that stand on the cords. */
export const Mark = ({ status, big }: { status: string; big?: boolean }) => <svg className="result" data-status={status} width={big ? 26 : 18} height={big ? 26 : 18} viewBox="-9 -9 18 18" aria-hidden="true">{status === "passed" ? <circle r="4.400" /> : status === "failed" ? <path d="M-4 -4L4 4M4 -4L-4 4" /> : status === "contested" ? <path className="full" d="M0 -6.200L6.200 0L0 6.200L-6.200 0Z" /> : <circle className="open" r="4.700" />}</svg>;

export const short = (text: string, least = 12) => text.trim().length < least;
/** Something that others read later. The rules say how long it has to be. */
export function Reason({ label, value, onChange, tried, hint, hide, rows = 3, least = 12, most = 2000, name }: {
  label: string; value: string; onChange: (value: string) => void; tried: boolean; hint?: string; /** Only for screen readers. */ hide?: boolean; rows?: number; least?: number; most?: number; name?: string;
}) {
  const id = useId(), wrong = tried && short(value, least), close = value.length > most * .9;
  return <div className="reason" data-error={wrong || undefined}><label htmlFor={id} className={hide ? "sr" : undefined}>{label}</label><textarea id={id} name={name} rows={rows} maxLength={most} value={value} placeholder={hide ? label : undefined} aria-invalid={wrong || undefined} aria-describedby={hint || wrong || close ? `${id}-more` : undefined} onChange={event => onChange(event.target.value)} />
    {(hint || wrong || close) && <p id={`${id}-more`}>{wrong ? `Please write at least ${least} characters. The others rely on it.` : close ? `${(most - value.length).toLocaleString("en-GB")} characters are left.` : hint}</p>}</div>;
}
