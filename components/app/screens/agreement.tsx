import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isServiceUnavailableError, VectorApiError } from "@/lib/app-data/client";
import { courseOf, isClosedBefore, STAGE_KEYS, type StageKey } from "@/lib/app-data/course";
import { fundsOf } from "@/lib/app-data/funds";
import { stale, useNow } from "@/lib/app-data/live";
import { notesOf, openText } from "@/lib/app-data/notes";
import { byParticipant } from "@/lib/app-data/selectors";
import type { ReviewView } from "@/lib/app-data/types";
import { useVectorApp } from "../app-provider";
import { draftAddress } from "../earlier";
import { useOffers, useReview, useTerms } from "../facts";
import { LISTS, useLists } from "../lists";
import { go, Link, rename, toTop, useRoute, useTitle } from "../route";
import { useSettled } from "../ui/field";
import { Button, Money } from "../ui/kit";
import { CourseMap, Strip } from "../ui/map";
import { Checks } from "./stages/checks";
import { Decision } from "./stages/decision";
import { Objections } from "./stages/objections";
import { Payout } from "./stages/payout";
import type { StageProps } from "./stages/shared";
import { Terms } from "./stages/terms";
import { Work } from "./stages/work";
import { Notice, Offline } from "./states";

const GO: Partial<Record<StageKey, string>> = { terms: "Answer the request", checks: "See what failed", decision: "Go to the decision", objections: "Read both sides", payout: "Go to the payout" };
const STAGE = { terms: Terms, work: Work, checks: Checks, decision: Decision, objections: Objections, payout: Payout };

/** The latest version of the delivery that an address names, which can be an earlier one. */
const latestOf = (review: ReviewView | null, id: string | null) => !review || !id ? null : review.candidates.find(item => item.id === id || review.revisions[item.id]?.some(each => each.id === id))?.id ?? null;
/** Something is on its way that nobody has to do: a check that runs, or a transaction that the chain has not confirmed yet. */
const moving = (review: ReviewView | null, settlement: { status: string; progress: { state: string } } | null) => Boolean(review?.candidates.some(item => item.outcomes.some(each => ["not-evaluated", "re-executing"].includes(each.status))) || settlement?.status === "awaiting-reconciliation" || settlement?.progress.state === "unconfirmed");

const Loading = () => <main id="main" className="agreement"><div className="loading" role="status"><span className="sr">Loading the agreement</span><i className="bone" style={{ width: "46%", height: 36, marginTop: 26 }} /><i className="bone" style={{ width: "30%", height: 17 }} /><div className="loading-map"><i className="bone" style={{ width: 92, height: 92, borderRadius: 46 }} /><i className="bone" style={{ height: 3 }} /></div><i className="bone" style={{ height: 420, marginTop: 60 }} /></div></main>;

/** One agreement from the terms to the payout. The map is its navigation, and the address names the stage and the delivery. */
export default function Agreement() {
  const { parts, query } = useRoute(), id = parts[1], { user, notify, reportChainId } = useVectorApp(), now = useNow();
  const lists = useLists({ wanted: Boolean(user), fresh: 20_000 }), row = lists.rows?.find(each => each.id === id) ?? null, draft = row?.phase === "draft";
  const terms = useTerms(draft ? null : id, { every: 60_000 }), detail = terms.data ?? null, task = detail?.task ?? null, own = detail?.eligibility.role;
  const role = own && own !== "participant" ? own : row?.role ?? (detail && (detail.reservation || detail.entry || detail.proposal) ? "participant" as const : null);
  const phase = detail?.lifecycle.phase ?? row?.phase ?? "open";
  // There is something to judge from the deposit on, and for a participant from their own delivery on. Before that the server has nothing to say.
  const judging = role === "participant" ? Boolean(detail?.entry || row?.place?.submissionId) : Boolean(role) && !isClosedBefore(phase);
  const [quick, setQuick] = useState(false), judged = useReview(user && task && judging ? id : null, { every: quick ? 5_000 : 60_000 }), found = judged.data?.review ?? null, settlement = judged.data?.settlement ?? null;
  // Everywhere in the order in which people started, which is also how they are numbered.
  const review = useMemo(() => found && { ...found, candidates: byParticipant(found) }, [found]);
  const offers = useOffers(user && role === "sponsor" && task?.policies?.participation.mode === "assigned" ? id : null).data;

  const held = detail?.reservation?.state === "active" ? detail.reservation : null, proposal = detail?.proposal;
  const course = useMemo(() => {
    if (!task) return row?.course ?? null;
    const proposals = offers ? offers.taken ? [] : offers.proposals.filter(item => item.state === "open").map(({ id, participant }) => ({ id, participant })) : proposal?.state === "open" ? [{ id: proposal.id, participant: "", own: true }] : [];
    return courseOf({ terms: task, review, phase, proposals, place: Boolean(held), turn: row?.course.turn ?? null });
  }, [task, review, phase, offers, proposal, held, row]);
  const funds = useMemo(() => detail ? fundsOf(detail.lifecycle, settlement) : row?.funds ?? null, [detail, settlement, row]);

  const chosen = STAGE_KEYS.includes(parts[2] as StageKey) ? parts[2] as StageKey : null, stage: StageKey = chosen ?? (course && role ? STAGE_KEYS[course.turn ?? course.now] : "terms");
  const asked = query.get("entry"), entry = latestOf(review, asked) ?? (course?.lanes.some(lane => lane.id === asked && lane.signs[1] !== "free") ? asked : null), entries = useMemo(() => course?.lanes.filter(lane => lane.signs[1] !== "free" && !/^(other|free)-/.test(lane.id)) ?? [], [course]);
  const at = useCallback((to: StageKey, which: string | null = null) => `/agreements/${encodeURIComponent(id)}/${to}${which ? `?entry=${encodeURIComponent(which)}` : ""}`, [id]);
  const [thread, setThread] = useState<string | null>(null), map = useRef<HTMLDivElement>(null), [past, setPast] = useState(false), title = task?.title ?? row?.title ?? "";

  useTitle(title); useSettled(Boolean(course && task));
  // An agreement that is not open yet is still written and paid in at its earlier place.
  const elsewhere = draft || (role === "sponsor" && (phase === "awaiting-funding" || phase === "funding-unconfirmed"));
  useEffect(() => { if (elsewhere) go(draftAddress(id), "none", true); }, [elsewhere, id]);
  useEffect(() => { if (task) reportChainId(task.chainId); }, [task, reportChainId]);
  useEffect(() => { setQuick(moving(review, settlement) || detail?.lifecycle.phase === "funding-unconfirmed"); }, [review, settlement, detail]);
  // What the lists say about it follows as soon as something here is different.
  const digest = review && settlement ? JSON.stringify([review.stage, review.candidates.map(item => [item.id, item.outcomes.map(each => each.status)]), review.nomination, review.disputes.length, settlement.status, settlement.progress.state]) : null, last = useRef(digest);
  useEffect(() => { if (digest && last.current && digest !== last.current) stale(LISTS, `terms:${id}`); if (digest) last.current = digest; }, [digest, id]);
  useEffect(() => { const host = map.current; if (!host) return; const watch = new IntersectionObserver(([each]) => setPast(!each.isIntersecting && each.boundingClientRect.top < 0)); watch.observe(host); return () => watch.disconnect(); }, [task, stage]);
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

  if (elsewhere) return <Loading />;
  if (!detail || !task || !course || !funds) {
    const { error } = terms;
    if (!error) return <Loading />;
    if (isServiceUnavailableError(error)) return <main id="main"><Offline what="This agreement could not be loaded." retry={terms.again} /></main>;
    if (!(error instanceof VectorApiError) || ![400, 403, 404].includes(error.status)) return <main id="main"><Notice title="This agreement could not be loaded." then={error instanceof Error ? error.message : undefined} actions={<><Button look="main" onClick={() => void terms.again()}>Try again</Button><Button onClick={() => go(user ? "/workspace" : "/explore")}>{user ? "Back to your workspace" : "See open work"}</Button></>} /></main>;
    return <main id="main"><Notice title="There is nothing here for you." then="The address is wrong, or this agreement is private." actions={user ? <Button look="main" onClick={() => go("/workspace")}>Back to your workspace</Button> : <><Button look="main" onClick={() => go(`/auth/sign-in?next=${encodeURIComponent(at(stage))}`, "enter")}>Sign in</Button><Button onClick={() => go("/explore")}>See open work</Button></>}>Drafts, unfunded and finished agreements are visible only to the people in them.</Notice></main>;
  }

  const notes = notesOf({ task, phase, course, review, until: held?.expiresAt, nextDeadline: detail.lifecycle.nextDeadline }), status = row?.says ?? openText(detail, now);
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
      <section key={stage} className="panel" role="tabpanel" id="stage-panel" aria-labelledby={`tab-${stage}`} tabIndex={-1} data-stage={stage}><Stage {...props} /></section>
    </main>
  );
}
