import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { prisma } from "@/lib/prisma";
import { getStaffContext } from "@/lib/staff";
import { revokeInvite } from "@/lib/invitations";
import { formatDate } from "@/lib/format";
import { getLocalOffsets } from "@/lib/local-time";
import { InviteForm } from "@/components/invite-form";
import { LanguageSwitcher } from "@/components/language-switcher";
import { DemoBanner } from "@/components/demo-banner";

type Params = Promise<{ slug: string }>;

export default async function TeamPage({ params }: { params: Params }) {
  const t = await getTranslations("Team");
  return (
    <main className="mx-auto max-w-2xl p-6">
      <Suspense fallback={<p className="text-gray-500">{t("loading")}</p>}>
        <Team params={params} />
      </Suspense>
    </main>
  );
}

async function Team({ params }: { params: Params }) {
  const { slug } = await params;
  const [t, tRoles, locale] = await Promise.all([
    getTranslations("Team"),
    getTranslations("Roles"),
    getLocale(),
  ]);

  const staff = await getStaffContext(slug);
  if (staff.status === "anonymous") redirect("/sign-in");
  if (staff.status === "forbidden" || staff.role !== "OWNER") notFound();

  const [members, invites] = await Promise.all([
    prisma.membership.findMany({
      where: { restaurantId: staff.restaurant.id },
      include: { user: { select: { name: true, email: true } } },
      orderBy: { role: "asc" },
    }),
    prisma.invitation.findMany({
      where: {
        restaurantId: staff.restaurant.id,
        acceptedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  // Restaurant-time offsets come from the database, not Node's tz data (see lib/local-time.ts).
  const offsetOf = await getLocalOffsets(invites.map((inv) => inv.expiresAt));

  return (
    <>
      <DemoBanner isDemo={staff.restaurant.isDemo} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">
          {t("title", { restaurant: staff.restaurant.name })}
        </h1>
        <div className="flex items-center gap-3 text-sm">
          <LanguageSwitcher />
          <Link href={`/kitchen/${slug}`} className="underline">
            {t("back")}
          </Link>
        </div>
      </div>

      <section className="mt-8">
        <h2 className="font-semibold">{t("members")}</h2>
        <ul className="mt-3 space-y-2">
          {members.map((m) => (
            <li key={m.id} className="flex justify-between gap-3 rounded-md border p-3">
              <span>
                {m.user.name}{" "}
                <span dir="ltr" className="text-gray-500">· {m.user.email}</span>
              </span>
              <span className="text-sm text-gray-500">{tRoles(m.role)}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8">
        <h2 className="font-semibold">{t("pending", { count: invites.length })}</h2>
        <ul className="mt-3 space-y-2">
          {invites.map((inv) => (
            <li key={inv.id} className="flex items-center justify-between gap-3 rounded-md border p-3">
              <span>
                <span dir="ltr">{inv.email}</span>{" "}
                <span className="text-gray-500">· {tRoles(inv.role)}</span>
                <span className="block text-xs text-gray-500">
                  {t("expires", { date: formatDate(inv.expiresAt, locale, offsetOf(inv.expiresAt)) })}
                </span>
              </span>
              <form action={revokeInvite.bind(null, slug, inv.id)}>
                <button className="rounded-md border px-3 py-1 text-sm">{t("revoke")}</button>
              </form>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8">
        <h2 className="font-semibold">{t("inviteHeading")}</h2>
        <div className="mt-3">
          <InviteForm slug={slug} />
        </div>
      </section>
    </>
  );
}