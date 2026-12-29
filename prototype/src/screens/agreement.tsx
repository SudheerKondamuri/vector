import { useEffect, useMemo, useRef, useState } from "react";
import { usePerson, useStore, type Terms } from "../data";
import { courseOf, STAGE_KEYS, type StageKey } from "../lib/course";
import { count, day, holds, lower, roleOf, rowOf, shortDate } from "../lib/say";
import { go, Link, toTop, useRoute } from "../router";
import { Button, Money } from "../ui/kit";
import { CourseMap, Strip } from "../ui/map";
import { Draft } from "./draft";
import { Offline } from "./fresh";
import { Checks } from "./stages/checks";
import { Decision } from "./stages/decision";
import { Objections } from "./stages/objections";
import { Payout } from "./stages/payout";
import type { StageProps } from "./stages/shared";
import { TermsStage } from "./stages/terms";
import { Work } from "./stages/work";

const GO: Record<number, string> = { 0: "Answer the request", 2: "See what failed", 3: "Go to the decision", 4: "Read both sides" };

/** One agreement from the terms to the payout. The map is its navigation, and the address names the stage and the delivery. */
export function Agreement({ id }: { id: string }) {
  const { parts, query } = useRoute(), store = useStore(), person = usePerson(), terms = person.terms[id];
  const role = roleOf(person, store, id);
  const row = useMemo(() => terms && !("draft" in terms) ? role ? rowOf(person, store, id, role) : null : null, [terms, person, store, id, role]);
  const visitor = useMemo(() => terms && !role && !("draft" in terms) ? courseOf({ terms, phase: "open" }) : null, [terms, role]);
  const course = row?.course ?? visitor, review = person.reviews[id], [announce, setAnnounce] = useState(""), [thread, setThread] = useState<string | null>(null), map = useRef<HTMLDivElement>(null), [past, setPast] = useState(false);
  const chosen = STAGE_KEYS.includes(parts[2] as StageKey) ? parts[2] as StageKey : null;
  const stage: StageKey = chosen ?? (course ? !role ? "terms" : STAGE_KEYS[course.turn ?? course.now] : "terms");
  const entries = useMemo(() => course?.lanes.filter(lane => (review?.candidates ?? []).some(item => item.id === lane.id) || (person.proposals[id] ?? []).some(item => item.id === lane.id)) ?? [], [course, review, person, id]), asked = query.get("entry"), entry = entries.some(item => item.id === asked) ? asked : null;
  const title = id === "local" || id === "new" ? store.brief ?? "" : terms?.title ?? (terms as unknown as { draft?: { title: string } } | undefined)?.draft?.title ?? "";
  const at = (to: StageKey, which: string | null = entry) => `/agreements/${id}/${to}${which ? `?entry=${which}` : ""}`;
  useEffect(() => { window.document.title = title ? `${title} – Vector` : "Vector"; return () => { window.document.title = "Vector"; }; }, [title]);
  useEffect(() => { const host = map.current; if (!host) return; const watch = new IntersectionObserver(([each]) => setPast(!each.isIntersecting && each.boundingClientRect.top < 0)); watch.observe(host); return () => watch.disconnect(); });
  useEffect(() => { setThread(null); }, [stage]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName) || window.document.querySelector("dialog[open]") || !course) return;
      const digit = Number(event.key); if (digit >= 1 && digit <= 6) go(at(STAGE_KEYS[digit - 1]), "none", true);
      if ((event.key === "j" || event.key === "k") && entries.length > 1) { const now = entries.findIndex(item => item.id === entry), next = event.key === "j" ? now + 1 : now - 1; go(at(stage, entries[(next + entries.length) % entries.length].id), "none", true); }
    };
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  });

  if (store.view === "offline") return <main id="main"><Offline what="This agreement could not be loaded." /></main>;
  if (store.view === "loading") return <main id="main" className="agreement"><div className="loading" role="status"><span className="sr">Loading the agreement</span><i className="bone" style={{ width: "46%", height: 36, marginTop: 26 }} /><i className="bone" style={{ width: "30%", height: 17 }} /><div className="loading-map"><i className="bone" style={{ width: 92, height: 92, borderRadius: 46 }} /><i className="bone" style={{ height: 3 }} /></div><i className="bone" style={{ height: 420, marginTop: 60 }} /></div></main>;
  if (["local", "new"].includes(id) || (terms && "draft" in terms)) return <main id="main" className="agreement"><Draft id={id} title={title} objective={(terms as unknown as { draft?: { objective?: string } } | undefined)?.draft?.objective ?? ""} /></main>;
  if (!terms || !course) return <main id="main"><section className="calm"><h1 tabIndex={-1}>There is nothing here for you. <span>The address is wrong, or this agreement is private.</span></h1><p>Drafts and unfunded agreements are visible only to the people in them.</p><div className="lead-act"><Button look="main" onClick={() => go("/workspace")}>Back to your workspace</Button></div></section></main>;

  const ends = (name: string) => terms.schedule.find(item => item.stage === name)?.endsAt, soon = (word: string, name: string) => { const iso = ends(name); return iso ? `${word} ${shortDate(iso)}` : null; };
  const delivered = review?.candidates ?? [], passed = delivered.filter(item => course.lanes.find(lane => lane.id === item.id)?.signs[2] === "passed").length, paid = row?.phase === "paid", people = terms.selection.method === "sponsor-choice" || terms.criteria.some(item => item.method === "sponsor-review@1");
  const contested = review?.disputes.some(item => !item.outcome);
  const held = store.places.includes(id) && !store.sent[id];
  const notes = [row?.phase === "awaiting-funding" ? "not open yet" : "cannot change", course.now > 1 ? delivered.length ? `${delivered.length} delivered` : "over" : held ? `within ${holds(terms)}` : soon("until", "submission"), delivered.length ? `${passed} of ${delivered.length} pass` : "automatic",
    people ? paid || course.now > 3 || store.chosen[id] ? "made" : soon("by", "sponsor-review") : "by the checks", paid ? "none" : contested ? soon("ruling by", "primary") : review?.disputes.length ? "ruled" : soon("until", "challenge"), paid ? "paid" : contested ? "after the ruling" : soon("from", "challenge")];
  const props: StageProps = { id, terms, person, role, entry, course, onThread: setThread, open: (to, which) => { go(at(to, which), "none"); toTop(); }, say: (text, stay) => { setAnnounce(text); if (!stay) toTop(); } };
  const status = row?.says ?? (terms.status === "funded" ? `Open until ${day(terms.submissionDeadline)}, and ${lower(count(terms.availableSlots, "place is", "places are"))} free.` : "Not open yet.");
  const turn = course.turn, act = turn !== null && stage !== STAGE_KEYS[turn] ? { text: turn === 1 ? role === "sponsor" ? "Read the offers" : "Go to the work" : GO[turn] ?? "Continue", to: at(STAGE_KEYS[turn]) } : null, move = (to: StageKey) => go(at(to), "none", true);
  return (
    <main id="main" className="agreement">
      <Strip id={id} title={terms.title} course={course} print={terms.manifestHash} stage={stage} show={past} act={act} onStage={to => { move(to); map.current?.nextElementSibling?.scrollIntoView({ block: "start" }); }} />
      <header className="agreement-head">
        <Link className="back" to={role ? "/workspace" : "/explore"} move="open" aria-label={role ? "Back to the workspace" : "Back to open work"}><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.500 4.500L7 10L12.500 15.500" /></svg></Link>
        <div><h1 tabIndex={-1}>{terms.title}</h1><p>{status}</p></div>
        {act && <Button look="main" onClick={() => go(act.to, "none")}>{act.text}</Button>}
        <p className="head-pays"><Money reward={terms.reward as Terms["reward"]} /><small>{row?.funds || "in escrow"}</small></p>
      </header>
      <CourseMap box={map} id={id} course={course} print={terms.manifestHash} stage={stage} notes={notes} reward={terms.reward as Terms["reward"]} funds={row?.funds || "in escrow"} onStage={move} entry={entry} thread={thread} onEntry={which => go(at(stage === "terms" || stage === "payout" ? "checks" : stage, which === entry ? null : which), "none", true)} />
      <p className="sr" role="status">{announce}</p>
      <section key={stage} className="panel" role="tabpanel" id="stage-panel" aria-labelledby={`tab-${stage}`} tabIndex={-1} data-stage={stage}>
        {stage === "terms" ? <TermsStage {...props} /> : stage === "work" ? <Work {...props} /> : stage === "checks" ? <Checks {...props} /> : stage === "decision" ? <Decision {...props} /> : stage === "objections" ? <Objections {...props} /> : <Payout {...props} />}
      </section>
    </main>
  );
}
