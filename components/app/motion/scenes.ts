import { generateStreamlineEnsemble, type Streamline } from "@/lib/convergence-field";
import { blank, POINTS, STRANDS, type Scene } from "./field";
import { knotOf } from "@/lib/app-data/seal";

type Point = readonly [number, number]; type RGB = readonly [number, number, number];
export interface Box { x: number; y: number; width: number; height: number }
/** One hairline of a picture: where it runs, how long it is, and how it looks. */
interface Wire { at: (s: number) => Point; long: number; tint: RGB; light: (s: number) => number; wide: number; /** The start of its running light, and how strong it is. */ flow?: [number, number]; closed?: boolean; /** What it is part of, and its place there from 0 to 1. */ kin?: [string, number] }

const rgb = (hex: number): RGB => [(hex >> 16) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
export const SILVER = rgb(0xeaf0fc), SLATE = rgb(0xa4b4d4), COBALT = rgb(0x5884ff), SAPPHIRE = rgb(0x3f68f4), CORAL = rgb(0xff8475), MINT = rgb(0x61d9a9), AMBER = rgb(0xf4ba5c);
const clamp = (value: number) => Math.min(1, Math.max(0, value)), ramp = (from: number, to: number, value: number) => { const t = clamp((value - from) / (to - from)); return t * t * (3 - 2 * t); }, mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Lays the strands along the hairlines of a picture. A long one takes several, which overlap softly at their ends. */
function weave(wires: Wire[]): Scene {
  const scene = blank(), total = wires.reduce((sum, wire) => sum + wire.long, 0), used = wires.length > STRANDS ? wires.filter((_, index) => Math.floor(index * STRANDS / wires.length) !== Math.floor((index - 1) * STRANDS / wires.length)) : wires;
  let strand = 0, spent = 0; scene.kin = [];
  used.forEach((wire, index) => {
    spent += wire.long; const until = index === used.length - 1 ? STRANDS : Math.min(STRANDS - (used.length - index - 1), Math.max(strand + 1, Math.round(spent / total * STRANDS))), shares = until - strand, lap = shares > 1 ? .22 / shares : 0;
    for (let share = 0; share < shares; share++, strand++) {
      const a = share / shares - lap, b = (share + 1) / shares + lap, first = !wire.closed && share === 0, last = !wire.closed && share === shares - 1, from = first ? 0 : a, to = last ? 1 : b;
      for (let point = 0; point < POINTS; point++) {
        const s = mix(from, to, point / (POINTS - 1)), round = wire.closed ? (s + 1) % 1 : clamp(s), [x, y] = wire.at(round), cell = (strand * POINTS + point) * 4;
        const soft = lap ? (first ? 1 : clamp((s - a) / (lap * 2))) * (last ? 1 : clamp((b - s) / (lap * 2))) : 1;
        scene.at[cell] = x; scene.at[cell + 1] = y; scene.at[cell + 2] = wire.light(round) * soft; scene.at[cell + 3] = wire.wide;
      }
      scene.look.set([...wire.tint, 1, from, to, wire.flow?.[0] ?? 0, wire.flow?.[1] ?? 0], strand * 8);
      scene.kin!.push({ name: wire.kin?.[0] ?? "line", wire: wire.kin?.[1] ?? index / Math.max(1, used.length - 1), from, to });
    }
  });
  return scene;
}

/** A line through points that leaves and reaches each of them level, as every cord does. `sideways` moves it, for the hairlines of one cord. */
function course(points: (readonly [number, number, number])[], place: number): { at: (s: number) => Point; long: number } {
  const span = points[points.length - 1][0] - points[0][0];
  return { long: Math.abs(span) * 1.1, at: s => {
    const x = points[0][0] + span * s; let i = 0; while (i < points.length - 2 && (span > 0 ? x > points[i + 1][0] : x < points[i + 1][0])) i++;
    const [ax, ay, at] = points[i], [bx, by, bt] = points[i + 1], t = clamp((x - ax) / (bx - ax || 1)), e = t * t * t * (t * (t * 6 - 15) + 10);
    return [x, mix(ay + at * place, by + bt * place, e)];
  } };
}

let river: Streamline[] | null = null;
/** The picture of the landing page with exactly its lines, colours and fading edges. `box` is where the page showed it. */
export function landing(box: Box): Scene {
  river ??= generateStreamlineEnsemble("hero-basin", STRANDS, 88, 0.0078, 202647, 0.35);
  const scene = blank(); scene.kin = [];
  const order = river.map((line, index) => ({ line, index, high: line.points[line.points.length - 1].y })).sort((a, b) => a.high - b.high);
  order.forEach(({ line, index }, strand) => {
    const c = line.meanCoherence, kind = c < .18 ? 0 : c < .34 ? 1 : c < .48 ? 2 : c < .62 ? index % 4 === 0 ? 3 : 4 : index % 3 === 0 ? 5 : index % 3 === 1 ? 3 : 4;
    const [tint, low, high, wide] = ([[rgb(0x8094b8), .045, .12, .44], [SLATE, .085, .22, .62], [rgb(0xc6d4ea), .13, .34, .78], [rgb(0x3862f0), .18, .48, .92], [SILVER, .19, .54, 1.04], [COBALT, .24, .78, 1.18]] as const)[kind];
    for (let point = 0; point < POINTS; point++) {
      const u = point / (POINTS - 1), at = u * (line.points.length - 1), i = Math.min(line.points.length - 2, Math.floor(at)), a = line.points[i], b = line.points[i + 1] ?? a, x = mix(a.x, b.x, at - i), y = mix(a.y, b.y, at - i), cell = (strand * POINTS + point) * 4;
      const veil = x < .308 ? mix(.93, .76, x / .308) : x < .47 ? mix(.76, .22, (x - .308) / .162) : x < .56 ? mix(.22, 0, (x - .47) / .09) : 0, floor = y < .75 ? 0 : y < .895 ? mix(0, .88, (y - .75) / .145) : 1;
      const inside = x >= -.01 && x <= 1.02 && y >= -.01 && y <= 1.01 ? 1 : 0;
      scene.at.set([box.x + x * box.width, box.y + y * box.height, mix(low, high, ramp(0, .24, Math.min(u, 1 - u))) * (1 - veil) * (1 - floor) * inside, wide], cell);
    }
    scene.look.set([...tint, 1, 0, 1, (strand * .37) % 1, kind > 3 ? .5 : 0], strand * 8);
    // For somebody who is signed in already, the river itself becomes the line of an agreement: every strand a piece of it.
    const start = (strand * .755) % 1 * .84; scene.kin!.push({ name: strand % 5 < 2 ? "knot" : "line", wire: (strand * .618034) % 1, from: start, to: start + .2 });
  });
  return scene;
}

/** From the outside to the middle of a cord: quiet slate, silver, and a cobalt heart, as in the river. */
const tintOf = (wire: number, wires: number): { tint: RGB; light: number; wide: number } => { const d = Math.abs(wire - (wires - 1) / 2) / ((wires - 1) / 2 || 1); return d > .8 ? { tint: SLATE, light: .36, wide: .8 } : d > .5 ? { tint: SILVER, light: .5, wide: .95 } : d > .2 ? { tint: wire % 2 ? COBALT : SILVER, light: .66, wide: 1.05 } : { tint: COBALT, light: .86, wide: 1.2 }; };

/** The hairlines of a knot on the page. Where the cord turns sharply, the inner ones are pressed together and never cross. */
function rope(print: string, cx: number, cy: number, size: number, wires: number, tight: number) {
  const knot = knotOf(print), scale = size - (wires - 1) / 2 * tight, parts = 1440, step = 1 / parts;
  const line = Array.from({ length: parts }, (_, index) => { const [x, y] = knot.at(index * step); return [x * scale, y * scale] as const; });
  const bend = line.map(([x, y], index) => { const [ax, ay] = line[(index + parts - 6) % parts], [bx, by] = line[(index + 6) % parts], ux = x - ax, uy = y - ay, vx = bx - x, vy = by - y, u = Math.hypot(ux, uy) || 1, v = Math.hypot(vx, vy) || 1; return { nx: -(by - ay), ny: bx - ax, turn: Math.asin(Math.max(-1, Math.min(1, (ux * vy - uy * vx) / (u * v)))) / ((u + v) / 2) }; });
  const at = (s: number, wire: number): Point => {
    const place = ((s % 1) + 1) % 1 * parts, i = Math.floor(place) % parts, j = (i + 1) % parts, t = place - Math.floor(place), nx = mix(bend[i].nx, bend[j].nx, t), ny = mix(bend[i].ny, bend[j].ny, t), long = Math.hypot(nx, ny) || 1, turn = mix(bend[i].turn, bend[j].turn, t);
    let offset = (wire - (wires - 1) / 2) * tight; if (offset * turn > 0) { const room = .82 / Math.abs(turn); offset = Math.sign(offset) * room * Math.tanh(Math.abs(offset) / room); }
    return [cx + mix(line[i][0], line[j][0], t) + nx / long * offset, cy + mix(line[i][1], line[j][1], t) + ny / long * offset];
  };
  return { at, long: 6.3 * knot.turns * scale * .8, line };
}

const WIRES = 15;
/**
 * The landing page's river, tied. The rope comes in from the right edge, where the landing page lets it go, makes the knot of a fingerprint,
 * and ends as the line that the email address stands on.
 */
export function knotted({ print, box, view, end, loose = 0, cut = false, open = false }: { print: string; box: Box; view: { width: number; height: number }; /** Where the line of the address ends. */ end: { x: number; y: number } | null; /** 0 is tied, 1 is almost undone. */ loose?: number; /** The way to the service is cut. */ cut?: boolean; /** Not closed yet. */ open?: boolean }): Scene {
  const size = Math.min(box.width, box.height) / 2, cy = box.y + box.height / 2, narrow = view.width < 1000, { at: on, long, line } = rope(print, box.x + box.width / 2, cy, size, WIRES, size * mix(.0235, .04, loose));
  let right = 0, left = 0; line.forEach(([x], index) => { if (x > line[right][0]) right = index; if (x < line[left][0]) left = index; });
  const wires: Wire[] = [];
  for (let wire = 0; wire < WIRES; wire++) {
    const { tint, light, wide } = tintOf(wire, WIRES);
    wires.push({ at: s => on(open ? right / line.length + .16 + s * .66 : s, wire), long, tint, light: s => light * (cut ? .5 : 1) * (open ? ramp(0, .1, Math.min(s, 1 - s)) : 1), wide, flow: [0, .75], closed: !open, kin: ["knot", wire / (WIRES - 1)] });
    // The rope leaves the knot in the direction in which it runs there, and then lies down. The hairlines keep their order in the turn.
    const leave = (index: number, tx: number, ty: number, spread: number, side: 1 | -1): Wire => {
      const s0 = index / line.length, a = on(s0, wire), [px, py] = on(s0 - .002, wire), [qx, qy] = on(s0 + .002, wire), far = Math.abs(tx - a[0]), up = (ty - a[1]) * (qy - py) > 0 ? 1 : -1, step = Math.hypot(qx - px, qy - py) || 1, dx = (qx - px) / step * up, dy = (qy - py) / step * up;
      const reach = Math.min(far * .55, Math.max(size * .3, Math.abs(ty - a[1]) * .9)), order = (wire - (WIRES - 1) / 2) * Math.sign(on(s0, WIRES - 1)[0] - on(s0, 0)[0]) * (dy < 0 ? 1 : -1) * side, y2 = ty + order * spread, x1 = a[0] + dx * reach, y1 = a[1] + dy * reach, x2 = mix(a[0], tx, .42);
      return { long: far * 1.3, tint, wide, kin: ["rope", wire / (WIRES - 1)], flow: [side > 0 ? .5 : .1, .75], light: s => light * ramp(-.02, .06, s) * (side > 0 && cut ? ramp(.34, .1, s) : 1), at: s => { const u = 1 - s; return [u * u * u * a[0] + 3 * u * u * s * x1 + 3 * u * s * s * x2 + s * s * s * tx, u * u * u * a[1] + 3 * u * u * s * y1 + 3 * u * s * s * y2 + s * s * s * y2]; } };
    };
    wires.push(leave(right, view.width + 30, narrow ? cy - size * .3 : view.height * .372, 3.1, 1));
    if (end && !open && !narrow) wires.push(leave(left, end.x, end.y, 0, -1));
  }
  return weave(wires);
}

export type Intent = "give" | "agent" | "self" | "review";
export type WaySign = { x: number; y: number; sign: "arrived" | "passed" | "failed" | "waiting" | "aside" | "paid" | "contested" | "free" | "you"; tall?: number };
export interface Way { signs: WaySign[]; notes: { x: number; y: number; text: string; place: "below" | "above"; far?: number; main?: boolean }[]; scene: () => Scene }

/** What somebody will do here, drawn with the same strands: one text, several who work on it, checks, one decision, one payout. */
export function way(intent: Intent, { x, y, width: w, height: h }: Box, print: string): Way {
  const px = (at: number) => x + at * w, py = (at: number) => y + at * h, tight = Math.min(3.9, h * .0088), size = Math.min(68, w * .1), wires: Wire[] = [], signs: WaySign[] = [], notes: Way["notes"] = [];
  const cord = (points: [number, number, number?][], { count = 9, tint = SLATE, light = .62, wide = 1, flow = .5, fade = 0, from = 0, of = count }: { count?: number; tint?: RGB; light?: number; wide?: number; flow?: number; fade?: number; from?: number; of?: number } = {}) => {
    for (let wire = 0; wire < count; wire++) { const line = course(points.map(([a, b, spread = 1]) => [px(a), py(b), tight * spread] as const), from + wire - (of - 1) / 2); wires.push({ ...line, tint: tint === SLATE && wire % 3 === 1 ? SILVER : tint, light: s => light * (fade ? ramp(1, 1 - fade, s) : 1), wide, flow: [0, flow] }); }
  };
  if (intent === "review") {
    // Two sides that contradict each other come to one person, and one line goes on.
    cord([[0, .22, 1.2], [.2, .22, 1.2], [.6, .5, .5]], { count: 10, tint: CORAL, light: .72, wide: 1.1 }); cord([[0, .78, 1.2], [.2, .78, 1.2], [.6, .5, .5]], { count: 10, light: .75, tint: COBALT, wide: 1.1 });
    cord([[.6, .5, .5], [.76, .5, 1], [1, .5, .5]], { count: 16, tint: SILVER, light: .78, wide: 1.1, flow: .8 });
    signs.push({ x: px(.2), y: py(.22), sign: "contested" }, { x: px(.2), y: py(.78), sign: "passed" }, { x: px(.6), y: py(.5), sign: "you", tall: tight * 10 }, { x: px(1), y: py(.5), sign: "paid" });
    notes.push({ x: px(.2), y: py(.22), text: "The sponsor says no", place: "above" }, { x: px(.2), y: py(.78), text: "The participant objects", place: "below" }, { x: px(.6), y: py(.5), text: "You rule", place: "above", main: true }, { x: px(1), y: py(.5), text: "It is settled", place: "above" });
    return { signs, notes, scene: () => weave(wires) };
  }
  const own = intent !== "give", high = [.14, .5, .86], each = 8, all = each * 3, cx = px(0) + size, knot = rope(print, cx, py(.5), size, 6, size * .052);
  for (let wire = 0; wire < 6; wire++) wires.push({ at: s => knot.at(s, wire), long: knot.long, tint: wire === 2 || wire === 3 ? COBALT : SILVER, light: () => .8, wide: 1, flow: [0, .5], closed: true });
  high.forEach((at, lane) => {
    const yours = own && lane === 1, tint = yours ? COBALT : SLATE, light = yours ? .95 : own ? .4 : .66, wide = yours ? 1.35 : 1, options = { count: each, from: lane * each, of: all, tint, light, wide, flow: yours ? 1 : .35 };
    // The hairlines leave the text as one cord and part into three.
    for (let wire = 0; wire < each; wire++) { const a = lane * each + wire - (all - 1) / 2, b = wire - (each - 1) / 2, line = course([[cx + size * .5, py(.5) + a * tight * .62, 0], [px(.4), py(at) + b * tight * 1.25, 0]], 0); wires.push({ ...line, tint: tint === SLATE && wire % 3 === 1 ? SILVER : tint, light: s => light * ramp(0, .16, s), wide, flow: [0, options.flow] }); }
    const free = intent === "self" && lane === 2, fails = intent === "self" ? lane === 0 : lane === (own ? 0 : 1), wins = own ? lane === 1 : lane === 0, go = { ...options, from: 0, of: each };
    signs.push({ x: px(.4), y: py(at), sign: free ? "free" : "arrived", tall: free ? 0 : each * tight * 1.25 });
    if (free) return;
    cord([[.4, at, 1.25], [.6, at, 1.25]], { ...go, tint: fails ? CORAL : tint, light: fails ? .7 : light }); signs.push({ x: px(.6), y: py(at), sign: fails ? "failed" : "passed" });
    if (fails) return;
    if (wins) cord([[.6, at, 1.25], [.78, at, 1.25], [1, .5, .8]], { ...go, tint: yours ? COBALT : SILVER, light: yours ? 1 : .85, flow: 1 }); else { cord([[.6, at, 1.25], [.78, at, 1.25]], go); signs.push({ x: px(.78), y: py(at), sign: "aside", tall: each * tight * 1.25 }); }
  });
  signs.push({ x: px(1), y: py(.5), sign: "paid" });
  if (intent === "give") { signs.push({ x: px(.78), y: py(.14), sign: "you", tall: each * tight * 1.25 }); notes.push({ x: cx, y: py(.5), text: "Your terms", place: "below", far: size + 22, main: true }, { x: px(.4), y: py(.14), text: "Three deliver", place: "above" }, { x: px(.6), y: py(.5), text: "Checks", place: "below" }, { x: px(.78), y: py(.14), text: "You choose", place: "above", main: true }, { x: px(1), y: py(.5), text: "The winner is paid", place: "below" }); }
  else { notes.push({ x: cx, y: py(.5), text: "The terms", place: "below", far: size + 22 }, { x: px(.4), y: py(.5), text: intent === "agent" ? "Your agent delivers" : "You deliver", place: "above", main: true }, { x: px(.6), y: py(.5), text: "Same checks for all", place: "below" }, { x: px(1), y: py(.5), text: "Your wallet", place: "above", main: true }); }
  return { signs, notes, scene: () => weave(wires) };
}

/** The first steps: the line comes in beside the heading, passes what is done, runs under the title of what is to do now, and opens towards it. */
export function steps({ x, enter, top, at, until, body }: { x: number; enter: number; top: number; at: number; until: number; body: Box | null }): Scene {
  const wires: Wire[] = [], n = 22;
  for (let wire = 0; wire < n; wire++) {
    const place = wire - (n - 1) / 2, d = Math.abs(place) / (n / 2), { tint, light, wide } = tintOf(wire, n), spine = x + -place * .36, under = at + 26 + place * .3;
    const end: Point = body ? [body.x, body.y + (wire + .5) / n * body.height] : [until, under], start: Point = [-30, enter + place * 3.6];
    const parts: [Point, Point, Point, Point][] = [[start, [x * .7, start[1]], [spine, mix(enter, top, .3)], [spine, top]], [[spine, top], [spine, mix(top, at, .3)], [spine, mix(top, at, .7)], [spine, at]], [[spine, at], [spine, at + 20], [x + 24, under], [x + 62, under]], [[x + 62, under], [mix(x, until, .4), under], [mix(x, until, .7), under], [until, under]], [[until, under], [mix(until, end[0], .5), under], [mix(until, end[0], .45), end[1]], end]];
    const longs = parts.map(([a, , , b]) => Math.hypot(b[0] - a[0], b[1] - a[1]) + .01), total = longs.reduce((a, b) => a + b, 0);
    wires.push({ long: total, tint, wide, flow: [0, .8], light: s => mix(Math.max(light, .5), light, d) * (body ? 1 : ramp(1, .8, s)), at: s => {
      let left = s * total, i = 0; while (i < parts.length - 1 && left > longs[i]) { left -= longs[i]; i++; } const t = clamp(left / longs[i]), u = 1 - t, [a, b, c, e] = parts[i];
      return [u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * e[0], u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * e[1]];
    } });
  }
  return weave(wires);
}

/** On the way in, the knot becomes the seal of the first agreement, and its rope becomes the line of that agreement. */
export function arrival(now: Scene): Scene | null {
  const seal = document.querySelector<SVGElement>(".app .lead .lead-seal .seal[data-print]"), place = seal?.getBoundingClientRect(), threads = [...document.querySelectorAll<SVGPathElement>(".app .lead .strings .thread")];
  if (!now.kin || !seal || !place?.width || !threads.length) return null;
  const scene = blank(), wires = seal.childElementCount, size = place.width, tight = size * .021, knot = rope(seal.dataset.print!, place.left + size / 2, place.top + size / 2, size / 2 - 1, wires, tight), tintFrom = (path: Element) => { const [r = 200, g = 210, b = 240] = (getComputedStyle(path).stroke.match(/[\d.]+/g) ?? []).map(Number); return [r / 255, g / 255, b / 255]; };
  const lines = threads.map(path => { const long = path.getTotalLength(), matrix = path.getScreenCTM()!, points = Array.from({ length: 65 }, (_, index) => { const { x, y } = path.getPointAtLength(long * index / 64).matrixTransform(matrix); return [x, y] as const; }); return { tint: tintFrom(path), at: (s: number): Point => { const at = clamp(s) * 64, i = Math.min(63, Math.floor(at)); return [mix(points[i][0], points[i + 1][0], at - i), mix(points[i][1], points[i + 1][1], at - i)]; } }; }), sealed = tintFrom(seal.firstElementChild!);
  now.kin.forEach((kin, strand) => {
    const tied = kin.name === "knot", wire = tied ? Math.round(kin.wire * (wires - 1)) : Math.round(kin.wire * (lines.length - 1));
    for (let point = 0; point < POINTS; point++) { const s = mix(kin.from, kin.to, point / (POINTS - 1)), [x, y] = tied ? knot.at(s, wire) : lines[wire].at(s); scene.at.set([x, y, tied ? .5 : .45, 1], (strand * POINTS + point) * 4); }
    scene.look.set([...(tied ? sealed : lines[wire].tint), 1, kin.from, kin.to, 0, .2], strand * 8);
  });
  return scene;
}
