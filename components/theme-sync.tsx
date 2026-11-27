"use client";

import { useLayoutEffect } from "react";
import { currentTheme } from "@/lib/theme";

// Re-applies <html data-theme> BEFORE PAINT whenever React may have reset <html> to its JSX attributes
// (which never include data-theme). Same rule as the inline head script (lib/theme.ts themeFor()):
// a stored choice wins; with nothing stored, the device setting (dark or light) decides.
//   - a client-side navigation that re-renders the root layout (switching the locale changes lang/dir:
//     measured on Nov 27, 2026, data-theme was dropped);
//   - development only: React Strict Mode's remount and HMR updates (Next.js guide "How to prevent
//     flash before hydration", section "Re-applying attributes in development").
// On a normal full page load the inline head script has already set the same value: no visible change.
// Rendered once by the root layout (app/[locale]/layout.tsx); `locale` makes it re-run on locale switches.
export function ThemeSync({ locale }: { locale: string }) {
  useLayoutEffect(() => {
    const theme = currentTheme();
    if (document.documentElement.getAttribute("data-theme") !== theme) {
      document.documentElement.setAttribute("data-theme", theme);
    }
  }, [locale]);
  return null;
}
