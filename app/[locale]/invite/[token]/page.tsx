import { Suspense } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { hasLocale } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import { routing } from "@/i18n/routing";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { findValidInvitation } from "@/lib/invite-token";
import { joinInvite } from "@/lib/accept-invite";
import { LOCALE_LABELS } from "@/lib/locale-labels";
import { AcceptInviteForm } from "@/components/accept-invite-form";
import { AuthShell } from "@/components/auth/auth-shell";
import { LanguageMenu } from "@/components/landing/language-menu";
import { isolate } from "@/lib/bidi";
import photo from "@/public/auth/tea-glass.jpg";

type Params = Promise<{ token: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;
type Locale = (typeof routing.locales)[number];

// Invitation page (redesign Dec 12, kadence-handoff/proposals/auth-build.md; slice 1: the new shell around the
// existing states). The token is request data (never prerendered), so everything that reads it sits inside a
// Suspense boundary: the card body and the language menu (its links keep the visitor on this invitation).
// next.config.ts sends Referrer-Policy: no-referrer on this path, so the token never leaks through a link.
export default async function InvitePage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const locale = await getLocale();
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations("Invite");
  const tl = await getTranslations("Landing");
  const label = tl("languageMenu", { name: LOCALE_LABELS[locale] });
  return (
    <AuthShell
      page="invite"
      photo={photo}
      language={
        <Suspense fallback={<LanguageMenu locale={locale} label={label} />}>
          <InviteLanguage params={params} locale={locale} label={label} />
        </Suspense>
      }
    >
      <section className="a-card l-glass">
        <Suspense fallback={<p className="text-muted">{t("loading")}</p>}>
          <InviteBody params={params} searchParams={searchParams} />
        </Suspense>
      </section>
    </AuthShell>
  );
}

async function InviteLanguage({ params, locale, label }: { params: Params; locale: Locale; label: string }) {
  const { token } = await params;
  return <LanguageMenu locale={locale} label={label} path={`/invite/${encodeURIComponent(token)}`} />;
}

async function InviteBody({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { token } = await params;
  await connection();
  const t = await getTranslations("Invite");
  // joinInvite redirects here with ?error=DEMO_RESTRICTED when a demo account tries to join.
  const { error } = await searchParams;
  if (error === "DEMO_RESTRICTED") {
    const tErr = await getTranslations("Errors");
    return <p role="alert" className="alert alert-warning">{tErr("DEMO_RESTRICTED")}</p>;
  }
  const invitation = await findValidInvitation(token);

  if (!invitation) {
    return (
      <>
        <h1 className="text-2xl font-bold">{t("invalidTitle")}</h1>
        <p className="mt-2 text-muted">{t("invalidBody")}</p>
      </>
    );
  }

  const heading = (
    <>
      <h1 className="text-2xl font-bold">
        {t("joinTitle", { restaurant: isolate(invitation.restaurant.name) })}
      </h1>
      <p className="mt-2 text-muted">{t("invitedAs", { role: invitation.role })}</p>
    </>
  );

  const existing = await prisma.user.findUnique({
    where: { email: invitation.email },
    select: { id: true },
  });

  if (!existing) {
    return (
      <>
        {heading}
        <AcceptInviteForm token={token} email={invitation.email} />
      </>
    );
  }

  const session = await auth.api.getSession({ headers: await headers() });

  if (session?.user.email.toLowerCase() === invitation.email) {
    return (
      <>
        {heading}
        <form action={joinInvite.bind(null, token)} className="mt-6">
          <button className="btn btn-primary w-full">
            {t("joinTitle", { restaurant: isolate(invitation.restaurant.name) })}
          </button>
        </form>
      </>
    );
  }

  return (
    <>
      {heading}
      <p className="mt-4">{t("accountExists", { email: isolate(invitation.email) })}</p>
      <Link href="/sign-in" className="link mt-3 inline-flex min-h-11 items-center">
        {t("goSignIn")}
      </Link>
    </>
  );
}