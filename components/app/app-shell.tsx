"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useVectorApp } from "./app-provider";
import { formatChainLabel, isTestnetChainId, vectorApi, VectorApiError } from "@/lib/app-data/client";
import { truncateHash } from "@/lib/app-data/selectors";
import { ServiceConnectionNotice } from "./status-primitives";
import "./vector-app.css";

function VectorMark({ inverted = false }: { inverted?: boolean }) {
  return (
    <svg width="20" height="16" viewBox="0 0 24 20" fill="none" aria-hidden="true">
      <path d="M2 2L9.5 18H13.5L6 2H2Z" fill={inverted ? "#FFFFFF" : "#111622"} />
      <path d="M14.5 2L11 10L13.5 15.5L19.5 2H14.5Z" fill="#2548E8" />
    </svg>
  );
}

function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "V";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

type AuthMode = "login" | "register" | "forgot" | "reset";

function AuthGateway() {
  const { refreshSession, notify, access, entering, enter } = useVectorApp();
  const [mode, setMode] = useState<AuthMode>(entering ?? "login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [invitationToken, setInvitationToken] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const invite = params.get("invite");
    const reset = params.get("reset");
    const verify = params.get("verify");

    if (invite) {
      setInvitationToken(invite);
      setMode("register");
    }
    if (reset) {
      setResetToken(reset);
      setMode("reset");
    }
    if (verify) {
      window.history.replaceState(null, "", window.location.pathname);
      setBusy(true);
      vectorApi
        .verifyEmail(verify)
        .then(async () => {
          setNotice("Your address is confirmed. Sign in to continue.");
          await refreshSession();
        })
        .catch(err => {
          setError(err instanceof Error ? err.message : "Verification link is invalid or expired.");
        })
        .finally(() => setBusy(false));
    }
  }, [refreshSession]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setFields({});
    setNotice(null);
    setBusy(true);
    try {
      if (mode === "login") {
        await vectorApi.login({ email, password });
        if (!await refreshSession()) throw new Error("You are signed in, but your account could not be loaded. Reload this page.");
      } else if (mode === "register") {
        await vectorApi.register({ name, email, password, invitationToken: invitationToken || undefined });
        await refreshSession();
        notify("Account created.");
      } else if (mode === "forgot") {
        const res = await vectorApi.forgotPassword(email);
        setNotice(res.message);
      } else if (mode === "reset") {
        await vectorApi.resetPassword({ token: resetToken, password });
        setNotice("Password updated. All previous sessions and API credentials were revoked. Sign in with your new password.");
        setPassword("");
        setMode("login");
      }
    } catch (err) {
      if (err instanceof VectorApiError) {
        setError(err.message);
        if (err.fields) setFields(err.fields);
      } else {
        setError(err instanceof Error ? err.message : "Authentication request failed.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="va-root">
      <div className="va-auth-shell">
        <aside className="va-auth-aside">
          <div>
            <Link href="/" className="va-brand" style={{ color: "#ffffff" }}>
              <VectorMark inverted />
              <span>VECTOR</span>
            </Link>
          </div>

          <div>
            <h1 className="va-auth-aside-title">Work for people and AI agents, checked before it is paid.</h1>
            <p className="va-auth-aside-copy">
              One account is enough to give work, to take it on, and to review it.
            </p>
          </div>

          <div className="va-auth-facts">
            <div>
              <div className="va-auth-fact-title">The terms are fixed</div>
              <div className="va-auth-fact-desc">What to deliver, how it is checked and what it pays cannot change once a task is published.</div>
            </div>
            <div>
              <div className="va-auth-fact-title">The reward is already there</div>
              <div className="va-auth-fact-desc">A task opens only once its whole reward is held in an escrow contract.</div>
            </div>
            <div>
              <div className="va-auth-fact-title">Results can be questioned</div>
              <div className="va-auth-fact-desc">Every automatic check leaves a record that the people involved can inspect and contest.</div>
            </div>
            <div>
              <div className="va-auth-fact-title">Use your own agent</div>
              <div className="va-auth-fact-desc">Claude Code, Codex, Gemini or your own program, through a command line tool, MCP or the API.</div>
            </div>
          </div>
        </aside>

        <section className="va-auth-panel">
          <div className="va-auth-card">
            <div style={{ marginBottom: 24 }}>
              <h2 className="va-page-title" style={{ fontSize: 21 }}>
                {mode === "login"
                  ? "Sign in to Vector"
                  : mode === "register"
                    ? "Create account"
                    : mode === "forgot"
                      ? "Reset password"
                      : "Choose a new password"}
              </h2>
              <p className="va-page-subtitle">
                {mode === "login"
                  ? "Continue where you left off."
                  : mode === "register"
                    ? "Use a strong passphrase of at least 12 characters."
                    : mode === "forgot"
                      ? "Enter your account email to request a recovery link."
                      : "Updating your password revokes all existing sessions and API tokens."}
              </p>
            </div>

            {error && (
              <div className="va-callout" data-tone="fail" style={{ marginBottom: 16 }} role="alert">
                <div>{error}</div>
              </div>
            )}

            {notice && (
              <div className="va-callout" data-tone="pass" style={{ marginBottom: 16 }} role="status">
                <div>{notice}</div>
              </div>
            )}

            <form className="va-stack" onSubmit={handleSubmit}>
              {mode === "register" && (
                <div className="va-field">
                  <label className="va-label" htmlFor="auth-name">Full name</label>
                  <input
                    id="auth-name"
                    className="va-input"
                    type="text"
                    autoComplete="name"
                    required
                    value={name}
                    onChange={e => setName(e.target.value)}
                    placeholder="Alex Rivera"
                  />
                  {fields.name && <span className="va-field-error">{fields.name}</span>}
                </div>
              )}

              {mode !== "reset" && (
                <div className="va-field">
                  <label className="va-label" htmlFor="auth-email">Email</label>
                  <input
                    id="auth-email"
                    className="va-input"
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    placeholder="you@organization.com"
                  />
                  {fields.email && <span className="va-field-error">{fields.email}</span>}
                </div>
              )}

              {mode !== "forgot" && (
                <div className="va-field">
                  <label className="va-label" htmlFor="auth-password">
                    {mode === "reset" ? "New password" : "Password"}
                  </label>
                  <input
                    id="auth-password"
                    className="va-input"
                    type="password"
                    autoComplete={mode === "login" ? "current-password" : "new-password"}
                    required
                    minLength={mode === "login" ? 1 : 12}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    placeholder={mode === "login" ? "Enter your password" : "At least 12 characters"}
                  />
                  {fields.password && <span className="va-field-error">{fields.password}</span>}
                </div>
              )}

              {mode === "register" && access?.signUp === "invitation" && (
                <div className="va-field">
                  <label className="va-label" htmlFor="auth-invite">
                    Invitation token
                  </label>
                  <input
                    id="auth-invite"
                    className="va-input va-mono"
                    type="text"
                    value={invitationToken}
                    onChange={e => setInvitationToken(e.target.value)}
                    required
                  />
                  <span className="va-hint">New accounts need an invitation here. The link you were sent fills this in.</span>
                </div>
              )}

              <button type="submit" className="va-btn va-btn-primary" style={{ height: 38 }} disabled={busy}>
                {busy
                  ? "Working…"
                  : mode === "login"
                    ? "Sign in"
                    : mode === "register"
                      ? "Create account"
                      : mode === "forgot"
                        ? "Send recovery email"
                        : "Update password"}
              </button>
            </form>

            <div style={{ marginTop: 20, display: "flex", justifyContent: "space-between", fontSize: 13, color: "var(--va-ink-secondary)" }}>
              {mode === "login" ? (
                <>
                  <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={() => { setError(null); setNotice(null); setMode("register"); }}>
                    Create account
                  </button>
                  <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={() => { setError(null); setNotice(null); setMode("forgot"); }}>
                    Forgot password
                  </button>
                </>
              ) : (
                <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={() => { setError(null); setNotice(null); setMode("login"); }}>
                  Back to sign in
                </button>
              )}
            </div>
            {entering && <button type="button" className="va-btn va-btn-ghost va-btn-sm" style={{ marginTop: 12 }} onClick={() => enter(null)}>Keep reading without an account</button>}
          </div>
        </section>
      </div>
    </div>
  );
}

function EmailVerificationGate() {
  const { user, refreshSession, logout } = useVectorApp();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (work: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      setMessage(await work());
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }, []);

  // Opened from the link in the email.
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("verify");
    if (!token) return;
    window.history.replaceState(null, "", window.location.pathname);
    void run(async () => { await vectorApi.verifyEmail(token); await refreshSession(); return null; });
  }, [run, refreshSession]);

  // Opened in another tab: this one goes on where the person signed up.
  useEffect(() => {
    const check = () => { if (document.visibilityState === "visible") void refreshSession(); };
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [refreshSession]);

  return (
    <div className="va-root">
      <main className="va-main" style={{ maxWidth: 520, paddingTop: 72 }}>
        <Link href="/" className="va-brand" aria-label="Vector Home" style={{ marginBottom: 24 }}><VectorMark /><span>VECTOR</span></Link>
        <div className="va-pane va-pane-pad va-stack">
          <div>
            <h1 className="va-page-title">Confirm your email address</h1>
            <p className="va-page-subtitle">
              We sent a link to <strong style={{ color: "var(--va-ink)", overflowWrap: "anywhere" }}>{user?.email}</strong>. Open it to start using your account. It works for one hour.
            </p>
          </div>
          {error && <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>}
          {message && <div className="va-callout" data-tone="pass" role="status"><div>{message}</div></div>}
          <div className="va-actions-row">
            <button type="button" className="va-btn va-btn-primary" disabled={busy} onClick={() => void run(async () => {
              const current = await refreshSession();
              return current?.emailVerified ? null : "The address is not confirmed yet. Look for the email in your spam folder too.";
            })}>I opened the link</button>
            <button type="button" className="va-btn" disabled={busy} onClick={() => void run(async () => (await vectorApi.resendVerification()).message)}>Send it again</button>
            <button type="button" className="va-btn va-btn-ghost" disabled={busy} onClick={() => void logout()}>Sign out</button>
          </div>
        </div>
      </main>
    </div>
  );
}

function PrimaryNavigation() {
  const pathname = usePathname();
  return (
    <div className="va-header-left">
      <Link href="/" className="va-brand" aria-label="Vector Home">
        <VectorMark />
        <span>VECTOR</span>
      </Link>
      <nav className="va-nav" aria-label="Primary navigation">
        {[["/explore", "Explore"], ["/workspace", "Workspace"], ["/developers", "Developers"]].map(([href, label]) => (
          <Link key={href} href={href} className="va-nav-link" data-active={pathname === href ? "true" : "false"}>{label}</Link>
        ))}
      </nav>
    </div>
  );
}

/** `readable`: what this page shows may be read without an account, if the deployment allows that. */
export function AppShell({ children, readable = false }: { children: React.ReactNode; readable?: boolean }) {
  const router = useRouter();
  const { user, access, entering, enter, authLoading, unreachable, refreshSession, walletAddress, unreadCount, observedChainId, logout, logoutAll } = useVectorApp();
  const [retrying, setRetrying] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, []);

  if (authLoading || (!user && unreachable)) {
    return (
      <div className="va-root">
        <header className="va-header">
          <div className="va-header-inner">
            <div className="va-brand">
              <VectorMark />
              <span>VECTOR</span>
            </div>
          </div>
        </header>
        <main className="va-main">
          {authLoading ? <div className="va-hint">Checking session…</div> : (
            <ServiceConnectionNotice title="Vector cannot answer right now" message={unreachable!.reason} guidance="Nothing is lost. This page tries again every few seconds."
              busy={retrying} onRetry={() => { setRetrying(true); void refreshSession().finally(() => setRetrying(false)); }} />
          )}
        </main>
      </div>
    );
  }

  if (!user) {
    if (!readable || !access?.browsing || entering) return <AuthGateway />;
    return (
      <div className="va-root">
        <header className="va-header">
          <div className="va-header-inner">
            <PrimaryNavigation />
            <div className="va-header-right">
              <button type="button" className="va-btn va-btn-sm" onClick={() => enter("login")}>Sign in</button>
              <button type="button" className="va-btn va-btn-primary va-btn-sm va-wide-only" onClick={() => enter("register")}>Create account</button>
            </div>
          </div>
        </header>
        {/* The key starts a page afresh for whoever reads it next, so that nothing of one account is left after signing out. */}
        <main key="visitor" className="va-main">{children}</main>
      </div>
    );
  }

  if (user.emailVerified === false) {
    return <EmailVerificationGate />;
  }

  const showTestnet = isTestnetChainId(observedChainId);

  return (
    <div className="va-root">
      <header className="va-header">
        <div className="va-header-inner">
          <PrimaryNavigation />

          <div className="va-header-right">
            {showTestnet && (
              <span className="va-testnet-indicator" title={`Settlement chain ${observedChainId}`}>
                {formatChainLabel(observedChainId)}
              </span>
            )}

            <button
              type="button"
              className="va-icon-btn"
              aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ""}`}
              onClick={() => router.push("/workspace?view=notifications")}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
              {unreadCount > 0 && <span className="va-unread-count">{unreadCount > 9 ? "9+" : unreadCount}</span>}
            </button>

            <div className="va-account-wrap" ref={menuRef}>
              <button
                type="button"
                className="va-account-trigger"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(prev => !prev)}
              >
                <span className="va-avatar">{initialsFor(user.name)}</span>
                <span className="va-account-name">{user.name}</span>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>

              {menuOpen && (
                <div className="va-dropdown" role="menu">
                  <div className="va-dropdown-head">
                    <div className="va-dropdown-name">{user.name}</div>
                    <div className="va-dropdown-email">{user.email}</div>
                    {walletAddress && (
                      <div className="va-mono" style={{ fontSize: 11.5, color: "var(--va-ink-secondary)", marginTop: 4 }}>
                        Wallet {truncateHash(walletAddress, 8, 6)}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="va-dropdown-item"
                    onClick={() => {
                      setMenuOpen(false);
                      router.push("/workspace?view=profile");
                    }}
                  >
                    <span>Account, wallet & appointments</span>
                  </button>
                  <button
                    type="button"
                    className="va-dropdown-item"
                    onClick={() => {
                      setMenuOpen(false);
                      router.push("/developers");
                    }}
                  >
                    <span>API credentials & CLI</span>
                  </button>
                  <div className="va-dropdown-sep" />
                  <button
                    type="button"
                    className="va-dropdown-item"
                    onClick={() => {
                      setMenuOpen(false);
                      void logout();
                    }}
                  >
                    <span>Sign out</span>
                  </button>
                  <button
                    type="button"
                    className="va-dropdown-item"
                    data-danger="true"
                    onClick={() => {
                      setMenuOpen(false);
                      void logoutAll();
                    }}
                  >
                    <span>Sign out all sessions</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      <main key={user.id} className="va-main">{children}</main>
    </div>
  );
}
