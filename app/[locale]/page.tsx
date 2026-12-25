import type { Metadata } from "next";
import { Suspense } from "react";
import Image from "next/image";
import { notFound } from "next/navigation";
import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { routing } from "@/i18n/routing";
import { getAppUrl } from "@/lib/app-url";
import { qrSvgPath, tableUrl } from "@/lib/qr";
import { DEMO_CONFIG } from "@/lib/demo-config";
import { ORG_NAME } from "@/lib/brand";
import { getPublicContact, isWhatsappEnabled } from "@/lib/contact";
import { ThemeToggle } from "@/components/theme-toggle";
import { BrandLogo } from "@/components/brand-logo";
import { CasablancaClock } from "@/components/landing/casablanca-clock";
import { HeroTicket } from "@/components/landing/hero-ticket";
import { LanguageMenu } from "@/components/landing/language-menu";
import { ScrollState } from "@/components/landing/scroll-state";
import { PhoneMenu } from "@/components/landing/phone-menu";
import { LOCALE_LABELS } from "@/lib/locale-labels";
import { HERO_SHOTS, ROLE_SHOTS } from "@/components/landing/role-shots";
import { ContactForm } from "@/components/landing/contact-form";
import heroPhoto from "@/public/landing/kitchen-pass.jpg";
import photoTickets from "@/public/landing/tickets.jpg";
import photoTerrace from "@/public/landing/terrace.jpg";
import photoInterior from "@/public/landing/interior.jpg";
import { DemoNotice } from "@/components/demo-notice";
import { PhoneReveal } from "@/components/phone-reveal";
import { InlineScript } from "@/components/inline-script";
import { LandingGlass } from "@/components/landing-glass";
import { LandingAnalytics } from "@/components/landing/analytics";
import { plexMono, readex } from "@/components/landing-fonts";
import { LANDING_GLASS_SCRIPT } from "@/lib/landing-glass";

// Public landing page: Kadence, a product by JC PROD, free during the beta (rebuild Dec 11 from the approved
// mockup, kadence-handoff/proposals/landing-build.md). Prerendered per locale: no database access, nothing
// request-time (no current date: the footer has no year; the clock and the ticket times fill in the browser).
// Client JS: glass decision, scroll state, Casablanca clock, language menu, phone menu, theme toggle, hero ticket, demo notice
// (reads ?demo=), WhatsApp link and phone reveal.
// Honesty rules (HANDOFF 9h/9i): no invented customers, testimonials, logos, numbers, awards or
// certifications; no individual names (only the organization, lib/brand.ts); free during the beta, so no
// price, no date, no payment, and nothing posts to our server except the three demo sign-in forms; the demo
// credentials are never shown (the role buttons POST to /api/demo-login, which signs in server-side). Every
// "Kadence" in running text is a <span class="kad"> (burgundy); the logo wordmark is not.

type Params = Promise<{ locale: string }>;

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  const t = await getTranslations({ locale, namespace: "Landing" });
  const title = t("metaTitle", { org: ORG_NAME });
  const description = t("metaDescription", { org: ORG_NAME });
  return {
    metadataBase: new URL(getAppUrl().url),
    title,
    description,
    alternates: {
      canonical: `/${locale}`,
      languages: Object.fromEntries(routing.locales.map((l) => [l, `/${l}`])),
    },
    openGraph: { title, description, type: "website", siteName: "Kadence", url: `/${locale}`, locale },
  };
}

function SignInIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
      <path d="M10 16l4-4-4-4" />
      <path d="M14 12H4" />
    </svg>
  );
}

// The round stamp in the primary button (a play mark: "try it"); mirrored in Arabic by CSS.
function Stamp({ size }: { size: number }) {
  return (
    <span className="l-stamp" aria-hidden="true">
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" focusable="false">
        <path d="M8 5l11 7-11 7z" />
      </svg>
    </span>
  );
}

// The hero metronome, drawn (no free photo shows one in a kitchen without a maker's mark). It swings again, as the
// approved mockup (owner, Dec 13), under the hero's pause/play (globals.css .l-m-swing). Fixed photo colours
// (globals.css .l-m-*), as the hero is always dark.
function Metronome() {
  return (
    <div className="l-metro" aria-hidden="true">
      <svg viewBox="0 0 200 330" focusable="false">
        <defs>
          <linearGradient id="l-mw" x1="0" x2="1">
            <stop offset="0" className="l-m-wood-1" />
            <stop offset=".45" className="l-m-wood-2" />
            <stop offset="1" className="l-m-wood-3" />
          </linearGradient>
          <linearGradient id="l-mb" x1="0" x2="1">
            <stop offset="0" className="l-m-base-1" />
            <stop offset=".5" className="l-m-base-2" />
            <stop offset="1" className="l-m-base-3" />
          </linearGradient>
        </defs>
        <path d="M84 30h32l46 236H38z" fill="url(#l-mw)" />
        <path d="M92 30h16l-2-10h-12z" className="l-m-cap" />
        <path d="M90 58h20l30 196H60z" className="l-m-face" />
        <g className="l-m-scale" strokeWidth="2" strokeLinecap="round">
          <path d="M100 74v6M100 90v6M100 106v6M100 122v6M100 138v6M100 154v6M100 170v6M100 186v6M100 202v6M100 218v6" />
        </g>
        <rect x="30" y="262" width="140" height="56" rx="4" fill="url(#l-mb)" />
        <rect x="30" y="262" width="140" height="5" className="l-m-shadow" />
        <g className="l-m-swing">
          <path d="M100 262V44" className="l-m-arm" strokeWidth="4" strokeLinecap="round" />
          <rect x="88" y="104" width="24" height="20" rx="3" className="l-m-weight" />
        </g>
        <circle cx="100" cy="262" r="6" className="l-m-pivot" />
      </svg>
    </div>
  );
}


export default async function LandingPage({ params }: { params: Params }) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({ locale, namespace: "Landing" });
  const org = { org: ORG_NAME };

  const demoUrl = tableUrl(getAppUrl().url, DEMO_CONFIG.slug, DEMO_CONFIG.table1Code);
  const qr = qrSvgPath(demoUrl);
  const contact = getPublicContact();

  const whatsappOn = contact.hasPhone && isWhatsappEnabled(process.env.NEXT_PUBLIC_CONTACT_WHATSAPP);
  const shotLocale = locale === "ar" ? "ar" : "en";
  const shots = { board: HERO_SHOTS.board[shotLocale], menu: HERO_SHOTS.menu[shotLocale] };
  const kad = (chunks: React.ReactNode) => <span className="kad">{chunks}</span>;

  const demoRoles = [
    { role: "owner", title: t("roleOwnerTitle"), text: t("roleOwnerText"), button: t("roleOwnerButton") },
    { role: "kitchen", title: t("roleKitchenTitle"), text: t("roleKitchenText"), button: t("roleKitchenButton") },
    { role: "waiter", title: t("roleWaiterTitle"), text: t("roleWaiterText"), button: t("roleWaiterButton") },
  ] as const;
  const rules = [t("demoRuleShared"), t("demoRuleDisabled"), t("demoRuleNoPersonal")];
  const grid = t.raw("grid") as { title: string; text: string }[];
  const roleCopy = t.raw("roles") as { who: string; title: string; text: string; alt: string }[];
  const roleShots = [
    { shot: ROLE_SHOTS.menu[shotLocale], frame: "phone", sizes: "300px" },
    { shot: ROLE_SHOTS.board[shotLocale], frame: "tablet", sizes: "(min-width: 1024px) 620px, 100vw" },
    { shot: ROLE_SHOTS.stats[shotLocale], frame: "desk", sizes: "(min-width: 1024px) 720px, 100vw" },
  ] as const;
  const steps = t.raw("steps") as { n: string; title: string; text: string }[];

  return (
    // Landing wrapper (Dec 11 rebuild, slice 1): Readex Pro, warm mono palette, glass decision. data-glass starts
    // "off" (solid, the safe default); the inline script switches it before first paint, LandingGlass after a
    // client-side navigation. suppressHydrationWarning: the script changes data-glass before React hydrates.
    <div
      id="landing"
      className={`landing ${readex.variable} ${plexMono.variable} relative min-h-dvh text-ink`}
      data-ui="warm"
      data-glass="off"
      data-scrolled="0"
      suppressHydrationWarning
    >
      <InlineScript html={LANDING_GLASS_SCRIPT} />
      <LandingGlass targetId="landing" />
      <a href="#main" className="l-skip">
        {t("skipToContent")}
      </a>

      <ScrollState targetId="landing" heroId="hero" />
      {/* Refraction filter for the small glass elements (badge, ticket); used only where data-refract="1". */}
      <svg width="0" height="0" className="absolute" aria-hidden="true" focusable="false">
        <filter id="l-refract" x="0" y="0" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.008 0.012" numOctaves={2} seed={7} result="n" />
          <feDisplacementMap in="SourceGraphic" in2="n" scale={34} xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </svg>

      {/* Header: Tempo (the approved mockup, Dec 13). Brand; Casablanca clock in the centre; staff sign-in, the demo (desktop), language, theme. */}
      <header className="l-top">
        <div className="l-wrap l-bar l-glass">
          <div className="l-h-left">
            <a className="l-brand" href="#main">
              <BrandLogo size={32} detail="master" />
              <span className="l-brand-word" dir="ltr">
                Kadence
              </span>
              <span className="sr-only">{t("brandBy", org)}</span>
            </a>
          </div>
          {/* Tempo header (the approved mockup's, Dec 13): the Casablanca clock is the centre of the bar and beats
              once a second (the beat follows the hero's pause/play). */}
          <div className="l-h-mid">
            <span className="l-beat" aria-hidden="true" />
            <span className="l-clock" role="group" aria-label={t("clockLabel")}>
              <span className="l-clock-city">{t("city")}</span>
              <span className="l-clock-sep" aria-hidden="true">
                ·
              </span>
              <CasablancaClock />
            </span>
          </div>
          <div className="l-h-right">
            <a className="l-staff" href={`/${locale}/sign-in`}>
              <SignInIcon />
              <span className="l-staff-long">{t("staffSignIn")}</span>
              <span className="l-staff-short" aria-hidden="true">
                {t("staffShort")}
              </span>
            </a>
            <a className="l-btn l-btn-primary l-hcta" href="#demo">
              {t("tryDemoShort")}
              <Stamp size={14} />
            </a>
            <LanguageMenu locale={locale} label={t("languageMenu", { name: LOCALE_LABELS[locale] })} />
            {/* As the customer menu (Dec 13): the icon of the theme a tap switches to, named "Switch theme". */}
            <ThemeToggle showsNext label={t("themeSwitch")} />
            {/* Phones only (globals.css): staff sign-in and the theme switch live in here instead of the bar. */}
            <details className="l-menu" id="l-menu">
              <summary className="l-iconbtn" aria-label={t("menuLabel")}>
                <span className="l-burger" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </span>
              </summary>
              <nav className="l-menu-pop l-glass" aria-label={t("menuLabel")}>
                <a href="#roles">{t("menuRoles")}</a>
                <a href="#demo">{t("menuDemo")}</a>
                <a href="#start">{t("menuStart")}</a>
                <a href="#contact">{t("contactTitle")}</a>
                <hr />
                <a className="l-menu-staff" href={`/${locale}/sign-in`}>
                  <SignInIcon />
                  {t("staffSignIn")}
                </a>
                <ThemeToggle showsNext label={t("themeSwitch")}>
                  <span>{t("themeSwitch")}</span>
                </ThemeToggle>
              </nav>
            </details>
          </div>
        </div>
      </header>
      <PhoneMenu id="l-menu" />
      <div className="l-dock l-glass">
        <a className="l-btn l-btn-primary" href="#demo">
          {t("tryDemo")}
          <Stamp size={14} />
        </a>
      </div>
      <div className="l-menu-scrim" aria-hidden="true" />

      <main id="main" tabIndex={-1}>
        {/* ---- Hero: the kitchen pass at night, a still metronome, ONE live ticket (owner, Dec 11) ---- */}
        <section id="hero" className="l-hero on-photo" aria-labelledby="hero-title">
          <Image src={heroPhoto} alt="" fill sizes="100vw" fetchPriority="high" className="l-hero-bg" />
          <div className="l-hero-shade" aria-hidden="true" />
          <div className="l-wrap">
            <div className="l-hero-copy">
              <p className="l-badge l-glass l-glass-photo l-refract">
                <span className="l-bdot" aria-hidden="true" />
                {t("beta")}
              </p>
              <h1 id="hero-title" className="l-display">
                {t("heroTitle")}
              </h1>
              <p className="l-lead">{t("heroLead")}</p>
              <div className="l-actions">
                <a href="#demo" className="l-btn l-btn-primary">
                  {t("tryDemo")}
                  <Stamp size={16} />
                </a>
                <a href="#contact" className="l-btn l-btn-secondary l-glass l-glass-photo">
                  {t("talkToUs")}
                </a>
              </div>
            </div>
            <div className="l-scene">
              <div className="l-glow" aria-hidden="true" />
              <div className="l-counter" aria-hidden="true" />
              <Metronome />
              {/* The product floating beside the ticket, as the approved mockup (owner, Dec 13): the kitchen board
                  on a tablet (not on the phone) and the customer menu on a phone, real screenshots in this
                  language and theme. Decorative: the roles section below shows and names the same screens. */}
              <div className="l-device l-device-tablet l-glass l-glass-photo l-float" aria-hidden="true">
                <Image src={shots.board.light} alt="" sizes="(min-width: 1024px) 440px, (min-width: 768px) 50vw, 1px" className="l-only-light" />
                <Image src={shots.board.dark} alt="" sizes="(min-width: 1024px) 440px, (min-width: 768px) 50vw, 1px" className="l-only-dark" />
              </div>
              <div className="l-device l-device-phone l-glass l-glass-photo l-float" aria-hidden="true">
                <Image src={shots.menu.light} alt="" sizes="(min-width: 1024px) 180px, 46vw" className="l-only-light" />
                <Image src={shots.menu.dark} alt="" sizes="(min-width: 1024px) 180px, 46vw" className="l-only-dark" />
              </div>
              <HeroTicket />
            </div>
          </div>
        </section>

        {/* ---- 01-04: what changes, stated plainly ---- */}
        <section className="l-block" aria-labelledby="grid-title">
          <div className="l-wrap">
            <h2 className="l-h" id="grid-title">
              {t("gridTitle")}
            </h2>
            <div className="l-grid4">
              {grid.map((g, i) => (
                <div className="l-cell" key={g.title}>
                  <span className="l-num l-mono" aria-hidden="true">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <h3 className="l-h3">{g.title}</h3>
                  <p>{g.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ---- Interlude: tickets on the pass ---- */}
        <section className="l-interlude on-photo" aria-label={t("interludeSmall")}>
          <Image src={photoTickets} alt="" fill sizes="100vw" className="l-cover" />
          <div className="l-interlude-shade" aria-hidden="true" />
          <div className="l-wrap">
            <p className="l-interlude-line">
              {t.rich("interlude", { kad })}
              <small>{t("interludeSmall")}</small>
            </p>
          </div>
        </section>

        {/* ---- Roles: one real screenshot per role, in the device it runs on ---- */}
        <section id="roles" tabIndex={-1} className="l-block" aria-labelledby="roles-title">
          <div className="l-wrap">
            <h2 className="l-h" id="roles-title">
              {t("rolesTitle")}
            </h2>
            <div className="l-roles">
              {roleShots.map((r, i) => (
                <article className="l-role" key={r.frame}>
                  <div>
                    <p className="l-who">{roleCopy[i].who}</p>
                    <h3 className="l-role-title">{roleCopy[i].title}</h3>
                    <p className="l-role-text">{roleCopy[i].text}</p>
                  </div>
                  <div className="l-shot">
                    <div className={`l-frame l-frame-${r.frame}`}>
                      <Image src={r.shot.light} alt={roleCopy[i].alt} sizes={r.sizes} className="l-only-light" />
                      <Image src={r.shot.dark} alt={roleCopy[i].alt} sizes={r.sizes} className="l-only-dark" />
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* ---- Sign-off interlude ---- */}
        <section className="l-interlude on-photo" aria-label={t("signoff")}>
          <Image src={photoTerrace} alt="" fill sizes="100vw" className="l-cover" />
          <div className="l-interlude-shade" aria-hidden="true" />
          <div className="l-wrap">
            <p className="l-interlude-line">{t("signoff")}</p>
          </div>
        </section>

        {/* ---- Demo: the same three sign-in forms (POST /api/demo-login), the rules, the customer menu ---- */}
        <section id="demo" tabIndex={-1} className="l-block l-demo" aria-labelledby="demo-title">
          <div className="l-wrap">
            <div className="l-demo-head">
              <p className="l-kicker">{t("demoKicker")}</p>
              <h2 className="l-h" id="demo-title">
                {t("demoTitle")}
              </h2>
              <p className="l-lead">{t("demoLead")}</p>
              {/* Desktop only (owner, Dec 11): scan it, order on the phone, watch the board here. Beside the lead, the
                  card at the far edge (Dec 13): the headline keeps the full width and the section is no taller than
                  the mockup (scripts/ui-snapshots.ts checks the card never meets the headline).
                  QR: explicit black modules on a SOLID white background with the quiet zone, in both themes. */}
              <div className="l-qr">
                <p>{t("qrCaption")}</p>
                <div className="l-qr-card bg-[#ffffff]">
                  {/* 123 px: 3 px per module for the production URL (41 modules with the quiet zone). */}
                  <svg viewBox={`0 0 ${qr.size} ${qr.size}`} width={123} height={123} shapeRendering="crispEdges" role="img" aria-label={t("qrLabel")}>
                    <rect width={qr.size} height={qr.size} fill="#fff" />
                    <path d={qr.path} fill="#000" />
                  </svg>
                </div>
              </div>
            </div>
            <div className="l-notice">
              <Suspense fallback={null}>
                <DemoNotice />
              </Suspense>
            </div>
            <div className="l-demo-grid">
              {demoRoles.map((r) => (
                <div className="l-demo-card" key={r.role}>
                  <h3 className="l-h3">{r.title}</h3>
                  <p>{r.text}</p>
                  <form method="POST" action="/api/demo-login">
                    <input type="hidden" name="role" value={r.role} />
                    <input type="hidden" name="locale" value={locale} />
                    <button type="submit" className="l-btn l-btn-primary">
                      {r.button}
                      <Stamp size={16} />
                    </button>
                  </form>
                </div>
              ))}
            </div>
            <div className="l-demo-foot">
              <div className="l-demo-customer">
                <span className="l-note-reset">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
                    <path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5" />
                  </svg>
                  {t("resetNote")}
                </span>
                <p>
                  <a className="l-customer-link" href={demoUrl}>
                    {t("customerOpen")}
                  </a>
                </p>
                {/* The demo records something too (browser type, coded IP): the privacy page says what. */}
                <p className="l-demo-privacy">
                  <a href={`/${locale}/privacy`}>{t("privacyLink")}</a>
                </p>
              </div>
              <ul className="l-rules">
                {rules.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* ---- Getting started during the beta: three real steps ---- */}
        <section id="start" tabIndex={-1} className="l-block" aria-labelledby="start-title">
          <div className="l-wrap">
            <h2 className="l-h" id="start-title">
              {t("startTitle")}
            </h2>
            <p className="l-lead">{t.rich("startLead", { kad })}</p>
            <ol className="l-steps">
              {steps.map((st) => (
                <li key={st.n}>
                  <span className="l-step-n l-mono">{st.n}</span>
                  <h3 className="l-h3">{st.title}</h3>
                  <p>{st.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ---- Contact: two optional fields (since Dec 13) that fill a message opened in WhatsApp (or the e-mail app), and the
             e-mail link beside it (components/landing/contact-form.tsx). Nothing posts to our server. Without WhatsApp
             or e-mail in the environment the form is not shown; a phone alone gets the "Show phone number" button. ---- */}
        <section id="contact" tabIndex={-1} className="l-block l-contact-block" aria-labelledby="contact-title">
          <div className="l-wrap l-contact">
            <div>
              <h2 className="l-h" id="contact-title">
                {t("contactTitle")}
              </h2>
              <p className="l-lead">{t("contactLead")}</p>
              {(whatsappOn || contact.email || contact.hasPhone) && (
                <div className="l-contact-list">
                  <ContactForm email={contact.email} />
                  {contact.hasPhone && !whatsappOn && <PhoneReveal />}
                </div>
              )}
            </div>
            <div className="l-pic">
              <Image src={photoInterior} alt="" fill sizes="(min-width: 1024px) 50vw, 100vw" className="l-cover" />
            </div>
          </div>
        </section>
      </main>

      <footer className="l-footer">
        <div className="l-wrap">
          <p className="l-signoff" aria-hidden="true">
            {t("signoff")}
          </p>
          <div className="l-fine">
            <span>{t.rich("byline", { kad, org: ORG_NAME })}</span>
            <span dir="ltr">{t("footerCopyright", org)}</span>
            <span className="l-grow" />
            <a className="l-fine-staff" href={`/${locale}/sign-in`}>
              <SignInIcon />
              {t("staffSignIn")}
            </a>
            {contact.websiteUrl && <a href={contact.websiteUrl}>{t("contactWebsite")}</a>}
            {contact.repoUrl && <a href={contact.repoUrl}>{t("contactRepo")}</a>}
            {contact.legalUrl && <a href={contact.legalUrl}>{t("legalLink")}</a>}
            <a href={`/${locale}/privacy`}>{t("privacyLink")}</a>
            <span className="l-fine-clock" role="group" aria-label={t("clockLabel")}>
              <span>{t("city")}</span>
              <span aria-hidden="true">·</span>
              <CasablancaClock />
            </span>
          </div>
        </div>
      </footer>
      {/* Vercel production builds only: nothing from local builds, tests or previews. Read at build time. */}
      {process.env.VERCEL_ENV === "production" && <LandingAnalytics />}
    </div>
  );
}
