'use client';

import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { EVIDENCE_ANATOMY_NODES, PILOT_REFERENCE_FACT } from '@/lib/landing-data';

export function VerificationEvidence() {
  const [selectedId, setSelectedId] = useState<string>(EVIDENCE_ANATOMY_NODES[0].id);
  const [pilotOpen, setPilotOpen] = useState(false);

  const selected =
    EVIDENCE_ANATOMY_NODES.find((node) => node.id === selectedId) ?? EVIDENCE_ANATOMY_NODES[0];

  const handleKeyDown = (event: React.KeyboardEvent, idx: number) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedId(EVIDENCE_ANATOMY_NODES[(idx + 1) % EVIDENCE_ANATOMY_NODES.length].id);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedId(
        EVIDENCE_ANATOMY_NODES[
          (idx - 1 + EVIDENCE_ANATOMY_NODES.length) % EVIDENCE_ANATOMY_NODES.length
        ].id,
      );
    }
  };

  return (
    <section
      id="evidence"
      className="vec-section vec-section-evidence vec-surface-graphite"
      aria-labelledby="evidence-heading"
    >
      <div className="vec-canvas">
        <div className="vec-editorial-head vec-editorial-head-dark">
          <div className="vec-editorial-head-left">
            <span className="vec-kicker vec-kicker-dark">04 · Evidence Architecture</span>
            <h2 id="evidence-heading" className="vec-h2 vec-h2-dark">
              Evidence, not assumptions.
            </h2>
          </div>
          <p className="vec-lead vec-lead-dark vec-editorial-head-right">
            Autonomous agents can write convincing summaries of broken work. Vector binds every
            review verdict to a six-part provenance chain—linking the committed objective, exact
            artifact digest, executed checks, replay path and explicitly disclosed limitations.
          </p>
        </div>

        {/* Full-Canvas 6-Node Visual Evidence Lineage */}
        <div
          className="vec-lineage-spine"
          role="tablist"
          aria-label="Evidence provenance lineage"
        >
          {EVIDENCE_ANATOMY_NODES.map((node, idx) => {
            const isSelected = node.id === selectedId;
            return (
              <button
                key={node.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-controls={`evidence-panel-${node.id}`}
                id={`evidence-tab-${node.id}`}
                className={`vec-lineage-node ${isSelected ? 'is-active' : ''}`}
                onClick={() => setSelectedId(node.id)}
                onKeyDown={(e) => handleKeyDown(e, idx)}
              >
                <div className="vec-lineage-node-top">
                  <span className="vec-lineage-step">{node.step}</span>
                  <span className="vec-lineage-connector" aria-hidden="true" />
                </div>
                <span className="vec-lineage-title">{node.title}</span>
                <span className="vec-lineage-role">{node.role}</span>
              </button>
            );
          })}
        </div>

        {/* Full-Canvas Provenance Inspector */}
        <div
          className="vec-evidence-inspector"
          role="tabpanel"
          id={`evidence-panel-${selected.id}`}
          aria-labelledby={`evidence-tab-${selected.id}`}
        >
          <div className="vec-evidence-main">
            <div className="vec-evidence-step-meta">
              <span className="vec-evidence-index">Link {selected.step} of 06</span>
              <span className="vec-evidence-role-pill">{selected.role}</span>
            </div>
            <h3 className="vec-evidence-title">{selected.title}</h3>
            <p className="vec-evidence-summary">{selected.summary}</p>
          </div>

          <div className="vec-evidence-details">
            <div className="vec-evidence-detail-row">
              <span className="vec-evidence-detail-label">Lineage binding</span>
              <p className="vec-evidence-detail-copy">{selected.bindsTo}</p>
            </div>
            <div className="vec-evidence-detail-row">
              <span className="vec-evidence-detail-label">Failure mode prevented</span>
              <p className="vec-evidence-detail-copy">{selected.prevents}</p>
            </div>
            <div className="vec-evidence-detail-row">
              <span className="vec-evidence-detail-label">Structured record fields</span>
              <div className="vec-evidence-fields">
                {selected.recordFields.map((field) => (
                  <code key={field} className="vec-field-token">
                    {field}
                  </code>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Discoverable Pilot Reference Technical Disclosure (Collapsed by default) */}
        <div className="vec-pilot-disclosure">
          <button
            type="button"
            className="vec-pilot-disclosure-trigger"
            aria-expanded={pilotOpen}
            aria-controls="pilot-reference-disclosure"
            onClick={() => setPilotOpen((prev) => !prev)}
          >
            <div className="vec-pilot-disclosure-left">
              <span className="vec-pilot-disclosure-kicker">Implemented pilot reference</span>
              <span className="vec-pilot-disclosure-title">
                Inspect offline Solidity reference verifier measurements &amp; disclosed limitations
              </span>
            </div>
            <span className="vec-pilot-disclosure-action">
              <span>{pilotOpen ? 'Hide details' : 'Inspect'}</span>
              {pilotOpen ? (
                <ChevronUp size={16} aria-hidden="true" />
              ) : (
                <ChevronDown size={16} aria-hidden="true" />
              )}
            </span>
          </button>

          {pilotOpen && (
            <div id="pilot-reference-disclosure" className="vec-pilot-disclosure-body">
              <div className="vec-pilot-facts-grid">
                <div className="vec-pilot-fact">
                  <span className="vec-pilot-fact-label">Reference fixture</span>
                  <code className="vec-pilot-fact-val">fixtures/reference/src/GasTarget.sol</code>
                </div>
                <div className="vec-pilot-fact">
                  <span className="vec-pilot-fact-label">Aggregate gas delta (13 oracle calls)</span>
                  <span className="vec-pilot-fact-val">
                    {PILOT_REFERENCE_FACT.baselineGas.toLocaleString()} →{' '}
                    {PILOT_REFERENCE_FACT.candidateGas.toLocaleString()} gas (
                    {PILOT_REFERENCE_FACT.improvementPct.toFixed(2)}% reduction)
                  </span>
                </div>
                <div className="vec-pilot-fact">
                  <span className="vec-pilot-fact-label">Deployment cost</span>
                  <span className="vec-pilot-fact-val">
                    {PILOT_REFERENCE_FACT.deploymentBaseline.toLocaleString()} →{' '}
                    {PILOT_REFERENCE_FACT.deploymentCandidate.toLocaleString()} gas
                  </span>
                </div>
                <div className="vec-pilot-fact">
                  <span className="vec-pilot-fact-label">Pinned offline toolchain</span>
                  <span className="vec-pilot-fact-val">{PILOT_REFERENCE_FACT.toolchain}</span>
                </div>
              </div>

              <div className="vec-pilot-limits">
                <span className="vec-pilot-fact-label">Explicitly disclosed pilot boundaries</span>
                <ul className="vec-pilot-limits-list">
                  {PILOT_REFERENCE_FACT.limitations.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
