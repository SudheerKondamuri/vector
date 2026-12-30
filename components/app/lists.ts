"use client";

import { useMemo } from "react";
import { rowsOf, type Lists } from "@/lib/app-data/board";
import { vectorApi } from "@/lib/app-data/client";
import { useLive, useNow } from "@/lib/app-data/live";

export const LISTS = "lists";
export async function loadLists(): Promise<Lists> {
  const [{ tasks, attestor, reviewers, settlementReady, token }, { reservations, proposals, record }, { appointments }, inbox] = await Promise.all([vectorApi.listSponsoredTasks(), vectorApi.listParticipation(), vectorApi.listAppointments(), vectorApi.listInbox(true)]);
  return { tasks, reservations, proposals, appointments, inbox, record, terms: { attestor, reviewers, settlementReady, token } };
}

/** All agreements of the signed-in account. `every`: how often to look again, for the page that shows them. */
export function useLists({ every = 0, fresh = 60_000, wanted = true }: { every?: number; fresh?: number; wanted?: boolean } = {}) {
  const live = useLive(wanted ? LISTS : null, loadLists, { every, fresh }), now = useNow(), { data } = live;
  const rows = useMemo(() => data ? rowsOf(data, now) : null, [data, now]);
  return { ...live, rows, now };
}
