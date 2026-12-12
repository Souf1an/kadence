import { Suspense } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { hasLocale } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import { routing } from "@/i18n/routing";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { inviteDaysLeft, lookupInvitation } from "@/lib/invite-token";
import { joinInvite } from "@/lib/accept-invite";
import { isDemoEmail } from "@/lib/demo-config";
import { inviteSignInHref } from "@/lib/safe-next";
import { LOCALE_LABELS } from "@/lib/locale-labels";
import { AcceptInviteForm } from "@/components/auth/accept-invite-form";
import { AuthShell } from "@/components/auth/auth-shell";
import { InviteTicket } from "@/components/auth/invite-ticket";
import { SignOutContinue } from "@/components/auth/sign-out-continue";
import { BrandLogo } from "@/components/brand-logo";
import { Stamp } from "@/components/auth/auth-icons";
import { LanguageMenu } from "@/components/landing/language-menu";
import photo from "@/public/auth/tea-glass.jpg";

type Params = Promise<{ token: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;
type Locale = (typeof routing.locales)[number];

// Invitation page (redesign Dec 12, kadence-handoff/proposals/auth-build.md, approved mockup). The token is request
// data (never prerendered), so everything that reads it sits inside a Suspense boundary: the body and the language
// menu (its links keep the visitor on this invitation). next.config.ts sends Referrer-Policy: no-referrer on this
// path, so the token never leaks through a link. One state is shown (InviteBody):
//   invalid (malformed, unknown, revoked or replaced: nothing about any restaurant) | expired | used
//   | demo (a demo session, a demo restaurant, or joinInvite's ?error=DEMO_RESTRICTED)
//   | signed in as the invited email: Join (joinInvite, unchanged) | signed in as ANOTHER account: sign out and continue
//   | signed out, an account exists for the email: sign in, then come back (?next) | otherwise: create the account.
// The actions keep their own checks (findValidInvitation, atomic claim, demo guard): this page only chooses words.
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
      <Suspense
        fallback={
          <section className="a-card l-glass">
            <p className="a-lead">{t("loading")}</p>
          </section>
        }
      >
        <InviteBody params={params} searchParams={searchParams} locale={locale} />
      </Suspense>
    </AuthShell>
  );
}

async function InviteLanguage({ params, locale, label }: { params: Params; locale: Locale; label: string }) {
  const { token } = await params;
  return <LanguageMenu locale={locale} label={label} path={`/invite/${encodeURIComponent(token)}`} />;
}

const e = (chunks: React.ReactNode) => <bdi dir="ltr">{chunks}</bdi>;
const b = (chunks: React.ReactNode) => <strong>{chunks}</strong>;

function Card({ title, lead, children, brand = false }: { title: React.ReactNode; lead: React.ReactNode; children?: React.ReactNode; brand?: boolean }) {
  return (
    <section className="a-card l-glass" aria-labelledby="invite-title">
      {brand && (
        <p className="a-brand">
          <BrandLogo size={32} />
          <span dir="ltr">Kadence</span>
        </p>
      )}
      <h1 className="a-h1" id="invite-title">
        {title}
      </h1>
      <p className="a-lead">{lead}</p>
      {children && <div className="a-btns">{children}</div>}
    </section>
  );
}

function PrimaryLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a className="a-btn a-btn-primary" href={href}>
      <span>{children}</span>
      <Stamp />
    </a>
  );
}

async function InviteBody({ params, searchParams, locale }: { params: Params; searchParams: SearchParams; locale: Locale }) {
  const { token } = await params;
  await connection();
  const [t, tAuth, look] = await Promise.all([getTranslations("Invite"), getTranslations("Auth"), lookupInvitation(token)]);
  const back = (
    <a className="a-btn a-btn-quiet" href={`/${locale}`}>
      {tAuth("back")}
    </a>
  );

  if (look.status === "invalid") {
    return <Card brand title={t("invalidTitle")} lead={t("invalidLead")}>{back}</Card>;
  }

  const inv = look.invitation;
  const restaurant = inv.restaurant.name;
  if (look.status === "expired") {
    return (
      <>
        <InviteTicket kind="expired" restaurant={restaurant} role={inv.role} email={inv.email} date={inv.expiresAt} />
        <Card title={t("expiredTitle")} lead={t.rich("expiredLead", { restaurant, b })}>{back}</Card>
      </>
    );
  }
  if (look.status === "used") {
    return (
      <>
        <InviteTicket kind="used" restaurant={restaurant} role={inv.role} email={inv.email} date={inv.acceptedAt ?? inv.expiresAt} />
        <Card title={t("usedTitle")} lead={t.rich("usedLead", { email: inv.email, e })}>
          <PrimaryLink href={`/${locale}/sign-in`}>{t("toSignIn")}</PrimaryLink>
        </Card>
      </>
    );
  }

  const daysLeft = inviteDaysLeft(inv.expiresAt);
  const ticket = <InviteTicket kind="valid" restaurant={restaurant} role={inv.role} email={inv.email} date={inv.expiresAt} daysLeft={daysLeft} />;
  const session = await auth.api.getSession({ headers: await headers() });
  const { error } = await searchParams;

  if (error === "DEMO_RESTRICTED" || inv.restaurant.isDemo || isDemoEmail(inv.email) || (session && isDemoEmail(session.user.email))) {
    return (
      <>
        {ticket}
        <Card title={t("demoTitle")} lead={t("demoLead")}>
          {session ? <SignOutContinue label={t("signOut")} /> : back}
        </Card>
      </>
    );
  }

  if (session) {
    if (session.user.email.toLowerCase() === inv.email) {
      return (
        <>
          {ticket}
          <section className="a-card l-glass" aria-labelledby="invite-title">
            <h1 className="a-h1" id="invite-title">
              {t("joinTitle", { restaurant })}
            </h1>
            <p className="a-lead">{t.rich("joinLead", { email: inv.email, e })}</p>
            <form action={joinInvite.bind(null, token)} className="a-btns">
              <button className="a-btn a-btn-primary">
                <span>{t("joinButton", { restaurant })}</span>
                <Stamp />
              </button>
            </form>
          </section>
        </>
      );
    }
    return (
      <>
        {ticket}
        <Card title={t("otherTitle")} lead={t.rich("otherLead", { current: session.user.email, email: inv.email, e })}>
          <SignOutContinue label={t("otherButton")} />
          <a className="a-btn a-btn-quiet" href={`/${locale}/kitchen`}>
            {t("otherStay")}
          </a>
        </Card>
      </>
    );
  }

  const existing = await prisma.user.findUnique({ where: { email: inv.email }, select: { id: true } });
  if (existing) {
    return (
      <>
        {ticket}
        <Card title={t("haveTitle")} lead={t.rich("haveLead", { email: inv.email, restaurant, e, b })}>
          <PrimaryLink href={inviteSignInHref(locale, token)}>{t("haveButton")}</PrimaryLink>
        </Card>
      </>
    );
  }

  return <AcceptInviteForm token={token} email={inv.email} restaurant={restaurant} role={inv.role} ticket={ticket} />;
}
