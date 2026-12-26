import React from "react";
import { formatChainLabel } from "@/lib/app-data/client";
import { formatShortTimestamp } from "@/lib/app-data/selectors";
import type { DiscoveryTask, SponsorRecord } from "@/lib/app-data/types";
import type { ReviewStage } from "@/lib/competitive/lifecycle";

/** Stages of agreements made before policy set @4, whose payment always waits for a reviewer. */
const STAGES: Record<string, string> = {
  submission: "Submissions close", "sponsor-review": "Sponsor's review ends", challenge: "Challenges close", primary: "Primary reviewer's time ends", backup: "Backup reviewer's time ends",
  "recovery-primary": "Extra time for the primary reviewer ends", "recovery-backup": "Extra time for the backup reviewer ends", unresolved: "Reviewer time ends",
};

const HELD: Record<DiscoveryTask["status"], string> = { unfunded: "will be held", funded: "is held", settled: "was held" };

export const oneAtATime = (policies: DiscoveryTask["policies"]) => (policies?.participation.mode ?? "open") !== "open";

function winnerRule({ selection, policies }: DiscoveryTask) {
  if (oneAtATime(policies)) return "One participant works on this task at a time. The first submission that meets every requirement receives the whole reward.";
  if (selection.method === "first-valid") return "The first submission that meets every requirement wins the whole reward.";
  if (selection.method === "best-measured") return `Among submissions that meet every requirement, the one with the ${selection.direction === "max" ? "highest" : "lowest"} ${selection.metric ?? "measurement"} wins the whole reward.`;
  return "The sponsor chooses one winner among the submissions that meet every requirement. The winner receives the whole reward.";
}

/** The dates of the agreement in their order, with what happens at each. */
function timeline({ policies, schedule, selection, mode }: DiscoveryTask) {
  const { settlement: { attestor, reviewed, silenceAccepts, release, proposalHours = 48 }, fallback } = policies!;
  const at = (stage: ReviewStage) => schedule.find(item => item.stage === stage)!.endsAt;
  const paid = new Date(Date.parse(at("challenge")) + proposalHours * 3_600_000).toISOString();
  const rows: { at: string | null; what: string; more?: string }[] = [{ at: at("submission"), what: "Submissions close." }];
  if (selection.method === "sponsor-choice") rows.push({ at: at("sponsor-review"), what: "The sponsor has chosen the winner.", more: "If they do not, a reviewer chooses." });
  else if (mode !== "automatic") rows.push({ at: at("sponsor-review"), what: "The sponsor has judged the work.",
    more: silenceAccepts ? `What they leave undecided counts as accepted${mode === "hybrid" ? ", if every automatic check passed" : ""}.` : "What they leave undecided goes to the reviewers." });
  rows.push({ at: at("challenge"), what: "Last moment to contest a result.", more: reviewed ? "A reviewer rules on it." : "The check then runs once more, and that result stands." });
  rows.push(attestor ? { at: paid, what: "The winner is paid.", more: `The outcome is announced on chain first, and waits there for ${proposalHours} hours.${reviewed ? " A reviewer can settle it sooner." : ""}${release ? " The sponsor can pay accepted work earlier." : ""}` }
    : { at: null, what: "The winner is paid as soon as a reviewer signs the outcome." });
  rows.push({ at: fallback.availableAt, what: "If nothing was settled by then, the reward can go back to the sponsor." });
  return rows;
}

/** What participants can know about the sponsor from this platform's own records. It is not a rating. */
export function sponsorText({ funded, paid, returned, unsettled }: SponsorRecord) {
  if (!funded) return "This is the first task that this sponsor has funded here.";
  const open = funded - paid - returned - unsettled;
  const parts = [[paid, "paid a winner"], [returned, "returned the reward because no submission qualified"], [unsettled, "returned it because nobody settled the task in time"], [open, open === 1 ? "is still open" : "are still open"]] as const;
  return `This sponsor has funded ${funded} other task${funded === 1 ? "" : "s"} here: ${parts.filter(([count]) => count).map(([count, what]) => `${count} ${what}`).join(", ")}.`;
}

export function PaymentTerms({ task, sponsor = false }: { task: DiscoveryTask; /** Whether the reader is the sponsor. */ sponsor?: boolean }) {
  const { policies } = task;
  const standing = policies?.settlement.id === "standing-outcome@1";
  return (
    <div className="va-stack">
      <p className="va-prose">
        <strong>{task.reward.display}</strong> {HELD[task.status]} in an escrow contract on {formatChainLabel(task.chainId)}. {winnerRule(task)}
        {task.sponsorRecord && !sponsor ? ` ${sponsorText(task.sponsorRecord)}` : ""}
      </p>
      {task.selection.rules && <p className="va-prose">{sponsor ? "Your rules for the choice: " : "The sponsor's rules for the choice: "}{task.selection.rules}</p>}
      <dl className="va-facts">
        {standing ? timeline(task).map(row => <React.Fragment key={row.what}><dt className="va-num">{row.at ? formatShortTimestamp(row.at) : "After that"}</dt><dd>{row.what}{row.more && <span className="va-hint"> {row.more}</span>}</dd></React.Fragment>)
          : task.schedule.map(step => <React.Fragment key={step.stage}><dt>{STAGES[step.stage] ?? step.stage}</dt><dd className="va-num">{formatShortTimestamp(step.endsAt)}</dd></React.Fragment>)}
      </dl>
      {policies && (
        <>
          <div className="va-callout" data-tone="warn">
            <div>
              <div className="va-callout-title">What can go wrong</div>
              <div>{policies.fallback.summary}</div>
              {policies.fallback.limitations.length > 0 && <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{policies.fallback.limitations.map(item => <li key={item}>{item}</li>)}</ul>}
            </div>
          </div>
          <details className="va-details">
            <summary>The exact rules</summary>
            <div className="va-stack-sm">
              {[policies.settlement.summary, policies.selection?.summary, policies.correction.summary].filter(Boolean).map(text => <p key={text} className="va-prose">{text}</p>)}
            </div>
          </details>
        </>
      )}
    </div>
  );
}
