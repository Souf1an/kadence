"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { readThemeChoice, resolveTheme, THEME_COLORS, writeThemeChoice, type ThemeChoice } from "@/lib/theme";

// ONE light/dark switch (role="switch", 44 px, icon only, accessible name "Dark mode"). Until the
// visitor uses it, the theme follows the OS (no stored choice = System; the inline head script in
// lib/theme.ts keeps following prefers-color-scheme). Clicking stores an explicit "light" or "dark".
//
// Hydration: the server renders aria-checked="false"; after mount the switch adopts the theme the head
// script already applied (data-theme on <html>), so the first client render matches the server HTML.
//
// theme-color: Next renders the OS-driven pair (viewport.themeColor with media queries). For an
// explicit choice we PREPEND one <meta name="theme-color"> without media (the first matching meta wins);
// with no explicit choice it is removed and the OS-driven pair applies. Next's own tags are never touched.

const META_ID = "kadence-theme-color";

function applyThemeColor(choice: ThemeChoice) {
  const existing = document.getElementById(META_ID);
  if (choice === "system") {
    existing?.remove();
    return;
  }
  const meta = existing ?? document.createElement("meta");
  meta.id = META_ID;
  meta.setAttribute("name", "theme-color");
  meta.setAttribute("content", THEME_COLORS[choice]);
  if (!existing) document.head.prepend(meta);
}

const SUN = ["M12 8a4 4 0 1 0 0 8 4 4 0 1 0 0-8z", "M12 2v2", "M12 20v2", "M4.9 4.9l1.4 1.4", "M17.7 17.7l1.4 1.4", "M2 12h2", "M20 12h2", "M4.9 19.1l1.4-1.4", "M17.7 6.3l1.4-1.4"];
const MOON = ["M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"];

export function ThemeToggle({ className = "" }: { className?: string }) {
  const t = useTranslations("Landing");
  const [dark, setDark] = useState(false);

  useEffect(() => {
    const choice = readThemeChoice();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the applied theme must wait for mount
    setDark(document.documentElement.getAttribute("data-theme") === "dark" || resolveTheme(choice) === "dark");
    applyThemeColor(choice);
    // While no explicit choice is stored, follow OS changes (the head script updates data-theme).
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (readThemeChoice() === "system") setDark(media.matches);
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  function toggle() {
    const next: ThemeChoice = dark ? "light" : "dark";
    setDark(!dark);
    writeThemeChoice(next);
    document.documentElement.setAttribute("data-theme", next);
    applyThemeColor(next);
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label={t("themeToggle")}
      title={t("themeToggle")}
      onClick={toggle}
      className={`theme-switch ${className}`}
    >
      <span className="theme-switch-thumb" aria-hidden="true">
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" focusable="false">
          {(dark ? MOON : SUN).map((d) => (
            <path key={d} d={d} />
          ))}
        </svg>
      </span>
    </button>
  );
}
