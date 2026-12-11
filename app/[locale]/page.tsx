import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { routing } from "@/i18n/routing";
import { getAppUrl } from "@/lib/app-url";
import { qrSvgPath, tableUrl } from "@/lib/qr";
import { DEMO_CONFIG } from "@/lib/demo-config";
import { ORG_NAME } from "@/lib/brand";
import { getPublicContact, mailtoHref } from "@/lib/contact";
import { LanguageSwitcher } from "@/components/language-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { DemoNotice } from "@/components/demo-notice";
import { PhoneReveal } from "@/components/phone-reveal";
import { InlineScript } from "@/components/inline-script";
import { LandingGlass } from "@/components/landing-glass";
import { readex } from "@/components/landing-fonts";
import { LANDING_GLASS_SCRIPT } from "@/lib/landing-glass";

// Public landing page: Kadence, a product by JC PROD, UNDER CONSTRUCTION (step 17c). Prerendered per
// locale: no database access, nothing request-time (no current date: the footer has no year).
// Client JS: language switcher, theme toggle, demo notice (reads ?demo=) and phone reveal.
// Honesty rules (HANDOFF 9h/9i): no invented customers, testimonials, logos, numbers, awards or
// certifications; no individual names (only the organization, lib/brand.ts); subscriptions are not
// open (no form, no price, no date, no payment); the demo credentials are never shown (the role
// buttons POST to /api/demo-login, which signs in server-side).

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

// ---- Inline icons (decorative: aria-hidden) ----
const ICONS = {
  logo: ["M5 4v16", "M5 12l8-8", "M8.5 9.5 15 20", "M17 7.5h2.5", "M17 12h3.5", "M17 16.5h2"],
  owner: ["M4 20V11", "M10 20V5", "M16 20v-6", "M21 20H3"],
  kitchen: ["M12 3c1 3 4.5 5 4.5 9.5a4.5 4.5 0 0 1-9 0c0-2.2 1-3.6 2.2-4.7 0 2 1 3.2 2.3 3.2 0-3.2-1-5.2 0-8z"],
  waiter: ["M3 17h18", "M5 17a7 7 0 0 1 14 0", "M12 7V5", "M10 5h4", "M3 20h18"],
  customer: ["M8 2.5h8a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5z", "M11 18.5h2"],
  info: ["M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z", "M12 16.5v-5", "M12 8h.01"],
  construction: ["M3 20h18", "M5 20l3.5-14h7L19 20", "M7 14h10", "M8.2 9h7.6"],
  check: ["M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z", "M8 12.5l2.7 2.7L16 9.5"],
  shield: ["M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z", "M9 12l2 2 4-4"],
  qr: ["M4 4h6v6H4z", "M14 4h6v6h-6z", "M4 14h6v6H4z", "M14 14h2.5v2.5H14z", "M20 14v.01", "M14 20h.01", "M17.5 17.5H20V20h-2.5z"],
  globe: ["M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z", "M3 12h18", "M12 3a14 14 0 0 1 0 18", "M12 3a14 14 0 0 0 0 18"],
  tools: ["M5 21v-7", "M5 10V3", "M12 21v-9", "M12 8V3", "M19 21v-5", "M19 12V3", "M2 14h6", "M9 8h6", "M16 16h6"],
  box: ["M21 8 12 3 3 8v8l9 5 9-5z", "M3 8l9 5 9-5", "M12 13v8"],
  coins: ["M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z", "M14.5 9.5c-.4-.9-1.3-1.5-2.5-1.5-1.5 0-2.5.8-2.5 2s1 1.7 2.5 2 2.5.8 2.5 2-1 2-2.5 2c-1.2 0-2.1-.6-2.5-1.5", "M12 6.5V8", "M12 16v1.5"],
  chart: ["M4 4v16h16", "M8 15l3.5-4 3 2.5L20 7"],
  users: ["M16 20v-1.5a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4V20", "M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z", "M21 20v-1.5a4 4 0 0 0-3-3.8", "M15.5 4.2a3.5 3.5 0 0 1 0 6.6"],
  receipt: ["M6 3h12v18l-3-2-3 2-3-2-3 2z", "M9 8h6", "M9 12h6"],
  arrow: ["M5 12h14", "M13 6l6 6-6 6"],
  mail: ["M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z", "M21 7l-9 6-9-6"],
  phone: ["M5 3h3.5l1.5 4.5-2.2 1.4a11 11 0 0 0 5.3 5.3l1.4-2.2L19 13.5V17a2 2 0 0 1-2 2A15 15 0 0 1 3 5a2 2 0 0 1 2-2z"],
  link: ["M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2", "M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"],
  code: ["M16 18l6-6-6-6", "M8 6l-6 6 6 6"],
  staff: ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"],
} as const;

function Icon({ name, className = "h-5 w-5" }: { name: keyof typeof ICONS; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {ICONS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

function IconBadge({ name }: { name: keyof typeof ICONS }) {
  return (
    <span className="surface inline-flex h-11 w-11 shrink-0 items-center justify-center text-link">
      <Icon name={name} className="h-6 w-6" />
    </span>
  );
}

const STACK = ["Next.js", "TypeScript", "PostgreSQL", "Prisma", "Better Auth", "next-intl", "Tailwind CSS", "Supabase"];
const H2 = "text-3xl font-semibold tracking-tight text-ink";

export default async function LandingPage({ params }: { params: Params }) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({ locale, namespace: "Landing" });
  const org = { org: ORG_NAME };

  const demoUrl = tableUrl(getAppUrl().url, DEMO_CONFIG.slug, DEMO_CONFIG.table1Code);
  const qr = qrSvgPath(demoUrl);
  const contact = getPublicContact();
  const mailto = contact.email ? mailtoHref(contact.email, t("mailSubject"), t("mailBody", org)) : null;

  const roles = [
    { role: "owner", icon: "owner", title: t("roleOwnerTitle"), text: t("roleOwnerText"), button: t("roleOwnerButton") },
    { role: "kitchen", icon: "kitchen", title: t("roleKitchenTitle"), text: t("roleKitchenText"), button: t("roleKitchenButton") },
    { role: "waiter", icon: "waiter", title: t("roleWaiterTitle"), text: t("roleWaiterText"), button: t("roleWaiterButton") },
  ] as const;
  const benefits = [
    { icon: "receipt", title: t("benefitCounterTitle"), text: t("benefitCounterText") },
    { icon: "globe", title: t("benefitLanguagesTitle"), text: t("benefitLanguagesText") },
    { icon: "kitchen", title: t("benefitKitchenTitle"), text: t("benefitKitchenText") },
    { icon: "coins", title: t("benefitMarginTitle"), text: t("benefitMarginText") },
  ] as const;
  const rules = [t("demoRuleShared"), t("demoRuleReset"), t("demoRuleDisabled"), t("demoRuleNoPersonal")];
  const steps = [
    { title: t("howScanTitle"), text: t("howScanText") },
    { title: t("howOrderTitle"), text: t("howOrderText") },
    { title: t("howServeTitle"), text: t("howServeText") },
  ];
  const features = [
    { icon: "qr", title: t("featureOrderingTitle"), text: t("featureOrderingText") },
    { icon: "globe", title: t("featureLanguagesTitle"), text: t("featureLanguagesText") },
    { icon: "tools", title: t("featureOwnerTitle"), text: t("featureOwnerText") },
    { icon: "box", title: t("featureStockTitle"), text: t("featureStockText") },
    { icon: "coins", title: t("featureCostsTitle"), text: t("featureCostsText") },
    { icon: "chart", title: t("featureStatsTitle"), text: t("featureStatsText") },
    { icon: "users", title: t("featureTeamTitle"), text: t("featureTeamText") },
  ] as const;
  const security = [t("secRls"), t("secPrices"), t("secLimits"), t("secInvites"), t("secMoney"), t("secTime"), t("secTests")];

  return (
    // Landing wrapper (Dec 11 rebuild, slice 1): Readex Pro, warm mono palette, glass decision. data-glass starts
    // "off" (solid, the safe default); the inline script switches it before first paint, LandingGlass after a
    // client-side navigation. suppressHydrationWarning: the script changes data-glass before React hydrates.
    <div
      id="landing"
      className={`landing ${readex.variable} relative min-h-dvh text-ink`}
      data-ui="warm"
      data-glass="off"
      suppressHydrationWarning
    >
      <InlineScript html={LANDING_GLASS_SCRIPT} />
      <LandingGlass targetId="landing" />
      <a
        href="#main"
        className="btn btn-primary sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-50"
      >
        {t("skipToContent")}
      </a>

      {/* Non-sticky below 640 px (a two-row sticky header would cover too much of a phone screen). */}
      <header className="z-20 px-3 pt-3 sm:sticky sm:top-0 sm:px-6">
        <div className="glass mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <span className="inline-flex items-center gap-2">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-accent text-on-accent">
              <Icon name="logo" className="h-5 w-5" />
            </span>
            {/* Stacked below 640 px so the brand and "Staff sign-in" share one row on a phone. */}
            <span className="flex flex-col leading-tight sm:flex-row sm:items-baseline sm:gap-2">
              <span className="text-lg font-semibold tracking-tight" dir="ltr">Kadence</span>
              <span className="text-sm text-muted">{t("brandBy", org)}</span>
            </span>
          </span>
          {/* Below 640 px: a 44 px icon button (the text stays its accessible name), so the brand and the
              link share the first row in every language. */}
          <a href={`/${locale}/sign-in`} className="btn btn-ghost btn-sm max-sm:w-11 max-sm:px-0 sm:order-last" title={t("staffSignIn")}>
            <Icon name="staff" className="h-5 w-5 sm:hidden" />
            <span className="max-sm:sr-only">{t("staffSignIn")}</span>
          </a>
          {/* Language switcher + theme switch: always ONE row (short labels below 640 px). */}
          <div className="flex w-full flex-nowrap items-center justify-end gap-2 sm:w-auto">
            <div role="group" aria-label={t("languageLabel")}>
              <Suspense fallback={<div className="h-12 w-36 sm:w-56" />}>
                <LanguageSwitcher />
              </Suspense>
            </div>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main id="main" tabIndex={-1} className="mx-auto max-w-6xl px-4 pb-16 sm:px-6">
        {/* ---- Hero ---- */}
        <section aria-labelledby="hero-title" className="glass glass-sheen mt-6 px-6 py-10 sm:px-10 sm:py-14">
          <p className="badge badge-warning text-sm">
            <Icon name="construction" className="h-4 w-4" />
            {t("status")}
          </p>
          <h1 id="hero-title" className="mt-5 max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-5xl lg:text-6xl">
            {t("heroTitle")}
          </h1>
          <p className="mt-5 max-w-2xl text-lg leading-8 text-muted">{t("heroLead")}</p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <a href="#demo" className="btn btn-primary">
              {t("tryDemo")}
              <Icon name="arrow" className="h-5 w-5 rtl:-scale-x-100" />
            </a>
            <a href="#subscribe" className="btn btn-secondary">
              {t("subscribeCta")}
            </a>
          </div>
        </section>

        {/* ---- Benefits ---- */}
        <section aria-labelledby="benefits-title" className="py-12">
          <h2 id="benefits-title" className={H2}>
            {t("benefitsTitle")}
          </h2>
          <ul className="mt-6 grid gap-4 sm:grid-cols-2">
            {benefits.map((b) => (
              <li key={b.title} className="glass flex gap-4 p-6">
                <IconBadge name={b.icon} />
                <div>
                  <h3 className="text-lg font-semibold">{b.title}</h3>
                  <p className="mt-1 text-muted">{b.text}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        {/* ---- Demo ---- */}
        <section id="demo" aria-labelledby="demo-title" className="scroll-mt-28 py-12">
          <h2 id="demo-title" className={H2}>
            {t("demoTitle")}
          </h2>
          <p className="mt-3 max-w-2xl text-muted">{t("demoIntro")}</p>

          <div className="mt-6">
            <Suspense fallback={null}>
              <DemoNotice />
            </Suspense>
          </div>

          <div className="alert alert-info mt-6 flex gap-4 border-hairline">
            <span className="mt-0.5">
              <Icon name="info" className="h-6 w-6" />
            </span>
            <div className="text-ink">
              <h3 className="font-semibold">{t("demoRulesTitle")}</h3>
              <ul className="mt-2 list-disc space-y-1 ps-5 text-sm">
                {rules.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ul>
            </div>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {roles.map((r) => (
              <article key={r.role} className="glass flex flex-col p-6">
                <IconBadge name={r.icon} />
                <h3 className="mt-4 text-xl font-semibold">{r.title}</h3>
                <p className="mt-2 flex-1 text-muted">{r.text}</p>
                <form method="POST" action="/api/demo-login" className="mt-6">
                  <input type="hidden" name="role" value={r.role} />
                  <input type="hidden" name="locale" value={locale} />
                  <button type="submit" className="btn btn-primary w-full">
                    {r.button}
                  </button>
                </form>
              </article>
            ))}
          </div>

          <article className="glass mt-4 flex flex-col gap-6 p-6 md:flex-row md:items-center">
            {/* QR: explicit black modules on a SOLID white background with the quiet zone, in both themes. */}
            <div className="shrink-0 self-center rounded-2xl bg-[#ffffff] p-3 shadow-sm">
              <svg
                viewBox={`0 0 ${qr.size} ${qr.size}`}
                width={176}
                height={176}
                className="h-44 w-44"
                shapeRendering="crispEdges"
                role="img"
                aria-label={t("qrLabel")}
              >
                <rect width={qr.size} height={qr.size} fill="#fff" />
                <path d={qr.path} fill="#000" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              <IconBadge name="customer" />
              <h3 className="mt-4 text-xl font-semibold">{t("customerTitle")}</h3>
              <p className="mt-2 text-muted">{t("customerText")}</p>
              <p className="mt-2 font-medium">{t("customerHint")}</p>
              <a href={demoUrl} className="btn btn-secondary mt-4">
                {t("customerOpen")}
              </a>
            </div>
          </article>
        </section>

        {/* ---- How it works ---- */}
        <section aria-labelledby="how-title" className="py-12">
          <h2 id="how-title" className={H2}>
            {t("howTitle")}
          </h2>
          <ol className="mt-6 grid gap-4 md:grid-cols-3">
            {steps.map((step, i) => (
              <li key={step.title} className="glass p-6">
                <span dir="ltr" className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-accent text-lg font-semibold text-on-accent">
                  {i + 1}
                </span>
                <h3 className="mt-4 text-lg font-semibold">{step.title}</h3>
                <p className="mt-2 text-muted">{step.text}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* ---- Features (dense surfaces: many cards, no blur) ---- */}
        <section aria-labelledby="features-title" className="py-12">
          <h2 id="features-title" className={H2}>
            {t("featuresTitle")}
          </h2>
          <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((f) => (
              <li key={f.title} className="surface p-6">
                <IconBadge name={f.icon} />
                <h3 className="mt-4 text-lg font-semibold">{f.title}</h3>
                <p className="mt-2 text-muted">{f.text}</p>
              </li>
            ))}
          </ul>
        </section>

        {/* ---- Security and reliability + built with ---- */}
        <section aria-labelledby="security-title" className="py-12">
          <div className="glass p-6 sm:p-8">
            <h2 id="security-title" className="text-2xl font-semibold tracking-tight">
              {t("securityTitle")}
            </h2>
            <p className="mt-2 text-muted">{t("securityIntro")}</p>
            <ul className="mt-5 grid gap-3 md:grid-cols-2">
              {security.map((item) => (
                <li key={item} className="flex gap-3">
                  <span className="mt-0.5 shrink-0 text-secondary">
                    <Icon name="shield" className="h-5 w-5" />
                  </span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            <h3 className="mt-8 text-sm font-semibold text-muted">{t("builtWithTitle")}</h3>
            <ul className="mt-3 flex flex-wrap gap-2">
              {[...STACK, t("hostingTarget", { name: "Vercel" })].map((name) => (
                <li key={name} className="badge" dir="ltr">
                  {name}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* ---- Subscribe (not open yet: no form, no price, no date) ---- */}
        <section id="subscribe" aria-labelledby="subscribe-title" className="scroll-mt-28 py-12">
          <div className="glass glass-sheen p-6 sm:p-8">
            <h2 id="subscribe-title" className="text-2xl font-semibold tracking-tight">
              {t("subscribeTitle")}
            </h2>
            <p className="badge badge-warning mt-4 text-sm">
              <Icon name="construction" className="h-4 w-4" />
              {t("status")}
            </p>
            <p className="mt-4 max-w-2xl text-muted">{t("subscribeText", org)}</p>
            {(mailto || contact.hasPhone) && (
              <ul className="mt-6 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-8">
                {mailto && contact.email && (
                  <li className="flex min-h-11 items-center gap-3">
                    <Icon name="mail" />
                    <span className="sr-only">{t("contactEmail")}: </span>
                    <a href={mailto} dir="ltr" className="link">
                      {contact.email}
                    </a>
                  </li>
                )}
                {contact.hasPhone && (
                  <li className="flex min-h-11 flex-wrap items-center gap-3">
                    <Icon name="phone" />
                    <span className="sr-only">{t("contactPhone")}: </span>
                    <PhoneReveal />
                  </li>
                )}
              </ul>
            )}
          </div>
        </section>

        {/* ---- About ---- */}
        <section aria-labelledby="about-title" className="py-12">
          <div className="surface p-6 sm:p-8">
            <h2 id="about-title" className="text-2xl font-semibold tracking-tight">
              {t("aboutTitle")}
            </h2>
            <p className="mt-3 text-muted">{t("aboutText", org)}</p>
            {(contact.websiteUrl || contact.repoUrl) && (
              <ul className="mt-4 flex flex-wrap gap-x-8 gap-y-2">
                {contact.websiteUrl && (
                  <li className="flex min-h-11 items-center gap-3">
                    <Icon name="link" />
                    <a href={contact.websiteUrl} className="link">
                      {t("contactWebsite")}
                    </a>
                  </li>
                )}
                {contact.repoUrl && (
                  <li className="flex min-h-11 items-center gap-3">
                    <Icon name="code" />
                    <a href={contact.repoUrl} className="link">
                      {t("contactRepo")}
                    </a>
                  </li>
                )}
              </ul>
            )}
          </div>
        </section>
      </main>

      <footer className="px-3 pb-6 sm:px-6">
        <div className="surface mx-auto flex max-w-6xl flex-col gap-2 px-5 py-6 text-sm text-muted">
          <p className="font-semibold text-ink" dir="ltr">
            {t("footerCopyright", org)}
          </p>
          <p>{t("status")}</p>
          <p>{t("footerDemo")}</p>
          {(contact.legalUrl || contact.privacyUrl) && (
            <p className="flex flex-wrap gap-x-6">
              {contact.legalUrl && (
                <a href={contact.legalUrl} className="link inline-flex min-h-11 items-center">
                  {t("legalLink")}
                </a>
              )}
              {contact.privacyUrl && (
                <a href={contact.privacyUrl} className="link inline-flex min-h-11 items-center">
                  {t("privacyLink")}
                </a>
              )}
            </p>
          )}
        </div>
      </footer>
    </div>
  );
}
