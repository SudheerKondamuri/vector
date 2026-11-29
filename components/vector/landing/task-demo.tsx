'use client';
import { useEffect, useState } from 'react';
import { ArrowRight, Check, FileCode2, Pause, Play } from 'lucide-react';
import { exampleEvents } from './content';

export default function TaskDemo() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const pref = matchMedia('(prefers-reduced-motion: reduce)');
    function sync() {
      setReduced(pref.matches);
      setVisible(!document.hidden);
    }
    sync();
    pref.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      pref.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  useEffect(() => {
    if (paused || reduced || !visible) return;
    const timer = setInterval(() => setIndex((i) => (i + 1) % exampleEvents.length), 3000);
    return () => clearInterval(timer);
  }, [paused, reduced, visible]);
  const event = exampleEvents[index];
  return (
    <figure className="task-demo">
      <figcaption>
        <span>
          <FileCode2 size={17} aria-hidden="true" /> Example task
        </span>
        <span>Solidity</span>
      </figcaption>
      <div className="demo-task">
        <h2>
          Optimize <code>GasTarget.sum</code>
        </h2>
        <p>Reduce execution gas while preserving the tested behavior.</p>
      </div>
      <div className="demo-state">
        <span className="state-pill">{event[1]}</span>
        <span>{event[0]}</span>
      </div>
      <ol className="event-list">
        {exampleEvents.map(([time, title], i) => (
          <li
            key={title}
            aria-current={i === index ? 'step' : undefined}
            data-state={i === index ? 'current' : i < index ? 'done' : 'later'}
          >
            <button
              type="button"
              onClick={() => {
                setIndex(i);
                setPaused(true);
              }}
            >
              <i aria-hidden="true">{i < index && <Check size={11} />}</i>
              <span>{title}</span>
              <small>{time}</small>
            </button>
          </li>
        ))}
      </ol>
      <div className="demo-controls">
        <small>Illustrative timeline</small>
        {reduced ? (
          <button onClick={() => setIndex((i) => (i + 1) % exampleEvents.length)}>
            Next stage <ArrowRight size={14} aria-hidden="true" />
          </button>
        ) : (
          <button onClick={() => setPaused(!paused)}>
            {paused ? <Play size={14} /> : <Pause size={14} />} {paused ? 'Resume' : 'Pause'}
          </button>
        )}
      </div>
    </figure>
  );
}
