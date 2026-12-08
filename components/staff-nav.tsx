"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { usePathname } from "@/i18n/navigation";

// Owner navigation (slice 2, UX.md section 1). Two forms of the SAME list, switched by CSS at 1024 px:
// - "side": the desktop sidebar list;
// - "tabs": the phone bottom bar (Service, Menu, Stock, Sales) plus More, a native <details> sheet with
//   Tables, Team and `more` (language, theme, sign-out). No JS is needed to open it; it closes on navigation.
// The current page: aria-current="page", bold text and a cobalt tick (globals.css .nav-item), never colour alone.

type Key = "service" | "menu" | "stock" | "tables" | "team" | "sales";
const PATHS: Record<Key, string> = { service: "", menu: "/menu", stock: "/inventory", tables: "/tables", team: "/team", sales: "/stats" };
const SIDE: Key[] = ["service", "menu", "stock", "tables", "team", "sales"];
const TABS: Key[] = ["service", "menu", "stock", "sales"];
const MORE: Key[] = ["tables", "team"];

const ICONS: Record<Key | "more", string[]> = {
  service: ["M4 6h16", "M4 12h10", "M4 18h6", "M18 14v6", "M15 17h6"],
  menu: ["M6 4h12v16H6z", "M9 9h6", "M9 13h6"],
  stock: ["M4 8l8-4 8 4v8l-8 4-8-4z", "M4 8l8 4 8-4", "M12 12v8"],
  tables: ["M4 4h6v6H4z", "M14 4h6v6h-6z", "M4 14h6v6H4z", "M14 14h2v2h-2z", "M18 18h2v2h-2z"],
  team: ["M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M3 20c0-3 3-5 6-5s6 2 6 5", "M16 5.5a3 3 0 0 1 0 5.5", "M18 15c2 .5 3 2.5 3 5"],
  sales: ["M4 20V10", "M10 20V4", "M16 20v-7", "M3 20h18"],
  more: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
};

function Icon({ name }: { name: Key | "more" }) {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {ICONS[name].map((d) => (
        <path key={d} d={d} strokeWidth={name === "more" ? 3 : undefined} />
      ))}
    </svg>
  );
}

export function StaffNav({ slug, lowStock, variant, more }: { slug: string; lowStock: number; variant: "side" | "tabs"; more?: ReactNode }) {
  const t = useTranslations("Shell");
  const pathname = usePathname();
  const base = `/kitchen/${slug}`;
  const details = useRef<HTMLDetailsElement>(null);
  // The sheet is part of the layout, which stays mounted across navigations: close it on every page change.
  useEffect(() => {
    if (details.current) details.current.open = false;
  }, [pathname]);

  const isCurrent = (k: Key) => (k === "service" ? pathname === base : pathname === base + PATHS[k] || pathname.startsWith(`${base}${PATHS[k]}/`));
  const item = (k: Key) => (
    <Link key={k} href={base + PATHS[k]} className="nav-item" aria-current={isCurrent(k) ? "page" : undefined}>
      <Icon name={k} />
      <span className="nav-label">{t(k)}</span>
      {k === "stock" && lowStock > 0 && (
        <span className="nav-count" aria-label={t("lowStock", { count: lowStock })}>
          {lowStock}
        </span>
      )}
    </Link>
  );

  if (variant === "side") {
    return (
      <nav aria-label={t("navLabel")} className="nav-side">
        {SIDE.map(item)}
      </nav>
    );
  }
  const moreCurrent = MORE.some(isCurrent);
  return (
    <nav aria-label={t("navLabel")} className="shell-tabs">
      {TABS.map(item)}
      <details ref={details} className="nav-more">
        <summary className="nav-item" data-current={moreCurrent ? "" : undefined}>
          <Icon name="more" />
          <span className="nav-label">{t("more")}</span>
        </summary>
        <div className="nav-more-panel">
          {MORE.map(item)}
          {more}
        </div>
      </details>
    </nav>
  );
}
