'use client';

import Image from 'next/image';
import { useEffect, useRef } from 'react';
import type { ArtifactAnchors, DemoRenderer } from './renderer';

const labels = { task: 'Your task', work: "Agent’s work", evidence: 'Evidence attached' };
type Part = keyof typeof labels;
type Point = { x: number; y: number };
const smooth = (value: number) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

export default function DemoScene() {
  const stageRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    const story = stage?.parentElement;
    if (!stage || !canvas || !story) return;

    const poster = stage.querySelector<HTMLElement>('.vhd-poster')!;
    const chapters = Array.from(story.querySelectorAll<HTMLElement>('[data-demo-step]'));
    const callouts = (Object.keys(labels) as Part[]).map(part => {
      const root = stage.querySelector<HTMLElement>(`.vhd-callout--${part}`)!;
      return {
        part, root, width: 0, height: 24,
        label: root.querySelector<HTMLElement>('.vhd-callout-label')!,
        line: root.querySelector<HTMLElement>('.vhd-callout-line')!,
        dot: root.querySelector<HTMLElement>('.vhd-callout-dot')!,
      };
    });
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const coarse = matchMedia('(hover: none), (pointer: coarse)');
    let renderer: DemoRenderer | null = null;
    let factory: ((canvas: HTMLCanvasElement) => DemoRenderer | null) | null = null;
    let loaded = false;
    let disposed = false;
    let lost = false;
    let width = 0;
    let height = 0;
    let tops: number[] = [];
    let needsMeasure = true;
    let initialized = false;
    let progress = 0;
    let target = 0;
    let pointer: Point = { x: 0, y: 0 };
    let pointerTarget: Point = { x: 0, y: 0 };
    let raf = 0;
    let previousTime = 0;

    function measure() {
      if (!stage) return;
      width = stage.clientWidth;
      height = stage.clientHeight;
      tops = chapters.map(chapter => chapter.getBoundingClientRect().top + window.scrollY);
      for (const callout of callouts) {
        const rect = callout.label.getBoundingClientRect();
        callout.width = rect.width;
        callout.height = rect.height;
      }
      poster.style.width = '1536px';
      poster.style.height = '1024px';
      poster.style.transformOrigin = '0 0';
      poster.style.left = '0';
      poster.style.top = '0';
      needsMeasure = false;
    }

    function getTarget() {
      const y = Math.max(0, window.scrollY);
      for (let index = 1; index < tops.length; index += 1) {
        if (y <= tops[index]) return index - 1 + (y - tops[index - 1]) / Math.max(1, tops[index] - tops[index - 1]);
      }
      return 5;
    }

    function update(time: number) {
      raf = 0;
      if (disposed || document.hidden || !stage) return;
      if (needsMeasure) measure();
      target = getTarget();
      if (reduced.matches) target = Math.round(target);
      if (!initialized) { progress = target; initialized = true; }
      const delta = previousTime ? Math.min(250, time - previousTime) : 16.67;
      previousTime = time;
      const alpha = reduced.matches ? 1 : 1 - Math.pow(0.92, delta / 16.67);
      progress += (target - progress) * alpha;
      if (Math.abs(target - progress) < 0.0005) progress = target;
      if (target > 0.65 || reduced.matches || coarse.matches) pointerTarget = { x: 0, y: 0 };
      pointer.x += (pointerTarget.x - pointer.x) * alpha;
      pointer.y += (pointerTarget.y - pointer.y) * alpha;
      if (Math.abs(pointer.x - pointerTarget.x) < 0.001) pointer.x = pointerTarget.x;
      if (Math.abs(pointer.y - pointerTarget.y) < 0.001) pointer.y = pointerTarget.y;

      const mobile = width < 720;
      const compact = smooth(progress);
      const region = mobile
        ? { x: width * 0.05, y: height * 0.17, width: width * 0.90, height: height * 0.40 }
        : {
            x: width * (0.16 + 0.30 * compact),
            y: height * 0.24,
            width: width * (0.68 - 0.19 * compact),
            height: height * (0.58 - 0.04 * compact),
          };

      const posterScale = Math.min(region.width / 1536, region.height / 1024);
      const posterX = region.x + (region.width - 1536 * posterScale) / 2;
      const posterY = region.y + (region.height - 1024 * posterScale) / 2;
      poster.style.transform = `translate3d(${posterX}px, ${posterY}px, 0) scale(${posterScale})`;

      let anchors: ArtifactAnchors = {
        task: { x: posterX + 1536 * posterScale * 0.28, y: posterY + 1024 * posterScale * 0.54 },
        work: { x: posterX + 1536 * posterScale * 0.60, y: posterY + 1024 * posterScale * 0.56 },
        evidence: { x: posterX + 1536 * posterScale * 0.81, y: posterY + 1024 * posterScale * 0.29 },
      };
      if (renderer && !lost) {
        try {
          anchors = renderer.render({ progress, width, height, pixelRatio: devicePixelRatio || 1, region, pointer });
          stage.dataset.sceneMode = 'webgl';
        } catch {
          renderer.dispose();
          renderer = null;
          stage.dataset.sceneMode = 'poster';
        }
      }

      const opacity = reduced.matches ? Number(progress === 0) : 1 - smooth(progress / 0.6);
      for (const callout of callouts) {
        const point = anchors[callout.part];
        const below = callout.part === 'work';
        const offset = mobile ? (below ? -width * 0.05 : width * 0.04)
          : callout.part === 'task' ? -width * 0.14 : callout.part === 'evidence' ? width * 0.05 : width * 0.13;
        const center = Math.max(24 + callout.width / 2, Math.min(width - 24 - callout.width / 2, point.x + offset));
        const top = mobile
          ? below ? region.y + region.height + 24 : Math.max(104, region.y - 40)
          : below ? region.y + region.height - 40 : Math.max(120, point.y - height * 0.16);
        const start = { x: center, y: below ? top - 8 : top + callout.height + 8 };
        const dx = point.x - start.x;
        const dy = point.y - start.y;
        callout.root.style.opacity = String(opacity);
        callout.label.style.transform = `translate3d(${center - callout.width / 2}px, ${top}px, 0)`;
        callout.line.style.transform = `translate3d(${start.x}px, ${start.y}px, 0) rotate(${Math.atan2(dy, dx)}rad) scaleX(${Math.hypot(dx, dy)})`;
        callout.dot.style.transform = `translate3d(${point.x - 4}px, ${point.y - 4}px, 0)`;
      }

      const settled = progress === target && pointer.x === pointerTarget.x && pointer.y === pointerTarget.y;
      stage.dataset.sceneReady = String(loaded);
      stage.dataset.sceneSettled = String(settled);
      if (settled) previousTime = 0;
      else schedule();
    }

    function schedule() {
      if (!disposed && !document.hidden && !raf) {
        if (stage) stage.dataset.sceneSettled = 'false';
        raf = requestAnimationFrame(update);
      }
    }
    function resize() { needsMeasure = true; schedule(); }
    function move(event: PointerEvent) {
      if (target > 0.65 || reduced.matches || coarse.matches || event.pointerType === 'touch') return;
      pointerTarget = { x: Math.max(-1, Math.min(1, event.clientX / width * 2 - 1)), y: Math.max(-1, Math.min(1, event.clientY / height * 2 - 1)) };
      schedule();
    }
    function leave(event: PointerEvent) {
      if (event.relatedTarget) return;
      pointerTarget = { x: 0, y: 0 };
      schedule();
    }
    function visibility() {
      cancelAnimationFrame(raf);
      raf = 0;
      previousTime = 0;
      if (!document.hidden) resize();
    }
    function initialize() {
      if (!factory || !canvas || lost || disposed) return;
      renderer?.dispose();
      try { renderer = factory(canvas); } catch { renderer = null; }
      loaded = true;
      schedule();
    }
    function contextLost(event: Event) {
      event.preventDefault();
      lost = true;
      renderer?.dispose();
      renderer = null;
      if (stage) stage.dataset.sceneMode = 'poster';
      schedule();
    }
    function contextRestored() { lost = false; initialize(); }

    const observer = new ResizeObserver(resize);
    observer.observe(stage);
    observer.observe(story);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerout', leave);
    window.addEventListener('pageshow', resize);
    document.addEventListener('visibilitychange', visibility);
    reduced.addEventListener('change', resize);
    coarse.addEventListener('change', resize);
    canvas.addEventListener('webglcontextlost', contextLost);
    canvas.addEventListener('webglcontextrestored', contextRestored);
    void document.fonts.ready.then(() => { if (!disposed) resize(); });
    void import('./renderer').then(module => {
      if (!disposed) { factory = module.createDemoRenderer; initialize(); }
    }).catch(() => { loaded = true; schedule(); });
    schedule();

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerout', leave);
      window.removeEventListener('pageshow', resize);
      document.removeEventListener('visibilitychange', visibility);
      reduced.removeEventListener('change', resize);
      coarse.removeEventListener('change', resize);
      canvas.removeEventListener('webglcontextlost', contextLost);
      canvas.removeEventListener('webglcontextrestored', contextRestored);
      renderer?.dispose();
    };
  }, []);

  return (
    <figure className="vhd-stage" ref={stageRef} role="img" aria-label="Illustrative Vector task: a charcoal slab represents committed terms, a purple contribution fits its stepped boundary, evidence accompanies the work, and a brass clasp represents human authorization." data-scene-mode="poster" data-scene-ready="false" data-scene-settled="false">
      <div className="vhd-poster" aria-hidden="true"><Image src="/images/landing/artifact.png" alt="" fill priority sizes="(max-width: 719px) 90vw, 68vw" /></div>
      <canvas ref={canvasRef} aria-hidden="true" />
      {(Object.entries(labels) as [Part, string][]).map(([part, label]) => (
        <div className={`vhd-callout vhd-callout--${part}`} key={part} aria-hidden="true">
          <span className="vhd-callout-line" /><span className="vhd-callout-dot" /><span className="vhd-callout-label">{label}</span>
        </div>
      ))}
    </figure>
  );
}
