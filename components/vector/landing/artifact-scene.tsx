'use client';

import Image from 'next/image';
import { useEffect, useRef } from 'react';
import type { ArtifactRenderer } from './artifact-renderer';

type Anchor = { top: number; progress: number };
type Color = readonly [number, number, number];

const storyColors: Record<string, readonly [Color, Color]> = {
  '--story-bg': [[237, 236, 231], [34, 34, 33]],
  '--story-ink': [[30, 31, 29], [244, 243, 236]],
  '--story-muted': [[99, 99, 94], [190, 189, 182]],
  '--story-line': [[192, 191, 184], [91, 91, 86]],
  '--story-accent': [[101, 80, 118], [211, 189, 226]],
};

function smooth(value: number) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

function mixColor(from: Color, to: Color, amount: number): Color {
  return [
    Math.round(from[0] + (to[0] - from[0]) * amount),
    Math.round(from[1] + (to[1] - from[1]) * amount),
    Math.round(from[2] + (to[2] - from[2]) * amount),
  ];
}

function luminance(color: Color) {
  const [red, green, blue] = color.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function readableColor(preferred: Color, background: Color): Color {
  const surface = luminance(background);
  const edge: Color = surface > 0.179 ? [0, 0, 0] : [255, 255, 255];
  for (let step = 0; step <= 16; step += 1) {
    const candidate = mixColor(preferred, edge, step / 16);
    const ink = luminance(candidate);
    if ((Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05) >= 4.5) return candidate;
  }
  return edge;
}

function progressAt(scrollTop: number, anchors: Anchor[]) {
  if (!anchors.length || scrollTop <= anchors[0].top) return 0;
  for (let index = 1; index < anchors.length; index += 1) {
    const next = anchors[index];
    if (scrollTop > next.top) continue;
    const previous = anchors[index - 1];
    const fraction = (scrollTop - previous.top) / Math.max(1, next.top - previous.top);
    return previous.progress + (next.progress - previous.progress) * fraction;
  }
  return anchors[anchors.length - 1].progress;
}

/** One persistent scene, updated only in response to scrolling or a layout change. */
export default function ArtifactScene() {
  const stageRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    const story = stage?.closest<HTMLElement>('.landing-story');
    if (!stage || !canvas || !story) return;

    const sections = Array.from(story.querySelectorAll<HTMLElement>('[data-art-frame]'));
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let renderer: ArtifactRenderer | null = null;
    let createRenderer: ((target: HTMLCanvasElement) => ArtifactRenderer | null) | null = null;
    let anchors: Anchor[] = [];
    let width = 0;
    let height = 0;
    let frameRequest = 0;
    let measurePending = true;
    let disposed = false;
    let contextLost = false;
    let visible = true;
    let lastDark = -1;
    let lastFrame = '';
    let lastPose = -1;

    function measure() {
      if (!stage) return;
      width = stage.clientWidth;
      height = stage.clientHeight;
      anchors = sections.map((section, index) => ({
        // The opening composition is already complete above the first scroll.
        top: index === 0 ? 0 : section.getBoundingClientRect().top + window.scrollY,
        progress: Number(section.dataset.artFrame) || 0,
      }));
      measurePending = false;
    }

    function update() {
      frameRequest = 0;
      if (disposed || document.hidden || !visible || !story || !stage) return;
      if (measurePending) measure();

      const continuousProgress = progressAt(window.scrollY, anchors);
      // Reduced motion uses discrete, fully formed poses with no interpolation.
      const progress = reducedMotion.matches ? Math.round(continuousProgress) : continuousProgress;
      const dark = smooth((progress - 2.35) / 0.5) * (1 - smooth((progress - 3.2) / 0.6));
      const pose = Math.round(progress);
      if (pose !== lastPose) {
        stage.dataset.artPose = String(pose);
        lastPose = pose;
      }

      if (dark !== lastDark) {
        const [lightSurface, dimSurfaceColor] = storyColors['--story-bg'];
        const background = mixColor(lightSurface, dimSurfaceColor, dark);
        const dimSurface = luminance(background) <= 0.179;
        for (const [property, [light, dim]] of Object.entries(storyColors)) {
          // Foreground and background never dissolve through the same gray.
          const isText = property === '--story-ink' || property === '--story-muted' || property === '--story-accent';
          const color = isText
            ? readableColor(dimSurface ? dim : light, background)
            : mixColor(light, dim, dark);
          story.style.setProperty(property, `rgb(${color.join(', ')})`);
        }
        lastDark = dark;
      }

      const pixelRatio = window.devicePixelRatio || 1;
      const frameKey = `${progress}:${width}:${height}:${pixelRatio}`;
      if (!renderer || contextLost || frameKey === lastFrame || width <= 0 || height <= 0) return;
      try {
        renderer.render({ progress, width, height, pixelRatio });
        stage.classList.add('is-ready');
        lastFrame = frameKey;
      } catch {
        // The authored poster stays available if GPU rendering fails.
        renderer.dispose();
        renderer = null;
        stage.classList.remove('is-ready');
      }
    }

    function schedule() {
      if (!disposed && !document.hidden && visible && !frameRequest) {
        frameRequest = window.requestAnimationFrame(update);
      }
    }

    function remeasure() {
      measurePending = true;
      schedule();
    }

    function initializeRenderer() {
      if (disposed || contextLost || !createRenderer || !canvas) return;
      renderer?.dispose();
      try {
        renderer = createRenderer(canvas);
      } catch {
        renderer = null;
      }
      lastFrame = '';
      schedule();
    }

    function loseContext(event: Event) {
      event.preventDefault();
      contextLost = true;
      stage?.classList.remove('is-ready');
      renderer?.dispose();
      renderer = null;
      lastFrame = '';
    }

    function restoreContext() {
      contextLost = false;
      initializeRenderer();
    }

    function visibilityChanged() {
      if (document.hidden) {
        window.cancelAnimationFrame(frameRequest);
        frameRequest = 0;
      } else {
        lastFrame = '';
        remeasure();
      }
    }

    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(remeasure);
    resizeObserver?.observe(stage);
    resizeObserver?.observe(story);
    const intersectionObserver = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) {
        lastFrame = '';
        remeasure();
      } else {
        window.cancelAnimationFrame(frameRequest);
        frameRequest = 0;
      }
    });
    intersectionObserver?.observe(story);

    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', remeasure);
    window.addEventListener('pageshow', remeasure);
    document.addEventListener('visibilitychange', visibilityChanged);
    reducedMotion.addEventListener('change', schedule);
    canvas.addEventListener('webglcontextlost', loseContext);
    canvas.addEventListener('webglcontextrestored', restoreContext);
    void document.fonts.ready.then(() => { if (!disposed) remeasure(); });
    schedule();

    // Keep geometry and shader compilation out of the initial HTML/render path.
    void import('./artifact-renderer').then(module => {
      if (disposed) return;
      createRenderer = module.createArtifactRenderer;
      initializeRenderer();
    }).catch(() => {
      // A blocked or failed module request leaves the static artwork visible.
    });

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frameRequest);
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', remeasure);
      window.removeEventListener('pageshow', remeasure);
      document.removeEventListener('visibilitychange', visibilityChanged);
      reducedMotion.removeEventListener('change', schedule);
      canvas.removeEventListener('webglcontextlost', loseContext);
      canvas.removeEventListener('webglcontextrestored', restoreContext);
      renderer?.dispose();
      stage.classList.remove('is-ready');
      delete stage.dataset.artPose;
      Object.keys(storyColors).forEach(property => story.style.removeProperty(property));
    };
  }, []);

  return (
    <figure className="landing-art-stage" ref={stageRef} aria-hidden="true">
      <div className="landing-art-fallback">
        <Image src="/images/landing/artifact.png" alt="" fill priority sizes="(max-width: 719px) 165vw, 109vw" />
      </div>
      <canvas ref={canvasRef} />
    </figure>
  );
}
