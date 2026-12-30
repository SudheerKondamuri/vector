import type { ReviewView } from "./types";

/* The people who take part in an agreement, and what they can contest. */

/** Whoever submitted first comes first. Another submission of somebody changes nothing about that. */
type Revised = Record<string, { id: string; createdAt: string }[]>;

export function byParticipant<Entry extends { id: string; at: string }>({ candidates, revisions }: { candidates: Entry[]; revisions: Revised }) {
  const started = (item: Entry) => Date.parse(revisions[item.id]?.[0]?.createdAt ?? item.at);
  return [...candidates].sort((x, y) => started(x) - started(y));
}

/** Participants stay unnamed while their work is judged, so they are numbered. */
export function participantName(review: { candidates: { id: string; at: string }[]; ownSubmission: string | null; revisions: Revised }, submissionId: string) {
  const entry = review.candidates.find(item => item.id === submissionId || review.revisions[item.id]?.some(earlier => earlier.id === submissionId));
  if (!entry) return `Submission ${submissionId.slice(0, 8)}`;
  if (entry.id === review.ownSubmission) return "Your submission";
  return `Participant ${byParticipant(review).indexOf(entry) + 1}`;
}

/** Something a participant can contest: their own result, or what a person decided in favour of the submission that is ahead. */
export interface Contestable { key: string; about: "own" | "leader"; text: string; criterion?: string; target?: { submissionId: string; criterion: string } }

/** What the viewer, a participant, can still contest with a chance to be right. The server decides by the same rules. */
export function contestable({ candidates, ownSubmission, criteria, current, selection, disputes, corrections, reviewed }: Pick<ReviewView, "candidates" | "ownSubmission" | "criteria" | "current" | "selection" | "disputes" | "corrections" | "reviewed">): Contestable[] {
  const own = candidates.find(item => item.id === ownSubmission);
  if (!own) return [];
  const human = (id: string) => criteria.find(item => item.id === id)?.method === "sponsor-review@1";
  const text = (id: string) => criteria.find(item => item.id === id)?.description || id;
  // Without reviewers only an automatic check can be repeated, and only once.
  const rejected = own.outcomes.filter(item => item.status !== "passed" && (reviewed || (!human(item.criterion) && !corrections.length)))
    .map(({ criterion, status }): Contestable => ({ key: `own/${criterion}`, about: "own", text: `${status === "failed" ? "Not met" : "No result"}: ${text(criterion)}`, criterion }));
  const leader = reviewed && current?.winner !== own.id ? current?.winner : null;
  const accepted = !leader ? [] : [
    // A winner that follows from the rules changes only with the results behind it.
    ...(selection.method === "sponsor-choice" ? [{ key: "choice", about: "leader" as const, text: "Chosen as the winner" }] : []),
    ...criteria.filter(item => human(item.id)).map(({ id }): Contestable => ({ key: `leader/${id}`, about: "leader", text: `Met: ${text(id)}`, target: { submissionId: leader, criterion: id } })),
  ];
  const done = new Set(disputes.map(item => item.kind === "rejection" ? `own/${item.criterion}` : item.kind === "selection" ? "choice" : `leader/${item.targetCriterion}`));
  return [...rejected, ...accepted].filter(item => !done.has(item.key));
}
