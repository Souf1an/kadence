import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import createNextIntlPlugin from "next-intl/plugin";

// Security headers on every route (pre-launch review F2). The CSP has ONLY frame-ancestors on purpose:
// a script-src policy would need a nonce or hash for the inline theme script (HANDOFF, CSP rule).
// HSTS is not set here: Vercel adds it on its own domains and on custom domains (docs, "Encryption").
const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];
// Capability URLs (invite token, table code) send no Referer at all. Listed AFTER the global rule: when
// two rules set the same key, the last one wins (Next.js docs, next.config.js "headers").
const NO_REFERRER = [{ key: "Referrer-Policy", value: "no-referrer" }];
const CAPABILITY_PATHS = ["/invite/:path*", "/:locale(en|fr|ar)/invite/:path*", "/r/:path*", "/:locale(en|fr|ar)/r/:path*"];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      ...CAPABILITY_PATHS.map((source) => ({ source, headers: NO_REFERRER })),
    ];
  },
  experimental: {
    agentFeedback: false,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};
const withNextIntl = createNextIntlPlugin();

// NEXT_PUBLIC_ variables are inlined into the browser bundle at build time, so a
// missing one would silently ship as `undefined`. Fail the production build instead.
const BUILD_TIME_PUBLIC_VARS = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"];

export default function config(phase: string): NextConfig {
  if (phase === PHASE_PRODUCTION_BUILD) {
    const missing = BUILD_TIME_PUBLIC_VARS.filter((name) => !process.env[name]?.trim());
    if (missing.length > 0) {
      throw new Error(
        `Missing build-time environment variable(s): ${missing.join(", ")}. ` +
          "Set them before building (see .env.example and DEPLOY.md).",
      );
    }
  }
  return withNextIntl(nextConfig);
}
