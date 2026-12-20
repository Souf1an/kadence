import { Suspense } from "react";
import { headers } from "next/headers";
import { getLocale, getTranslations } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export default async function KitchenIndex() {
  const t = await getTranslations("KitchenIndex");
  return (
    <Suspense fallback={<p className="p-6 text-muted">{t("loading")}</p>}>
      <Redirector />
    </Suspense>
  );
}

async function Redirector() {
  const t = await getTranslations("KitchenIndex");
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect({ href: "/sign-in", locale: await getLocale() });

  const membership = await prisma.membership.findFirst({
    where: { userId: session.user.id },
    include: { restaurant: true },
  });
  if (!membership) return <p className="p-6">{t("noRestaurant")}</p>;
  redirect({ href: `/kitchen/${membership.restaurant.slug}`, locale: await getLocale() });
}