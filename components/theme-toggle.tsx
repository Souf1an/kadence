"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { currentTheme, deviceIsDark, readStoredTheme, storeTheme, THEME_COLORS, type Theme } from "@/lib/theme";

// ONE light/dark switch (role="switch", 44 px, icon only, accessible name "Dark mode"). It follows the
// device (prefers-color-scheme) until the visitor flips it; the flip stores "light" or "dark".
//
// Hydration: the server renders aria-checked="false"; after mount the switch adopts the theme the head
// script already applied, so the first client render matches the server HTML.
//
// theme-color: Next renders the device-driven pair (viewport.themeColor with media queries). Once the
// visitor has flipped the switch we PREPEND one <meta name="theme-color"> without media (the first
// matching meta wins). Next's own tags are never touched.

const META_ID = "kadence-theme-color";

function applyThemeColor(stored: Theme | null) {
  const existing = document.getElementById(META_ID);
  if (stored === null) {
    existing?.remove();
    return;
  }
  const meta = existing ?? document.createElement("meta");
  meta.id = META_ID;
  meta.setAttribute("name", "theme-color");
  meta.setAttribute("content", THEME_COLORS[stored]);
  if (!existing) document.head.prepend(meta);
}

const SUN = ["M12 8a4 4 0 1 0 0 8 4 4 0 1 0 0-8z", "M12 2v2", "M12 20v2", "M4.9 4.9l1.4 1.4", "M17.7 17.7l1.4 1.4", "M2 12h2", "M20 12h2", "M4.9 19.1l1.4-1.4", "M17.7 6.3l1.4-1.4"];
const MOON = ["M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"];

// `showsNext` (the customer menu's single round button): the icon of the theme a tap switches to.
// `label` replaces the accessible name "Dark mode" (the landing: "Switch theme", as its approved mockup).
// `children`: visible words after the icon (the landing's phone menu). A page can hold two switches (that one
// and the header's), so each follows <html data-theme>.
export function ThemeToggle({ className = "", showsNext = false, label, children }: { className?: string; showsNext?: boolean; label?: string; children?: React.ReactNode }) {
  const t = useTranslations("Landing");
  const [dark, setDark] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the applied theme must wait for mount
    setDark(currentTheme() === "dark");
    applyThemeColor(readStoredTheme());
    // Until the visitor flips the switch, follow device changes (the head script updates data-theme).
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (readStoredTheme() === null) setDark(deviceIsDark());
    };
    media.addEventListener("change", onChange);
    const applied = new MutationObserver(() => setDark(currentTheme() === "dark"));
    applied.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      media.removeEventListener("change", onChange);
      applied.disconnect();
    };
  }, []);

  function toggle() {
    const next: Theme = dark ? "light" : "dark";
    setDark(!dark);
    storeTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    applyThemeColor(next);
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label={label ?? t("themeToggle")}
      title={label ?? t("themeToggle")}
      onClick={toggle}
      className={`theme-switch ${className}`}
    >
      <span className="theme-switch-thumb" aria-hidden="true">
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" focusable="false">
          {(dark !== showsNext ? MOON : SUN).map((d) => (
            <path key={d} d={d} />
          ))}
        </svg>
      </span>
      {children}
    </button>
  );
}
