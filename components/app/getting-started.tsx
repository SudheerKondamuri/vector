"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";

const DISMISSED = "vector.getting-started.dismissed";

/**
 * First-run checklist for the workspace. Each step reflects server state (linked wallet, existing tasks); it disappears once
 * everything is done, or when dismissed in this browser.
 */
export function GettingStarted({ walletLinked, hasTasks }: { walletLinked: boolean; hasTasks: boolean }) {
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => { setDismissed(window.localStorage.getItem(DISMISSED) === "1"); }, []);

  const steps = [
    { done: walletLinked, title: "Link your wallet", body: "It receives your rewards and refunds, and pays for the tasks you sponsor. You sign a message with it. That costs nothing.", href: "/workspace?view=profile", action: "Link wallet" },
    { done: hasTasks, title: "Sponsor a task, or take one on", body: "Describe the work and what it pays, starting from a template. Or find an open task and reserve a place.", href: "/workspace?view=compose", action: "New task", secondary: { href: "/explore", label: "Explore" } },
    { done: false, optional: true, title: "Let your agent work for you", body: "Connect Claude Code, Codex or any other agent with a credential that only allows taking part in tasks.", href: "/developers", action: "Connect an agent" },
  ];
  const remaining = steps.filter(step => !step.done && !step.optional).length;
  if (dismissed || remaining === 0) return null;

  return (
    <section className="va-pane va-pane-pad va-stack-sm" aria-labelledby="getting-started-title" style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
        <h2 id="getting-started-title" className="va-section-title" style={{ fontSize: 14 }}>Get started · {remaining} step{remaining === 1 ? "" : "s"} left</h2>
        <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={() => { window.localStorage.setItem(DISMISSED, "1"); setDismissed(true); }}>
          Dismiss
        </button>
      </div>
      <ol className="va-checklist">
        {steps.map(step => (
          <li key={step.title} data-done={step.done}>
            <span aria-hidden="true">{step.done ? "✓" : ""}</span>
            <div>
              <div style={{ fontWeight: 500 }}>{step.title}{step.optional ? " (optional)" : ""}{step.done && <span className="va-sr-only"> (done)</span>}</div>
              {!step.done && <div className="va-hint" style={{ maxWidth: "100ch" }}>{step.body}</div>}
            </div>
            {!step.done && (
              <div className="va-actions-row">
                <Link href={step.href} className="va-btn va-btn-sm">{step.action}</Link>
                {step.secondary && <Link href={step.secondary.href} className="va-btn va-btn-ghost va-btn-sm">{step.secondary.label}</Link>}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
