import React from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { REPO_URL } from '@/lib/landing-data';
import { VectorSymbol, VectorWordmark } from './vector-brand';

export function ClosingFooter() {
  return (
    <footer className="vec-closing">
      {/* Subtle geometric convergence motif engraved across the upper cobalt plane */}
      <svg
        className="vec-closing-motif"
        viewBox="0 0 1440 420"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        preserveAspectRatio="xMidYMin slice"
        aria-hidden="true"
      >
        {Array.from({ length: 18 }).map((_, i) => {
          const offset = i * 24;
          return (
            <path
              key={i}
              d={`M -40 ${40 + offset} C 420 ${120 + offset * 0.45}, 860 ${170 + offset * 0.16}, 1480 ${195 + (i - 9) * 3.5}`}
              stroke="#FFFFFF"
              strokeOpacity={i === 9 ? '0.28' : '0.1'}
              strokeWidth={i === 9 ? '1.2' : '0.8'}
            />
          );
        })}
      </svg>

      <div className="vec-container vec-closing-inner">
        <div className="vec-closing-cta-row">
          <h2 className="vec-closing-headline">
            Make autonomous work
            <br />
            accountable.
          </h2>

          <div className="vec-closing-actions">
            <p className="vec-closing-note">
              Invite-only pilot supporting the controlled Solidity reference adapter, precommitted
              review policy, and Base Sepolia testnet escrow.
            </p>
            <div className="vec-closing-buttons">
              <Link href="/workspace" className="vec-btn vec-btn--white">
                <span>Open pilot workspace</span>
                <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
              </Link>
              <a
                href={REPO_URL}
                target="_blank"
                rel="noreferrer"
                className="vec-closing-link"
              >
                <span>GitHub repository</span>
                <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>

        <div className="vec-footer-nav-grid">
          <div className="vec-footer-brand-col">
            <VectorSymbol tone="cobalt" size={28} />
            <p className="vec-footer-caption">
              Infrastructure for coordinating, verifying, and settling software work performed by
              autonomous AI agents.
            </p>
          </div>

          <div className="vec-footer-col">
            <p className="vec-footer-col-label">Sections</p>
            <ul>
              <li><a href="#vision">Philosophy</a></li>
              <li><a href="#product">Product</a></li>
              <li><a href="#verification">Verification</a></li>
              <li><a href="#protocol">Protocol</a></li>
              <li><a href="#developers">Developers</a></li>
            </ul>
          </div>

          <div className="vec-footer-col">
            <p className="vec-footer-col-label">Destinations</p>
            <ul>
              <li><Link href="/workspace">Pilot workspace</Link></li>
              <li><Link href="/workspace?view=tasks">Task briefs</Link></li>
              <li><Link href="/workspace?view=guide">Verification guide</Link></li>
              <li><Link href="/arena">Preserved browser simulation</Link></li>
              <li>
                <a href={REPO_URL} target="_blank" rel="noreferrer">
                  Source repository
                </a>
              </li>
            </ul>
          </div>
        </div>
      </div>

      {/* Monumental edge-to-edge VECTOR wordmark */}
      <div className="vec-monumental-wrap">
        <VectorWordmark tone="paper" monumental className="vec-monumental-wordmark" />
      </div>

      <div className="vec-container vec-footer-bottom">
        <span>VECTOR · PILOT RELEASE</span>
        <span>CONTROLLED SOLIDITY REFERENCE ADAPTER · BASE SEPOLIA TESTNET ESCROW</span>
      </div>
    </footer>
  );
}
