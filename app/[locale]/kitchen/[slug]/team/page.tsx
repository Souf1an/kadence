import { Suspense } from "react";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { prisma } from "@/lib/prisma";
import { getStaffContext } from "@/lib/staff";
import { revokeInvite } from "@/lib/invitations";
import { formatDate } from "@/lib/format";
import { getLocalOffsets } from "@/lib/local-time";
import { InviteForm } from "@/components/invite-form";
import { RemoveMember } from "@/components/remove-member";
import { isolate } from "@/lib/bidi";

type Params = Promise<{ slug: string }>;

export default async function TeamPage({ params }: { params: Params }) {
  const t = await getTranslations("Team");
  return (
    <main className="mx-auto max-w-2xl p-6">
      <Suspense fallback={<p className="text-muted">{t("loading")}</p>}>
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
  if (staff.status === "anonymous") redirect({ href: "/sign-in", locale: await getLocale() });
  if (staff.status === "forbidden" || staff.role !== "OWNER") notFound();

  const [members, invites] = await Promise.all([
    prisma.membership.findMany({
      where: { restaurantId: staff.restaurant.id },
      include: { user: { select: { id: true, name: true, email: true } } },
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
      {/* Navigation, tools, sign-out and the demo notice: the staff shell (../layout.tsx). */}
      <h1 className="text-2xl font-bold">
          {t("title", { restaurant: isolate(staff.restaurant.name) })}
        </h1>

      <section className="mt-8">
        <h2 className="font-semibold">{t("members")}</h2>
        <ul className="mt-3 space-y-2">
          {members.map((m) => (
            <li key={m.id} className="surface p-3">
              <div className="flex justify-between gap-3">
                <span className="min-w-0">
                  <span className="block font-medium">{m.user.name}</span>
                  <bdi dir="ltr" className="block break-all text-sm text-muted">{m.user.email}</bdi>
                </span>
                <span className="text-sm text-muted">{tRoles(m.role)}</span>
              </div>
              {/* Owners (this one included) cannot be removed; the server refuses it too. */}
              {m.role !== "OWNER" && m.user.id !== staff.user.id && (
                <RemoveMember slug={slug} membershipId={m.id} name={m.user.name} email={m.user.email} />
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8">
        <h2 className="font-semibold">{t("pending", { count: invites.length })}</h2>
        <ul className="mt-3 space-y-2">
          {invites.map((inv) => (
            <li key={inv.id} className="surface flex items-center justify-between gap-3 p-3">
              <span className="min-w-0">
                <bdi dir="ltr" className="block break-all">{inv.email}</bdi>
                <span className="badge mt-1">{tRoles(inv.role)}</span>
                <span className="block text-xs text-muted">
                  {t("expires", { date: formatDate(inv.expiresAt, locale, offsetOf(inv.expiresAt)) })}
                </span>
              </span>
              <form action={revokeInvite.bind(null, slug, inv.id)}>
                <button className="btn btn-danger btn-sm">{t("revoke")}</button>
              </form>
            </li>
          ))}
        </ul>
      </section>

      <section className="glass mt-8 p-4">
        <h2 className="font-semibold">{t("inviteHeading")}</h2>
        <div className="mt-3">
          <InviteForm slug={slug} />
        </div>
      </section>
    </>
  );
}