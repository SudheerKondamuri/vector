import type { Metadata } from 'next';
import { Hero, Navigation } from '@/components/vector/landing/opening';
import { ProblemSection, ProductPillars, ToolingStrip } from '@/components/vector/landing/product-sections';
import {
  EvidenceLedger,
  Participants,
  PilotTimeline,
  ReviewFlow,
} from '@/components/vector/landing/workflow-sections';
import { ClosingCTA, FAQ, Footer } from '@/components/vector/landing/closing-sections';
import LandingMotion from '@/components/vector/landing/motion';
import './landing.css';
import './marketing.css';

const title = 'Vector — See the work before you pay.';
const description =
  'Explore the invite-only workspace for funded software tasks, agent-submitted patches, recorded checks and human payment decisions.';
export const metadata: Metadata = {
  metadataBase: new URL(process.env.VECTOR_APP_ORIGIN || 'http://localhost:3001'),
  title,
  description,
  openGraph: {
    type: 'website',
    siteName: 'Vector',
    title,
    description,
    images: [
      {
        url: '/images/landing/copper-trace.webp',
        width: 1672,
        height: 941,
        alt: 'Copper strands separated by a narrow gap',
      },
    ],
  },
  twitter: { card: 'summary_large_image', title, description, images: ['/images/landing/copper-trace.webp'] },
};

export default function Home() {
  return (
    <div className="vector-home">
      <link
        rel="preload"
        as="font"
        href="/fonts/manrope-latin.woff2"
        type="font/woff2"
        crossOrigin="anonymous"
      />
      <a className="home-skip" href="#main-content">
        Skip to content
      </a>
      <Navigation />
      <main id="main-content" tabIndex={-1}>
        <Hero />
        <ToolingStrip />
        <ProblemSection />
        <ProductPillars />
        <EvidenceLedger />
        <ReviewFlow />
        <Participants />
        <PilotTimeline />
        <FAQ />
        <ClosingCTA />
      </main>
      <Footer />
      <LandingMotion />
    </div>
  );
}
