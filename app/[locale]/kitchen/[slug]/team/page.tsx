import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getStaffContext } from "@/lib/staff";
import { revokeInvite } from "@/lib/invitations";
import { InviteForm } from "@/components/invite-form";

type Params = Promise<{ slug: string }>;

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeZone: "Africa/Casablanca",
});

export default function TeamPage({ params }: { params: Params }) {
  return (
    <main className="mx-auto max-w-2xl p-6">
      <Suspense fallback={<p className="text-gray-500">Loading team…</p>}>
        <Team params={params} />
      </Suspense>
    </main>
  );
}

async function Team({ params }: { params: Params }) {
  const { slug } = await params;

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

  return (
    <>
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">{staff.restaurant.name} · Team</h1>
        <Link href={`/kitchen/${slug}`} className="text-sm underline">
          Back to kitchen
        </Link>
      </div>

      <section className="mt-8">
        <h2 className="font-semibold">Members</h2>
        <ul className="mt-3 space-y-2">
          {members.map((m) => (
            <li key={m.id} className="flex justify-between rounded-md border p-3">
              <span>
                {m.user.name} <span className="text-gray-500">· {m.user.email}</span>
              </span>
              <span className="text-sm text-gray-500">{m.role}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8">
        <h2 className="font-semibold">Pending invites ({invites.length})</h2>
        <ul className="mt-3 space-y-2">
          {invites.map((inv) => (
            <li key={inv.id} className="flex items-center justify-between rounded-md border p-3">
              <span>
                {inv.email} <span className="text-gray-500">· {inv.role}</span>
                <span className="block text-xs text-gray-500">
                  Expires {dateFormat.format(inv.expiresAt)}
                </span>
              </span>
              <form action={revokeInvite.bind(null, slug, inv.id)}>
                <button className="rounded-md border px-3 py-1 text-sm">Revoke</button>
              </form>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8">
        <h2 className="font-semibold">Invite someone</h2>
        <div className="mt-3">
          <InviteForm slug={slug} />
        </div>
      </section>
    </>
  );
}