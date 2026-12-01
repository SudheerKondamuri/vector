'use client';

import { useEffect, useRef } from 'react';
import {
  generateStreamlineEnsemble,
  type ArchitectureMode,
  type Streamline,
} from '@/lib/convergence-field';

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
  ctx.lineWidth = darkSurface ? 1.35 : 1.2;

  ctx.beginPath();
  ctx.strokeStyle = darkSurface
    ? 'rgba(122, 158, 255, 0.72)'
    : 'rgba(37, 72, 232, 0.68)';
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
    ? 'rgba(236, 238, 241, 0.48)'
    : 'rgba(20, 24, 32, 0.4)';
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
 * Strokes streamlines with organically tapered entry and exit tips so filaments
 * emerge smoothly from shadow and dissolve back into space (zero hard polyline cuts).
 */
function strokeTaperedBatched(
  ctx: CanvasRenderingContext2D,
  lines: Streamline[],
  w: number,
  h: number,
  tailStyle: string,
  bodyStyle: string,
  bodyWidth: number,
  chunkSize = 24,
) {
  if (lines.length === 0) return;

  // Pass 1: Delicate entry & exit tapered tails
  ctx.strokeStyle = tailStyle;
  ctx.lineWidth = Math.max(0.35, bodyWidth * 0.74);
  for (let start = 0; start < lines.length; start += chunkSize) {
    const end = Math.min(lines.length, start + chunkSize);
    ctx.beginPath();
    for (let i = start; i < end; i++) {
      const pts = lines[i].points;
      const len = pts.length;
      if (len < 5) continue;
      const tailLen = Math.max(2, Math.floor(len * 0.24));

      ctx.moveTo(pts[0].x * w, pts[0].y * h);
      for (let j = 1; j <= tailLen; j++) {
        ctx.lineTo(pts[j].x * w, pts[j].y * h);
      }

      const exitStart = Math.max(tailLen, len - tailLen - 1);
      ctx.moveTo(pts[exitStart].x * w, pts[exitStart].y * h);
      for (let j = exitStart + 1; j < len; j++) {
        ctx.lineTo(pts[j].x * w, pts[j].y * h);
      }
    }
    ctx.stroke();
  }

  // Pass 2: Full-weight inner core arc (overlapping tails slightly for seamless continuity)
  ctx.strokeStyle = bodyStyle;
  ctx.lineWidth = bodyWidth;
  for (let start = 0; start < lines.length; start += chunkSize) {
    const end = Math.min(lines.length, start + chunkSize);
    ctx.beginPath();
    for (let i = start; i < end; i++) {
      const pts = lines[i].points;
      const len = pts.length;
      if (len < 5) continue;
      const startIdx = Math.max(1, Math.floor(len * 0.18));
      const endIdx = Math.min(len - 1, Math.ceil(len * 0.82));
      if (endIdx <= startIdx) continue;
      ctx.moveTo(pts[startIdx].x * w, pts[startIdx].y * h);
      for (let j = startIdx + 1; j <= endIdx; j++) {
        ctx.lineTo(pts[j].x * w, pts[j].y * h);
      }
    }
    ctx.stroke();
  }
}

/**
 * Full-bleed Hero Convergence Canvas — coupled double-shear computational manifold
 * expressing convergence through a structured organic region (no single glowing point,
 * no radial starburst, no black-hole vortex) with 6 tapered depth strata and restrained cobalt.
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
    // Curated ensemble of organically varied-length trajectories across interacting shear fields
    const lines = generateStreamlineEnsemble('hero-basin', 310, 88, 0.0078, 202647, 0.35);

    // 6 distinct depth, thickness & color strata — restrained cobalt reserved for select crest filaments
    const farWhisper: Streamline[] = [];
    const deepEddy: Streamline[] = [];
    const midSlate: Streamline[] = [];
    const luminousSilver: Streamline[] = [];
    const deepSapphire: Streamline[] = [];
    const cobaltCrest: Streamline[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const c = line.meanCoherence;
      if (c < 0.18) {
        farWhisper.push(line);
      } else if (c < 0.34) {
        deepEddy.push(line);
      } else if (c < 0.48) {
        midSlate.push(line);
      } else if (c < 0.62) {
        if (i % 4 === 0) {
          deepSapphire.push(line);
        } else {
          luminousSilver.push(line);
        }
      } else if (i % 3 === 0) {
        cobaltCrest.push(line);
      } else if (i % 3 === 1) {
        deepSapphire.push(line);
      } else {
        luminousSilver.push(line);
      }
    }

    const pulsePool =
      [...cobaltCrest, ...luminousSilver].length > 18
        ? [...cobaltCrest, ...luminousSilver]
        : lines;
    const particles = createPulseParticles(pulsePool, 26);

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

      // Subtle atmospheric slate-to-obsidian tonal depth
      const bgTone = baseCtx.createLinearGradient(0, 0, width, height);
      bgTone.addColorStop(0, '#070A10');
      bgTone.addColorStop(0.54, '#090E17');
      bgTone.addColorStop(1, '#070A10');
      baseCtx.fillStyle = bgTone;
      baseCtx.fillRect(0, 0, width, height);

      // Subtle calibrated architectural vertical hairlines in far background
      if (width >= 760) {
        baseCtx.strokeStyle = 'rgba(180, 196, 232, 0.024)';
        baseCtx.lineWidth = 1;
        for (let i = 1; i <= 5; i++) {
          const x = Math.round((width * i) / 6) + 0.5;
          baseCtx.beginPath();
          baseCtx.moveTo(x, 0);
          baseCtx.lineTo(x, height);
          baseCtx.stroke();
        }
      }

      // Restrained oblique sapphire depth band following the convergence corridor (not a central dot glow)
      baseCtx.save();
      baseCtx.translate(width * 0.72, height * 0.48);
      baseCtx.rotate(-0.46);
      baseCtx.scale(1.65, 0.62);
      const corridorTone = baseCtx.createRadialGradient(0, 0, 10, 0, 0, Math.min(width, height) * 0.42);
      corridorTone.addColorStop(0, 'rgba(37, 72, 232, 0.16)');
      corridorTone.addColorStop(0.45, 'rgba(26, 48, 148, 0.07)');
      corridorTone.addColorStop(1, 'rgba(8, 11, 17, 0)');
      baseCtx.fillStyle = corridorTone;
      baseCtx.beginPath();
      baseCtx.arc(0, 0, Math.min(width, height) * 0.42, 0, Math.PI * 2);
      baseCtx.fill();
      baseCtx.restore();

      // 6 tapered depth strata: deep atmospheric far-field -> curved eddies -> braided silver/cobalt manifold
      strokeTaperedBatched(
        baseCtx,
        farWhisper,
        width,
        height,
        'rgba(116, 134, 170, 0.045)',
        'rgba(128, 148, 184, 0.12)',
        0.44,
        24,
      );
      strokeTaperedBatched(
        baseCtx,
        deepEddy,
        width,
        height,
        'rgba(148, 166, 198, 0.085)',
        'rgba(164, 180, 212, 0.22)',
        0.62,
        24,
      );
      strokeTaperedBatched(
        baseCtx,
        midSlate,
        width,
        height,
        'rgba(186, 200, 226, 0.13)',
        'rgba(198, 212, 234, 0.34)',
        0.78,
        24,
      );
      strokeTaperedBatched(
        baseCtx,
        deepSapphire,
        width,
        height,
        'rgba(52, 92, 232, 0.18)',
        'rgba(56, 98, 240, 0.48)',
        0.92,
        24,
      );
      strokeTaperedBatched(
        baseCtx,
        luminousSilver,
        width,
        height,
        'rgba(224, 232, 248, 0.19)',
        'rgba(234, 240, 252, 0.54)',
        1.04,
        24,
      );
      strokeTaperedBatched(
        baseCtx,
        cobaltCrest,
        width,
        height,
        'rgba(92, 136, 255, 0.24)',
        'rgba(88, 132, 255, 0.78)',
        1.18,
        24,
      );

      // Editorial readability protection: effortless contrast behind headline, copy, CTAs & capability strip
      if (width < 760) {
        const mobileVeil = baseCtx.createLinearGradient(0, 0, 0, height);
        mobileVeil.addColorStop(0, 'rgba(8, 11, 17, 0.84)');
        mobileVeil.addColorStop(0.45, 'rgba(8, 11, 17, 0.62)');
        mobileVeil.addColorStop(0.76, 'rgba(8, 11, 17, 0.86)');
        mobileVeil.addColorStop(1, 'rgba(8, 11, 17, 0.98)');
        baseCtx.fillStyle = mobileVeil;
        baseCtx.fillRect(0, 0, width, height);
      } else {
        const leftFade = baseCtx.createLinearGradient(0, 0, width * 0.56, 0);
        leftFade.addColorStop(0, 'rgba(8, 11, 17, 0.93)');
        leftFade.addColorStop(0.55, 'rgba(8, 11, 17, 0.76)');
        leftFade.addColorStop(0.84, 'rgba(8, 11, 17, 0.22)');
        leftFade.addColorStop(1, 'rgba(8, 11, 17, 0)');
        baseCtx.fillStyle = leftFade;
        baseCtx.fillRect(0, 0, width * 0.58, height);

        const bottomFade = baseCtx.createLinearGradient(0, height * 0.75, 0, height);
        bottomFade.addColorStop(0, 'rgba(8, 11, 17, 0)');
        bottomFade.addColorStop(0.58, 'rgba(8, 11, 17, 0.88)');
        bottomFade.addColorStop(1, 'rgba(8, 11, 17, 1)');
        baseCtx.fillStyle = bottomFade;
        baseCtx.fillRect(0, height * 0.75, width, height * 0.25);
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
 * Full-bleed Cinematic Interlude Canvas — dual-sheet branching & reconverging
 * harmonic manifold rendered across 6 tapered depth strata (distinct from hero).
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
    const lines = generateStreamlineEnsemble('interlude-phase', 300, 82, 0.0082, 409621, 0.75);

    const farWhisper: Streamline[] = [];
    const deepFold: Streamline[] = [];
    const midSlate: Streamline[] = [];
    const deepSapphire: Streamline[] = [];
    const luminousSilver: Streamline[] = [];
    const cobaltCrest: Streamline[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const c = line.meanCoherence;
      if (c < 0.2) {
        farWhisper.push(line);
      } else if (c < 0.34) {
        deepFold.push(line);
      } else if (c < 0.48) {
        midSlate.push(line);
      } else if (c < 0.62) {
        if (i % 4 === 0) deepSapphire.push(line);
        else luminousSilver.push(line);
      } else if (i % 3 === 0) {
        cobaltCrest.push(line);
      } else if (i % 3 === 1) {
        deepSapphire.push(line);
      } else {
        luminousSilver.push(line);
      }
    }

    const pulsePool =
      [...cobaltCrest, ...luminousSilver].length > 16
        ? [...cobaltCrest, ...luminousSilver]
        : lines;
    const particles = createPulseParticles(pulsePool, 24);

    let width = 0;
    let height = 0;
    let visible = false;
    let timerId: number | null = null;
    let tick = 0;

    const paintStatic = () => {
      const rect = wrap.getBoundingClientRect();
      width = Math.max(320, Math.floor(rect.width));
      height = Math.max(380, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      baseCanvas.width = Math.floor(width * dpr);
      baseCanvas.height = Math.floor(height * dpr);
      pulseCanvas.width = Math.floor(width * dpr);
      pulseCanvas.height = Math.floor(height * dpr);

      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      pulseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const bg = baseCtx.createLinearGradient(0, 0, width, height);
      bg.addColorStop(0, '#070A10');
      bg.addColorStop(0.5, '#0A0F19');
      bg.addColorStop(1, '#080B11');
      baseCtx.fillStyle = bg;
      baseCtx.fillRect(0, 0, width, height);

      // Restrained sapphire atmospheric depth along the right-side reconvergence sheets
      baseCtx.save();
      baseCtx.translate(width * 0.78, height * 0.44);
      baseCtx.rotate(-0.28);
      baseCtx.scale(1.5, 0.72);
      const sheetTone = baseCtx.createRadialGradient(0, 0, 12, 0, 0, Math.min(width, height) * 0.52);
      sheetTone.addColorStop(0, 'rgba(37, 72, 232, 0.14)');
      sheetTone.addColorStop(0.5, 'rgba(26, 48, 148, 0.06)');
      sheetTone.addColorStop(1, 'rgba(8, 11, 17, 0)');
      baseCtx.fillStyle = sheetTone;
      baseCtx.beginPath();
      baseCtx.arc(0, 0, Math.min(width, height) * 0.52, 0, Math.PI * 2);
      baseCtx.fill();
      baseCtx.restore();

      strokeTaperedBatched(baseCtx, farWhisper, width, height, 'rgba(116, 134, 170, 0.045)', 'rgba(128, 148, 184, 0.13)', 0.44, 24);
      strokeTaperedBatched(baseCtx, deepFold, width, height, 'rgba(148, 166, 198, 0.085)', 'rgba(164, 180, 212, 0.22)', 0.62, 24);
      strokeTaperedBatched(baseCtx, midSlate, width, height, 'rgba(186, 200, 226, 0.13)', 'rgba(198, 212, 234, 0.34)', 0.78, 24);
      strokeTaperedBatched(baseCtx, deepSapphire, width, height, 'rgba(52, 92, 232, 0.18)', 'rgba(56, 98, 240, 0.48)', 0.92, 24);
      strokeTaperedBatched(baseCtx, luminousSilver, width, height, 'rgba(224, 232, 248, 0.19)', 'rgba(234, 240, 252, 0.52)', 1.02, 24);
      strokeTaperedBatched(baseCtx, cobaltCrest, width, height, 'rgba(92, 136, 255, 0.24)', 'rgba(88, 132, 255, 0.76)', 1.16, 24);

      // Gentle readability sanctuary around the statement without dulling the right manifold
      const leftVeil = baseCtx.createLinearGradient(0, 0, width * 0.62, 0);
      leftVeil.addColorStop(0, 'rgba(8, 11, 17, 0.78)');
      leftVeil.addColorStop(0.55, 'rgba(8, 11, 17, 0.46)');
      leftVeil.addColorStop(1, 'rgba(8, 11, 17, 0)');
      baseCtx.fillStyle = leftVeil;
      baseCtx.fillRect(0, 0, width * 0.64, height);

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
 * Light-Environment Scientific Engraving — archival dual-saddle topographic manifold
 * rendered across 5 tapered ink-on-paper strata on #ECEEF1 with zero boxed overlays.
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

    const lines = generateStreamlineEnsemble('scientific-manifold', 320, 76, 0.0084, 774129, 0.2);

    const whisper: Streamline[] = [];
    const lightInk: Streamline[] = [];
    const graphiteInk: Streamline[] = [];
    const slateCobalt: Streamline[] = [];
    const cobaltCrest: Streamline[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const c = line.meanCoherence;
      if (c < 0.24) {
        whisper.push(line);
      } else if (c < 0.4) {
        lightInk.push(line);
      } else if (c < 0.56) {
        graphiteInk.push(line);
      } else if (c < 0.72) {
        if (i % 3 === 0) slateCobalt.push(line);
        else graphiteInk.push(line);
      } else if (i % 2 === 0) {
        cobaltCrest.push(line);
      } else {
        slateCobalt.push(line);
      }
    }

    const paint = () => {
      const rect = wrap.getBoundingClientRect();
      const width = Math.max(280, Math.floor(rect.width));
      const height = Math.max(360, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Archival cool-paper ground matching #ECEEF1
      ctx.fillStyle = '#ECEEF1';
      ctx.fillRect(0, 0, width, height);

      // Subtle architectural mat tone inset
      const pad = 16;
      const matGrad = ctx.createLinearGradient(0, 0, width, height);
      matGrad.addColorStop(0, '#E9ECF1');
      matGrad.addColorStop(0.55, '#E4E8EF');
      matGrad.addColorStop(1, '#EAEDF2');
      ctx.fillStyle = matGrad;
      ctx.fillRect(pad, pad, width - pad * 2, height - pad * 2);

      // Hairline scientific coordinate lattice
      ctx.strokeStyle = 'rgba(20, 24, 32, 0.055)';
      ctx.lineWidth = 1;
      for (let i = 1; i < 6; i++) {
        const x = Math.round(pad + ((width - pad * 2) * i) / 6) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, pad);
        ctx.lineTo(x, height - pad);
        ctx.stroke();
      }
      for (let j = 1; j < 4; j++) {
        const y = Math.round(pad + ((height - pad * 2) * j) / 4) + 0.5;
        ctx.beginPath();
        ctx.moveTo(pad, y);
        ctx.lineTo(width - pad, y);
        ctx.stroke();
      }

      // Fine edge calibration ticks along top and bottom border
      ctx.strokeStyle = 'rgba(20, 24, 32, 0.22)';
      for (let i = 1; i < 24; i++) {
        const x = Math.round(pad + ((width - pad * 2) * i) / 24) + 0.5;
        const tickLen = i % 4 === 0 ? 6 : 3;
        ctx.beginPath();
        ctx.moveTo(x, pad);
        ctx.lineTo(x, pad + tickLen);
        ctx.moveTo(x, height - pad);
        ctx.lineTo(x, height - pad - tickLen);
        ctx.stroke();
      }

      // Clip streamlines & equilibrium trace cleanly inside the archival mat perimeter
      ctx.save();
      ctx.beginPath();
      ctx.rect(pad, pad, width - pad * 2, height - pad * 2);
      ctx.clip();

      // 5 tapered archival ink-on-paper strata
      strokeTaperedBatched(ctx, whisper, width, height, 'rgba(20, 24, 32, 0.05)', 'rgba(20, 24, 32, 0.13)', 0.44, 24);
      strokeTaperedBatched(ctx, lightInk, width, height, 'rgba(20, 24, 32, 0.1)', 'rgba(20, 24, 32, 0.24)', 0.62, 24);
      strokeTaperedBatched(ctx, graphiteInk, width, height, 'rgba(20, 24, 32, 0.16)', 'rgba(20, 24, 32, 0.42)', 0.82, 24);
      strokeTaperedBatched(ctx, slateCobalt, width, height, 'rgba(37, 72, 232, 0.18)', 'rgba(37, 72, 232, 0.46)', 0.94, 24);
      strokeTaperedBatched(ctx, cobaltCrest, width, height, 'rgba(37, 72, 232, 0.28)', 'rgba(37, 72, 232, 0.84)', 1.14, 24);

      // Subtle dashed equilibrium spine trace (pure geometry, no clunky text boxes)
      ctx.save();
      ctx.setLineDash([3, 5]);
      ctx.strokeStyle = 'rgba(37, 72, 232, 0.36)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i <= 60; i++) {
        const nx = 0.08 + (i / 60) * 0.84;
        const eqY = 0.68 - 0.42 * nx + 0.085 * Math.sin(nx * 5.2 + 0.35) - 0.03 * Math.cos(nx * 3.1);
        const px = nx * width;
        const py = eqY * height;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
      ctx.restore();

      // Delicate archival perimeter frame rule
      ctx.strokeStyle = 'rgba(20, 24, 32, 0.16)';
      ctx.lineWidth = 1;
      ctx.strokeRect(pad + 0.5, pad + 0.5, width - pad * 2 - 1, height - pad * 2 - 1);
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
 * Full-Canvas Interactive Convergence Observatory Canvas — renders 4 mathematically
 * distinct phase portraits at hero-grade 6-strata tapered fidelity with delicate
 * geometric datum overlays and quiet unboxed coordinate annotations.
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
      'arch-coordination': 110427,
      'arch-commitment': 220837,
      'arch-verification': 331247,
      'arch-settlement': 441657,
    };

    const lines = generateStreamlineEnsemble(mode, 310, 82, 0.0086, seedMap[mode], 0.3);

    const farWhisper: Streamline[] = [];
    const deepLayer: Streamline[] = [];
    const midSlate: Streamline[] = [];
    const deepSapphire: Streamline[] = [];
    const luminousSilver: Streamline[] = [];
    const cobaltCrest: Streamline[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const c = line.meanCoherence;
      if (c < 0.2) {
        farWhisper.push(line);
      } else if (c < 0.35) {
        deepLayer.push(line);
      } else if (c < 0.5) {
        midSlate.push(line);
      } else if (c < 0.66) {
        if (i % 4 === 0) deepSapphire.push(line);
        else luminousSilver.push(line);
      } else if (i % 3 === 0) {
        cobaltCrest.push(line);
      } else if (i % 3 === 1) {
        deepSapphire.push(line);
      } else {
        luminousSilver.push(line);
      }
    }

    const pulsePool =
      [...cobaltCrest, ...luminousSilver].length > 18
        ? [...cobaltCrest, ...luminousSilver]
        : lines;
    const particles = createPulseParticles(pulsePool, 28);

    let width = 0;
    let height = 0;
    let visible = true;
    let timerId: number | null = null;
    let tick = 0;

    // Quiet unboxed scientific coordinate typography (zero clunky bordered rectangles)
    const drawQuietCaption = (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      text: string,
      accent = false,
      align: CanvasTextAlign = 'left',
    ) => {
      ctx.save();
      ctx.font = '500 11px "IBM Plex Mono", ui-monospace, monospace';
      ctx.textAlign = align;
      ctx.textBaseline = 'middle';
      ctx.fillStyle = accent ? 'rgba(164, 192, 255, 0.92)' : 'rgba(220, 228, 242, 0.72)';
      ctx.fillText(text, x, y);
      ctx.restore();
    };

    const paintStatic = () => {
      const rect = wrap.getBoundingClientRect();
      width = Math.max(300, Math.floor(rect.width));
      height = Math.max(360, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      baseCanvas.width = Math.floor(width * dpr);
      baseCanvas.height = Math.floor(height * dpr);
      pulseCanvas.width = Math.floor(width * dpr);
      pulseCanvas.height = Math.floor(height * dpr);

      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      pulseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Obsidian atmospheric ground matching the approved hero tonal register
      const fieldBg = baseCtx.createLinearGradient(0, 0, width, height);
      fieldBg.addColorStop(0, '#070A10');
      fieldBg.addColorStop(0.55, '#0B101A');
      fieldBg.addColorStop(1, '#070A10');
      baseCtx.fillStyle = fieldBg;
      baseCtx.fillRect(0, 0, width, height);

      // Subtle architectural coordinate hairlines
      baseCtx.strokeStyle = 'rgba(236, 238, 241, 0.036)';
      baseCtx.lineWidth = 1;
      for (let i = 1; i < 8; i++) {
        const x = Math.round((width * i) / 8) + 0.5;
        baseCtx.beginPath();
        baseCtx.moveTo(x, 0);
        baseCtx.lineTo(x, height);
        baseCtx.stroke();
      }
      for (let j = 1; j < 4; j++) {
        const y = Math.round((height * j) / 4) + 0.5;
        baseCtx.beginPath();
        baseCtx.moveTo(0, y);
        baseCtx.lineTo(width, y);
        baseCtx.stroke();
      }

      // Mode-specific subtle tonal depth wash (never a glowing central orb)
      const washX = mode === 'arch-commitment' ? 0.53 : mode === 'arch-coordination' ? 0.72 : 0.68;
      const washY = mode === 'arch-settlement' ? 0.28 : 0.48;
      baseCtx.save();
      baseCtx.translate(width * washX, height * washY);
      baseCtx.scale(1.55, 0.68);
      const depthWash = baseCtx.createRadialGradient(0, 0, 10, 0, 0, Math.min(width, height) * 0.44);
      depthWash.addColorStop(0, 'rgba(37, 72, 232, 0.14)');
      depthWash.addColorStop(0.5, 'rgba(26, 48, 148, 0.06)');
      depthWash.addColorStop(1, 'rgba(8, 11, 17, 0)');
      baseCtx.fillStyle = depthWash;
      baseCtx.beginPath();
      baseCtx.arc(0, 0, Math.min(width, height) * 0.44, 0, Math.PI * 2);
      baseCtx.fill();
      baseCtx.restore();

      // 6 tapered depth strata matching hero visual craft
      strokeTaperedBatched(baseCtx, farWhisper, width, height, 'rgba(116, 134, 170, 0.05)', 'rgba(128, 148, 184, 0.14)', 0.44, 24);
      strokeTaperedBatched(baseCtx, deepLayer, width, height, 'rgba(148, 166, 198, 0.09)', 'rgba(164, 180, 212, 0.24)', 0.62, 24);
      strokeTaperedBatched(baseCtx, midSlate, width, height, 'rgba(186, 200, 226, 0.14)', 'rgba(198, 212, 234, 0.36)', 0.8, 24);
      strokeTaperedBatched(baseCtx, deepSapphire, width, height, 'rgba(52, 92, 232, 0.19)', 'rgba(56, 98, 240, 0.5)', 0.94, 24);
      strokeTaperedBatched(baseCtx, luminousSilver, width, height, 'rgba(224, 232, 248, 0.2)', 'rgba(234, 240, 252, 0.56)', 1.04, 24);
      strokeTaperedBatched(baseCtx, cobaltCrest, width, height, 'rgba(92, 136, 255, 0.25)', 'rgba(88, 132, 255, 0.8)', 1.18, 24);

      // Delicate geometric instrument overlays (restrained & proportional)
      if (width >= 540) {
        if (mode === 'arch-coordination') {
          drawQuietCaption(baseCtx, 28, height * 0.14, 'EXTERNAL ENVIRONMENTS', false, 'left');
          drawQuietCaption(baseCtx, width - 28, height * 0.2, 'SHARED SPECIFICATION CORRIDOR', true, 'right');
        } else if (mode === 'arch-commitment') {
          const drawEnvelope = (sign: number) => {
            baseCtx.beginPath();
            for (let i = 0; i <= 64; i++) {
              const nx = i / 64;
              const axisY = 0.5 + 0.045 * Math.sin((nx - 0.2) * 3.8);
              const halfW = 0.105 + 0.27 * Math.pow(Math.abs(nx - 0.53) * 1.82, 1.55);
              const ny = Math.max(0.03, Math.min(0.97, axisY + sign * halfW));
              const px = nx * width;
              const py = ny * height;
              if (i === 0) baseCtx.moveTo(px, py);
              else baseCtx.lineTo(px, py);
            }
            baseCtx.stroke();
          };
          baseCtx.save();
          baseCtx.setLineDash([5, 5]);
          baseCtx.strokeStyle = 'rgba(116, 152, 255, 0.55)';
          baseCtx.lineWidth = 1.1;
          drawEnvelope(-1);
          drawEnvelope(1);
          baseCtx.restore();

          drawQuietCaption(baseCtx, width * 0.53, 28, 'COMMITTED SCOPE ENVELOPE', true, 'center');
          drawQuietCaption(baseCtx, 28, height - 24, 'OPEN EXPLORATION', false, 'left');
          drawQuietCaption(baseCtx, width - 28, height - 24, 'CONSTRAINED DELIVERABLE', false, 'right');
        } else if (mode === 'arch-verification') {
          const gx = Math.round(width * 0.36) + 0.5;
          baseCtx.save();
          baseCtx.setLineDash([3, 5]);
          baseCtx.strokeStyle = 'rgba(236, 238, 241, 0.36)';
          baseCtx.lineWidth = 1;
          baseCtx.beginPath();
          baseCtx.moveTo(gx, 42);
          baseCtx.lineTo(gx, height - 24);
          baseCtx.stroke();
          baseCtx.restore();

          drawQuietCaption(baseCtx, gx, 26, 'VERIFICATION BOUNDARY', false, 'center');
          drawQuietCaption(baseCtx, width - 28, height * 0.2 - 16, '01 · SCOPE BOUNDS', true, 'right');
          drawQuietCaption(baseCtx, width - 28, height * 0.41 - 16, '02 · FUNCTIONAL PARITY', true, 'right');
          drawQuietCaption(baseCtx, width - 28, height * 0.61 - 16, '03 · MEASURED OUTCOME', true, 'right');
          drawQuietCaption(baseCtx, width - 28, height * 0.81 - 16, '04 · OFFLINE REPLAY', true, 'right');
        } else {
          const sx = Math.round(width * 0.42) + 0.5;
          baseCtx.save();
          baseCtx.setLineDash([3, 5]);
          baseCtx.strokeStyle = 'rgba(236, 238, 241, 0.34)';
          baseCtx.lineWidth = 1;
          baseCtx.beginPath();
          baseCtx.moveTo(sx, 42);
          baseCtx.lineTo(sx, height - 24);
          baseCtx.stroke();
          baseCtx.restore();

          drawQuietCaption(baseCtx, sx, 26, 'REVIEW & POLICY GATE', false, 'center');
          drawQuietCaption(baseCtx, width - 28, height * 0.22 - 16, 'ACCEPT & SETTLE', true, 'right');
          drawQuietCaption(baseCtx, width - 28, height * 0.54 - 16, 'CHALLENGE & REVIEW', false, 'right');
          drawQuietCaption(baseCtx, width - 28, height * 0.83 - 16, 'RETURN TO SPONSOR', false, 'right');
        }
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
