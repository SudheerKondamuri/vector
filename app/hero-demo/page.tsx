import type { Metadata } from 'next';
import HeroDemo from '@/components/vector/hero-demo/hero-demo';
import { SHOW_TAGLINE, VECTOR_DESCRIPTION, VECTOR_TAGLINE } from '@/components/vector/hero-demo/content';

export const metadata: Metadata = {
  title: SHOW_TAGLINE ? `Vector — ${VECTOR_TAGLINE}` : 'Vector',
  description: VECTOR_DESCRIPTION,
  icons: { icon: '/hero-demo/icon.svg' },
};

export default HeroDemo;
