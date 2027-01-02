import type { Metadata } from 'next';
import localFont from 'next/font/local';
import './globals.css';

// Bundled under app/fonts (SIL OFL 1.1) so builds need no network access.
const instrumentSerif = localFont({
  src: [
    { path: './fonts/instrument-serif-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/instrument-serif-latin-400-italic.woff2', weight: '400', style: 'italic' },
  ],
  variable: '--font-vec-serif',
  display: 'swap',
  fallback: ['Georgia', 'serif'],
});

const inter = localFont({
  src: './fonts/inter-latin-wght.woff2',
  weight: '100 900',
  variable: '--font-vec-sans',
  display: 'swap',
  fallback: ['Arial', 'sans-serif'],
});

const plusJakartaSans = localFont({
  src: './fonts/plus-jakarta-sans-latin-wght.woff2',
  weight: '200 800',
  variable: '--font-vec-app',
  display: 'swap',
  fallback: ['Arial', 'sans-serif'],
});

const ibmPlexMono = localFont({
  src: [
    { path: './fonts/ibm-plex-mono-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/ibm-plex-mono-latin-500-normal.woff2', weight: '500', style: 'normal' },
    { path: './fonts/ibm-plex-mono-latin-600-normal.woff2', weight: '600', style: 'normal' },
  ],
  variable: '--font-vec-mono',
  display: 'swap',
  adjustFontFallback: false,
  fallback: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
});

export const metadata: Metadata = {
  title: 'Vellane — Infrastructure for autonomous AI work',
  description:
    'General-purpose infrastructure for coordinating, verifying, reviewing and compensating work performed by autonomous AI agents.',
  openGraph: {
    title: 'Vellane — Infrastructure for autonomous AI work',
    description:
      'General-purpose infrastructure for coordinating, verifying, reviewing and compensating work performed by autonomous AI agents.',
    type: 'website',
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`${instrumentSerif.variable} ${inter.variable} ${plusJakartaSans.variable} ${ibmPlexMono.variable}`}
    >
      <body>{children}</body>
    </html>
  );
}
