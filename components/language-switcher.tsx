"use client";

import { useLocale } from "next-intl";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";
import { LOCALE_LABELS } from "@/lib/locale-labels";

const LABELS = LOCALE_LABELS;

export function LanguageSwitcher() {
  const locale = useLocale();
  const pathname = usePathname();
  const router = useRouter();

  return (
    <div className="flex gap-2 text-sm">
      {routing.locales.map((l) => (
        <button
          key={l}
          lang={l}
          disabled={l === locale}
          className="rounded-md border px-2 py-1 disabled:font-bold"
          onClick={() => router.replace(pathname, { locale: l })}
        >
          {LABELS[l]}
        </button>
      ))}
    </div>
  );
}