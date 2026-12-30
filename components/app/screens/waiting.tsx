import { useEffect, useMemo, useState } from "react";
import { askedOf } from "@/lib/app-data/asked";
import { hrefOf, type Row } from "@/lib/app-data/board";
import type { Hold } from "@/lib/app-data/course";
import { byParticipant, participantName } from "@/lib/app-data/participants";
import type { InboxItem } from "@/lib/app-data/types";
import { count, noun } from "@/lib/app-data/words";
import { useOffers, useOwn, useReview, useSeat, useTerms } from "../facts";
import { go, Link } from "../route";
import { Button, Money } from "../ui/kit";
import { Lead, type Work } from "../ui/lead";
import { Paper, Preview } from "../ui/preview";

/** More works than this do not fit beside each other. The last place then says how many there are. */
const MOST = 4;
const HOLD: Record<string, Hold> = { passed: "passed", failed: "failed" };

/** The work that waits, as it hangs on the line of its agreement: what was delivered or offered, or the terms that somebody has to read. */
function useWorks(row: Row, item: InboxItem): Work[] {
  const { id, line } = row, { action } = item, to = hrefOf(item), review = line?.review ?? null;
  const shows = ["judge", "choose-winner", "resubmit", "retry-check", "rule", "answer-challenges", "finalize", "sign-payment", "sign-settlement", "send-transaction"].includes(action);
  const often = { fresh: 30_000 }, asked = useReview(shows ? id : null, often).data?.review, offers = useOffers(action === "choose-participant" ? id : null, often).data?.proposals;
  const reads = action === "accept-appointment" || action === "submit", terms = useTerms(reads ? id : null, often).data?.task, seat = useSeat(action === "accept-appointment" ? id : null, often).data, own = useOwn(["commit", "fund", "replace-reviewer"].includes(action) ? id : null, often).data;
  return useMemo((): Work[] => {
    const needs = line?.criteria ?? [], blank = (needs.length ? needs : [null]).map((): Hold => "none"), [one] = noun(line?.deliverables);
    const holds = (entry: string) => { const outcomes = review?.candidates.find(each => each.id === entry)?.outcomes ?? []; return needs.length ? needs.map((need): Hold => HOLD[outcomes.find(each => each.criterion === need.id)?.status ?? ""] ?? "waiting") : blank; };
    const Needs = needs.length > 0 && <div className="page-needs"><h4>What good work is</h4><ul>{needs.map(need => <li key={need.id}>{need.description}</li>)}</ul></div>;
    const name = (entry: string) => review?.ownSubmission === entry ? "your" : participantName(review!, entry);
    const delivery = (entry: string, more: Partial<Work> = {}): Work => ({ id: entry, holds: holds(entry), node: <Preview taskId={id} id={entry} files={asked && (asked.deliveries[entry] ?? [])} to={action === "judge" || action === "choose-winner" ? `${to}?entry=${entry}` : to} label={name(entry) === "your" ? `Your ${one}` : `The ${one} by ${name(entry)}`} />, ...more });
    /** At most four stand there. */
    const some = <Item,>(items: Item[], work: (item: Item) => Work): Work[] => items.length <= MOST ? items.map(work) : [...items.slice(0, MOST - 1).map(work), { id: "more", holds: blank, sign: "waiting", node: <Paper to={to} says><p>{items.length - MOST + 1} more</p><footer>See all of them</footer></Paper> }];

    if (action === "judge" || action === "choose-winner") {
      const entries = byParticipant(review ?? { candidates: [], revisions: {} }), waits = (entry: typeof entries[number]) => action === "judge" ? entry.eligibility !== "ineligible" && entry.outcomes.some(each => each.status === "pending-human-review") : entry.eligibility !== "ineligible";
      return some([...entries.filter(waits), ...entries.filter(entry => !waits(entry))], entry => delivery(entry.id, { turn: waits(entry) }));
    }
    if (action === "choose-participant") return some(line?.proposals ?? [], offer => {
      const said = offers?.find(each => each.id === offer.id), record = said?.record;
      return { id: offer.id, turn: true, sign: "waiting", holds: blank, node: <Paper to={`${to}?entry=${offer.id}`}><h3>{offer.participant}</h3>
        {record && <p className="sheet-note">{record.won ? `Won ${record.won} of ${record.submitted} here` : record.submitted ? `Delivered ${count(record.submitted, "time").toLowerCase()} here, won none yet` : "Has not delivered here yet"}</p>}
        {said && <div className="prose">{said.message.split(/\n{2,}/).map((part, index) => <p key={index}>{part}</p>)}</div>}</Paper> };
    });
    if (action === "rule" || action === "answer-challenges") {
      const disputes = asked?.disputes.filter(each => !each.outcome && !each.lapsed) ?? [], first = disputes[0], side = (key: string, text: string | null | undefined, who: string): Work => ({ id: key, holds: ["contested"], turn: true, node: <Paper to={to} says><p>{text}</p><footer>{who}</footer></Paper> });
      if (!first) return [side("sponsor", "", ""), side("objection", "", "")];
      const said = asked!.audit?.decisions.find(each => each.subject === `${first.submissionId}/${first.criterion}`)?.reason ?? asked!.nomination?.reason ?? null, objects = side(first.id, first.reason, `${participantName(asked!, first.submissionId)} objects`);
      return action === "answer-challenges" ? some(disputes, each => side(each.id, each.reason, `${participantName(asked!, each.submissionId)} objects`)) : said ? [side("sponsor", said, "The sponsor decided"), objects] : [objects];
    }
    if (shows) {
      const chosen = action === "resubmit" || action === "retry-check" ? review?.ownSubmission : (review?.resolution ?? review?.current)?.winner;
      if (chosen && review!.candidates.some(each => each.id === chosen)) return [delivery(chosen, { yours: chosen === review!.ownSubmission })];
    }
    const paper = (title: string, text: string | undefined, missing?: string[]): Work => ({ id: "terms", turn: action !== "commit", free: action === "commit", yours: action === "submit", sign: action === "commit" || action === "submit" ? "free" : "waiting", holds: blank,
      node: <Paper to={to} wide><h3>{title}</h3>{text && <div className="prose">{text.split(/\n{2,}/).map((part, index) => <p key={index}>{part}</p>)}</div>}{missing && <ul className="sheet-missing">{missing.map(each => <li key={each}>{each}</li>)}</ul>}{Needs}</Paper> });
    if (action === "submit") return [paper("What you deliver", undefined, line?.deliverables.map(each => each.format === "change-set" ? "The project with your changes" : each.name) ?? [])];
    const draft = own?.draft;
    if (action === "commit") return [paper(row.title, draft?.objective, draft ? [!draft.deliverables?.length && "What to deliver", !draft.criteria?.length && "How it is checked", !draft.rewardAtomic && "What it pays, and by when"].filter(each => typeof each === "string") : undefined)];
    return [paper(row.title, terms?.objective ?? draft?.objective ?? (seat ? `${seat.sponsorName} asks you to review it.` : undefined))];
  }, [row, id, line, review, action, to, shows, asked, offers, terms, seat, own]);
}

/** What waits for the viewer, one agreement at a time, with the work itself. */
export function Now({ rows, now }: { rows: { row: Row; item: InboxItem }[]; now: number }) {
  const [shown, setShown] = useState<string | null>(null), index = Math.max(0, rows.findIndex(each => each.row.id === shown)), { row, item } = rows[index];
  const step = (by: number) => setShown(rows[(index + by + rows.length) % rows.length].row.id);
  useEffect(() => {
    if (rows.length < 2) return;
    const key = (event: KeyboardEvent) => { if (event.altKey || event.ctrlKey || event.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName) || document.querySelector("dialog[open]")) return; if (event.key === "ArrowRight") step(1); if (event.key === "ArrowLeft") step(-1); };
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  });
  return <One key={`${row.id} ${item.action}`} row={row} item={item} now={now} at={index} of={rows.length} step={step} />;
}
function One({ row, item, now, at, of, step }: { row: Row; item: InboxItem; now: number; at: number; of: number; step: (by: number) => void }) {
  const { first, then, text, verb } = askedOf(row, item, now), works = useWorks(row, item);
  return (
    <Lead label="What waits for you" print={row.seal} fly={`seal@${row.id}`} works={works} name={<Link to={`/agreements/${row.id}`} move="open">{row.title}</Link>} pays={row.reward ? <Money reward={row.reward} /> : <span className="lead-none">No reward yet</span>}>
      <h1 tabIndex={-1}>{first} <span>{then}</span></h1>
      <p>{text}</p>
      <div className="lead-act"><Button look="main" onClick={() => go(hrefOf(item), "open")}>{verb}</Button>
        {of > 1 && <div className="lead-turn" role="group" aria-label="What else waits for you"><button type="button" aria-label="Previous" onClick={() => step(-1)}><svg width="16" height="16" viewBox="0 0 16 16"><path d="M10 3L5 8L10 13" /></svg></button><span aria-live="polite">{at + 1} of {of}</span><button type="button" aria-label="Next" onClick={() => step(1)}><svg width="16" height="16" viewBox="0 0 16 16"><path d="M6 3L11 8L6 13" /></svg></button></div>}</div>
    </Lead>
  );
}
