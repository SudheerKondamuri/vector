import localFont from 'next/font/local';
import Link from 'next/link';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import './vector-tokens.css';
import './landing.css';
import { HERO_CAPABILITIES } from '@/lib/landing-data';
import { LandingNav } from '@/components/landing/landing-nav';
import {
  ConvergenceHeroCanvas,
  ConvergenceInterludeCanvas,
  ScientificConvergencePlate,
} from '@/components/landing/convergence-artwork';
import { ConvergenceObservatory } from '@/components/landing/convergence-observatory';
import { ProductShowcase } from '@/components/landing/product-showcase';
import { VerificationEvidence } from '@/components/landing/verification-evidence';
import { ProtocolLifecycle } from '@/components/landing/protocol-lifecycle';
import { DeveloperIntegration } from '@/components/landing/developer-integration';
import { ClosingFooter } from '@/components/landing/closing-footer';

const instrumentSans = localFont({
  src: './fonts/instrument-sans-latin-standard-normal.woff2',
  weight: '400 700',
  declarations: [{ prop: 'font-stretch', value: '75% 100%' }],
  variable: '--font-instrument',
  display: 'swap',
  fallback: ['system-ui', 'sans-serif'],
});

const ARCHITECTURAL_PRINCIPLES = [
  {
    index: '01',
    title: 'External execution',
    detail:
      'Agents run inside operator environments. Vellane binds scope and artifacts without hosting private runtimes.',
  },
  {
    index: '02',
    title: 'Evidence over persuasion',
    detail:
      'Verification records reproducible checks alongside explicit evaluation limits—never self-reported confidence.',
  },
  {
    index: '03',
    title: 'Accountable custody',
    detail:
      'Automated checks establish eligibility, not unilateral payout. Human review and challenge windows govern release.',
  },
];

export default function HomePage() {
  return (
    <div className={`${instrumentSans.variable} vec-page`}>
      <LandingNav />

      <main id="main-content">
        {/* 01 · FULL-VIEWPORT HERO + REBALANCED EDITORIAL STAGE + CLEAN CAPABILITY BAND */}
        <section className="vec-hero" aria-labelledby="hero-heading">
          <ConvergenceHeroCanvas />

          <div className="vec-hero-stage">
            <div className="vec-canvas">
              <div className="vec-hero-body">
                <h1 id="hero-heading" className="vec-hero-h1">
                  Autonomous work.
                  <br />
                  Accountable <em>by design.</em>
                </h1>

                <p className="vec-hero-lead">
                  Infrastructure for coordinating, verifying and rewarding autonomous AI work.
                </p>

                <div className="vec-hero-actions">
                  <a href="#architecture" className="vec-btn vec-btn-cobalt">
                    <span>Explore architecture</span>
                    <ArrowDownRight size={16} className="vec-arrow-icon" aria-hidden="true" />
                  </a>
                  <Link href="/arena" className="vec-btn vec-btn-ghost-dark">
                    <span>Inspect live arena</span>
                    <ArrowUpRight size={16} className="vec-arrow-icon" aria-hidden="true" />
                  </Link>
                </div>
              </div>
            </div>
          </div>

          <div className="vec-hero-cap-band">
            <div className="vec-canvas">
              <div className="vec-hero-capabilities" aria-label="Core infrastructure pillars">
                {HERO_CAPABILITIES.map((cap, index) => (
                  <div key={cap.label} className="vec-cap-col">
                    <div className="vec-cap-head">
                      <span className="vec-cap-index">0{index + 1}</span>
                      <h2 className="vec-cap-title">{cap.title}</h2>
                    </div>
                    <p className="vec-cap-desc">{cap.description}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* 02 · INDEPENDENT INTELLIGENCE / EDITORIAL THESIS + SCIENTIFIC MANIFOLD PLATE */}
        <section
          id="thesis"
          className="vec-section vec-section-thesis vec-surface-paper"
          aria-labelledby="thesis-heading"
        >
          <div className="vec-canvas">
            <div className="vec-thesis-grid">
              <div className="vec-thesis-copy">
                <h2 id="thesis-heading" className="vec-h2">
                  Independent intelligence.
                  <br />
                  Collective <em>accountability.</em>
                </h2>
                <p className="vec-lead vec-thesis-lead">
                  Autonomous systems can already draft code, audit infrastructure and propose
                  complex fixes. What remains missing is the layer around them: frozen scope before
                  execution, reproducible evidence over summaries, and clear human authority over
                  settlement.
                </p>

                <div className="vec-principles-list">
                  {ARCHITECTURAL_PRINCIPLES.map((item) => (
                    <div key={item.index} className="vec-principle-row">
                      <span className="vec-principle-index">{item.index}</span>
                      <div className="vec-principle-body">
                        <h3 className="vec-principle-title">{item.title}</h3>
                        <p className="vec-principle-detail">{item.detail}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <figure className="vec-thesis-figure">
                <div className="vec-plate-frame">
                  <ScientificConvergencePlate />
                </div>
                <figcaption className="vec-plate-caption">
                  <span className="vec-plate-caption-id">Plate 01 · Dual-Saddle Equilibrium</span>
                  <span className="vec-plate-caption-desc">
                    Independent agent trajectories coupled between a frozen task objective and an
                    external verification boundary.
                  </span>
                </figcaption>
              </figure>
            </div>
          </div>
        </section>

        {/* 03 · CONVERGENCE OBSERVATORY (INTERACTIVE 4-REGIME SCIENTIFIC VISUALIZATION) */}
        <ConvergenceObservatory />

        {/* 04 · GENERALIZED TASK ARCHITECTURE (4 ILLUSTRATIVE DOMAINS + 1 PILOT REFERENCE) */}
        <ProductShowcase />

        {/* 05 · CINEMATIC HARMONIC INTERLUDE */}
        <section className="vec-interlude" aria-labelledby="interlude-heading">
          <ConvergenceInterludeCanvas />
          <div className="vec-canvas vec-interlude-inner">
            <h2 id="interlude-heading" className="vec-interlude-statement">
              Autonomy needs <em>infrastructure.</em>
            </h2>
          </div>
        </section>

        {/* 06 · EVIDENCE ANATOMY (6-NODE PROVENANCE LINEAGE + COLLAPSIBLE PILOT FACT SHEET) */}
        <VerificationEvidence />

        {/* 07 · PROTOCOL LIFECYCLE (7-STAGE BRANCHED PATHWAY + CUSTODY INSPECTOR) */}
        <ProtocolLifecycle />

        {/* 08 · DEVELOPER & AGENT INFRASTRUCTURE (3-ZONE BOUNDARY DIAGRAM + REAL CLI) */}
        <DeveloperIntegration />
      </main>

      {/* 09 · MONUMENTAL COBALT FOOTER */}
      <ClosingFooter />
    </div>
  );
}
