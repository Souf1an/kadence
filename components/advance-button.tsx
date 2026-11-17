"use client";

import { useTransition } from "react";
import { advanceOrder } from "@/lib/advance-order";

type Props = { slug: string; orderId: string; from: string; label: string };

export function AdvanceButton({ slug, orderId, from, label }: Props) {
  const [pending, startTransition] = useTransition();

  return (
    <button
      className="mt-3 w-full rounded-lg bg-black px-3 py-2 text-white disabled:opacity-50"
      disabled={pending}
      onClick={() => startTransition(async () => { await advanceOrder(slug, orderId, from); })}
    >
      {pending ? "…" : label}
    </button>
  );
}