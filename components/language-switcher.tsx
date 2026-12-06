"use client";

import { useLocale } from "next-intl";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import { LOCALE_LABELS } from "@/lib/locale-labels";

const LABELS = LOCALE_LABELS;
// Below 640 px the segments show a short label (so the switcher and the theme switch fit on ONE row
// at 360 px); the full language name stays the accessible name (screen-reader text).
const SHORT = { en: "EN", fr: "FR", ar: "ع" } as const;

// Segmented look from the design tokens (globals.css .segmented/.segment, 44 px targets). The current
// language is a disabled, highlighted segment. `className` (optional) is added to the group. `compact`
// shows the short labels at every width (the owner sidebar is narrow).
export function LanguageSwitcher({ className = "", compact = false }: { className?: string; compact?: boolean } = {}) {
  const locale = useLocale();
  const pathname = usePathname();
  const router = useRouter();

  return (
    <div className={`segmented ${className}`}>
      {routing.locales.map((l) => (
        <button
          key={l}
          type="button"
          lang={l}
          disabled={l === locale}
          aria-current={l === locale ? "true" : undefined}
          className="segment"
          onClick={() => router.replace(pathname, { locale: l })}
        >
          <span className={compact ? "" : "sm:hidden"} aria-hidden="true">{SHORT[l]}</span>
          <span className={compact ? "sr-only" : "max-sm:sr-only"}>{LABELS[l]}</span>
        </button>
      ))}
    </div>
  );
}
