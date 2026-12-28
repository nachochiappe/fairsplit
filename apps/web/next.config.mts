import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';
import { resolveMcpDestination } from './mcp-destination.ts';
import { createSecurityHeaders } from './security-headers.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  reactStrictMode: true,
  poweredByHeader: false,
  outputFileTracingRoot: path.join(__dirname, '../../'),
  async rewrites() {
    return [
      {
        source: '/mcp',
        destination: resolveMcpDestination({
          isDevelopment: process.env.NODE_ENV !== 'production',
          configuredUrl: process.env.FAIRSPLIT_MCP_URL,
        }),
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: createSecurityHeaders({
          isDevelopment: process.env.NODE_ENV !== 'production',
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
        }),
      },
    ];
  },
};

export default nextConfig;
