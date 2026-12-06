import type { Metadata, Viewport } from "next";
import { Archivo, Geist_Mono, IBM_Plex_Sans_Arabic } from "next/font/google";
import { notFound } from "next/navigation";
import { hasLocale, NextIntlClientProvider } from "next-intl";
import { routing } from "@/i18n/routing";
import { ORG_NAME } from "@/lib/brand";
import { THEME_COLORS, THEME_INIT_SCRIPT } from "@/lib/theme";
import { InlineScript } from "@/components/inline-script";
import { ThemeSync } from "@/components/theme-sync";
import "../globals.css";

// Tempo type: Archivo (variable, with its width axis for condensed numerals and expanded headings) and
// IBM Plex Sans Arabic (static weights). latin-ext covers French accents.
const archivo = Archivo({ variable: "--font-archivo", subsets: ["latin", "latin-ext"], axes: ["wdth"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });
const plexArabic = IBM_Plex_Sans_Arabic({
  variable: "--font-arabic",
  subsets: ["arabic"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "Kadence",
  description: `QR ordering for restaurants, by ${ORG_NAME}`,
};

// Static (no request data), so pages stay prerendered. themeColor follows the OS setting; an explicit
// Light/Dark choice is applied by components/theme-toggle.tsx after hydration.
export const viewport: Viewport = {
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_COLORS.light },
    { media: "(prefers-color-scheme: dark)", color: THEME_COLORS.dark },
  ],
};

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();

  return (
    // suppressHydrationWarning: the inline head script sets data-theme before React hydrates.
    <html
      lang={locale}
      dir={locale === "ar" ? "rtl" : "ltr"}
      className={`${archivo.variable} ${geistMono.variable} ${plexArabic.variable}`}
      suppressHydrationWarning
    >
      <head>
        {/* Sets data-theme before first paint (no flash); see lib/theme.ts. Executable in the server
            HTML, inert when React renders it on the client (components/inline-script.tsx). A strict
            Content Security Policy would block it unless it carries a nonce (DEPLOY.md). */}
        <InlineScript html={THEME_INIT_SCRIPT} />
      </head>
      <body className="antialiased">
        {/* Re-applies data-theme when React resets <html> (locale switch, dev remount, HMR). */}
        <ThemeSync locale={locale} />
        <div className="page-backdrop" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <NextIntlClientProvider>{children}</NextIntlClientProvider>
      </body>
    </html>
  );
}
