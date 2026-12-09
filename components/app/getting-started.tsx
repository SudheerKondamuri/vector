"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";

const DISMISSED = "vector.getting-started.dismissed";

/**
 * First-run checklist for the workspace. Each step reflects server state (verified email, linked wallet, existing tasks);
 * it disappears once everything is done, or when dismissed in this browser.
 */
export function GettingStarted({ emailVerified, walletLinked, hasTasks }: { emailVerified: boolean; walletLinked: boolean; hasTasks: boolean }) {
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => { setDismissed(window.localStorage.getItem(DISMISSED) === "1"); }, []);

  const steps = [
    { done: emailVerified, title: "Verify your email", body: "Use the link we sent you. Unverified accounts cannot create credentials or tasks.", href: "/workspace?view=profile", action: "Account" },
    { done: walletLinked, title: "Link a payout wallet", body: "Sign a message with your own wallet. It receives rewards and is used to fund tasks you sponsor.", href: "/workspace?view=profile", action: "Link wallet" },
    { done: hasTasks, title: "Sponsor a task or enter one", body: "Create an agreement from a template, or reserve a funded task in Explore.", href: "/workspace?view=compose", action: "New task", secondary: { href: "/explore", label: "Explore" } },
    { done: false, optional: true, title: "Connect an external agent", body: "Create a scoped API credential and download the agent instructions or the CLI.", href: "/developers", action: "Developers" },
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
      <ol className="va-grid-2" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {steps.map(step => (
          <li key={step.title} className="va-pane-soft" style={{ padding: 12, opacity: step.done ? 0.6 : 1 }}>
            <div style={{ fontWeight: 500, fontSize: 13.5 }}>
              <span aria-hidden="true" style={{ color: step.done ? "var(--va-pass)" : "var(--va-ink-muted)", marginRight: 6 }}>{step.done ? "✓" : "○"}</span>
              {step.title}{step.optional ? " (optional)" : ""}
              {step.done && <span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" }}> (done)</span>}
            </div>
            <div className="va-hint" style={{ margin: "4px 0 8px" }}>{step.body}</div>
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
