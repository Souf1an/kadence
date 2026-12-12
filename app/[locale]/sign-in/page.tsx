import { hasLocale } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { routing } from "@/i18n/routing";
import { LOCALE_LABELS } from "@/lib/locale-labels";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignInForm } from "@/components/auth/sign-in-form";
import { LanguageMenu } from "@/components/landing/language-menu";
import photo from "@/public/auth/plating.jpg";

// Staff sign-in (redesign Dec 12, kadence-handoff/proposals/auth-build.md). Prerendered per locale: the form is a
// client component; nothing here reads the request. Public sign-up is closed: there is no sign-up link.
export default async function SignInPage() {
  const locale = await getLocale();
  if (!hasLocale(routing.locales, locale)) notFound();
  const tl = await getTranslations("Landing");
  return (
    <AuthShell
      page="sign-in"
      photo={photo}
      language={<LanguageMenu locale={locale} label={tl("languageMenu", { name: LOCALE_LABELS[locale] })} path="/sign-in" />}
    >
      <section className="a-card l-glass">
        <SignInForm />
      </section>
    </AuthShell>
  );
}
