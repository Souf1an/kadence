// Landing page glass decision. Liquid glass is ON unless the visitor asked for less transparency or the browser
// cannot blur; then the solid fallback (same colours, opaque, no blur). Owner, Dec 13: ONLY prefers-reduced-transparency
// and a missing backdrop-filter turn it off (before: also reduced motion, Save-Data and low-end devices; those made the
// glass disappear on ordinary 4-core laptops). The tint is opaque enough that text passes 4.5:1 with or without the
// blur (scripts/check-contrast.ts). The customer screens keep their own low-end rule (lib/glass.ts, approved Dec 6).
// The server HTML says data-glass="off" (safe default); the inline script turns it on before first paint, and
// components/landing-glass.tsx does the same after a client-side navigation (where the inline script is inert).
// Client-safe module.
export type GlassPrefs = { reducedTransparency: boolean; backdropFilter: boolean };

// THE rule, pure (scripts/test-theme.ts checks the inline script against it).
export function glassAllowed(prefs: GlassPrefs): boolean {
  return !prefs.reducedTransparency && prefs.backdropFilter;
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
    backdropFilter: CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)"),
  };
}

// The same rule as a tiny inline script, run while the HTML is parsed (before first paint). It sets data-glass on
// the element that contains it (the landing wrapper), and data-refract="1" where refraction renders.
export const LANDING_GLASS_SCRIPT =
  `(function(){try{var e=document.currentScript&&document.currentScript.parentElement;if(!e)return;` +
  `var n=navigator,m=function(q){return matchMedia(q).matches},` +
  `b=CSS.supports("backdrop-filter","blur(1px)")||CSS.supports("-webkit-backdrop-filter","blur(1px)"),` +
  `off=m("(prefers-reduced-transparency: reduce)")||!b;` +
  `e.setAttribute("data-glass",off?"off":"on");` +
  `var u=n.userAgentData;if(!off&&u&&u.brands&&u.brands.some(function(x){return /Chromium/.test(x.brand)}))e.setAttribute("data-refract","1")` +
  `}catch(x){}})();`;
