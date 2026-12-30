"use client";

import { useSyncExternalStore } from "react";
import { noWalletView, walletView, watchWallet } from "@/lib/app-data/browser-wallet";

export const useWalletView = () => useSyncExternalStore(watchWallet, walletView, noWalletView);
