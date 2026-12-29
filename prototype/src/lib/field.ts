/**
 * One canvas for the way from the landing page into the application. It always holds the same strands. Every page only gives them another
 * place, so the picture never starts again: the river of the landing page becomes a knot, a drawing, and at last the cords of the workspace.
 */
export const STRANDS = 310, POINTS = 88;
/** `at` holds x, y, light and width for every point, in pixels of the page. `look` holds the colour and the running light of every strand. */
export interface Scene { at: Float32Array; look: Float32Array; /** What every strand is a part of: its hairline, and the piece of it. */ kin?: { name: string; wire: number; from: number; to: number }[] }
export const blank = (): Scene => ({ at: new Float32Array(STRANDS * POINTS * 4), look: new Float32Array(STRANDS * 8) });

const VERTEX = `#version 300 es
precision highp float;
uniform highp sampler2D uFrom, uTo, uLookFrom, uLookTo;
uniform vec2 uSize; uniform float uPart, uScale, uThin, uLoose;
out float vSide, vHalf, vLight, vAlong; flat out vec3 vTint; flat out vec4 vFlow;
// Starts softly and takes long to arrive. The strands do not all leave at the same time.
float eased(float seed) { float w = 1. - pow(1. - clamp(uPart * (1. + uLoose) - seed * uLoose, 0., 1.), 1.7); return w * w * (3. - 2. * w); }
vec4 at(int point, float t) { ivec2 cell = ivec2(clamp(point, 0, ${POINTS - 1}), gl_InstanceID); return mix(texelFetch(uFrom, cell, 0), texelFetch(uTo, cell, 0), t); }
void main() {
  int point = gl_VertexID / 2; float side = float(gl_VertexID % 2) * 2. - 1., t = eased(fract(float(gl_InstanceID) * .618034));
  vec4 here = at(point, t); vec2 way = at(point + 1, t).xy - at(point - 1, t).xy; float far = length(way);
  way = far > .0001 ? way / far : vec2(1., 0.);
  float half_ = here.w * uScale * .5, reach = half_ + 1.;
  vec2 place = here.xy + vec2(-way.y, way.x) * side * reach / uScale;
  vSide = side * reach; vHalf = half_; vLight = here.z * (1. - uThin * 4. * t * (1. - t)); vAlong = float(point) / ${(POINTS - 1).toFixed(1)};
  vTint = mix(texelFetch(uLookFrom, ivec2(0, gl_InstanceID), 0), texelFetch(uLookTo, ivec2(0, gl_InstanceID), 0), t).rgb;
  vFlow = mix(texelFetch(uLookFrom, ivec2(1, gl_InstanceID), 0), texelFetch(uLookTo, ivec2(1, gl_InstanceID), 0), step(.5, t));
  gl_Position = vec4(place / uSize * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
uniform float uTime;
in float vSide, vHalf, vLight, vAlong; flat in vec3 vTint; flat in vec4 vFlow;
out vec4 color;
void main() {
  float edge = clamp(vHalf + .5 - abs(vSide), 0., 1.) * min(1., vHalf * 2.);
  float run = fract(mix(vFlow.x, vFlow.y, vAlong) * 1.5 - uTime + vFlow.z), glow = pow(max(0., 1. - abs(run - .5) * 9.), 2.) * vFlow.w;
  float light = edge * min(1., vLight * (1. + glow * 1.6)); if (light < .003) discard;
  color = vec4(mix(vTint, vec3(1.), glow * .55) * light, light);
}`;

export interface Field { /** `far`: another picture, not a change of this one. The strands then go to the nearest places and are quiet on the way. `kin`: every strand already knows its place in it. `fade`: it is simply there, and gets light. */ show(scene: Scene, ms: number, way?: "far" | "kin" | "fade"): void; /** Where every strand is, or is going to. */ readonly now: Scene; speed(value: number): void; hide(): void; stop(): void; readonly lit: boolean; readonly live: boolean }

type Order = { goal: number; turned: boolean }[];
const cell = (strand: number, point: number) => (strand * POINTS + point) * 4;
/** Finds a place for every strand in the new picture that is at its own height, and turns it round when that is shorter. */
function match(from: Scene, to: Scene): Order {
  const end = POINTS - 1, high = (scene: Scene, strand: number) => [0, 29, 58, end].reduce((sum, point) => sum + scene.at[cell(strand, point) + 1] + scene.at[cell(strand, point)] * .3, 0);
  const order = (scene: Scene) => Array.from({ length: STRANDS }, (_, strand) => [high(scene, strand), strand] as const).sort((a, b) => a[0] - b[0]).map(each => each[1]), here = order(from), there = order(to), found: Order = [];
  here.forEach((strand, index) => { const goal = there[index], gap = (a: number, b: number) => Math.hypot(from.at[cell(strand, a)] - to.at[cell(goal, b)], from.at[cell(strand, a) + 1] - to.at[cell(goal, b) + 1]); found[strand] = { goal, turned: gap(0, end) + gap(end, 0) < gap(0, 0) + gap(end, end) }; });
  return found;
}
function arrange(scene: Scene, order: Order): Scene {
  const next = blank(); next.kin = [];
  order.forEach(({ goal, turned }, strand) => {
    for (let point = 0; point < POINTS; point++) { const at = cell(goal, turned ? POINTS - 1 - point : point); next.at.set(scene.at.subarray(at, at + 4), cell(strand, point)); }
    next.look.set(scene.look.subarray(goal * 8, goal * 8 + 8), strand * 8); const kin = scene.kin?.[goal];
    if (turned) { next.look[strand * 8 + 4] = scene.look[goal * 8 + 5]; next.look[strand * 8 + 5] = scene.look[goal * 8 + 4]; }
    if (kin) next.kin!.push(turned ? { ...kin, from: kin.to, to: kin.from } : kin);
  });
  return next;
}

/** Without WebGL 2, and for people who want less motion, every picture is simply there. */
export function createField(canvas: HTMLCanvasElement): Field {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)"), gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "low-power" }), flat = gl ? null : canvas.getContext("2d");
  let from = blank(), to = blank(), begun = 0, long = 0, frame = 0, lit = false, clock = 0, last = 0, pace = .055, wanted = .055, odd = false, thin = 0, loose = .3, order: Order | null = null, size = [0, 0, 1];
  const uniforms = new Map<string, WebGLUniformLocation | null>(), textures: WebGLTexture[] = [];
  if (gl) {
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) { const shader = gl.createShader(type)!; gl.shaderSource(shader, source); gl.compileShader(shader); if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "The shader does not compile."); gl.attachShader(program, shader); }
    gl.linkProgram(program); gl.useProgram(program); gl.bindVertexArray(gl.createVertexArray()); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    ["uFrom", "uTo", "uLookFrom", "uLookTo"].forEach((name, unit) => { gl.uniform1i(gl.getUniformLocation(program, name), unit); const texture = gl.createTexture()!; textures.push(texture); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, texture); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); });
    for (const name of ["uSize", "uPart", "uScale", "uTime", "uThin", "uLoose"]) uniforms.set(name, gl.getUniformLocation(program, name));
  }
  const load = () => { if (gl) ([[from.at, POINTS], [to.at, POINTS], [from.look, 2], [to.look, 2]] as const).forEach(([data, width], unit) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, STRANDS, 0, gl.RGBA, gl.FLOAT, data); }); };
  const part = () => long ? Math.min(1, (performance.now() - begun) / long) : 1;
  const eased = (whole: number, strand: number) => { const w = 1 - (1 - Math.min(1, Math.max(0, whole * (1 + loose) - ((strand * .618034) % 1) * loose))) ** 1.7; return w * w * (3 - 2 * w); };
  function fit() {
    const scale = Math.min(window.devicePixelRatio || 1, 2), width = canvas.clientWidth, height = canvas.clientHeight;
    if (size[0] !== width || size[1] !== height || size[2] !== scale) { size = [width, height, scale]; canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale); gl?.viewport(0, 0, canvas.width, canvas.height); }
  }
  function paint() {
    fit(); const [width, height, scale] = size;
    if (gl) {
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uniforms.get("uSize")!, width, height); gl.uniform1f(uniforms.get("uPart")!, part()); gl.uniform1f(uniforms.get("uScale")!, scale); gl.uniform1f(uniforms.get("uTime")!, clock); gl.uniform1f(uniforms.get("uThin")!, thin); gl.uniform1f(uniforms.get("uLoose")!, loose);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, POINTS * 2, STRANDS);
    } else if (flat) {
      flat.setTransform(scale, 0, 0, scale, 0, 0); flat.clearRect(0, 0, width, height);
      for (let strand = 0; strand < STRANDS; strand++) for (let point = 0; point < POINTS - 1; point += 6) {
        const on = (each: number) => cell(strand, Math.min(each, POINTS - 1)), middle = on(point + 3), [r, g, b] = [0, 1, 2].map(each => Math.round(to.look[strand * 8 + each] * 255));
        if (to.at[middle + 2] < .02) continue;
        flat.beginPath(); flat.moveTo(to.at[on(point)], to.at[on(point) + 1]); for (let each = point + 1; each <= point + 6; each++) flat.lineTo(to.at[on(each)], to.at[on(each) + 1]);
        flat.strokeStyle = `rgba(${r}, ${g}, ${b}, ${to.at[middle + 2].toFixed(3)})`; flat.lineWidth = to.at[middle + 3]; flat.stroke();
      }
    }
  }
  function run(now: number) {
    frame = 0; if (!lit) return;
    const moving = part() < 1, since = Math.min(.05, (now - last) / 1000 || 0);
    // The running light is slow, so half of the frames are enough while nothing else moves.
    odd = !odd; if (moving || odd || pace > .1) { last = now; pace += (wanted - pace) * .08; clock += since * pace; paint(); }
    frame = window.requestAnimationFrame(run);
  }
  const wake = () => { if (!frame && lit && !document.hidden && gl && !still.matches) { last = performance.now(); frame = window.requestAnimationFrame(run); } };
  document.addEventListener("visibilitychange", wake);
  canvas.addEventListener("webglcontextlost", event => { event.preventDefault(); lit = false; canvas.style.display = "none"; });
  return {
    get lit() { return lit; }, get live() { return Boolean(gl) && !still.matches; }, get now() { return to; },
    show(scene, wish, way) {
      // A small change during a long way does not make it shorter.
      const whole = part(), ms = !way && whole < 1 && long > 900 ? Math.max(wish, long * (1 - whole)) : wish, move = gl && lit && ms > 0 && !still.matches;
      if (move && whole < 1) {
        const now = blank();
        for (let strand = 0; strand < STRANDS; strand++) { const t = eased(whole, strand); for (let i = cell(strand, 0); i < cell(strand + 1, 0); i++) now.at[i] = from.at[i] + (to.at[i] - from.at[i]) * t; for (let i = strand * 8; i < strand * 8 + 8; i++) now.look[i] = from.look[i] + (to.look[i] - from.look[i]) * t; }
        from = now;
      } else from = move ? to : scene;
      if (!move || way) order = move && way === "far" ? match(from, scene) : null;
      to = order ? arrange(scene, order) : scene; if (way || whole >= 1) { thin = way === "far" ? .5 : way ? .3 : 0; loose = way === "kin" ? .06 : .3; } begun = performance.now(); long = move ? ms : 0; lit = true; canvas.style.display = ""; canvas.style.opacity = "1"; load(); paint(); wake();
      if (way === "fade" && !still.matches) canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600, easing: "ease-out" });
    },
    speed(value) { wanted = value; },
    hide() { if (!lit) return; canvas.style.opacity = "0"; const mine = begun; window.setTimeout(() => { if (begun === mine) { lit = false; canvas.style.display = "none"; } }, 260); },
    stop() { lit = false; window.cancelAnimationFrame(frame); frame = 0; document.removeEventListener("visibilitychange", wake); },
  };
}
