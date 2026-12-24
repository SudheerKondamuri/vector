"use client";

import Link from "next/link";
import React, { useCallback, useEffect, useState } from "react";
import { isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import { truncateHash } from "@/lib/app-data/selectors";
import type { ReviewerAppointment, ReviewerGrantRecord, WorkRecord } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { recordText } from "./proposals";
import { CopyTextButton, phaseTone, ServiceConnectionNotice, StatusIndicator } from "./status-primitives";
import { WalletSection } from "./wallet-section";

export function AccountPanel() {
  const { user, notify, logout, logoutAll } = useVectorApp();
  const [record, setRecord] = useState<WorkRecord | null>(null);
  const [appointments, setAppointments] = useState<ReviewerAppointment[]>([]);
  const [loadError, setLoadError] = useState<{ message: string; unavailable: boolean } | null>(null);

  // Admin reviewer grants & invitations (/api/pilot/admin/reviewers & /api/pilot/auth/invitations)
  const [grants, setGrants] = useState<ReviewerGrantRecord[]>([]);
  const [grantEmail, setGrantEmail] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [lastInvite, setLastInvite] = useState<{ email: string; token: string; expiresAt: string } | null>(null);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [taken, asked] = await Promise.all([vectorApi.listParticipation(), vectorApi.listAppointments()]);
      setRecord(taken.record);
      setAppointments(asked.appointments);
      setLoadError(null);
    } catch (err) {
      setLoadError({ message: err instanceof Error ? err.message : "Your record could not be loaded.", unavailable: isServiceUnavailableError(err) });
    }
  }, []);

  const loadGrants = useCallback(async () => {
    if (!user?.isAdmin) return;
    try {
      const res = await vectorApi.listReviewerGrants();
      setGrants(res.grants);
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : "Unable to load reviewer grants.");
    }
  }, [user?.isAdmin]);

  useEffect(() => {
    void load();
    void loadGrants();
  }, [load, loadGrants]);

  const handleGrantReviewer = async (event: React.FormEvent) => {
    event.preventDefault();
    setAdminBusy(true);
    setAdminError(null);
    try {
      await vectorApi.grantReviewer(grantEmail.trim());
      setGrantEmail("");
      notify("Independent reviewer eligibility granted.");
      await loadGrants();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : "Unable to grant reviewer role.");
    } finally {
      setAdminBusy(false);
    }
  };

  const handleRevokeReviewer = async (userId: string) => {
    setAdminBusy(true);
    setAdminError(null);
    try {
      await vectorApi.revokeReviewer(userId);
      notify("Reviewer eligibility revoked.");
      await loadGrants();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : "Unable to revoke reviewer role.");
    } finally {
      setAdminBusy(false);
    }
  };

  const handleCreateInvite = async (event: React.FormEvent) => {
    event.preventDefault();
    setAdminBusy(true);
    setAdminError(null);
    try {
      const res = await vectorApi.createInvitation(inviteEmail.trim());
      setLastInvite(res);
      setInviteEmail("");
      notify(`Invitation created for ${res.email}.`);
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : "Unable to create invitation.");
    } finally {
      setAdminBusy(false);
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";

  const aside = appointments.length > 0 || user?.isAdmin;
  return (
    <div className={aside ? "va-split-wide" : undefined} style={aside ? undefined : { maxWidth: 860 }}>
      <div className="va-stack">
        <section className="va-pane va-pane-pad va-stack-sm">
          <h2 className="va-section-title">Your account</h2>
          <dl className="va-facts">
            <dt>Name</dt><dd>{user?.name}</dd>
            <dt>Email</dt><dd>{user?.email}</dd>
            {record && <><dt>Your work so far</dt><dd>{recordText(record)}</dd></>}
          </dl>
          <p className="va-hint" style={{ margin: 0, maxWidth: "68ch" }}>When you send a proposal, the sponsor sees your name and your work so far. Reviewers whom you ask see your name. None of them sees your email address.</p>
          {loadError && <ServiceConnectionNotice title={loadError.unavailable ? "Your tasks are unavailable right now" : "Your record could not be loaded"} message={loadError.message} onRetry={() => void load()} busy={false} />}
        </section>

        <WalletSection />

        <section className="va-pane va-pane-pad">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <div>
              <h2 className="va-section-title">Active sessions</h2>
              <div className="va-hint" style={{ marginTop: 3 }}>Sign out of this browser or revoke all private sessions across devices.</div>
            </div>
            <div className="va-actions-row">
              <button type="button" className="va-btn" onClick={() => void logout()}>
                Sign out
              </button>
              <button type="button" className="va-btn va-btn-danger" onClick={() => void logoutAll()}>
                Sign out all sessions
              </button>
            </div>
          </div>
        </section>
      </div>

      {aside && <div className="va-stack">
        {appointments.length > 0 && (
          <section className="va-pane va-pane-pad va-stack-sm">
            <h2 className="va-section-title">You review</h2>
            <ul className="va-item-list">
              {appointments.map(item => {
                const unopened = ["awaiting-funding", "funding-unconfirmed", "funding-lapsed"].includes(item.lifecycle.phase);
                const open = item.lifecycle.phase === "awaiting-funding" && !item.accepted && !item.declined;
                return (
                  <li key={item.id}>
                    <div>
                      <Link href={`/workspace?view=task&task=${encodeURIComponent(item.id)}`} className="va-link">{item.title}</Link>
                      <div className="va-hint">{item.role === "primary" ? "First reviewer" : "Second reviewer"}</div>
                    </div>
                    <StatusIndicator label={open ? "Waits for your answer" : unopened && item.declined ? "You declined" : item.lifecycle.label} tone={open ? "warn" : item.declined ? "neutral" : phaseTone(item.lifecycle.phase)} />
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {user?.isAdmin && (
          <section className="va-pane va-pane-pad va-stack">
            <div>
              <h2 className="va-section-title">Workspace administration</h2>
              <div className="va-hint" style={{ marginTop: 3 }}>
                Manage independent reviewer eligibility grants and invite new workspace members.
              </div>
            </div>

            {adminError && (
              <div className="va-callout" data-tone="fail">
                <div>{adminError}</div>
              </div>
            )}

            <form className="va-stack-sm" onSubmit={handleGrantReviewer}>
              <label className="va-label" htmlFor="admin-grant-email">Grant independent reviewer eligibility</label>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  id="admin-grant-email"
                  type="email"
                  className="va-input"
                  required
                  value={grantEmail}
                  onChange={e => setGrantEmail(e.target.value)}
                  placeholder="reviewer@organization.com"
                />
                <button type="submit" className="va-btn va-btn-primary" disabled={adminBusy}>
                  Grant
                </button>
              </div>
            </form>

            {grants.length > 0 && (
              <div className="va-table-wrap">
                <table className="va-table">
                  <thead>
                    <tr>
                      <th>Reviewer</th>
                      <th>Status</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {grants.map(grant => (
                      <tr key={grant.userId}>
                        <td style={{ fontSize: 13 }}>{grant.email}</td>
                        <td>
                          <StatusIndicator label={grant.revokedAt ? "Revoked" : "Active"} tone={grant.revokedAt ? "neutral" : "pass"} />
                        </td>
                        <td style={{ textAlign: "right" }}>
                          {!grant.revokedAt && (
                            <button
                              type="button"
                              className="va-btn va-btn-danger va-btn-sm"
                              disabled={adminBusy}
                              aria-label={`Revoke reviewer eligibility for ${grant.email}`}
                              onClick={() => void handleRevokeReviewer(grant.userId)}
                            >
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <form className="va-stack-sm" style={{ paddingTop: 12, borderTop: "1px solid var(--va-border)" }} onSubmit={handleCreateInvite}>
              <label className="va-label" htmlFor="admin-invite-email">Create member invitation</label>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  id="admin-invite-email"
                  type="email"
                  className="va-input"
                  required
                  value={inviteEmail}
                  onChange={e => setInviteEmail(e.target.value)}
                  placeholder="member@organization.com"
                />
                <button type="submit" className="va-btn" disabled={adminBusy}>
                  Invite
                </button>
              </div>
            </form>

            {lastInvite && (
              <div className="va-callout" data-tone="pass">
                <div className="va-stack-sm" style={{ width: "100%" }}>
                  <div className="va-callout-title">Invitation generated for {lastInvite.email}</div>
                  <CopyTextButton
                    value={`${origin}/workspace?invite=${lastInvite.token}`}
                    displayValue={`${origin}/workspace?invite=${truncateHash(lastInvite.token, 12, 6)}`}
                    label="Copy link"
                  />
                </div>
              </div>
            )}
          </section>
        )}
      </div>}
    </div>
  );
}
