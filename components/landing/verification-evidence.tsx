'use client';

import React, { useState } from 'react';
import {
  REFERENCE_DIGESTS,
  REFERENCE_EXECUTED_CHECKS,
  REFERENCE_GAS_METRICS,
  REFERENCE_LIMITATIONS,
} from '@/lib/landing-data';
import { VerificationSignalCanvas } from './convergence-artwork';

type EvidenceView = 'gas' | 'checks' | 'limits';

export function VerificationEvidence() {
  const [view, setView] = useState<EvidenceView>('gas');

  return (
    <div className="vec-evidence-grid">
      <div className="vec-evidence-left">
        <div className="vec-datum-block">
          <div className="vec-datum-value">54.57%</div>
          <div className="vec-datum-meta">
            <p className="vec-datum-label">
              Aggregate fixed-call gas reduction · 267,162 → 121,370 gas
            </p>
            <p className="vec-datum-sub">
              Measured bundled fixture (solc 0.8.30 · EthereumJS VM 10.1.3 Shanghai). Not a
              customer benchmark or universal correctness guarantee.
            </p>
          </div>
        </div>

        <VerificationSignalCanvas />

        <div className="vec-evidence-digest">
          <span>ARTIFACT SHA256</span>
          <span className="vec-mono">{REFERENCE_DIGESTS.patchSha256.slice(0, 24)}…</span>
          <span>EXPORTABLE JSON · MARKDOWN</span>
        </div>
      </div>

      <div className="vec-evidence-right">
        <div className="vec-evidence-tabs" role="tablist" aria-label="Recorded evidence views">
          <button
            type="button"
            role="tab"
            id="tab-ev-gas"
            aria-selected={view === 'gas'}
            aria-controls="panel-ev-gas"
            className={`vec-evidence-tab ${view === 'gas' ? 'vec-evidence-tab--active' : ''}`}
            onClick={() => setView('gas')}
          >
            Gas measurements
          </button>
          <button
            type="button"
            role="tab"
            id="tab-ev-checks"
            aria-selected={view === 'checks'}
            aria-controls="panel-ev-checks"
            className={`vec-evidence-tab ${view === 'checks' ? 'vec-evidence-tab--active' : ''}`}
            onClick={() => setView('checks')}
          >
            Executed checks
          </button>
          <button
            type="button"
            role="tab"
            id="tab-ev-limits"
            aria-selected={view === 'limits'}
            aria-controls="panel-ev-limits"
            className={`vec-evidence-tab ${view === 'limits' ? 'vec-evidence-tab--active' : ''}`}
            onClick={() => setView('limits')}
          >
            Disclosed limitations
          </button>
        </div>

        {view === 'gas' && (
          <div
            id="panel-ev-gas"
            role="tabpanel"
            aria-labelledby="tab-ev-gas"
            className="vec-evidence-table-wrap"
          >
            <table className="vec-evidence-table">
              <thead>
                <tr>
                  <th scope="col">Workload</th>
                  <th scope="col" className="vec-num">Baseline</th>
                  <th scope="col" className="vec-num">Candidate</th>
                  <th scope="col" className="vec-num">Delta</th>
                </tr>
              </thead>
              <tbody>
                {REFERENCE_GAS_METRICS.map((row) => {
                  const isAggregate = row.workload.startsWith('Aggregate');
                  return (
                    <tr
                      key={row.workload}
                      className={isAggregate ? 'vec-row-highlight' : undefined}
                    >
                      <td>
                        <span className="vec-mono">{row.workload}</span>
                        {row.note && <span className="vec-row-note">{row.note}</span>}
                      </td>
                      <td className="vec-num vec-mono">{row.baseline.toLocaleString()}</td>
                      <td className="vec-num vec-mono">{row.candidate.toLocaleString()}</td>
                      <td className="vec-num vec-mono vec-delta">
                        -{row.improvementPct.toFixed(2)}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {view === 'checks' && (
          <div
            id="panel-ev-checks"
            role="tabpanel"
            aria-labelledby="tab-ev-checks"
            className="vec-checks-list"
          >
            {REFERENCE_EXECUTED_CHECKS.map((item) => (
              <div key={item.name} className="vec-check-row">
                <div className="vec-check-head">
                  <span className="vec-check-name">{item.name}</span>
                  <span className="vec-check-status">Pass</span>
                </div>
                <p className="vec-check-detail">{item.detail}</p>
              </div>
            ))}
          </div>
        )}

        {view === 'limits' && (
          <div
            id="panel-ev-limits"
            role="tabpanel"
            aria-labelledby="tab-ev-limits"
            className="vec-limits-list"
          >
            <p className="vec-limits-intro">
              Every Vector evidence record explicitly publishes the boundaries of its verification
              environment alongside test results:
            </p>
            <ol className="vec-limits-ol">
              {REFERENCE_LIMITATIONS.map((limitation, idx) => (
                <li key={idx}>
                  <span className="vec-limits-num">{String(idx + 1).padStart(2, '0')}</span>
                  <span>{limitation}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </div>
  );
}
