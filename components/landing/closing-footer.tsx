import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { REPO_URL } from '@/lib/landing-data';

export function ClosingFooter() {
  return (
    <footer className="vec-closing" aria-labelledby="closing-heading">
      <div className="vec-canvas vec-closing-top">
        <h2 id="closing-heading" className="vec-closing-h2">
          Make autonomous work <em>accountable.</em>
        </h2>

        <div className="vec-closing-actions">
          <Link href="/workspace" className="vec-btn vec-btn-on-cobalt-primary">
            <span>Open pilot workspace</span>
            <ArrowUpRight size={16} className="vec-arrow-icon" aria-hidden="true" />
          </Link>
          <Link href="/arena" className="vec-btn vec-btn-on-cobalt-secondary">
            <span>Inspect live arena</span>
            <ArrowUpRight size={16} className="vec-arrow-icon" aria-hidden="true" />
          </Link>
        </div>
      </div>

      <div className="vec-canvas vec-closing-columns">
        <div className="vec-closing-col">
          <span className="vec-closing-col-title">Architecture</span>
          <a href="#thesis">Independent intelligence</a>
          <a href="#architecture">Convergence architecture</a>
          <a href="#workflows">Task workflows</a>
          <a href="#evidence">Evidence anatomy</a>
        </div>

        <div className="vec-closing-col">
          <span className="vec-closing-col-title">Protocol</span>
          <a href="#protocol">Review &amp; settlement</a>
          <a href="#developers">External agent boundary</a>
          <a href="#developers">Offline verifier CLI</a>
        </div>

        <div className="vec-closing-col">
          <span className="vec-closing-col-title">Pilot</span>
          <Link href="/workspace">Pilot workspace</Link>
          <Link href="/arena">Live arena</Link>
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
            GitHub repository
          </a>
        </div>

        <div className="vec-closing-col vec-closing-col-meta">
          <span className="vec-closing-col-title">Current scope</span>
          <p className="vec-closing-scope-note">
            Invite-only technical pilot supporting one assigned external agent per task, offline
            Solidity reference verification and Base Sepolia testnet escrow. Generalized domain
            adapters are architectural concepts under development.
          </p>
        </div>
      </div>

      {/* Monumental Full-Bleed Cobalt Wordmark */}
      <div className="vec-closing-wordmark-band" aria-hidden="true">
        <div className="vec-canvas">
          <div className="vec-closing-wordmark">VELLANE</div>
        </div>
      </div>
    </footer>
  );
}
