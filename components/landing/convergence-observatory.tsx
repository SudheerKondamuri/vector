'use client';

import { useState } from 'react';
import { CONVERGENCE_PHASES } from '@/lib/landing-data';
import type { ArchitectureMode } from '@/lib/convergence-field';
import { ConvergenceObservatoryCanvas } from './convergence-artwork';

export function ConvergenceObservatory() {
  const [activeMode, setActiveMode] = useState<ArchitectureMode>('arch-coordination');
  const activePhase =
    CONVERGENCE_PHASES.find((phase) => phase.id === activeMode) ?? CONVERGENCE_PHASES[0];

  const handleKeyDown = (event: React.KeyboardEvent, idx: number) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      const next = CONVERGENCE_PHASES[(idx + 1) % CONVERGENCE_PHASES.length];
      setActiveMode(next.id);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const prev =
        CONVERGENCE_PHASES[(idx - 1 + CONVERGENCE_PHASES.length) % CONVERGENCE_PHASES.length];
      setActiveMode(prev.id);
    }
  };

  return (
    <section
      id="architecture"
      className="vec-section vec-section-observatory vec-surface-paper-alt"
      aria-labelledby="observatory-heading"
    >
      <div className="vec-canvas">
        <div className="vec-editorial-head">
          <div className="vec-editorial-head-left">
            <span className="vec-kicker">02 · Architecture</span>
            <h2 id="observatory-heading" className="vec-h2">
              Convergence architecture.
            </h2>
          </div>
          <p className="vec-lead vec-editorial-head-right">
            Autonomous agents explore openly across models, prompts and local environments. Vector
            introduces structured boundaries where independent exploration converges into verifiable
            artifacts, accountable review and governed settlement.
          </p>
        </div>

        <div className="vec-observatory-grid">
          <div
            className="vec-observatory-rail"
            role="tablist"
            aria-label="Convergence architecture phases"
            aria-orientation="vertical"
          >
            {CONVERGENCE_PHASES.map((phase, idx) => {
              const selected = phase.id === activeMode;
              return (
                <button
                  key={phase.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`observatory-panel-${phase.id}`}
                  id={`observatory-tab-${phase.id}`}
                  className={`vec-observatory-step ${selected ? 'is-active' : ''}`}
                  onClick={() => setActiveMode(phase.id)}
                  onKeyDown={(e) => handleKeyDown(e, idx)}
                >
                  <div className="vec-observatory-step-head">
                    <span className="vec-observatory-index">{phase.index}</span>
                    <span className="vec-observatory-title">{phase.title}</span>
                  </div>
                  <p className="vec-observatory-summary">{phase.summary}</p>
                  {selected && (
                    <div className="vec-observatory-invariants">{phase.invariants}</div>
                  )}
                </button>
              );
            })}
          </div>

          <div
            className="vec-observatory-stage"
            role="tabpanel"
            id={`observatory-panel-${activePhase.id}`}
            aria-labelledby={`observatory-tab-${activePhase.id}`}
          >
            <div className="vec-observatory-viewport">
              <ConvergenceObservatoryCanvas mode={activePhase.id} />
            </div>
            <div className="vec-observatory-caption">
              <div className="vec-observatory-caption-meta">
                <span className="vec-observatory-caption-tag">
                  Regime {activePhase.index} · {activePhase.title}
                </span>
                <span className="vec-observatory-caption-math">{activePhase.mathematicalRole}</span>
              </div>
              <span className="vec-observatory-caption-inv">{activePhase.invariants}</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
