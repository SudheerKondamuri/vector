'use client';

import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { EVIDENCE_ANATOMY_NODES, PILOT_REFERENCE_FACT } from '@/lib/landing-data';

interface AnatomyPosition {
  id: string;
  x: number;
  y: number;
  align: 'start' | 'middle' | 'end';
  labelX: number;
  labelY: number;
  subY: number;
}

// 2D branching forensic anatomy across viewBox 1200x392:
// Objective (01) -> Artifact (02) -> Executed Checks (03)
//   splits symmetrically into Reproducibility (04, upper) & Disclosed Limitations (05, lower)
//   both converging into Review Decision (06) with top-ceiling replay & governance traces.
const ANATOMY_POS: AnatomyPosition[] = [
  { id: 'objective', x: 108, y: 216, align: 'start', labelX: 84, labelY: 262, subY: 281 },
  { id: 'artifact', x: 358, y: 216, align: 'middle', labelX: 358, labelY: 262, subY: 281 },
  { id: 'checks', x: 590, y: 216, align: 'middle', labelX: 590, labelY: 262, subY: 281 },
  { id: 'replay', x: 848, y: 146, align: 'middle', labelX: 848, labelY: 104, subY: 121 },
  { id: 'limitations', x: 848, y: 292, align: 'middle', labelX: 848, labelY: 334, subY: 352 },
  { id: 'verdict', x: 1094, y: 216, align: 'end', labelX: 1118, labelY: 262, subY: 281 },
];

interface AnatomyEdge {
  from: number;
  to: number;
  path: string;
  relation: string;
  dashed?: boolean;
}

const ANATOMY_EDGES: AnatomyEdge[] = [
  {
    from: 0,
    to: 1,
    path: 'M 108 216 L 358 216',
    relation: 'Frozen scope constrains submitted deliverable',
  },
  {
    from: 1,
    to: 2,
    path: 'M 358 216 L 590 216',
    relation: 'SHA256 digest binds verification execution',
  },
  {
    from: 2,
    to: 3,
    path: 'M 590 216 C 682 216, 722 146, 848 146',
    relation: 'Pinned toolchain & deterministic replay command',
  },
  {
    from: 2,
    to: 4,
    path: 'M 590 216 C 682 216, 722 292, 848 292',
    relation: 'Uncovered risk surface declared explicitly',
  },
  {
    from: 3,
    to: 5,
    path: 'M 848 146 C 964 146, 1002 216, 1094 216',
    relation: 'Recorded outcomes & replay path inform review',
  },
  {
    from: 4,
    to: 5,
    path: 'M 848 292 C 964 292, 1002 216, 1094 216',
    relation: 'Disclosed limitations bound human judgment',
  },
  {
    from: 0,
    to: 5,
    path: 'M 108 196 L 108 38 Q 108 28 118 28 L 1084 28 Q 1094 28 1094 38 L 1094 196',
    relation: 'Committed acceptance criteria govern final verdict',
    dashed: true,
  },
  {
    from: 1,
    to: 3,
    path: 'M 358 196 L 358 64 Q 358 54 368 54 L 838 54 Q 848 54 848 64 L 848 76',
    relation: 'Independent offline replay against exact artifact digest',
    dashed: true,
  },
];

export function VerificationEvidence() {
  const [selectedId, setSelectedId] = useState<string>(EVIDENCE_ANATOMY_NODES[0].id);
  const [pilotOpen, setPilotOpen] = useState(false);

  const selectedIndex = Math.max(
    0,
    EVIDENCE_ANATOMY_NODES.findIndex((node) => node.id === selectedId),
  );
  const selected = EVIDENCE_ANATOMY_NODES[selectedIndex] ?? EVIDENCE_ANATOMY_NODES[0];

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

  const activeRelation =
    ANATOMY_EDGES.find((e) => e.from === selectedIndex || e.to === selectedIndex)?.relation ??
    ANATOMY_EDGES[0].relation;

  return (
    <section
      id="evidence"
      className="vec-section vec-section-evidence vec-surface-graphite"
      aria-labelledby="evidence-heading"
    >
      <div className="vec-canvas">
        <div className="vec-ev-head">
          <h2 id="evidence-heading" className="vec-h2 vec-h2-dark">
            Evidence, not <em>assumptions.</em>
          </h2>
          <p className="vec-ev-lead">
            Automated checks do not prove universal correctness. Vellane structures every
            verification record so recorded outcomes, offline reproducibility and disclosed
            limitations arrive together before a reviewer decides.
          </p>
        </div>

        {/* Original 2D Scientific Evidence Anatomy Visualization */}
        <div className="vec-ev-anatomy-stage">
          <div className="vec-ev-anatomy-bar">
            <span className="vec-ev-anatomy-readout">
              {selected.step} · {selected.title}
            </span>
            <span className="vec-ev-anatomy-relation">{activeRelation}</span>
          </div>

          <svg
            className="vec-ev-anatomy-svg"
            viewBox="0 0 1200 392"
            role="img"
            aria-label="Evidence anatomy diagram connecting committed objective, submitted artifact, executed checks, dual branches for reproducibility and disclosed limitations, and human review decision"
          >
            {/* Subtle scientific calibration grid */}
            {[232, 474, 718, 976].map((x) => (
              <line
                key={x}
                x1={x}
                y1="0"
                x2={x}
                y2="392"
                stroke="rgba(236, 238, 241, 0.045)"
                strokeWidth="1"
              />
            ))}
            <line x1="0" y1="216" x2="1200" y2="216" stroke="rgba(236, 238, 241, 0.04)" strokeWidth="1" />

            {/* Top governance & offline replay rail captions (strictly clear of all nodes) */}
            <text
              x="600"
              y="20"
              textAnchor="middle"
              fill="rgba(160, 178, 220, 0.72)"
              fontFamily="var(--vec-font-mono)"
              fontSize="10"
              letterSpacing="0.08em"
            >
              COMMITTED ACCEPTANCE CRITERIA GOVERN FINAL VERDICT
            </text>
            <text
              x="600"
              y="47"
              textAnchor="middle"
              fill="rgba(160, 168, 182, 0.62)"
              fontFamily="var(--vec-font-mono)"
              fontSize="9.5"
              letterSpacing="0.07em"
            >
              OFFLINE REPLAY AGAINST ARTIFACT DIGEST
            </text>

            {/* Dual-branch epistemic symmetry bracket behind nodes 04 & 05 */}
            <rect
              x="730"
              y="76"
              width="236"
              height="294"
              fill="rgba(37, 72, 232, 0.045)"
              stroke="rgba(94, 128, 255, 0.18)"
              strokeWidth="1"
              strokeDasharray="3 4"
            />
            <text
              x="848"
              y="220"
              textAnchor="middle"
              fill="rgba(160, 168, 182, 0.68)"
              fontFamily="var(--vec-font-mono)"
              fontSize="10"
              letterSpacing="0.08em"
            >
              CO-EQUAL EVIDENCE RECORD
            </text>

            {/* Inactive edges */}
            {ANATOMY_EDGES.map((edge, idx) => {
              const incident = edge.from === selectedIndex || edge.to === selectedIndex;
              if (incident) return null;
              return (
                <path
                  key={`in-${idx}`}
                  d={edge.path}
                  fill="none"
                  stroke="rgba(236, 238, 241, 0.14)"
                  strokeWidth="1.15"
                  strokeDasharray={edge.dashed ? '4 5' : undefined}
                />
              );
            })}

            {/* Active illuminated lineage edges */}
            {ANATOMY_EDGES.map((edge, idx) => {
              const incident = edge.from === selectedIndex || edge.to === selectedIndex;
              if (!incident) return null;
              return (
                <path
                  key={`ac-${idx}`}
                  d={edge.path}
                  fill="none"
                  stroke={edge.dashed ? 'rgba(148, 178, 255, 0.85)' : '#5E80FF'}
                  strokeWidth={edge.dashed ? '1.35' : '2'}
                  strokeDasharray={edge.dashed ? '5 4' : undefined}
                />
              );
            })}

            {/* Interactive Anatomical Nodes */}
            {EVIDENCE_ANATOMY_NODES.map((node, idx) => {
              const pos = ANATOMY_POS[idx];
              const isSelected = idx === selectedIndex;
              const isNeighbor = ANATOMY_EDGES.some(
                (e) =>
                  (e.from === selectedIndex && e.to === idx) ||
                  (e.to === selectedIndex && e.from === idx),
              );

              return (
                <g
                  key={node.id}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setSelectedId(node.id)}
                >
                  {isSelected && (
                    <>
                      <circle
                        cx={pos.x}
                        cy={pos.y}
                        r="22"
                        fill="rgba(37, 72, 232, 0.14)"
                        stroke="rgba(94, 128, 255, 0.55)"
                        strokeWidth="1"
                      />
                      <circle
                        cx={pos.x}
                        cy={pos.y}
                        r="12"
                        fill="rgba(94, 128, 255, 0.2)"
                        stroke="#8FAEFF"
                        strokeWidth="1.25"
                      />
                    </>
                  )}
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={isSelected ? 6.5 : isNeighbor ? 5 : 4}
                    fill={isSelected ? '#FFFFFF' : isNeighbor ? '#5E80FF' : '#1E2430'}
                    stroke={isSelected || isNeighbor ? '#8FAEFF' : 'rgba(236, 238, 241, 0.45)'}
                    strokeWidth="1.4"
                  />
                  <text
                    x={pos.labelX}
                    y={pos.labelY}
                    textAnchor={pos.align}
                    fill={isSelected ? '#FFFFFF' : isNeighbor ? '#DDE4FF' : 'rgba(236, 238, 241, 0.76)'}
                    fontFamily="var(--vec-font-sans)"
                    fontSize="13.5"
                    fontWeight={isSelected ? '500' : '400'}
                  >
                    {node.step} · {node.title}
                  </text>
                  <text
                    x={pos.labelX}
                    y={pos.subY}
                    textAnchor={pos.align}
                    fill={isSelected ? '#8FAEFF' : 'rgba(160, 168, 182, 0.78)'}
                    fontFamily="var(--vec-font-mono)"
                    fontSize="10.5"
                  >
                    {node.role}
                  </text>
                </g>
              );
            })}
          </svg>

          {/* Accessible Keyboard-Navigable Node Selector Strip */}
          <div
            className="vec-ev-selector"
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
                  className={`vec-ev-tab ${isSelected ? 'is-active' : ''}`}
                  onClick={() => setSelectedId(node.id)}
                  onKeyDown={(e) => handleKeyDown(e, idx)}
                >
                  <span className="vec-ev-tab-step">{node.step}</span>
                  <span className="vec-ev-tab-title">{node.title}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Forensic Specimen Ledger (Asymmetric 5fr / 7fr, zero pill boxes) */}
        <div
          className="vec-ev-ledger"
          role="tabpanel"
          id={`evidence-panel-${selected.id}`}
          aria-labelledby={`evidence-tab-${selected.id}`}
        >
          <div className="vec-ev-ledger-left">
            <div className="vec-ev-meta-text">
              <span>Link {selected.step} of 06</span>
              <span aria-hidden="true">·</span>
              <span>{selected.role}</span>
            </div>
            <h3 className="vec-ev-title">{selected.title}</h3>
            <p className="vec-ev-summary">{selected.summary}</p>
          </div>

          <div className="vec-ev-ledger-right">
            <div className="vec-ev-spec-row">
              <span className="vec-ev-spec-label">Lineage binding</span>
              <p className="vec-ev-spec-copy">{selected.bindsTo}</p>
            </div>
            <div className="vec-ev-spec-row">
              <span className="vec-ev-spec-label">Failure mode prevented</span>
              <p className="vec-ev-spec-copy">{selected.prevents}</p>
            </div>
            <div className="vec-ev-spec-row">
              <span className="vec-ev-spec-label">Recorded schema fields</span>
              <p className="vec-ev-schema-line">
                {selected.recordFields.join('  ·  ')}
              </p>
            </div>
          </div>
        </div>

        {/* Discoverable Implemented Reference Pilot Record (honestly scoped, collapsed by default) */}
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
