'use client';

import dynamic from 'next/dynamic';
import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SOCKET_OFFSET, SOCKET_OUTLINE, insetSocketOutline } from './hero-object-shape';
import type { HeroSceneController } from './hero-three-scene';

const flatOutline = (points: ReadonlyArray<readonly [number, number]>) =>
  points.map(([x, y], index) => `${index ? 'L' : 'M'}${600 + (x + SOCKET_OFFSET[0]) * 100} ${375 - (y + SOCKET_OFFSET[1]) * 100}`).join(' ') + 'Z';
const smooth = (value: number) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

function FlatHero({ pose }: { pose: number }) {
  const hasWork = pose !== 1;
  const hasEvidence = pose === 0 || pose >= 3;
  return (
    <figure className="landing-three-fallback" role="img" aria-label="Static illustration of the same task boundary, agent contribution, evidence and human review states.">
      <div className="landing-three-flat-sheet">
        <svg viewBox="0 0 1200 720" aria-hidden="true">
          <rect x="225" y="230" width="750" height="300" rx="4" fill="#30312f" />
          <path d={flatOutline(SOCKET_OUTLINE)} fill="#191b19" stroke="#777b74" strokeWidth="2" />
          {hasWork && <path d={flatOutline(insetSocketOutline(0.06))} transform={pose === 2 ? 'translate(-230 -80)' : undefined} fill="#795c8b" />}
          {hasEvidence && (
            <g transform={pose === 3 ? 'translate(-120 -180)' : undefined}>
              <rect x="807" y="370" width="215" height="135" fill="#f9f8f2" stroke="#c6c5bd" />
              {[393, 420, 447, 474].map(y => (
                <g key={y} fill="none" stroke="#454840" strokeWidth="2">
                  <circle cx="832" cy={y} r="6" />
                  <path d={`M829 ${y}l2 2 4-5M850 ${y}h140`} />
                </g>
              ))}
            </g>
          )}
          {pose >= 4 && <rect x="705" y="310" width="95" height="18" rx="3" fill="#987744" />}
        </svg>
        {pose === 0 && <>
          <span className="landing-three-flat-label landing-three-flat-label--task">Your task</span>
          <span className="landing-three-flat-label landing-three-flat-label--work">Agent&apos;s work</span>
          <span className="landing-three-flat-label landing-three-flat-label--evidence">Evidence attached</span>
        </>}
      </div>
    </figure>
  );
}

const HeroThreeScene = dynamic(() => import('./hero-three-scene'), { ssr: false, loading: () => null });

type SceneFrame = Parameters<HeroSceneController['update']>[0];

export default function HeroObject({ posterSrc }: { posterSrc?: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const noteRef = useRef<HTMLParagraphElement>(null);
  const sceneRef = useRef<HeroSceneController | null>(null);
  const frameRef = useRef<SceneFrame>({ progress: 0, compact: 0, reducedMotion: false });
  const wakeRef = useRef<() => void>(() => {});
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fallbackPose, setFallbackPose] = useState(0);

  const fail = useCallback(() => { setFailed(true); setReady(false); }, []);
  const onReady = useCallback((controller: HeroSceneController) => {
    sceneRef.current = controller;
    controller.update(frameRef.current);
    setReady(true);
    wakeRef.current();
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    const story = host?.closest<HTMLElement>('.landing-story');
    if (!host || !story) return;
    const sections = Array.from(story.querySelectorAll<HTMLElement>('[data-scene-step]'));
    const captions = sections.flatMap((section, index) => {
      const copy = section.querySelector<HTMLElement>('.landing-chapter-copy');
      return copy ? [{ index, copy, links: Array.from(copy.querySelectorAll<HTMLAnchorElement>('a')) }] : [];
    });
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let tops: number[] = [];
    let width = 0;
    let raf = 0;
    let previousTime = 0;
    let progress = 0;
    let initialized = false;
    let measurePending = true;
    let disposed = false;
    let lastPose = -1;

    function measure() {
      width = host!.clientWidth;
      tops = sections.map(section => section.getBoundingClientRect().top + window.scrollY);
      measurePending = false;
    }
    function targetAt(y: number) {
      if (y <= tops[0]) return 0;
      for (let index = 1; index < tops.length; index += 1) {
        if (y <= tops[index]) return index - 1 + (y - tops[index - 1]) / Math.max(1, tops[index] - tops[index - 1]);
      }
      return 5;
    }
    function update(time: number) {
      raf = 0;
      if (disposed || document.hidden) return;
      if (measurePending) measure();
      const scroll = window.scrollY;
      const rawTarget = targetAt(scroll);
      const target = reduced.matches ? Math.round(rawTarget) : rawTarget;
      if (!initialized) { progress = target; initialized = true; }
      const elapsed = previousTime ? Math.min(100, time - previousTime) : 16.67;
      previousTime = time;
      const alpha = reduced.matches ? 1 : 1 - Math.pow(0.92, elapsed / 16.67);
      progress += (target - progress) * alpha;
      if (Math.abs(target - progress) < 0.0005) progress = target;
      frameRef.current = { progress, compact: smooth(progress), reducedMotion: reduced.matches };
      sceneRef.current?.update(frameRef.current);
      const pinnedScroll = Math.min(scroll, tops[tops.length - 1]);
      const mobile = width < 720;
      for (const { index, copy, links } of captions) {
        const distance = progress - index;
        const opacity = 1 - smooth((Math.abs(distance) - 0.12) / 0.34);
        const lift = reduced.matches ? 0 : Math.max(-1, Math.min(1, distance)) * -12;
        copy.style.transform = `translate3d(0, ${pinnedScroll - tops[index] + lift}px, 0)${mobile ? '' : ' translateY(-50%)'}`;
        copy.style.opacity = String(opacity);
        for (const link of links) {
          link.tabIndex = opacity > 0.5 ? 0 : -1;
          link.style.pointerEvents = opacity > 0.5 ? 'auto' : 'none';
        }
      }
      if (noteRef.current) noteRef.current.style.opacity = String(smooth((progress - 0.55) / 0.4));
      const pose = Math.round(progress);
      if (pose !== lastPose) { lastPose = pose; setFallbackPose(pose); }
      const settled = progress === target;
      host!.dataset.sceneSettled = String(settled);
      host!.dataset.scenePose = String(pose);
      if (!settled) schedule();
      else previousTime = 0;
    }
    function schedule() {
      if (!disposed && !document.hidden && !raf) {
        host!.dataset.sceneSettled = 'false';
        raf = requestAnimationFrame(update);
      }
    }
    function resize() { measurePending = true; schedule(); }
    function visibility() {
      cancelAnimationFrame(raf);
      raf = 0;
      previousTime = 0;
      if (!document.hidden) resize();
    }
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    observer.observe(story);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', resize);
    window.addEventListener('pageshow', resize);
    document.addEventListener('visibilitychange', visibility);
    reduced.addEventListener('change', resize);
    void document.fonts.ready.then(() => { if (!disposed) resize(); });
    wakeRef.current = schedule;
    schedule();
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pageshow', resize);
      document.removeEventListener('visibilitychange', visibility);
      reduced.removeEventListener('change', resize);
      wakeRef.current = () => {};
      sceneRef.current = null;
    };
  }, []);

  return (
    <div ref={hostRef} className="landing-three-hero" data-hero-fallback={!ready || failed} data-scene-settled="false" data-scene-pose="0">
      <div className="landing-static-frame" aria-hidden={ready && !failed}>
        {posterSrc && fallbackPose === 0
          ? <Image src={posterSrc} alt="Illustrative task fixture with a purple agent contribution and an attached evidence sheet." fill sizes="100vw" style={{ objectFit: 'contain' }} priority />
          : <FlatHero pose={fallbackPose} />}
      </div>
      {!failed && <div className="landing-three-live" aria-hidden={!ready}><HeroThreeScene onFailure={fail} onReady={onReady} /></div>}
      <p className="landing-illustration-note" ref={noteRef}>Illustrative task</p>
    </div>
  );
}
