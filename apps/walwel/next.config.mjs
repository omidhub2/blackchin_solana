import path from 'node:path';
const api = process.env.WALWEL_API_URL || 'http://127.0.0.1:3102';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(api))
    throw new Error('Walwel API must be a private loopback service');
export default {
    turbopack: { root: path.resolve(import.meta.dirname,'../..') },
    experimental: { cpus: 1 },
    poweredByHeader: false,
    async rewrites() { return [{ source: '/api/walwel/:path*', destination: `${api}/api/walwel/:path*` }]; },
    async headers() {
        return [{ source: '/:path*', headers: [
                    { key: 'X-Content-Type-Options', value: 'nosniff' },
                    { key: 'X-Frame-Options', value: 'DENY' },
                    { key: 'Referrer-Policy', value: 'no-referrer' },
                    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }
                ] }];
    }
};
