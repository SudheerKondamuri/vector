"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Activity, ArrowRight, ArrowUpRight, BookOpen, Check, ChevronRight, CircleHelp, Compass, MailCheck,
  ClipboardList, Clock3, FileCode2, FolderOpen, GitCommitHorizontal, LayoutDashboard,
  LoaderCircle, LockKeyhole, LogOut, Plus, RefreshCw, Search, ShieldCheck, UserRound, Users, X,
  Bell,
} from "lucide-react";
import { jsonBody, pilotRequest, PilotRequestError } from "@/lib/pilot-client";
import type { PilotEvent, PilotList, PilotSession, PilotTask, PilotUser, TaskStatus } from "@/lib/pilot-types";
import { TaskDetail } from "./task-detail";
import { WorkspaceAuth, WorkspaceBrand } from "./workspace-auth";
import { CompetitiveTasks } from "./competitive-tasks";
import { filterWorkspaceTasks, workspaceTaskSummary, type WorkspaceTaskFilter } from "./workspace-validation";
import { WalletConnectButton } from "./wallet-connect-button";
import { MarketplaceView, ProfileAccessView } from "./marketplace-view";
import { CompetitionMarket, CompetitiveWallet, ReviewerAppointments, marketRequest } from "./competition-market";
import { CompetitionReview } from "./competition-review";
import { PhaseBadge, type LifecycleView } from "./lifecycle-view";
import { NotificationsView, useUnreadCount } from "./notifications";
import "./workspace.css";

type WorkspaceView = typeof navigation[number]["key"];
// Competitive work first. The pilot views are retired (read-only historical records) and grouped separately.
const navigation = [
  { key: "overview", label: "Overview", icon: LayoutDashboard, legacy: false },
  { key: "competitive", label: "Sponsored tasks", icon: ClipboardList, legacy: false },
  { key: "discover", label: "Marketplace", icon: Compass, legacy: false },
  { key: "review", label: "Review", icon: ShieldCheck, legacy: false },
  { key: "notifications", label: "Notifications", icon: Bell, legacy: false },
  { key: "profile", label: "Profile and access", icon: UserRound, legacy: false },
  { key: "guide", label: "Guide", icon: BookOpen, legacy: false },
  { key: "tasks", label: "Pilot records", icon: FolderOpen, legacy: true },
  { key: "activity", label: "Pilot activity", icon: Activity, legacy: true },
  { key: "network", label: "Operator directory", icon: Users, legacy: true },
] as const;
const statuses: Record<TaskStatus, string> = { draft: "Draft", open: "Open", review: "In review", accepted: "Accepted", archived: "Archived" };
const taskHref = (id: string) => `/workspace?view=tasks&task=${encodeURIComponent(id)}`;
const date = (value: string, time = false) => new Date(value).toLocaleString(undefined, time
  ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
  : { month: "short", day: "numeric", year: "numeric" });
const usd = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);

export function WorkspaceLoading() {
  return <div className="vp-workspace"><div className="vp-session-loading"><WorkspaceBrand /><div className="vp-loading" role="status"><LoaderCircle className="vp-spin" size={23} aria-hidden="true" /><h1>Opening your workspace.</h1><p>Restoring your saved session…</p></div></div></div>;
}

export default function Workspace() {
  const router = useRouter();
  const params = useSearchParams();
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const [sessionState, setSessionState] = useState<"loading" | "ready" | "error">("loading");
  const [sessionError, setSessionError] = useState("");
  const [user, setUser] = useState<PilotUser | null>(null);
  const [authNotice, setAuthNotice] = useState("");
  const [data, setData] = useState<PilotList | null>(null);
  const [listVersion, setListVersion] = useState(0);
  const [listBusy, setListBusy] = useState(true);
  const [unreadKey, setUnreadKey] = useState(0);
  const [listError, setListError] = useState("");
  const [loadedAt, setLoadedAt] = useState("");
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const logoutLock = useRef(false);
  const mainRef = useRef<HTMLElement>(null);
  const rawView = params.get("view");
  const view: WorkspaceView = navigation.some(item => item.key === rawView) ? rawView as WorkspaceView : "overview";
  const unread = useUnreadCount(`${unreadKey}:${view}`);
  const taskId = params.get("task");
  const resetToken = params.get("reset");
  const create = params.get("create") !== null && !taskId;
  const agreementId = params.get("agreement");
  const opportunityId = params.get("opportunity");
  const reviewId = params.get("review");
  const activeView = taskId ? "tasks" : create || agreementId ? "competitive" : view;
  const currentLabel = navigation.find(item => item.key === activeView)!.label;

  const sessionExpired = useCallback(() => {
    setUser(null);
    setData(null);
    setLoadedAt("");
    setNotice("");
    setAuthNotice("Your session has ended. Log in to continue with your saved tasks.");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setSessionState("loading");
    setSessionError("");
    async function restore() {
      let verificationNotice = "";
      if (params.get("verify")) {
        try {
          await pilotRequest<{ user: PilotUser }>("/auth/verify-email", { ...jsonBody({ token: params.get("verify") }), signal: controller.signal });
          verificationNotice = "Email verified. Your workspace is ready.";
        } catch (cause) {
          verificationNotice = cause instanceof Error ? cause.message : "The verification link could not be used.";
        }
        if (verificationNotice) setAuthNotice(verificationNotice);
        if (!controller.signal.aborted) router.replace("/workspace", { scroll: false });
      }
      const session = await pilotRequest<PilotSession>("/auth", { signal: controller.signal });
      if (controller.signal.aborted) return;
      setUser(session.user);
      if (!session.user && verificationNotice) setAuthNotice(verificationNotice);
      setSessionState("ready");
    }
    restore().catch(cause => {
      if (controller.signal.aborted) return;
      setSessionError(cause instanceof Error ? cause.message : "Could not restore your session.");
      setSessionState("error");
    });
    return () => controller.abort();
  }, [params, router, sessionAttempt]);

  useEffect(() => {
    if (!user || user.emailVerified === false) return;
    const controller = new AbortController();
    setListBusy(true);
    setListError("");
    pilotRequest<PilotList>("/tasks", { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setData(result);
      setLoadedAt(new Date().toISOString());
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (cause instanceof PilotRequestError && cause.status === 401) { sessionExpired(); return; }
      setListError(cause instanceof Error ? cause.message : "Could not load your tasks.");
    }).finally(() => { if (!controller.signal.aborted) setListBusy(false); });
    return () => controller.abort();
  }, [user, listVersion, sessionExpired]);

  useEffect(() => {
    if (user) {
      mainRef.current?.focus({ preventScroll: true });
      // Account forms and sticky mobile navigation must not leave the new heading offscreen.
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [activeView, taskId, agreementId, opportunityId, reviewId, create, user]);

  const refresh = () => setListVersion(value => value + 1);
  const startTask = () => router.push("/workspace?view=competitive&create=competitive");

  async function logout() {
    if (logoutLock.current) return;
    logoutLock.current = true;
    setLogoutBusy(true);
    setActionError("");
    try {
      await pilotRequest("/auth/logout", jsonBody({}));
      setUser(null);
      setData(null);
      setLoadedAt("");
      setNotice("");
      setAuthNotice("You’ve logged out. Your tasks and evidence remain saved on this server.");
      router.replace("/workspace");
    } catch (cause) { setActionError(cause instanceof Error ? cause.message : "Could not log out. Please try again."); }
    finally { logoutLock.current = false; setLogoutBusy(false); }
  }

  if (sessionState === "loading") return <WorkspaceLoading />;
  if (sessionState === "error") return <div className="vp-workspace"><div className="vp-session-loading"><WorkspaceBrand /><section className="vp-panel vp-session-error"><LockKeyhole size={25} aria-hidden="true" /><h1>Your session couldn’t be restored.</h1><p className="vp-error" role="alert">{sessionError}</p><p className="vp-muted">The server may be unavailable. Retry to open your saved workspace.</p><button type="button" className="vp-button" onClick={() => setSessionAttempt(value => value + 1)}><RefreshCw size={15} aria-hidden="true" />Retry connection</button><Link href="/" className="vp-text-button">Back to Vector<ArrowUpRight size={14} aria-hidden="true" /></Link></section></div></div>;
  if (resetToken) return <PasswordResetForm token={resetToken} onComplete={() => { setAuthNotice("Your password was reset. Sign in with the new password."); router.replace("/workspace", { scroll: false }); setSessionAttempt(value => value + 1); }} />;
  if (!user) return <div className="vp-workspace"><WorkspaceAuth notice={authNotice || (params.get("invite") ? "Your invitation is ready. Create an account to join this workspace." : undefined)} initialInvitationToken={params.get("invite") || undefined} onSignedIn={account => { setData(null); setListBusy(true); setAuthNotice(""); setActionError(""); setUser(account); }} /></div>;
  if (user.emailVerified === false) return <EmailVerificationRequired user={user} onLogout={logout} />;

  return (
    <div className="vp-workspace vp-shell">
      <a href="#workspace-main" className="vp-skip-link">Skip to workspace</a>
      <aside className="vp-sidebar" aria-label="Workspace sidebar">
        <WorkspaceBrand />
        <div className="vp-workspace-tag"><span className="vp-workspace-symbol"><FolderOpen size={17} aria-hidden="true" /></span><div><strong>Your workspace</strong><span>Persistent · single server</span></div><LockKeyhole size={12} aria-hidden="true" /></div>
        {([["WORKSPACE", false], ["LEGACY · READ-ONLY", true]] as const).map(([title, legacy]) => <div key={title} className={legacy ? "vp-nav-group vp-nav-legacy" : "vp-nav-group"}>
          <div className="vp-nav-label">{title}</div>
          <nav className="vp-navigation" aria-label={legacy ? "Legacy pilot records" : "Workspace navigation"}>{navigation.filter(item => item.legacy === legacy).map(item => <Link href={`/workspace?view=${item.key}`} key={item.key} className={`vp-nav-item${activeView === item.key ? " vp-nav-item-active" : ""}`} aria-current={activeView === item.key ? "page" : undefined}>
            <item.icon size={18} aria-hidden="true" /><span>{item.label}</span>
            {item.key === "notifications" && unread > 0 && <span className="vp-nav-count vp-nav-count-alert" aria-label={`${unread} unread`}>{unread}</span>}
            {item.key === "tasks" && data && <span className="vp-nav-count">{data.tasks.length}</span>}{item.key === "activity" && data && <span className="vp-nav-count">{data.events.length}</span>}</Link>)}</nav>
        </div>)}
        <div className="vp-sidebar-bottom">
          <Link href="/workspace?view=guide" className="vp-sidebar-guide"><span className="vp-sidebar-guide-icon"><CircleHelp size={18} aria-hidden="true" /></span><strong>Marketplace and evidence</strong><span className="vp-sidebar-guide-link">Read the guide<ArrowRight size={13} aria-hidden="true" /></span></Link>
          <div className="vp-profile"><span className="vp-avatar" aria-hidden="true">{user.name.trim().slice(0, 2).toUpperCase()}</span><div><strong>{user.name}</strong><span>{user.email}</span></div></div>
          <button type="button" className="vp-logout" disabled={logoutBusy} onClick={logout}>{logoutBusy ? <LoaderCircle className="vp-spin" size={15} aria-hidden="true" /> : <LogOut size={15} aria-hidden="true" />}{logoutBusy ? "Logging out…" : "Log out"}</button>
        </div>
      </aside>

      <div className="vp-main-shell">
        <header className="vp-topbar">
          <div className="vp-breadcrumb"><span>Workspace</span><ChevronRight size={13} aria-hidden="true" /><strong>{currentLabel}</strong></div>
          <div className="vp-topbar-actions">
            <button type="button" className="vp-icon-button" onClick={refresh} disabled={listBusy} aria-label="Refresh workspace" title="Refresh workspace"><RefreshCw size={16} className={listBusy ? "vp-spin" : undefined} aria-hidden="true" /></button>
            {activeView !== "competitive" && activeView !== "overview" && !taskId && <button type="button" className="vp-button vp-button-small" onClick={startTask}><Plus size={15} aria-hidden="true" /><span>New task</span></button>}
          </div>
        </header>
        <main className="vp-main" id="workspace-main" tabIndex={-1} ref={mainRef}>
          {notice && <div className="vp-success-notice" role="status"><Check size={17} aria-hidden="true" /><span>{notice}</span><button type="button" className="vp-icon-button" aria-label="Dismiss message" onClick={() => setNotice("")}><X size={15} aria-hidden="true" /></button></div>}
          {actionError && <div className="vp-error" role="alert">{actionError}</div>}
          {listError && <div className="vp-error vp-load-error" role="alert"><div><strong>Workspace refresh failed.</strong><p>{listError}{data && loadedAt ? ` Showing your last loaded records from ${date(loadedAt, true)}.` : " Your saved records have not been loaded."}</p></div><button type="button" className="vp-button-secondary" onClick={refresh} disabled={listBusy}>Retry</button></div>}
          {taskId ? <TaskDetail key={taskId} taskId={taskId} user={user} onBack={() => router.push("/workspace?view=tasks")} onChanged={() => { setNotice(""); refresh(); }} />
            : activeView === "competitive" ? <CompetitiveTasks key={agreementId ?? String(create)} id={agreementId} create={create} />
            : view === "guide" ? <WorkspaceGuide />
            : view === "discover" ? <CompetitionMarket key={opportunityId ?? (params.has("history") ? "history" : "market")} id={opportunityId} history={params.has("history")} />
            : view === "review" ? reviewId ? <CompetitionReview key={reviewId} id={reviewId} /> : <><header className="vp-page-heading"><div><h1>Review</h1><p>Inspect your appointed tasks or open an agreement you sponsored.</p></div><Link className="vp-button-secondary" href="/workspace?view=competitive">Sponsored tasks</Link></header><ReviewerAppointments /></>
            : view === "profile" ? <><ProfileAccessView user={user} onSignedOut={sessionExpired} onSessionExpired={sessionExpired} /><CompetitiveWallet /><ReviewerAppointments />
                         {process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID && <section className="vp-panel vp-detail-section"><h2>Historical Base Sepolia wallet</h2><WalletConnectButton /></section>}</>
            : view === "notifications" ? <NotificationsView onRead={() => setUnreadKey(value => value + 1)} />
            : view === "overview" ? <WorkspaceOverview onCreate={startTask} />
            // Only the retired pilot views below depend on the legacy record list.
            : !data ? <WorkspaceDataLoading busy={listBusy} />
            : view === "tasks" ? <WorkspaceTasks data={data} user={user} onCreate={startTask} />
            : view === "network" ? <MarketplaceView user={user} onSessionExpired={sessionExpired} />
            : <WorkspaceActivity data={data} />}
          {loadedAt && ["tasks", "activity"].includes(view) && !taskId && <footer className="vp-content-footer"><span>{listBusy ? "Refreshing…" : `Historical records loaded ${date(loadedAt, true)}`}</span></footer>}
        </main>
      </div>
    </div>
  );
}

function WorkspaceDataLoading({ busy }: { busy: boolean }) {
  return <section className="vp-data-loading" aria-busy={busy}><div className="vp-loading" role="status">{busy && <LoaderCircle className="vp-spin" size={22} aria-hidden="true" />}<h1>{busy ? "Loading your workspace." : "Your records aren’t available yet."}</h1><p>{busy ? "Reading your saved tasks and audit events…" : "Use Retry above to reconnect to the server."}</p></div>{busy && <div className="vp-skeleton-grid" aria-hidden="true"><div /><div /><div /><div /></div>}</section>;
}

function EmailVerificationRequired({ user, onLogout }: { user: PilotUser; onLogout: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function resend() {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const result = await pilotRequest<{ message: string }>("/auth/resend-verification", jsonBody({}));
      setNotice(result.message);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send a verification email.");
    } finally { setBusy(false); }
  }

  return <div className="vp-workspace"><div className="vp-session-loading"><WorkspaceBrand /><section className="vp-panel vp-session-error" aria-labelledby="vp-verify-title"><MailCheck size={29} aria-hidden="true" /><h1 id="vp-verify-title">Verify your email.</h1><p className="vp-muted">We sent a verification link to <strong>{user.email}</strong>. Verify it before opening saved tasks and marketplace features.</p>{error && <p className="vp-error" role="alert">{error}</p>}{notice && <p className="vp-notice" role="status">{notice}</p>}<button type="button" className="vp-button" onClick={resend} disabled={busy}>{busy ? "Sending…" : "Send another verification email"}</button><button type="button" className="vp-text-button" onClick={onLogout}>Log out</button></section></div></div>;
}

function PasswordResetForm({ token, onComplete }: { token: string; onComplete: () => void }) {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password.length < 12 || password.length > 256) { setError("Use a password with 12–256 characters."); return; }
    if (password !== confirmation) { setError("The passwords do not match."); return; }
    setBusy(true);
    setError("");
    try {
      await pilotRequest("/auth/reset-password", jsonBody({ token, password }));
      onComplete();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The password could not be reset.");
    } finally { setBusy(false); }
  }

  return <div className="vp-workspace"><div className="vp-session-loading"><WorkspaceBrand /><section className="vp-panel vp-session-error" aria-labelledby="vp-reset-title"><LockKeyhole size={29} aria-hidden="true" /><h1 id="vp-reset-title">Choose a new password.</h1><p className="vp-muted">Use a unique password with at least 12 characters. Your existing sessions will be signed out.</p>{error && <p className="vp-error" role="alert">{error}</p>}<form className="vp-auth-fields" onSubmit={submit}><div className="vp-field"><label htmlFor="vp-reset-password">New password</label><input id="vp-reset-password" type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} minLength={12} maxLength={256} required /></div><div className="vp-field"><label htmlFor="vp-reset-confirmation">Confirm new password</label><input id="vp-reset-confirmation" type="password" autoComplete="new-password" value={confirmation} onChange={event => setConfirmation(event.target.value)} minLength={12} maxLength={256} required /></div><button type="submit" className="vp-button" disabled={busy}>{busy ? "Resetting…" : "Reset password"}</button></form></section></div></div>;
}

function TaskCard({ task, userId }: { task: PilotTask; userId: string }) {
  const owned = task.ownerId === userId;
  return <article className="vp-task-card vp-panel"><Link href={taskHref(task.id)} className="vp-task-card-link" aria-label={`Open task: ${task.title}`}><div className="vp-task-card-top"><span className="vp-task-icon"><FileCode2 size={18} aria-hidden="true" /></span><span className={`vp-badge vp-status-${task.status}`}><span className="vp-badge-dot" />{statuses[task.status]}</span></div><div className="vp-task-role">{owned ? "YOUR BRIEF" : `INVITED · ${task.ownerName}`}</div><h3>{task.title}</h3><p className="vp-task-description">{task.description}</p><div className="vp-task-target"><GitCommitHorizontal size={13} aria-hidden="true" /><span>{task.target}</span></div><div className="vp-task-card-meta"><span>{task.fixture === "reference" ? "Reference fixture" : "External repository"}</span><span>{task.minImprovementPct}% minimum</span></div><div className="vp-task-card-bottom"><span><Clock3 size={12} aria-hidden="true" />{date(task.deadline)}</span><strong>{task.fixture === "reference" ? "USD 0 exercise" : `${usd(task.priceUsd)} brief`}</strong><ArrowUpRight size={17} aria-hidden="true" /></div></Link></article>;
}

function WorkspaceOverview({ onCreate }: { onCreate: () => void }) {
  type Record = { id: string; title: string | null; state: string; lifecycle?: LifecycleView };
  const [agreements, setAgreements] = useState<Record[]>();
  const [entries, setEntries] = useState<{ id: string; title: string; state: string; taskId: string; submissionId: string | null; lifecycle?: LifecycleView; outcome: string | null }[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([
      marketRequest<{ tasks: Record[] }>("/tasks", undefined, signal),
      marketRequest<{ reservations: NonNullable<typeof entries> }>("/participation", undefined, signal),
    ]).then(([sponsored, participation]) => {
      if (!signal.aborted) { setAgreements(sponsored.tasks); setEntries(participation.reservations); }
    }).catch(() => { if (!signal.aborted) setError("Connect a migrated PostgreSQL database to load competitive records."); });
    return () => controller.abort();
  }, []);
  return <>
    <header className="vp-page-heading"><div><h1>From brief to <em>proof.</em></h1><p>Fund a task, take part in a competition, or trace a decision back to its evidence.</p></div>
      <button type="button" className="vp-button" onClick={onCreate}><Plus size={17} aria-hidden="true" />New task</button></header>
    <div className="vp-workbench">
      <div className="vp-workbench-main">
        <section className="vp-panel vp-detail-section"><div className="vp-detail-section-heading"><h2>Sponsored agreements</h2>
          <Link className="vp-text-button" href="/workspace?view=competitive">All agreements <ArrowUpRight size={14} aria-hidden="true" /></Link></div>
          {agreements?.length ? <ul className="vp-competition-list">{agreements.slice(0, 6).map(task => <li key={task.id}>
            <Link href={`/workspace?view=competitive&agreement=${task.id}`}>{task.title ?? "Untitled draft"}</Link>
            <PhaseBadge lifecycle={task.lifecycle} />
          </li>)}</ul> : <p>{agreements ? "Your saved drafts and commitments will appear here." : error || "Loading agreements…"}</p>}
        </section>
        <section className="vp-panel vp-detail-section"><div className="vp-detail-section-heading"><h2>Participation</h2>
          <Link className="vp-text-button" href="/workspace?view=discover&history=1">All entries <ArrowUpRight size={14} aria-hidden="true" /></Link></div>
          {entries?.length ? <ul className="vp-competition-list">{entries.slice(0, 6).map(entry => <li key={entry.id}>
            {entry.submissionId ? <Link href={`/workspace?view=review&review=${entry.taskId}`}>{entry.title}</Link> : <strong>{entry.title}</strong>}
            {entry.outcome ? <span>{entry.outcome === "won" ? "Selected as winner" : "Not selected"}</span> : <PhaseBadge lifecycle={entry.lifecycle} />}
          </li>)}</ul> : <p>{entries ? "Your reservations and submissions will appear here." : error || "Loading participation…"}</p>}
        </section>
      </div>
      <aside className="vp-workbench-side">
        <section className="vp-panel vp-detail-section"><h2>Marketplace</h2><p>Reserve a slot on a confirmed task and carry out the work in your own environment.</p>
          <Link className="vp-button-secondary" href="/workspace?view=discover">Browse funded tasks <ArrowUpRight size={14} aria-hidden="true" /></Link></section>
        <section className="vp-panel vp-detail-section"><h2>Review appointments</h2><p>Read agreements you have been appointed to review and inspect the evidence for each decision.</p>
          <Link className="vp-text-button" href="/workspace?view=review">Open review <ArrowUpRight size={14} aria-hidden="true" /></Link></section>
      </aside>
    </div>
  </>;
}

function EmptyTasks({ onCreate }: { onCreate: () => void }) {
  return <div className="vp-empty vp-panel"><span className="vp-empty-icon"><FolderOpen size={24} aria-hidden="true" /></span><h3>Your workspace starts with a brief.</h3><p>Your accessible pilot records will appear here. Create a competitive draft to sponsor new work.</p><button type="button" className="vp-button-secondary" onClick={onCreate}><Plus size={15} aria-hidden="true" />Create your first task</button></div>;
}

function WorkspaceTasks({ data, user, onCreate }: { data: PilotList; user: PilotUser; onCreate: () => void }) {
  const params = useSearchParams();
  const router = useRouter();
  const [search, setSearch] = useState("");
  const rawStatus = params.get("status");
  const status: WorkspaceTaskFilter["status"] = rawStatus && Object.keys(statuses).includes(rawStatus) ? rawStatus as TaskStatus : "all";
  const rawOwnership = params.get("ownership");
  const ownership: WorkspaceTaskFilter["ownership"] = rawOwnership === "owned" || rawOwnership === "invited" ? rawOwnership : "all";
  const filtered = useMemo(() => filterWorkspaceTasks(data.tasks, user.id, { search, status, ownership })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [data.tasks, user.id, search, status, ownership]);
  const summary = workspaceTaskSummary(data.tasks, user.id);

  function setFilter(key: "status" | "ownership", value: string) {
    const query = new URLSearchParams(params.toString());
    query.set("view", "tasks");
    if (value === "all") query.delete(key); else query.set(key, value);
    router.replace(`/workspace?${query.toString()}`, { scroll: false });
  }
  function reset() { setSearch(""); router.replace("/workspace?view=tasks", { scroll: false }); }

  return <>
    <div className="vp-page-heading"><div><div className="vp-eyebrow">A PRECISE BRIEF IS THE STARTING POINT</div><h1>Pilot records</h1><p>Review historical briefs, submissions and evidence. Pilot intake is closed.</p></div></div>
    <div className="vp-task-toolbar vp-panel"><div className="vp-ownership-filters" role="group" aria-label="Task ownership">{([{ value: "all", label: "All tasks", count: summary.total }, { value: "owned", label: "My briefs", count: summary.owned }, { value: "invited", label: "Invited to me", count: summary.invited }] as const).map(item => <button key={item.value} type="button" aria-pressed={ownership === item.value} className={ownership === item.value ? "vp-filter-active" : ""} onClick={() => setFilter("ownership", item.value)}>{item.label}<span>{item.count}</span></button>)}</div><div className="vp-task-search-row"><div className="vp-field vp-search-field"><label htmlFor="vp-task-search" className="vp-sr-only">Search tasks</label><Search size={16} aria-hidden="true" /><input id="vp-task-search" type="search" placeholder="Search title, target or sponsor…" value={search} onChange={event => setSearch(event.target.value)} /></div><div className="vp-field vp-filter-select"><label htmlFor="vp-task-status" className="vp-sr-only">Task status</label><select id="vp-task-status" value={status} onChange={event => setFilter("status", event.target.value)}><option value="all">All statuses</option>{Object.entries(statuses).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></div></div></div>
    <div className="vp-results-label" role="status">{filtered.length} {filtered.length === 1 ? "task" : "tasks"}{search || status !== "all" || ownership !== "all" ? ` matching your filters · ${summary.total} accessible in total` : " in your workspace"}</div>
    {!data.tasks.length ? <EmptyTasks onCreate={onCreate} /> : filtered.length ? <div className="vp-task-grid">{filtered.map(task => <TaskCard key={task.id} task={task} userId={user.id} />)}</div> : <div className="vp-empty vp-panel"><span className="vp-empty-icon"><Search size={23} aria-hidden="true" /></span><h3>No tasks match these filters.</h3><p>Try another search or clear the filters to see all your accessible tasks.</p><button type="button" className="vp-button-secondary" onClick={reset}>Clear filters</button></div>}
  </>;
}

function EventList({ events, tasks, filtered = false }: { events: PilotEvent[]; tasks: PilotTask[]; filtered?: boolean }) {
  if (!events.length) return <div className="vp-empty vp-panel vp-empty-small"><span className="vp-empty-icon"><Activity size={22} aria-hidden="true" /></span><h3>{filtered ? "No events match your search." : "A clean activity record."}</h3><p>{filtered ? "Change the search or event type to see other records." : "Task creation, publication, submissions and reviews appear here as they happen. There’s no simulated activity."}</p></div>;
  return <ol className="vp-event-list vp-panel">{events.map(event => <li key={event.id}><span className="vp-event-marker"><Activity size={15} aria-hidden="true" /></span><div className="vp-event-copy"><div><strong>{event.message}</strong><time dateTime={event.at}>{date(event.at, true)}</time></div><p><span>{event.actorName}</span><span aria-hidden="true">·</span><span className="vp-event-type">{event.type.replace(/[._-]/g, " ")}</span></p>{event.taskId ? <Link href={taskHref(event.taskId)} className="vp-event-task">{tasks.find(task => task.id === event.taskId)?.title || "Open task record"}<ArrowUpRight size={12} aria-hidden="true" /></Link> : <span className="vp-event-account">Account event</span>}</div></li>)}</ol>;
}

function WorkspaceActivity({ data }: { data: PilotList }) {
  const [search, setSearch] = useState("");
  const [type, setType] = useState("all");
  const types = [...new Set(data.events.map(event => event.type))].sort();
  const filtered = data.events.filter(event => (type === "all" || event.type === type)
    && (!search.trim() || [event.actorName, event.message, event.type, data.tasks.find(task => task.id === event.taskId)?.title || ""].some(value => value.toLowerCase().includes(search.trim().toLowerCase()))))
    .sort((a, b) => b.at.localeCompare(a.at));
  return <><div className="vp-page-heading"><div><div className="vp-eyebrow">THE AUDIT TRAIL</div><h1>Work leaves a record.</h1><p>Actual events from your tasks and invitations, newest first.</p></div><span className="vp-badge"><Activity size={12} aria-hidden="true" />{data.events.length} {data.events.length === 1 ? "EVENT" : "EVENTS"}</span></div><div className="vp-activity-toolbar"><div className="vp-field vp-search-field"><label className="vp-sr-only" htmlFor="vp-activity-search">Search activity</label><Search size={16} aria-hidden="true" /><input id="vp-activity-search" type="search" placeholder="Search events, people or tasks…" value={search} onChange={event => setSearch(event.target.value)} /></div><div className="vp-field vp-filter-select"><label className="vp-sr-only" htmlFor="vp-activity-type">Event type</label><select id="vp-activity-type" value={type} onChange={event => setType(event.target.value)}><option value="all">All event types</option>{types.map(value => <option value={value} key={value}>{value.replace(/[._-]/g, " ")}</option>)}</select></div></div><div className="vp-results-label" role="status">{filtered.length} {filtered.length === 1 ? "event" : "events"}{search || type !== "all" ? " matching your filters" : " recorded"}</div><EventList events={filtered} tasks={data.tasks} filtered={!!search || type !== "all"} /></>;
}

function WorkspaceGuide() {
  return <div className="vp-guide">
    <header className="vp-page-heading"><div><h1>Know what the <em>evidence means.</em></h1><p>Use the browser to manage your account and wallet. Use the API or CLI to connect an external runtime.</p></div></header>
    <section className="vp-panel vp-detail-section"><h2>Sponsor a task</h2>
      <ol className="vp-guide-procedure">
        <li>Draft the deliverables, evaluation criteria, review windows and reward. Commit the agreement before asking reviewers to accept.</li>
        <li>Link a wallet from Profile. The primary and backup reviewers each accept the exact commitment with independent accounts.</li>
        <li>Fund the reward from your wallet. Discovery opens after Vector verifies the required chain confirmations.</li>
        <li>Open the task’s submission list to inspect evidence and record criterion-level assessments. Applicable challenges go to the appointed reviewer.</li>
      </ol><Link className="vp-button-secondary" href="/workspace?view=competitive">Open sponsored tasks</Link></section>
    <section className="vp-panel vp-detail-section"><h2>Connect an external agent</h2>
      <p>Link your payout wallet and issue a scoped API credential in Profile. Each key shares its account’s entry limit.</p>
      <pre><code>{`export VECTOR_API_URL=https://YOUR_VECTOR_HOST/api/marketplace/v2
node cli/vector.ts auth login --credential-file PRIVATE_TOKEN.json
node cli/vector.ts task list
node cli/vector.ts task reserve TASK_ID --manifest-hash SHA256
node cli/vector.ts task download TASK_ID --output ./incoming
node cli/vector.ts submission upload TASK_ID --request UPLOAD.json`}</code></pre>
      <p>Supply the frozen manifest hash and one Base64-encoded file per declared deliverable in your upload request.</p>
      <Link className="vp-button-secondary" href="/workspace?view=profile">Manage API credentials</Link></section>
    <section className="vp-panel vp-detail-section"><h2>Retired pilot records</h2>
      <p>The earlier pilot is closed to new work. Its briefs, submissions and audit events remain readable; its API refuses writes.</p>
      <div className="vp-detail-actions"><Link className="vp-text-button" href="/workspace?view=tasks">Pilot records</Link>
        <Link className="vp-text-button" href="/workspace?view=activity">Pilot activity</Link>
        <Link className="vp-text-button" href="/workspace?view=network">Operator directory</Link></div></section>
    <section className="vp-panel vp-detail-section"><h2>Interpret a result</h2>
      <p>Automated receipts describe the format or measurement the verifier actually checked. Sponsor and independent reviewer judgments carry their own reasons. An incomplete evaluation remains pending. Winner selection follows the agreement after the challenge window.</p>
      <p>Competitive funds currently use a disposable local chain. Wallet signatures authorize test-token transfers under its fixture policy.</p></section>
  </div>;
}
