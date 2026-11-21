import { MenuWithCart } from "@/components/menu-with-cart";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { LanguageSwitcher } from "@/components/language-switcher";

type Params = Promise<{ slug: string; table: string }>;

export default async function MenuPage({ params }: { params: Params }) {
  const t = await getTranslations("Menu");
  return (
    <main className="mx-auto max-w-xl p-6">
      <Suspense fallback={<p className="text-gray-500">{t("loading")}</p>}>
        <Menu params={params} />
      </Suspense>
    </main>
  );
}

async function Menu({ params }: { params: Params }) {
  const { slug, table } = await params;
  const t = await getTranslations("Menu");
  const tableNumber = Number(table);
  if (!Number.isInteger(tableNumber)) notFound();

  const restaurant = await prisma.restaurant.findUnique({
    where: { slug },
    include: {
      tables: { where: { number: tableNumber } },
      categories: {
        orderBy: { sortOrder: "asc" },
        include: {
          items: { where: { isAvailable: true }, orderBy: { name: "asc" } },
        },
      },
    },
  });

  if (!restaurant || restaurant.tables.length === 0) notFound();

  return (
    <>
      <main className="mx-auto max-w-xl p-6">
        <LanguageSwitcher />
        <h1 className="text-3xl font-bold">{restaurant.name}</h1>
        {t("table", { number: tableNumber })}

        <MenuWithCart
          slug={slug}
          tableNumber={tableNumber}
          currency={restaurant.currency}
          categories={restaurant.categories.map((c) => ({
            id: c.id,
            name: c.name,
            items: c.items.map((i) => ({
              id: i.id,
              name: i.name,
              description: i.description,
              price: i.price,
            })),
          }))}
        />
      </main>
    </>
  );
}