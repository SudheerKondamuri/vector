'use client';

import { useState } from 'react';
import { PROTOCOL_STAGES } from '@/lib/landing-data';

export function ProtocolLifecycle() {
  const [activeIndex, setActiveIndex] = useState(0);
  const [showPilotNote, setShowPilotNote] = useState(false);

  const stage = PROTOCOL_STAGES[activeIndex] ?? PROTOCOL_STAGES[0];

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
        <div className="vec-editorial-head">
          <div className="vec-editorial-head-left">
            <span className="vec-kicker">05 · Protocol Governance</span>
            <h2 id="protocol-heading" className="vec-h2">
              Seven stages. Clear custody boundaries.
            </h2>
          </div>
          <p className="vec-lead vec-editorial-head-right">
            Every task follows an explicit state progression from committed objective to final
            resolution—with non-custodial sponsor return paths before execution and time-bounded
            challenge protection after review.
          </p>
        </div>

        {/* Full-Canvas Branched Architectural Pathway Diagram */}
        <div className="vec-protocol-diagram-wrap">
          <svg
            className="vec-protocol-svg"
            viewBox="0 0 1200 176"
            role="img"
            aria-label="Vector seven-stage protocol lifecycle with sponsor cancellation branch and challenge resolution branch"
          >
            {/* Upper sponsor return branch from Stage 03/04 */}
            <path
              d="M 428 88 C 428 32, 466 26, 520 26 L 748 26"
              fill="none"
              stroke="rgba(20, 24, 32, 0.28)"
              strokeWidth="1.25"
              strokeDasharray="4 4"
            />
            <circle cx="752" cy="26" r="3.5" fill="#5A616E" />
            <text
              x="764"
              y="30"
              fill="#5A616E"
              fontFamily="var(--vec-font-mono)"
              fontSize="12"
            >
              Unclaimed, expired or cancelled → Return to sponsor
            </text>

            {/* Lower challenge branch from Stage 06 Review (exact cx = 944) */}
            <path
              d="M 944 88 C 944 144, 906 150, 848 150 L 656 150"
              fill="none"
              stroke="rgba(37, 72, 232, 0.55)"
              strokeWidth="1.35"
              strokeDasharray="4 4"
            />
            <circle cx="652" cy="150" r="3.5" fill="#2548E8" />
            <text
              x="640"
              y="154"
              textAnchor="end"
              fill="#2548E8"
              fontFamily="var(--vec-font-mono)"
              fontSize="12"
            >
              Challenge window triggered → Policy dispute resolution
            </text>

            {/* Main horizontal spine */}
            <line
              x1="84"
              y1="88"
              x2="1116"
              y2="88"
              stroke="rgba(20, 24, 32, 0.22)"
              strokeWidth="1.5"
            />

            {/* Active progress trace */}
            <line
              x1="84"
              y1="88"
              x2={84 + (1032 * activeIndex) / (PROTOCOL_STAGES.length - 1)}
              y2="88"
              stroke="#2548E8"
              strokeWidth="2.2"
            />

            {/* Stage nodes on the spine */}
            {PROTOCOL_STAGES.map((item, idx) => {
              const cx = 84 + (1032 * idx) / (PROTOCOL_STAGES.length - 1);
              const isActive = idx === activeIndex;
              const isPast = idx < activeIndex;
              return (
                <g key={item.id}>
                  {isActive && (
                    <circle
                      cx={cx}
                      cy="88"
                      r="14"
                      fill="rgba(37, 72, 232, 0.12)"
                      stroke="#2548E8"
                      strokeWidth="1.25"
                    />
                  )}
                  <circle
                    cx={cx}
                    cy="88"
                    r={isActive ? 6.5 : 5}
                    fill={isActive || isPast ? '#2548E8' : '#ECEEF1'}
                    stroke={isActive || isPast ? '#2548E8' : '#141820'}
                    strokeWidth="1.5"
                  />
                </g>
              );
            })}
          </svg>

          {/* Interactive Full-Width Stage Selector Track */}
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

        {/* Stage Inspector Spread */}
        <div
          className="vec-protocol-inspector"
          role="tabpanel"
          id={`protocol-panel-${stage.id}`}
          aria-labelledby={`protocol-tab-${stage.id}`}
        >
          <div className="vec-protocol-inspector-left">
            <div className="vec-protocol-meta">
              <span className="vec-protocol-index">Stage {stage.index} / 07</span>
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
              <span className="vec-protocol-spec-label">Exit &amp; recovery path</span>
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
