"use client";

import React, { useEffect, useRef, useState } from "react";
import type { CriterionOutcomeStatus, Phase } from "@/lib/app-data/types";
import { classifyCriterionOutcome, truncateHash } from "@/lib/app-data/selectors";

export type StatusTone = "pass" | "warn" | "fail" | "infra" | "accent" | "neutral";

export interface Tab<T extends string> { id: T; name: string; /** What is behind it, if that is worth knowing. */ count?: number; /** The count is of things that need somebody. */ attention?: boolean }

/** The parts of a page. The arrow keys move between them, and the open one stays in sight where they do not all fit. */
export function Tabs<T extends string>({ label, tabs, active, onOpen }: { label: string; tabs: Tab<T>[]; active: T; onOpen: (id: T) => void }) {
  const bar = useRef<HTMLDivElement>(null);
  const width = tabs.map(tab => `${tab.id} ${tab.count ?? ""}`).join();
  useEffect(() => {
    // Sideways only: a phone sends "resize" while somebody scrolls down, and the page must not jump back up.
    const show = () => {
      const row = bar.current, open = row?.querySelector("[aria-selected=true]");
      if (!row || !open) return;
      const [outer, inner] = [row, open].map(item => item.getBoundingClientRect());
      row.scrollLeft += inner.left - outer.left - (outer.width - inner.width) / 2;
    };
    show();
    addEventListener("resize", show);
    return () => removeEventListener("resize", show);
  }, [active, width]);
  const move = (event: React.KeyboardEvent) => {
    const at = tabs.findIndex(tab => tab.id === active);
    const to = ({ ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 } as Record<string, number | undefined>)[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = (to + tabs.length) % tabs.length;
    onOpen(tabs[next].id);
    (bar.current?.children[next] as HTMLElement | undefined)?.focus();
  };
  // A page can be open that has no tab, such as a new task. Then the first tab can be reached with the keyboard.
  const reachable = tabs.some(tab => tab.id === active) ? active : tabs[0]?.id;
  return (
    <div ref={bar} className="va-tabs" role="tablist" aria-label={label} onKeyDown={move}>
      {tabs.map(tab => (
        <button key={tab.id} type="button" role="tab" className="va-tab" aria-selected={tab.id === active} tabIndex={tab.id === reachable ? 0 : -1} onClick={() => onOpen(tab.id)}>
          {tab.name}
          {tab.count !== undefined && <span className="va-tab-count" data-tone={tab.attention ? "warn" : undefined} aria-label={tab.attention ? `${tab.count} need attention` : undefined}>{tab.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function phaseTone(phase: Phase): StatusTone {
  switch (phase) {
    case "paid":
      return "pass";
    case "open":
    case "resolved":
    case "announced":
      return "accent";
    case "awaiting-funding":
    case "funding-unconfirmed":
    case "sponsor-review":
    case "challenge":
    case "primary-review":
    case "backup-review":
    case "recovery-review":
      return "warn";
    case "funding-lapsed":
    case "resolution-overdue":
      return "fail";
    case "refunded":
    case "unresolved-refunded":
    case "timeout-refunded":
    case "abandoned":
    case "draft":
    default:
      return "neutral";
  }
}

export function StatusIndicator({ label, tone = "neutral" }: { label: string; tone?: StatusTone }) {
  return (
    <span className="va-status" data-tone={tone}>
      <span className="va-status-dot" aria-hidden="true" />
      {label}
    </span>
  );
}

export function CriterionStatusLabel({ status }: { status: CriterionOutcomeStatus }) {
  const info = classifyCriterionOutcome(status);
  const tone: StatusTone =
    info.category === "pass"
      ? "pass"
      : info.category === "fail"
        ? "fail"
        : info.category === "infra-error"
          ? "infra"
          : "warn";
  return <StatusIndicator label={info.label} tone={tone} />;
}

/** Text as it is. It scrolls where it does not fit, which works with the keyboard too. */
export function CodeBlock({ label, output = false, style, children }: { label: string; /** What a check printed, in a box of limited height. */ output?: boolean; style?: React.CSSProperties; children: string }) {
  return <pre role="group" aria-label={label} tabIndex={0} className={output ? "va-code-block va-check-output" : "va-code-block"} style={style}>{children}</pre>;
}

/** Commands or text to copy. The button has a row of its own, because lines scroll sideways and would pass under it. */
export function Commands({ title, value, prose = false }: { title: string; value: string; prose?: boolean }) {
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 6 }}>
        <span className="va-label">{title}</span>
        <CopyTextButton value={value} />
      </div>
      <CodeBlock label={title} style={prose ? { whiteSpace: "pre-wrap" } : undefined}>{value}</CodeBlock>
    </div>
  );
}

export function CopyTextButton({
  value,
  label = "Copy",
  displayValue,
  mono = true,
}: {
  value: string;
  label?: string;
  displayValue?: string;
  mono?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard API unavailable in restricted contexts.
    }
  };

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, maxWidth: "100%" }}>
      {displayValue !== undefined && (
        <span className={mono ? "va-mono" : undefined} title={value}>
          {displayValue}
        </span>
      )}
      <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={handleCopy}>
        {copied ? "Copied" : label}
      </button>
    </span>
  );
}

export function HashDigest({ hash, leading = 10, trailing = 6 }: { hash: string | null | undefined; leading?: number; trailing?: number }) {
  if (!hash) return <span className="va-mono">—</span>;
  return <CopyTextButton value={hash} displayValue={truncateHash(hash, leading, trailing)} label="Copy" />;
}

export function ServiceConnectionNotice({
  title,
  message,
  onRetry,
  busy = false,
  guidance,
}: {
  title: string;
  message: string;
  onRetry?: () => void;
  busy?: boolean;
  guidance?: string;
}) {
  return (
    <div className="va-empty-state" role="alert">
      <h2 className="va-empty-title">{title}</h2>
      <p className="va-empty-body">{message}</p>
      {guidance && (
        <p className="va-hint" style={{ marginBottom: onRetry ? 16 : 0 }}>
          {guidance}
        </p>
      )}
      {onRetry && (
        <button type="button" className="va-btn" onClick={onRetry} disabled={busy}>
          {busy ? "Checking connection…" : "Retry request"}
        </button>
      )}
    </div>
  );
}
