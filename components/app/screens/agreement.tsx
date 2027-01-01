import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { isServiceUnavailableError, vectorApi, VectorApiError } from "@/lib/app-data/client";
import { courseOf, isClosedBefore, STAGE_KEYS, type StageKey } from "@/lib/app-data/course";
import { fundsOf } from "@/lib/app-data/funds";
import { keeperFor, keeperOf, newKeeper } from "@/lib/app-data/keeper";
import { stale, useNow } from "@/lib/app-data/live";
import { notesOf, openText } from "@/lib/app-data/notes";
import { byParticipant } from "@/lib/app-data/participants";
import type { ReviewView } from "@/lib/app-data/types";
import { useVectorApp } from "../app-provider";
import { useOffers, useOwn, useReview, useTerms } from "../facts";
import { LISTS, useLists } from "../lists";
import { go, Link, rename, settleAs, toTop, useRoute, useTitle } from "../route";
import { useSettled } from "../ui/field";
import { Button, Money } from "../ui/kit";
import { CourseMap, Strip } from "../ui/map";
import { Failed } from "../ui/sheet";
import { Checks } from "./stages/checks";
import { Decision } from "./stages/decision";
import { Objections } from "./stages/objections";
import { Payout } from "./stages/payout";
import { Head, type StageProps } from "./stages/shared";
import { Terms } from "./stages/terms";
import { Work } from "./stages/work";
import { Notice, Offline } from "./states";
import { Writing } from "./writing";

const GO: Partial<Record<StageKey, string>> = { terms: "Answer the request", checks: "See what failed", decision: "Go to the decision", objections: "Read both sides", payout: "Go to the payout" };
const STAGE = { terms: Terms, work: Work, checks: Checks, decision: Decision, objections: Objections, payout: Payout };

/** The latest version of the delivery that an address names, which can be an earlier one. */
const latestOf = (review: ReviewView | null, id: string | null) => !review || !id ? null : review.candidates.find(item => item.id === id || review.revisions[item.id]?.some(each => each.id === id))?.id ?? null;
/** Something is on its way that nobody has to do: a check that runs, or a transaction that the chain has not confirmed yet. */
const moving = (review: ReviewView | null, settlement: { status: string; progress: { state: string } } | null) => Boolean(review?.candidates.some(item => item.outcomes.some(each => ["not-evaluated", "re-executing"].includes(each.status))) || settlement?.status === "awaiting-reconciliation" || settlement?.progress.state === "unconfirmed");

const Loading = () => <main id="main" className="agreement"><div className="loading" role="status"><span className="sr">Loading the agreement</span><i className="bone" style={{ width: "46%", height: 36, marginTop: 26 }} /><i className="bone" style={{ width: "30%", height: 17 }} /><div className="loading-map"><i className="bone" style={{ width: 92, height: 92, borderRadius: 46 }} /><i className="bone" style={{ height: 3 }} /></div><i className="bone" style={{ height: 420, marginTop: 60 }} /></div></main>;

const lost = (error: unknown) => error instanceof VectorApiError && [400, 403, 404].includes(error.status);

/** One page for an agreement from its first word on: while it is written, and after its text is fixed. */
export default function AgreementPage() {
  const { parts } = useRoute(), id = parts[1] ?? "new", { user } = useVectorApp(), lists = useLists({ wanted: Boolean(user), fresh: 20_000 }), [, again] = useReducer((count: number) => count + 1, 0);
  // Somebody who opens a draft right after it was made in another window finds it before the lists have it.
  const [missed, setMissed] = useState<string | null>(null), open = id === "new" ? null : keeperOf(id), draft = lists.rows?.find(each => each.id === id)?.phase === "draft", own = useOwn(user && !open && id !== "new" && (draft || missed === id) ? id : null, { fresh: 0 });
  const keeper = id === "new" ? newKeeper(vectorApi, task => { settleAs(task.id); stale(LISTS); }) : open ?? (own.data?.state === "draft" && own.at > 0 ? keeperFor(vectorApi, own.data) : null), onMissed = useCallback(() => setMissed(id), [id]);
  // Whoever has an account may have a part in it, and the page looks different for each part.
  if (user && !lists.data && !lists.error) return <Loading />;
  if (keeper && lists.data) return <Writing keeper={keeper} terms={lists.data.terms} onDone={again} />;
  if (keeper || draft) return lists.error && !lists.data || own.error && !own.data ? <main id="main"><Offline what="Your draft could not be loaded." retry={keeper ? lists.again : own.again} /></main> : <Loading />;
  return <Agreed id={id} waits={Boolean(user) && missed === id && (!own.data || !own.at) && !own.error} onMissed={onMissed} />;
}

/** One agreement from the terms to the payout. The map is its navigation, and the address names the stage and the delivery. */
function Agreed({ id, waits, onMissed }: { id: string; /** It may still turn out to be a draft. */ waits: boolean; /** Nobody can find it. */ onMissed: () => void }) {
  const { parts, query } = useRoute(), { user, notify, reportChainId } = useVectorApp(), now = useNow();
  const lists = useLists({ wanted: Boolean(user), fresh: 20_000 }), row = lists.rows?.find(each => each.id === id) ?? null;
  const terms = useTerms(id, { every: 60_000 }), detail = terms.data ?? null, task = detail?.task ?? null, own = detail?.eligibility.role;
  const role = own && own !== "participant" ? own : row?.role ?? (detail && (detail.reservation || detail.entry || detail.proposal) ? "participant" as const : null);
  const phase = detail?.lifecycle.phase ?? row?.phase ?? "open";
  // There is something to judge from the deposit on, and for a participant from their own delivery on. Before that the server has nothing to say.
  const judging = Boolean(user) && (role === "participant" ? Boolean(detail?.entry || row?.place?.submissionId) : Boolean(role) && !isClosedBefore(phase));
  const [quick, setQuick] = useState(false), judged = useReview(judging ? id : null, { every: quick ? 5_000 : 60_000 }), found = judged.data?.review ?? null, settlement = judged.data?.settlement ?? null;
  // Everywhere in the order in which people started, which is also how they are numbered.
  const review = useMemo(() => found && { ...found, candidates: byParticipant(found) }, [found]);
  const offering = Boolean(user) && role === "sponsor" && task?.policies?.participation.mode === "assigned", offered = useOffers(offering ? id : null), offers = offered.data;
  // They say how many lines the map has. Drawn before that, everything below it would jump.
  const coming = (judging && !judged.data && !judged.error) || (offering && !offers && !offered.error);
  // Without them an agreement looks as if nobody had done anything. So the map comes from the lists then, and the stages say what is missing.
  const unjudged = judging && !judged.data ? judged.error : undefined, missing = unjudged ?? (offering && !offers ? offered.error : undefined);

  const held = detail?.reservation?.state === "active" ? detail.reservation : null, proposal = detail?.proposal;
  const course = useMemo(() => {
    if (!task || missing) return row?.course ?? null;
    const proposals = offers ? offers.taken ? [] : offers.proposals.filter(item => item.state === "open").map(({ id, participant }) => ({ id, participant })) : proposal?.state === "open" ? [{ id: proposal.id, participant: "", own: true }] : [];
    return courseOf({ terms: task, review, phase, proposals, place: Boolean(held), turn: row?.course.turn ?? null });
  }, [task, missing, review, phase, offers, proposal, held, row]);
  const funds = useMemo(() => detail ? fundsOf(detail.lifecycle, settlement) : row?.funds ?? null, [detail, settlement, row]);

  const chosen = STAGE_KEYS.includes(parts[2] as StageKey) ? parts[2] as StageKey : null, stage: StageKey = chosen ?? (course && role ? STAGE_KEYS[course.turn ?? course.now] : "terms");
  const asked = query.get("entry"), entry = latestOf(review, asked) ?? (course?.lanes.some(lane => lane.id === asked && lane.signs[1] !== "free") ? asked : null), entries = useMemo(() => course?.lanes.filter(lane => lane.signs[1] !== "free" && !/^(other|free)-/.test(lane.id)) ?? [], [course]);
  const at = useCallback((to: StageKey, which: string | null = null) => `/agreements/${encodeURIComponent(id)}/${to}${which ? `?entry=${encodeURIComponent(which)}` : ""}`, [id]);
  const [thread, setThread] = useState<string | null>(null), map = useRef<HTMLDivElement>(null), [past, setPast] = useState(false), title = task?.title ?? row?.title ?? "";

  useTitle(title); useSettled(Boolean(course && task && !coming));
  const hidden = !detail && lost(terms.error);
  useEffect(() => { if (hidden) onMissed(); }, [hidden, onMissed]);
  useEffect(() => { if (task) reportChainId(task.chainId); }, [task, reportChainId]);
  useEffect(() => { setQuick(moving(review, settlement) || detail?.lifecycle.phase === "funding-unconfirmed"); }, [review, settlement, detail]);
  // What the lists say about it follows as soon as something here is different.
  const digest = review && settlement ? JSON.stringify([review.stage, review.candidates.map(item => [item.id, item.outcomes.map(each => each.status)]), review.nomination, review.disputes.length, settlement.status, settlement.progress.state]) : null, last = useRef(digest);
  useEffect(() => { if (digest && last.current && digest !== last.current) stale(LISTS, `terms:${id}`); if (digest) last.current = digest; }, [digest, id]);
  useEffect(() => { const host = map.current; if (!host) return; const watch = new IntersectionObserver(([each]) => setPast(!each.isIntersecting && each.boundingClientRect.top < 0)); watch.observe(host); return () => watch.disconnect(); }, [task, stage, coming]);
  useEffect(() => { setThread(null); }, [stage]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName) || document.querySelector("dialog[open]") || !course) return;
      const digit = Number(event.key); if (digit >= 1 && digit <= 6) go(at(STAGE_KEYS[digit - 1], entry), "none", true);
      if ((event.key === "j" || event.key === "k") && entries.length > 1) { const now = entries.findIndex(item => item.id === entry), next = event.key === "j" ? now + 1 : now - 1; rename(at(stage, entries[(next + entries.length) % entries.length].id)); }
    };
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  }, [course, entries, entry, stage, at]);

  const open = useCallback<StageProps["open"]>((to, which = null) => { go(at(to, which), "none"); toTop(); }, [at]);
  const say = useCallback<StageProps["say"]>((text, stay) => { notify(text); if (!stay) toTop(); }, [notify]);

  const again = async () => { await Promise.all([terms.again(), judged.again(), offered.again()]); };
  if (!detail || !task || !course || !funds) {
    const error = terms.error ?? missing;
    if (!error || waits) return <Loading />;
    if (isServiceUnavailableError(error)) return <main id="main"><Offline what="This agreement could not be loaded." retry={again} /></main>;
    if (!hidden) return <main id="main"><Notice title="This agreement could not be loaded." then={error instanceof Error ? error.message : undefined} actions={<><Button look="main" onClick={() => void again()}>Try again</Button><Button onClick={() => go(user ? "/workspace" : "/explore")}>{user ? "Back to your workspace" : "See open work"}</Button></>} /></main>;
    return <main id="main"><Notice title="There is nothing here for you." then="The address is wrong, or this agreement is private." actions={user ? <Button look="main" onClick={() => go("/workspace")}>Back to your workspace</Button> : <><Button look="main" onClick={() => go(`/auth/sign-in?next=${encodeURIComponent(at(stage))}`, "enter")}>Sign in</Button><Button onClick={() => go("/explore")}>See open work</Button></>}>Everybody can read open agreements. All others are only for the people in them, and a withdrawn one is only for its sponsor.</Notice></main>;
  }

  if (coming) return <Loading />;
  const notes = notesOf({ task, phase, course, review, until: held?.expiresAt, nextDeadline: detail.lifecycle.nextDeadline, unknown: Boolean(unjudged) }), status = row?.says ?? openText(detail, now);
  const turn = course.turn === null ? null : STAGE_KEYS[course.turn], act = turn && stage !== turn ? { text: turn === "work" ? role === "sponsor" ? "Read the offers" : "Go to the work" : turn === "terms" && role === "sponsor" ? "Go to the terms" : GO[turn]!, to: at(turn) } : null, move = (to: StageKey) => go(at(to, entry), "none", true);
  const Stage = STAGE[stage], props: StageProps = { id, task, detail, phase, funds, role, visitor: !user, row, review, settlement, entry, version: asked, now, onThread: setThread, open, say };
  return (
    <main id="main" className="agreement">
      <Strip id={id} title={task.title} course={course} print={task.manifestHash} stage={stage} show={past} act={act} onStage={to => { move(to); map.current?.nextElementSibling?.scrollIntoView({ block: "start" }); }} />
      <header className="agreement-head">
        <Link className="back" to={role ? "/workspace" : "/explore"} move="open" aria-label={role ? "Back to the workspace" : "Back to open work"}><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.500 4.500L7 10L12.500 15.500" /></svg></Link>
        <div><h1 tabIndex={-1}>{task.title}</h1><p>{status}</p></div>
        {act && <Button look="main" onClick={() => go(act.to, "none")}>{act.text}</Button>}
        <p className="head-pays"><Money reward={task.reward} /><small>{funds.short}</small></p>
      </header>
      {(terms.away || judged.away) && <p className="problem" role="status">Vector does not answer right now, so this can be out of date. It tries again by itself.</p>}
      <CourseMap box={map} id={id} course={course} print={task.manifestHash} stage={stage} notes={notes} reward={task.reward} funds={funds.short} onStage={move} entry={entry} thread={thread} onEntry={which => { if (stage === "terms" || stage === "payout") go(at("checks", which), "none", true); else rename(at(stage, which === entry ? null : which)); }} />
      <section key={stage} className="panel" role="tabpanel" id="stage-panel" aria-labelledby={`tab-${stage}`} tabIndex={-1} data-stage={stage}>{unjudged && stage !== "terms" ? <><Head title="What was delivered could not be loaded" /><Failed error={unjudged} again={judged.again} /></> : <Stage {...props} />}</section>
    </main>
  );
}
