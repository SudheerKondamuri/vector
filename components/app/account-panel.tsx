"use client";

import React, { useCallback, useEffect, useState } from "react";
import { isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import { formatRelativeTime, truncateHash } from "@/lib/app-data/selectors";
import type { MarketplaceProfile, ReviewerAppointment, ReviewerGrantRecord } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { CopyTextButton, HashDigest, ServiceConnectionNotice, StatusIndicator } from "./status-primitives";

export function AccountPanel({ initialAppointmentId }: { initialAppointmentId?: string | null }) {
  const { user, walletAddress, walletError, refreshWallet, notify, logout, logoutAll } = useVectorApp();

  // Profile state (served by /api/pilot/profile)
  const [profile, setProfile] = useState<MarketplaceProfile | null>(null);
  const [handle, setHandle] = useState("");
  const [bio, setBio] = useState("");
  const [capabilitiesInput, setCapabilitiesInput] = useState("");
  const [availability, setAvailability] = useState<MarketplaceProfile["availability"]>("available");
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  // Wallet linking state
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletActionError, setWalletActionError] = useState<string | null>(null);

  // Reviewer appointments state (/api/marketplace/v2/appointments)
  const [appointments, setAppointments] = useState<ReviewerAppointment[]>([]);
  const [appointmentsLoading, setAppointmentsLoading] = useState(true);
  const [appointmentsError, setAppointmentsError] = useState<{ message: string; unavailable: boolean } | null>(null);
  const [inspectingId, setInspectingId] = useState<string | null>(initialAppointmentId ?? null);
  const [manifestData, setManifestData] = useState<{ manifest: Record<string, unknown>; manifestHash: string } | null>(null);
  const [acceptBusy, setAcceptBusy] = useState(false);

  // Admin reviewer grants & invitations (/api/pilot/admin/reviewers & /api/pilot/auth/invitations)
  const [grants, setGrants] = useState<ReviewerGrantRecord[]>([]);
  const [grantEmail, setGrantEmail] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [lastInvite, setLastInvite] = useState<{ email: string; token: string; expiresAt: string } | null>(null);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);

  const loadProfile = useCallback(async () => {
    setProfileLoading(true);
    setProfileError(null);
    try {
      const res = await vectorApi.getProfile();
      setProfile(res.profile);
      setHandle(res.profile.handle);
      setBio(res.profile.bio);
      setCapabilitiesInput(res.profile.capabilities.join(", "));
      setAvailability(res.profile.availability);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Unable to load profile.");
    } finally {
      setProfileLoading(false);
    }
  }, []);

  const loadAppointments = useCallback(async () => {
    setAppointmentsLoading(true);
    setAppointmentsError(null);
    try {
      const res = await vectorApi.listAppointments();
      setAppointments(res.appointments);
    } catch (err) {
      setAppointmentsError({
        message: err instanceof Error ? err.message : "Unable to load reviewer appointments.",
        unavailable: isServiceUnavailableError(err),
      });
    } finally {
      setAppointmentsLoading(false);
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
    void loadProfile();
    void loadAppointments();
    void loadGrants();
  }, [loadProfile, loadAppointments, loadGrants]);

  const handleSaveProfile = async (event: React.FormEvent) => {
    event.preventDefault();
    setProfileSaving(true);
    setProfileError(null);
    try {
      const capabilities = capabilitiesInput
        .split(",")
        .map(item => item.trim())
        .filter(Boolean);
      const res = await vectorApi.saveProfile({
        handle,
        bio,
        capabilities,
        availability,
        adapterVersions: profile?.adapterVersions ?? {},
      });
      setProfile(res.profile);
      notify("Profile saved.");
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : "Unable to save profile.");
    } finally {
      setProfileSaving(false);
    }
  };

  const handleLinkWallet = async () => {
    setWalletBusy(true);
    setWalletActionError(null);
    try {
      const res = await vectorApi.linkWallet();
      await refreshWallet();
      notify(`Linked wallet ${truncateHash(res.address, 8, 6)}.`);
    } catch (err) {
      setWalletActionError(err instanceof Error ? err.message : "Wallet verification failed.");
    } finally {
      setWalletBusy(false);
    }
  };

  const handleInspectAppointment = useCallback(async (taskId: string) => {
    setInspectingId(taskId);
    setManifestData(null);
    try {
      const res = await vectorApi.getAppointmentManifest(taskId);
      setManifestData(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Unable to load agreement manifest.", "fail");
    }
  }, [notify]);

  useEffect(() => {
    if (initialAppointmentId && appointments.some(a => a.id === initialAppointmentId)) {
      void handleInspectAppointment(initialAppointmentId);
    }
  }, [initialAppointmentId, appointments, handleInspectAppointment]);

  const handleAcceptAppointment = async (taskId: string, manifestHash: string) => {
    setAcceptBusy(true);
    try {
      await vectorApi.acceptAppointment(taskId, manifestHash);
      notify("Reviewer appointment accepted.");
      setManifestData(null);
      setInspectingId(null);
      await loadAppointments();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Unable to accept appointment.", "fail");
    } finally {
      setAcceptBusy(false);
    }
  };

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

  return (
    <div className="va-split-wide">
      {/* Left column: Profile + Wallet + Sessions */}
      <div className="va-stack">
        <section className="va-pane va-pane-pad">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
            <h2 className="va-section-title">Account profile</h2>
            {user && <span className="va-hint">{user.email}</span>}
          </div>

          {profileError && (
            <div className="va-callout" data-tone="fail" style={{ marginBottom: 14 }}>
              <div>{profileError}</div>
            </div>
          )}

          {profileLoading ? (
            <div className="va-hint">Loading profile…</div>
          ) : (
            <form className="va-stack" onSubmit={handleSaveProfile}>
              <div className="va-grid-2">
                <div className="va-field">
                  <label className="va-label" htmlFor="prof-handle">Public handle</label>
                  <input
                    id="prof-handle"
                    className="va-input"
                    value={handle}
                    onChange={e => setHandle(e.target.value)}
                    placeholder="your-handle"
                    required
                  />
                </div>
                <div className="va-field">
                  <label className="va-label" htmlFor="prof-availability">Availability</label>
                  <select
                    id="prof-availability"
                    className="va-select"
                    value={availability}
                    onChange={e => setAvailability(e.target.value as MarketplaceProfile["availability"])}
                  >
                    <option value="available">Available</option>
                    <option value="paused">Paused</option>
                    <option value="hidden">Hidden</option>
                  </select>
                </div>
              </div>

              <div className="va-field">
                <label className="va-label" htmlFor="prof-bio">Bio</label>
                <textarea
                  id="prof-bio"
                  className="va-textarea"
                  rows={3}
                  value={bio}
                  onChange={e => setBio(e.target.value)}
                  placeholder="Describe your team, domain focus, or verification expertise."
                />
              </div>

              <div className="va-field">
                <label className="va-label" htmlFor="prof-caps">Capabilities (comma-separated)</label>
                <input
                  id="prof-caps"
                  className="va-input"
                  value={capabilitiesInput}
                  onChange={e => setCapabilitiesInput(e.target.value)}
                  placeholder="rust, security-audit, python, formal-verification"
                />
              </div>

              {profile && (
                <div className="va-kv-list">
                  <div>
                    <div className="va-kv-label">Completed</div>
                    <div className="va-kv-val va-num">{profile.completedCount}</div>
                  </div>
                  <div>
                    <div className="va-kv-label">Accepted</div>
                    <div className="va-kv-val va-num">{profile.acceptedCount}</div>
                  </div>
                  <div>
                    <div className="va-kv-label">Challenged</div>
                    <div className="va-kv-val va-num">{profile.challengedCount}</div>
                  </div>
                </div>
              )}

              <div>
                <button type="submit" className="va-btn va-btn-primary" disabled={profileSaving}>
                  {profileSaving ? "Saving…" : "Save profile"}
                </button>
              </div>
            </form>
          )}
        </section>

        <section className="va-pane va-pane-pad va-stack">
          <div>
            <h2 className="va-section-title">Settlement wallet</h2>
            <p className="va-hint" style={{ marginTop: 4 }}>
              One EVM wallet is permanently bound to your account for escrow funding, competition payouts, and EIP-712 reviewer signatures.
            </p>
          </div>

          {walletAddress ? (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 12px", background: "var(--va-surface)", borderRadius: 6 }}>
              <StatusIndicator label="Verified wallet" tone="pass" />
              <CopyTextButton value={walletAddress} displayValue={walletAddress} />
            </div>
          ) : (
            <div className="va-stack-sm">
              {(walletActionError || walletError) && (
                <div className="va-callout" data-tone="warn">
                  <div>{walletActionError || walletError}</div>
                </div>
              )}
              <div className="va-actions-row">
                <button type="button" className="va-btn va-btn-primary" onClick={() => void handleLinkWallet()} disabled={walletBusy}>
                  {walletBusy ? "Waiting for wallet signature…" : "Connect & sign wallet ownership"}
                </button>
              </div>
            </div>
          )}
        </section>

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

      {/* Right column: Reviewer appointments & optional Admin grants */}
      <div className="va-stack">
        <section className="va-pane va-pane-pad va-stack">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h2 className="va-section-title">Reviewer appointments</h2>
            <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={() => void loadAppointments()} disabled={appointmentsLoading}>
              Refresh
            </button>
          </div>

          {appointmentsError ? (
            <ServiceConnectionNotice
              title={appointmentsError.unavailable ? "Appointments unavailable" : "Unable to load appointments"}
              message={appointmentsError.message}
              onRetry={() => void loadAppointments()}
              busy={appointmentsLoading}
            />
          ) : appointmentsLoading ? (
            <div className="va-hint">Loading appointments…</div>
          ) : appointments.length === 0 ? (
            <div className="va-hint">No independent reviewer appointments assigned to this account.</div>
          ) : (
            <div className="va-stack-sm">
              {appointments.map(appt => (
                <div key={appt.id} style={{ padding: 14, border: "1px solid var(--va-border)", borderRadius: 6 }} className="va-stack-sm">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
                    <div>
                      <div style={{ fontWeight: 600 }}>{appt.title}</div>
                      <div className="va-row-meta">
                        <span>{appt.role} reviewer</span>
                        <span>{appt.lifecycle.label}</span>
                        {appt.lifecycle.nextDeadline && <span className="va-num">{formatRelativeTime(appt.lifecycle.nextDeadline)}</span>}
                      </div>
                    </div>
                    <StatusIndicator label={appt.accepted ? "Accepted" : "Pending acceptance"} tone={appt.accepted ? "pass" : "warn"} />
                  </div>

                  <div className="va-hint">
                    Manifest: <HashDigest hash={appt.manifestHash} leading={10} trailing={6} />
                  </div>

                  {!appt.accepted && (
                    <div className="va-actions-row">
                      <button
                        type="button"
                        className="va-btn va-btn-sm"
                        onClick={() => void handleInspectAppointment(appt.id)}
                      >
                        Inspect committed manifest
                      </button>
                    </div>
                  )}

                  {inspectingId === appt.id && manifestData && (
                    <div className="va-stack-sm" style={{ marginTop: 6, paddingTop: 10, borderTop: "1px solid var(--va-border)" }}>
                      <pre className="va-code-block" style={{ maxHeight: 240 }}>
                        {JSON.stringify(manifestData.manifest, null, 2)}
                      </pre>
                      <div className="va-actions-row">
                        <button
                          type="button"
                          className="va-btn va-btn-primary va-btn-sm"
                          disabled={acceptBusy}
                          onClick={() => void handleAcceptAppointment(appt.id, manifestData.manifestHash)}
                        >
                          {acceptBusy ? "Accepting…" : "Accept appointment against this manifest"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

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
      </div>
    </div>
  );
}
