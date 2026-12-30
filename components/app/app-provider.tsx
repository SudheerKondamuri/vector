"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { keepAll } from "@/lib/app-data/keeper";
import { vectorApi, VectorApiError } from "@/lib/app-data/client";
import { forget, onRefused } from "@/lib/app-data/live";
import type { AccessTerms, PilotUser, WalletStatus } from "@/lib/app-data/types";

/** A short message that goes again by itself. */
interface Message {
  id: number;
  message: string;
  tone: "default" | "fail";
}

interface VectorAppContextValue {
  user: PilotUser | null;
  /** What this deployment allows without an account; null until the server has said so. */
  access: AccessTerms | null;
  /** Whether this person just signed out themselves. */
  left: boolean;
  authLoading: boolean;
  wallet: WalletStatus | null;
  walletError: string | null;
  observedChainId: number | null;
  reportChainId: (chainId: number | null | undefined) => void;
  refreshSession: () => Promise<PilotUser | null>;
  /** Set while the server cannot say who is signed in. */
  unreachable: { reason: string } | null;
  refreshWallet: () => Promise<void>;
  messages: Message[];
  notify: (message: string, tone?: "default" | "fail") => void;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
}

const VectorAppContext = createContext<VectorAppContextValue | null>(null);

export function VectorAppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<PilotUser | null>(null);
  const [access, setAccess] = useState<AccessTerms | null>(null);
  const [left, setLeft] = useState(false);
  const [authLoading, setAuthLoading] = useState(true);
  const [unreachable, setUnreachable] = useState<{ reason: string } | null>(null);
  const [wallet, setWallet] = useState<WalletStatus | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [observedChainId, setObservedChainId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);

  const notify = useCallback((message: string, tone: "default" | "fail" = "default") => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setMessages(prev => [...prev.slice(-3), { id, message, tone }]);
    // Long enough to be read: some say what went wrong, and what to do now.
    window.setTimeout(() => {
      setMessages(prev => prev.filter(item => item.id !== id));
    }, Math.max(4200, message.length * 65));
  }, []);

  const reportChainId = useCallback((chainId: number | null | undefined) => {
    if (chainId && Number.isFinite(chainId)) {
      setObservedChainId(chainId);
    }
  }, []);

  // A slow request can finish after a new sign-in or a wallet change.
  const sessionTurn = useRef(0), walletTurn = useRef(0);
  const refreshWallet = useCallback(async () => {
    const turn = ++walletTurn.current;
    try {
      const current = await vectorApi.getWallet();
      if (turn !== walletTurn.current) return;
      setWallet(current);
      setWalletError(null);
    } catch (err) {
      if (turn !== walletTurn.current) return;
      setWallet(null);
      setWalletError(err instanceof Error ? err.message : "Unable to load wallet status.");
    }
  }, []);

  // Nothing that was read for one account may be there for the next one.
  const account = useRef<string | null>(null);
  const become = useCallback((next: PilotUser | null) => {
    if (account.current !== (next?.id ?? null)) {
      walletTurn.current++;
      setWallet(null);
      setWalletError(null);
      setMessages([]);
      forget();
    }
    account.current = next?.id ?? null;
    setUser(next);
  }, []);

  const refreshSession = useCallback(async (): Promise<PilotUser | null> => {
    const turn = ++sessionTurn.current;
    try {
      const res = await vectorApi.getSession();
      if (turn !== sessionTurn.current) return null;
      setUnreachable(null);
      become(res.user);
      setAccess(res.access);
      if (res.user) setLeft(false);
      if (res.user && res.user.emailVerified !== false) {
        void refreshWallet();
      } else {
        setWallet(null);
      }
      return res.user;
    } catch (err) {
      if (turn !== sessionTurn.current) return null;
      const signedOut = err instanceof VectorApiError && err.status === 401;
      if (signedOut) become(null);
      setUnreachable(signedOut ? null : { reason: err instanceof Error ? err.message : "The server did not answer." });
      return null;
    } finally {
      if (turn === sessionTurn.current) setAuthLoading(false);
    }
  }, [become, refreshWallet]);

  useEffect(() => {
    void refreshSession();
    return onRefused(() => void refreshSession());
  }, [refreshSession]);

  // The page comes back by itself when the server does.
  useEffect(() => {
    if (!unreachable || user) return;
    const again = window.setTimeout(() => void refreshSession(), 10_000);
    return () => window.clearTimeout(again);
  }, [refreshSession, unreachable, user]);

  const logout = useCallback(async () => {
    // What somebody has just written is stored first, because it goes away with the account.
    await keepAll();
    await vectorApi.logout();
    sessionTurn.current++;
    setLeft(true);
    become(null);
    notify("Signed out.");
  }, [become, notify]);

  const logoutAll = useCallback(async () => {
    await keepAll();
    await vectorApi.logoutAll();
    sessionTurn.current++;
    setLeft(true);
    become(null);
    notify("Signed out of all active sessions.");
  }, [become, notify]);

  const value = useMemo<VectorAppContextValue>(
    () => ({
      user,
      access,
      left,
      authLoading,
      wallet,
      walletError,
      observedChainId,
      reportChainId,
      refreshSession,
      unreachable,
      refreshWallet,
      messages,
      notify,
      logout,
      logoutAll,
    }),
    [
      user,
      access,
      left,
      authLoading,
      wallet,
      walletError,
      observedChainId,
      reportChainId,
      refreshSession,
      unreachable,
      refreshWallet,
      messages,
      notify,
      logout,
      logoutAll,
    ],
  );

  return (
    <VectorAppContext.Provider value={value}>
      {children}
    </VectorAppContext.Provider>
  );
}

export function useVectorApp(): VectorAppContextValue {
  const ctx = useContext(VectorAppContext);
  if (!ctx) throw new Error("useVectorApp must be used inside VectorAppProvider");
  return ctx;
}
