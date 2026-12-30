import type { NextConfig } from "next";
const config: NextConfig = {
  basePath:process.env.FRONT_BASE_PATH||"",
  experimental:{cpus:1},
  poweredByHeader: false,
  async redirects(){return process.env.FRONT_BASE_PATH?[]:[{source:"/",has:[{type:"host" as const,value:"127.0.0.1"}],destination:"http://localhost:3200/",permanent:false}]},
  async rewrites(){return [{source:"/api/exchange/:path*",destination:"http://127.0.0.1:3152/api/exchange/:path*"}]},
  output: "standalone",
  outputFileTracingRoot:process.cwd(),
  turbopack:{root:process.cwd()},
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
};
export default config;
