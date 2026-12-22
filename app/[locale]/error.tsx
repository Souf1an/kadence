"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { RETRY_PAUSES_MS } from "@/lib/live-channel";

// Kept outside the component: a retry that fails mounts the screen again.
let attempts = 0;
let lastAttempt = 0;

// Error boundary for the locale segment (Next 16: `retry` re-fetches and re-renders the segment).
// Retries by itself (growing pauses, at most 30 s, and at once when the network returns), only when the
// server answers, so the page is never replaced by the browser's own error page.
// Shows no error details (they can contain query text); the digest lets the owner match server logs.
export default function ErrorPage({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const t = useTranslations("System");
  const retryRef = useRef(retry);
  useEffect(() => {
    retryRef.current = retry;
  }, [retry]);
  useEffect(() => {
    let timer: number | undefined;
    let stopped = false;
    const schedule = () => {
      window.clearTimeout(timer);
      if (Date.now() - lastAttempt > 60_000) attempts = 0;
      timer = window.setTimeout(attempt, RETRY_PAUSES_MS[Math.min(attempts, RETRY_PAUSES_MS.length - 1)]);
    };
    const attempt = async () => {
      window.clearTimeout(timer);
      attempts++;
      lastAttempt = Date.now();
      const reachable = navigator.onLine && (await fetch(window.location.href, { method: "HEAD", cache: "no-store" }).then((res) => res.ok, () => false));
      if (stopped) return;
      if (reachable) retryRef.current();
      schedule();
    };
    const now = () => {
      if (!document.hidden) void attempt();
    };
    window.addEventListener("online", now);
    document.addEventListener("visibilitychange", now);
    schedule();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.removeEventListener("online", now);
      document.removeEventListener("visibilitychange", now);
    };
  }, []);
  return (
    <main className="mx-auto max-w-md px-4 py-16">
      <div role="alert" className="glass p-6 text-center">
        <h1 className="text-2xl font-bold">{t("errorTitle")}</h1>
        <p className="mt-2 text-muted">{t("errorBody")}</p>
        {error.digest && (
          <p className="mt-2 text-xs text-muted" dir="ltr">
            {error.digest}
          </p>
        )}
        <button type="button" className="btn btn-primary mt-6" onClick={() => retry()}>
          {t("retry")}
        </button>
      </div>
    </main>
  );
}
