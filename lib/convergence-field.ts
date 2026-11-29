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
    // One dominant, sculptural analytical convergence formation:
    // Smooth laminar trajectories sweep cleanly from mid-canvas and contract into
    // a single asymmetric phase-space singularity on the right with a quiet dark eye,
    // modulated by a subtle harmonic wave for fine-art caustic density bands.
    const fx = 0.77;
    const fy = 0.44;

    const dx = nx - fx;
    const dy = (ny - fy) * 1.14;
    const r = Math.hypot(dx, dy) + 0.008;
    const theta = Math.atan2(dy, dx);

    // Smooth radial blend from far-field laminar sweep to near-field logarithmic spiral
    const capture = Math.exp(-Math.pow(r / 0.43, 1.85));
    const coreRing = 0.092;
    const harmonic = 0.052 * Math.sin(theta * 2 - r * 15 + phase * 0.45);

    // Tangential counter-clockwise orbital velocity + graceful inward contraction
    const tangX = -dy / r;
    const tangY = dx / r;
    const radX = -dx / r;
    const radY = -dy / r;

    const spiralWeight = capture * (1.32 + harmonic);
    const inwardPull = capture * (0.36 + 0.36 * Math.tanh((r - coreRing) * 6.5));

    // Gentle far-field sweeping laminar inflow guiding curves smoothly toward the focal basin
    const sweepAngle = -0.16 + 0.32 * Math.sin((ny - 0.45) * 2.1);
    const sweepWeight = (1 - capture) * 0.92;

    let vx = tangX * spiralWeight + radX * inwardPull + Math.cos(sweepAngle) * sweepWeight;
    let vy = tangY * spiralWeight + radY * inwardPull + Math.sin(sweepAngle) * sweepWeight;

    const mag = Math.hypot(vx, vy) || 1;
    vx /= mag;
    vy /= mag;

    // Controlled coherence: peaks along the luminous convergence shell (r ≈ 0.14) while
    // keeping a refined dark center eye and quiet left/bottom typography sanctuaries.
    const shell = Math.exp(-Math.pow((r - 0.145) / 0.105, 2));
    const eyeFade = clamp01((r - 0.048) / 0.045);
    const caustic = 0.58 + 0.42 * Math.cos(theta * 2 - r * 18);
    const leftQuiet = clamp01((nx - 0.32) / 0.28);
    const bottomQuiet = clamp01((0.84 - ny) / 0.22);

    const coherence = clamp01(
      shell * (0.68 + 0.32 * caustic) * eyeFade * (0.2 + 0.8 * leftQuiet) * (0.3 + 0.7 * bottomQuiet),
    );
    return { vx, vy, coherence };
  }

  if (mode === 'interlude-phase') {
    // Colliding counter-rotating computational gyres folding along an oblique
    // shear convergence ridge — refined low-noise analytical flow distinct from hero.
    const g1x = 0.26;
    const g1y = 0.24;
    const g2x = 0.76;
    const g2y = 0.74;

    const dx1 = nx - g1x;
    const dy1 = ny - g1y;
    const r1 = Math.hypot(dx1, dy1) + 0.04;

    const dx2 = nx - g2x;
    const dy2 = ny - g2y;
    const r2 = Math.hypot(dx2, dy2) + 0.04;

    // Oblique shear seam from bottom-left (0.04, 0.86) to top-right (0.96, 0.14)
    const seamY = 0.84 - 0.7 * nx + 0.045 * Math.sin(nx * Math.PI * 2.4);
    const distSeam = ny - seamY;
    const seamEnvelope = Math.exp(-Math.pow(distSeam / 0.15, 2));

    const seamTx = 0.82;
    const seamTy = -0.57 + 0.1 * Math.cos(nx * Math.PI * 2.4);

    const curl = curlNoise(nx * 2.2, ny * 2.1, phase);
    const w1 = 0.52 / (r1 * r1 + 0.11);
    const w2 = 0.52 / (r2 * r2 + 0.11);

    let vx =
      (-dy1 * 0.68 - dx1 * 0.1) * w1 * 0.2 +
      (dy2 * 0.68 - dx2 * 0.1) * w2 * 0.2 +
      seamTx * (0.55 + 1.65 * seamEnvelope) +
      curl.x * (0.18 * (1 - 0.6 * seamEnvelope));
    let vy =
      (dx1 * 0.68 - dy1 * 0.1) * w1 * 0.2 +
      (-dx2 * 0.68 - dy2 * 0.1) * w2 * 0.2 +
      seamTy * (0.55 + 1.65 * seamEnvelope) -
      distSeam * 2.1 * seamEnvelope +
      curl.y * (0.18 * (1 - 0.6 * seamEnvelope));

    const mag = Math.hypot(vx, vy) || 1;
    vx /= mag;
    vy /= mag;

    const striations = Math.pow(0.5 + 0.5 * Math.cos(distSeam * 36 - phase), 2);
    const coherence = clamp01(seamEnvelope * (0.68 + 0.32 * striations) + Math.exp(-r1 * 4.8) * 0.2);
    return { vx, vy, coherence };
  }

  if (mode === 'scientific-manifold') {
    // Precision twin-focus topological dipole engraving on paper (silky laminar flow)
    const f1x = 0.31;
    const f1y = 0.42;
    const f2x = 0.7;
    const f2y = 0.57;

    const d1x = nx - f1x;
    const d1y = ny - f1y;
    const r1 = Math.hypot(d1x, d1y) + 0.03;

    const d2x = nx - f2x;
    const d2y = ny - f2y;
    const r2 = Math.hypot(d2x, d2y) + 0.03;

    const w1 = 1 / (r1 * r1 + 0.05);
    const w2 = 1 / (r2 * r2 + 0.05);
    const curl = curlNoise(nx * 2.0, ny * 2.0, phase);

    let vx =
      (-d1y * 0.9 - d1x * 0.38) * w1 * 0.17 +
      (d2y * 0.9 - d2x * 0.44) * w2 * 0.17 +
      0.62 +
      curl.x * 0.09;
    let vy =
      (d1x * 0.9 - d1y * 0.38) * w1 * 0.17 +
      (-d2x * 0.9 - d2y * 0.44) * w2 * 0.17 +
      curl.y * 0.09;

    const mag = Math.hypot(vx, vy) || 1;
    vx /= mag;
    vy /= mag;

    const bridgeDist = Math.abs(ny - 0.5 - 0.38 * (nx - 0.5));
    const manifoldLine = Math.exp(-Math.pow(bridgeDist / 0.11, 2));
    const coreGlow = Math.exp(-r1 * 4.5) + Math.exp(-r2 * 4.5);
    const coherence = clamp01(manifoldLine * 0.68 + coreGlow * 0.52);
    return { vx, vy, coherence };
  }

  if (mode === 'arch-coordination') {
    // 01 Coordination: Multiple independent autonomous trajectories traversing
    // a shared coordinate field with localized interaction eddies.
    const curl = curlNoise(nx * 3.8 + 0.3, ny * 3.4 - 0.2, phase);
    const swirlA = Math.exp(-Math.hypot(nx - 0.32, ny - 0.35) * 4.2);
    const swirlB = Math.exp(-Math.hypot(nx - 0.68, ny - 0.64) * 4.2);
    let vx = 0.55 + curl.x * 0.92 + (ny - 0.35) * swirlA * 1.4 - (ny - 0.64) * swirlB * 1.4;
    let vy = curl.y * 0.96 - (nx - 0.32) * swirlA * 1.4 + (nx - 0.68) * swirlB * 1.4;
    const mag = Math.hypot(vx, vy) || 1;
    const coherence = clamp01(0.24 + 0.55 * (swirlA + swirlB) + 0.22 * Math.abs(curl.x));
    return { vx: vx / mag, vy: vy / mag, coherence };
  }

  if (mode === 'arch-commitment') {
    // 02 Commitment: Hyperbolic potential throat compressing dispersed trajectories
    // through an agreed scope corridor at x ∈ [0.35, 0.72].
    const throatCenter = 0.52;
    const halfWidth = 0.11 + 0.26 * Math.pow(Math.abs(nx - throatCenter) * 1.85, 1.6);
    const dy = ny - 0.5;
    const outside = Math.max(0, Math.abs(dy) - halfWidth);
    const restore = -Math.sign(dy) * (outside * 5.2 + Math.abs(dy) * 0.95);
    const curl = curlNoise(nx * 2.8, ny * 2.8, phase);
    const damp = Math.exp(-Math.pow((nx - throatCenter) / 0.28, 2));
    let vx = 1.0 + 0.45 * damp;
    let vy = restore + curl.y * (0.48 * (1 - 0.78 * damp));
    const mag = Math.hypot(vx, vy) || 1;
    const insideCorridor = Math.exp(-Math.pow(dy / Math.max(0.08, halfWidth), 2));
    return { vx: vx / mag, vy: vy / mag, coherence: clamp01(insideCorridor * (0.45 + 0.55 * damp)) };
  }

  if (mode === 'arch-verification') {
    // 03 Verification: Spectral signal separation — dispersed incoming flow locks
    // into 4 quantized, measurable eigen-channels past the evaluation boundary x = 0.38.
    const gate = 1 / (1 + Math.exp(-(nx - 0.36) * 11));
    const channels = [0.22, 0.41, 0.6, 0.79];
    let nearest = channels[0];
    let minD = Math.abs(ny - channels[0]);
    for (let i = 1; i < channels.length; i++) {
      const d = Math.abs(ny - channels[i]);
      if (d < minD) {
        minD = d;
        nearest = channels[i];
      }
    }
    const curl = curlNoise(nx * 4.2, ny * 4.0, phase);
    const pullY = (nearest - ny) * 6.8;
    let vx = 0.78 + 0.52 * gate + curl.x * (0.45 * (1 - gate));
    let vy = pullY * gate + curl.y * (0.85 * (1 - gate));
    const mag = Math.hypot(vx, vy) || 1;
    const channelLock = Math.exp(-Math.pow(minD / 0.045, 2));
    return { vx: vx / mag, vy: vy / mag, coherence: clamp01(gate * channelLock) };
  }

  // 04 arch-settlement: Separatrix bifurcation routing verified work into
  // distinct policy-defined resolution basins (Accept & Compensate / Review Challenge / Return).
  const splitX = 0.42;
  const postSplit = 1 / (1 + Math.exp(-(nx - splitX) * 9.5));
  const targetY = ny < 0.48 ? 0.25 : ny < 0.72 ? 0.56 : 0.82;
  const sinkX = 0.84;
  const dx = sinkX - nx;
  const dy = targetY - ny;
  let vx = (1 - postSplit) * 1.0 + postSplit * Math.max(0.35, dx * 1.55);
  let vy = (1 - postSplit) * ((0.5 - ny) * 0.45) + postSplit * (dy * 2.45);
  const mag = Math.hypot(vx, vy) || 1;
  const basinDist = Math.hypot(nx - sinkX, ny - targetY);
  const coherence = clamp01(
    postSplit * (Math.exp(-basinDist * 2.8) * 0.82 + (targetY === 0.25 ? 0.35 : 0.15)),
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
    if (mode === 'hero-basin') {
      const distEye = Math.hypot(x - 0.77, (y - 0.44) * 1.14);
      if (distEye < 0.056) break;
    }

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
    const fx = 0.77;
    const fy = 0.44;

    // 1. Outer laminar sheaf (~40%): sweeping trajectories entering cleanly from mid-canvas & top/right
    const outerCount = Math.max(12, Math.round(count * 0.4));
    for (let i = 0; i < outerCount; i++) {
      const t = (i + 0.5) / outerCount;
      let sx: number;
      let sy: number;
      if (i % 3 === 0) {
        sx = 0.34 + t * 0.65;
        sy = 0.02 + (rng() - 0.5) * 0.05;
      } else if (i % 3 === 1) {
        sx = 0.38 + rng() * 0.14;
        sy = 0.08 + t * 0.7;
      } else {
        sx = 0.48 + t * 0.5;
        sy = 0.8 + (rng() - 0.5) * 0.05;
      }
      const line = integrateStreamline(clamp01(sx), clamp01(sy), mode, steps, stepSize, phase);
      if (line.points.length >= 10) lines.push(line);
    }

    // 2. Sculptural caustic spiral ribbons (~38%): harmonically spaced concentric rings
    const midCount = Math.max(12, Math.round(count * 0.38));
    const ringCount = 6;
    for (let i = 0; i < midCount; i++) {
      const ringIdx = i % ringCount;
      const posInRing = Math.floor(i / ringCount) / Math.max(1, Math.ceil(midCount / ringCount));
      const baseAngle = posInRing * Math.PI * 2 + ringIdx * 0.42;
      const angle = baseAngle + 0.14 * Math.sin(baseAngle * 2);
      const radius = 0.165 + (ringIdx / (ringCount - 1)) * 0.3 + (rng() - 0.5) * 0.012;
      const sx = fx + Math.cos(angle) * radius;
      const sy = fy + (Math.sin(angle) * radius) / 1.14;
      if (sx < 0.3 || sx > 1.02 || sy < -0.02 || sy > 0.9) continue;
      const line = integrateStreamline(sx, sy, mode, steps, stepSize, phase);
      if (line.points.length >= 10) lines.push(line);
    }

    // 3. Inner luminous focal harmonics (~22%): tight cobalt shell orbiting the quiet eye
    const innerCount = Math.max(8, count - outerCount - midCount);
    for (let i = 0; i < innerCount; i++) {
      const u = i / innerCount;
      const angle = u * Math.PI * 2 * 2 + 0.16 * Math.sin(u * Math.PI * 4);
      const radius = 0.082 + (i % 5) * 0.02 + (rng() - 0.5) * 0.006;
      const sx = fx + Math.cos(angle) * radius;
      const sy = fy + (Math.sin(angle) * radius) / 1.14;
      const line = integrateStreamline(sx, sy, mode, Math.round(steps * 0.72), stepSize, phase);
      if (line.points.length >= 8) lines.push(line);
    }

    return lines;
  }

  const cols = Math.max(1, Math.round(Math.sqrt(count * 1.45)));
  const rows = Math.max(1, Math.ceil(count / cols));

  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);

    let sx = (col + rng()) / cols;
    let sy = (row + rng()) / rows;

    if (mode === 'interlude-phase' && i % 3 === 0) {
      // Concentrate density near the oblique diagonal shear ridge
      sx = rng();
      const seamY = 0.84 - 0.7 * sx;
      sy = clamp01(seamY + (rng() - 0.5) * 0.3);
    } else if (
      (mode === 'arch-commitment' || mode === 'arch-verification' || mode === 'arch-settlement') &&
      i % 2 === 0
    ) {
      // Seed clean left-edge entrants so trajectories visibly traverse the full transformation
      sx = rng() * 0.26;
      sy = 0.06 + rng() * 0.88;
    }

    const line = integrateStreamline(sx, sy, mode, steps, stepSize, phase);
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
