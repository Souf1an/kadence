"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@supabase/supabase-js";
import { BOARD_REFRESH_INTERVAL_MS, createRefreshThrottle } from "@/lib/refresh-throttle";
import { CHECK_EVERY_MS, createLiveChannel, createTokenSource, type ChannelStatus, type TokenAnswer } from "@/lib/live-channel";
import { kitchenTopic } from "@/lib/realtime-topic";

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const NO_SESSION = { persistSession: false, autoRefreshToken: false };

const supabase = createClient(URL_, KEY, { auth: NO_SESSION });

// A hidden screen that comes back after this long gets a new channel (the computer or phone may have slept).
const SLEPT_MS = 60_000;

// privateChannel: the server has a signing key (lib/realtime-token.ts). Without it, the PUBLIC channel.
type Props = { restaurantId: string; slug: string; privateChannel: boolean; fallbackSeconds?: number };

async function requestToken(slug: string): Promise<TokenAnswer> {
  const res = await fetch("/api/realtime-token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug }), cache: "no-store" });
  if (res.status === 401 || res.status === 403 || res.status === 404) return { kind: "denied" };
  if (!res.ok) return { kind: "unavailable" };
  const body = (await res.json()) as { token: string; expiresIn: number };
  return { kind: "ok", token: body.token, expiresInSeconds: body.expiresIn };
}

// The private channel with its token (lib/live-channel.ts). Returns the cleanup.
function listenPrivately(slug: string, topic: string, ping: () => void) {
  const token = createTokenSource(() => requestToken(slug), () => Date.now());
  // The library asks for the token at every heartbeat; the source answers from memory until it is nearly due.
  const client = createClient(URL_, KEY, { accessToken: () => token.get() });
  const live = createLiveChannel({
    token,
    setAuth: () => client.realtime.setAuth(),
    open: (onStatus) => {
      const channel = client
        .channel(topic, { config: { private: true } })
        .on("broadcast", { event: "orders_changed" }, ping)
        .subscribe((status) => onStatus(status as ChannelStatus));
      return { state: () => channel.state, close: () => client.removeChannel(channel) };
    },
    onJoined: ping,
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
  });

  let hiddenAt: number | null = null;
  const onVisibility = () => {
    if (document.hidden) hiddenAt = Date.now();
    else {
      const slept = hiddenAt !== null && Date.now() - hiddenAt >= SLEPT_MS;
      hiddenAt = null;
      void (slept ? live.wake() : live.check());
    }
  };
  const onOnline = () => {
    ping();
    void live.wake();
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", onOnline);
  const timer = setInterval(() => void live.check(), CHECK_EVERY_MS);
  void live.check();

  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("online", onOnline);
    void live.dispose().then(() => client.removeAllChannels());
  };
}

// Pings are coalesced (lib/refresh-throttle.ts): at most one refresh every 3 seconds, none while the tab is
// hidden, one when it becomes visible again. The 30-second polling fallback stays in both modes.
export function KitchenLive({ restaurantId, slug, privateChannel, fallbackSeconds = 30 }: Props) {
  const router = useRouter();

  useEffect(() => {
    // A refresh with no network becomes a full page load, which would leave the browser's offline page:
    // the private mode waits for the network instead.
    const refresh = () => {
      if (privateChannel && !navigator.onLine) return;
      router.refresh();
    };
    const throttle = createRefreshThrottle({
      intervalMs: BOARD_REFRESH_INTERVAL_MS,
      refresh,
      now: () => Date.now(),
      isHidden: () => document.hidden,
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (handle) => window.clearTimeout(handle as number),
    });
    const onVisibility = () => throttle.visibilityChanged();
    document.addEventListener("visibilitychange", onVisibility);

    const topic = kitchenTopic(restaurantId);
    let stopListening: () => void;
    if (privateChannel) {
      stopListening = listenPrivately(slug, topic, () => throttle.ping());
    } else {
      const channel = supabase
        .channel(topic)
        .on("broadcast", { event: "orders_changed" }, () => throttle.ping())
        .subscribe();
      stopListening = () => void supabase.removeChannel(channel);
    }

    const timer = setInterval(refresh, fallbackSeconds * 1000);

    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      throttle.dispose();
      stopListening();
    };
  }, [restaurantId, slug, privateChannel, fallbackSeconds, router]);

  return null;
}
