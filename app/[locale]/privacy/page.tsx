import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { BrandLogo } from "@/components/brand-logo";
import { InlineScript } from "@/components/inline-script";
import { LandingGlass } from "@/components/landing-glass";
import { plexMono, readex } from "@/components/landing-fonts";
import { LanguageMenu } from "@/components/landing/language-menu";
import { ThemeToggle } from "@/components/theme-toggle";
import { routing } from "@/i18n/routing";
import { ORG_NAME } from "@/lib/brand";
import { LANDING_GLASS_SCRIPT } from "@/lib/landing-glass";
import { LOCALE_LABELS } from "@/lib/locale-labels";
import { PRIVACY, PRIVACY_UPDATED, type Block } from "@/lib/privacy-content";

// Public privacy page, in the landing page's style (globals.css .l-legal). Prerendered per locale: no database, no
// request data, no sign-in. No analytics here: the text says they run on the home page only, so nothing from
// components/landing/analytics.tsx is imported, and the landing's links to this page are full page loads.

type Params = Promise<{ locale: string }>;

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) return {};
  return { title: PRIVACY[locale].metaTitle };
}

// The inline marks of lib/privacy-content.ts.
const MARKS = /(\*\*[^*]+\*\*|`[^`]+`|\[\[[^\]]+\]\]|https:\/\/[^\s)]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/;

function inline(text: string): React.ReactNode {
  return text.split(MARKS).map((part, i) => {
    if (i % 2 === 0) return part;
    if (part.startsWith("**")) return <strong key={i}>{inline(part.slice(2, -2))}</strong>;
    if (part.startsWith("`")) return <code key={i} dir="ltr">{part.slice(1, -1)}</code>;
    if (part.startsWith("[[")) return <bdi key={i} dir="ltr">{part.slice(2, -2)}</bdi>;
    return (
      <a key={i} href={part.startsWith("https://") ? part : `mailto:${part}`} dir="ltr">
        {part}
      </a>
    );
  });
}

// On a phone each row becomes a card with its column names (CSS), so a table never scrolls the page sideways. The
// roles keep the table semantics when CSS changes the display.
function Content({ block }: { block: Block }) {
  if ("h3" in block) return <h3 className="l-h3">{block.h3}</h3>;
  if ("p" in block) return <p>{inline(block.p)}</p>;
  if ("list" in block)
    return (
      <ul>
        {block.list.map((item, i) => (
          <li key={i}>{inline(item)}</li>
        ))}
      </ul>
    );
  const { head, rows } = block.table;
  return (
    <table role="table">
      <thead role="rowgroup">
        <tr role="row">
          {head.map((h) => (
            <th key={h} scope="col" role="columnheader">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map((row, i) => (
          <tr key={i} role="row">
            {row.map((cell, j) => (
              <td key={j} role="cell" data-label={head[j]}>
                <span>{inline(cell)}</span>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function PrivacyPage({ params }: { params: Params }) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({ locale, namespace: "Landing" });
  const c = PRIVACY[locale];
  const date = new Intl.DateTimeFormat(locale === "ar" ? "ar-MA" : locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${PRIVACY_UPDATED}T00:00:00Z`),
  );
  const [before, after] = c.updated.split("{date}");

  return (
    // data-scrolled="1": the header's theme colours, as there is no dark hero behind it.
    <div
      id="privacy"
      className={`landing ${readex.variable} ${plexMono.variable} relative min-h-dvh text-ink`}
      data-ui="warm"
      data-glass="off"
      data-scrolled="1"
      suppressHydrationWarning
    >
      <InlineScript html={LANDING_GLASS_SCRIPT} />
      <LandingGlass targetId="privacy" />
      <a href="#main" className="l-skip">
        {t("skipToContent")}
      </a>
      <header className="l-top">
        <div className="l-wrap l-bar l-glass">
          <div className="l-h-left">
            <a className="l-brand" href={`/${locale}`}>
              <BrandLogo size={32} detail="master" />
              <span className="l-brand-word" dir="ltr">
                Kadence
              </span>
              <span className="sr-only">{t("brandBy", { org: ORG_NAME })}</span>
            </a>
          </div>
          <div className="l-h-mid" />
          <div className="l-h-right">
            <LanguageMenu locale={locale} label={t("languageMenu", { name: LOCALE_LABELS[locale] })} path="/privacy" />
            <ThemeToggle showsNext label={t("themeSwitch")} />
          </div>
        </div>
      </header>

      <main id="main" tabIndex={-1} className="l-wrap l-legal">
        <h1>{c.title}</h1>
        {c.reference && <p className="l-legal-note">{c.reference}</p>}
        <section className="l-legal-summary" aria-labelledby="privacy-summary">
          <h2 id="privacy-summary">{c.summaryTitle}</h2>
          {c.summary.map((line, i) => (
            <p key={i}>{inline(line)}</p>
          ))}
        </section>
        <p>{inline(c.beta)}</p>
        {c.sections.map((s) => (
          <section key={s.id} aria-labelledby={`privacy-${s.id}`}>
            <h2 id={`privacy-${s.id}`}>{s.title}</h2>
            {s.blocks.map((block, i) => (
              <Content key={i} block={block} />
            ))}
          </section>
        ))}
        <p className="l-legal-note">
          {before}
          <time dateTime={PRIVACY_UPDATED}>{date}</time>
          {after}
        </p>
      </main>

      <footer className="l-footer">
        <div className="l-wrap">
          <div className="l-fine">
            <span>{t.rich("byline", { kad: (chunks) => <span className="kad">{chunks}</span>, org: ORG_NAME })}</span>
            <span dir="ltr">{t("footerCopyright", { org: ORG_NAME })}</span>
            <span className="l-grow" />
            <a href={`/${locale}`}>{t("backHome")}</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
