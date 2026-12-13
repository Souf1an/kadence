"use client";

import { useEffect, useId, useRef, useState } from "react";
import { routing } from "@/i18n/routing";
import { LOCALE_LABELS } from "@/lib/locale-labels";

// Landing language menu (owner, Dec 11: native names only, no flags). One button shows the current language; it
// opens a glass list of the three native names, each a plain link to that locale's landing page (/fr, /ar, /en),
// with lang= and hreflang=. `path` keeps the visitor on the same page in the other language (the sign-in and
// invitation pages pass "/sign-in" or "/invite/{token}"; the landing passes nothing). Keyboard: Enter/Space opens and focuses the current language, Escape closes and returns
// focus to the button, Tab out or a click elsewhere closes. The staff screens keep components/language-switcher.tsx.
const SHORT = { fr: "FR", ar: "عربي", en: "EN" } as const;
const ORDER = ["fr", "ar", "en"] as const satisfies readonly (typeof routing.locales)[number][];

export function LanguageMenu({ locale, label, path = "" }: { locale: (typeof routing.locales)[number]; label: string; path?: string }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLAnchorElement>('[aria-current="true"]')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="l-lang"
      onBlur={(e) => {
        if (open && !root.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="l-lang-trigger"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={label}
        onClick={() => setOpen((o) => !o)}
      >
        {/* The short code at every width, as the mockup (round 3): the bar has no room for the full name beside "Connexion équipe". The menu lists the full names. */}
        <span lang={locale} aria-hidden="true">
          {SHORT[locale]}
        </span>
      </button>
      <div id={listId} className="l-lang-pop l-glass" hidden={!open}>
        {ORDER.map((l) => (
          <a key={l} href={`/${l}${path}`} lang={l} hrefLang={l} aria-current={l === locale ? "true" : undefined}>
            {LOCALE_LABELS[l]}
            <svg className="l-chk" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          </a>
        ))}
      </div>
    </div>
  );
}
