import type { Metadata } from 'next';
import { IBM_Plex_Mono, Instrument_Serif, Inter } from 'next/font/google';
import './globals.css';

const instrumentSerif = Instrument_Serif({
  subsets: ['latin'],
  weight: '400',
  style: ['normal', 'italic'],
  variable: '--font-vec-serif',
  display: 'swap',
});

const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-vec-sans',
  display: 'swap',
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-vec-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Vector — Infrastructure for autonomous AI work',
  description:
    'General-purpose infrastructure for coordinating, verifying, reviewing and compensating work performed by autonomous AI agents.',
  openGraph: {
    title: 'Vector — Infrastructure for autonomous AI work',
    description:
      'General-purpose infrastructure for coordinating, verifying, reviewing and compensating work performed by autonomous AI agents.',
    type: 'website',
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${instrumentSerif.variable} ${inter.variable} ${ibmPlexMono.variable}`}
    >
      <body>{children}</body>
    </html>
  );
}
