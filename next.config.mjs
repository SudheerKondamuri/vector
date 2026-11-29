/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Next dev can choose another port when 3000 is occupied. Separate compiler
  // output by its actual listener port, and keep production builds independent.
  distDir: process.env.NODE_ENV === 'development'
    ? `.next-dev/${/^\d+$/.test(process.env.PORT || '') ? process.env.PORT : '3000'}`
    : '.next',
  outputFileTracingRoot: process.cwd(),
  poweredByHeader: false,
  async headers() {
    return [{ source: '/(.*)', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ] }];
  },
};

export default nextConfig;
