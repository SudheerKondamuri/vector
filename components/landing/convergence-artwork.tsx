'use client';

import { useEffect, useRef } from 'react';
import {
  generateStreamlineEnsemble,
  type ArchitectureMode,
  type Streamline,
} from '@/lib/convergence-field';

/**
 * Strokes streamlines in small chunks without round caps/joins so software
 * rasterizers (Skia / headless Chromium) stay well under 50ms per frame.
 */
function strokeBatched(
  ctx: CanvasRenderingContext2D,
  lines: Streamline[],
  w: number,
  h: number,
  strokeStyle: string,
  lineWidth: number,
  chunkSize = 44,
) {
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;

  for (let start = 0; start < lines.length; start += chunkSize) {
    const end = Math.min(lines.length, start + chunkSize);
    ctx.beginPath();
    for (let i = start; i < end; i++) {
      const pts = lines[i].points;
      if (pts.length < 2) continue;
      ctx.moveTo(pts[0].x * w, pts[0].y * h);
      for (let j = 1; j < pts.length; j++) {
        ctx.lineTo(pts[j].x * w, pts[j].y * h);
      }
    }
    ctx.stroke();
  }
}

interface PulseParticle {
  lineIndex: number;
  offset: number;
  speed: number;
  cobalt: boolean;
}

function createPulseParticles(lines: Streamline[], count: number): PulseParticle[] {
  const particles: PulseParticle[] = [];
  if (lines.length === 0) return particles;
  for (let i = 0; i < count; i++) {
    const lineIndex = (i * 11 + 3) % lines.length;
    particles.push({
      lineIndex,
      offset: (i * 0.173) % 1,
      speed: 0.011 + (i % 5) * 0.0028,
      cobalt: lines[lineIndex].accent || i % 3 === 0,
    });
  }
  return particles;
}

function drawPulses(
  ctx: CanvasRenderingContext2D,
  lines: Streamline[],
  particles: PulseParticle[],
  w: number,
  h: number,
  tick: number,
  darkSurface: boolean,
) {
  ctx.clearRect(0, 0, w, h);
  ctx.lineWidth = darkSurface ? 1.5 : 1.3;

  ctx.beginPath();
  ctx.strokeStyle = darkSurface
    ? 'rgba(116, 152, 255, 0.78)'
    : 'rgba(37, 72, 232, 0.72)';
  for (const p of particles) {
    if (!p.cobalt) continue;
    const pts = lines[p.lineIndex]?.points;
    if (!pts || pts.length < 4) continue;
    const u = (p.offset + tick * p.speed) % 1;
    const idx = Math.min(pts.length - 3, Math.floor(u * (pts.length - 3)));
    ctx.moveTo(pts[idx].x * w, pts[idx].y * h);
    ctx.lineTo(pts[idx + 1].x * w, pts[idx + 1].y * h);
    ctx.lineTo(pts[idx + 2].x * w, pts[idx + 2].y * h);
  }
  ctx.stroke();

  ctx.beginPath();
  ctx.strokeStyle = darkSurface
    ? 'rgba(236, 238, 241, 0.56)'
    : 'rgba(20, 24, 32, 0.42)';
  for (const p of particles) {
    if (p.cobalt) continue;
    const pts = lines[p.lineIndex]?.points;
    if (!pts || pts.length < 4) continue;
    const u = (p.offset + tick * p.speed) % 1;
    const idx = Math.min(pts.length - 3, Math.floor(u * (pts.length - 3)));
    ctx.moveTo(pts[idx].x * w, pts[idx].y * h);
    ctx.lineTo(pts[idx + 1].x * w, pts[idx + 1].y * h);
    ctx.lineTo(pts[idx + 2].x * w, pts[idx + 2].y * h);
  }
  ctx.stroke();
}

/**
 * Full-bleed Hero Convergence Canvas — one dominant, sculptural analytical
 * convergence formation with layered depth, smooth long-step trajectories,
 * refined focal luminescence and strict quiet zones behind typography & capability strip.
 */
export function ConvergenceHeroCanvas() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement>(null);
  const pulseCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const baseCanvas = baseCanvasRef.current;
    const pulseCanvas = pulseCanvasRef.current;
    if (!wrap || !baseCanvas || !pulseCanvas) return;

    const baseCtx = baseCanvas.getContext('2d');
    const pulseCtx = pulseCanvas.getContext('2d');
    if (!baseCtx || !pulseCtx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Curated, ultra-smooth long trajectories (72 short RK4 steps) — zero jagged noise
    const lines = generateStreamlineEnsemble('hero-basin', 280, 72, 0.0085, 202619, 0.25);
    const deep = lines.filter((l) => l.meanCoherence < 0.22);
    const silver = lines.filter((l) => l.meanCoherence >= 0.22 && l.meanCoherence < 0.44);
    const luminous = lines.filter((l) => l.meanCoherence >= 0.44 && l.meanCoherence < 0.64);
    const cobaltCore = lines.filter((l) => l.meanCoherence >= 0.64);
    const particles = createPulseParticles(
      [...luminous, ...cobaltCore].length > 16 ? [...luminous, ...cobaltCore] : lines,
      34,
    );
    const pulsePool = [...luminous, ...cobaltCore].length > 16 ? [...luminous, ...cobaltCore] : lines;

    let width = 0;
    let height = 0;
    let visible = true;
    let timerId: number | null = null;
    let tick = 0;

    const paintStatic = () => {
      const rect = wrap.getBoundingClientRect();
      width = Math.max(320, Math.floor(rect.width));
      height = Math.max(460, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      baseCanvas.width = Math.floor(width * dpr);
      baseCanvas.height = Math.floor(height * dpr);
      pulseCanvas.width = Math.floor(width * dpr);
      pulseCanvas.height = Math.floor(height * dpr);

      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      pulseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Deep architectural obsidian background
      baseCtx.fillStyle = '#080B11';
      baseCtx.fillRect(0, 0, width, height);

      const fx = width * 0.77;
      const fy = height * 0.44;
      const minDim = Math.min(width, height);

      // Refined atmospheric cobalt depth centered strictly on the single focal singularity
      const outerHalo = baseCtx.createRadialGradient(fx, fy, minDim * 0.04, fx, fy, Math.max(width, height) * 0.44);
      outerHalo.addColorStop(0, 'rgba(37, 72, 232, 0.22)');
      outerHalo.addColorStop(0.32, 'rgba(32, 62, 198, 0.1)');
      outerHalo.addColorStop(0.66, 'rgba(18, 30, 74, 0.03)');
      outerHalo.addColorStop(1, 'rgba(8, 11, 17, 0)');
      baseCtx.fillStyle = outerHalo;
      baseCtx.fillRect(0, 0, width, height);

      // Four-layer fine-art trajectory depth (hairlines → luminous alabaster → electric cobalt shell)
      strokeBatched(baseCtx, deep, width, height, 'rgba(130, 148, 182, 0.14)', 0.58, 24);
      strokeBatched(baseCtx, silver, width, height, 'rgba(196, 208, 230, 0.3)', 0.76, 24);
      strokeBatched(baseCtx, luminous, width, height, 'rgba(226, 234, 248, 0.5)', 0.9, 24);
      strokeBatched(baseCtx, cobaltCore, width, height, 'rgba(88, 130, 255, 0.74)', 1.05, 24);

      // Quiet obsidian eye at singularity center (prevents central stroke clumping & creates sculptural depth)
      const eyeRadius = minDim * 0.095;
      const darkEye = baseCtx.createRadialGradient(fx, fy, 2, fx, fy, eyeRadius);
      darkEye.addColorStop(0, 'rgba(8, 11, 17, 0.96)');
      darkEye.addColorStop(0.55, 'rgba(8, 11, 17, 0.82)');
      darkEye.addColorStop(0.84, 'rgba(16, 26, 64, 0.25)');
      darkEye.addColorStop(1, 'rgba(8, 11, 17, 0)');
      baseCtx.fillStyle = darkEye;
      baseCtx.beginPath();
      baseCtx.arc(fx, fy, eyeRadius, 0, Math.PI * 2);
      baseCtx.fill();

      // Precision micro-architectural singularity geometry inside the calm eye
      if (width >= 760) {
        baseCtx.save();
        baseCtx.strokeStyle = 'rgba(142, 174, 255, 0.28)';
        baseCtx.lineWidth = 0.75;
        baseCtx.setLineDash([3, 5]);
        baseCtx.beginPath();
        baseCtx.arc(fx, fy, minDim * 0.088, 0, Math.PI * 2);
        baseCtx.stroke();
        baseCtx.setLineDash([]);

        const tickLen = 11;
        baseCtx.strokeStyle = 'rgba(194, 212, 255, 0.48)';
        baseCtx.beginPath();
        baseCtx.moveTo(fx - tickLen, fy);
        baseCtx.lineTo(fx + tickLen, fy);
        baseCtx.moveTo(fx, fy - tickLen);
        baseCtx.lineTo(fx, fy + tickLen);
        baseCtx.stroke();

        baseCtx.fillStyle = '#DCE5FF';
        baseCtx.beginPath();
        baseCtx.arc(fx, fy, 2.2, 0, Math.PI * 2);
        baseCtx.fill();
        baseCtx.restore();
      }

      // Strict editorial quiet zones protecting headline, copy and capability strip
      if (width < 760) {
        const mobileVeil = baseCtx.createLinearGradient(0, 0, 0, height);
        mobileVeil.addColorStop(0, 'rgba(8, 11, 17, 0.82)');
        mobileVeil.addColorStop(0.42, 'rgba(8, 11, 17, 0.62)');
        mobileVeil.addColorStop(0.75, 'rgba(8, 11, 17, 0.84)');
        mobileVeil.addColorStop(1, 'rgba(8, 11, 17, 0.98)');
        baseCtx.fillStyle = mobileVeil;
        baseCtx.fillRect(0, 0, width, height);
      } else {
        // Left typography sanctuary extending smoothly past the italic headline tail
        const leftFade = baseCtx.createLinearGradient(0, 0, width * 0.55, 0);
        leftFade.addColorStop(0, 'rgba(8, 11, 17, 0.98)');
        leftFade.addColorStop(0.58, 'rgba(8, 11, 17, 0.86)');
        leftFade.addColorStop(0.84, 'rgba(8, 11, 17, 0.36)');
        leftFade.addColorStop(1, 'rgba(8, 11, 17, 0)');
        baseCtx.fillStyle = leftFade;
        baseCtx.fillRect(0, 0, width * 0.56, height);

        // Clean solid bottom transition into capability band
        const bottomFade = baseCtx.createLinearGradient(0, height * 0.74, 0, height);
        bottomFade.addColorStop(0, 'rgba(8, 11, 17, 0)');
        bottomFade.addColorStop(0.55, 'rgba(8, 11, 17, 0.86)');
        bottomFade.addColorStop(1, 'rgba(8, 11, 17, 1)');
        baseCtx.fillStyle = bottomFade;
        baseCtx.fillRect(0, height * 0.74, width, height * 0.26);
      }

      drawPulses(pulseCtx, pulsePool, particles, width, height, tick, true);
    };

    paintStatic();

    const ro = new ResizeObserver(paintStatic);
    ro.observe(wrap);

    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
      },
      { threshold: 0.05 },
    );
    io.observe(wrap);

    if (!reducedMotion) {
      const step = () => {
        if (visible && width > 0) {
          tick += 1;
          drawPulses(pulseCtx, pulsePool, particles, width, height, tick, true);
        }
        timerId = window.setTimeout(step, 130);
      };
      timerId = window.setTimeout(step, 180);
    }

    return () => {
      ro.disconnect();
      io.disconnect();
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, []);

  return (
    <div ref={wrapRef} className="vec-canvas-wrap" aria-hidden="true">
      <canvas ref={baseCanvasRef} className="vec-canvas-layer" />
      <canvas ref={pulseCanvasRef} className="vec-canvas-layer" />
    </div>
  );
}

/**
 * Full-bleed Cinematic Interlude Canvas — colliding counter-rotating gyres
 * folding along an oblique shear ridge (silky 46-step curves, distinct from hero).
 */
export function ConvergenceInterludeCanvas() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement>(null);
  const pulseCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const baseCanvas = baseCanvasRef.current;
    const pulseCanvas = pulseCanvasRef.current;
    if (!wrap || !baseCanvas || !pulseCanvas) return;

    const baseCtx = baseCanvas.getContext('2d');
    const pulseCtx = pulseCanvas.getContext('2d');
    if (!baseCtx || !pulseCtx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const lines = generateStreamlineEnsemble('interlude-phase', 310, 46, 0.011, 409621, 0.9);
    const outer = lines.filter((l) => l.meanCoherence < 0.36);
    const ridge = lines.filter((l) => l.meanCoherence >= 0.36 && l.meanCoherence < 0.62);
    const core = lines.filter((l) => l.meanCoherence >= 0.62);
    const particles = createPulseParticles(lines, 32);

    let width = 0;
    let height = 0;
    let visible = false;
    let timerId: number | null = null;
    let tick = 0;

    const paintStatic = () => {
      const rect = wrap.getBoundingClientRect();
      width = Math.max(320, Math.floor(rect.width));
      height = Math.max(340, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.75);

      baseCanvas.width = Math.floor(width * dpr);
      baseCanvas.height = Math.floor(height * dpr);
      pulseCanvas.width = Math.floor(width * dpr);
      pulseCanvas.height = Math.floor(height * dpr);

      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      pulseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      baseCtx.fillStyle = '#090D14';
      baseCtx.fillRect(0, 0, width, height);

      const wash = baseCtx.createLinearGradient(0, height, width, 0);
      wash.addColorStop(0, 'rgba(37, 72, 232, 0.11)');
      wash.addColorStop(0.5, 'rgba(94, 128, 255, 0.15)');
      wash.addColorStop(1, 'rgba(37, 72, 232, 0.08)');
      baseCtx.fillStyle = wash;
      baseCtx.fillRect(0, 0, width, height);

      strokeBatched(baseCtx, outer, width, height, 'rgba(148, 162, 188, 0.2)', 0.72, 28);
      strokeBatched(baseCtx, ridge, width, height, 'rgba(222, 230, 245, 0.4)', 0.9, 28);
      strokeBatched(baseCtx, core, width, height, 'rgba(96, 136, 255, 0.72)', 1.1, 28);

      // Left-side typography sanctuary preserving crisp statement readability
      const leftScrim = baseCtx.createLinearGradient(0, 0, width * 0.62, 0);
      leftScrim.addColorStop(0, 'rgba(9, 13, 20, 0.82)');
      leftScrim.addColorStop(0.65, 'rgba(9, 13, 20, 0.42)');
      leftScrim.addColorStop(1, 'rgba(9, 13, 20, 0)');
      baseCtx.fillStyle = leftScrim;
      baseCtx.fillRect(0, 0, width * 0.65, height);

      drawPulses(pulseCtx, lines, particles, width, height, tick, true);
    };

    paintStatic();

    const ro = new ResizeObserver(paintStatic);
    ro.observe(wrap);

    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
      },
      { threshold: 0.05 },
    );
    io.observe(wrap);

    if (!reducedMotion) {
      const step = () => {
        if (visible && width > 0) {
          tick += 1;
          drawPulses(pulseCtx, lines, particles, width, height, tick, true);
        }
        timerId = window.setTimeout(step, 140);
      };
      timerId = window.setTimeout(step, 180);
    }

    return () => {
      ro.disconnect();
      io.disconnect();
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, []);

  return (
    <div ref={wrapRef} className="vec-canvas-wrap" aria-hidden="true">
      <canvas ref={baseCanvasRef} className="vec-canvas-layer" />
      <canvas ref={pulseCanvasRef} className="vec-canvas-layer" />
    </div>
  );
}

/**
 * Editorial Scientific Dipole Engraving — twin-focus topological manifold
 * rendered on flat paper (#ECEEF1) with silky 44-step laminar curves.
 */
export function ScientificConvergencePlate() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const lines = generateStreamlineEnsemble('scientific-manifold', 280, 44, 0.011, 774123, 0.15);
    const faint = lines.filter((l) => l.meanCoherence < 0.42);
    const cobalt = lines.filter((l) => l.meanCoherence >= 0.42);

    const paint = () => {
      const rect = wrap.getBoundingClientRect();
      const width = Math.max(280, Math.floor(rect.width));
      const height = Math.max(320, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Flat editorial paper background
      ctx.fillStyle = '#ECEEF1';
      ctx.fillRect(0, 0, width, height);

      // Subtle architectural coordinate hairlines
      ctx.strokeStyle = 'rgba(20, 24, 32, 0.075)';
      ctx.lineWidth = 1;
      for (let i = 1; i < 6; i++) {
        const x = Math.round((width * i) / 6) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      for (let j = 1; j < 4; j++) {
        const y = Math.round((height * j) / 4) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      // Streamlines: fine graphite engraving + cobalt convergence manifold
      strokeBatched(ctx, faint, width, height, 'rgba(20, 24, 32, 0.25)', 0.9, 44);
      strokeBatched(ctx, cobalt, width, height, 'rgba(37, 72, 232, 0.72)', 1.15, 44);

      // Precision dipole focal rings + crosshairs
      const f1x = width * 0.31;
      const f1y = height * 0.42;
      const f2x = width * 0.7;
      const f2y = height * 0.57;

      ctx.strokeStyle = 'rgba(20, 24, 32, 0.26)';
      ctx.lineWidth = 1;
      for (const r of [18, 38, 64]) {
        ctx.beginPath();
        ctx.arc(f1x, f1y, r, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.strokeStyle = 'rgba(37, 72, 232, 0.34)';
      for (const r of [18, 38, 64]) {
        ctx.beginPath();
        ctx.arc(f2x, f2y, r, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Direct coupling axis between objective and verification
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(37, 72, 232, 0.55)';
      ctx.beginPath();
      ctx.moveTo(f1x, f1y);
      ctx.lineTo(f2x, f2y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Solid focus markers
      ctx.fillStyle = '#141820';
      ctx.beginPath();
      ctx.arc(f1x, f1y, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#2548E8';
      ctx.beginPath();
      ctx.arc(f2x, f2y, 4.5, 0, Math.PI * 2);
      ctx.fill();

      // Paper-backed readable typographic plates (never obscured by strokes)
      const drawTag = (tx: number, ty: number, text: string, accent: boolean) => {
        ctx.font = '500 11.5px "IBM Plex Mono", ui-monospace, monospace';
        const padX = 8;
        const boxH = 22;
        const textW = ctx.measureText(text).width;
        const boxW = textW + padX * 2;
        const bx = Math.max(10, Math.min(width - boxW - 10, tx - boxW / 2));
        const by = Math.max(10, Math.min(height - boxH - 10, ty));

        ctx.fillStyle = '#ECEEF1';
        ctx.fillRect(bx, by, boxW, boxH);
        ctx.strokeStyle = accent ? '#2548E8' : '#141820';
        ctx.lineWidth = 1;
        ctx.strokeRect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1);

        ctx.fillStyle = accent ? '#2548E8' : '#141820';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + padX, by + boxH / 2 + 0.5);
      };

      drawTag(f1x, f1y - 46, 'COMMITTED OBJECTIVE', false);
      drawTag(f2x, f2y + 24, 'INDEPENDENT VERIFICATION', true);
    };

    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={wrapRef} className="vec-plate-canvas-wrap" aria-hidden="true">
      <canvas ref={canvasRef} className="vec-canvas-layer" />
    </div>
  );
}

interface ConvergenceObservatoryCanvasProps {
  mode: ArchitectureMode;
}

/**
 * Interactive Convergence Observatory Canvas — renders 4 mathematically distinct
 * phase portraits (Coordination, Commitment, Verification, Settlement) with
 * precision scientific annotations for each regime.
 */
export function ConvergenceObservatoryCanvas({ mode }: ConvergenceObservatoryCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement>(null);
  const pulseCanvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const baseCanvas = baseCanvasRef.current;
    const pulseCanvas = pulseCanvasRef.current;
    if (!wrap || !baseCanvas || !pulseCanvas) return;

    const baseCtx = baseCanvas.getContext('2d');
    const pulseCtx = pulseCanvas.getContext('2d');
    if (!baseCtx || !pulseCtx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const seedMap: Record<ArchitectureMode, number> = {
      'arch-coordination': 110421,
      'arch-commitment': 220831,
      'arch-verification': 331241,
      'arch-settlement': 441651,
    };

    const lines = generateStreamlineEnsemble(mode, 420, 26, 0.0175, seedMap[mode], 0.3);
    const faint = lines.filter((l) => l.meanCoherence < 0.36);
    const mid = lines.filter((l) => l.meanCoherence >= 0.36 && l.meanCoherence < 0.62);
    const bright = lines.filter((l) => l.meanCoherence >= 0.62);
    const particles = createPulseParticles(lines, 44);

    let width = 0;
    let height = 0;
    let visible = true;
    let timerId: number | null = null;
    let tick = 0;

    const drawAnnotationTag = (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      text: string,
      accent = false,
      align: 'left' | 'right' | 'center' = 'left',
    ) => {
      ctx.font = '500 11px "IBM Plex Mono", ui-monospace, monospace';
      const padX = 7;
      const boxH = 21;
      const textW = ctx.measureText(text).width;
      const boxW = textW + padX * 2;
      let bx = x;
      if (align === 'center') bx = x - boxW / 2;
      if (align === 'right') bx = x - boxW;
      bx = Math.max(12, Math.min(width - boxW - 12, bx));
      const by = Math.max(12, Math.min(height - boxH - 12, y - boxH / 2));

      ctx.fillStyle = 'rgba(13, 17, 24, 0.92)';
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeStyle = accent ? 'rgba(94, 128, 255, 0.72)' : 'rgba(236, 238, 241, 0.24)';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, by + 0.5, boxW - 1, boxH - 1);

      ctx.fillStyle = accent ? '#B4C7FF' : '#ECEEF1';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + padX, by + boxH / 2 + 0.5);
    };

    const paintStatic = () => {
      const rect = wrap.getBoundingClientRect();
      width = Math.max(300, Math.floor(rect.width));
      height = Math.max(360, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

      baseCanvas.width = Math.floor(width * dpr);
      baseCanvas.height = Math.floor(height * dpr);
      pulseCanvas.width = Math.floor(width * dpr);
      pulseCanvas.height = Math.floor(height * dpr);

      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      pulseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Precision scientific graphite instrument canvas
      baseCtx.fillStyle = '#0D1118';
      baseCtx.fillRect(0, 0, width, height);

      // Calibration grid hairlines
      baseCtx.strokeStyle = 'rgba(236, 238, 241, 0.055)';
      baseCtx.lineWidth = 1;
      const cols = 8;
      const rows = 5;
      for (let i = 1; i < cols; i++) {
        const x = Math.round((width * i) / cols) + 0.5;
        baseCtx.beginPath();
        baseCtx.moveTo(x, 0);
        baseCtx.lineTo(x, height);
        baseCtx.stroke();
      }
      for (let j = 1; j < rows; j++) {
        const y = Math.round((height * j) / rows) + 0.5;
        baseCtx.beginPath();
        baseCtx.moveTo(0, y);
        baseCtx.lineTo(width, y);
        baseCtx.stroke();
      }

      // Base streamline field
      strokeBatched(baseCtx, faint, width, height, 'rgba(154, 168, 194, 0.24)', 0.9, 44);
      strokeBatched(baseCtx, mid, width, height, 'rgba(218, 226, 240, 0.48)', 1.05, 44);
      strokeBatched(baseCtx, bright, width, height, 'rgba(104, 142, 255, 0.82)', 1.2, 44);

      // Mode-specific geometric & mathematical overlays
      if (mode === 'arch-coordination') {
        const nodes = [
          { x: 0.22, y: 0.28, label: 'AGENT A · EXTERNAL' },
          { x: 0.34, y: 0.68, label: 'AGENT B · LOCAL TOOLS' },
          { x: 0.68, y: 0.32, label: 'SHARED TASK SPACE' },
          { x: 0.72, y: 0.68, label: 'AGENT C · INDEPENDENT' },
        ];
        baseCtx.strokeStyle = 'rgba(94, 128, 255, 0.36)';
        baseCtx.lineWidth = 1;
        for (const n of nodes) {
          baseCtx.beginPath();
          baseCtx.arc(n.x * width, n.y * height, 18, 0, Math.PI * 2);
          baseCtx.stroke();
          baseCtx.fillStyle = '#5E80FF';
          baseCtx.beginPath();
          baseCtx.arc(n.x * width, n.y * height, 3.5, 0, Math.PI * 2);
          baseCtx.fill();
          drawAnnotationTag(baseCtx, n.x * width, n.y * height - 28, n.label, n.x > 0.6 && n.y < 0.5, 'center');
        }
      } else if (mode === 'arch-commitment') {
        // Hyperbolic potential throat boundaries matching sampleField('arch-commitment')
        const drawBoundary = (sign: number) => {
          baseCtx.beginPath();
          for (let i = 0; i <= 64; i++) {
            const nx = i / 64;
            const halfW = 0.11 + 0.26 * Math.pow(Math.abs(nx - 0.52) * 1.85, 1.6);
            const ny = Math.max(0.04, Math.min(0.96, 0.5 + sign * halfW));
            const px = nx * width;
            const py = ny * height;
            if (i === 0) baseCtx.moveTo(px, py);
            else baseCtx.lineTo(px, py);
          }
          baseCtx.stroke();
        };

        baseCtx.setLineDash([6, 4]);
        baseCtx.strokeStyle = 'rgba(104, 142, 255, 0.78)';
        baseCtx.lineWidth = 1.3;
        drawBoundary(-1);
        drawBoundary(1);
        baseCtx.setLineDash([]);

        // Vertical throat marker
        const tx = Math.round(width * 0.52) + 0.5;
        baseCtx.strokeStyle = 'rgba(236, 238, 241, 0.25)';
        baseCtx.beginPath();
        baseCtx.moveTo(tx, height * 0.2);
        baseCtx.lineTo(tx, height * 0.8);
        baseCtx.stroke();

        drawAnnotationTag(baseCtx, width * 0.52, height * 0.14, 'FROZEN ACCEPTANCE CORRIDOR', true, 'center');
        drawAnnotationTag(baseCtx, width * 0.14, height * 0.86, 'OPEN EXECUTION SPACE', false, 'left');
        drawAnnotationTag(baseCtx, width * 0.86, height * 0.86, 'COMMITTED SCOPE', false, 'right');
      } else if (mode === 'arch-verification') {
        // Evaluation gate line at x = 0.36 + 4 quantized eigen-channel rails
        const gx = Math.round(width * 0.36) + 0.5;
        baseCtx.setLineDash([4, 4]);
        baseCtx.strokeStyle = 'rgba(236, 238, 241, 0.42)';
        baseCtx.lineWidth = 1.1;
        baseCtx.beginPath();
        baseCtx.moveTo(gx, 16);
        baseCtx.lineTo(gx, height - 16);
        baseCtx.stroke();
        baseCtx.setLineDash([]);

        const channels = [
          { y: 0.22, label: 'CHECK 01 · SCOPE BOUNDS' },
          { y: 0.41, label: 'CHECK 02 · FUNCTIONAL PARITY' },
          { y: 0.6, label: 'CHECK 03 · MEASURED DELTA' },
          { y: 0.79, label: 'CHECK 04 · REPLAY DIGEST' },
        ];
        for (const ch of channels) {
          const cy = Math.round(height * ch.y) + 0.5;
          baseCtx.strokeStyle = 'rgba(104, 142, 255, 0.42)';
          baseCtx.lineWidth = 1;
          baseCtx.beginPath();
          baseCtx.moveTo(gx, cy);
          baseCtx.lineTo(width - 20, cy);
          baseCtx.stroke();

          baseCtx.fillStyle = '#5E80FF';
          baseCtx.beginPath();
          baseCtx.arc(gx, cy, 3.5, 0, Math.PI * 2);
          baseCtx.fill();

          drawAnnotationTag(baseCtx, width - 20, cy - 16, ch.label, true, 'right');
        }
        drawAnnotationTag(baseCtx, gx, 28, 'VERIFICATION BOUNDARY', false, 'center');
      } else {
        // 04 arch-settlement: separatrix split at x = 0.42 + 3 resolution sinks
        const sx = Math.round(width * 0.42) + 0.5;
        baseCtx.setLineDash([4, 4]);
        baseCtx.strokeStyle = 'rgba(236, 238, 241, 0.38)';
        baseCtx.lineWidth = 1.1;
        baseCtx.beginPath();
        baseCtx.moveTo(sx, 16);
        baseCtx.lineTo(sx, height - 16);
        baseCtx.stroke();
        baseCtx.setLineDash([]);

        const sinks = [
          { y: 0.25, label: 'ACCEPT & COMPENSATE', accent: true },
          { y: 0.56, label: 'CHALLENGE & REVIEW', accent: false },
          { y: 0.82, label: 'RETURN TO SPONSOR', accent: false },
        ];
        const sinkX = width * 0.84;
        for (const s of sinks) {
          const sy = height * s.y;
          baseCtx.strokeStyle = s.accent ? 'rgba(94, 128, 255, 0.85)' : 'rgba(236, 238, 241, 0.36)';
          baseCtx.lineWidth = 1.25;
          baseCtx.beginPath();
          baseCtx.arc(sinkX, sy, 14, 0, Math.PI * 2);
          baseCtx.stroke();

          baseCtx.fillStyle = s.accent ? '#5E80FF' : '#ECEEF1';
          baseCtx.beginPath();
          baseCtx.arc(sinkX, sy, 4, 0, Math.PI * 2);
          baseCtx.fill();

          drawAnnotationTag(baseCtx, sinkX - 24, sy, s.label, s.accent, 'right');
        }
        drawAnnotationTag(baseCtx, sx, 28, 'POLICY VERDICT GATE', false, 'center');
      }

      drawPulses(pulseCtx, lines, particles, width, height, tick, true);
    };

    paintStatic();

    const ro = new ResizeObserver(paintStatic);
    ro.observe(wrap);

    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
      },
      { threshold: 0.05 },
    );
    io.observe(wrap);

    if (!reducedMotion) {
      const step = () => {
        if (visible && width > 0) {
          tick += 1;
          drawPulses(pulseCtx, lines, particles, width, height, tick, true);
        }
        timerId = window.setTimeout(step, 130);
      };
      timerId = window.setTimeout(step, 160);
    }

    return () => {
      ro.disconnect();
      io.disconnect();
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [mode]);

  return (
    <div ref={wrapRef} className="vec-observatory-canvas-wrap" aria-hidden="true">
      <canvas ref={baseCanvasRef} className="vec-canvas-layer" />
      <canvas ref={pulseCanvasRef} className="vec-canvas-layer" />
    </div>
  );
}
