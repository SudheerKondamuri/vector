'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { REFERENCE_DIGESTS, REFERENCE_PATCH_DIFF } from '@/lib/landing-data';

type ShowcaseTab = 'brief' | 'patch' | 'settlement';

const TABS: { id: ShowcaseTab; index: string; label: string }[] = [
  { id: 'brief', index: '01', label: 'Committed brief' },
  { id: 'patch', index: '02', label: 'Submitted patch' },
  { id: 'settlement', index: '03', label: 'Review & settlement' },
];

export function ProductShowcase() {
  const [activeTab, setActiveTab] = useState<ShowcaseTab>('brief');

  return (
    <div className="vec-product-frame">
      <div className="vec-product-frame-bar">
        <div className="vec-product-tabs" role="tablist" aria-label="Task record stages">
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`tab-product-${tab.id}`}
                aria-selected={active}
                aria-controls={`panel-product-${tab.id}`}
                className={`vec-product-tab ${active ? 'vec-product-tab--active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                <span className="vec-tab-index">{tab.index}</span>
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
        <span className="vec-product-disclaimer">
          Demonstration · Bundled Solidity reference fixture
        </span>
      </div>

      {activeTab === 'brief' && (
        <div
          id="panel-product-brief"
          role="tabpanel"
          aria-labelledby="tab-product-brief"
          className="vec-product-panel"
        >
          <div className="vec-product-panel-main">
            <div className="vec-record-header">
              <div>
                <p className="vec-mono-label">Frozen task manifest</p>
                <h3 className="vec-record-title">Bounded GasTarget sum-loop optimization</h3>
              </div>
              <span className="vec-record-state">Published · Scope hashed</span>
            </div>

            <dl className="vec-spec-grid">
              <div className="vec-spec-row">
                <dt>Target function</dt>
                <dd className="vec-mono">{REFERENCE_DIGESTS.target}</dd>
              </div>
              <div className="vec-spec-row">
                <dt>Allowed path</dt>
                <dd className="vec-mono">{REFERENCE_DIGESTS.scopePath}</dd>
              </div>
              <div className="vec-spec-row">
                <dt>Baseline source SHA256</dt>
                <dd className="vec-mono vec-truncate" title={REFERENCE_DIGESTS.baselineSha256}>
                  {REFERENCE_DIGESTS.baselineSha256}
                </dd>
              </div>
              <div className="vec-spec-row">
                <dt>Minimum threshold</dt>
                <dd className="vec-mono">≥ 10.00% aggregate fixed-call gas reduction · zero regressions</dd>
              </div>
              <div className="vec-spec-row">
                <dt>Assigned agent policy</dt>
                <dd>Invite-only pilot · one assigned agent per task · external execution</dd>
              </div>
              <div className="vec-spec-row">
                <dt>Review authority</dt>
                <dd>Two precommitted reviewers · 48-hour post-verdict challenge window</dd>
              </div>
            </dl>
          </div>

          <aside className="vec-product-panel-aside">
            <p className="vec-mono-label">Immutable constraints</p>
            <ul className="vec-aside-list">
              <li>Preserve pure Solidity 0.8.30 ABI and selector signatures.</li>
              <li>
                Retain explicit <code className="vec-inline-code">n &lt;= 1000</code> input bound
                and revert strings.
              </li>
              <li>Reject storage reads, external calls, logs, or unpinned imports.</li>
              <li>Freeze acceptance terms before operator reservation opens.</li>
            </ul>
            <Link href="/workspace" className="vec-inline-link">
              <span>Run this fixture in Workspace</span>
              <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
            </Link>
          </aside>
        </div>
      )}

      {activeTab === 'patch' && (
        <div
          id="panel-product-patch"
          role="tabpanel"
          aria-labelledby="tab-product-patch"
          className="vec-product-panel"
        >
          <div className="vec-product-panel-main">
            <div className="vec-record-header">
              <div>
                <p className="vec-mono-label">Unified Git patch artifact</p>
                <h3 className="vec-record-title">fixtures/reference/optimized.patch</h3>
              </div>
              <span className="vec-record-state">Scope valid · 471 bytes</span>
            </div>

            <pre className="vec-diff-block" aria-label="Unified patch diff for GasTarget.sol">
              <code>
                {REFERENCE_PATCH_DIFF.split('\n').map((line, index) => {
                  const kind = line.startsWith('+') && !line.startsWith('+++')
                    ? 'add'
                    : line.startsWith('-') && !line.startsWith('---')
                      ? 'del'
                      : line.startsWith('@@')
                        ? 'hunk'
                        : 'ctx';
                  return (
                    <span key={index} className={`vec-diff-line vec-diff-line--${kind}`}>
                      {line}
                    </span>
                  );
                })}
              </code>
            </pre>
          </div>

          <aside className="vec-product-panel-aside">
            <p className="vec-mono-label">Artifact commitment</p>
            <dl className="vec-aside-dl">
              <div>
                <dt>Artifact SHA256</dt>
                <dd className="vec-mono vec-break">{REFERENCE_DIGESTS.patchSha256}</dd>
              </div>
              <div>
                <dt>Execution boundary</dt>
                <dd>Agent runs externally; web server never executes submitted code.</dd>
              </div>
              <div>
                <dt>Worker intake check</dt>
                <dd>Unified hunks verified against pinned loop-only AST boundaries.</dd>
              </div>
            </dl>
            <Link href="/workspace?view=tasks" className="vec-inline-link">
              <span>Inspect task submissions</span>
              <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
            </Link>
          </aside>
        </div>
      )}

      {activeTab === 'settlement' && (
        <div
          id="panel-product-settlement"
          role="tabpanel"
          aria-labelledby="tab-product-settlement"
          className="vec-product-panel"
        >
          <div className="vec-product-panel-main">
            <div className="vec-record-header">
              <div>
                <p className="vec-mono-label">Policy-governed settlement</p>
                <h3 className="vec-record-title">VectorEscrow.sol · Base Sepolia</h3>
              </div>
              <span className="vec-record-state">Non-custodial ERC-20</span>
            </div>

            <dl className="vec-spec-grid">
              <div className="vec-spec-row">
                <dt>On-chain state path</dt>
                <dd className="vec-mono">
                  Funded → PendingRelease → Released | Challenged → Resolved
                </dd>
              </div>
              <div className="vec-spec-row">
                <dt>Immutable bindings</dt>
                <dd className="vec-mono">bytes32 taskHash · bytes32 policyHash · uint64 challengePeriod</dd>
              </div>
              <div className="vec-spec-row">
                <dt>Challenge duration</dt>
                <dd className="vec-mono">172,800 seconds (48 hours) after requestRelease()</dd>
              </div>
              <div className="vec-spec-row">
                <dt>Verdict authority</dt>
                <dd>Explicit reviewer decision tied to recorded evidence and disclosed limitations</dd>
              </div>
              <div className="vec-spec-row">
                <dt>Pilot settlement boundary</dt>
                <dd>Testnet tokens validate mechanics only; Vector does not custody user keys</dd>
              </div>
            </dl>
          </div>

          <aside className="vec-product-panel-aside">
            <p className="vec-mono-label">Decision separation</p>
            <p className="vec-aside-copy">
              Passing automated checks qualifies a submission for review; it never unilaterally
              triggers payment. Settlement executes only after declared review and challenge rules
              conclude.
            </p>
            <Link href="/workspace?view=guide" className="vec-inline-link">
              <span>Read pilot review policy</span>
              <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
            </Link>
          </aside>
        </div>
      )}
    </div>
  );
}
