"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { advanceOrder } from "@/lib/advance-order";

type Props = { slug: string; orderId: string; from: string; label: string };

export function AdvanceButton({ slug, orderId, from, label }: Props) {
  const tErr = useTranslations("Errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="mt-3">
      <button
        className="w-full rounded-lg bg-black px-3 py-2 text-white disabled:opacity-50"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await advanceOrder(slug, orderId, from);
            if (result.ok) {
              setError(null);
            } else if (result.error === "ALREADY_MOVED") {
              // Someone else already moved this order: just show the current board.
              setError(null);
              router.refresh();
            } else {
              // Nothing changed (the whole step rolled back): safe to tap again.
              setError(tErr(result.error));
            }
          })
        }
      >
        {pending ? "…" : label}
      </button>
      {error && (
        <p role="alert" className="mt-1 text-sm text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
