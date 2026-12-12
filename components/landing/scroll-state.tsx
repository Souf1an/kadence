"use client";

import { useEffect } from "react";

// Header and dock state on the landing wrapper (globals.css "Landing slice 2"):
//   data-scrolled="0" while the hero is under the header (dark photo glass), "1" past it (the theme's glass);
//   data-at-demo="1" while #demo is on screen (the phone dock hides: the demo buttons are right there).
// The server renders data-scrolled="0" (the page opens on the hero). Renders nothing.
export function ScrollState({ targetId, heroId }: { targetId: string; heroId: string }) {
  useEffect(() => {
    const root = document.getElementById(targetId);
    const hero = document.getElementById(heroId);
    if (!root || !hero) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      root.setAttribute("data-scrolled", hero.getBoundingClientRect().bottom > 72 ? "0" : "1");
      const demo = document.getElementById("demo")?.getBoundingClientRect();
      root.setAttribute("data-at-demo", demo && demo.top < window.innerHeight && demo.bottom > 0 ? "1" : "0");
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [targetId, heroId]);
  return null;
}
