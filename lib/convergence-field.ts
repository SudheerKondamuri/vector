/**
 * Mathematical Convergence Vector-Field Engine
 *
 * Powers Vector's distinct graphical manifestations of Convergence:
 *  - hero-basin: multi-structure interacting trajectories sweeping from
 *    distributed autonomous origins into a bifurcated equilibrium manifold.
 *  - interlude-phase: colliding counter-rotating computational gyres folding
 *    along an oblique shear convergence ridge (distinct from hero).
 *  - scientific-manifold: twin-focus topological dipole & contour engraving.
 *  - arch-coordination: independent autonomous agents traversing a shared space.
 *  - arch-commitment: hyperbolic potential envelope constraining free trajectories.
 *  - arch-verification: spectral interference lattice extracting discrete signals.
 *  - arch-settlement: separatrix bifurcation into policy-defined resolution basins.
 *
 * Pure, deterministic functions (zero DOM dependencies) verified by unit tests.
 */

export interface Vec2 {
  x: number;
  y: number;
}

export interface StreamlineSample {
  x: number;
  y: number;
  /** Local coherence/convergence intensity in [0, 1] */
  coherence: number;
  /** Local velocity magnitude */
  speed: number;
}

export interface Streamline {
  points: StreamlineSample[];
  meanCoherence: number;
  accent: boolean;
}

export type ArchitectureMode =
  | 'arch-coordination'
  | 'arch-commitment'
  | 'arch-verification'
  | 'arch-settlement';

export type FieldMode =
  | 'hero-basin'
  | 'interlude-phase'
  | 'scientific-manifold'
  | ArchitectureMode;

/** Fast deterministic PRNG (Mulberry32) so artwork is reproducible on every paint. */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth 2D trigonometric pseudo-potential for divergence-free curl fields. */
export function potentialNoise(x: number, y: number, phase = 0): number {
  const s1 = Math.sin(x * 1.37 + phase * 0.6) * Math.cos(y * 1.19 - phase * 0.45);
  const s2 =
    0.52 *
    Math.sin(x * 2.41 - y * 1.83 + 1.1 + phase * 0.35) *
    Math.cos(x * 1.17 + y * 2.67 - 0.7);
  const s3 =
    0.26 *
    Math.sin(x * 4.13 + y * 3.29 - phase * 0.5) *
    Math.cos(x * 3.51 - y * 4.07 + 2.3);
  const s4 = 0.12 * Math.sin(x * 7.3 - y * 5.9 + phase * 0.8);
  return s1 + s2 + s3 + s4;
}

/** Exact analytical curl (dPsi/dy, -dPsi/dx) for fast, smooth vector evaluation. */
export function curlNoise(x: number, y: number, phase = 0): Vec2 {
  const a1 = x * 1.37 + phase * 0.6;
  const b1 = y * 1.19 - phase * 0.45;
  const sinA1 = Math.sin(a1);
  const cosA1 = Math.cos(a1);
  const sinB1 = Math.sin(b1);
  const cosB1 = Math.cos(b1);

  const d1dx = 1.37 * cosA1 * cosB1;
  const d1dy = -1.19 * sinA1 * sinB1;

  const a2 = x * 2.41 - y * 1.83 + 1.1 + phase * 0.35;
  const b2 = x * 1.17 + y * 2.67 - 0.7;
  const sinA2 = Math.sin(a2);
  const cosA2 = Math.cos(a2);
  const sinB2 = Math.sin(b2);
  const cosB2 = Math.cos(b2);

  const d2dx = 0.52 * (2.41 * cosA2 * cosB2 - 1.17 * sinA2 * sinB2);
  const d2dy = 0.52 * (-1.83 * cosA2 * cosB2 - 2.67 * sinA2 * sinB2);

  const a3 = x * 4.13 + y * 3.29 - phase * 0.5;
  const b3 = x * 3.51 - y * 4.07 + 2.3;
  const sinA3 = Math.sin(a3);
  const cosA3 = Math.cos(a3);
  const sinB3 = Math.sin(b3);
  const cosB3 = Math.cos(b3);

  const d3dx = 0.26 * (4.13 * cosA3 * cosB3 - 3.51 * sinA3 * sinB3);
  const d3dy = 0.26 * (3.29 * cosA3 * cosB3 + 4.07 * sinA3 * sinB3);

  const c4 = Math.cos(x * 7.3 - y * 5.9 + phase * 0.8);
  const d4dx = 0.12 * 7.3 * c4;
  const d4dy = -0.12 * 5.9 * c4;

  return {
    x: d1dy + d2dy + d3dy + d4dy,
    y: -(d1dx + d2dx + d3dx + d4dx),
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Evaluates normalized velocity (vx, vy) and convergence coherence scalar in [0, 1]
 * across normalized [0, 1]^2 coordinates.
 */
export function sampleField(
  nx: number,
  ny: number,
  mode: FieldMode,
  phase = 0,
): { vx: number; vy: number; coherence: number } {
  if (mode === 'hero-basin') {
    // Coupled double-shear convergence manifold (structured region, not a point):
    // Independent turbulent trajectories interact with two unequal counter-rotating
    // flanking eddies and compress into a sweeping, S-curved oblique convergence region
    // arcing organically across the right-hand sculptural space.
    const u = nx - 0.44;
    const ridgeY =
      0.55 -
      0.46 * u +
      0.085 * Math.sin((nx - 0.34) * 5.0) -
      0.042 * Math.cos((nx - 0.52) * 3.1);
    const dRidgeDx =
      -0.46 +
      0.085 * 5.0 * Math.cos((nx - 0.34) * 5.0) +
      0.042 * 3.1 * Math.sin((nx - 0.52) * 3.1);

    const tNorm = Math.hypot(1, dRidgeDx) || 1;
    const tx = 1 / tNorm;
    const ty = dRidgeDx / tNorm;

    const distRidge = ny - ridgeY;
    const regionX = Math.exp(-Math.pow((nx - 0.72) / 0.29, 2));
    const ridgeBand = Math.exp(-Math.pow(distRidge / 0.165, 2));
    const throat = regionX * ridgeBand;

    // Orthogonal attraction toward the structured convergence corridor (not a point sink)
    const pullMag = (1.05 * regionX + 0.38) * Math.tanh(distRidge / 0.13);
    const pullX = ty * pullMag;
    const pullY = -tx * pullMag;

    // Two unequal counter-rotating flanking shear eddies that fold outer flows into the manifold
    // Eddy 1 (upper-mid clockwise shear)
    const e1x = nx - 0.6;
    const e1y = (ny - 0.26) * 0.88;
    const e1w = Math.exp(-(e1x * e1x + e1y * e1y) / 0.056) * 0.96;

    // Eddy 2 (lower-right counter-clockwise shear)
    const e2x = nx - 0.81;
    const e2y = (ny - 0.68) * 0.88;
    const e2w = Math.exp(-(e2x * e2x + e2y * e2y) / 0.064) * 1.08;

    // Eddy 3 (subtle far-right harmonic counter-fold sculpting an asymmetric outer silhouette)
    const e3x = nx - 0.94;
    const e3y = (ny - 0.36) * 0.88;
    const e3w = Math.exp(-(e3x * e3x + e3y * e3y) / 0.05) * 0.52;

    const vortexX = -e1y * e1w * 3.2 + e2y * e2w * 3.2 - e3y * e3w * 2.6;
    const vortexY = e1x * e1w * 3.2 - e2x * e2w * 3.2 + e3x * e3w * 2.6;

    // Controlled multi-scale divergence-free curl turbulence (rich outside, damped inside convergence region)
    const macroCurl = curlNoise(nx * 2.45 + 0.35, ny * 2.25 - 0.25, phase * 0.6);
    const microCurl = curlNoise(nx * 5.1 - 0.8, ny * 4.7 + 0.6, phase * 0.9);
    const turbScale = 1 - 0.72 * throat;

    const tangentWeight = 0.78 + 1.18 * throat;
    let vx =
      tx * tangentWeight +
      pullX * 0.62 +
      vortexX +
      macroCurl.x * (0.46 * turbScale) +
      microCurl.x * (0.11 * turbScale);
    let vy =
      ty * tangentWeight +
      pullY * 0.62 +
      vortexY +
      macroCurl.y * (0.46 * turbScale) +
      microCurl.y * (0.11 * turbScale);

    const mag = Math.hypot(vx, vy) || 1;
    vx /= mag;
    vy /= mag;

    // Layered coherence: peaks organically along braided manifold crests & flanking shear folds
    const braid = 0.52 + 0.48 * Math.cos(distRidge * 36 + nx * 9.5 - phase * 0.4);
    const eddyCrest = (e1w * 0.42 + e2w * 0.46 + e3w * 0.24) * (0.65 + 0.35 * Math.sin(nx * 14 - ny * 11));
    const leftQuiet = clamp01((nx - 0.24) / 0.28);
    const bottomQuiet = clamp01((0.9 - ny) / 0.2);

    const coherence = clamp01(
      (throat * (0.64 + 0.42 * braid) + eddyCrest * 0.48) *
        (0.25 + 0.75 * leftQuiet) *
        (0.3 + 0.7 * bottomQuiet),
    );
    return { vx, vy, coherence };
  }

  if (mode === 'interlude-phase') {
    // Full-bleed branching & reconverging dual-sheet harmonic wave field:
    // Laminar currents split around an asymmetric calm sanctuary on the center-left
    // and reconverge into braided harmonic crests across the upper and lower right.
    const voidX = nx - 0.34;
    const voidY = (ny - 0.52) * 1.15;
    const rVoid = Math.hypot(voidX, voidY) + 0.06;
    const voidMask = Math.exp(-(voidX * voidX + voidY * voidY) / 0.075);

    // Two graceful counter-arching harmonic sheets (upper & lower)
    const upperArch = 0.25 + 0.09 * Math.sin(nx * 4.4 - 0.4) - 0.08 * (nx - 0.5);
    const lowerArch = 0.78 - 0.1 * Math.sin(nx * 3.9 + 0.7) - 0.14 * (nx - 0.4);
    const dUpper = ny - upperArch;
    const dLower = ny - lowerArch;

    const upperBand = Math.exp(-Math.pow(dUpper / 0.15, 2));
    const lowerBand = Math.exp(-Math.pow(dLower / 0.16, 2));

    // Reconvergence pull on the right side (x > 0.55) merging sheets into a structured oblique crest
    const reconvX = 1 / (1 + Math.exp(-(nx - 0.56) * 6.5));
    const crestY = 0.46 - 0.24 * (nx - 0.58) + 0.06 * Math.sin((nx - 0.5) * 6.2);
    const dCrest = ny - crestY;
    const crestBand = Math.exp(-Math.pow(dCrest / 0.15, 2)) * reconvX;

    // Gentle counter-rotating fold eddies shaping organic dark troughs
    const f1x = nx - 0.66;
    const f1y = (ny - 0.22) * 0.9;
    const f1w = Math.exp(-(f1x * f1x + f1y * f1y) / 0.055) * 0.78;

    const f2x = nx - 0.74;
    const f2y = (ny - 0.78) * 0.9;
    const f2w = Math.exp(-(f2x * f2x + f2y * f2y) / 0.065) * 0.85;

    const curl = curlNoise(nx * 2.6 + 0.2, ny * 2.4 - 0.3, phase * 0.55);
    const micro = curlNoise(nx * 5.2 - 0.5, ny * 4.8 + 0.4, phase * 0.85);
    const turbScale = 1 - 0.65 * crestBand;

    // Smooth deflection around the quiet central sanctuary
    const deflectY = (voidY / rVoid) * voidMask * 0.72;
    const sheetPullY =
      -Math.tanh(dUpper / 0.12) * upperBand * (1 - reconvX) * 0.62 -
      Math.tanh(dLower / 0.12) * lowerBand * (1 - reconvX) * 0.62 -
      Math.tanh(dCrest / 0.12) * reconvX * 0.88;

    let vx =
      0.92 +
      0.42 * crestBand -
      f1y * f1w * 2.4 +
      f2y * f2w * 2.4 +
      curl.x * (0.34 * turbScale) +
      micro.x * (0.08 * turbScale);
    let vy =
      -0.14 * reconvX +
      deflectY +
      sheetPullY +
      f1x * f1w * 2.4 -
      f2x * f2w * 2.4 +
      curl.y * (0.34 * turbScale) +
      micro.y * (0.08 * turbScale);

    const mag = Math.hypot(vx, vy) || 1;
    vx /= mag;
    vy /= mag;

    const harmonic = 0.52 + 0.48 * Math.cos((dUpper * upperBand + dCrest * crestBand) * 34 + nx * 8);
    const coherence = clamp01(
      (crestBand * (0.68 + 0.36 * harmonic) +
        (upperBand + lowerBand) * 0.42 * (1 - 0.45 * voidMask) +
        (f1w + f2w) * 0.25) *
        (1 - 0.52 * voidMask),
    );
    return { vx, vy, coherence };
  }

  if (mode === 'scientific-manifold') {
    // Light-environment archival engraving: asymmetric dual-saddle topographic field
    // Sweeping laminar trajectories bend gracefully around an oblique equilibrium ridge
    // with fine harmonic density variation — completely distinct silhouette from hero.
    const u = nx - 0.5;
    const v = ny - 0.5;

    // Asymmetric saddle-arc equilibrium curve running lower-left -> upper-right
    const eqY = 0.68 - 0.42 * nx + 0.085 * Math.sin(nx * 5.2 + 0.35) - 0.03 * Math.cos(nx * 3.1);
    const dEqDx = -0.42 + 0.085 * 5.2 * Math.cos(nx * 5.2 + 0.35) + 0.03 * 3.1 * Math.sin(nx * 3.1);
    const tLen = Math.hypot(1, dEqDx) || 1;
    const tx = 1 / tLen;
    const ty = dEqDx / tLen;

    const dEq = ny - eqY;
    const eqBand = Math.exp(-Math.pow(dEq / 0.17, 2));

    // Twin asymmetric harmonic poles creating delicate engraved whorls above & below the ridge
    const p1x = nx - 0.32;
    const p1y = (ny - 0.3) * 0.92;
    const p1w = Math.exp(-(p1x * p1x + p1y * p1y) / 0.062) * 0.88;

    const p2x = nx - 0.72;
    const p2y = (ny - 0.7) * 0.92;
    const p2w = Math.exp(-(p2x * p2x + p2y * p2y) / 0.072) * 0.94;

    const curl = curlNoise(nx * 2.1 + 0.4, ny * 2.1 - 0.2, phase * 0.4);
    const pull = 0.68 * Math.tanh(dEq / 0.14) * (0.45 + 0.75 * eqBand);

    let vx =
      tx * (0.86 + 0.62 * eqBand) +
      ty * pull -
      p1y * p1w * 2.5 +
      p2y * p2w * 2.5 +
      curl.x * (0.24 * (1 - 0.55 * eqBand)) -
      0.06 * u * v;
    let vy =
      ty * (0.86 + 0.62 * eqBand) -
      tx * pull +
      p1x * p1w * 2.5 -
      p2x * p2w * 2.5 +
      curl.y * (0.24 * (1 - 0.55 * eqBand));

    const mag = Math.hypot(vx, vy) || 1;
    vx /= mag;
    vy /= mag;

    const striations = 0.5 + 0.5 * Math.cos(dEq * 32 + nx * 7.5);
    const coherence = clamp01(eqBand * (0.58 + 0.42 * striations) + (p1w + p2w) * 0.32);
    return { vx, vy, coherence };
  }

  if (mode === 'arch-coordination') {
    // 01 Coordination: Three independent autonomous fluid streams enter from distinct
    // exterior boundaries and braid organically into a shared oblique task corridor.
    const corridorY = 0.44 + 0.07 * Math.sin(nx * 4.5 - 0.6) - 0.12 * (nx - 0.5);
    const dCorr = ny - corridorY;
    const mergeGate = 1 / (1 + Math.exp(-(nx - 0.48) * 6.0));
    const corrBand = Math.exp(-Math.pow(dCorr / 0.16, 2)) * (0.35 + 0.65 * mergeGate);

    // Subtle flanking shear eddies creating three distinct external stream identities
    const s1x = nx - 0.24;
    const s1y = ny - 0.24;
    const s1w = Math.exp(-(s1x * s1x + s1y * s1y) / 0.045) * 0.68;

    const s2x = nx - 0.28;
    const s2y = ny - 0.74;
    const s2w = Math.exp(-(s2x * s2x + s2y * s2y) / 0.05) * 0.72;

    const curl = curlNoise(nx * 2.3, ny * 2.2, phase * 0.5);
    const pullY = -Math.tanh(dCorr / 0.13) * (0.32 + 1.05 * mergeGate);

    let vx =
      0.88 +
      0.46 * corrBand -
      s1y * s1w * 1.9 +
      s2y * s2w * 1.9 +
      curl.x * (0.32 * (1 - 0.6 * mergeGate));
    let vy =
      pullY +
      s1x * s1w * 1.9 -
      s2x * s2w * 1.9 +
      0.16 * Math.cos(nx * 4.5 - 0.6) * (1 - 0.5 * mergeGate) +
      curl.y * (0.3 * (1 - 0.6 * mergeGate));

    const mag = Math.hypot(vx, vy) || 1;
    const braid = 0.55 + 0.45 * Math.cos(dCorr * 34 + nx * 8);
    const coherence = clamp01(corrBand * (0.62 + 0.42 * braid) + (s1w + s2w) * 0.24);
    return { vx: vx / mag, vy: vy / mag, coherence };
  }

  if (mode === 'arch-commitment') {
    // 02 Commitment: Broad organic turbulence entering a curved hyperbolic potential envelope
    // that smoothly constrains trajectories inside a frozen acceptance corridor.
    const throatCenter = 0.53;
    const axisY = 0.5 + 0.045 * Math.sin((nx - 0.2) * 3.8);
    const halfWidth = 0.105 + 0.27 * Math.pow(Math.abs(nx - throatCenter) * 1.82, 1.55);
    const dy = ny - axisY;
    const outside = Math.max(0, Math.abs(dy) - halfWidth);
    const restore = -Math.sign(dy) * (outside * 5.6 + Math.tanh(dy / 0.18) * 0.75);
    const curl = curlNoise(nx * 2.9, ny * 2.7, phase);
    const damp = Math.exp(-Math.pow((nx - throatCenter) / 0.26, 2));

    let vx = 0.96 + 0.58 * damp + curl.x * (0.28 * (1 - 0.82 * damp));
    let vy = restore + 0.08 * Math.cos((nx - 0.2) * 3.8) + curl.y * (0.54 * (1 - 0.84 * damp));
    const mag = Math.hypot(vx, vy) || 1;
    const insideCorridor = Math.exp(-Math.pow(dy / Math.max(0.085, halfWidth), 2));
    const braid = 0.58 + 0.42 * Math.cos(dy * 42);
    return {
      vx: vx / mag,
      vy: vy / mag,
      coherence: clamp01(insideCorridor * (0.4 + 0.62 * damp * braid)),
    };
  }

  if (mode === 'arch-verification') {
    // 03 Verification: Spectral signal separation — complex organic turbulence on the left
    // passes through an evaluation boundary (x = 0.36) and resolves into 4 silky eigen-ribbons.
    const gate = 1 / (1 + Math.exp(-(nx - 0.36) * 11));
    const channels = [0.2, 0.41, 0.61, 0.81];
    let nearest = channels[0];
    let minD = Math.abs(ny - channels[0]);
    for (let i = 1; i < channels.length; i++) {
      const d = Math.abs(ny - channels[i]);
      if (d < minD) {
        minD = d;
        nearest = channels[i];
      }
    }
    const curl = curlNoise(nx * 3.6, ny * 3.5, phase);
    const micro = curlNoise(nx * 6.4, ny * 6.1, phase * 1.2);
    const waveTilt = 0.03 * Math.sin((nx - 0.36) * 5.5) * gate;
    const pullY = (nearest + waveTilt - ny) * 6.4;

    let vx = 0.78 + 0.56 * gate + (curl.x * 0.48 + micro.x * 0.14) * (1 - gate);
    let vy = pullY * gate + (curl.y * 0.84 + micro.y * 0.2) * (1 - gate);
    const mag = Math.hypot(vx, vy) || 1;
    const channelLock = Math.exp(-Math.pow(minD / 0.048, 2));
    return { vx: vx / mag, vy: vy / mag, coherence: clamp01(gate * channelLock) };
  }

  // 04 arch-settlement: Coherent converged manifold gracefully bifurcating across a
  // policy separatrix (x = 0.42) into 3 distinct curved resolution basins.
  const splitX = 0.42;
  const postSplit = 1 / (1 + Math.exp(-(nx - splitX) * 9.0));
  const preCenter = 0.5 + 0.04 * Math.sin(nx * 6.2);
  const targetY = ny < 0.46 ? 0.22 : ny < 0.7 ? 0.54 : 0.83;
  const sinkX = 0.9;
  const dx = sinkX - nx;
  const dy = targetY - ny;
  const gentleCurl = curlNoise(nx * 2.2, ny * 2.2, phase * 0.4);

  let vx =
    (1 - postSplit) * 1.05 +
    postSplit * Math.max(0.45, dx * 1.5) +
    gentleCurl.x * (0.14 * (1 - 0.65 * postSplit));
  let vy =
    (1 - postSplit) * ((preCenter - ny) * 0.85) +
    postSplit * (dy * 2.35) +
    gentleCurl.y * (0.16 * (1 - 0.65 * postSplit));
  const mag = Math.hypot(vx, vy) || 1;
  const basinDist = Math.abs(ny - targetY);
  const basinLock = Math.exp(-Math.pow(basinDist / 0.09, 2));
  const primaryBoost = targetY === 0.22 ? 0.32 : 0.1;
  const coherence = clamp01(
    (1 - postSplit) * Math.exp(-Math.pow((ny - preCenter) / 0.18, 2)) * 0.52 +
      postSplit * (basinLock * 0.72 + primaryBoost),
  );
  return { vx: vx / mag, vy: vy / mag, coherence };
}

/** Fourth-order Runge-Kutta (RK4) streamline integrator over normalized [0, 1]^2. */
export function integrateStreamline(
  startX: number,
  startY: number,
  mode: FieldMode,
  steps: number,
  stepSize: number,
  phase = 0,
): Streamline {
  const points: StreamlineSample[] = [];
  let x = startX;
  let y = startY;
  let coherenceSum = 0;

  for (let i = 0; i < steps; i++) {
    if (x < -0.04 || x > 1.04 || y < -0.04 || y > 1.04) break;

    const k1 = sampleField(x, y, mode, phase);
    const k2 = sampleField(x + 0.5 * stepSize * k1.vx, y + 0.5 * stepSize * k1.vy, mode, phase);
    const k3 = sampleField(x + 0.5 * stepSize * k2.vx, y + 0.5 * stepSize * k2.vy, mode, phase);
    const k4 = sampleField(x + stepSize * k3.vx, y + stepSize * k3.vy, mode, phase);

    const vx = (k1.vx + 2 * k2.vx + 2 * k3.vx + k4.vx) / 6;
    const vy = (k1.vy + 2 * k2.vy + 2 * k3.vy + k4.vy) / 6;
    const speed = Math.hypot(vx, vy);

    points.push({ x, y, coherence: k1.coherence, speed });
    coherenceSum += k1.coherence;

    x += vx * stepSize;
    y += vy * stepSize;
  }

  const meanCoherence = points.length > 0 ? coherenceSum / points.length : 0;
  return {
    points,
    meanCoherence,
    accent: meanCoherence > 0.52,
  };
}

/** Generates a stratified, non-clumping ensemble of RK4 streamlines. */
export function generateStreamlineEnsemble(
  mode: FieldMode,
  count: number,
  steps: number,
  stepSize: number,
  seed = 202604,
  phase = 0,
): Streamline[] {
  const rng = createSeededRng(seed);
  const lines: Streamline[] = [];

  if (mode === 'hero-basin') {
    // Curated multi-strata asymmetric seeding with deliberately varied trajectory lengths,
    // localized harmonic density ribbons, and organic negative-space breathing pockets.

    // 1. Far-field atmospheric background drift (~22%): sparse long whisper curves across canvas
    const farCount = Math.max(12, Math.round(count * 0.22));
    for (let i = 0; i < farCount; i++) {
      const t = (i + 0.5) / farCount;
      let sx: number;
      let sy: number;
      if (i % 3 === 0) {
        sx = 0.12 + t * 0.74;
        sy = 0.02 + rng() * 0.16;
      } else if (i % 3 === 1) {
        sx = 0.18 + rng() * 0.28;
        sy = 0.16 + t * 0.68;
      } else {
        sx = 0.42 + t * 0.54;
        sy = 0.76 + rng() * 0.16;
      }
      const variedSteps = Math.round(steps * (0.62 + rng() * 0.46));
      const line = integrateStreamline(clamp01(sx), clamp01(sy), mode, variedSteps, stepSize, phase);
      if (line.points.length >= 10) lines.push(line);
    }

    // 2. Flanking shear-eddy folds (~28%): curved ribbons wrapping around upper-mid & lower-right eddies
    const eddyCount = Math.max(16, Math.round(count * 0.28));
    for (let i = 0; i < eddyCount; i++) {
      const u = i / eddyCount;
      // Harmonic density clustering creates rich dark troughs between luminous folded ribbons
      const cluster = u + 0.048 * Math.sin(u * Math.PI * 8);
      const isUpper = i % 2 === 0;
      const cx = isUpper ? 0.58 : 0.79;
      const cy = isUpper ? 0.27 : 0.67;
      const angle = (isUpper ? -2.6 : -0.4) + cluster * Math.PI * 1.85;
      const radius = 0.07 + ((i % 7) / 6) * 0.21 + (rng() - 0.5) * 0.025;
      const sx = cx + Math.cos(angle) * radius;
      const sy = cy + Math.sin(angle) * radius * 0.92;
      if (sx < 0.16 || sx > 1.02 || sy < -0.02 || sy > 0.94) continue;
      const variedSteps = Math.round(steps * (0.46 + rng() * 0.52));
      const line = integrateStreamline(sx, sy, mode, variedSteps, stepSize, phase);
      if (line.points.length >= 10) lines.push(line);
    }

    // 3. Structured convergence manifold ribbons (~34%): long braided strata sweeping through the core region
    const manifoldCount = Math.max(18, Math.round(count * 0.34));
    for (let i = 0; i < manifoldCount; i++) {
      const u = i / manifoldCount;
      // Tightly stratified multi-band packets with breathing gaps
      const packet = Math.floor(u * 6) / 6;
      const within = (u * 6) % 1;
      const sx = 0.28 + packet * 0.44 + (rng() - 0.5) * 0.05;
      const ridgeAtX =
        0.55 -
        0.46 * (sx - 0.44) +
        0.085 * Math.sin((sx - 0.34) * 5.0) -
        0.042 * Math.cos((sx - 0.52) * 3.1);
      const offset = (within - 0.5) * 0.34 + 0.03 * Math.sin(within * Math.PI * 4);
      const sy = ridgeAtX + offset;
      if (sx < 0.18 || sx > 0.98 || sy < 0.02 || sy > 0.92) continue;
      const variedSteps = Math.round(steps * (0.72 + rng() * 0.38));
      const line = integrateStreamline(sx, sy, mode, variedSteps, stepSize, phase);
      if (line.points.length >= 12) lines.push(line);
    }

    // 4. Localized foreground shear filaments (~16%): shorter high-curvature threads along convergence crests
    const microCount = Math.max(10, count - farCount - eddyCount - manifoldCount);
    for (let i = 0; i < microCount; i++) {
      const u = i / microCount;
      const sx = 0.46 + u * 0.44 + (rng() - 0.5) * 0.04;
      const ridgeAtX =
        0.55 -
        0.46 * (sx - 0.44) +
        0.085 * Math.sin((sx - 0.34) * 5.0) -
        0.042 * Math.cos((sx - 0.52) * 3.1);
      const sy = ridgeAtX + (rng() - 0.5) * 0.22;
      if (sy < 0.04 || sy > 0.9) continue;
      const shortSteps = Math.round(steps * (0.3 + rng() * 0.34));
      const line = integrateStreamline(sx, sy, mode, shortSteps, stepSize, phase);
      if (line.points.length >= 8) lines.push(line);
    }

    return lines;
  }

  if (mode === 'interlude-phase') {
    // Curated dual-sheet harmonic seeding with dark breathing pockets & varied trajectory lengths
    const farCount = Math.max(14, Math.round(count * 0.24));
    for (let i = 0; i < farCount; i++) {
      const t = (i + 0.5) / farCount;
      const sx = i % 2 === 0 ? rng() * 0.22 : 0.18 + t * 0.72;
      const sy = i % 2 === 0 ? 0.04 + t * 0.92 : i % 4 === 1 ? 0.04 + rng() * 0.22 : 0.74 + rng() * 0.22;
      const variedSteps = Math.round(steps * (0.62 + rng() * 0.45));
      const line = integrateStreamline(clamp01(sx), clamp01(sy), mode, variedSteps, stepSize, phase);
      if (line.points.length >= 8) lines.push(line);
    }

    // Upper & lower arching ribbons framing the central breathing sanctuary
    const archCount = Math.max(20, Math.round(count * 0.42));
    for (let i = 0; i < archCount; i++) {
      const u = i / archCount;
      const cluster = u + 0.042 * Math.sin(u * Math.PI * 10);
      const isUpper = i % 2 === 0;
      const sx = 0.02 + cluster * 0.58;
      const baseArch = isUpper
        ? 0.25 + 0.09 * Math.sin(sx * 4.4 - 0.4) - 0.08 * (sx - 0.5)
        : 0.78 - 0.1 * Math.sin(sx * 3.9 + 0.7) - 0.14 * (sx - 0.4);
      const sy = clamp01(baseArch + (rng() - 0.5) * 0.24);
      const variedSteps = Math.round(steps * (0.68 + rng() * 0.42));
      const line = integrateStreamline(clamp01(sx), sy, mode, variedSteps, stepSize, phase);
      if (line.points.length >= 8) lines.push(line);
    }

    // Reconverging braided crest packets on the right
    const crestCount = Math.max(12, count - farCount - archCount);
    for (let i = 0; i < crestCount; i++) {
      const u = i / crestCount;
      const sx = 0.44 + u * 0.48 + (rng() - 0.5) * 0.04;
      const crestY = 0.46 - 0.24 * (sx - 0.58) + 0.06 * Math.sin((sx - 0.5) * 6.2);
      const sy = clamp01(crestY + (rng() - 0.5) * 0.28);
      const variedSteps = Math.round(steps * (0.36 + rng() * 0.54));
      const line = integrateStreamline(clamp01(sx), sy, mode, variedSteps, stepSize, phase);
      if (line.points.length >= 8) lines.push(line);
    }

    return lines;
  }

  if (mode === 'scientific-manifold') {
    // Archival light-paper multi-strata seeding: sweeping ridge packets + flanking engraved whorls
    const ridgeCount = Math.max(20, Math.round(count * 0.46));
    for (let i = 0; i < ridgeCount; i++) {
      const u = i / ridgeCount;
      const packet = Math.floor(u * 5) / 5;
      const within = (u * 5) % 1;
      const sx = 0.02 + packet * 0.55 + rng() * 0.08;
      const eqY = 0.68 - 0.42 * sx + 0.085 * Math.sin(sx * 5.2 + 0.35) - 0.03 * Math.cos(sx * 3.1);
      const sy = clamp01(eqY + (within - 0.5) * 0.46);
      const variedSteps = Math.round(steps * (0.65 + rng() * 0.42));
      const line = integrateStreamline(clamp01(sx), sy, mode, variedSteps, stepSize, phase);
      if (line.points.length >= 8) lines.push(line);
    }

    const whorlCount = Math.max(14, Math.round(count * 0.34));
    for (let i = 0; i < whorlCount; i++) {
      const isUpper = i % 2 === 0;
      const cx = isUpper ? 0.32 : 0.72;
      const cy = isUpper ? 0.3 : 0.7;
      const angle = (i / whorlCount) * Math.PI * 2.4 + (rng() - 0.5) * 0.25;
      const radius = 0.06 + ((i % 7) / 6) * 0.22;
      const sx = clamp01(cx + Math.cos(angle) * radius);
      const sy = clamp01(cy + Math.sin(angle) * radius);
      const variedSteps = Math.round(steps * (0.42 + rng() * 0.5));
      const line = integrateStreamline(sx, sy, mode, variedSteps, stepSize, phase);
      if (line.points.length >= 8) lines.push(line);
    }

    const outerCount = Math.max(8, count - ridgeCount - whorlCount);
    for (let i = 0; i < outerCount; i++) {
      const sx = rng() * 0.85;
      const sy = 0.04 + ((i + rng()) / outerCount) * 0.92;
      const variedSteps = Math.round(steps * (0.48 + rng() * 0.46));
      const line = integrateStreamline(sx, sy, mode, variedSteps, stepSize, phase);
      if (line.points.length >= 8) lines.push(line);
    }

    return lines;
  }

  // Curated seeding for the 4 Convergence Observatory architecture modes
  const cols = Math.max(1, Math.round(Math.sqrt(count * 1.45)));
  const rows = Math.max(1, Math.ceil(count / cols));

  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);

    let sx = (col + rng()) / cols;
    let sy = (row + rng()) / rows;
    let variedSteps = Math.round(steps * (0.58 + rng() * 0.48));

    if (mode === 'arch-coordination' && i % 3 !== 0) {
      // Three distinct incoming agent streams braiding into the shared corridor
      const stream = i % 3;
      sx = rng() * 0.34;
      sy =
        stream === 1
          ? clamp01(0.2 + (rng() - 0.5) * 0.24)
          : clamp01(0.74 + (rng() - 0.5) * 0.24);
      variedSteps = Math.round(steps * (0.78 + rng() * 0.34));
    } else if (
      (mode === 'arch-commitment' || mode === 'arch-verification' || mode === 'arch-settlement') &&
      i % 5 !== 0
    ) {
      // Rich harmonic packets entering from left boundary and mid-field for full traversal
      const packetPhase = ((i % 12) / 12) + 0.035 * Math.sin(i * 1.4);
      sx = i % 2 === 0 ? rng() * 0.16 : 0.14 + rng() * 0.44;
      sy = clamp01(0.05 + packetPhase * 0.9 + (rng() - 0.5) * 0.05);
      variedSteps = Math.round(steps * (0.76 + rng() * 0.36));
    }

    const line = integrateStreamline(sx, sy, mode, variedSteps, stepSize, phase);
    if (line.points.length >= 6) {
      lines.push(line);
    }
  }

  return lines;
}

/** Computes aggregate improvement percentage matching lib/pilot-verifier/evidence.ts. */
export function computeGasImprovementPct(baseline: number, candidate: number): number {
  if (baseline <= 0) return 0;
  return ((baseline - candidate) / baseline) * 100;
}
