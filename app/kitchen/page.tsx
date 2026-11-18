import { Suspense } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export default function KitchenIndex() {
  return (
    <Suspense fallback={<p className="p-6 text-gray-500">Loading…</p>}>
      <Redirector />
    </Suspense>
  );
}

async function Redirector() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");

  const membership = await prisma.membership.findFirst({
    where: { userId: session.user.id },
    include: { restaurant: true },
  });
  if (!membership) {
    return <p className="p-6">Your account isn&apos;t assigned to a restaurant yet.</p>;
  }
  redirect(`/kitchen/${membership.restaurant.slug}`);
}