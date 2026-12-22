"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { advanceOrder } from "@/lib/advance-order";
import { Stamp } from "@/components/stamp";

// The next step's icon in the button's stamp: start preparing (flame), mark ready (check), mark served (two checks).
const NEXT_ICON: Record<string, readonly string[]> = {
  PENDING: ["M12 3c1 3 4.5 5 4.5 9.5a4.5 4.5 0 0 1-9 0c0-2.2 1-3.6 2.2-4.7 0 2 1 3.2 2.3 3.2 0-3.2-1-5.2 0-8z"],
  PREPARING: ["M5 12.5l4.5 4.5L19 7.5"],
  READY: ["M2.5 12.5 6.5 16.5 15 8", "M10.5 16 11 16.5 21.5 7"],
};

type Props = { slug: string; orderId: string; from: string; label: string };

export function AdvanceButton({ slug, orderId, from, label }: Props) {
  const tErr = useTranslations("Errors");
  const t = useTranslations("Kitchen");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="mt-3">
      <button
        className="btn btn-primary w-full"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            // No answer at all (no network, server down): say so. Without this it becomes the error screen.
            const result = await advanceOrder(slug, orderId, from).catch(() => null);
            if (!result) {
              setError(t("actionFailed"));
            } else if (result.ok) {
              setError(null);
            } else if (result.error === "ALREADY_MOVED") {
              // Someone else already moved this order: just show the current board.
              setError(null);
              router.refresh();
            } else {
              // Nothing changed (the whole step rolled back): safe to tap again.
              setError(result.error === "SERVER_ERROR" ? t("actionFailed") : tErr(result.error));
            }
          })
        }
      >
        <span>{pending ? "…" : label}</span>
        {NEXT_ICON[from] && <Stamp paths={NEXT_ICON[from]} />}
      </button>
      {error && (
        <p role="alert" className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
