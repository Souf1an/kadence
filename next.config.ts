import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  /* config options here */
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
