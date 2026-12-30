"use client";

import { vectorApi } from "@/lib/app-data/client";
import { known, read, stale, useLive } from "@/lib/app-data/live";
import { workApi } from "@/lib/app-data/work";
import { LISTS } from "./lists";

/** What is known about one agreement. Every part of a page takes it from here, so it is asked for once and says the same everywhere. */
type Often = { every?: number; fresh?: number };
/** How it is judged and where its reward is: for everybody who has a part in it. */
export const useReview = (id: string | null, often?: Often) => useLive(id && `review:${id}`, () => vectorApi.getReviewHistory(id!), often);
/** Its terms, and what the viewer may do as somebody who takes part. */
export const useTerms = (id: string | null, often?: Often) => useLive(id && `terms:${id}`, () => vectorApi.getDiscoveryTask(id!), often);
/** Somebody may open this agreement next. */
export function foresee(id: string) { if (!known(`terms:${id}`)) void read(`terms:${id}`, () => vectorApi.getDiscoveryTask(id)); }
/** What its author sees, also while it is a draft. */
export const useOwn = (id: string | null, often?: Often) => useLive(id && `own:${id}`, () => vectorApi.getSponsoredTask(id!).then(answer => answer.task), often);
export const useOffers = (id: string | null, often?: Often) => useLive(id && `offers:${id}`, () => vectorApi.listProposals(id!), often);
export const useSeat = (id: string | null, often?: Often) => useLive(id && `seat:${id}`, () => vectorApi.getAppointment(id!), often);
export const useDelivery = (submissionId: string | null, often?: Often) => useLive(submissionId && `delivery:${submissionId}`, () => vectorApi.getSubmissionDetail(submissionId!), often);
/** Which files of a project somebody changed. What was delivered never changes. */
export const useChanges = (submissionId: string | null, name: string) => useLive(submissionId && `changes:${submissionId}/${name}`, () => workApi.changes(submissionId!, name), { fresh: Infinity });

/** Something was done in an agreement: whatever shows it asks again. */
export const changed = (id: string) => stale(LISTS, ...["review", "terms", "own", "offers", "seat", "funding"].map(kind => `${kind}:${id}`), "delivery:");
