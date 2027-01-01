import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Lists } from "@/lib/app-data/board";
import { vectorApi } from "@/lib/app-data/client";
import { courseOf, type StageKey } from "@/lib/app-data/course";
import { dropKeeper, type Keeper, type Sheet } from "@/lib/app-data/keeper";
import { stale, useLive } from "@/lib/app-data/live";
import { fingerprint } from "@/lib/app-data/seal";
import type { SetupCheck } from "@/lib/app-data/types";
import { count, lower, shortDate } from "@/lib/app-data/words";
import { asText, beginningOf, beginningsFor, begun, canBegin, gapsOf, isUntouched, named, notesFor, placesText, runsCommands, toKeep, whoReads } from "@/lib/app-data/writing";
import { formatAmount } from "@/lib/competitive/lifecycle";
import { useVectorApp } from "../app-provider";
import { changed } from "../facts";
import { LISTS } from "../lists";
import { go, Link, useRoute, useTitle } from "../route";
import { useSettled } from "../ui/field";
import { Button, Frozen, Tray } from "../ui/kit";
import { CourseMap } from "../ui/map";
import { Seal } from "../ui/seal";
import { Problem } from "./stages/shared";
import { goTo, Grow } from "./writing/fields";
import { TheNeeds } from "./writing/needs";
import { Disagree, Pays, WhoWins } from "./writing/rest";
import { ProjectTray, soon, TheWork, type Part } from "./writing/work";

/** Where each stage of the drawing stands on the paper. */
const FIELD: Record<StageKey, string> = { terms: "w-title", work: "w-deliver", checks: "w-needs", decision: "w-wins", objections: "w-object", payout: "w-pays" };
const TIED = 1350;

/** How the checks that run commands did on the project. Another text can need another trial, so it is asked again with every version. */
function useTrial({ task, draft }: Sheet) {
  const [trial, setTrial] = useState<SetupCheck | null>(null), [round, setRound] = useState(0), wanted = Boolean(task && draft.criteria?.some(item => runsCommands(item.method))), id = task?.id, revision = task?.revision;
  useEffect(() => {
    if (!wanted || !id) { setTrial(null); return; }
    let late = false, timer = 0;
    const ask = () => vectorApi.getSetupCheck(id).then(({ setup }) => { if (late) return; setTrial(setup); if (setup?.state === "queued" || setup?.state === "running") timer = window.setTimeout(ask, 2_000); }, () => { if (!late) timer = window.setTimeout(ask, 8_000); });
    void ask();
    return () => { late = true; window.clearTimeout(timer); };
  }, [wanted, id, revision, round]);
  return { trial, again: useCallback(() => setRound(now => now + 1), []) };
}

/** What became of the last words: where they are, and what to do when they are not where they should be. */
function Kept({ keeper, sheet: { keeping, problem, task } }: { keeper: Keeper; sheet: Sheet }) {
  if (keeping === "conflict") return <div className="unkept" role="alert"><p><strong>Another window changed this text.</strong> Nothing from here is stored until you choose which one counts.</p><div className="choices"><Button onClick={() => void keeper.theirs()}>Take the other one</Button><Button onClick={() => void keeper.mine()}>Keep this one</Button></div><Problem text={problem} /></div>;
  if (keeping === "away") return <p className="problem" role="status">Vector does not answer right now. {task ? "Your last changes are" : "Your text is"} only on this page. It tries again by itself, so leave the page open.</p>;
  return keeping === "refused" ? <div className="unkept" role="alert"><p className="problem">Your last changes are not stored. {problem}</p><div className="choices"><Button onClick={() => void keeper.keep(true)}>Store them again</Button></div></div> : null;
}

/** The sponsor writes on the paper that everybody signs up to later. The drawing above grows with every decision. */
export function Writing({ keeper, terms, onDone }: { keeper: Keeper; terms: Lists["terms"]; /** It is an agreement now. */ onDone: () => void }) {
  const sheet = useSyncExternalStore(keeper.watch, keeper.get, keeper.get), { task, draft, keeping, fixed } = sheet, { user, notify } = useVectorApp(), { query } = useRoute(), step = query.get("step");
  const possible = useLive("capabilities", vectorApi.listCapabilities, { fresh: 600_000 }), able = possible.data, checks = useMemo(() => able?.adapters ?? [], [able]), environments = useMemo(() => able?.environments ?? [], [able]);
  const { trial, again } = useTrial(sheet), [trying, setTrying] = useState(false), [untried, setUntried] = useState<string | null>(null);
  const [stage, setStage] = useState<StageKey>("terms"), [live, setLive] = useState<string | null>(null), [fixing, setFixing] = useState(false), [tying, setTying] = useState(false), [asked, setAsked] = useState(false), [refusal, setRefusal] = useState<string | null>(null), [says, setSays] = useState(""), [leaving, setLeaving] = useState(false), [removing, setRemoving] = useState(false), [choosingProject, setChoosingProject] = useState(false), [left, setLeft] = useState<string[]>([]), map = useRef<HTMLDivElement>(null), wasFixed = useRef(fixed);

  const text = useMemo(() => asText(toKeep(draft)), [draft]), missing = useMemo(() => gapsOf(draft, { task, checks, attested: terms.attestor !== null, trial }), [draft, task, checks, terms, trial]);
  const course = useMemo(() => courseOf({ terms: { capacity: draft.capacity ?? 1, availableSlots: draft.capacity ?? 1, criteria: (draft.criteria ?? []).filter(item => item.description.trim()) }, phase: "awaiting-funding" }), [draft]);
  const { symbol, decimals } = terms.token, reward = draft.rewardAtomic ? { atomic: draft.rewardAtomic, display: formatAmount(draft.rewardAtomic, decimals, symbol), symbol, decimals } : null, pays = reward?.display.replace(/\.00(?= )/, "") ?? "the reward";
  const beginning = beginningOf(draft), hints = beginning?.hints, choosing = !task?.continues && canBegin(draft), print = (fixed && task?.manifestHash) || live, mode = draft.participation?.mode ?? "open";
  useTitle(draft.title || "A new agreement"); useSettled(true);

  // Every letter ties another knot. It only closes when the text is fixed.
  useEffect(() => { let late = false; void fingerprint(text).then(value => { if (!late) setLive(value); }); return () => { late = true; }; }, [text]);
  useEffect(() => {
    void keeper.look();
    const hide = () => { if (document.visibilityState === "hidden") void keeper.keep(); else void keeper.look(); }, warn = (event: BeforeUnloadEvent) => { if (keeper.open) event.preventDefault(); };
    // As soon as the connection is there again, and not only when the next try is due.
    const online = () => void keeper.keep(), look = () => void keeper.look();
    document.addEventListener("visibilitychange", hide); window.addEventListener("focus", look); window.addEventListener("beforeunload", warn); window.addEventListener("online", online);
    return () => { document.removeEventListener("visibilitychange", hide); window.removeEventListener("focus", look); window.removeEventListener("beforeunload", warn); window.removeEventListener("online", online); void keeper.keep(); stale(LISTS); };
  }, [keeper]);
  // Another window fixed it, or this page did and the seal is tied.
  const gone = useRef(false);
  useEffect(() => () => { if (gone.current) dropKeeper(keeper); }, [keeper]);
  const done = useCallback(() => { dropKeeper(keeper); const id = keeper.get().task?.id; if (id) changed(id); else stale(LISTS); onDone(); }, [keeper, onDone]);
  useEffect(() => { if (fixed && (wasFixed.current || !fixing)) done(); }, [fixed, fixing, done]);
  useEffect(() => { if (!tying) return; const timer = window.setTimeout(done, TIED); return () => window.clearTimeout(timer); }, [tying, done]);
  // Somebody comes from an agreement that a reviewer declined.
  useEffect(() => { if (step === "reviewers") soon("w-reviewer-1"); }, [step]);

  /** Results stay with the requirements that they are about. */
  const tried = useCallback(() => trial?.results.map(item => item.criterion) ?? [], [trial]);
  async function tryThem() {
    setTrying(true); setUntried(null);
    try {
      keeper.change(from => named(from, tried()));
      if (!await keeper.keep(true)) { setUntried(keeper.get().problem ?? "Your last changes are not stored yet, so they could not be tried."); return; }
      const now = keeper.get().task!;
      await vectorApi.requestSetupCheck(now.id, now.revision);
    } catch (failure) { setUntried(failure instanceof Error ? failure.message : "They could not be tried."); }
    finally { again(); setTrying(false); }
  }
  async function fix() {
    if (fixing) return;
    if (missing.length) { setAsked(true); setSays(`${count(missing.length, "thing is", "things are")} missing.`); goTo(missing[0].id); return; }
    setFixing(true); setRefusal(null);
    keeper.change(from => named(from, tried()));
    const problem = await keeper.fix();
    if (problem) { setRefusal(problem); setFixing(false); again(); return; }
    setStage("terms"); setTying(true); setSays("The text is fixed."); window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  async function remove() {
    setRemoving(true); setRefusal(null);
    const problem = await keeper.remove();
    if (problem) { setRefusal(problem); setRemoving(false); return; }
    // The page still shows it for a moment while the workspace comes in, so it goes when the page does.
    gone.current = true; stale(LISTS); go("/workspace", "open"); notify("The draft is deleted.");
  }

  const part: Part = { sheet, keeper, checks, environments, lost: possible.error && !able ? { error: possible.error, again: possible.again } : undefined, project: { choosing: choosingProject, left, choose: () => { keeper.forgive(); setLeft([]); setChoosingProject(true); } } }, stored = keeping === "saved" && Boolean(task);
  return (
    <main id="main" className="agreement">
      <header className="agreement-head"><Link className="back" to="/workspace" move="open" aria-label="Back to the workspace"><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.500 4.500L7 10L12.500 15.500" /></svg></Link>
        <div><h1 tabIndex={-1}>{fixed ? draft.title : "Write it as the others will read it."}</h1>
          <p>{fixed ? "Fixed. From now on nobody can change a word." : choosing ? <>Begin with {beginningsFor(checks).map((item, at, all) => <span key={item.id}>{at ? at === all.length - 1 ? " or " : ", " : ""}<button type="button" className="inline" aria-pressed={beginning?.id === item.id} onClick={() => { keeper.change(from => begun(from, item, environments)); soon("w-title"); }}>{item.name}</button></span>)}, or just write.</> : "It saves itself. Nobody else sees it before you fix it."}
            {!fixed && <> <span className="keeping" data-state={stored ? "stored" : undefined}>{stored ? "Stored" : keeping === "changed" || keeping === "saving" ? "Storing…" : ""}</span></>}</p></div></header>
      <Kept keeper={keeper} sheet={sheet} />
      <CourseMap box={map} id={task?.id ?? "new"} course={course} print={print} loose={!fixed} tying={tying} stage={stage} notes={fixed ? ["fixed", ...notesFor(draft, null).slice(1)].map((note, at) => at === 1 && draft.submissionDeadline ? `until ${shortDate(draft.submissionDeadline)}` : note) : notesFor(draft, draft.submissionDeadline ? shortDate(draft.submissionDeadline) : null)} reward={reward} funds="not paid in yet" onStage={to => { setStage(to); goTo(FIELD[to]); }} entry={null} onEntry={() => undefined} thread={null} />
      <p className="sr" role="status">{says}</p>
      <div className="panel" role="tabpanel" id="stage-panel" aria-labelledby={`tab-${stage}`}><div className="terms writing-page">
        <form className="sheet contract writing" data-fixed={fixed || undefined} onSubmit={event => event.preventDefault()} onFocus={event => { const to = event.target.closest<HTMLElement>("[data-stage]")?.dataset.stage as StageKey | undefined; if (to && to !== stage) setStage(to); }}>
          <Frozen value={fixed}><fieldset><legend className="sr">The text of the agreement</legend>
            <div data-stage="terms">
              <div className="contract-seal" data-loose={!fixed || undefined} data-tying={tying || undefined}>{print && <Seal print={print} size={116} wires={fixed ? 5 : 1} />}</div>
              <h2><Grow id="w-title" label="Title" data-first={!draft.title || undefined} value={draft.title ?? ""} maxLength={160} placeholder={hints?.title ?? "What do you need?"} onText={title => keeper.change({ title: title.replace(/\n/g, " ") })} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); document.getElementById("w-why")?.focus(); } }} /></h2>
              <Grow id="w-why" label="Why you need it" className="contract-why" value={draft.objective ?? ""} maxLength={8000} placeholder={hints?.why ?? "Why do you need it, and who will use it?"} onText={objective => keeper.change({ objective })} />
              <section><h3>Limits</h3><Grow id="w-limits" label="Limits" value={draft.scope ?? ""} maxLength={8000} placeholder={hints?.limits ?? "What must stay as it is? What may nobody do?"} onText={scope => keeper.change({ scope })} /></section>
            </div>
            <TheWork {...part} />
            <TheNeeds part={part} trial={trial} trying={trying} problem={untried} onTry={() => void tryThem()} />
            <WhoWins {...part} />
            <Disagree part={part} terms={terms} self={user?.id ?? ""} />
            <Pays part={part} terms={terms} />
          </fieldset></Frozen>
        </form>
        <aside className="terms-side">
          {fixed ? <section className="ask"><h3>Nobody can change it now</h3><p>Its seal is being tied.</p></section> : <>
            <section className="ask"><h3>{missing.length ? "Still missing" : "Nothing is missing"}</h3>
              {missing.length ? <ul className="gaps" data-asked={asked || undefined}>{missing.map((item, at) => <li key={`${item.id} ${at}`}><button type="button" onClick={() => goTo(item.id)}>{item.text}</button></li>)}</ul> : <p>From the moment you fix it, nobody can change a word. Not even you.</p>}
              <Button look={missing.length ? "quiet" : "main"} busy={fixing} onClick={() => void fix()}>{fixing ? "Fixing it…" : "Fix the text"}</Button><Problem text={refusal} /></section>
            <section><h3>Then</h3><p>{draft.primaryReviewerId || !terms.attestor ? "Two reviewers accept the text, you" : "You"} pay {pays} into escrow, and it opens{mode === "open" && draft.capacity ? ` with ${lower(placesText(draft.capacity))}` : ""}. Until then you can still withdraw it.</p><p>{whoReads(draft.work?.access, Boolean(task?.materials?.length), able?.publicBrowsing)}</p></section>
            {(task || !isUntouched(draft)) && <p><button type="button" className="inline" onClick={() => { setRefusal(null); setLeaving(true); }}>Delete this draft</button></p>}
          </>}
        </aside>
      </div></div>
      <ProjectTray open={choosingProject && !fixed} onClose={() => setChoosingProject(false)} keeper={keeper} sheet={sheet} onLeft={setLeft} />
      <Tray open={leaving && !fixed} onClose={() => setLeaving(false)} place="middle" title="Delete this draft?"><p>{task && (task.inputs.length > 0 || task.materials.length > 0) ? "The text and the files in it are gone then." : "The text is gone then."} Nobody else has seen it.</p><Problem text={refusal} /><div className="tray-actions"><Button look="main" busy={removing} onClick={() => void remove()}>Delete it</Button><Button onClick={() => setLeaving(false)}>Keep it</Button></div></Tray>
    </main>
  );
}
