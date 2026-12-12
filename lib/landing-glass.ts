// Landing page glass decision (approved mockup, Dec 11). Liquid glass is ON only when the device can afford it and
// the visitor has not asked for less; otherwise the solid fallback (same colours, opaque, no blur):
//   prefers-reduced-transparency, prefers-reduced-motion, no backdrop-filter support, or a low-end device
//   (lib/glass.ts looksLowEnd(): the customer screens' thresholds, approved Dec 6: <= 2 GB, <= 4 threads, Save-Data).
// The server HTML says data-glass="off" (safe default); the inline script turns it on before first paint, and
// components/landing-glass.tsx does the same after a client-side navigation (where the inline script is inert).
// Client-safe module.
import { looksLowEnd } from "./glass";

export type GlassPrefs = { reducedTransparency: boolean; reducedMotion: boolean; backdropFilter: boolean };

// THE rule, pure (scripts/test-theme.ts checks the inline script against it).
export function glassAllowed(prefs: GlassPrefs, device: object): boolean {
  return !prefs.reducedTransparency && !prefs.reducedMotion && prefs.backdropFilter && !looksLowEnd(device);
}

// Refraction (an SVG displacement inside backdrop-filter) renders only in Chromium; only with glass on.
type Brands = { userAgentData?: { brands?: { brand: string }[] } };
export function refractAllowed(glassOn: boolean, device: object): boolean {
  return glassOn && !!(device as Brands).userAgentData?.brands?.some((b) => /Chromium/.test(b.brand));
}

// Browser side: what the browser reports. Only call in the browser.
export function readGlassPrefs(): GlassPrefs {
  const mm = (q: string) => window.matchMedia(q).matches;
  return {
    reducedTransparency: mm("(prefers-reduced-transparency: reduce)"),
    reducedMotion: mm("(prefers-reduced-motion: reduce)"),
    backdropFilter: CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)"),
  };
}

// The same rule as a tiny inline script, run while the HTML is parsed (before first paint). It sets data-glass on
// the element that contains it (the landing wrapper), and data-refract="1" where refraction renders.
export const LANDING_GLASS_SCRIPT =
  `(function(){try{var e=document.currentScript&&document.currentScript.parentElement;if(!e)return;` +
  `var n=navigator,c=n.connection,m=function(q){return matchMedia(q).matches},` +
  `b=CSS.supports("backdrop-filter","blur(1px)")||CSS.supports("-webkit-backdrop-filter","blur(1px)"),` +
  `off=m("(prefers-reduced-transparency: reduce)")||m("(prefers-reduced-motion: reduce)")||!b||` +
  `n.deviceMemory<=2||n.hardwareConcurrency<=4||(c&&c.saveData===true);` +
  `e.setAttribute("data-glass",off?"off":"on");` +
  `var u=n.userAgentData;if(!off&&u&&u.brands&&u.brands.some(function(x){return /Chromium/.test(x.brand)}))e.setAttribute("data-refract","1")` +
  `}catch(x){}})();`;
