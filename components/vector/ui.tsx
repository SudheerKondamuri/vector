"use client";

import Link from "next/link";
import { ArrowUpRight, Check, Copy, LoaderCircle } from "lucide-react";
import { cloneElement, isValidElement, useEffect, useRef, useState, type ReactNode } from "react";

export class RequestError extends Error {
  constructor(message: string, public status: number, public fields?: Record<string, string>) { super(message); }
}
export async function request<T>(path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path.startsWith("/api/") ? path : `/api/vector${path}`, {
    credentials: "same-origin", cache: "no-store", ...init,
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...init.headers },
  });
  const data = await response.json().catch(() => ({ error: "The server returned an unreadable response. Please try again." }));
  if (!response.ok) throw new RequestError(data.error || "The request could not be completed.", response.status, data.fields);
  return data as T;
}
export const message = (cause: unknown) => {
  if (cause instanceof Error) return cause.message;
  if (cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string") return cause.message;
  return "The request could not be completed. Please try again.";
};
export const date = (value?: string) => value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Not recorded";
export const atomicFromDecimal = (value: string, decimals: number) => {
  if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error("Enter a positive token amount.");
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > decimals) throw new Error(`Use at most ${decimals} decimal places for this token.`);
  return (BigInt(whole) * BigInt(10) ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0"))).toString();
};
export const displayAmount = (value: string, decimals: number, symbol: string) => {
  const units = BigInt(value); const precision = BigInt(10) ** BigInt(decimals);
  const fraction = (units % precision).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${units / precision}${fraction ? `.${fraction}` : ""} ${symbol}`;
};
export const short = (value?: string) => value ? `${value.slice(0, 10)}…${value.slice(-6)}` : "Not recorded";
export function Brand() { return <Link href="/" className="vx-brand" aria-label="Vector home"><svg viewBox="0 0 26 26" fill="none" aria-hidden="true"><path d="M3 4.5 13 22 23 4.5" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" /><circle cx="13" cy="4.5" r="2.7" fill="currentColor" /></svg><span>VECTOR<span className="vx-brand-dot">.</span></span></Link>; }
export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "warn" | "bad" }) { return <span className={`vx-badge vx-badge-${tone}`}>{children}</span>; }
export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) { return <div className={`vx-notice${error ? " vx-error" : ""}`} role={error ? "alert" : "status"}>{children}</div>; }
export function Busy({ text = "Working…" }: { text?: string }) { return <><LoaderCircle size={16} className="vx-spin" aria-hidden="true" />{text}</>; }
export function Heading({ eyebrow, title, description, action }: { eyebrow: string; title: string; description?: string; action?: ReactNode }) { const titleRef = useRef<HTMLHeadingElement>(null); useEffect(() => { titleRef.current?.focus({ preventScroll: true }); }, []); return <header className="vx-heading"><div><span className="vx-eyebrow">{eyebrow}</span><h1 ref={titleRef} tabIndex={-1}>{title}</h1>{description && <p>{description}</p>}</div>{action}</header>; }
export function Empty({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) { return <div className="vx-empty"><div className="vx-empty-mark" aria-hidden="true">↗</div><h2>{title}</h2><p>{children}</p>{action}</div>; }
export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [state, setState] = useState("idle");
  return <button type="button" className="vx-button vx-button-small vx-button-quiet" onClick={async () => { try { await navigator.clipboard.writeText(value); setState("copied"); } catch { setState("failed"); } }}>{state === "copied" ? <Check aria-hidden="true" size={14} /> : <Copy aria-hidden="true" size={14} />}{state === "copied" ? "Copied" : state === "failed" ? "Select and copy manually" : label}</button>;
}
export function External({ href, children }: { href: string; children: ReactNode }) { return <a href={href} target="_blank" rel="noreferrer" className="vx-inline-link">{children}<ArrowUpRight size={14} aria-hidden="true" /><span className="vx-sr-only"> (opens in a new tab)</span></a>; }
export function Field({ label, id, help, children }: { label: string; id: string; help?: string; children: ReactNode }) { return <div className="vx-field"><label htmlFor={id}>{label}</label>{help && isValidElement(children) ? cloneElement(children as React.ReactElement<{ "aria-describedby"?: string }>, { "aria-describedby": `${id}-help` }) : children}{help && <small id={`${id}-help`}>{help}</small>}</div>; }
