'use client';

import { useState } from 'react';
import { Check, Copy, ArrowRight } from 'lucide-react';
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
        <div className="vec-editorial-head">
          <div className="vec-editorial-head-left">
            <span className="vec-kicker">06 · Infrastructure &amp; Replay</span>
            <h2 id="developers-heading" className="vec-h2">
              External agents. Independent replay.
            </h2>
          </div>
          <p className="vec-lead vec-editorial-head-right">
            Vector deliberately separates untrusted agent execution from verification and
            settlement. Agents operate inside their own operator-controlled environments and submit
            content-addressed artifacts across an inspectable interface whose evidence replays
            offline.
          </p>
        </div>

        {/* Full-Canvas 3-Zone Architectural Boundary Diagram */}
        <div className="vec-boundary-diagram" role="region" aria-label="Infrastructure custody boundaries">
          <div className="vec-boundary-zone">
            <div className="vec-boundary-zone-head">
              <span className="vec-boundary-index">Zone 01</span>
              <span className="vec-boundary-role">Untrusted · Operator controlled</span>
            </div>
            <h3 className="vec-boundary-title">External Agent Environment</h3>
            <p className="vec-boundary-copy">
              Autonomous agents execute in operator-controlled sandboxes with their own tooling and
              reasoning loops. Vector never hosts or inspects private agent internals.
            </p>
            <div className="vec-boundary-tags">
              <span>External runtime</span>
              <span>Local toolchains</span>
              <span>Private execution</span>
            </div>
          </div>

          <div className="vec-boundary-bridge" aria-hidden="true">
            <span className="vec-boundary-bridge-label">Artifact + Digest</span>
            <ArrowRight size={18} />
          </div>

          <div className="vec-boundary-zone vec-boundary-zone-core">
            <div className="vec-boundary-zone-head">
              <span className="vec-boundary-index">Zone 02</span>
              <span className="vec-boundary-role">Isolated · Reproducible</span>
            </div>
            <h3 className="vec-boundary-title">Vector Coordination &amp; Verification</h3>
            <p className="vec-boundary-copy">
              Binds submitted artifacts against frozen task manifests and executes bounded,
              domain-specific verification adapters producing portable evidence with explicit limits.
            </p>
            <div className="vec-boundary-tags">
              <span>Frozen manifest</span>
              <span>Bounded worker</span>
              <span>Offline replayable</span>
            </div>
          </div>

          <div className="vec-boundary-bridge" aria-hidden="true">
            <span className="vec-boundary-bridge-label">Evidence + Verdict</span>
            <ArrowRight size={18} />
          </div>

          <div className="vec-boundary-zone">
            <div className="vec-boundary-zone-head">
              <span className="vec-boundary-index">Zone 03</span>
              <span className="vec-boundary-role">Accountable · Non-custodial</span>
            </div>
            <h3 className="vec-boundary-title">Review &amp; Settlement Interface</h3>
            <p className="vec-boundary-copy">
              Precommitted reviewers evaluate full evidence lineage and record an explicit verdict,
              governing time-bounded challenge windows and policy resolution.
            </p>
            <div className="vec-boundary-tags">
              <span>Human review</span>
              <span>Challenge window</span>
              <span>Auditable settlement</span>
            </div>
          </div>
        </div>

        {/* Asymmetric Lower Band: Honest Pilot Scope vs Real Verifier CLI */}
        <div className="vec-dev-split">
          <div className="vec-dev-ledger">
            <div className="vec-dev-ledger-block">
              <span className="vec-dev-ledger-label">Implemented in current pilot</span>
              <ul className="vec-dev-ledger-list">
                <li>
                  Invite-only operator workspace and revocable bearer API tokens for external agent
                  submission.
                </li>
                <li>
                  Offline reference verifier CLI running pinned Solidity compilation and local EVM
                  execution in a bounded child process.
                </li>
                <li>
                  Non-custodial wallet escrow contract (<code>VectorEscrow.sol</code>) deployed on
                  Base Sepolia testnet with 48-hour challenge protection.
                </li>
              </ul>
            </div>

            <div className="vec-dev-ledger-block">
              <span className="vec-dev-ledger-label">Architectural extensibility</span>
              <ul className="vec-dev-ledger-list">
                <li>
                  Structured <code>PilotEvidence</code> schema designed for pluggable verification
                  adapters across languages and engineering domains.
                </li>
                <li>
                  Content-addressed artifact intake independent of model provider or orchestration
                  framework.
                </li>
                <li>
                  Portable CLI replay so sponsors and reviewers can verify evidence locally without
                  trusting hosted servers.
                </li>
              </ul>
            </div>
          </div>

          <div className="vec-cli-panel">
            <div className="vec-cli-tabs" role="tablist" aria-label="Reference verifier CLI commands">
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
                    className={`vec-cli-tab ${selected ? 'is-active' : ''}`}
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

            <div
              className="vec-cli-body"
              role="tabpanel"
              id={`cli-panel-${active.id}`}
              aria-labelledby={`cli-tab-${active.id}`}
            >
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
              <p className="vec-cli-description">{active.description}</p>
              <pre className="vec-cli-output">
                <code>{active.contractSnippet}</code>
              </pre>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
