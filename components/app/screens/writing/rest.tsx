import { useContext, useState } from "react";
import type { Lists } from "@/lib/app-data/board";
import type { AgreementDraft } from "@/lib/app-data/types";
import { canGoWithout, decides, lengths, measures, WINDOWS, WINS } from "@/lib/app-data/writing";
import { agreementPolicies } from "@/lib/competitive/policies";
import { Frozen, Pick } from "../../ui/kit";
import { Amount, Grow, More } from "./fields";
import type { Part } from "./work";

/** What happens after the last day: who wins, what somebody can do who disagrees, and the money. "I" is the sponsor, who writes this. */

type Terms = Lists["terms"];
const short = (text: string) => text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text;

export function WhoWins({ sheet: { draft }, keeper, checks }: Part) {
  const { criteria = [], selection, reviewHours, participation } = draft, method = selection?.method ?? "sponsor-choice", open = (participation?.mode ?? "open") === "open", people = decides(draft), measured = criteria.filter(item => measures(checks, item.method) !== null);
  const set = (part: Partial<NonNullable<AgreementDraft["selection"]>>) => keeper.change(from => ({ ...from, selection: { ...(from.selection ?? { method }), ...part } }));
  const time = <Pick id="w-decide" label={people ? "Time to decide" : "When the result is shown"} value={(reviewHours ?? 0) * 60} options={{ ...(reviewHours ? {} : { 0: "choose the time" }), ...lengths(WINDOWS, reviewHours && reviewHours * 60) }} onChange={minutes => keeper.change({ reviewHours: minutes ? minutes / 60 : undefined })} />;
  return (
    <section data-stage="decision"><h3>Who wins</h3><div className="says">
      <p id="w-wins" tabIndex={-1}>{open ? <>Of the works that meet every requirement, <Pick label="Who wins" value={method} options={WINS} onChange={next => keeper.change({ selection: next === "best-measured" ? { method: next, direction: "max", metric: measured[0]?.id } : { method: next } })} /> wins.</> : "The work is paid when it meets every requirement."}
        {open && method === "best-measured" && <> It is the result of {measured.length ? <Pick id="w-measure" label="The result that decides" value={selection?.metric ?? ""} options={{ ...(measured.some(item => item.id === selection?.metric) ? {} : { "": "choose a requirement" }), ...Object.fromEntries(measured.map((item, at) => [item.id, `“${short(item.description.trim() || `requirement ${at + 1}`)}”`])) }} onChange={metric => set({ metric: metric || undefined })} /> : <span id="w-measure" tabIndex={-1} className="blank">a requirement that Vector measures. There is none yet</span>}, and <Pick label="Which result is better" value={selection?.direction ?? "max"} options={{ max: "a higher one is better", min: "a lower one is better" }} onChange={direction => set({ direction })} />. Between equals, the earlier one counts.</>}</p>
      <p>{people ? <>I {open && method === "sponsor-choice" ? "decide" : "judge what the checks cannot"} within {time} after the last day and say why.</> : <>Vector decides it by the checks. Everybody who took part sees the result {time} after the last day.</>}</p>
      {open && method === "sponsor-choice" && <div className="labelled"><label htmlFor="w-rule">How I choose:</label><Grow id="w-rule" label="How I choose" value={selection?.rules ?? ""} maxLength={2000} placeholder="what decides between two good works?" onText={rules => set({ rules: rules || undefined })} /></div>}
    </div></section>
  );
}

export function Disagree({ part: { sheet: { draft }, keeper }, terms: { reviewers, attestor }, self }: { part: Part; terms: Terms; self: string }) {
  const { challengeHours, primaryReviewerId: first = "", backupReviewerId: second = "" } = draft, still = useContext(Frozen), alone = canGoWithout(draft, attestor !== null), [asked, setAsked] = useState(false), two = !alone || asked || Boolean(first || second);
  const people = reviewers.filter(item => item.id !== self), named = (id: string) => people.find(item => item.id === id), waiting = [first, second].flatMap(id => { const found = named(id); return found && !found.walletLinked ? [found.name] : []; });
  const pick = (id: string, label: string, value: string, other: string, put: (next: string | undefined) => void) => <Pick id={id} label={label} value={value} options={{ "": "choose somebody", ...(value && !named(value) ? { [value]: "somebody who cannot review any more" } : {}), ...Object.fromEntries(people.filter(item => item.id !== other).map(item => [item.id, item.name])) }} onChange={next => put(next || undefined)} />;
  return (
    <section data-stage="objections"><h3>If you disagree</h3><div className="says">
      <p>For <Pick id="w-object" label="Time to object" value={(challengeHours ?? 0) * 60} options={{ ...(challengeHours ? {} : { 0: "choose the time" }), ...lengths(WINDOWS, challengeHours && challengeHours * 60) }} onChange={minutes => keeper.change({ challengeHours: minutes ? minutes / 60 : undefined })} /> after that, everybody who delivered can object. {two ? "A reviewer then hears both sides and rules." : "The check then runs once more, and that result stands."}</p>
      {alone && !still && <p>There are <Pick label="Reviewers" value={two ? "two" : "none"} options={{ none: "no reviewers", two: "two reviewers" }} onChange={next => { setAsked(next === "two"); if (next === "none") keeper.change({ primaryReviewerId: undefined, backupReviewerId: undefined }); }} />, {two ? "who can settle it at once" : "because the checks decide everything"}.</p>}
      {two && <p>Reviewers: {pick("w-reviewer-1", "First reviewer", first, second, primaryReviewerId => keeper.change({ primaryReviewerId }))} and {pick("w-reviewer-2", "Second reviewer", second, first, backupReviewerId => keeper.change({ backupReviewerId }))}. Both have to accept this text first.</p>}
      {!still && two && waiting.length > 0 && <p className="aside-note">{waiting.join(" and ")} {waiting.length > 1 ? "have" : "has"} no wallet yet, and can only accept after linking one.</p>}
      {!still && two && people.length < 2 && <p className="aside-note">{people.length ? "Only one person can review here now." : "Nobody can review here now."} Whoever runs this Vector can appoint others.</p>}
    </div></section>
  );
}

/** What the sealed text will say about the money, in the words of the code that seals it. */
function Rules({ draft, attestor }: { draft: AgreementDraft; attestor: string | null }) {
  if (!draft.criteria?.length || !draft.selection || !Number.isFinite(Date.parse(draft.submissionDeadline ?? "")) || !draft.reviewHours || !draft.challengeHours) return <p>It follows from the last day, the times above and the requirements. Choose those first.</p>;
  const { settlement, fallback } = agreementPolicies(draft as Parameters<typeof agreementPolicies>[0], { version: 4, attestor });
  return <><p>{settlement.summary}</p><p>{fallback.summary}</p><ul className="limits">{fallback.limitations.map(text => <li key={text}>{text}</li>)}</ul></>;
}
export function Pays({ part: { sheet: { draft }, keeper }, terms: { token, attestor } }: { part: Part; terms: Terms }) {
  return (
    <section data-stage="payout"><h3>What it pays</h3><div className="says">
      <p className="pays"><Amount id="w-pays" label={`The reward in ${token.symbol}`} value={draft.rewardAtomic} decimals={token.decimals} placeholder="40" onValue={rewardAtomic => keeper.change({ rewardAtomic })} /> {token.symbol} <span>for one result</span></p>
      <p>I pay it into escrow before the agreement opens. If nobody wins, it comes back to me.</p>
      <More title="What the sealed text will say about the money">{draft.rewardAtomic && <p>Base units: {draft.rewardAtomic}</p>}<Rules draft={draft} attestor={attestor} /></More>
    </div></section>
  );
}
