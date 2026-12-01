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
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = CONVERGENCE_PHASES[(idx + 1) % CONVERGENCE_PHASES.length];
      setActiveMode(next.id);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      const prev =
        CONVERGENCE_PHASES[(idx - 1 + CONVERGENCE_PHASES.length) % CONVERGENCE_PHASES.length];
      setActiveMode(prev.id);
    }
  };

  return (
    <section
      id="architecture"
      className="vec-section vec-section-observatory vec-surface-graphite"
      aria-labelledby="observatory-heading"
    >
      <div className="vec-canvas">
        <div className="vec-obs-header">
          <h2 id="observatory-heading" className="vec-h2 vec-h2-dark">
            Convergence <em>architecture.</em>
          </h2>
          <p className="vec-obs-lead">
            Independent exploration enters structured boundaries where deliverables become
            inspectable, reviewable and settled under explicit policy.
          </p>
        </div>

        {/* Expansive Full-Canvas Computational Stage */}
        <div
          className="vec-obs-stage"
          role="tabpanel"
          id={`observatory-panel-${activePhase.id}`}
          aria-labelledby={`observatory-tab-${activePhase.id}`}
        >
          <div className="vec-obs-viewport">
            <ConvergenceObservatoryCanvas mode={activePhase.id} />
          </div>

          <div className="vec-obs-readout">
            <div className="vec-obs-readout-primary">
              <span className="vec-obs-readout-index">{activePhase.index}</span>
              <span className="vec-obs-readout-math">{activePhase.mathematicalRole}</span>
            </div>
            <span className="vec-obs-readout-invariants">{activePhase.invariants}</span>
          </div>
        </div>

        {/* Restrained 4-Column Horizontal Editorial Index */}
        <div
          className="vec-obs-index"
          role="tablist"
          aria-label="Convergence architecture phases"
          aria-orientation="horizontal"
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
                className={`vec-obs-item ${selected ? 'is-active' : ''}`}
                onClick={() => setActiveMode(phase.id)}
                onKeyDown={(e) => handleKeyDown(e, idx)}
              >
                <div className="vec-obs-item-head">
                  <span className="vec-obs-item-num">{phase.index}</span>
                  <span className="vec-obs-item-title">{phase.title}</span>
                </div>
                <p className="vec-obs-item-summary">{phase.summary}</p>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
