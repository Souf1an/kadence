// Theme (step 17c): System / Light / Dark. Client-safe module (no server imports).
//
// - The choice lives in localStorage under THEME_STORAGE_KEY ("light" | "dark"; absent = System).
//   Every access is wrapped in try/catch: storage can be blocked (private modes, policies).
// - THEME_INIT_SCRIPT runs inline in <head> (app/[locale]/layout.tsx) BEFORE first paint: it sets
//   <html data-theme> from the stored choice or prefers-color-scheme, and keeps following the OS
//   while the choice is System. The server HTML never carries data-theme.
// - THEME_COLORS must equal the --l-bg-top / --d-bg-bottom tokens in app/globals.css
//   (scripts/test-theme.ts checks it); they feed viewport.themeColor and the ThemeToggle meta tag.

export const THEME_STORAGE_KEY = "kadence-theme";
export type ThemeChoice = "system" | "light" | "dark";

export const THEME_COLORS = { light: "#fbf4e8", dark: "#0f0e0c" } as const;

// Kept small (under 1 KB, tested), no dependencies.
export const THEME_INIT_SCRIPT =
  `(function(){try{var d=document.documentElement,k="${THEME_STORAGE_KEY}",m=matchMedia("(prefers-color-scheme: dark)");` +
  `function a(){var c=null;try{c=localStorage.getItem(k)}catch(e){}` +
  `d.setAttribute("data-theme",c==="light"||c==="dark"?c:m.matches?"dark":"light")}` +
  `a();m.addEventListener("change",a)}catch(e){}})();`;

export function readThemeChoice(): ThemeChoice {
  try {
    const v = window.localStorage.getItem(THEME_STORAGE_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

export function writeThemeChoice(choice: ThemeChoice) {
  try {
    if (choice === "system") window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // Storage blocked: the choice applies to this page view only.
  }
}

export function resolveTheme(choice: ThemeChoice): "light" | "dark" {
  if (choice !== "system") return choice;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}
