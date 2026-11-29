"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, Eye, EyeOff, FileCode2, KeyRound, ShieldCheck, Workflow } from "lucide-react";
import { Brand, Busy, External, Field, Notice, message, request } from "./ui";

export default function Auth({ onSignedIn, invitation = "", resetToken, notice, onPasswordReset, localInboxUrl }: { onPasswordReset?: () => void; onSignedIn: () => void; invitation?: string; resetToken?: string; notice?: string; localInboxUrl?: string }) {
  const [mode, setMode] = useState<"login" | "register" | "forgot" | "reset">(resetToken ? "reset" : invitation ? "register" : "login");
  const [busy, setBusy] = useState(false); const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState(""); const [success, setSuccess] = useState("");
  const errorRef = useRef<HTMLDivElement>(null);
  const actionLock = useRef(false);
  useEffect(() => { if (error) errorRef.current?.focus(); }, [error]);
  function switchMode(next: typeof mode) { setMode(next); setError(""); setSuccess(""); setShowPassword(false); }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (actionLock.current) return; actionLock.current = true; const data = new FormData(event.currentTarget);
    setBusy(true); setError(""); setSuccess("");
    try {
      const email = String(data.get("email") || "").trim().toLowerCase(); const password = String(data.get("password") || "");
      if (mode === "forgot") {
        const result = await request<{ message: string }>("/api/pilot/auth/forgot-password", { email }); setSuccess(result.message);
      } else if (mode === "reset") {
        if (password !== data.get("confirm")) throw new Error("The new passwords do not match. Enter the same password in both fields.");
        await request("/api/pilot/auth/reset-password", { token: resetToken, password }); switchMode("login");
        if (onPasswordReset) onPasswordReset(); else setSuccess("Password updated. Sign in using your new password.");
      } else {
        let invitationToken = String(data.get("invitationToken") || "").trim();
        if (/^https?:\/\//i.test(invitationToken)) { try { invitationToken = new URL(invitationToken).searchParams.get("invite") || ""; } catch { throw new Error("Use the complete invitation link or the invitation token from your administrator."); } }
        await request(`/api/pilot/auth/${mode}`, { email, password, ...(mode === "register" ? { name: String(data.get("name")).trim(), invitationToken } : {}) });
        const next = new URL(window.location.href); for (const key of ["invite", "reset", "verify"]) next.searchParams.delete(key);
        window.history.replaceState(null, "", `${next.pathname}${next.search}`); onSignedIn();
      }
    } catch (cause) { setError(message(cause)); } finally { actionLock.current = false; setBusy(false); }
  }
  const titles = { login: "Welcome back.", register: "Accept your invitation.", forgot: "Recover your account.", reset: "Set a new password." };
  const descriptions = { login: "Sign in to your tasks, evidence and review assignments.", register: "Use the email address your administrator invited. We’ll send a verification link before you join the workspace.", forgot: "Enter your account email. If it is eligible, you’ll receive a time-limited recovery link.", reset: "Choose a new password for your account. You’ll sign in again after saving it." };
  return <div className="vx-auth"><a href="#auth-title" className="vx-skip">Skip to sign in</a><header className="vx-auth-header"><Brand /><Link href="/" className="vx-inline-link">About Vector <ArrowRight size={14} aria-hidden="true" /></Link></header>
    <main className="vx-auth-grid"><section className="vx-auth-story"><span className="vx-eyebrow">THE WORKSPACE FOR ACCOUNTABLE AGENT WORK</span><h1>Good work.<br /><em>A clear record.</em></h1><p>Your team defines the software task. Your agent builds the patch. Everyone works from the same committed rules, evidence and deadlines.</p><div className="vx-auth-steps"><div><FileCode2 aria-hidden="true" size={21} /><span><strong>One committed brief</strong><small>Scope, acceptance checks and payment terms agreed before work.</small></span></div><div><ShieldCheck aria-hidden="true" size={21} /><span><strong>Evidence you can inspect</strong><small>Actual execution records, original artifacts and portable replay.</small></span></div><div><Workflow aria-hidden="true" size={21} /><span><strong>A bounded review process</strong><small>Named reviewers, fixed authority and a visible timeout policy.</small></span></div></div><div className="vx-auth-access-note"><KeyRound size={17} aria-hidden="true" /><p>Invite-only workspace. Ask your administrator for an invitation if you’re joining a new team.</p></div></section>
    <section className="vx-auth-card" aria-labelledby="auth-title">{(mode === "login" || mode === "register") && <div className="vx-segment" aria-label="Account access"><button type="button" disabled={busy} aria-pressed={mode === "login"} onClick={() => switchMode("login")}>Sign in</button><button type="button" disabled={busy} aria-pressed={mode === "register"} onClick={() => switchMode("register")}>Accept invitation</button></div>}<span className="vx-eyebrow">{mode === "forgot" || mode === "reset" ? "ACCOUNT RECOVERY" : "PRIVATE WORKSPACE ACCESS"}</span><h2 id="auth-title" tabIndex={-1}>{titles[mode]}</h2><p>{descriptions[mode]}</p>{notice && <Notice>{notice}</Notice>}{success && <Notice>{success}</Notice>}{error && <div ref={errorRef} tabIndex={-1}><Notice error>{error}</Notice></div>}
    <form onSubmit={submit} aria-busy={busy}><fieldset disabled={busy} className="vx-fields">
      {mode === "register" && <Field id="auth-name" label="Your name"><input id="auth-name" name="name" autoComplete="name" minLength={2} maxLength={100} placeholder="Your full name" required /></Field>}
      {mode !== "reset" && <Field id="auth-email" label="Email address"><input id="auth-email" name="email" type="email" autoComplete="email" autoCapitalize="none" maxLength={254} placeholder="you@example.com" required /></Field>}
       {mode === "register" && <Field id="auth-invite" label="Invitation token" help={invitation ? "Your invitation is already filled in." : "Paste the private link or token shared by your administrator."}><input id="auth-invite" name="invitationToken" defaultValue={invitation} autoComplete="off" spellCheck={false} required maxLength={2048} /></Field>}
       {mode !== "forgot" && <div className="vx-field"><div className="vx-password-label"><label htmlFor="auth-password">{mode === "reset" ? "New password" : "Password"}</label></div><div className="vx-password-control"><input id="auth-password" name="password" type={showPassword ? "text" : "password"} autoComplete={mode === "login" ? "current-password" : "new-password"} required minLength={mode === "login" ? 1 : 12} maxLength={256} aria-describedby={mode === "login" ? undefined : "auth-password-help"} /><button className="vx-password-toggle" type="button" aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}{showPassword ? "Hide" : "Show"}</button></div>{mode !== "login" && <small id="auth-password-help">Use at least 12 characters. A unique passphrase is a good choice.</small>}</div>}
      {mode === "reset" && <Field id="auth-confirm" label="Confirm new password"><input id="auth-confirm" name="confirm" type={showPassword ? "text" : "password"} autoComplete="new-password" required minLength={12} maxLength={256} /></Field>}
      <button className="vx-button" type="submit">{busy ? <Busy text={mode === "login" ? "Signing in…" : mode === "register" ? "Creating account…" : "Working…"} /> : <>{mode === "register" ? "Create account" : mode === "forgot" ? "Send recovery email" : mode === "reset" ? "Save new password" : "Sign in"}<ArrowRight aria-hidden="true" size={17} /></>}</button>
    </fieldset></form>{localInboxUrl && ["register", "forgot", "reset"].includes(mode) && <Notice>For this local development workspace, verification and recovery emails are delivered to the browser inbox.<div style={{ marginTop: 10 }}><External href={localInboxUrl}>Open local inbox</External></div></Notice>}<button type="button" className="vx-text-button" disabled={busy} onClick={() => switchMode(mode === "login" ? "forgot" : "login")}>{mode === "login" ? "Forgot your password?" : "Back to sign in"}</button>
    {mode === "register" && <p className="vx-fineprint">After email verification, choose your participation role and link your signing wallet. Your private key stays in your wallet.</p>}
    </section></main><footer className="vx-auth-footer"><span>VECTOR / SOFTWARE WORKSPACE</span><span>COMMITTED TERMS · INSPECTABLE EVIDENCE</span></footer></div>;
}
