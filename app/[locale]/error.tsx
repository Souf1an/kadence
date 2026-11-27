"use client";

import { useTranslations } from "next-intl";

// Error boundary for the locale segment (Next 16: `retry` re-fetches and re-renders the segment).
// Shows no error details (they can contain query text); the digest lets the owner match server logs.
export default function ErrorPage({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const t = useTranslations("System");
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
