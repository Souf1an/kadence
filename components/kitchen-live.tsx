"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

type Props = { restaurantId: string; fallbackSeconds?: number };

export function KitchenLive({ restaurantId, fallbackSeconds = 30 }: Props) {
  const router = useRouter();

  useEffect(() => {
    const channel = supabase
      .channel(`kitchen:${restaurantId}:orders`)
      .on("broadcast", { event: "orders_changed" }, () => router.refresh())
      .subscribe();

    const timer = setInterval(() => router.refresh(), fallbackSeconds * 1000);

    return () => {
      clearInterval(timer);
      supabase.removeChannel(channel);
    };
  }, [restaurantId, fallbackSeconds, router]);

  return null;
}