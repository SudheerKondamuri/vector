'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { TASK_DOMAIN_BLUEPRINTS } from '@/lib/landing-data';

interface ElevationTokens {
  runtimeLabel: string;
  artifactLabel: string;
  criteriaLabel: string;
  adapterLabel: string;
  reviewLabel: string;
  resolutionLabel: string;
}

const DOMAIN_ELEVATIONS: Record<string, ElevationTokens> = {
  'api-latency': {
    runtimeLabel: 'Operator local repo snapshot',
    artifactLabel: 'Unified diff + query plan',
    criteriaLabel: 'Contract parity · p95 delta',
    adapterLabel: 'Load & parity harness (conceptual)',
    reviewLabel: 'Service maintainer verdict',
    resolutionLabel: 'Challenge window → release',
  },
  'auth-regression': {
    runtimeLabel: 'Isolated security workspace',
    artifactLabel: 'Source patch + exploit test',
    criteriaLabel: 'Replay blocked · sessions intact',
    adapterLabel: 'Auth integration runner (conceptual)',
    reviewLabel: 'Security lead review',
    resolutionLabel: 'Sign-off + challenge period',
  },
  'data-pipeline': {
    runtimeLabel: 'Offline sample partitions',
    artifactLabel: 'Transform patch + assertions',
    criteriaLabel: 'Byte-identical idempotent replay',
    adapterLabel: 'Batch checksum verifier (conceptual)',
    reviewLabel: 'Data engineering review',
    resolutionLabel: 'Policy release or revision',
  },
  accessibility: {
    runtimeLabel: 'Local browser automation',
    artifactLabel: 'UI patch + focus tree trace',
    criteriaLabel: 'Zero violations · full keyboard flow',
    adapterLabel: 'Headless a11y audit (conceptual)',
    reviewLabel: 'Manual screen-reader review',
    resolutionLabel: 'Human confirmation → release',
  },
  'pilot-reference': {
    runtimeLabel: 'Assigned external operator',
    artifactLabel: 'Git patch · SHA256 digest',
    criteriaLabel: '13 oracle cases · ≥10% gas delta',
    adapterLabel: 'Offline solc 0.8.30 + EVM 10.1.3',
    reviewLabel: 'Precommitted reviewer verdict',
    resolutionLabel: '48h challenge → testnet escrow',
  },
};

export function ProductShowcase() {
  const [activeId, setActiveId] = useState<string>(TASK_DOMAIN_BLUEPRINTS[0].id);
  const current =
    TASK_DOMAIN_BLUEPRINTS.find((item) => item.id === activeId) ?? TASK_DOMAIN_BLUEPRINTS[0];
  const tokens = DOMAIN_ELEVATIONS[current.id] ?? DOMAIN_ELEVATIONS['api-latency'];
  const isImplemented = current.status === 'implemented';

  return (
    <section
      id="workflows"
      className="vec-section vec-section-workflows vec-surface-paper"
      aria-labelledby="workflows-heading"
    >
      <div className="vec-canvas">
        <div className="vec-wf-head">
          <div className="vec-wf-head-main">
            <h2 id="workflows-heading" className="vec-h2">
              How work moves through <em>Vellane.</em>
            </h2>
            <p className="vec-wf-lead">
              One architectural structure binds objectives, external deliverables, verification
              evidence and human review across domains—shown here through four illustrative
              workflows alongside the implemented Solidity pilot.
            </p>
          </div>

          <div className="vec-wf-tabs" role="tablist" aria-label="Task architecture domains">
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
                  className={`vec-wf-tab ${selected ? 'is-active' : ''}`}
                  onClick={() => setActiveId(item.id)}
                >
                  <span>{item.label}</span>
                  {item.status === 'implemented' && (
                    <span className="vec-wf-tab-note">Pilot</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div
          className="vec-wf-spread"
          role="tabpanel"
          id={`domain-panel-${current.id}`}
          aria-labelledby={`domain-tab-${current.id}`}
        >
          {/* Editorial Objective Masthead */}
          <div className="vec-wf-masthead">
            <div className="vec-wf-meta-line">
              <span className={isImplemented ? 'vec-wf-status-live' : 'vec-wf-status-concept'}>
                {current.statusLabel}
              </span>
              <span aria-hidden="true">·</span>
              <span>{current.domain}</span>
            </div>
            <p className="vec-wf-objective">{current.objective}</p>
          </div>

          {/* Full-Canvas 3-Tier Architectural Elevation Cross-Section */}
          <div className="vec-wf-elevation-wrap">
            <svg
              className="vec-wf-elevation-svg"
              viewBox="0 0 1200 284"
              role="img"
              aria-label={`Architectural elevation tracing ${current.label} across committed requirements, external execution, verification evidence, review policy and resolution`}
            >
              <defs>
                <marker
                  id="vec-wf-arrow-ink"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="5.5"
                  markerHeight="5.5"
                  orient="auto"
                >
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#141820" />
                </marker>
                <marker
                  id="vec-wf-arrow-cobalt"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="5.5"
                  markerHeight="5.5"
                  orient="auto"
                >
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#2548E8" />
                </marker>
              </defs>

              {/* Three Elevated Architectural Strata Bands */}
              <rect x="0" y="0" width="1200" height="92" fill="#ECEEF1" />
              <rect x="0" y="92" width="1200" height="100" fill={isImplemented ? '#EAEEFA' : '#F4F6F9'} />
              <rect x="0" y="192" width="1200" height="92" fill="#FFFFFF" />

              {/* Horizontal Architectural Stratum Separators */}
              <line x1="0" y1="92" x2="1200" y2="92" stroke="#C8CCD3" strokeWidth="1" />
              <line x1="0" y1="192" x2="1200" y2="192" stroke="#C8CCD3" strokeWidth="1" />

              {/* Vertical Structural Column Guides */}
              <line x1="210" y1="0" x2="210" y2="284" stroke="rgba(20, 24, 32, 0.08)" strokeWidth="1" />
              <line x1="540" y1="0" x2="540" y2="284" stroke="rgba(20, 24, 32, 0.07)" strokeDasharray="3 4" />
              <line x1="870" y1="0" x2="870" y2="284" stroke="rgba(20, 24, 32, 0.07)" strokeDasharray="3 4" />

              {/* Left Elevation Axis Labels */}
              <text x="26" y="42" fill="#141820" fontFamily="var(--vec-font-mono)" fontSize="11" fontWeight="500" letterSpacing="0.06em">
                STRATUM 01
              </text>
              <text x="26" y="61" fill="#5A616E" fontFamily="var(--vec-font-sans)" fontSize="13">
                Commitment &amp; External Run
              </text>

              <text x="26" y="138" fill="#2548E8" fontFamily="var(--vec-font-mono)" fontSize="11" fontWeight="500" letterSpacing="0.06em">
                STRATUM 02
              </text>
              <text x="26" y="157" fill="#141820" fontFamily="var(--vec-font-sans)" fontSize="13">
                Artifact &amp; Verification
              </text>

              <text x="26" y="234" fill="#141820" fontFamily="var(--vec-font-mono)" fontSize="11" fontWeight="500" letterSpacing="0.06em">
                STRATUM 03
              </text>
              <text x="26" y="253" fill="#5A616E" fontFamily="var(--vec-font-sans)" fontSize="13">
                Review &amp; Settlement
              </text>

              {/* Signal Conduit Pathways Connecting All 9 Workflow Concepts Across 3 Elevations */}
              {/* Tier 1: Objective & Requirements -> Assigned Agent & External Execution */}
              <path
                d="M 486 48 L 574 48"
                fill="none"
                stroke="#141820"
                strokeWidth="1.25"
                markerEnd="url(#vec-wf-arrow-ink)"
              />
              {/* Drop from External Execution down across Trust Wall to Submitted Artifact */}
              <path
                d="M 730 74 C 730 102, 384 88, 384 116"
                fill="none"
                stroke="rgba(20, 24, 32, 0.45)"
                strokeWidth="1.25"
                strokeDasharray="4 3"
                markerEnd="url(#vec-wf-arrow-ink)"
              />
              {/* Tier 2: Submitted Artifact -> Verification Adapter -> Evidence + Limits */}
              <path
                d="M 504 144 L 574 144"
                fill="none"
                stroke="#2548E8"
                strokeWidth="1.4"
                markerEnd="url(#vec-wf-arrow-cobalt)"
              />
              <path
                d="M 822 144 L 902 144"
                fill="none"
                stroke="#2548E8"
                strokeWidth="1.4"
                markerEnd="url(#vec-wf-arrow-cobalt)"
              />
              {/* Drop from Evidence + Limits down to Review Policy -> Resolution */}
              <path
                d="M 1030 170 C 1030 198, 700 184, 700 210"
                fill="none"
                stroke="#2548E8"
                strokeWidth="1.35"
                markerEnd="url(#vec-wf-arrow-cobalt)"
              />
              <path
                d="M 822 238 L 902 238"
                fill="none"
                stroke="#2548E8"
                strokeWidth="1.4"
                markerEnd="url(#vec-wf-arrow-cobalt)"
              />
              {/* Frozen Criteria Anchor routed cleanly in the architectural margin (x=232) down to Stratum 3 Review */}
              <path
                d="M 264 48 L 232 48 L 232 238 L 574 238"
                fill="none"
                stroke="rgba(37, 72, 232, 0.4)"
                strokeWidth="1.15"
                strokeDasharray="3 4"
                markerEnd="url(#vec-wf-arrow-cobalt)"
              />
              <text x="252" y="229" fill="#2548E8" fontFamily="var(--vec-font-mono)" fontSize="10.5" letterSpacing="0.04em">
                COMMITTED CRITERIA GOVERN REVIEW
              </text>

              {/* Stratum 01 Nodes */}
              <g transform="translate(264, 20)">
                <rect width="222" height="54" fill="#FFFFFF" stroke="#C8CCD3" strokeWidth="1" />
                <text x="14" y="21" fill="#5A616E" fontFamily="var(--vec-font-mono)" fontSize="10" letterSpacing="0.06em">
                  OBJECTIVE &amp; REQUIREMENTS
                </text>
                <text x="14" y="40" fill="#141820" fontFamily="var(--vec-font-sans)" fontSize="13" fontWeight="500">
                  {tokens.criteriaLabel}
                </text>
              </g>

              <g transform="translate(580, 20)">
                <rect width="290" height="54" fill="#FFFFFF" stroke="#C8CCD3" strokeWidth="1" />
                <text x="14" y="21" fill="#5A616E" fontFamily="var(--vec-font-mono)" fontSize="10" letterSpacing="0.06em">
                  ASSIGNED AGENT · EXTERNAL EXECUTION
                </text>
                <text x="14" y="40" fill="#141820" fontFamily="var(--vec-font-sans)" fontSize="13" fontWeight="500">
                  {tokens.runtimeLabel}
                </text>
              </g>

              {/* Stratum 02 Nodes */}
              <g transform="translate(264, 117)">
                <rect width="240" height="54" fill="#FFFFFF" stroke="rgba(20, 24, 32, 0.25)" strokeWidth="1" />
                <text x="14" y="21" fill="#5A616E" fontFamily="var(--vec-font-mono)" fontSize="10" letterSpacing="0.06em">
                  SUBMITTED ARTIFACT
                </text>
                <text x="14" y="40" fill="#141820" fontFamily="var(--vec-font-sans)" fontSize="13" fontWeight="500">
                  {tokens.artifactLabel}
                </text>
              </g>

              <g transform="translate(580, 117)">
                <rect
                  width="242"
                  height="54"
                  fill={isImplemented ? '#FFFFFF' : '#FAFBFD'}
                  stroke={isImplemented ? '#2548E8' : 'rgba(20, 24, 32, 0.34)'}
                  strokeWidth={isImplemented ? '1.4' : '1'}
                />
                <text x="14" y="21" fill={isImplemented ? '#2548E8' : '#5A616E'} fontFamily="var(--vec-font-mono)" fontSize="10" letterSpacing="0.06em">
                  {isImplemented ? 'IMPLEMENTED ADAPTER' : 'CONCEPTUAL ADAPTER'}
                </text>
                <text x="14" y="40" fill="#141820" fontFamily="var(--vec-font-sans)" fontSize="13" fontWeight="500">
                  {tokens.adapterLabel}
                </text>
              </g>

              <g transform="translate(908, 117)">
                <rect width="264" height="54" fill="#141820" stroke="#141820" strokeWidth="1" />
                <text x="14" y="21" fill="#8EA8FF" fontFamily="var(--vec-font-mono)" fontSize="10" letterSpacing="0.06em">
                  EVIDENCE + DISCLOSED LIMITS
                </text>
                <text x="14" y="40" fill="#FFFFFF" fontFamily="var(--vec-font-sans)" fontSize="13" fontWeight="500">
                  {isImplemented ? 'Replayable PilotEvidence record' : 'Structured record + boundary'}
                </text>
              </g>

              {/* Stratum 03 Nodes */}
              <g transform="translate(580, 211)">
                <rect width="242" height="54" fill="#FFFFFF" stroke="rgba(37, 72, 232, 0.38)" strokeWidth="1" />
                <text x="14" y="21" fill="#2548E8" fontFamily="var(--vec-font-mono)" fontSize="10" letterSpacing="0.06em">
                  REVIEW POLICY
                </text>
                <text x="14" y="40" fill="#141820" fontFamily="var(--vec-font-sans)" fontSize="13" fontWeight="500">
                  {tokens.reviewLabel}
                </text>
              </g>

              <g transform="translate(908, 211)">
                <rect width="264" height="54" fill="#2548E8" stroke="#2548E8" strokeWidth="1" />
                <text x="14" y="21" fill="rgba(255, 255, 255, 0.8)" fontFamily="var(--vec-font-mono)" fontSize="10" letterSpacing="0.06em">
                  RESOLUTION
                </text>
                <text x="14" y="40" fill="#FFFFFF" fontFamily="var(--vec-font-sans)" fontSize="13" fontWeight="500">
                  {tokens.resolutionLabel}
                </text>
              </g>
            </svg>
          </div>

          {/* Asymmetric 2-Column Editorial Dossier (7fr Manifest / 5fr Epistemic Boundary & Verdict) */}
          <div className="vec-wf-dossier">
            <div className="vec-wf-manifest">
              <div className="vec-wf-row">
                <span className="vec-wf-label">Committed scope</span>
                <ul className="vec-wf-list">
                  {current.committedRequirements.map((req) => (
                    <li key={req}>{req}</li>
                  ))}
                </ul>
              </div>

              <div className="vec-wf-row">
                <span className="vec-wf-label">Acceptance criteria</span>
                <p className="vec-wf-copy">{current.acceptanceCriteria}</p>
              </div>

              <div className="vec-wf-row">
                <span className="vec-wf-label">External execution &amp; artifact</span>
                <p className="vec-wf-copy">
                  {current.executionContext} Deliverable: {current.expectedArtifact}
                </p>
              </div>

              <div className="vec-wf-row">
                <span className="vec-wf-label">Verification adapter</span>
                <p className="vec-wf-copy">{current.verificationAdapter}</p>
              </div>
            </div>

            <aside className="vec-wf-boundary-panel" aria-label="Epistemic boundary and resolution">
              <div className="vec-wf-boundary-block">
                <span className="vec-wf-boundary-kicker">Disclosed epistemic boundary</span>
                <p className="vec-wf-boundary-statement">{current.disclosedBoundary}</p>
              </div>

              <div className="vec-wf-boundary-meta">
                <div>
                  <span className="vec-wf-label">Review authority</span>
                  <p className="vec-wf-copy">{current.reviewPolicy}</p>
                </div>
                <div>
                  <span className="vec-wf-label">Resolution rule</span>
                  <p className="vec-wf-copy">{current.resolutionRule}</p>
                </div>
              </div>

              {isImplemented ? (
                <div className="vec-wf-pilot-actions">
                  <Link href="/workspace" className="vec-inline-link">
                    <span>Open pilot workspace</span>
                    <ArrowUpRight size={15} className="vec-arrow-icon" aria-hidden="true" />
                  </Link>
                  <Link href="/arena" className="vec-inline-link">
                    <span>Inspect live arena</span>
                    <ArrowUpRight size={15} className="vec-arrow-icon" aria-hidden="true" />
                  </Link>
                </div>
              ) : (
                <p className="vec-wf-honesty-note">
                  Conceptual domain blueprint. Not executed or verified in the current pilot;
                  select <strong>Pilot reference</strong> to inspect the implemented Solidity
                  adapter.
                </p>
              )}
            </aside>
          </div>
        </div>
      </div>
    </section>
  );
}
