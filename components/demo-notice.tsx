"use client";

import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

// The landing page's demo sign-in notice (?demo=unavailable or ?demo=busy, set by /api/demo-login).
// A client component so the landing page itself stays prerendered (reading searchParams on the
// server would make it dynamic). Must sit inside <Suspense>. The alert is inserted after hydration,
// which is when screen readers reliably announce role="alert". Text, not color, carries the meaning.
export function DemoNotice() {
  const t = useTranslations("Landing");
  const reason = useSearchParams().get("demo");
  if (reason !== "unavailable" && reason !== "busy") return null;
  return (
    <p role="alert" className="alert alert-warning text-sm font-medium">
      {reason === "busy" ? t("noticeBusy") : t("noticeUnavailable")}
    </p>
  );
}
