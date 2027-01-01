/**
 * A page may only load from this server and send to it, so a script that somebody manages to place in it can bring in nothing and carry
 * nothing away by itself. Next.js puts its data into scripts inside the page, so those are allowed: a secret for each of them would mean
 * that no page could be prepared in advance. The development server needs more than this, so it goes without.
 */
const policy = ["default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"].join('; ');

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: process.cwd(),
  // Next 15 minifies tar 8.2.4's `ustar\x0000` template literal into illegal `ustar\000`; keep tar external on Node.
  serverExternalPackages: ["tar"],
  poweredByHeader: false,
  async headers() {
    return [{ source: '/(.*)', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Frame-Options', value: 'DENY' },
      ...(process.env.NODE_ENV === 'production' ? [{ key: 'Content-Security-Policy', value: policy }] : []),
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ] }];
  },
};

export default nextConfig;
