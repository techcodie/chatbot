import type { NextConfig } from 'next';

/** Everything the browser asks of the API goes through this origin, as it would behind nginx in production. */
const api = process.env.SUTRA_API_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? 4801}`;

const nextConfig: NextConfig = {
  transpilePackages: ['@sutra/shared'],
  poweredByHeader: false,
  reactStrictMode: true,
  // Keep generated helper files out of the repository.
  agentRules: false,
  devIndicators: false,
  experimental: { agentUpgrade: false },
  async rewrites() {
    return {
      beforeFiles: [
        { source: '/api/:path*', destination: `${api}/api/:path*` },
        { source: '/v1/:path*', destination: `${api}/v1/:path*` },
        { source: '/widget.js', destination: `${api}/widget.js` },
        { source: '/docs', destination: `${api}/docs` },
        { source: '/docs/:path*', destination: `${api}/docs/:path*` },
        { source: '/healthz', destination: `${api}/healthz` },
        { source: '/readyz', destination: `${api}/readyz` },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'microphone=(self), camera=(), geolocation=()' },
        ],
      },
      { source: '/app/:path*', headers: [{ key: 'X-Frame-Options', value: 'SAMEORIGIN' }] },
    ];
  },
};

export default nextConfig;
