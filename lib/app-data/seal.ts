/**
 * The seal of an agreement: its cord tied into a knot whose form comes from the SHA-256 fingerprint of the text. One other letter gives
 * another fingerprint, and so another knot. It lets people recognise an agreement. The proof is the fingerprint itself.
 */
const KNOTS = [[2, 5], [3, 5], [2, 7], [3, 7], [4, 7], [3, 8], [5, 8], [2, 9], [4, 9], [3, 10], [3, 11], [4, 11], [5, 11], [5, 12], [4, 13], [5, 13]] as const;

/** The middle of the cord: a closed curve around 0,0 that reaches 1 at its farthest point. `s` runs from 0 to 1. */
export function knotOf(print: string) {
  const byte = (index: number) => Number.parseInt(print.slice(index * 2, index * 2 + 2), 16) || 0, part = (index: number) => byte(index) / 255;
  const [turns, lobes] = KNOTS[byte(0) % KNOTS.length], depth = .3 + part(1) * .28, wave = (part(2) - .5) * .16, slant = (part(3) - .5) * .5, start = part(4) * Math.PI * 2;
  const raw = (s: number) => {
    const angle = s * Math.PI * 2 * turns, beat = lobes / turns * angle, r = 1 + depth * Math.cos(beat + slant * Math.sin(beat)) + wave * Math.cos(beat * 2);
    return [r * Math.cos(angle + start), r * Math.sin(angle + start)] as const;
  };
  let reach = 0; for (let step = 0; step < 360; step++) reach = Math.max(reach, Math.hypot(...raw(step / 360)));
  return { turns, at: (s: number) => { const [x, y] = raw(s); return [x / reach, y / reach] as const; } };
}

const cache = new Map<string, string[]>();
/** One closed path for each hairline of the knot, around 0,0 and inside `size`. */
export function sealPaths(print: string, size: number, wires: number): string[] {
  const key = `${print}/${size}/${wires}`, known = cache.get(key);
  if (known) return known;
  const { turns, at } = knotOf(print), steps = Math.round((size < 40 ? 34 : 110) * turns), tight = size < 40 ? 1.9 : size * .021, scale = size / 2 - (wires - 1) / 2 * tight - 1;
  const points = Array.from({ length: steps }, (_, step) => at(step / steps));
  const paths = Array.from({ length: wires }, (_, wire) => {
    const offset = (wire - (wires - 1) / 2) * tight;
    return `${points.map(([x, y], step) => {
      const [ax, ay] = points[(step + steps - 1) % steps], [bx, by] = points[(step + 1) % steps], long = Math.hypot(bx - ax, by - ay) || 1;
      return `${step ? "L" : "M"}${(x * scale - (by - ay) / long * offset).toFixed(2)} ${(y * scale + (bx - ax) / long * offset).toFixed(2)}`;
    }).join("")}Z`;
  });
  cache.set(key, paths);
  return paths;
}

/** The SHA-256 of a text, computed by this browser and not by Vector. */
export async function fingerprint(text: string): Promise<string> {
  const digest = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
}
