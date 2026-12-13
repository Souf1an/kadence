"use client";

import { useEffect } from "react";
import { glassAllowed, readGlassPrefs } from "@/lib/landing-glass";

// After a client-side navigation to the landing page the inline glass script is inert (components/inline-script.tsx),
// so the wrapper would keep the server default data-glass="off". This applies the same rule once mounted, and
// follows live changes of the transparency preference. Renders nothing.
export function LandingGlass({ targetId }: { targetId: string }) {
  useEffect(() => {
    const el = document.getElementById(targetId);
    if (!el) return;
    const apply = () => el.setAttribute("data-glass", glassAllowed(readGlassPrefs()) ? "on" : "off");
    apply();
    const query = window.matchMedia("(prefers-reduced-transparency: reduce)");
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, [targetId]);
  return null;
}
