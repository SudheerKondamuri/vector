import { useId, type ReactNode } from "react";
import type { Person, Terms } from "../../data";
import type { Course, StageKey } from "../../lib/course";
import type { Row } from "../../lib/say";

export interface StageProps { id: string; terms: Terms; person: Person; role: Row["role"] | null; entry: string | null; course: Course; /** Lights one requirement on every cord of the map. */ onThread: (id: string | null) => void; open: (stage: StageKey, entry?: string | null) => void; say: (text: string, stay?: boolean) => void }

export const size = (bytes: number) => bytes < 1024 ? `${bytes} bytes` : bytes < 1_048_576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`;
export const Head = ({ title, children, side }: { title: ReactNode; children?: ReactNode; side?: ReactNode }) => <header className="panel-head"><div><h2>{title}</h2>{children && <p>{children}</p>}</div>{side}</header>;

/** The result of one requirement, in the same signs that stand on the cords. */
export const Mark = ({ status, big }: { status: string; big?: boolean }) => <svg className="result" data-status={status} width={big ? 26 : 18} height={big ? 26 : 18} viewBox="-9 -9 18 18" aria-hidden="true">{status === "passed" ? <circle r="4.400" /> : status === "failed" ? <path d="M-4 -4L4 4M4 -4L-4 4" /> : status === "contested" ? <path className="full" d="M0 -6.200L6.200 0L0 6.200L-6.200 0Z" /> : <circle className="open" r="4.700" />}</svg>;

export const short = (text: string) => text.trim().length < 12;
/** A reason that others read later. The rules ask for at least twelve characters. */
export function Reason({ label, value, onChange, tried, hint, hide, rows = 3 }: { label: string; value: string; onChange: (value: string) => void; tried: boolean; hint?: string; hide?: boolean; rows?: number }) {
  const id = useId(), wrong = tried && short(value);
  return <div className="reason" data-error={wrong || undefined}><label htmlFor={id} className={hide ? "sr" : undefined}>{label}</label><textarea id={id} rows={rows} maxLength={2000} value={value} placeholder={hide ? label : undefined} aria-invalid={wrong || undefined} aria-describedby={hint || wrong ? `${id}-more` : undefined} onChange={event => onChange(event.target.value)} />{(hint || wrong) && <p id={`${id}-more`}>{wrong ? "Please write a whole sentence. The others rely on it." : hint}</p>}</div>;
}
