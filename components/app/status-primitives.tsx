"use client";

import React, { useState } from "react";
import type { CriterionOutcomeStatus, Phase } from "@/lib/app-data/types";
import { classifyCriterionOutcome, truncateHash } from "@/lib/app-data/selectors";

export type StatusTone = "pass" | "warn" | "fail" | "infra" | "accent" | "neutral";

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

/** Commands or text to copy. The button has a row of its own, because lines scroll sideways and would pass under it. */
export function Commands({ title, value, prose = false }: { title: string; value: string; prose?: boolean }) {
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 6 }}>
        <span className="va-label">{title}</span>
        <CopyTextButton value={value} />
      </div>
      <pre className="va-code-block" style={prose ? { whiteSpace: "pre-wrap" } : undefined}>{value}</pre>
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
