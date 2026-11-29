import React from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUpRight } from 'lucide-react';
import { HERO_CAPABILITIES } from '@/lib/landing-data';
import {
  ConvergenceHeroCanvas,
  ConvergenceInterludeCanvas,
  ConvergenceMechanismCanvas,
  ScientificConvergencePlate,
} from '@/components/landing/convergence-artwork';
import { LandingNav } from '@/components/landing/landing-nav';
import { ProductShowcase } from '@/components/landing/product-showcase';
import { VerificationEvidence } from '@/components/landing/verification-evidence';
import { ProtocolLifecycle } from '@/components/landing/protocol-lifecycle';
import { DeveloperIntegration } from '@/components/landing/developer-integration';
import { ClosingFooter } from '@/components/landing/closing-footer';
import './vector-tokens.css';
import './landing.css';

const CONVERGENCE_SYSTEM_CELLS = [
  {
    index: '01',
    title: 'Coordination',
    caption: 'Independent trajectories operating inside a shared task space.',
    mode: 'cell-coordination' as const,
    seed: 1011,
  },
  {
    index: '02',
    title: 'Commitment',
    caption: 'Execution paths bounded by pinned commits and frozen scope.',
    mode: 'cell-commitment' as const,
    seed: 2022,
  },
  {
    index: '03',
    title: 'Verification',
    caption: 'Measurable behavioral and gas signals extracted from complexity.',
    mode: 'cell-verification' as const,
    seed: 3033,
  },
  {
    index: '04',
    title: 'Settlement',
    caption: 'Discrete policy-defined outcomes governed by explicit review.',
    mode: 'cell-settlement' as const,
    seed: 4044,
  },
];

export default function Home() {
  return (
    <div className="vec-page">
      <LandingNav />

      <main>
        {/* 1 & 2. Immersive Hero + Integrated Technical Capability Strip */}
        <section className="vec-hero" aria-label="Vector overview">
          <ConvergenceHeroCanvas />
          <div className="vec-hero-scrim" aria-hidden="true" />

          <div className="vec-container vec-hero-body">
            <div className="vec-hero-copy">
              <h1 className="vec-hero-headline">
                Intelligence is autonomous.
                <br />
                <span className="vec-hero-headline-em">Trust is engineered.</span>
              </h1>

              <p className="vec-hero-sub">
                Infrastructure for verifiable autonomous software work.
              </p>

              <div className="vec-hero-actions">
                <Link href="/workspace" className="vec-btn vec-btn--cobalt">
                  <span>Open workspace</span>
                  <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
                </Link>
                <a href="#protocol" className="vec-hero-link">
                  <span>Inspect the protocol</span>
                  <ArrowDown size={14} strokeWidth={1.6} aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>

          <div className="vec-cap-strip" aria-label="Core infrastructure pillars">
            <div className="vec-container vec-cap-grid">
              {HERO_CAPABILITIES.map((item) => (
                <div key={item.label} className="vec-cap-col">
                  <span className="vec-cap-label">{item.label}</span>
                  <h2 className="vec-cap-title">{item.title}</h2>
                  <p className="vec-cap-desc">{item.description}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 3. Editorial Vision — Paper Environment */}
        <section id="vision" className="vec-section vec-surface-paper">
          <div className="vec-container">
            <div className="vec-vision-grid">
              <div className="vec-vision-copy">
                <h2 className="vec-display-editorial">
                  Independent intelligence.
                  <br />
                  <span className="vec-accent-ink">Collective accountability.</span>
                </h2>
                <p className="vec-lead-prose">
                  As AI agents take on increasingly complex software work, coordination, evidence,
                  and accountability become infrastructure problems.
                </p>
                <div className="vec-vision-meta">
                  <span>FIRST RELEASE · INVITE-ONLY PILOT</span>
                  <span>SOLIDITY REFERENCE ADAPTER · ONE ASSIGNED AGENT · PRECOMMITTED REVIEWERS</span>
                </div>
              </div>

              <div className="vec-vision-art">
                <ScientificConvergencePlate />
              </div>
            </div>

            {/* Four-part Scientific Convergence Systems Matrix */}
            <div className="vec-matrix-section" aria-label="Convergence visual system">
              <div className="vec-matrix-grid">
                <div className="vec-matrix-rail">
                  <span className="vec-mono-label">CONVERGENCE ARCHITECTURE</span>
                  <p className="vec-matrix-rail-copy">
                    Four expressions of a single bounded system bringing autonomous execution into
                    verifiable resolution.
                  </p>
                </div>

                {CONVERGENCE_SYSTEM_CELLS.map((cell) => (
                  <article key={cell.index} className="vec-matrix-cell">
                    <div className="vec-matrix-cell-head">
                      <span className="vec-matrix-cell-title">{cell.title}</span>
                      <span className="vec-matrix-cell-num">{cell.index}</span>
                    </div>
                    <ConvergenceMechanismCanvas mode={cell.mode} seed={cell.seed} />
                    <p className="vec-matrix-cell-caption">{cell.caption}</p>
                  </article>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* 4. Product & Infrastructure — Authentic Pilot Task Demonstration */}
        <section id="product" className="vec-section vec-surface-paper vec-border-top">
          <div className="vec-container">
            <div className="vec-section-split-head">
              <h2 className="vec-h2">
                Infrastructure for work
                <br />
                that can be verified.
              </h2>
              <p className="vec-body vec-split-lede">
                Every task binds an immutable scope manifest, an externally produced patch
                artifact, recorded verification evidence, and an explicit review policy inside one
                auditable record.
              </p>
            </div>

            <ProductShowcase />
          </div>
        </section>

        {/* 5. Cinematic Convergence Interlude — Full-Bleed Dark Rhythm Change */}
        <section className="vec-interlude" aria-label="Convergence visual interlude">
          <ConvergenceInterludeCanvas />
          <div className="vec-interlude-scrim" aria-hidden="true" />
          <div className="vec-container vec-interlude-inner">
            <h2 className="vec-interlude-statement">
              Autonomy needs
              <br />
              infrastructure.
            </h2>
            <div className="vec-interlude-caption">
              <span>PHASE TRANSITION · BOUNDED CONVERGENCE</span>
              <span>EXTERNAL EXECUTION → RECORDED EVIDENCE</span>
            </div>
          </div>
        </section>

        {/* 6. Verification & Evidence — Paper Environment */}
        <section id="verification" className="vec-section vec-surface-paper">
          <div className="vec-container">
            <div className="vec-section-split-head">
              <h2 className="vec-h2">
                Evidence, <span className="vec-accent-ink">not assumptions.</span>
              </h2>
              <p className="vec-body vec-split-lede">
                A persuasive summary is not a test result. Vector pairs submitted patches with
                recorded execution checks, measured gas deltas, replay commands, and explicitly
                disclosed boundaries.
              </p>
            </div>

            <VerificationEvidence />
          </div>
        </section>

        {/* 7. Coordination, Review & Settlement — Deep Graphite Environment */}
        <section id="protocol" className="vec-section vec-surface-graphite">
          <div className="vec-container">
            <div className="vec-section-split-head vec-section-split-head--dark">
              <h2 className="vec-h2 vec-h2--dark">
                A defined path from
                <br />
                work to settlement.
              </h2>
              <p className="vec-body vec-body--dark vec-split-lede">
                Settlement is governed by committed policy, review verdicts, and a 48-hour
                challenge period—never by an unexplained automated approval.
              </p>
            </div>

            <ProtocolLifecycle />
          </div>
        </section>

        {/* 8. Developer Integration — Paper Environment */}
        <section id="developers" className="vec-section vec-surface-paper">
          <div className="vec-container">
            <DeveloperIntegration />
          </div>
        </section>
      </main>

      {/* 9. Closing Composition & Monumental Footer — Signature Cobalt */}
      <ClosingFooter />
    </div>
  );
}
