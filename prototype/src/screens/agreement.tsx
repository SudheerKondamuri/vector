import { useEffect, useMemo, useState } from "react";
import { go, Link, toTop, useRoute } from "../router";
import { usePerson, useStore, type Terms } from "../data";
import { courseOf, STAGE_KEYS, type StageKey } from "../lib/course";
import { count, day, lower, roleOf, rowOf, shortDate } from "../lib/say";
import { Button, Money, Say } from "../ui/kit";
import { CourseMap } from "../ui/lines";
import { Draft } from "./draft";
import { Checks, Decision, Objections, Payout, TermsStage, Work, type StageProps } from "./stages";
import { Offline } from "./fresh";

const GO: Record<number, string> = { 0: "Answer the request", 1: "Read the offers", 2: "See what failed", 3: "Go to the decision", 4: "Read both sides" };

/** One agreement from the terms to the payout. The course is its navigation, and the address names the stage and the delivery. */
export function Agreement({ id }: { id: string }) {
  const { parts, query } = useRoute(), store = useStore(), person = usePerson(), terms = person.terms[id];
  const role = roleOf(person, store.places, id);
  const row = useMemo(() => terms && !("draft" in terms) ? role ? rowOf(person, store, id, role) : null : null, [terms, person, store, id, role]);
  const visitor = useMemo(() => terms && !role && !("draft" in terms) ? courseOf({ terms, phase: "open" }) : null, [terms, role]);
  const course = row?.course ?? visitor, review = person.reviews[id], [announce, setAnnounce] = useState("");
  const chosen = STAGE_KEYS.includes(parts[2] as StageKey) ? parts[2] as StageKey : null;
  const stage: StageKey = chosen ?? (course ? !role ? "terms" : STAGE_KEYS[course.turn ?? course.now] : "terms");
  const entries = review?.candidates ?? [], asked = query.get("entry"), entry = entries.some(item => item.id === asked) ? asked : null;
  const title = id === "local" ? store.brief ?? "" : terms?.title ?? (terms as unknown as { draft?: { title: string } } | undefined)?.draft?.title ?? "";
  useEffect(() => { if (title) window.document.title = `${title} – Vector`; return () => { window.document.title = "Vector"; }; }, [title]);

  if (store.view === "offline") return <main id="main"><Offline what="This agreement could not be loaded." /></main>;
  if (store.view === "loading") return <main id="main" className="agreement"><div className="loading" role="status"><span className="sr">Loading the agreement</span><i className="bone" style={{ width: "46%", height: 40 }} /><i className="bone" style={{ width: "30%", height: 20 }} /><i className="bone" style={{ height: 170, marginTop: 44 }} /><i className="bone" style={{ height: 380, marginTop: 28 }} /></div></main>;
  if (id === "local" || (terms && "draft" in terms)) return <main id="main" className="agreement"><Draft id={id} title={title} objective={(terms as unknown as { draft?: { objective?: string } } | undefined)?.draft?.objective ?? ""} /></main>;
  if (!terms || !course) return <main id="main"><section className="state"><Say first="There is nothing here for you." then="The address is wrong, or this agreement is private." /><p>Drafts and unfunded tasks are visible only to the people of the agreement.</p><Button look="main" onClick={() => go("/workspace")}>Back to your workspace</Button></section></main>;

  const at = (to: StageKey, which: string | null = entry) => `/agreements/${id}/${to}${which ? `?entry=${which}` : ""}`;
  const ends = (name: string) => terms.schedule.find(item => item.stage === name)?.endsAt, soon = (name: string) => { const iso = ends(name); return iso ? `until ${shortDate(iso)}` : ""; };
  const passed = entries.filter(item => course.lanes.find(lane => lane.id === item.id)?.signs[2] === "passed").length, paid = row?.phase === "paid";
  const notes = [row?.phase === "awaiting-funding" ? "fixed" : "cannot change", course.now > 1 ? "closed" : soon("submission"), entries.length ? `${passed} of ${entries.length} passed` : "automatic",
    terms.selection.method === "sponsor-choice" || terms.mode !== "automatic" ? paid || course.now > 3 ? "made" : soon("sponsor-review") : "by the checks", paid ? "none" : review?.disputes.some(item => !item.outcome) ? `ruling ${soon("primary")}` : review?.disputes.length ? "ruled" : soon("challenge"), paid ? "paid" : `${terms.reward.display}`];
  const props: StageProps = { id, terms, person, role, entry, open: (to, which) => { go(at(to, which), "none"); toTop(); }, say: (text, stay) => { setAnnounce(text); if (!stay) toTop(); } };
  const status = row?.says ?? (terms.status === "funded" ? `Open until ${day(terms.submissionDeadline)}, and ${lower(count(terms.availableSlots, "place is", "places are"))} free.` : "Not open yet.");
  const turn = course.turn;
  return (
    <main id="main" className="agreement">
      <header className="agreement-head">
        <div><p className="back"><Link to={role ? "/workspace" : "/explore"} move="open">{role ? "Your tasks" : "Open work"}</Link></p><Say first={terms.title.replace(/([^.?!])$/, "$1.")} then={status} /></div>
        <div className="agreement-pays"><Money reward={terms.reward as Terms["reward"]} /><small>{row?.funds || "in escrow"}</small>{turn !== null && stage !== STAGE_KEYS[turn] && <Button look="main" onClick={() => go(at(STAGE_KEYS[turn]), "none")}>{GO[turn] ?? "Continue"}</Button>}</div>
      </header>
      <CourseMap course={course} stage={stage} notes={notes} grow={`course@${id}`} onStage={to => go(at(to), "none", true)} entry={entry} onEntry={which => go(at(stage === "terms" || stage === "work" ? "checks" : stage, which === entry ? null : which), "none", true)} />
      <p className="sr" role="status">{announce}</p>
      <section key={stage} className="panel" role="tabpanel" id="stage-panel" aria-labelledby={`tab-${stage}`} tabIndex={-1}>
        {stage === "terms" ? <TermsStage {...props} /> : stage === "work" ? <Work {...props} /> : stage === "checks" ? <Checks {...props} /> : stage === "decision" ? <Decision {...props} /> : stage === "objections" ? <Objections {...props} /> : <Payout {...props} />}
      </section>
    </main>
  );
}
