import Image, { type StaticImageData } from "next/image";
import { getLocale, getTranslations } from "next-intl/server";
import { InlineScript } from "@/components/inline-script";
import { LandingGlass } from "@/components/landing-glass";
import { ThemeToggle } from "@/components/theme-toggle";
import { readex } from "@/components/landing-fonts";
import { plexMono, plexSans } from "@/components/staff-fonts";
import { LANDING_GLASS_SCRIPT } from "@/lib/landing-glass";

// Sign-in and invitation pages (Dec 12; approved mockup kadence-handoff/ui-directions/auth, plan
// kadence-handoff/proposals/auth-build.md). The landing's family: one photo behind everything, the card in liquid
// glass, a header with "Back to the site", the language menu and the theme switch.
// - Type: IBM Plex Sans and Mono (staff-fonts), Readex Pro for Arabic (the landing's). Palette: warm mono
//   (data-ui="warm").
// - Glass: the landing's rule (lib/landing-glass.ts). data-glass starts "off" (solid, the safe default); the inline
//   script switches it before first paint, LandingGlass after a client-side navigation. Refraction is used only on
//   the small invitation ticket. suppressHydrationWarning: the script changes data-glass before React hydrates.
// - `language`: the language menu, passed in, so the invitation page can build its links (they carry the token)
//   inside its own Suspense boundary.
export async function AuthShell({
  page,
  photo,
  language,
  children,
}: {
  page: "sign-in" | "invite";
  photo: StaticImageData;
  language: React.ReactNode;
  children: React.ReactNode;
}) {
  const t = await getTranslations("Auth");
  const tl = await getTranslations("Landing");
  const locale = await getLocale();
  return (
    <div
      id="auth"
      className={`auth ${plexSans.variable} ${plexMono.variable} ${readex.variable}`}
      data-ui="warm"
      data-page={page}
      data-glass="off"
      suppressHydrationWarning
    >
      <InlineScript html={LANDING_GLASS_SCRIPT} />
      <LandingGlass targetId="auth" />
      <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
        <filter id="l-refract" x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.008 0.012" numOctaves={2} seed={7} result="n" />
          <feDisplacementMap in="SourceGraphic" in2="n" scale={18} xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </svg>
      <div className="a-bg" aria-hidden="true">
        <Image src={photo} alt="" fill sizes="100vw" fetchPriority="high" />
      </div>
      <header className="a-top">
        <a href={`/${locale}`} className="a-pill l-glass l-glass-photo">
          <svg className="a-flip" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="M15 5l-7 7 7 7" />
          </svg>
          {t("back")}
        </a>
        <span className="a-grow" />
        {language}
        <ThemeToggle className="l-glass l-glass-photo" />
      </header>
      <main className="a-main" id="main">
        <div className="a-stack">{children}</div>
      </main>
      {/* A new tab: what was typed in the form stays. */}
      <footer className="a-legal">
        <a href={`/${locale}/privacy`} className="a-pill l-glass l-glass-photo" target="_blank" rel="noopener">
          {tl("privacyLink")}
          <span className="sr-only">{tl("newTab")}</span>
        </a>
      </footer>
    </div>
  );
}
