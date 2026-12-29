import { useState, type TextareaHTMLAttributes } from "react";
import { Link } from "../router";
import { Button, Say } from "../ui/kit";

const EXAMPLES = ["Compares at least three lockers", "Names a price and a source for each", "Says which one to buy, and why"];

/** A field that is as high as its text, in every browser. */
const Grow = ({ className, value, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) => <div className={`grow-field ${className}`} data-text={`${value || rest.placeholder} `}><textarea rows={1} value={value} {...rest} /></div>;

/** A task is written on the paper that everybody signs up to later, so the sponsor sees what the others will see. */
export function Draft({ title, objective }: { id: string; title: string; objective: string }) {
  const [text, setText] = useState({ title, objective, deliver: "", reward: "", until: "" }), [needs, setNeeds] = useState<{ text: string; by: "person" | "vector" }[]>([]), [next, setNext] = useState("");
  const change = (name: keyof typeof text) => (event: { target: { value: string } }) => setText(from => ({ ...from, [name]: event.target.value }));
  const missing = [!text.objective.trim() && "why you need it", !text.deliver.trim() && "what to deliver", !needs.length && "one requirement", !Number(text.reward) && "what it pays", !text.until && "a deadline"].filter(Boolean) as string[];
  const add = (value: string) => { const clean = value.trim(); if (clean && !needs.some(item => item.text === clean)) setNeeds([...needs, { text: clean, by: "person" }]); setNext(""); };
  return (
    <>
      <header className="agreement-head"><div><p className="back"><Link to="/workspace" move="open">Your tasks</Link></p><Say first="Write it as others will read it." then={missing.length ? `Still missing: ${missing.join(", ")}.` : "Nothing is missing."} /></div></header>
      <div className="terms">
        <form className="sheet agreement-text writing" onSubmit={event => event.preventDefault()}>
          <label className="sr" htmlFor="d-title">Title</label><Grow id="d-title" className="write-title" value={text.title} maxLength={120} onChange={change("title")} />
          <label className="sr" htmlFor="d-why">Why you need it</label><Grow id="d-why" className="write-lead" value={text.objective} placeholder="Why do you need it, and who will use it?…" onChange={change("objective")} />
          <h2><label htmlFor="d-deliver">What to deliver</label></h2><input id="d-deliver" value={text.deliver} placeholder="A report of two or three pages, and a table with prices…" onChange={change("deliver")} />
          <h2 id="d-needs">How you recognise good work</h2>
          {needs.length > 0 && <ol className="needs">{needs.map((item, index) => <li key={item.text}><p>{item.text}</p><div className="who" role="group" aria-label={`Who checks: ${item.text}`}><button type="button" aria-pressed={item.by === "person"} onClick={() => setNeeds(needs.map((each, at) => at === index ? { ...each, by: "person" } : each))}>You decide</button><button type="button" aria-pressed={item.by === "vector"} onClick={() => setNeeds(needs.map((each, at) => at === index ? { ...each, by: "vector" } : each))}>Vector checks</button><button type="button" aria-label={`Remove: ${item.text}`} onClick={() => setNeeds(needs.filter((_, at) => at !== index))}>Remove</button></div></li>)}</ol>}
          <div className="write-line"><input aria-labelledby="d-needs" value={next} placeholder="Add one requirement that a stranger could check…" onChange={event => setNext(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); add(next); } }} /><Button onClick={() => add(next)}>Add</Button></div>
          {needs.length < 3 && <p className="write-ideas">For example: {EXAMPLES.filter(item => !needs.some(each => each.text === item)).map(item => <button key={item} type="button" className="inline" onClick={() => add(item)}>{item}</button>)}</p>}
          <h2>What it pays, and by when</h2>
          <div className="write-pays"><label><input inputMode="decimal" value={text.reward} placeholder="40" onChange={change("reward")} /><span>TEST for one result</span></label><label><span>Deliver by</span><input type="date" min="2026-12-30" value={text.until} onChange={change("until")} /></label></div>
        </form>
        <aside className="margin">
          <h2>What happens next</h2>
          <ol className="next"><li><strong>You fix the text.</strong> From then on nobody can change it, not even you.</li><li><strong>Two reviewers say yes.</strong> They decide only if somebody objects.</li><li><strong>You pay the reward into escrow.</strong> Only then the task opens, so everybody knows that the money is there.</li></ol>
          <p className="small">This prototype keeps the draft on this page and does not publish it.</p>
        </aside>
      </div>
    </>
  );
}
