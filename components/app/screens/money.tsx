import { useCallback, useMemo, useRef, useState, type CSSProperties } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { useLive } from "@/lib/app-data/live";
import { didWhat, drawingOf, inEscrow, piecesOf, plain, says, shown, sideOf, STEP, sumOf, tableOf, TIGHT, type Piece } from "@/lib/app-data/money";
import type { AcceptedWork, MoneyEntry, RewardDisplay } from "@/lib/app-data/types";
import { artifactUrl } from "@/lib/app-data/work";
import { count, day, lower, shortDate, size, time } from "@/lib/app-data/words";
import { useVectorApp } from "../app-provider";
import { useLists } from "../lists";
import { go, Link, useTitle } from "../route";
import { useWidth } from "../ui/cords";
import { Button } from "../ui/kit";
import { Seal } from "../ui/seal";
import { Failed } from "../ui/sheet";
import { Transaction } from "../ui/transaction";
import { shortAddress } from "../ui/wallet";
import { Offline } from "./states";

type Token = Pick<RewardDisplay, "symbol" | "decimals">;
const keyOf = (entry: MoneyEntry) => `${entry.taskId} ${entry.event} ${entry.transactionHash}`, payout = (piece: Piece) => piece.more ? "/workspace" : `/agreements/${piece.id}/${piece.state === "unpaid" ? "terms" : "payout"}`;
const Act = ({ piece }: { piece: Piece }) => piece.act && <Link className="flow-act" to={piece.act.to} move="open" data-turn={piece.act.expected || undefined}>{piece.act.text}</Link>;

/** Where the money comes from, which agreement holds it, and when it can move. */
function Flow({ pieces, token, from, now }: { pieces: Piece[]; token: Token; from: Record<"yours" | "others", [string, string]>; now: number }) {
  const box = useRef<HTMLDivElement>(null), width = useWidth(box), [lit, setLit] = useState<string | null>(null), { height, bands, goals, sources } = useMemo(() => drawingOf(pieces), [pieces]);
  const close = width < 1160, begins = close ? 128 : 166, stops = width - (close ? 232 : 290), across = stops - begins, x = [begins, begins + across * (close ? .19 : .28), begins + across * (close ? .82 : .74), stops];
  const curve = (x0: number, y0: number, x1: number, y1: number) => { const reach = (x1 - x0) * .52; return `C${(x0 + reach).toFixed(1)} ${y0.toFixed(1)} ${(x1 - reach).toFixed(1)} ${y1.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`; };
  const dim = (ids: string[]) => (lit && !ids.includes(lit)) || undefined;
  return (
    <div ref={box} className="flow" style={{ height }}>
      {width > 0 && <><svg width={width} height={height} aria-hidden="true">{bands.map(({ piece, lines, y, from: start, to }) => <g key={piece.id} data-state={piece.state} data-dim={dim([piece.id])} data-lit={lit === piece.id || undefined}>{Array.from({ length: lines }, (_, index) =>
        <path key={index} pathLength={to === null ? undefined : 1} d={`M${x[0]} ${(start + index * TIGHT).toFixed(1)}${curve(x[0], start + index * TIGHT, x[1], y + index * STEP)}H${x[2].toFixed(1)}${to === null ? "" : curve(x[2], y + index * STEP, x[3], to + index * TIGHT)}`} />)}
        {to !== null && <rect x={x[3] - 2} y={to - 2} width="4" height={lines * TIGHT + 3} rx="2" />}</g>)}</svg>
        {sources.map(({ side, y }) => <p key={side} className="flow-from" style={{ top: y }}><strong>{from[side][0]}</strong><span>{from[side][1]}</span></p>)}
        {bands.map(({ piece, lines, y }) => <Link key={piece.id} className="flow-name" to={payout(piece)} move="open" style={{ left: x[1], width: x[2] - x[1], top: y - 26, height: lines * STEP + 28 }} data-dim={dim([piece.id])} onMouseEnter={() => setLit(piece.id)} onMouseLeave={() => setLit(null)} onFocus={() => setLit(piece.id)} onBlur={() => setLit(null)}>
          <span>{piece.title}</span><b>{plain(piece.amount, token)}<span className="sr"> {token.symbol}, {says([piece], now)}</span></b></Link>)}
        {goals.map(goal => <div key={goal.key} className="flow-when" data-state={goal.pieces[0].state} data-dim={dim(goal.pieces.map(piece => piece.id))} style={{ left: x[3] + 20, top: goal.y - 5 }}><p aria-hidden="true"><strong>{plain(sumOf(goal.pieces), token)} <small>{token.symbol}</small></strong><span>{says(goal.pieces, now)}</span></p><Act piece={goal.pieces[0]} /></div>)}</>}
    </div>
  );
}

/** The same for a narrow window: one reward after the other. */
function Parts({ pieces, token, now }: { pieces: Piece[]; token: Token; now: number }) {
  const { bands } = useMemo(() => drawingOf(pieces), [pieces]);
  return <ol className="flow-list">{bands.map(({ piece, lines }) => <li key={piece.id} data-state={piece.state}><Link to={payout(piece)} move="open"><svg width="30" height={Math.max(4, lines * STEP)} aria-hidden="true">{Array.from({ length: lines }, (_, index) => <path key={index} d={`M0 ${index * STEP + 1}H30`} />)}</svg><span><strong>{piece.title}</strong><span>{says([piece], now)}</span></span><b>{plain(piece.amount, token)}</b></Link><Act piece={piece} /></li>)}</ol>;
}

/** What was accepted and paid for, with the files as they were checked. */
function Kept({ work, incomplete }: { work: AcceptedWork[]; incomplete: boolean }) {
  const parts = [["What you got for it", work.filter(item => item.role === "sponsor")], ["What you were paid for", work.filter(item => item.role === "participant")]] as const;
  return <>{parts.map(([title, items]) => items.length > 0 && (
    <section key={title} className="kept"><h2>{title}</h2>
      <ul>{items.map(item => <Work key={item.submissionId} item={item} />)}</ul>
      {incomplete && <p className="small">Older work is not listed here. You find it in its agreement.</p>}
    </section>
  ))}</>;
}
function Work({ item }: { item: AcceptedWork }) {
  const short = item.submissionId.slice(0, 8);
  return (
    <li>
      <Seal print={item.manifestHash} size={34} />
      <div className="kept-what"><h3><Link to={`/agreements/${item.taskId}/payout`} move="open">{item.title}</Link></h3>
        <p>{item.participant ? `From ${item.participant}. ` : ""}Paid {plain(BigInt(item.reward.atomic), item.reward)} {item.reward.symbol}, seen {day(item.recordedAt)}.{item.followUps.length > 0 && <> It goes on in {item.followUps.map((next, at) => <span key={next.taskId}>{at > 0 && ", "}<Link className="inline" to={`/agreements/${next.taskId}`} move="open">{next.title || "an untitled draft"}</Link></span>)}.</>}</p></div>
      <ul className="kept-files">{item.deliverables.map(({ name, sizeBytes, change }) => change
        ? <li key={name}><a href={artifactUrl(item.submissionId, name, { view: "repository" })} download={`repository-${short}.tar`} aria-label={`Download the whole project of ${item.title}`}><Down />The whole project</a><a href={artifactUrl(item.submissionId, name)} download={`changes-${short}.tar`} aria-label={`Download only the changes of ${item.title}`}><Down />Only the changes</a></li>
        : <li key={name}><a href={artifactUrl(item.submissionId, name)} download={name} aria-label={`Download ${name} of ${item.title}`}><Down />{name}<small>{size(sizeBytes)}</small></a></li>)}</ul>
    </li>
  );
}
const Down = () => <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.500V13M5.800 9L10 13.200L14.200 9M4 16.500H16" /></svg>;

/** Every transaction that Vector has seen. Older ones are asked for when somebody wants them. */
function Ledger({ entries, next, onMore, wonOf }: { entries: MoneyEntry[]; next: string | null; onMore: () => Promise<unknown>; wonOf: (entry: MoneyEntry) => boolean | undefined }) {
  const { notify } = useVectorApp(), [busy, setBusy] = useState<"more" | "save" | null>(null);
  const run = (name: "more" | "save", what: () => Promise<unknown>) => { setBusy(name); void what().catch(error => notify(error instanceof Error ? error.message : "That did not work.", "fail")).finally(() => setBusy(null)); };
  async function save() {
    const all: MoneyEntry[] = [], had = new Set<string>();
    for (let cursor: string | null = null, first = true; first || cursor; first = false) {
      const page: Awaited<ReturnType<typeof vectorApi.listTransactions>> = await vectorApi.listTransactions({ cursor, limit: 100 });
      for (const entry of page.transactions) if (!had.has(keyOf(entry))) { had.add(keyOf(entry)); all.push(entry); }
      cursor = page.nextCursor;
    }
    const link = document.createElement("a"); link.href = URL.createObjectURL(new Blob([tableOf(all.map(entry => ({ ...entry, what: didWhat(entry, wonOf(entry)) })))], { type: "text/csv" }));
    link.download = "vector-transactions.csv"; link.click(); window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return (
    <section className="ledger"><header><h2>Every transaction</h2><Button busy={busy === "save"} disabled={busy !== null} onClick={() => run("save", save)}>Download as a table</Button></header>
      <table><thead><tr><th scope="col">Seen by Vector</th><th scope="col">What</th><th scope="col">Agreement</th><th scope="col" data-num="">Amount in {entries[0].reward.symbol}</th><th scope="col">Transaction</th></tr></thead>
        <tbody>{entries.map(entry => <tr key={keyOf(entry)} data-event={entry.event}><td><time dateTime={entry.recordedAt}>{shortDate(entry.recordedAt)}, {time(entry.recordedAt)}</time></td><td>{didWhat(entry, wonOf(entry))}</td>
          <td><Link to={`/agreements/${entry.taskId}/payout`} move="open"><Seal print={entry.manifestHash} size={26} />{entry.title}</Link></td><td data-num="">{plain(BigInt(entry.reward.atomic), entry.reward)}</td><td><Transaction hash={entry.transactionHash} chainId={entry.chainId} /></td></tr>)}</tbody></table>
      {next && <div className="choices"><Button busy={busy === "more"} disabled={busy !== null} onClick={() => run("more", onMore)}>Show earlier ones</Button></div>}
    </section>
  );
}

/** The way that every reward takes, before the first one exists. */
const Way = () => <div className="way" role="img" aria-label="The reward goes from your wallet into escrow, and from there to the winner or back to you."><svg viewBox="0 0 1000 90" preserveAspectRatio="none">{[0, 1, 2, 3, 4, 5].map(index => <path key={index} d={`M0 ${38 + index * 3}H440C${560} ${38 + index * 3} ${600} ${index < 3 ? 14 + index * 3 : 66 + index * 3} ${720} ${index < 3 ? 14 + index * 3 : 66 + index * 3}H1000`} />)}</svg><span>Your wallet</span><span>Escrow</span><span>The winner</span><span>Or back to you</span></div>;
const Loading = () => <main id="main" className="money-page"><div className="loading" role="status"><span className="sr">Loading the money</span><i className="bone" style={{ width: "44%", height: 44, marginTop: 34 }} /><i className="bone" style={{ width: "30%", height: 44, marginTop: 8 }} /><div className="flow-bones" aria-hidden="true">{[58, 74, 46, 66].map((width, at) => <i key={at} className="bone" style={{ "--at": `${width}%` } as CSSProperties} />)}</div></div></main>;

/** Money: what is in escrow, what it waits for, what it bought, and every transaction so far. */
export default function MoneyPage() {
  useTitle("Money");
  const lists = useLists({ every: 30_000 }), { wallet } = useVectorApp(), { rows, now } = lists;
  const moved = useLive("money", () => vectorApi.listTransactions({ limit: 100 }), { every: 30_000 }), kept = useLive("accepted", () => vectorApi.listAcceptedWork(), { fresh: 30_000 }), [older, setOlder] = useState<{ entries: MoneyEntry[]; next: string | null } | null>(null);
  const entries = useMemo(() => [...new Map([...moved.data?.transactions ?? [], ...older?.entries ?? []].map(entry => [keyOf(entry), entry])).values()], [moved.data, older]), next = older ? older.next : moved.data?.nextCursor ?? null;
  const pieces = useMemo(() => rows ? piecesOf(rows, entries) : [], [rows, entries]), drawn = useMemo(() => shown(pieces, now), [pieces, now]);
  const wins = useMemo(() => new Set([...pieces.filter(piece => piece.own).map(piece => piece.id), ...(kept.data?.work ?? []).filter(item => item.role === "participant").map(item => item.taskId)]), [pieces, kept.data]);
  const wonOf = useCallback((entry: MoneyEntry) => entry.role !== "participant" || entry.event !== "paid" ? undefined : wins.has(entry.taskId) ? true : pieces.some(piece => piece.id === entry.taskId) ? false : undefined, [wins, pieces]);
  const again = () => Promise.all([lists.again(), moved.again(), kept.again()]), error = lists.error ?? moved.error;
  if (!rows || !moved.data) return error ? <main id="main"><Offline what="The money could not be loaded." retry={again} /></main> : <Loading />;
  if (!pieces.length && !entries.length) return <main id="main"><section className="calm"><h1 tabIndex={-1}>No money has moved yet. <span>Vector never holds it.</span></h1><p>When you give work, the reward goes from your wallet into an escrow contract. From there it goes to the winner, or back to you if nobody wins. This page then shows where every part of it is.</p><Way /><div className="lead-act"><Button look="main" onClick={() => go("/agreements/new", "open")}>Write an agreement</Button><Button onClick={() => go("/explore")}>Find open work</Button></div></section></main>;

  const token: Token = rows.find(row => row.reward)?.reward ?? entries[0].reward, sum = (which: (piece: Piece) => boolean) => sumOf(pieces.filter(which)), money = (value: bigint) => `${plain(value, token)} ${token.symbol}`, zero = BigInt(0);
  const yours = pieces.filter(piece => sideOf(piece.role) === "yours"), others = pieces.filter(piece => sideOf(piece.role) === "others" && inEscrow(piece)), mine = yours.filter(inEscrow), paid = sum(piece => piece.role === "sponsor" && piece.state === "paid"), back = sum(piece => piece.role === "sponsor" && piece.state === "returned"), due = sum(piece => piece.state === "unpaid"), earned = sum(piece => piece.own);
  const work = others.filter(piece => piece.role === "participant").length, review = others.length - work, doing = work && review ? "you work on or review" : work ? "you work on" : "you review", sponsor = yours.length > 0, { unit } = drawingOf(drawn), former = wallet?.former.length ?? 0;
  return (
    <main id="main" className="money-page">
      <header className="money-head"><h1 tabIndex={-1}>{mine.length ? <><b>{money(sumOf(mine))}</b> of yours are in escrow for {lower(count(mine.length, "agreement"))}.</> : others.length && !sponsor ? <><b>{money(sumOf(others))}</b> are in escrow in {lower(count(others.length, "agreement"))} that {doing}.</> : <>Nothing of yours <b>is in escrow</b> now.</>}</h1>
        <p>{[paid > zero && `${money(paid)} were paid out so far.`, back > zero && `${money(back)} came back to you.`, due > zero && `${money(due)} are not paid in yet.`, earned > zero && `You were paid ${money(earned)} so far.`,
          mine.length > 0 && "Nobody can take the money out alone, neither you nor Vector. If nobody wins, it comes back to you.", sponsor && others.length > 0 && `Another ${money(sumOf(others))} are in escrow in ${lower(count(others.length, "agreement"))} that ${doing}.`,
          work > 0 && "The reward goes to the winner of each agreement, straight to the wallet that was linked when the place was taken.", review > 0 && !work && !sponsor && "Reviewing earns you nothing and costs you nothing, so that you have no side. You only see where the money is."].filter(Boolean).join(" ")}</p></header>
      {drawn.length > 0 && <><Flow pieces={drawn} token={token} now={now} from={{ yours: [former ? "Your wallets" : "Your wallet", former ? "" : wallet?.address ? shortAddress(wallet.address) : wallet ? "not linked yet" : ""], others: ["The sponsors", "paid in before the start"] }} />
        <Parts pieces={drawn} token={token} now={now} />
        <p className="flow-scale"><svg width="28" height="3" aria-hidden="true"><path d="M0 1.500H28" /></svg>One line is {money(unit)}.</p></>}
      {kept.data ? <Kept {...kept.data} /> : Boolean(kept.error) && <section className="kept"><h2>What was delivered</h2><Failed error={kept.error} again={kept.again} /></section>}
      {entries.length > 0 && <Ledger entries={entries} next={next} wonOf={wonOf} onMore={async () => { const page = await vectorApi.listTransactions({ cursor: next, limit: 100 }); setOlder(before => ({ entries: [...before?.entries ?? [], ...page.transactions], next: page.nextCursor })); }} />}
    </main>
  );
}
