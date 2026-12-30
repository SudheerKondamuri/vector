import { useContext, type KeyboardEvent } from "react";
import { PERSON } from "@/lib/app-data/course";
import type { SetupCheck, SetupOutcome } from "@/lib/app-data/types";
import { fileTitle } from "@/lib/app-data/judge";
import { lower } from "@/lib/app-data/words";
import { checksFor, newNeed, runsCommands, settingsFor, type Need } from "@/lib/app-data/writing";
import { Code } from "../../ui/code";
import { Button, Frozen, Pick } from "../../ui/kit";
import { Failed } from "../../ui/sheet";
import { Mark, Problem } from "../stages/shared";
import { Drop, Grow } from "./fields";
import { CheckSettings } from "./settings";
import { soon, type Part } from "./work";

/** The requirements. Each is a sentence that a stranger could check, and under it stands who checks it. */
export function TheNeeds({ part, trial, trying, problem, onTry }: { part: Part; /** How the checks did on the project. */ trial: SetupCheck | null; trying: boolean; problem: string | null; onTry: () => void }) {
  const { sheet: { draft }, keeper, checks, environments } = part, { criteria = [], deliverables = [] } = draft, still = useContext(Frozen);
  const set = (id: string, change: Partial<Need>) => keeper.change(from => ({ ...from, criteria: (from.criteria ?? []).map(item => item.id === id ? { ...item, ...change } : item) }));
  const add = (after = criteria.length - 1) => { const next = newNeed(draft); keeper.change(from => ({ ...from, criteria: (from.criteria ?? []).toSpliced(after + 1, 0, next) })); soon(`w-need-${next.id}`); };
  const drop = (id: string) => { const at = criteria.findIndex(item => item.id === id), next = criteria[at - 1] ?? criteria[at + 1]; keeper.change(from => ({ ...from, criteria: (from.criteria ?? []).filter(item => item.id !== id) })); soon(next ? `w-need-${next.id}` : "w-need-new"); };
  const keys = (event: KeyboardEvent<HTMLTextAreaElement>, item: Need, at: number) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); if (item.description.trim()) add(at); } else if (event.key === "Backspace" && !item.description) { event.preventDefault(); drop(item.id); }
  };
  const kind = (name: string) => deliverables.find(item => item.name === name)?.format;
  return (
    <section data-stage="checks" id="w-needs" tabIndex={-1}><h3>What good work is</h3><div>
      <ol className="contract-needs">{criteria.map((item, at) => { const format = kind(item.deliverable); return /* By its place: its name changes when the checks are tried, and what somebody opened has to stay open then. */ <li key={at} data-person={item.method === PERSON || undefined}>
        <Grow id={`w-need-${item.id}`} label={`Requirement ${at + 1}`} value={item.description} maxLength={2000} placeholder="Something that a stranger could check" onText={text => set(item.id, { description: text.replace(/\n/g, " ") })} onKeyDown={event => keys(event, item, at)} />
        <div className="by">{deliverables.length > 1 && <>About <Pick label={`What requirement ${at + 1} is about`} value={item.deliverable} options={Object.fromEntries(deliverables.map(each => [each.name, each.format === "change-set" ? "the changed files" : each.name]))} onChange={name => set(item.id, { deliverable: name })} />: </>}
          <Pick id={`w-need-${item.id}-by`} label={`Who checks requirement ${at + 1}`} value={item.method as string} options={still ? checksFor(undefined, checks, item.method) : checksFor(format, checks, item.method)} onChange={method => set(item.id, { method: method as Need["method"], config: settingsFor(method, environments, format === "change-set") })} />
          <CheckSettings key={item.method} part={part} need={item} format={format} /></div>
        <Drop label={`Remove requirement ${at + 1}`} onClick={() => drop(item.id)} />
      </li>; })}</ol>
      {!still && part.lost && <div className="w-lost"><p>Which checks Vector can do by itself could not be loaded. Until then, only you can judge.</p><Failed {...part.lost} /></div>}
      {!still && criteria.length < 20 && <button type="button" id="w-need-new" className="add" onClick={() => add()}>{criteria.length ? "Add another one" : "Add the first requirement"}</button>}
      {!still && criteria.some(item => runsCommands(item.method)) && <Try part={part} trial={trial} trying={trying} problem={problem} onTry={onTry} />}
    </div></section>
  );
}

const outcome = ({ status }: SetupOutcome) => status === "passed" ? "passes on the project as it is" : status === "failed" ? "fails on the project as it is, and the work has to change that" : "could not run";
/**
 * Checks that run commands are tried on the project as it is, exactly as they will run on what comes in. So nobody finds out with the first
 * delivery that they never worked, and it shows whether they fail until the work is done.
 */
function Try({ part, trial, trying, problem, onTry }: { part: Part; trial: SetupCheck | null; trying: boolean; problem: string | null; onTry: () => void }) {
  const { criteria = [], deliverables = [] } = part.sheet.draft, state = trial?.state ?? "needed", runs = trying || state === "queued" || state === "running", done = !runs && state === "done" ? trial : null, wrong = Boolean(done?.problems.length);
  const title = (id: string) => { const need = criteria.find(item => item.id === id); return need?.description.trim() || (need ? lower(fileTitle(deliverables.find(item => item.name === need.deliverable) ?? { name: need.deliverable, format: "" })) : id); };
  return (
    <div className="try" id="w-try" tabIndex={-1} data-state={runs ? "runs" : done ? wrong ? "wrong" : "works" : undefined}>
      <h4>{runs ? "Vector tries the checks" : done ? wrong ? "A check does not work yet" : "The checks work" : "Try the checks first"}</h4>
      <p role="status">{runs ? state === "running" ? "They run on your project now. You can go on writing." : "They run as soon as the verifier is free. You can go on writing."
        : done ? wrong ? "Change it, and try again." : "They ran on your project as it is, and they will run in the same way on everything that comes in." : "Vector runs them on your project as it is now. That shows whether they work, and whether they fail until the work is done."}</p>
      {done?.problems.map(text => <p key={text} className="problem">{text}</p>)}
      {done?.notices.map(text => <p key={text} className="aside-note">{text}</p>)}
      {done && done.results.length > 0 && <ul className="tried">{done.results.map(({ criterion, baseline, example }) => {
        const lines = done.logs.filter(line => line.startsWith(`${criterion}: `)).map(line => line.slice(criterion.length + 2)).filter(line => !line.startsWith("sandbox: "));
        return <li key={criterion}>{baseline && <Mark status={baseline.status === "passed" ? "passed" : "waiting"} />}<div><p>“{title(criterion)}” {baseline && `${outcome(baseline)}. ${baseline.summary}`}</p>{example && <p>{example.status === "passed" ? "Your program gives the example a score." : "Your program does not give the example a score."} {example.summary}</p>}
          {lines.length > 0 && <details className="more"><summary>What it printed</summary><Code value={lines.join("\n")} label={`What ${title(criterion)} printed`} /></details>}</div></li>; })}</ul>}
      <Problem text={problem} />
      <Button busy={runs} onClick={() => { if (!runs) onTry(); }}>{runs ? "They are being tried…" : done ? "Try them again" : "Try the checks"}</Button>
    </div>
  );
}
