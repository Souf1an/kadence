"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@supabase/supabase-js";
import { BOARD_REFRESH_INTERVAL_MS, createRefreshThrottle } from "@/lib/refresh-throttle";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

type Props = { restaurantId: string; fallbackSeconds?: number };

// The channel is PUBLIC: anyone who knows the restaurant id can send pings (HANDOFF section 8, item 6).
// Pings are therefore coalesced (lib/refresh-throttle.ts): at most one refresh every 3 seconds, none
// while the tab is hidden, one when it becomes visible again. The 30-second polling fallback stays.
export function KitchenLive({ restaurantId, fallbackSeconds = 30 }: Props) {
  const router = useRouter();

  useEffect(() => {
    const throttle = createRefreshThrottle({
      intervalMs: BOARD_REFRESH_INTERVAL_MS,
      refresh: () => router.refresh(),
      now: () => Date.now(),
      isHidden: () => document.hidden,
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (handle) => window.clearTimeout(handle as number),
    });
    const onVisibility = () => throttle.visibilityChanged();
    document.addEventListener("visibilitychange", onVisibility);

    const channel = supabase
      .channel(`kitchen:${restaurantId}:orders`)
      .on("broadcast", { event: "orders_changed" }, () => throttle.ping())
      .subscribe();

    const timer = setInterval(() => router.refresh(), fallbackSeconds * 1000);

    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      throttle.dispose();
      supabase.removeChannel(channel);
    };
  }, [restaurantId, fallbackSeconds, router]);

  return null;
}
