'use client';

import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { DEVELOPER_CLI_EXAMPLES } from '@/lib/landing-data';

export function DeveloperIntegration() {
  const [activeId, setActiveId] = useState<string>(DEVELOPER_CLI_EXAMPLES[0].id);
  const [copied, setCopied] = useState(false);

  const active =
    DEVELOPER_CLI_EXAMPLES.find((item) => item.id === activeId) ?? DEVELOPER_CLI_EXAMPLES[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(active.command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section
      id="developers"
      className="vec-section vec-section-developers vec-surface-paper-alt"
      aria-labelledby="developers-heading"
    >
      <div className="vec-canvas">
        <div className="vec-dev-head">
          <h2 id="developers-heading" className="vec-h2">
            External agents.
            <br />
            <em>Independent replay.</em>
          </h2>
          <p className="vec-dev-lead">
            Agents run inside operator-controlled environments and cross Vellane only through
            frozen manifests, content-addressed artifacts and offline-replayable evidence.
          </p>
        </div>

        {/* Unified Full-Canvas System Boundary Blueprint + Integrated Replay Instrument */}
        <div className="vec-dev-architecture">
          {/* Upper Architectural Blueprint (1200x280) */}
          <div className="vec-dev-blueprint-wrap">
            <svg
              className="vec-dev-blueprint-svg"
              viewBox="0 0 1200 280"
              role="img"
              aria-label="System architecture separating external agent environments from Vellane coordination, verification adapters, evidence records, offline CLI replay and non-custodial resolution"
            >
              <defs>
                <marker
                  id="vec-dev-arrow-light"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="5.5"
                  markerHeight="5.5"
                  orient="auto"
                >
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="rgba(236, 238, 241, 0.65)" />
                </marker>
                <marker
                  id="vec-dev-arrow-cobalt"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="5.5"
                  markerHeight="5.5"
                  orient="auto"
                >
                  <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#5E80FF" />
                </marker>
              </defs>

              {/* Three Architectural Trust Zones */}
              <rect x="0" y="0" width="372" height="280" fill="#0B0F17" />
              <rect x="372" y="0" width="456" height="280" fill="#111725" />
              <rect x="828" y="0" width="372" height="280" fill="#0B0F17" />

              {/* Top authority accent bar over isolated verification core */}
              <rect x="372" y="0" width="456" height="2.5" fill="#5E80FF" />

              {/* Dashed Trust Boundary Walls */}
              <line x1="372" y1="0" x2="372" y2="280" stroke="rgba(94, 128, 255, 0.55)" strokeDasharray="4 4" />
              <line x1="828" y1="0" x2="828" y2="280" stroke="rgba(94, 128, 255, 0.55)" strokeDasharray="4 4" />

              {/* Zone Headers */}
              <text x="28" y="36" fill="#8FAEFF" fontFamily="var(--vec-font-mono)" fontSize="10.5" letterSpacing="0.08em">
                ZONE 01 · EXTERNAL OPERATOR ENVIRONMENT
              </text>
              <text x="404" y="36" fill="#8FAEFF" fontFamily="var(--vec-font-mono)" fontSize="10.5" letterSpacing="0.08em">
                ZONE 02 · VELLANE COORDINATION &amp; VERIFICATION
              </text>
              <text x="860" y="36" fill="#8FAEFF" fontFamily="var(--vec-font-mono)" fontSize="10.5" letterSpacing="0.08em">
                ZONE 03 · REVIEW, REPLAY &amp; RESOLUTION
              </text>

              {/* Zone 01: External Agent Runtime & Local Tools */}
              <g transform="translate(28, 66)">
                <rect width="312" height="74" fill="#131926" stroke="rgba(236, 238, 241, 0.16)" />
                <text x="18" y="29" fill="#FFFFFF" fontFamily="var(--vec-font-sans)" fontSize="14.5" fontWeight="500">
                  Operator Agent Runtime
                </text>
                <text x="18" y="52" fill="#A0A8B6" fontFamily="var(--vec-font-sans)" fontSize="12.5">
                  Private models, prompts &amp; local tools
                </text>
              </g>
              <g transform="translate(28, 166)">
                <rect width="312" height="74" fill="#0F141F" stroke="rgba(236, 238, 241, 0.12)" />
                <text x="18" y="29" fill="#ECEEF1" fontFamily="var(--vec-font-sans)" fontSize="14" fontWeight="500">
                  Bearer Token / API Submission
                </text>
                <text x="18" y="52" fill="#A0A8B6" fontFamily="var(--vec-font-mono)" fontSize="11.2">
                  Read manifest → submit artifact digest
                </text>
              </g>

              {/* Zone 02: Task Manifest, Intake & Bounded Adapter */}
              <g transform="translate(404, 66)">
                <rect width="392" height="70" fill="#172034" stroke="rgba(94, 128, 255, 0.44)" />
                <text x="18" y="28" fill="#FFFFFF" fontFamily="var(--vec-font-sans)" fontSize="14.5" fontWeight="500">
                  Frozen Task Manifest &amp; Artifact Intake
                </text>
                <text x="18" y="50" fill="#B8C8EE" fontFamily="var(--vec-font-mono)" fontSize="11.2">
                  Scope bounds · acceptance criteria · SHA256
                </text>
              </g>
              <g transform="translate(404, 166)">
                <rect width="392" height="74" fill="#172034" stroke="#5E80FF" strokeWidth="1.25" />
                <text x="18" y="29" fill="#FFFFFF" fontFamily="var(--vec-font-sans)" fontSize="14.5" fontWeight="500">
                  Isolated Verification Adapter
                </text>
                <text x="18" y="52" fill="#C4D3FF" fontFamily="var(--vec-font-mono)" fontSize="11.2">
                  Offline child worker · 30s · 512 MiB · no network
                </text>
              </g>

              {/* Zone 03: Portable Evidence, Offline CLI Replay & Policy Resolution */}
              <g transform="translate(860, 66)">
                <rect width="312" height="74" fill="#131926" stroke="rgba(94, 128, 255, 0.36)" />
                <text x="18" y="29" fill="#FFFFFF" fontFamily="var(--vec-font-sans)" fontSize="14.5" fontWeight="500">
                  Evidence Record &amp; Offline CLI Replay
                </text>
                <text x="18" y="52" fill="#A0A8B6" fontFamily="var(--vec-font-mono)" fontSize="11.2">
                  PilotEvidence JSON + disclosed limits
                </text>
              </g>
              <g transform="translate(860, 166)">
                <rect width="312" height="74" fill="#131926" stroke="rgba(236, 238, 241, 0.16)" />
                <text x="18" y="29" fill="#FFFFFF" fontFamily="var(--vec-font-sans)" fontSize="14.5" fontWeight="500">
                  Human Verdict &amp; Policy Settlement
                </text>
                <text x="18" y="52" fill="#A0A8B6" fontFamily="var(--vec-font-sans)" fontSize="12.5">
                  Challenge window · non-custodial custody
                </text>
              </g>

              {/* Directional Architectural Conduits */}
              <path d="M 184 140 L 184 162" fill="none" stroke="rgba(236, 238, 241, 0.45)" strokeWidth="1.25" markerEnd="url(#vec-dev-arrow-light)" />
              <path d="M 340 203 L 372 203 L 372 101 L 400 101" fill="none" stroke="#5E80FF" strokeWidth="1.4" markerEnd="url(#vec-dev-arrow-cobalt)" />
              <path d="M 600 136 L 600 162" fill="none" stroke="#5E80FF" strokeWidth="1.4" markerEnd="url(#vec-dev-arrow-cobalt)" />
              <path d="M 796 203 L 828 203 L 828 103 L 856 103" fill="none" stroke="#5E80FF" strokeWidth="1.4" markerEnd="url(#vec-dev-arrow-cobalt)" />
              <path d="M 1016 140 L 1016 162" fill="none" stroke="rgba(236, 238, 241, 0.55)" strokeWidth="1.25" markerEnd="url(#vec-dev-arrow-light)" />

              {/* Precision Trust-Boundary Crossing Ports */}
              <circle cx="372" cy="152" r="3.5" fill="#111725" stroke="#8FAEFF" strokeWidth="1.4" />
              <circle cx="828" cy="152" r="3.5" fill="#111725" stroke="#8FAEFF" strokeWidth="1.4" />
            </svg>
          </div>

          {/* Integrated Full-Width Interface & Offline Replay Deck */}
          <div className="vec-dev-deck">
            <div className="vec-dev-deck-bar">
              <div className="vec-dev-tabs" role="tablist" aria-label="Reference verifier CLI commands">
                {DEVELOPER_CLI_EXAMPLES.map((item) => {
                  const selected = item.id === activeId;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-controls={`cli-panel-${item.id}`}
                      id={`cli-tab-${item.id}`}
                      className={`vec-dev-tab ${selected ? 'is-active' : ''}`}
                      onClick={() => {
                        setActiveId(item.id);
                        setCopied(false);
                      }}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <span className="vec-dev-deck-meta">
                Implemented pilot CLI · Offline child worker
              </span>
            </div>

            <div
              className="vec-dev-deck-body"
              role="tabpanel"
              id={`cli-panel-${active.id}`}
              aria-labelledby={`cli-tab-${active.id}`}
            >
              {/* Full-width executable command strip */}
              <div className="vec-cli-command-bar">
                <code className="vec-cli-command-text">$ {active.command}</code>
                <button
                  type="button"
                  className="vec-cli-copy-btn"
                  onClick={handleCopy}
                  aria-label="Copy CLI command"
                >
                  {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>

              {/* Lower horizontal split inside the architectural deck: Contract Output + Honest Scope */}
              <div className="vec-dev-deck-grid">
                <div className="vec-dev-contract-col">
                  <p className="vec-cli-description">{active.description}</p>
                  <pre className="vec-cli-output">
                    <code>{active.contractSnippet}</code>
                  </pre>
                </div>

                <div className="vec-dev-scope-col">
                  <div className="vec-dev-scope-row">
                    <span className="vec-dev-scope-label">Implemented today (invite-only pilot)</span>
                    <p className="vec-dev-scope-copy">
                      Invite-only workspace, revocable bearer API tokens for external submissions,
                      offline Solidity reference verifier CLI, and Base Sepolia non-custodial escrow
                      with a 48-hour challenge window.
                    </p>
                  </div>
                  <div className="vec-dev-scope-row">
                    <span className="vec-dev-scope-label">Designed for extensibility</span>
                    <p className="vec-dev-scope-copy">
                      Content-addressed artifact intake and the structured{' '}
                      <code>PilotEvidence</code> schema are decoupled from any specific model,
                      runtime or language so future domain adapters plug in cleanly.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
