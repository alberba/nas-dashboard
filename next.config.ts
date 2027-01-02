import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  poweredByHeader: false,
  // Only for Checks: the image that is deployed is always compiled from scratch.
  experimental: {
    turbopackFileSystemCacheForBuild: process.env.HUB_BUILD_CACHE === "1",
  },
  // Checks runs `typecheck` on its own; repeating it in every build is time lost.
  typescript: { ignoreBuildErrors: process.env.HUB_SKIP_BUILD_TYPES === "1" },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          { key: "Strict-Transport-Security", value: "max-age=15552000" },
        ],
      },
      {
        source: "/api/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "default-src 'none'; frame-ancestors 'none'",
          },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        // CSS Modules stay with Turbopack's native loader; routing them
        // through Tailwind turns them into global CSS with unscoped names.
        condition: { not: { path: /\.module\.css$/ } },
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
