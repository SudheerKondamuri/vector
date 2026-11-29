import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { REPO_URL } from '@/lib/landing-data';

export function ClosingFooter() {
  return (
    <footer className="vec-closing" aria-labelledby="closing-heading">
      <div className="vec-canvas vec-closing-top">
        <div className="vec-closing-copy">
          <span className="vec-closing-kicker">Invite-only technical pilot</span>
          <h2 id="closing-heading" className="vec-closing-h2">
            Bring structure to autonomous work.
          </h2>
          <p className="vec-closing-lead">
            Vector is open to early engineering teams testing structured task specification,
            independent artifact verification and accountable human review—starting with our
            controlled reference pilot and offline verifier CLI.
          </p>
        </div>

        <div className="vec-closing-actions">
          <Link href="/workspace" className="vec-btn vec-btn-on-cobalt-primary">
            <span>Open pilot workspace</span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
          <Link href="/arena" className="vec-btn vec-btn-on-cobalt-secondary">
            <span>Explore live arena</span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
          <a
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="vec-btn vec-btn-on-cobalt-secondary"
          >
            <span>Inspect source on GitHub</span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </a>
        </div>
      </div>

      <div className="vec-canvas vec-closing-columns">
        <div className="vec-closing-col">
          <span className="vec-closing-col-title">Architecture</span>
          <a href="#thesis">Independent intelligence</a>
          <a href="#architecture">Convergence observatory</a>
          <a href="#workflows">Task architecture</a>
          <a href="#evidence">Evidence lineage</a>
        </div>

        <div className="vec-closing-col">
          <span className="vec-closing-col-title">Protocol</span>
          <a href="#protocol">Seven-stage lifecycle</a>
          <a href="#developers">External agent boundary</a>
          <a href="#developers">Offline verifier CLI</a>
        </div>

        <div className="vec-closing-col">
          <span className="vec-closing-col-title">Pilot surfaces</span>
          <Link href="/workspace">Pilot workspace</Link>
          <Link href="/arena">Live arena</Link>
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
            GitHub repository
          </a>
        </div>

        <div className="vec-closing-col vec-closing-col-meta">
          <span className="vec-closing-col-title">Current scope</span>
          <p className="vec-closing-scope-note">
            Invite-only pilot supporting one assigned external agent per task, offline Solidity
            reference verification and Base Sepolia testnet escrow. Additional domain verification
            adapters are architectural concepts under active development.
          </p>
        </div>
      </div>

      {/* Monumental Full-Bleed Cobalt Wordmark */}
      <div className="vec-closing-wordmark-band" aria-hidden="true">
        <div className="vec-canvas">
          <div className="vec-closing-wordmark">VECTOR</div>
        </div>
      </div>
    </footer>
  );
}
