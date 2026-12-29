import { useMemo, useSyncExternalStore } from "react";
import type { DiscoveryTask, InboxItem, Material, OriginalResult, ParticipationEntry, ReviewView, RewardDisplay, SettlementView } from "@/lib/app-data/types";
import { readable, type Readable } from "@/lib/app-data/reader";
import type { Writing } from "../lib/writing";

/** What the prototype shows was recorded from a real local run (see record.mjs). Whatever you do here changes this page only. */
export type Terms = DiscoveryTask;
export interface TaskRow { id: string; title: string; state: string; submissions: number; proposals: number; createdAt: string; lifecycle: { phase: string; label: string; nextDeadline: string | null; schedule: { stage: string; endsAt: string }[]; reward: RewardDisplay | null } }
export interface Proposal { id: string; message: string; state: string; createdAt: string; participant: string; record: { won: number; lapsed: number; submitted: number } }
export interface Receipt {
  attempt: number; status: string; results: (OriginalResult & { artifactHash?: string; metric?: number; details?: { failed?: number; passed?: number; tests?: number } })[];
  limitations: string[]; replay: string; evidenceHash: string; bundleHash: string; manifestHash: string; dependencyPolicy: string;
  evaluator: { id: string; version: string; digest: string }; environment: { boundary: string; isolation?: string; runtime: string }; hidden: string[];
}
export interface Submission {
  submission: { id: string; taskId: string; revision: number; bundleHash: string; createdAt: string };
  artifacts: { name: string; format: string; sha256: string; sizeBytes: number }[];
  revisions: { id: string; revision: number; createdAt: string }[]; supersededBy: string | null;
  verification: { status: string; attempt: number };
  assessments: { criterion: string; outcome: string; reason: string; createdAt: string }[];
  receipts: Receipt[]; changes?: { path: string; change: string }[];
}
export interface Person {
  inbox: InboxItem[];
  participation: { record: { won: number; lapsed: number; submitted: number }; reservations: ParticipationEntry[]; proposals: { taskId: string; title: string; createdAt: string; state: string; lifecycle: TaskRow["lifecycle"] }[] };
  appointments: { id: string; title: string; accepted: boolean; declined: boolean; role: string; lifecycle: TaskRow["lifecycle"] }[];
  notifications: { id: string; taskId: string; taskTitle: string; kind: string; createdAt: string; readAt: string | null; message: string }[];
  open: Terms[]; tasks: TaskRow[];
  terms: Record<string, Terms>; reviews: Record<string, ReviewView>; settlements: Record<string, SettlementView>;
  submissions: Record<string, Submission>; proposals: Record<string, Proposal[]>; materials: Record<string, Material[]>;
  account: { wallet: { address: string | null; agreements: number; network: { chainId: number; name: string; funds: string | null }; token: { address: string; symbol: string; decimals: number } | null } | null; keys: { id: string; name: string; scopes: string[]; createdAt: string; expiresAt: string | null }[] };
}
type Role = "sponsor" | "participant" | "reviewer";
interface Recording { recordedAt: string; people: Record<Role, Person>; files: Record<string, string>; /** The exact text of every agreement, as its fingerprint covers it. */ agreements: Record<string, { text: string; digest: string }> }

let recording: Recording;
/** Time stands still at the moment of the recording, so that every date and deadline keeps its meaning. */
export let now = 0;
export async function load() {
  const response = await fetch("/recorded/data.json");
  if (!response.ok) throw new Error("The recorded data is missing.");
  recording = await response.json() as Recording;
  now = Date.parse(recording.recordedAt);
}
export const sealed = (id: string) => recording.agreements[id] as { text: string; digest: string } | undefined;
export const file = (key: string): string | undefined => recording.files[key];
const read = new Map<string, Readable>();
/** A delivered text as the application's own safe reader sees it. */
export function document(key: string): Readable | null {
  const source = recording.files[key];
  if (source === undefined) return null;
  if (!read.has(key)) read.set(key, readable(/\.md$/.test(key) ? "document" : /\.csv$/.test(key) ? "table" : "json", source));
  return read.get(key)!;
}

export type Who = Role | "new";
export type View = "ready" | "many" | "loading" | "empty" | "offline";
export interface State {
  who: Who; view: View; signedIn: boolean; read: boolean;
  judged: Record<string, { outcome: "passed" | "failed"; reason: string }>;
  chosen: Record<string, { id: string; reason: string }>;
  picked: Record<string, string>;
  ruled: Record<string, { outcome: "upheld" | "dismissed"; reason: string }>;
  accepted: Record<string, boolean>;
  places: string[];
  /** Offers that were written, and work that was handed in, on this page. */
  offers: Record<string, string>; sent: Record<string, Sent[]>;
  intent: "give" | "agent" | "self" | "review" | null; wallet: string | null; key: string | null; brief: string | null;
  /** Agreements that are being written on this page. */
  papers: Record<string, Writing>;
}
/** What somebody handed in for one deliverable. This page keeps its name and size, and nothing of what is in it. */
export interface Sent { name: string; bytes: number; files: number }
const FIRST: State = { who: "sponsor", view: "ready", signedIn: false, read: false, judged: {}, chosen: {}, picked: {}, ruled: {}, accepted: {}, places: [], offers: {}, sent: {}, intent: null, wallet: null, key: null, brief: null, papers: {} };
const KEY = "vector-prototype@1", listeners = new Set<() => void>();
let state: State = (() => { try { return { ...FIRST, ...JSON.parse(window.sessionStorage.getItem(KEY) ?? "{}") }; } catch { return FIRST; } })();
export const current = () => state;
export function set(change: Partial<State> | ((from: State) => Partial<State>)) {
  state = { ...state, ...(typeof change === "function" ? change(state) : change) };
  try { window.sessionStorage.setItem(KEY, JSON.stringify(state)); } catch { /* A private window may refuse. The page works without it. */ }
  listeners.forEach(each => each());
}
export const restart = () => set({ ...FIRST, signedIn: state.signedIn, who: state.who });
export const useStore = () => useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, current);

const NOBODY: Person = { inbox: [], participation: { record: { won: 0, lapsed: 0, submitted: 0 }, reservations: [], proposals: [] }, appointments: [], notifications: [], open: [], tasks: [], terms: {}, reviews: {}, settlements: {}, submissions: {}, proposals: {}, materials: {}, account: { wallet: null, keys: [] } };

/** The recording as one person sees it, with what has been decided on this page. */
export function personOf({ who, judged, chosen, picked, ruled, accepted, places }: State): Person {
  const base = who === "new" ? { ...NOBODY, open: recording.people.participant.open, terms: Object.fromEntries(recording.people.participant.open.map(item => [item.id, recording.people.participant.terms[item.id] ?? item])), materials: recording.people.participant.materials } : recording.people[who];
  const reviews = Object.fromEntries(Object.entries(base.reviews).map(([id, review]) => {
    const disputes = review.disputes.map(item => ruled[item.id] ? { ...item, outcome: ruled[item.id].outcome, ruling: ruled[item.id].reason } : item);
    const candidates = review.candidates.map(candidate => {
      const outcomes = candidate.outcomes.map(item => {
        if (disputes.some(each => ruled[each.id]?.outcome === "upheld" && each.submissionId === candidate.id && each.criterion === item.criterion)) return { ...item, status: "passed" as const };
        const own = judged[`${candidate.id}/${item.criterion}`]; return own ? { ...item, status: own.outcome, source: "sponsor" as const } : item;
      });
      const eligibility = outcomes.some(item => item.status === "failed") ? "ineligible" as const : outcomes.every(item => item.status === "passed") ? "eligible" as const : "pending" as const;
      return { ...candidate, outcomes, eligibility };
    });
    const choice = chosen[id];
    return [id, { ...review, candidates, disputes, ...(choice ? { nomination: { id: choice.id, reason: choice.reason, superseded: false, supersededBy: null }, current: { ...review.current!, winner: choice.id } } : {}) } as ReviewView];
  }));
  const done = ({ taskId, action }: InboxItem) => {
    if (action === "choose-participant") return Boolean(picked[taskId]);
    if (action === "accept-appointment") return taskId in accepted;
    if (action === "rule") return reviews[taskId]?.disputes.every(item => item.outcome);
    if (action === "choose-winner") return Boolean(chosen[taskId]);
    if (action === "judge") return Boolean(chosen[taskId]) || !reviews[taskId]?.candidates.some(item => item.eligibility === "pending");
    return false;
  };
  // Whoever holds a place may read the files of the agreement, also the ones that only participants get.
  const materials = { ...base.materials, ...Object.fromEntries(places.map(id => [id, recording.people.sponsor.materials[id] ?? []])) };
  return { ...base, reviews, materials, inbox: base.inbox.filter(item => !done(item)) };
}
export function usePerson() {
  const store = useStore();
  const { who, judged, chosen, picked, ruled, accepted, places } = store;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- these are all the parts of the state that it reads
  return useMemo(() => personOf(store), [who, judged, chosen, picked, ruled, accepted, places]);
}
