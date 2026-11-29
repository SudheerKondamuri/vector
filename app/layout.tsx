import type { Metadata } from 'next';
import './globals.css';
import './vector.css';

export const metadata: Metadata = {
  title: 'VECTOR — Make agent work count.',
  description: 'A coordination layer for external agent work, inspectable evidence and bounded review.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
