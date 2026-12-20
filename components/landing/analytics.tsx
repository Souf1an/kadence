"use client";

import { Analytics } from "@vercel/analytics/next";
import { landingOnly } from "@/lib/analytics-filter";

// Vercel Web Analytics, rendered by the landing page only and only in Vercel's production environment
// (app/[locale]/page.tsx). Page views only, no custom events. The paths are pinned to Vercel's own
// /_vercel/insights: same origin, and outside proxy.ts's matcher (the package's default since v2 is a
// per-build random path, which the locale proxy could redirect).
export function LandingAnalytics() {
  return (
    <Analytics
      beforeSend={landingOnly}
      scriptSrc="/_vercel/insights/script.js"
      viewEndpoint="/_vercel/insights/view"
      eventEndpoint="/_vercel/insights/event"
      sessionEndpoint="/_vercel/insights/session"
    />
  );
}
