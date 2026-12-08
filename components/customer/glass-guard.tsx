"use client";

import { useEffect } from "react";
import { InlineScript } from "@/components/inline-script";
import { GLASS_INIT_SCRIPT, GLASS_KEY, looksLowEnd, probeFailed } from "@/lib/glass";

// Sets <html data-glass="off"> (the solid fallback, globals.css "Customer glass") on devices that look
// low-end, before first paint (inline script), and again after React re-renders <html> (locale switch).
// The first scroll also times ~60 frames: more than a quarter above 32 ms switches to solid for the session.
export function GlassGuard() {
  useEffect(() => {
    const root = document.documentElement;
    const off = () => root.setAttribute("data-glass", "off");
    let stored = false;
    try {
      stored = sessionStorage.getItem(GLASS_KEY) === "off";
    } catch {}
    if (stored || looksLowEnd(navigator)) {
      off();
      return;
    }
    let frame = 0;
    const probe = () => {
      const gaps: number[] = [];
      let last: number | null = null;
      const tick = (now: number) => {
        if (last !== null) gaps.push(now - last);
        last = now;
        if (gaps.length < 60) frame = requestAnimationFrame(tick);
        else if (probeFailed(gaps)) {
          off();
          try {
            sessionStorage.setItem(GLASS_KEY, "off");
          } catch {}
        }
      };
      frame = requestAnimationFrame(tick);
    };
    window.addEventListener("scroll", probe, { once: true, passive: true });
    return () => {
      window.removeEventListener("scroll", probe);
      cancelAnimationFrame(frame);
    };
  }, []);
  return <InlineScript html={GLASS_INIT_SCRIPT} />;
}
