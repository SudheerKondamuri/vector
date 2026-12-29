import { useMemo, useRef, useState } from "react";
import type { RewardDisplay } from "@/lib/app-data/types";
import { usePerson, useStore } from "../data";
import { count, date, day, lower, rowsOf, shortDate, time, type Row } from "../lib/say";
import { go, Link } from "../router";
import { useWidth } from "../ui/cords";
import { Button, Copy } from "../ui/kit";
import { Seal } from "../ui/seal";
import { Offline } from "./fresh";

/** Every hairline of the drawing is this much money, so that a thick bundle is a large sum. */
const UNIT = 5;
interface Item { row: Row; sum: number; lines: number; state: "paid" | "held" | "ruling" | "unpaid"; when: string | null }
const plain = (value: number) => value.toLocaleString("en-GB", { maximumFractionDigits: 2 }), worth = (reward: RewardDisplay | null) => reward ? Number(reward.atomic) / 10 ** reward.decimals : 0;

/** Where the money comes from, which agreement holds it, and when it can move. */
function Flow({ items, source, target }: { items: Item[]; source: [string, string]; target: (item: Item[]) => string }) {
  const box = useRef<HTMLDivElement>(null), width = useWidth(box), [lit, setLit] = useState<string | null>(null);
  const groups = useMemo(() => { const by = new Map<string, Item[]>(); for (const item of items) if (item.state !== "unpaid") { const key = item.state === "paid" ? "paid" : item.when!.slice(0, 10); by.set(key, [...by.get(key) ?? [], item]); } return [...by.entries()].sort(([a], [b]) => a === "paid" ? -1 : b === "paid" ? 1 : a.localeCompare(b)); }, [items]);
  const order = [...groups.flatMap(([, list]) => list), ...items.filter(item => item.state === "unpaid")], step = 2.6, tight = 1.5, gap = 33;
  const bands = new Map<string, number>(); let y = 30;
  for (const item of order) { bands.set(item.row.id, y); y += item.lines * step + gap; }
  const close = width < 1160, begins = close ? 128 : 166, stops = width - (close ? 232 : 290), across = stops - begins;
  const height = y - gap + 14, x = [begins, begins + across * (close ? .19 : .28), begins + across * (close ? .82 : .74), stops], held = order.filter(item => item.state !== "unpaid"), total = held.reduce((sum, item) => sum + item.lines, 0);
  const ends = new Map<string, number>(); let at = 30; const free = Math.max(20, (height - 44 - total * tight) / Math.max(1, groups.length - 1));
  for (const [key, list] of groups) { ends.set(key, at); at += list.reduce((sum, item) => sum + item.lines, 0) * tight + free; }
  const curve = (x0: number, y0: number, x1: number, y1: number) => { const reach = (x1 - x0) * .52; return `C${(x0 + reach).toFixed(1)} ${y0.toFixed(1)} ${(x1 - reach).toFixed(1)} ${y1.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`; };
  let used = 0; const top = (height - (total + items.filter(item => item.state === "unpaid").reduce((sum, item) => sum + item.lines, 0)) * tight) / 2;
  return (
    <div ref={box} className="flow" style={{ height }}>
      {width > 0 && <><svg width={width} height={height} aria-hidden="true">{order.map(item => {
        const group = groups.find(([, list]) => list.includes(item)), before = group ? group[1].slice(0, group[1].indexOf(item)).reduce((sum, each) => sum + each.lines, 0) : 0, begin = used; used += item.lines;
        return <g key={item.row.id} data-state={item.state} data-dim={(lit && lit !== item.row.id) || undefined} data-lit={lit === item.row.id || undefined}>{Array.from({ length: item.lines }, (_, index) => {
          const from = top + (begin + index) * tight, mid = bands.get(item.row.id)! + index * step, end = group ? ends.get(group[0])! + (before + index) * tight : 0;
          return <path key={index} pathLength={item.state === "unpaid" ? undefined : 1} d={`M${x[0]} ${from.toFixed(1)}${curve(x[0], from, x[1], mid)}H${x[2].toFixed(1)}${group ? curve(x[2], mid, x[3], end) : ""}`} />;
        })}{group && <rect x={x[3] - 2} y={ends.get(group[0])! + before * tight - 2} width="4" height={item.lines * tight + 3} rx="2" />}</g>;
      })}</svg>
        <p className="flow-from" style={{ top: height / 2 }}><strong>{source[0]}</strong><span>{source[1]}</span></p>
        {order.map(item => <Link key={item.row.id} className="flow-name" to={`/agreements/${item.row.id}/payout`} move="open" style={{ left: x[1], width: x[2] - x[1], top: bands.get(item.row.id)! - 26, height: item.lines * step + 28 }} data-dim={(lit && lit !== item.row.id) || undefined} onMouseEnter={() => setLit(item.row.id)} onMouseLeave={() => setLit(null)} onFocus={() => setLit(item.row.id)} onBlur={() => setLit(null)}><span>{item.row.title}</span><b>{plain(item.sum)}</b></Link>)}
        {groups.map(([key, list]) => <p key={key} className="flow-when" data-state={list[0].state} data-dim={(lit && !list.some(item => item.row.id === lit)) || undefined} style={{ left: x[3] + 20, top: ends.get(key)! - 5 }}><strong>{plain(list.reduce((sum, item) => sum + item.sum, 0))} <small>{list[0].row.reward?.symbol}</small></strong><span>{target(list)}</span></p>)}</>}
    </div>
  );
}

/** The same for a narrow window: what moves, one date after the other. */
const Dates = ({ items, target }: { items: Item[]; target: (item: Item[]) => string }) => <ol className="flow-list">{items.map(item => <li key={item.row.id} data-state={item.state}><Link to={`/agreements/${item.row.id}/payout`} move="open"><svg width="30" height={Math.max(4, item.lines * 2.6)} aria-hidden="true">{Array.from({ length: item.lines }, (_, index) => <path key={index} d={`M0 ${index * 2.6 + 1}H30`} />)}</svg><span><strong>{item.row.title}</strong><span>{item.state === "unpaid" ? "Not paid in yet" : target([item])}</span></span><b>{plain(item.sum)}</b></Link></li>)}</ol>;

const EVENTS: Record<string, string> = { funded: "Paid into escrow", paid: "Paid to the winner", refunded: "Paid back to the sponsor" };
interface Entry { id: string; title: string; seal: string | null; event: string; at: string; hash: string; sum: number; symbol: string }

/** Money: what is in escrow, what it waits for, and every transaction so far. */
export function MoneyPage() {
  const store = useStore(), person = usePerson(), rows = useMemo(() => store.view === "ready" || store.view === "many" ? rowsOf(person, { ...store, view: "ready" }) : [], [person, store]);
  const items = useMemo(() => rows.filter(row => row.reward && row.phase !== "draft" && person.settlements[row.id]).map((row): Item => {
    const settlement = person.settlements[row.id], paid = settlement.history.some(item => item.event === "paid"), funded = settlement.history.some(item => item.event === "funded"), sum = worth(row.reward);
    return { row, sum, lines: Math.max(1, Math.round(sum / UNIT)), state: paid ? "paid" : !funded ? "unpaid" : row.phase === "primary-review" ? "ruling" : "held", when: row.dates?.payout || null };
  }).sort((a, b) => Number(a.state === "unpaid") - Number(b.state === "unpaid") || (a.state === "paid" ? -1 : b.state === "paid" ? 1 : (a.when ?? "").localeCompare(b.when ?? ""))), [rows, person]);
  const entries = useMemo(() => items.flatMap(({ row, sum }) => person.settlements[row.id].history.map((item): Entry => ({ id: row.id, title: row.title, seal: row.seal, event: item.event, at: item.observedAt, hash: item.txHash, sum, symbol: row.reward!.symbol }))).sort((a, b) => b.at.localeCompare(a.at)), [items, person]);
  if (store.view === "offline") return <main id="main"><Offline what="The money could not be loaded." /></main>;
  if (store.view === "loading") return <main id="main" className="money-page"><div className="loading" role="status"><span className="sr">Loading</span><i className="bone" style={{ width: "44%", height: 44, marginTop: 34 }} /><i className="bone" style={{ height: 380, marginTop: 40 }} /></div></main>;
  const sponsor = items.some(item => item.row.role === "sponsor") || store.who === "sponsor", reviewer = !sponsor && items.every(item => item.row.role === "reviewer"), sum = (state: Item["state"][]) => items.filter(item => state.includes(item.state)).reduce((all, item) => all + item.sum, 0), symbol = items[0]?.row.reward?.symbol ?? "TEST";
  if (!items.length) return <main id="main"><section className="calm"><h1 tabIndex={-1}>No money has moved yet. <span>Vector never holds it.</span></h1><p>When you give work, the reward goes from your wallet into an escrow contract. From there it goes to the winner, or back to you if nobody wins. This page then shows where every part of it is.</p><Way /></section></main>;
  const target = (list: Item[]) => { const [first] = list, one = list.length === 1; return first.state === "paid" ? `paid out ${day(person.settlements[first.row.id].history.find(item => item.event === "paid")!.observedAt)}` : first.state === "ruling" ? `after the ruling, by ${date(first.when!)}` : `from ${date(first.when!)}, to the ${one ? "winner" : `winners of ${lower(count(list.length, "agreement"))}`}`; };
  const held = items.filter(item => item.state === "held" || item.state === "ruling").length, address = person.account.wallet?.address;
  function save() {
    const cell = (text: string | number) => `"${String(text).replace(/"/g, '""')}"`, link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([[["Date", "What", "Agreement", "Amount", "Currency", "Transaction"], ...entries.map(item => [item.at, EVENTS[item.event] ?? item.event, item.title, item.sum, item.symbol, item.hash])].map(line => line.map(cell).join(",")).join("\r\n")], { type: "text/csv" })); link.download = "vector-transactions.csv"; link.click(); window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return (
    <main id="main" className="money-page">
      <header className="money-head"><h1 tabIndex={-1}><b>{plain(sum(["held", "ruling"]))} {symbol}</b> {sponsor ? `of yours are in escrow for ${lower(count(held, "agreement"))}.` : reviewer ? `are in escrow in ${lower(count(held, "agreement"))} that you review.` : `are in escrow for work that you delivered.`}</h1>
        <p>{sponsor ? `${sum(["paid"]) ? `${plain(sum(["paid"]))} were paid out so far. ` : ""}${sum(["unpaid"]) ? `${plain(sum(["unpaid"]))} are not paid in yet. ` : ""}Nobody can take the money out alone, neither you nor Vector.` : reviewer ? "Reviewing earns you nothing and costs you nothing, so that you have no side. You only see where the money is." : "It goes to the winner of each agreement, straight to the wallet that was linked when the place was taken."}</p></header>
      <Flow items={items} source={sponsor ? ["Your wallet", address ? `${address.slice(0, 6)}…${address.slice(-4)}` : "not linked"] : ["The sponsors", "paid before the start"]} target={target} />
      <Dates items={items} target={target} />
      <p className="flow-scale"><svg width="28" height="3" aria-hidden="true"><path d="M0 1.500H28" /></svg>One line is {UNIT} {symbol}.</p>
      <section className="ledger"><header><h2>Every transaction</h2><Button onClick={save}>Download as a table</Button></header>
        <table><thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col">Agreement</th><th scope="col" data-num="">{symbol}</th><th scope="col">Transaction</th></tr></thead>
          <tbody>{entries.map(item => <tr key={item.hash + item.event} data-event={item.event}><td><time dateTime={item.at}>{shortDate(item.at)}, {time(item.at)}</time></td><td>{EVENTS[item.event] ?? item.event}</td><td><button type="button" onClick={() => go(`/agreements/${item.id}/payout`, "open")}><Seal print={item.seal} size={26} />{item.title}</button></td><td data-num="">{plain(item.sum)}</td><td><span className="proof-print"><code title={item.hash}>{item.hash.slice(0, 10)}…{item.hash.slice(-4)}</code><Copy value={item.hash} label="Copy" /></span></td></tr>)}</tbody></table></section>
    </main>
  );
}

/** The way that every reward takes, before the first one exists. */
const Way = () => <div className="way" aria-hidden="true"><svg viewBox="0 0 1000 90" preserveAspectRatio="none">{[0, 1, 2, 3, 4, 5].map(index => <path key={index} d={`M0 ${38 + index * 3}H440C${560} ${38 + index * 3} ${600} ${index < 3 ? 14 + index * 3 : 66 + index * 3} ${720} ${index < 3 ? 14 + index * 3 : 66 + index * 3}H1000`} />)}</svg><span>Your wallet</span><span>Escrow</span><span>The winner</span><span>Or back to you</span></div>;
