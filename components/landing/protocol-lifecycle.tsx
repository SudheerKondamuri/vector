'use client';

import { useState } from 'react';
import { PROTOCOL_STAGES } from '@/lib/landing-data';

// 7 architectural state coordinates across 1200x340 state-space topology
const STAGE_CX = [92, 260, 428, 600, 772, 940, 1108];
const MANIFOLD_Y = 166;
const GATE_MANIFEST_X = 344; // between 02 Preflight & 03 Fund
const GATE_EXTERNAL_L = 516; // External Execution envelope left
const GATE_EXTERNAL_R = 684; // External Execution envelope right
const GATE_REVIEW_X = 856; // between 05 Verify & 06 Review

export function ProtocolLifecycle() {
  const [activeIndex, setActiveIndex] = useState(0);
  const [showPilotNote, setShowPilotNote] = useState(false);

  const stage = PROTOCOL_STAGES[activeIndex] ?? PROTOCOL_STAGES[0];
  const recoveryActive = activeIndex <= 3;
  const ineligibleActive = activeIndex === 4;
  const challengeActive = activeIndex === 5 || activeIndex === 6;

  const handleKeyDown = (event: React.KeyboardEvent, idx: number) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((idx + 1) % PROTOCOL_STAGES.length);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((idx - 1 + PROTOCOL_STAGES.length) % PROTOCOL_STAGES.length);
    }
  };

  return (
    <section
      id="protocol"
      className="vec-section vec-section-protocol vec-surface-paper"
      aria-labelledby="protocol-heading"
    >
      <div className="vec-canvas">
        <div className="vec-proto-head">
          <h2 id="protocol-heading" className="vec-h2">
            Protocol, review &amp; <em>settlement.</em>
          </h2>
          <p className="vec-proto-lead">
            Passing automated checks establishes eligibility for review, never automatic payout.
            Every task moves through explicit custody gates with non-custodial sponsor recovery and
            challenge protection.
          </p>
        </div>

        {/* Full-Canvas 3-Plane Protocol State-Space Topology */}
        <div className="vec-proto-topology-wrap">
          <svg
            className="vec-proto-svg"
            viewBox="0 0 1200 340"
            role="img"
            aria-label="Vellane protocol state-space topology showing sponsor recovery plane, primary seven-stage custody manifold, external execution boundary, artifact rejection loop and review challenge protection"
          >
            <defs>
              <marker
                id="vec-proto-arrow-ink"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="rgba(20, 24, 32, 0.55)" />
              </marker>
              <marker
                id="vec-proto-arrow-cobalt"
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

            {/* Three Elevation Bands: Recovery (top), Primary Manifold (mid), Safeguards (bottom) */}
            <rect x="0" y="0" width="1200" height="104" fill="#F4F5F8" />
            <rect x="0" y="104" width="1200" height="130" fill="#FFFFFF" />
            <rect x="0" y="234" width="1200" height="106" fill="#F4F5F8" />

            {/* Distinct Shaded External Execution Zone around Stage 04 */}
            <rect
              x={GATE_EXTERNAL_L}
              y="104"
              width={GATE_EXTERNAL_R - GATE_EXTERNAL_L}
              height="130"
              fill="#ECEEF1"
            />
            <line x1={GATE_EXTERNAL_L} y1="104" x2={GATE_EXTERNAL_L} y2="234" stroke="#C8CCD3" strokeDasharray="3 3" />
            <line x1={GATE_EXTERNAL_R} y1="104" x2={GATE_EXTERNAL_R} y2="234" stroke="#C8CCD3" strokeDasharray="3 3" />
            <text
              x="600"
              y="124"
              textAnchor="middle"
              fill="#5A616E"
              fontFamily="var(--vec-font-mono)"
              fontSize="10"
              letterSpacing="0.08em"
            >
              EXTERNAL BOUNDARY
            </text>

            {/* Horizontal Elevation Separators */}
            <line x1="0" y1="104" x2="1200" y2="104" stroke="rgba(20, 24, 32, 0.1)" />
            <line x1="0" y1="234" x2="1200" y2="234" stroke="rgba(20, 24, 32, 0.1)" />

            {/* Vertical Architectural Custody Gates */}
            <line
              x1={GATE_MANIFEST_X}
              y1="0"
              x2={GATE_MANIFEST_X}
              y2="340"
              stroke="rgba(20, 24, 32, 0.16)"
              strokeDasharray="4 4"
            />
            <line
              x1={GATE_REVIEW_X}
              y1="0"
              x2={GATE_REVIEW_X}
              y2="340"
              stroke="rgba(37, 72, 232, 0.34)"
              strokeDasharray="4 4"
            />

            {/* Custody Gate Top Annotations */}
            <text x="24" y="26" fill="#5A616E" fontFamily="var(--vec-font-mono)" fontSize="10.5" letterSpacing="0.07em">
              RECOVERY PLANE · SPONSOR CUSTODY
            </text>
            <text x={GATE_MANIFEST_X + 14} y="26" fill="#5A616E" fontFamily="var(--vec-font-mono)" fontSize="10.5" letterSpacing="0.07em">
              MANIFEST FROZEN &amp; ESCROW LOCKED
            </text>
            <text x={GATE_REVIEW_X + 14} y="26" fill="#2548E8" fontFamily="var(--vec-font-mono)" fontSize="10.5" letterSpacing="0.07em">
              HUMAN REVIEW AUTHORITY
            </text>

            {/* Upper Sponsor Recovery Pathways exiting cleanly above 03 Fund and 04 Execute */}
            <path
              d={`M ${STAGE_CX[2]} ${MANIFOLD_Y - 14} C ${STAGE_CX[2]} 82, 466 64, 520 64 L 788 64`}
              fill="none"
              stroke={recoveryActive ? '#141820' : 'rgba(20, 24, 32, 0.28)'}
              strokeWidth={recoveryActive ? '1.6' : '1.15'}
              strokeDasharray={recoveryActive ? undefined : '4 4'}
              markerEnd="url(#vec-proto-arrow-ink)"
            />
            <path
              d={`M ${STAGE_CX[3]} ${MANIFOLD_Y - 14} C ${STAGE_CX[3]} 84, 626 64, 670 64`}
              fill="none"
              stroke={recoveryActive ? 'rgba(20, 24, 32, 0.65)' : 'rgba(20, 24, 32, 0.22)'}
              strokeWidth="1.15"
              strokeDasharray="3 4"
            />
            <text
              x="1174"
              y="68"
              textAnchor="end"
              fill={recoveryActive ? '#141820' : '#5A616E'}
              fontFamily="var(--vec-font-mono)"
              fontSize="11"
            >
              Unclaimed, cancelled or expired → Return to sponsor
            </text>

            {/* Lower Safeguard 1: Ineligible Artifact Rejection / Revision cleanly below 05 Verify */}
            <path
              d={`M ${STAGE_CX[4]} 226 C ${STAGE_CX[4]} 264, 728 278, 660 278 L 570 278`}
              fill="none"
              stroke={ineligibleActive ? '#141820' : 'rgba(20, 24, 32, 0.28)'}
              strokeWidth={ineligibleActive ? '1.65' : '1.15'}
              strokeDasharray={ineligibleActive ? undefined : '4 4'}
              markerEnd="url(#vec-proto-arrow-ink)"
            />
            <text
              x="554"
              y="282"
              textAnchor="end"
              fill={ineligibleActive ? '#141820' : '#5A616E'}
              fontFamily="var(--vec-font-mono)"
              fontSize="11"
            >
              Checks failed / out of scope → Ineligible for release
            </text>

            {/* Lower Safeguard 2: Challenge Protection Branch cleanly below 06 Review -> 07 Settle */}
            <path
              d={`M ${STAGE_CX[5]} 226 L ${STAGE_CX[5]} 270 Q ${STAGE_CX[5]} 282 ${STAGE_CX[5] + 12} 282 L ${STAGE_CX[6] - 12} 282 Q ${STAGE_CX[6]} 282 ${STAGE_CX[6]} 270 L ${STAGE_CX[6]} 230`}
              fill="none"
              stroke={challengeActive ? '#2548E8' : 'rgba(37, 72, 232, 0.45)'}
              strokeWidth={challengeActive ? '1.85' : '1.25'}
              strokeDasharray={challengeActive ? undefined : '4 4'}
              markerEnd="url(#vec-proto-arrow-cobalt)"
            />
            <text
              x="1174"
              y="314"
              textAnchor="end"
              fill="#2548E8"
              fontFamily="var(--vec-font-mono)"
              fontSize="11"
              fontWeight={challengeActive ? '500' : '400'}
            >
              Challenge window → Dispute resolution or return
            </text>

            {/* Primary State Manifold Base Spine */}
            <line
              x1={STAGE_CX[0]}
              y1={MANIFOLD_Y}
              x2={STAGE_CX[6]}
              y2={MANIFOLD_Y}
              stroke="rgba(20, 24, 32, 0.2)"
              strokeWidth="1.5"
            />

            {/* Active Progress Trace */}
            <line
              x1={STAGE_CX[0]}
              y1={MANIFOLD_Y}
              x2={STAGE_CX[activeIndex]}
              y2={MANIFOLD_Y}
              stroke="#2548E8"
              strokeWidth="2.4"
            />

            {/* Directional chevrons along manifold segments */}
            {STAGE_CX.slice(0, -1).map((cx, i) => {
              const midX = (cx + STAGE_CX[i + 1]) / 2;
              const isPast = i < activeIndex;
              return (
                <path
                  key={`chev-${i}`}
                  d={`M ${midX - 3.5} ${MANIFOLD_Y - 3.5} L ${midX + 2.5} ${MANIFOLD_Y} L ${midX - 3.5} ${MANIFOLD_Y + 3.5}`}
                  fill="none"
                  stroke={isPast ? '#2548E8' : 'rgba(20, 24, 32, 0.34)'}
                  strokeWidth="1.35"
                />
              );
            })}

            {/* Interactive State Nodes (index + title cleanly stacked below circle) */}
            {PROTOCOL_STAGES.map((item, idx) => {
              const cx = STAGE_CX[idx];
              const isActive = idx === activeIndex;
              const isPast = idx < activeIndex;
              return (
                <g
                  key={item.id}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setActiveIndex(idx)}
                >
                  {isActive && (
                    <circle
                      cx={cx}
                      cy={MANIFOLD_Y}
                      r="16"
                      fill="rgba(37, 72, 232, 0.1)"
                      stroke="#2548E8"
                      strokeWidth="1.25"
                    />
                  )}
                  <circle
                    cx={cx}
                    cy={MANIFOLD_Y}
                    r={isActive ? 7 : 5.5}
                    fill={isActive || isPast ? '#2548E8' : '#FFFFFF'}
                    stroke={isActive || isPast ? '#2548E8' : '#141820'}
                    strokeWidth="1.5"
                  />
                  <text
                    x={cx}
                    y={MANIFOLD_Y + 30}
                    textAnchor="middle"
                    fill={isActive ? '#2548E8' : '#5A616E'}
                    fontFamily="var(--vec-font-mono)"
                    fontSize="10"
                    fontWeight={isActive ? '600' : '400'}
                  >
                    {item.index}
                  </text>
                  <text
                    x={cx}
                    y={MANIFOLD_Y + 48}
                    textAnchor="middle"
                    fill={isActive ? '#141820' : '#5A616E'}
                    fontFamily="var(--vec-font-sans)"
                    fontSize="12.5"
                    fontWeight={isActive ? '600' : '400'}
                  >
                    {item.shortTitle}
                  </text>
                </g>
              );
            })}
          </svg>

          {/* Horizontal Accessible 7-Stage Hairline Selector */}
          <div className="vec-protocol-rail" role="tablist" aria-label="Protocol lifecycle stages">
            {PROTOCOL_STAGES.map((item, idx) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-controls={`protocol-panel-${item.id}`}
                  id={`protocol-tab-${item.id}`}
                  className={`vec-protocol-tab ${isActive ? 'is-active' : ''}`}
                  onClick={() => setActiveIndex(idx)}
                  onKeyDown={(e) => handleKeyDown(e, idx)}
                >
                  <span className="vec-protocol-tab-index">{item.index}</span>
                  <span className="vec-protocol-tab-title">{item.shortTitle}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Clean Editorial Stage Specification Spread */}
        <div
          className="vec-protocol-inspector"
          role="tabpanel"
          id={`protocol-panel-${stage.id}`}
          aria-labelledby={`protocol-tab-${stage.id}`}
        >
          <div className="vec-protocol-inspector-left">
            <div className="vec-protocol-meta">
              <span className="vec-protocol-index">Stage {stage.index} of 07</span>
              <span aria-hidden="true">·</span>
              <span className="vec-protocol-actor">{stage.actor}</span>
            </div>
            <h3 className="vec-protocol-title">{stage.title}</h3>
            <p className="vec-protocol-summary">{stage.summary}</p>
          </div>

          <div className="vec-protocol-inspector-right">
            <div className="vec-protocol-spec">
              <span className="vec-protocol-spec-label">Commitment</span>
              <p className="vec-protocol-spec-copy">{stage.commitment}</p>
            </div>
            <div className="vec-protocol-spec">
              <span className="vec-protocol-spec-label">Safeguard</span>
              <p className="vec-protocol-spec-copy">{stage.safeguard}</p>
            </div>
            <div className="vec-protocol-spec">
              <span className="vec-protocol-spec-label">Exit &amp; recovery</span>
              <p className="vec-protocol-spec-copy">{stage.exitPath}</p>
            </div>

            <div className="vec-protocol-pilot-toggle-wrap">
              <button
                type="button"
                className="vec-protocol-pilot-toggle"
                aria-expanded={showPilotNote}
                onClick={() => setShowPilotNote((v) => !v)}
              >
                {showPilotNote ? 'Hide pilot implementation note' : 'Show pilot implementation note'}
              </button>
              {showPilotNote && (
                <p className="vec-protocol-pilot-note">{stage.pilotDetail}</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
