"use client";

import { useEffect, useState } from "react";

// hh:mm in Casablanca (the product's time zone), Latin digits in every locale (as the staff screens). The page is
// prerendered, so the server sends an empty <time> (CSS shows "--:--") and the browser fills it after mount.
export const casablancaTime = (d: Date) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Casablanca", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);

export function CasablancaClock({ className = "" }: { className?: string }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const id = window.setInterval(tick, 15000); // quiet: hh:mm only needs a look every 15 s
    return () => window.clearInterval(id);
  }, []);
  return (
    <time className={`l-mono ${className}`} dateTime={now ? now.toISOString() : undefined} suppressHydrationWarning>
      {now ? casablancaTime(now) : ""}
    </time>
  );
}
