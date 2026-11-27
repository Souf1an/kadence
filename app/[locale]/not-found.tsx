import { getLocale, getTranslations } from "next-intl/server";

// 404 inside the locale layout (so it gets the theme, the fonts and the page background). Rendered
// for notFound() calls and unknown paths under /<locale>/. The HTTP status / streamed
// NEXT_HTTP_ERROR_FALLBACK;404 marker are unchanged (tests rely on them).
export default async function NotFound() {
  const [t, locale] = await Promise.all([getTranslations("System"), getLocale()]);
  return (
    <main className="mx-auto max-w-md px-4 py-16">
      <div className="glass p-6 text-center">
        <p className="badge mx-auto" dir="ltr">
          404
        </p>
        <h1 className="mt-4 text-2xl font-bold">{t("notFoundTitle")}</h1>
        <p className="mt-2 text-muted">{t("notFoundBody")}</p>
        <a href={`/${locale}`} className="btn btn-primary mt-6">
          {t("backHome")}
        </a>
      </div>
    </main>
  );
}
