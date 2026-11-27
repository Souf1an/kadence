import { Suspense } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { findValidInvitation } from "@/lib/invite-token";
import { joinInvite } from "@/lib/accept-invite";
import { AcceptInviteForm } from "@/components/accept-invite-form";
import { StaffTools } from "@/components/staff-tools";
import { isolate } from "@/lib/bidi";

type Params = Promise<{ token: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function InvitePage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const t = await getTranslations("Invite");
  return (
    <main className="mx-auto max-w-md px-4 py-8">
      <Suspense fallback={<p className="text-muted">{t("loading")}</p>}>
        <Invite params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

function Invite({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  return (
    <>
      <div className="mb-6">
        <StaffTools />
      </div>
      <div className="glass p-6">
        <InviteBody params={params} searchParams={searchParams} />
      </div>
    </>
  );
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