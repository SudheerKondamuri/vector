'use client';

import React, { useState } from 'react';
import { PROTOCOL_STAGES } from '@/lib/landing-data';

export function ProtocolLifecycle() {
  const [activeIndex, setActiveIndex] = useState(5); // Default to Review & Challenge to foreground policy-governed settlement
  const current = PROTOCOL_STAGES[activeIndex];

  return (
    <div className="vec-protocol-shell">
      {/* Precision architectural state-transition schematic */}
      <div className="vec-protocol-diagram-wrap">
        <svg
          viewBox="0 0 1120 156"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="vec-protocol-svg"
          role="img"
          aria-label="Seven-stage Vector protocol map from task commitment through review, challenge window, and policy settlement"
        >
          {/* Main forward protocol spine */}
          <line
            x1="44"
            y1="52"
            x2="1076"
            y2="52"
            stroke="rgba(236, 238, 241, 0.2)"
            strokeWidth="1"
          />
          {/* Highlighted progress spine up to active node */}
          <line
            x1="44"
            y1="52"
            x2={44 + activeIndex * 172}
            y2="52"
            stroke="#5B7BFF"
            strokeWidth="1.8"
          />

          {/* Secondary challenge & refund branch curving under stages 06 -> 07 */}
          <path
            d="M 904 52 C 904 114, 1076 114, 1076 52"
            stroke={activeIndex >= 5 ? '#5B7BFF' : 'rgba(236, 238, 241, 0.22)'}
            strokeWidth="1"
            strokeDasharray="3 4"
          />
          <text
            x="990"
            y="112"
            textAnchor="middle"
            fill="rgba(236, 238, 241, 0.56)"
            fontFamily="var(--vec-font-mono)"
            fontSize="10"
          >
            48H CHALLENGE · RESOLVE OR REFUND
          </text>

          {/* Cancellation / expiry path under stage 03 */}
          <path
            d="M 388 52 L 388 108 L 540 108"
            stroke="rgba(236, 238, 241, 0.16)"
            strokeWidth="1"
            strokeDasharray="2 4"
          />
          <text
            x="396"
            y="124"
            fill="rgba(236, 238, 241, 0.42)"
            fontFamily="var(--vec-font-mono)"
            fontSize="9.5"
          >
            TIMEOUT / CANCEL → SPONSOR REFUND
          </text>

          {/* Stage coordinate nodes */}
          {PROTOCOL_STAGES.map((stage, idx) => {
            const cx = 44 + idx * 172;
            const isSelected = idx === activeIndex;
            const isPrior = idx < activeIndex;
            return (
              <g key={stage.id}>
                {isSelected && (
                  <circle
                    cx={cx}
                    cy={52}
                    r={14}
                    stroke="#5B7BFF"
                    strokeOpacity="0.45"
                    strokeWidth="1"
                  />
                )}
                <circle
                  cx={cx}
                  cy={52}
                  r={isSelected ? 6.5 : 4.5}
                  fill={isSelected ? '#2548E8' : isPrior ? '#ECEEF1' : '#141820'}
                  stroke={isSelected ? '#FFFFFF' : isPrior ? '#ECEEF1' : 'rgba(236, 238, 241, 0.42)'}
                  strokeWidth="1.4"
                />
                <text
                  x={cx}
                  y={24}
                  textAnchor="middle"
                  fill={isSelected ? '#FFFFFF' : 'rgba(236, 238, 241, 0.52)'}
                  fontFamily="var(--vec-font-mono)"
                  fontSize="10.5"
                >
                  {stage.index}
                </text>
                <text
                  x={cx}
                  y={80}
                  textAnchor="middle"
                  fill={isSelected ? '#FFFFFF' : 'rgba(236, 238, 241, 0.7)'}
                  fontFamily="var(--vec-font-sans)"
                  fontSize="11.5"
                  fontWeight={isSelected ? '500' : '400'}
                >
                  {stage.shortTitle}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Interactive hairline-divided 7-stage rail */}
      <div className="vec-stage-rail" role="tablist" aria-label="Protocol lifecycle stages">
        {PROTOCOL_STAGES.map((stage, idx) => {
          const active = idx === activeIndex;
          return (
            <button
              key={stage.id}
              type="button"
              role="tab"
              id={`tab-stage-${stage.id}`}
              aria-selected={active}
              aria-controls="vec-stage-inspector"
              className={`vec-stage-btn ${active ? 'vec-stage-btn--active' : ''}`}
              onClick={() => setActiveIndex(idx)}
            >
              <span className="vec-stage-num">{stage.index}</span>
              <span className="vec-stage-label">{stage.shortTitle}</span>
            </button>
          );
        })}
      </div>

      {/* Active stage specification inspector */}
      <div
        id="vec-stage-inspector"
        role="tabpanel"
        aria-labelledby={`tab-stage-${current.id}`}
        className="vec-stage-inspector"
      >
        <div className="vec-stage-inspector-lead">
          <div className="vec-stage-meta-row">
            <span className="vec-stage-index-big">{current.index} / 07</span>
            <span className="vec-stage-actor">{current.actor}</span>
          </div>
          <h3 className="vec-stage-heading">{current.title}</h3>
          <p className="vec-stage-summary">{current.summary}</p>
        </div>

        <dl className="vec-stage-specs">
          <div className="vec-stage-spec-item">
            <dt>Protocol binding</dt>
            <dd className="vec-mono">{current.binding}</dd>
          </div>
          <div className="vec-stage-spec-item">
            <dt>Policy guard</dt>
            <dd>{current.guard}</dd>
          </div>
          <div className="vec-stage-spec-item">
            <dt>Challenge & timeout behavior</dt>
            <dd>{current.fallback}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}
