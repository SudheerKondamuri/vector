/**
 * Mathematical Convergence Vector-Field Engine
 *
 * Shared mathematical language powering both dark Generative Convergence
 * artworks and light Scientific Convergence engraving plates.
 *
 * Pure, deterministic functions (no DOM dependencies) so rendering behavior
 * can be verified cleanly with unit tests.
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

export type FieldMode =
  | 'hero-basin'
  | 'interlude-phase'
  | 'scientific-manifold'
  | 'cell-coordination'
  | 'cell-commitment'
  | 'cell-verification'
  | 'cell-settlement';

/** Fast deterministic PRNG (Mulberry32) so artwork is reproducible and crisp on first paint. */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth 2D trigonometric pseudo-potential used to derive divergence-free curl fields. */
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

/** Exact analytical curl (dPsi/dy, -dPsi/dx) — 4x faster than finite differences. */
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
 * Evaluates the normalized velocity vector and local coherence scalar in [0, 1]
 * for coordinates (nx, ny) in [0, 1] x [0, 1].
 */
export function sampleField(
  nx: number,
  ny: number,
  mode: FieldMode,
  phase = 0,
): { vx: number; vy: number; coherence: number } {
  if (mode === 'hero-basin') {
    // Asymmetric focal convergence basin in upper-right so lower-left headline breathes cleanly.
    const cx = 0.67;
    const cy = 0.43;
    const dx = nx - cx;
    const dy = (ny - cy) * 0.82;
    const r = Math.hypot(dx, dy) + 1e-4;

    // Swirl + gentle radial convergence toward an elliptical equilibrium manifold (r ≈ 0.19)
    const targetR = 0.19;
    const radialPull = (targetR - r) * 2.85;
    const swirl = 1.65 / (0.18 + r * 1.45);

    const ux = dx / r;
    const uy = dy / r;
    const tx = -uy;
    const ty = ux;

    // Domain-warped curl turbulence scaled down inside the coherent ring
    const warp = curlNoise(nx * 2.5 + 0.4, ny * 2.5 - 0.3, phase);
    const curl = curlNoise(nx * 3.2 + warp.x * 0.22, ny * 3.2 + warp.y * 0.22, phase * 0.7);

    const ringProximity = Math.exp(-Math.pow((r - targetR) / 0.145, 2));
    const turbulenceWeight = 0.52 * (1 - 0.55 * ringProximity);

    // Subtle secondary diagonal current entering from top-left toward the focal basin
    const inflowX = 0.38 * Math.exp(-r * 1.1);
    const inflowY = 0.12 * Math.sin(nx * Math.PI * 1.8 + phase * 0.3);

    let vx = tx * swirl + ux * radialPull + curl.x * turbulenceWeight + inflowX;
    let vy = ty * swirl + uy * radialPull + curl.y * turbulenceWeight + inflowY;

    const mag = Math.hypot(vx, vy) || 1;
    vx /= mag;
    vy /= mag;

    // Coherence peaks along the convergence manifold ridge & subtle harmonic ripples
    const ripple = 0.5 + 0.5 * Math.cos(r * 34 - Math.atan2(dy, dx) * 3 - phase * 1.2);
    const coherence = clamp01(ringProximity * 0.82 + ripple * ringProximity * 0.28);
    return { vx, vy, coherence };
  }

  if (mode === 'interlude-phase') {
    // Left-to-right phase transition: turbulent autonomous trajectories cross a
    // vertical commitment plane (x ≈ 0.48) and organize into coherent laminar harmonics.
    const boundaryX = 0.48;
    const transition = 1 / (1 + Math.exp(-(nx - boundaryX) * 9.5)); // sigmoid in [0, 1]
    const curl = curlNoise(nx * 4.4, ny * 4.2, phase);

    // Target harmonic strata on the right side
    const waveSlope =
      0.19 * Math.cos(nx * Math.PI * 3.2 - phase * 0.5) * Math.sin(ny * Math.PI * 2.0);
    const laneAttraction = -Math.sin((ny - 0.5) * Math.PI * 6.0) * 0.36;

    const laminarX = 1.0;
    const laminarY = waveSlope + laneAttraction * transition;

    const turbulentX = 0.62 + curl.x * 0.92;
    const turbulentY = curl.y * 1.15;

    let vx = turbulentX * (1 - transition) + laminarX * transition;
    let vy = turbulentY * (1 - transition) + laminarY * transition;

    const mag = Math.hypot(vx, vy) || 1;
    vx /= mag;
    vy /= mag;

    const boundaryGlow = Math.exp(-Math.pow((nx - boundaryX) / 0.09, 2));
    const strataRidge = Math.pow(0.5 + 0.5 * Math.cos((ny - 0.5) * Math.PI * 6.0), 4);
    const coherence = clamp01(transition * (0.35 + 0.65 * strataRidge) + boundaryGlow * 0.45);
    return { vx, vy, coherence };
  }

  if (mode === 'scientific-manifold') {
    // Twin-focus convergence portrait (like a mathematical phase-space engraving):
    // independent trajectories enter from periphery and lock into a constrained dipole manifold.
    const f1x = 0.34;
    const f1y = 0.44;
    const f2x = 0.68;
    const f2y = 0.56;

    const d1x = nx - f1x;
    const d1y = ny - f1y;
    const r1 = Math.hypot(d1x, d1y) + 0.025;

    const d2x = nx - f2x;
    const d2y = ny - f2y;
    const r2 = Math.hypot(d2x, d2y) + 0.025;

    // Saddle-spiral dipole superposition
    const w1 = 1 / (r1 * r1 + 0.045);
    const w2 = 1 / (r2 * r2 + 0.045);

    const curl = curlNoise(nx * 3.1, ny * 3.1, phase);

    let vx =
      (-d1y * 0.95 - d1x * 0.42) * w1 * 0.18 +
      (d2y * 0.95 - d2x * 0.48) * w2 * 0.18 +
      0.55 +
      curl.x * 0.24;
    let vy =
      (d1x * 0.95 - d1y * 0.42) * w1 * 0.18 +
      (-d2x * 0.95 - d2y * 0.48) * w2 * 0.18 +
      curl.y * 0.24;

    const mag = Math.hypot(vx, vy) || 1;
    vx /= mag;
    vy /= mag;

    const bridgeDist = Math.abs((ny - 0.5) - 0.35 * (nx - 0.5));
    const manifoldLine = Math.exp(-Math.pow(bridgeDist / 0.11, 2));
    const coreGlow = Math.exp(-r1 * 4.5) + Math.exp(-r2 * 4.5);
    const coherence = clamp01(manifoldLine * 0.65 + coreGlow * 0.55);
    return { vx, vy, coherence };
  }

  if (mode === 'cell-coordination') {
    const curl = curlNoise(nx * 3.6, ny * 3.6, phase);
    let vx = 0.72 + curl.x * 0.68;
    let vy = curl.y * 0.78;
    const mag = Math.hypot(vx, vy) || 1;
    return { vx: vx / mag, vy: vy / mag, coherence: clamp01(0.3 + 0.45 * Math.abs(curl.x)) };
  }

  if (mode === 'cell-commitment') {
    // Bounded corridor constraint: trajectories channel cleanly inside |y - 0.5| <= 0.22
    const dy = ny - 0.5;
    const pull = -dy * (Math.abs(dy) > 0.2 ? 3.2 : 0.9);
    const curl = curlNoise(nx * 3.2, ny * 3.2, phase);
    let vx = 1.0;
    let vy = pull + curl.y * (Math.abs(dy) > 0.22 ? 0.55 : 0.16);
    const mag = Math.hypot(vx, vy) || 1;
    const inside = Math.exp(-Math.pow(dy / 0.18, 2));
    return { vx: vx / mag, vy: vy / mag, coherence: clamp01(inside) };
  }

  if (mode === 'cell-verification') {
    // Discrete spectral resonances emerging from an input wave field
    const freq = 5 * Math.PI;
    const harmonic = -0.55 * Math.sin((ny - 0.5) * freq) * Math.cos(nx * Math.PI * 2);
    let vx = 1.0;
    let vy = harmonic;
    const mag = Math.hypot(vx, vy) || 1;
    const resonance = Math.pow(0.5 + 0.5 * Math.cos((ny - 0.5) * freq), 3);
    return { vx: vx / mag, vy: vy / mag, coherence: clamp01(resonance) };
  }

  // cell-settlement: bifurcated absorbing states (Release vs Refund/Challenge)
  const targetY = ny < 0.54 ? 0.34 : 0.72;
  const dx = 0.86 - nx;
  const dy = targetY - ny;
  let vx = Math.max(0.35, dx * 1.4);
  let vy = dy * 2.1 * Math.pow(clamp01(nx * 1.25), 1.4);
  const mag = Math.hypot(vx, vy) || 1;
  const settled = clamp01(Math.exp(-Math.hypot(nx - 0.82, ny - targetY) * 3.2) + nx * 0.4);
  return { vx: vx / mag, vy: vy / mag, coherence: settled };
}

/**
 * Fourth-order Runge-Kutta (RK4) streamline integrator over normalized [0, 1]^2 domain.
 */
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

/**
 * Generates a stratified, non-clumping ensemble of RK4 streamlines for high-density rendering.
 */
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

  // Stratified grid jitter ensures even spatial coverage without accidental bald spots.
  const cols = Math.max(1, Math.round(Math.sqrt(count * 1.4)));
  const rows = Math.max(1, Math.ceil(count / cols));

  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);

    let sx = (col + rng()) / cols;
    let sy = (row + rng()) / rows;

    if (mode === 'hero-basin' && i % 4 === 0) {
      // Seed additional fine trajectories near the focal convergence ring for exquisite density
      const angle = rng() * Math.PI * 2;
      const radius = 0.08 + rng() * 0.34;
      sx = clamp01(0.67 + Math.cos(angle) * radius);
      sy = clamp01(0.43 + Math.sin(angle) * radius * 0.9);
    } else if (mode === 'interlude-phase' && i % 3 === 0) {
      // Seed extra flow starting on the left boundary so streams traverse the transition plane
      sx = rng() * 0.38;
      sy = 0.06 + rng() * 0.88;
    }

    const line = integrateStreamline(sx, sy, mode, steps, stepSize, phase);
    if (line.points.length >= 6) {
      lines.push(line);
    }
  }

  return lines;
}

/** Computes aggregate improvement percentage using the exact formula from lib/pilot-verifier/evidence.ts */
export function computeGasImprovementPct(baseline: number, candidate: number): number {
  if (baseline <= 0) return 0;
  return ((baseline - candidate) / baseline) * 100;
}
