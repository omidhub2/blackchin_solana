import type { NextConfig } from 'next';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = process.env.BLACKCHIN_API_URL ?? 'http://127.0.0.1:3000';
const reviewBackend=process.env.AUTHORITY_REVIEW_API_URL??'http://127.0.0.1:3002';
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(reviewBackend))throw new Error('Review backend must be local');
const root = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  turbopack: { root: path.resolve(root,'../..') },
  async rewrites() {
    return [
      {source:'/api/v1/dashboard/auth/:path*',destination:`${reviewBackend}/api/v1/dashboard/auth/:path*`},
      {source:'/api/v1/dashboard/independent-approvals/:path*',destination:`${reviewBackend}/api/v1/dashboard/independent-approvals/:path*`},
      {source:'/api/v1/dashboard/evm-review/:path*',destination:`${reviewBackend}/api/v1/dashboard/evm-review/:path*`},
      {source:'/api/v1/dashboard/ton-review/:path*',destination:`${reviewBackend}/api/v1/dashboard/ton-review/:path*`},
      {
        source: '/api/v1/dashboard/:path*',
        destination: `${backend}/api/v1/dashboard/:path*`
      }
    ];
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }
        ]
      }
    ];
  }
};

export default nextConfig;
