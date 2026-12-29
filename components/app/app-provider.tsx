"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { vectorApi, VectorApiError } from "@/lib/app-data/client";
import type { AccessTerms, NotificationItem, PilotUser, TokenDisplayConfig, WalletStatus } from "@/lib/app-data/types";
import { WalletWaiting } from "./wallet-waiting";

interface ToastEntry {
  id: number;
  message: string;
  tone: "default" | "fail";
}

interface VectorAppContextValue {
  user: PilotUser | null;
  /** What this deployment allows without an account; null until the server has said so. */
  access: AccessTerms | null;
  /** Set while a visitor signs in or creates an account from a page they were reading. */
  entering: "login" | "register" | null;
  enter: (mode: "login" | "register" | null) => void;
  authLoading: boolean;
  wallet: WalletStatus | null;
  walletAddress: string | null;
  walletError: string | null;
  notifications: NotificationItem[];
  unreadCount: number;
  observedChainId: number | null;
  tokenConfig: TokenDisplayConfig | null;
  reportChainId: (chainId: number | null | undefined) => void;
  reportTokenConfig: (token: TokenDisplayConfig | null | undefined) => void;
  refreshSession: () => Promise<PilotUser | null>;
  /** Set while the server cannot say who is signed in. */
  unreachable: { reason: string } | null;
  refreshNotifications: () => Promise<void>;
  refreshWallet: () => Promise<void>;
  markNotificationsRead: (ids: string[]) => Promise<void>;
  notify: (message: string, tone?: "default" | "fail") => void;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
}

const VectorAppContext = createContext<VectorAppContextValue | null>(null);

export function VectorAppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<PilotUser | null>(null);
  const [access, setAccess] = useState<AccessTerms | null>(null);
  const [entering, enter] = useState<"login" | "register" | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [unreachable, setUnreachable] = useState<{ reason: string } | null>(null);
  const [wallet, setWallet] = useState<WalletStatus | null>(null);
  const walletAddress = wallet?.address ?? null;
  const [walletError, setWalletError] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [observedChainId, setObservedChainId] = useState<number | null>(null);
  const [tokenConfig, setTokenConfig] = useState<TokenDisplayConfig | null>(null);
  const [toasts, setToasts] = useState<ToastEntry[]>([]);

  const notify = useCallback((message: string, tone: "default" | "fail" = "default") => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts(prev => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts(prev => prev.filter(item => item.id !== id));
    }, 4200);
  }, []);

  const reportChainId = useCallback((chainId: number | null | undefined) => {
    if (chainId && Number.isFinite(chainId)) {
      setObservedChainId(chainId);
    }
  }, []);

  const reportTokenConfig = useCallback((token: TokenDisplayConfig | null | undefined) => {
    if (token && token.symbol) {
      setTokenConfig(token);
    }
  }, []);

  const refreshWallet = useCallback(async () => {
    try {
      setWallet(await vectorApi.getWallet());
      setWalletError(null);
    } catch (err) {
      setWallet(null);
      setWalletError(err instanceof Error ? err.message : "Unable to load wallet status.");
    }
  }, []);

  const refreshNotifications = useCallback(async () => {
    try {
      const res = await vectorApi.listNotifications(false);
      setNotifications(res.notifications);
    } catch {
      // Competitive storage may be offline; notifications remain empty until available.
    }
  }, []);

  const refreshSession = useCallback(async (): Promise<PilotUser | null> => {
    try {
      const res = await vectorApi.getSession();
      setUnreachable(null);
      setUser(res.user);
      setAccess(res.access);
      if (res.user) enter(null);
      if (res.user && res.user.emailVerified !== false) {
        void Promise.allSettled([refreshWallet(), refreshNotifications()]);
      } else {
        setWallet(null);
        setNotifications([]);
      }
      return res.user;
    } catch (err) {
      const signedOut = err instanceof VectorApiError && err.status === 401;
      if (signedOut) setUser(null);
      setUnreachable(signedOut ? null : { reason: err instanceof Error ? err.message : "The server did not answer." });
      return null;
    } finally {
      setAuthLoading(false);
    }
  }, [refreshNotifications, refreshWallet]);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  // The page comes back by itself when the server does.
  useEffect(() => {
    if (!unreachable || user) return;
    const again = window.setTimeout(() => void refreshSession(), 10_000);
    return () => window.clearTimeout(again);
  }, [refreshSession, unreachable, user]);

  const markNotificationsRead = useCallback(async (ids: string[]) => {
    if (!ids.length) return;
    await vectorApi.markNotificationsRead(ids);
    const now = new Date().toISOString();
    setNotifications(prev => prev.map(item => (ids.includes(item.id) ? { ...item, readAt: item.readAt ?? now } : item)));
  }, []);

  const logout = useCallback(async () => {
    await vectorApi.logout();
    setUser(null);
    setWallet(null);
    setNotifications([]);
    notify("Signed out.");
  }, [notify]);

  const logoutAll = useCallback(async () => {
    await vectorApi.logoutAll();
    setUser(null);
    setWallet(null);
    setNotifications([]);
    notify("Signed out of all active sessions.");
  }, [notify]);

  const unreadCount = useMemo(() => notifications.filter(item => !item.readAt).length, [notifications]);

  const value = useMemo<VectorAppContextValue>(
    () => ({
      user,
      access,
      entering,
      enter,
      authLoading,
      wallet,
      walletAddress,
      walletError,
      notifications,
      unreadCount,
      observedChainId,
      tokenConfig,
      reportChainId,
      reportTokenConfig,
      refreshSession,
      unreachable,
      refreshNotifications,
      refreshWallet,
      markNotificationsRead,
      notify,
      logout,
      logoutAll,
    }),
    [
      user,
      access,
      entering,
      authLoading,
      wallet,
      walletAddress,
      walletError,
      notifications,
      unreadCount,
      observedChainId,
      tokenConfig,
      reportChainId,
      reportTokenConfig,
      refreshSession,
      unreachable,
      refreshNotifications,
      refreshWallet,
      markNotificationsRead,
      notify,
      logout,
      logoutAll,
    ],
  );

  return (
    <VectorAppContext.Provider value={value}>
      {children}
      {/* Always there: screen readers announce what changes in a region, not a region that arrives with its text. */}
      <div className="va-toasts" aria-live="polite">
        <WalletWaiting />
        {toasts.map(toast => (
          <div key={toast.id} className="va-toast" data-tone={toast.tone}>
            <span>{toast.message}</span>
          </div>
        ))}
      </div>
    </VectorAppContext.Provider>
  );
}

export function useVectorApp(): VectorAppContextValue {
  const ctx = useContext(VectorAppContext);
  if (!ctx) throw new Error("useVectorApp must be used inside VectorAppProvider");
  return ctx;
}
