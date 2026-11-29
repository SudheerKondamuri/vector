'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { TASK_DOMAIN_BLUEPRINTS } from '@/lib/landing-data';

export function ProductShowcase() {
  const [activeId, setActiveId] = useState<string>(TASK_DOMAIN_BLUEPRINTS[0].id);
  const current =
    TASK_DOMAIN_BLUEPRINTS.find((item) => item.id === activeId) ?? TASK_DOMAIN_BLUEPRINTS[0];

  return (
    <section
      id="workflows"
      className="vec-section vec-section-workflows vec-surface-paper"
      aria-labelledby="workflows-heading"
    >
      <div className="vec-canvas">
        <div className="vec-editorial-head">
          <div className="vec-editorial-head-left">
            <span className="vec-kicker">03 · Generalized Task Architecture</span>
            <h2 id="workflows-heading" className="vec-h2">
              One structure across domains.
            </h2>
          </div>
          <p className="vec-lead vec-editorial-head-right">
            Vector does not assume a single language, framework or agent runtime. Each task binds an
            explicit objective, an external artifact, a domain verification adapter and human review
            authority—illustrated across four conceptual domains alongside the currently implemented
            Solidity reference pilot.
          </p>
        </div>

        <div className="vec-domain-tabs" role="tablist" aria-label="Task architecture domains">
          {TASK_DOMAIN_BLUEPRINTS.map((item) => {
            const selected = item.id === activeId;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`domain-panel-${item.id}`}
                id={`domain-tab-${item.id}`}
                className={`vec-domain-tab ${selected ? 'is-active' : ''}`}
                onClick={() => setActiveId(item.id)}
              >
                <span
                  className={`vec-domain-dot ${
                    item.status === 'implemented' ? 'is-implemented' : 'is-illustrative'
                  }`}
                  aria-hidden="true"
                />
                <span className="vec-domain-tab-label">{item.label}</span>
              </button>
            );
          })}
        </div>

        <div
          className="vec-blueprint-frame"
          role="tabpanel"
          id={`domain-panel-${current.id}`}
          aria-labelledby={`domain-tab-${current.id}`}
        >
          <div className="vec-blueprint-header">
            <div className="vec-blueprint-meta">
              <span
                className={`vec-status-tag ${
                  current.status === 'implemented' ? 'is-implemented' : 'is-illustrative'
                }`}
              >
                {current.statusLabel}
              </span>
              <span className="vec-blueprint-domain">{current.domain}</span>
            </div>
            <p className="vec-blueprint-objective">{current.objective}</p>
          </div>

          {/* Connected 3-Plane Architectural Schematic */}
          <div className="vec-blueprint-flow-bar" aria-hidden="true">
            <div className="vec-flow-node">
              <span className="vec-flow-dot" />
              <span>01 · Scope &amp; Criteria</span>
            </div>
            <div className="vec-flow-line" />
            <div className="vec-flow-node">
              <span className="vec-flow-dot" />
              <span>02 · External Execution &amp; Artifact</span>
            </div>
            <div className="vec-flow-line" />
            <div className="vec-flow-node">
              <span className="vec-flow-dot is-cobalt" />
              <span>03 · Verification &amp; Policy Resolution</span>
            </div>
          </div>

          <div className="vec-blueprint-planes">
            <div className="vec-blueprint-plane">
              <div className="vec-plane-eyebrow">Plane 01 · Objective &amp; Committed Scope</div>
              <div className="vec-plane-block">
                <span className="vec-plane-label">Committed requirements</span>
                <ul className="vec-plane-list">
                  {current.committedRequirements.map((req) => (
                    <li key={req}>{req}</li>
                  ))}
                </ul>
              </div>
              <div className="vec-plane-block">
                <span className="vec-plane-label">Acceptance criteria</span>
                <p className="vec-plane-copy">{current.acceptanceCriteria}</p>
              </div>
            </div>

            <div className="vec-blueprint-plane">
              <div className="vec-plane-eyebrow">Plane 02 · External Execution &amp; Artifact</div>
              <div className="vec-plane-block">
                <span className="vec-plane-label">Agent environment</span>
                <p className="vec-plane-copy">{current.executionContext}</p>
              </div>
              <div className="vec-plane-block">
                <span className="vec-plane-label">Submitted artifact</span>
                <p className="vec-plane-copy">{current.expectedArtifact}</p>
              </div>
              <div className="vec-plane-block">
                <span className="vec-plane-label">Verification adapter</span>
                <p className="vec-plane-copy">{current.verificationAdapter}</p>
              </div>
            </div>

            <div className="vec-blueprint-plane">
              <div className="vec-plane-eyebrow">Plane 03 · Review &amp; Policy Resolution</div>
              <div className="vec-plane-block vec-plane-boundary">
                <span className="vec-plane-label">Disclosed epistemic boundary</span>
                <p className="vec-plane-copy">{current.disclosedBoundary}</p>
              </div>
              <div className="vec-plane-block">
                <span className="vec-plane-label">Review authority</span>
                <p className="vec-plane-copy">{current.reviewPolicy}</p>
              </div>
              <div className="vec-plane-block">
                <span className="vec-plane-label">Resolution rule</span>
                <p className="vec-plane-copy">{current.resolutionRule}</p>
              </div>
            </div>
          </div>

          {current.status === 'implemented' && (
            <div className="vec-blueprint-pilot-bar">
              <p className="vec-blueprint-pilot-note">
                This controlled Solidity fixture is the currently implemented reference adapter in
                Vector&apos;s invite-only pilot, including offline CLI replay and testnet escrow.
              </p>
              <div className="vec-blueprint-pilot-links">
                <Link href="/workspace" className="vec-inline-link">
                  <span>Open pilot workspace</span>
                  <ArrowUpRight size={15} aria-hidden="true" />
                </Link>
                <Link href="/arena" className="vec-inline-link">
                  <span>Explore live arena</span>
                  <ArrowUpRight size={15} aria-hidden="true" />
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
