'use client';

import React, { useEffect, useRef } from 'react';
import {
  generateStreamlineEnsemble,
  type FieldMode,
  type Streamline,
} from '@/lib/convergence-field';
import { REFERENCE_GAS_METRICS } from '@/lib/landing-data';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return true;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function strokeBatched(
  ctx: CanvasRenderingContext2D,
  list: Streamline[],
  ox: number,
  oy: number,
  w: number,
  h: number,
  style: string,
  lineWidth: number,
  chunkSize = 48,
) {
  if (list.length === 0) return;
  ctx.strokeStyle = style;
  ctx.lineWidth = lineWidth;
  for (let start = 0; start < list.length; start += chunkSize) {
    const end = Math.min(list.length, start + chunkSize);
    ctx.beginPath();
    for (let i = start; i < end; i++) {
      const pts = list[i].points;
      if (pts.length < 2) continue;
      ctx.moveTo(ox + pts[0].x * w, oy + pts[0].y * h);
      for (let j = 1; j < pts.length; j++) {
        ctx.lineTo(ox + pts[j].x * w, oy + pts[j].y * h);
      }
    }
    ctx.stroke();
  }
}

/**
 * Shared high-DPI canvas renderer for dark Generative Convergence artworks
 * (Hero focal basin + Cinematic Interlude laminar phase transition).
 *
 * Pre-renders the streamline field onto a dedicated static canvas once per
 * resize, while a lightweight transparent overlay animates subtle luminous
 * advection pulses along coherent trajectories.
 */
function GenerativeFieldCanvas({
  mode,
  className,
  seed,
  desktopLines,
  mobileLines,
  steps,
  stepSize,
  scrollLinked = false,
  testId,
}: {
  mode: 'hero-basin' | 'interlude-phase';
  className?: string;
  seed: number;
  desktopLines: number;
  mobileLines: number;
  steps: number;
  stepSize: number;
  scrollLinked?: boolean;
  testId: string;
}) {
  const staticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pulseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const staticCanvas = staticCanvasRef.current;
    const pulseCanvas = pulseCanvasRef.current;
    const container = containerRef.current;
    if (!staticCanvas || !pulseCanvas || !container) return;

    const sctx = staticCanvas.getContext('2d', { alpha: false });
    const pctx = pulseCanvas.getContext('2d');
    if (!sctx || !pctx) return;

    let timerId = 0;
    let isVisible = true;
    const reduced = prefersReducedMotion();
    let width = 0;
    let height = 0;
    let lines: Streamline[] = [];
    let pulseIndices: number[] = [];
    let scrollOffset = 0;
    let startedAt = performance.now();

    const buildStaticField = () => {
      const rect = container.getBoundingClientRect();
      width = Math.max(320, Math.round(rect.width));
      height = Math.max(320, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

      staticCanvas.width = Math.round(width * dpr);
      staticCanvas.height = Math.round(height * dpr);
      pulseCanvas.width = width;
      pulseCanvas.height = height;

      const isCompact = width < 768;
      const count = isCompact ? mobileLines : desktopLines;
      lines = generateStreamlineEnsemble(mode, count, steps, stepSize, seed, 0);

      pulseIndices = [];
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].meanCoherence > 0.38 && i % 5 === 0) {
          pulseIndices.push(i);
        }
      }

      sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      sctx.fillStyle = '#080B11';
      sctx.fillRect(0, 0, width, height);

      if (mode === 'hero-basin') {
        const fx = width * 0.67;
        const fy = height * 0.43;
        const radial = sctx.createRadialGradient(
          fx,
          fy,
          width * 0.02,
          fx,
          fy,
          Math.max(width, height) * 0.56,
        );
        radial.addColorStop(0, 'rgba(37, 72, 232, 0.28)');
        radial.addColorStop(0.28, 'rgba(37, 72, 232, 0.11)');
        radial.addColorStop(0.62, 'rgba(20, 24, 32, 0.16)');
        radial.addColorStop(1, 'rgba(8, 11, 17, 0)');
        sctx.fillStyle = radial;
        sctx.fillRect(0, 0, width, height);
      } else {
        const linear = sctx.createLinearGradient(0, 0, width, 0);
        linear.addColorStop(0, 'rgba(20, 24, 32, 0.14)');
        linear.addColorStop(0.48, 'rgba(37, 72, 232, 0.24)');
        linear.addColorStop(0.78, 'rgba(37, 72, 232, 0.1)');
        linear.addColorStop(1, 'rgba(8, 11, 17, 0)');
        sctx.fillStyle = linear;
        sctx.fillRect(0, 0, width, height);
      }

      // Faint architectural coordinate hairs
      sctx.strokeStyle = 'rgba(236, 238, 241, 0.05)';
      sctx.lineWidth = 0.75;
      if (mode === 'hero-basin') {
        const cx = width * 0.67;
        const cy = height * 0.43;
        sctx.beginPath();
        sctx.moveTo(cx, 0);
        sctx.lineTo(cx, height);
        sctx.moveTo(0, cy);
        sctx.lineTo(width, cy);
        sctx.stroke();

        [0.14, 0.22, 0.34].forEach((factor, idx) => {
          sctx.beginPath();
          sctx.strokeStyle =
            idx === 1
              ? 'rgba(91, 123, 255, 0.2)'
              : 'rgba(236, 238, 241, 0.06)';
          sctx.ellipse(
            cx,
            cy,
            Math.min(width, height) * factor * 1.15,
            Math.min(width, height) * factor * 0.96,
            -0.14,
            0,
            Math.PI * 2,
          );
          sctx.stroke();
        });
      } else {
        const bx = width * 0.48;
        sctx.beginPath();
        sctx.strokeStyle = 'rgba(91, 123, 255, 0.28)';
        sctx.setLineDash([3, 6]);
        sctx.moveTo(bx, 0);
        sctx.lineTo(bx, height);
        sctx.stroke();
        sctx.setLineDash([]);
      }

      // Layered streamlines in small batched chunks (no expensive round joins)
      const buckets: { style: string; width: number; list: Streamline[] }[] = [
        { style: 'rgba(218, 224, 236, 0.16)', width: 0.65, list: [] },
        { style: 'rgba(184, 200, 248, 0.32)', width: 0.85, list: [] },
        { style: 'rgba(58, 102, 255, 0.58)', width: 1.1, list: [] },
        { style: 'rgba(122, 156, 255, 0.86)', width: 1.35, list: [] },
      ];

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.points.length < 4) continue;
        const c = line.meanCoherence;
        if (c > 0.66) buckets[3].list.push(line);
        else if (c > 0.46) buckets[2].list.push(line);
        else if (c > 0.26) buckets[1].list.push(line);
        else buckets[0].list.push(line);
      }

      for (let b = 0; b < buckets.length; b++) {
        strokeBatched(
          sctx,
          buckets[b].list,
          0,
          0,
          width,
          height,
          buckets[b].style,
          buckets[b].width,
          44,
        );
      }

      if (mode === 'hero-basin') {
        const cx = width * 0.67;
        const cy = height * 0.43;
        sctx.strokeStyle = 'rgba(236, 238, 241, 0.56)';
        sctx.lineWidth = 1;
        sctx.beginPath();
        sctx.moveTo(cx - 8, cy);
        sctx.lineTo(cx + 8, cy);
        sctx.moveTo(cx, cy - 8);
        sctx.lineTo(cx, cy + 8);
        sctx.stroke();
      }
    };

    const drawPulses = () => {
      pctx.clearRect(0, 0, width, height);
      if (reduced || pulseIndices.length === 0) return;

      const elapsed = performance.now() - startedAt;
      const t = elapsed * 0.00014 + scrollOffset * 0.32;

      const cobaltPath = new Path2D();
      const silverPath = new Path2D();

      const maxPulses = Math.min(pulseIndices.length, 48);
      for (let k = 0; k < maxPulses; k++) {
        const idx = pulseIndices[k];
        const line = lines[idx];
        const pts = line.points;
        const len = pts.length;
        if (len < 8) continue;

        const phase = (t * (0.65 + (k % 5) * 0.1) + k * 0.173) % 1;
        const head = Math.floor(phase * (len - 1));
        const span = Math.min(5, Math.floor(len * 0.24));
        const start = Math.max(0, head - span);
        if (head - start < 2) continue;

        const target = line.meanCoherence > 0.5 ? cobaltPath : silverPath;
        target.moveTo(pts[start].x * width, pts[start].y * height);
        for (let j = start + 1; j <= head; j++) {
          target.lineTo(pts[j].x * width, pts[j].y * height);
        }
      }

      pctx.strokeStyle = 'rgba(236, 238, 241, 0.42)';
      pctx.lineWidth = 1.05;
      pctx.stroke(silverPath);

      pctx.strokeStyle = 'rgba(138, 170, 255, 0.8)';
      pctx.lineWidth = 1.55;
      pctx.stroke(cobaltPath);
    };

    buildStaticField();
    drawPulses();

    const onScroll = () => {
      if (!scrollLinked || !container) return;
      const rect = container.getBoundingClientRect();
      const vh = window.innerHeight || 900;
      scrollOffset = (vh - rect.top) / (vh + rect.height);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        isVisible = entries[0]?.isIntersecting ?? false;
      },
      { threshold: 0.01 },
    );
    observer.observe(container);

    let resizeTimer = 0;
    const resizeObserver = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        startedAt = performance.now();
        buildStaticField();
        drawPulses();
      }, 160);
    });
    resizeObserver.observe(container);

    if (scrollLinked) {
      window.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
    }

    const schedulePulse = () => {
      timerId = window.setTimeout(() => {
        if (!reduced && isVisible) {
          drawPulses();
        }
        schedulePulse();
      }, 120);
    };

    if (!reduced) {
      schedulePulse();
    }

    return () => {
      window.clearTimeout(timerId);
      window.clearTimeout(resizeTimer);
      observer.disconnect();
      resizeObserver.disconnect();
      if (scrollLinked) {
        window.removeEventListener('scroll', onScroll);
      }
    };
  }, [desktopLines, mobileLines, mode, scrollLinked, seed, stepSize, steps]);

  return (
    <div ref={containerRef} className={className} data-testid={testId}>
      <canvas ref={staticCanvasRef} className="vec-canvas-fill" aria-hidden="true" />
      <canvas
        ref={pulseCanvasRef}
        className="vec-canvas-fill vec-canvas-overlay"
        aria-hidden="true"
      />
    </div>
  );
}

export function ConvergenceHeroCanvas() {
  return (
    <GenerativeFieldCanvas
      mode="hero-basin"
      className="vec-hero-canvas-wrap"
      seed={20260401}
      desktopLines={460}
      mobileLines={240}
      steps={24}
      stepSize={0.0135}
      testId="hero-convergence-canvas"
    />
  );
}

export function ConvergenceInterludeCanvas() {
  return (
    <GenerativeFieldCanvas
      mode="interlude-phase"
      className="vec-interlude-canvas-wrap"
      seed={20260819}
      desktopLines={380}
      mobileLines={200}
      steps={24}
      stepSize={0.0145}
      scrollLinked
      testId="interlude-convergence-canvas"
    />
  );
}

/**
 * Light Editorial Scientific Convergence Engraving Plate (Section 3 — Editorial Vision).
 * Uses the exact same RK4 vector-field math rendered as fine cobalt (#2548E8)
 * and graphite (#141820) ink linework on architectural paper (#ECEEF1).
 */
export function ScientificConvergencePlate() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const renderPlate = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(280, Math.round(rect.width));
      const height = Math.max(280, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Paper background
      ctx.fillStyle = '#ECEEF1';
      ctx.fillRect(0, 0, width, height);

      // Fine scientific coordinate grid & border ticks
      const pad = 28;
      const plotW = width - pad * 2;
      const plotH = height - pad * 2;

      ctx.strokeStyle = 'rgba(20, 24, 32, 0.08)';
      ctx.lineWidth = 0.75;
      const cols = 8;
      const rows = 6;
      ctx.beginPath();
      for (let i = 0; i <= cols; i++) {
        const x = pad + (plotW * i) / cols;
        ctx.moveTo(x, pad);
        ctx.lineTo(x, height - pad);
      }
      for (let j = 0; j <= rows; j++) {
        const y = pad + (plotH * j) / rows;
        ctx.moveTo(pad, y);
        ctx.lineTo(width - pad, y);
      }
      ctx.stroke();

      // Precision engraving border
      ctx.strokeStyle = 'rgba(20, 24, 32, 0.24)';
      ctx.lineWidth = 1;
      ctx.strokeRect(pad, pad, plotW, plotH);

      // Equipotential dashed reference orbits around twin attractors
      const f1x = pad + plotW * 0.34;
      const f1y = pad + plotH * 0.44;
      const f2x = pad + plotW * 0.68;
      const f2y = pad + plotH * 0.56;

      ctx.save();
      ctx.beginPath();
      ctx.rect(pad + 1, pad + 1, plotW - 2, plotH - 2);
      ctx.clip();

      ctx.strokeStyle = 'rgba(37, 72, 232, 0.24)';
      ctx.lineWidth = 0.85;
      ctx.setLineDash([2.5, 4]);
      [0.11, 0.21].forEach((r) => {
        ctx.beginPath();
        ctx.arc(f1x, f1y, Math.min(plotW, plotH) * r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(f2x, f2y, Math.min(plotW, plotH) * r, 0, Math.PI * 2);
        ctx.stroke();
      });
      ctx.setLineDash([]);

      // Render crisp scientific streamlines in small ink chunks
      const count = width < 520 ? 220 : 340;
      const ensemble = generateStreamlineEnsemble(
        'scientific-manifold',
        count,
        24,
        0.0145,
        202611,
        0,
      );

      const layers: { style: string; width: number; items: Streamline[] }[] = [
        { style: 'rgba(20, 24, 32, 0.26)', width: 0.6, items: [] },
        { style: 'rgba(37, 72, 232, 0.48)', width: 0.85, items: [] },
        { style: 'rgba(37, 72, 232, 0.88)', width: 1.15, items: [] },
      ];

      for (let i = 0; i < ensemble.length; i++) {
        const line = ensemble[i];
        if (line.points.length < 4) continue;
        if (line.meanCoherence > 0.62) layers[2].items.push(line);
        else if (line.meanCoherence > 0.42) layers[1].items.push(line);
        else layers[0].items.push(line);
      }

      for (let l = 0; l < layers.length; l++) {
        strokeBatched(
          ctx,
          layers[l].items,
          pad,
          pad,
          plotW,
          plotH,
          layers[l].style,
          layers[l].width,
          44,
        );
      }

      // Draw twin singularity crosshairs and connecting constraint axis
      ctx.strokeStyle = '#2548E8';
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(f1x, f1y);
      ctx.lineTo(f2x, f2y);
      ctx.stroke();

      [
        { x: f1x, y: f1y, tag: 'Ω₁ COMMIT', dx: 10, dy: -10 },
        { x: f2x, y: f2y, tag: 'Ω₂ VERIFY', dx: 10, dy: -10 },
      ].forEach((pt) => {
        ctx.fillStyle = '#ECEEF1';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#2548E8';
        ctx.lineWidth = 1.4;
        ctx.stroke();

        ctx.fillStyle = '#2548E8';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 1.8, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = '500 10px "IBM Plex Mono", monospace';
        const metrics = ctx.measureText(pt.tag);
        const boxW = Math.ceil(metrics.width) + 10;
        const boxH = 17;
        const bx = pt.x + pt.dx;
        const by = pt.y + pt.dy - 12;

        ctx.fillStyle = 'rgba(236, 238, 241, 0.94)';
        ctx.fillRect(bx, by, boxW, boxH);
        ctx.strokeStyle = 'rgba(20, 24, 32, 0.22)';
        ctx.lineWidth = 0.75;
        ctx.strokeRect(bx, by, boxW, boxH);

        ctx.fillStyle = '#141820';
        ctx.fillText(pt.tag, bx + 5, by + 12);
      });

      ctx.restore();

      // Axis margin labels
      ctx.fillStyle = '#656B76';
      ctx.font = '400 10px "IBM Plex Mono", monospace';
      ctx.fillText('0.00', pad, height - 10);
      ctx.fillText('MANIFOLD M(t) · INTEGRATED FIELD', pad + 44, height - 10);
      ctx.fillText('1.00', width - pad - 24, height - 10);
      ctx.fillText('FIG. 01', pad, 18);
      ctx.fillText('CONVERGENCE POTENTIAL', width - pad - 134, 18);
    };

    renderPlate();
    let timer = 0;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(renderPlate, 140);
    });
    ro.observe(container);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="vec-scientific-plate"
      role="img"
      aria-label="Scientific convergence engraving illustrating mathematical trajectories locking into a constrained dipole manifold"
      data-testid="scientific-convergence-plate"
    >
      <canvas ref={canvasRef} className="vec-canvas-fill" aria-hidden="true" />
    </div>
  );
}

/**
 * Precision scientific micro-plate for the 4-cell architectural Convergence Systems Matrix
 * (Coordination, Commitment, Verification, Settlement).
 */
export function ConvergenceMechanismCanvas({
  mode,
  seed,
}: {
  mode: Extract<
    FieldMode,
    'cell-coordination' | 'cell-commitment' | 'cell-verification' | 'cell-settlement'
  >;
  seed: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const draw = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(180, Math.round(rect.width));
      const height = Math.max(150, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      ctx.fillStyle = '#ECEEF1';
      ctx.fillRect(0, 0, width, height);

      const pad = 14;
      const w = width - pad * 2;
      const h = height - pad * 2;

      // Subtle architectural crosshair grid
      ctx.strokeStyle = 'rgba(20, 24, 32, 0.08)';
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      for (let i = 1; i < 4; i++) {
        ctx.moveTo(pad + (w * i) / 4, pad);
        ctx.lineTo(pad + (w * i) / 4, height - pad);
        ctx.moveTo(pad, pad + (h * i) / 4);
        ctx.lineTo(width - pad, pad + (h * i) / 4);
      }
      ctx.stroke();

      // Regime-specific mathematical boundary guides
      if (mode === 'cell-commitment') {
        ctx.strokeStyle = 'rgba(37, 72, 232, 0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(pad, pad + h * 0.28);
        ctx.lineTo(width - pad, pad + h * 0.28);
        ctx.moveTo(pad, pad + h * 0.72);
        ctx.lineTo(width - pad, pad + h * 0.72);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (mode === 'cell-settlement') {
        const sx = pad + w * 0.84;
        [0.34, 0.72].forEach((ny, idx) => {
          ctx.beginPath();
          ctx.strokeStyle = idx === 0 ? '#2548E8' : 'rgba(20, 24, 32, 0.55)';
          ctx.lineWidth = 1.25;
          ctx.arc(sx, pad + h * ny, 5.5, 0, Math.PI * 2);
          ctx.stroke();
        });
      }

      const lines = generateStreamlineEnsemble(mode, 110, 20, 0.019, seed, 0);
      const graphiteLines: Streamline[] = [];
      const cobaltLines: Streamline[] = [];
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].points.length < 4) continue;
        if (lines[i].meanCoherence > 0.5) cobaltLines.push(lines[i]);
        else graphiteLines.push(lines[i]);
      }

      strokeBatched(ctx, graphiteLines, pad, pad, w, h, 'rgba(20, 24, 32, 0.34)', 0.65, 36);
      strokeBatched(ctx, cobaltLines, pad, pad, w, h, 'rgba(37, 72, 232, 0.84)', 1.1, 36);
    };

    draw();
    let timer = 0;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(draw, 120);
    });
    ro.observe(container);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
    };
  }, [mode, seed]);

  return (
    <div ref={containerRef} className="vec-matrix-canvas-wrap" aria-hidden="true">
      <canvas ref={canvasRef} className="vec-canvas-fill" />
    </div>
  );
}

/**
 * Scientific Gas-Delta Engraving for Section 6 (Verification & Evidence).
 * Plots actual measured Shanghai EVM baseline vs candidate gas across the
 * bundled GasTarget.sum(uint256) workloads on a crisp log-proportional scientific grid.
 */
export function VerificationSignalCanvas() {
  const workloads = REFERENCE_GAS_METRICS.filter(
    (m) => m.workload.startsWith('sum(') || m.workload === 'Deployment execution',
  );
  const maxAxis = 125_000;
  const ticks = [0, 30_000, 60_000, 90_000, 120_000];

  return (
    <div
      className="vec-evidence-diagram"
      role="img"
      aria-label="Scientific comparison plot of baseline versus candidate EVM execution gas for bundled GasTarget workloads"
    >
      <div className="vec-evidence-diagram-head">
        <span>FIG. 02 · MEASURED SHANGHAI EVM GAS (LINEAR)</span>
        <span className="vec-evidence-legend">
          <span className="vec-legend-swatch vec-legend-swatch--base" /> Baseline
          <span className="vec-legend-swatch vec-legend-swatch--cand" /> Candidate
        </span>
      </div>

      <svg
        viewBox="0 0 540 276"
        className="vec-evidence-svg"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        {/* Linear calibration ticks matching bar proportions exactly */}
        {ticks.map((tick) => {
          const x = 132 + (tick / maxAxis) * 356;
          return (
            <g key={tick}>
              <line
                x1={x}
                y1={14}
                x2={x}
                y2={244}
                stroke="#141820"
                strokeOpacity={tick === 0 ? 0.28 : 0.09}
                strokeDasharray={tick === 0 ? undefined : '2 4'}
              />
              <text
                x={x}
                y={264}
                textAnchor={tick === 0 ? 'start' : 'middle'}
                fill="#656B76"
                fontFamily="var(--vec-font-mono)"
                fontSize="9.5"
              >
                {tick === 0 ? '0' : `${tick / 1000}k`}
              </text>
            </g>
          );
        })}

        {/* Paired baseline & candidate trajectories on honest linear scale */}
        {workloads.map((item, idx) => {
          const y = 30 + idx * 36;
          const baseLen = Math.max(4, (item.baseline / maxAxis) * 356);
          const candLen = Math.max(3, (item.candidate / maxAxis) * 356);

          return (
            <g key={item.workload}>
              <text
                x={0}
                y={y + 4}
                fill="#141820"
                fontFamily="var(--vec-font-mono)"
                fontSize="10.5"
              >
                {item.workload === 'Deployment execution' ? 'deploy()' : item.workload}
              </text>

              {/* Baseline hairline + marker */}
              <line
                x1={132}
                y1={y - 4}
                x2={132 + baseLen}
                y2={y - 4}
                stroke="#656B76"
                strokeWidth="1.5"
                strokeOpacity="0.6"
              />
              <rect
                x={132 + baseLen - 2}
                y={y - 7}
                width="4"
                height="6"
                fill="#656B76"
              />

              {/* Delta bridge */}
              <line
                x1={132 + candLen}
                y1={y + 1}
                x2={132 + baseLen}
                y2={y + 1}
                stroke="#2548E8"
                strokeOpacity="0.22"
                strokeWidth="8"
              />

              {/* Candidate signature cobalt bar */}
              <line
                x1={132}
                y1={y + 5}
                x2={132 + candLen}
                y2={y + 5}
                stroke="#2548E8"
                strokeWidth="2.4"
              />
              <circle cx={132 + candLen} cy={y + 5} r="2.8" fill="#2548E8" />

              {/* Reduction callout */}
              <text
                x={538}
                y={y + 4}
                textAnchor="end"
                fill="#2548E8"
                fontFamily="var(--vec-font-mono)"
                fontSize="10.5"
                fontWeight="500"
              >
                -{item.improvementPct.toFixed(1)}%
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
