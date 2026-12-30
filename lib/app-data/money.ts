/**
 * Where the money of an account is: what each reward does, how much that is together, and where the lines of the picture run. Amounts are
 * added up in the smallest unit of the token, so that nothing is ever rounded.
 */
import { formatAmount, type Phase } from "../competitive/lifecycle.ts";
import { hrefOf, verbOf, type Row } from "./board.ts";
import type { MoneyEntry, RewardDisplay, TaskRole } from "./types";
import { count, date, day, lower } from "./words.ts";

/** `ready`: it can move now, and only a transaction is missing. `ruling`: people have to decide first. */
export type PieceState = "paid" | "returned" | "ready" | "ruling" | "held" | "unpaid";
export interface Piece {
  id: string; title: string; role: TaskRole; phase: Phase; amount: bigint; state: PieceState;
  /** When it moved, or the earliest moment at which it can. */
  when: string | null;
  /** It was paid to the viewer. */
  own: boolean;
  /** An objection waits for its ruling. */
  contested: boolean;
  /** What the viewer can do now that moves this money. */
  act: { to: string; text: string; expected: boolean } | null;
  /** This many agreements together, because each on its own would make the picture too long. */
  more?: number;
}
const ZERO = BigInt(0), DECIDING: Phase[] = ["primary-review", "backup-review", "recovery-review"], UNPAID: Phase[] = ["awaiting-funding", "funding-unconfirmed"], MOVED = ["paid", "refunded", "unresolved-refunded", "timeout-refunded", "unresolved"], MOVES = ["fund", "pay-now", "sign-payment", "sign-settlement", "send-transaction"];

/** The rewards that concern the viewer. Drafts, withdrawn agreements and places that somebody gave back have no money in them. */
export function piecesOf(rows: Row[], entries: Pick<MoneyEntry, "taskId" | "event" | "recordedAt">[]): Piece[] {
  const moved = new Map<string, string>();
  for (const entry of entries) if (MOVED.includes(entry.event) && !moved.has(entry.taskId)) moved.set(entry.taskId, entry.recordedAt);
  return rows.flatMap((row): Piece[] => {
    const { funds, phase, role, place } = row, contested = row.course.lanes.some(lane => lane.signs[4] === "contested");
    if (!row.reward || row.group === "draft" || (role === "participant" && !place?.submissionId && place?.state !== "active")) return [];
    const state: PieceState | null = funds.kind === "paid" ? "paid" : funds.kind === "returned" ? "returned" : funds.held ? phase === "resolved" || funds.trouble ? "ready" : contested || DECIDING.includes(phase) ? "ruling" : "held" : role === "sponsor" && UNPAID.includes(phase) ? "unpaid" : null;
    if (!state) return [];
    const item = row.items.find(each => MOVES.includes(each.action));
    return [{ act: item ? { to: hrefOf(item), text: verbOf(item, row.line, row.place?.changesRequested), expected: item.expected } : null, id: row.id, title: row.title, role, phase, amount: BigInt(row.reward.atomic), state, contested, own: state === "paid" && place?.outcome === "won", when: state === "paid" || state === "returned" ? moved.get(row.id) ?? null : state === "unpaid" ? null : row.dates?.payout || null }];
  });
}

export const inEscrow = (piece: Piece) => ["held", "ruling", "ready"].includes(piece.state);
export const sumOf = (pieces: Piece[]) => pieces.reduce((sum, piece) => sum + piece.amount, ZERO);
/** "1,250.50": an exact amount without the name of the token. */
export const plain = (atomic: bigint, token: Pick<RewardDisplay, "decimals">) => formatAmount(atomic.toString(), token.decimals, "").trim().replace(/\.00$/, "");

const RANK: Record<PieceState, number> = { paid: 0, returned: 0, ready: 1, ruling: 2, held: 2, unpaid: 4 }, MOST = 10, ENDED = 3, MONTH = 30 * 86_400_000;
export const sideOf = (role: TaskRole) => role === "sponsor" ? "yours" : "others";
/**
 * What the picture shows: what is in escrow, by the date at which it can move, what is not paid in yet, and what moved lately. Everything
 * else stands in the list of transactions.
 */
export function shown(pieces: Piece[], now: number): Piece[] {
  return (["yours", "others"] as const).flatMap(side => {
    const mine = pieces.filter(piece => sideOf(piece.role) === side), by = (a: Piece, b: Piece) => (a.when ?? "9").localeCompare(b.when ?? "9") || a.title.localeCompare(b.title);
    const runs = mine.filter(inEscrow).sort((a, b) => RANK[a.state] - RANK[b.state] || by(a, b)), waits = mine.filter(piece => piece.state === "unpaid").sort(by);
    const ended = mine.filter(piece => piece.when && RANK[piece.state] === 0 && now - Date.parse(piece.when) < MONTH).sort((a, b) => b.when!.localeCompare(a.when!)).slice(0, ENDED).reverse();
    return [...ended, ...together(runs), ...together(waits)];
  });
}
/** Beyond the first ones it is one thick line. One alone would not get shorter by that. */
function together(pieces: Piece[]): Piece[] {
  if (pieces.length <= MOST + 1) return pieces;
  const rest = pieces.slice(MOST), [first] = rest;
  return [...pieces.slice(0, MOST), { ...first, id: `more ${first.state} ${sideOf(first.role)}`, title: `${rest.length.toLocaleString("en-GB")} more agreements`, amount: sumOf(rest), contested: false, act: null, state: first.state === "unpaid" ? "unpaid" : "held", more: rest.length }];
}

const on = (iso: string, now: number) => { const text = day(iso, now); return /^(today|yesterday|tomorrow)/.test(text) ? text : `on ${text}`; };
/** What happens to rewards that move together. */
export function says(pieces: Piece[], now: number): string {
  const [first] = pieces, { role, state, when, phase } = first, yours = role === "sponsor", alone = pieces.length === 1;
  if (first.more) return state === "unpaid" ? "not paid in yet" : when ? `later, from ${date(when)}` : "later";
  if (state === "paid") return `${first.own ? "paid to you" : role === "participant" ? "paid to somebody else" : "paid out"}${when ? ` ${on(when, now)}` : ""}`;
  if (state === "returned") return `${yours ? "came back to you" : "went back to the sponsor"}${when ? ` ${on(when, now)}` : ""}`;
  if (state === "unpaid") return phase === "funding-unconfirmed" ? "deposit not seen yet" : "not paid in yet";
  const winner = alone ? "the winner" : `the winners of ${lower(count(pieces.length, "agreement"))}`;
  if (state === "ready") return phase === "resolved" ? "decided, and can be sent now" : `can go back to ${yours ? "you" : "the sponsor"} now`;
  if (state === "ruling") return `after ${first.contested ? "the ruling" : "a reviewer confirms it"}${when ? `, by ${date(when)}` : ""}`;
  return when ? `from ${date(when)}, to ${winner}` : `to ${winner}, when it is decided`;
}

export interface Band { piece: Piece; lines: number; y: number; /** Where its lines begin and end. An unpaid reward goes nowhere yet. */ from: number; to: number | null }
/** Where lines end, and what stands there. No line leads to a reward that is not paid in: it only has its words. */
export interface Goal { key: string; pieces: Piece[]; lines: number; y: number }
export interface Drawing { height: number; unit: bigint; bands: Band[]; goals: Goal[]; sources: { side: "yours" | "others"; y: number }[] }
export const STEP = 2.6, TIGHT = 1.5, HEAD = 26;
const GAP = 33, LABEL = 64, WRAPS = 20, ACT = 26, LINES = 90, THICK = 24;

/** How much money one line is: a round amount, so that a large sum is a thick bundle and the smallest reward can still be seen. */
export function unitOf(pieces: Piece[]): bigint {
  const total = sumOf(pieces), largest = pieces.reduce((most, { amount }) => amount > most ? amount : most, ZERO);
  for (let ten = BigInt(1); ; ten *= BigInt(10)) for (const digit of [1, 2, 5]) { const unit = ten * BigInt(digit); if (total <= unit * BigInt(LINES) && largest <= unit * BigInt(THICK)) return unit; }
}
const linesOf = (amount: bigint, unit: bigint) => Math.max(1, Number((amount * BigInt(2) / unit + BigInt(1)) / BigInt(2)));

/** Where everything stands from top to bottom. The names of the agreements, and the words at the end of the lines, never touch each other. */
export function drawingOf(pieces: Piece[]): Drawing {
  const unit = unitOf(pieces), bands: Band[] = [], goals: Goal[] = [], sources: Drawing["sources"] = [];
  let top = HEAD + 4;
  for (const side of ["yours", "others"] as const) {
    const mine = pieces.filter(piece => sideOf(piece.role) === side).map(piece => ({ piece, lines: linesOf(piece.amount, unit) }));
    if (!mine.length) continue;
    const ends = new Map<string, Goal>();
    for (const { piece, lines } of mine) {
      const key = [side, piece.more ? piece.id : "", piece.role, piece.state, piece.phase === "resolved" || piece.phase === "funding-unconfirmed", piece.contested, piece.own, piece.act?.to, piece.when?.slice(0, 10)].join(" "), end = ends.get(key) ?? { key, pieces: [], lines: 0, y: 0 };
      end.pieces.push(piece); if (piece.state !== "unpaid") end.lines += lines; ends.set(key, end);
    }
    const sizes = [...ends.values()].map(end => Math.max(LABEL + (end.pieces.length > 1 ? WRAPS : 0) + (end.pieces[0].act ? ACT : 0), end.lines * TIGHT + 12)), tall = mine.reduce((sum, { lines }) => sum + lines * STEP + GAP, -GAP), wide = sizes.reduce((sum, size) => sum + size, 0), height = Math.max(tall, wide - 26);
    let y = top + (height - tall) / 2, end = top + (sizes.length === 1 ? (height - sizes[0] + 26) / 2 : 0), first = top + (height - mine.reduce((sum, { lines }) => sum + lines, 0) * TIGHT) / 2;
    const free = sizes.length > 1 ? (height + 26 - wide) / (sizes.length - 1) : 0, used = new Map<string, number>();
    [...ends.values()].forEach((goal, at) => { goal.y = end; end += sizes[at] + free; goals.push(goal); });
    for (const { piece, lines } of mine) {
      const goal = [...ends.values()].find(each => each.pieces.includes(piece))!, before = used.get(goal.key) ?? 0;
      bands.push({ piece, lines, y, from: first, to: goal.lines ? goal.y + before * TIGHT : null });
      used.set(goal.key, before + lines);
      y += lines * STEP + GAP; first += lines * TIGHT;
    }
    sources.push({ side, y: top + height / 2 });
    top += height + GAP + 34;
  }
  return { height: top - 34, unit, bands, goals, sources };
}

/** What a transaction did, for this reader. `won`: whether the viewer got the reward, when that is known. */
export function didWhat({ event, role }: Pick<MoneyEntry, "event" | "role">, won?: boolean): string {
  const back = role === "sponsor" ? "Back to you" : "Back to the sponsor";
  return event === "funded" ? role === "sponsor" ? "Paid into escrow" : "Paid into escrow by the sponsor" : event === "paid" ? won ? "Paid to you" : role === "participant" && won === false ? "Paid to somebody else" : "Paid to the winner"
    : event === "refunded" ? `${back}, nothing met the requirements` : event === "unresolved-refunded" ? `${back}, a check had no result` : `${back}, nobody settled it in time`;
}

/**
 * A text that somebody else wrote, so that no spreadsheet runs it as a formula. Some of them split a line at a semicolon or a tab, whatever
 * the file says, and then a formula could begin in the middle. So these do not stay in it.
 */
const harmless = (text: string) => text.replace(/[;\t\r\n\v\f\u0085\u2028\u2029]+/g, ", ").replace(/^(?=\s*[=+\-@\uff1d\uff0b\uff0d\uff20])/, "'");
/** The transactions as a file for a spreadsheet. */
export function tableOf(entries: (MoneyEntry & { what: string })[]): string {
  const cell = (value: string) => `"${value.replace(/"/g, '""')}"`;
  return [["Seen by Vector", "What", "Agreement", "Amount", "Currency", "Transaction", "Block", "Chain"], ...entries.map(item => [item.recordedAt, item.what, harmless(item.title), plain(BigInt(item.reward.atomic), item.reward).replaceAll(",", ""), item.reward.symbol, item.transactionHash, item.blockNumber, String(item.chainId)])]
    .map(line => line.map(cell).join(",")).join("\r\n");
}
