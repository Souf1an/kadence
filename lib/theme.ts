// Theme: ONE light/dark switch that follows the device (prefers-color-scheme) until the visitor flips
// it; the flip stores "light" or "dark". Client-safe module (no server imports).
//
// - The stored value lives in localStorage under THEME_STORAGE_KEY ("light" | "dark"; absent = follow
//   the device). Every access is wrapped in try/catch: storage can be blocked (private modes, policies).
// - THEME_INIT_SCRIPT runs inline in <head> (app/[locale]/layout.tsx, via components/inline-script.tsx)
//   BEFORE first paint: it sets <html data-theme> with the same rule as themeFor() and keeps following
//   the device while nothing is stored. The server HTML never carries data-theme.
// - THEME_COLORS must equal the --l-bg-top / --d-bg-bottom tokens in app/globals.css
//   (scripts/test-theme.ts checks it); they feed viewport.themeColor and the switch's theme-color meta.

export const THEME_STORAGE_KEY = "kadence-theme";
export type Theme = "light" | "dark";

export const THEME_COLORS = { light: "#fbf4e8", dark: "#0f0e0c" } as const;

// Kept small (under 1 KB, tested), no dependencies. Same rule as themeFor() (tested for every case).
export const THEME_INIT_SCRIPT =
  `(function(){try{var d=document.documentElement,k="${THEME_STORAGE_KEY}",m=matchMedia("(prefers-color-scheme: dark)");` +
  `function a(){var c=null;try{c=localStorage.getItem(k)}catch(e){}` +
  `d.setAttribute("data-theme",c==="light"||c==="dark"?c:m.matches?"dark":"light")}` +
  `a();m.addEventListener("change",a)}catch(e){}})();`;

// THE rule (pure): a stored "light"/"dark" wins; anything else (nothing stored, garbage) follows the device.
export function themeFor(stored: string | null, deviceDark: boolean): Theme {
  return stored === "light" || stored === "dark" ? stored : deviceDark ? "dark" : "light";
}

// The visitor's stored choice, or null when nothing (valid) is stored or storage is blocked.
export function readStoredTheme(): Theme | null {
  try {
    const v = window.localStorage.getItem(THEME_STORAGE_KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

export function storeTheme(theme: Theme) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage blocked: the choice applies to this page view only.
  }
}

export function deviceIsDark(): boolean {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

// The theme the page should show right now (stored choice, else the device setting).
export function currentTheme(): Theme {
  return themeFor(readStoredTheme(), deviceIsDark());
}
